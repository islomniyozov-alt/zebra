import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { retryingClient } from '../retrying-client'
import { withOrg, type TxClient } from '@/lib/tenancy'
import { LOAD_WRITE_TIMEOUT_MS } from '@/lib/loads'
import { readCarryOverFloor } from '@/lib/payroll-cutover'
import { approveSettlement } from '@/lib/settlements'
import type { PrismaClient } from '@/generated/prisma/client'

// ---------------------------------------------------------------------------
// IMPORTED PAYROLL IS HISTORY (TMS §6.2.10 part 9, migration 78).
//
// The rows are written the way scripts/import-datatruck-payroll.ts writes
// them — the owner connection, `importedFrom` set — and then every change is
// attempted the way the app makes it: as `zebra_app`, inside a tenant
// transaction. Each refusal is asserted by its sentence, and one live row is
// changed beside it so a refusal cannot pass by refusing everything.
// ---------------------------------------------------------------------------

let owner: PrismaClient
let organizationId = ''
let companyId = ''
let driverId = ''
let userId = ''
let importedBatchId = ''
let importedStatementId = ''
let importedDraftId = ''
let liveStatementId = ''

const nonce = Math.random().toString(36).slice(2, 8)
const REFUSED = /Imported from Datatruck — history, not editable/

const inOrg = <T>(fn: (tx: TxClient) => Promise<T>): Promise<T> =>
  withOrg(organizationId, fn, {
    attribution: { userId, ip: null, userAgent: 'payroll-import.test' },
    timeoutMs: LOAD_WRITE_TIMEOUT_MS,
  })

async function orgWithCompany(label: string) {
  const org = await owner.organization.create({
    data: {
      name: `Import ${label} ${nonce}`,
      slug: `payroll-import-${label}-${nonce}`,
    },
  })
  const company = await owner.company.create({
    data: {
      organizationId: org.id,
      name: `IMPORT ${label} ${nonce}`,
      addressLine1: '1 Dock St',
      city: 'Dayton',
      state: 'OH',
      postalCode: '45426',
    },
  })
  const driver = await owner.driver.create({
    data: {
      organizationId: org.id,
      companyId: company.id,
      firstName: 'IMPORT',
      lastName: nonce.toUpperCase(),
      driverType: 'COMPANY_DRIVER',
    },
  })
  return { organizationId: org.id, companyId: company.id, driverId: driver.id }
}

async function importedBatch(
  org: { organizationId: string; companyId: string; driverId: string },
  number: string,
  statementStatus: 'APPROVED' | 'DRAFT',
) {
  const batch = await owner.settlementBatch.create({
    data: {
      organizationId: org.organizationId,
      companyId: org.companyId,
      batchNumber: `SB-${number}`,
      periodStart: new Date('2024-12-29T00:00:00Z'),
      periodEnd: new Date('2025-01-04T00:00:00Z'),
      statementDate: new Date('2025-01-14T00:00:00Z'),
      checkDate: new Date('2025-01-16T00:00:00Z'),
      status: statementStatus === 'APPROVED' ? 'FINAL' : 'DRAFT',
      importedFrom: 'DATATRUCK',
    },
  })
  const statement = await owner.settlement.create({
    data: {
      organizationId: org.organizationId,
      companyId: org.companyId,
      driverId: org.driverId,
      batchId: batch.id,
      settlementNumber: `ST-${number}`,
      periodStart: batch.periodStart,
      periodEnd: batch.periodEnd,
      status: statementStatus,
      grossCents: 1_198_054,
      earningsCents: 383_377,
      deductionsCents: 25_000,
      netCents: 358_377,
      importedFrom: 'DATATRUCK',
      importedTotalPayCents: 1_198_054,
      importedTripCount: 5,
    },
  })
  return { batchId: batch.id, statementId: statement.id }
}

beforeAll(async () => {
  owner = retryingClient(process.env.DIRECT_DATABASE_URL!)
  const org = await orgWithCompany('main')
  ;({ organizationId, companyId, driverId } = org)
  userId = (
    await owner.user.create({
      data: { email: `payroll-import-${nonce}@example.test`, name: 'Import' },
    })
  ).id
  await owner.membership.create({
    data: { userId, organizationId, role: 'OWNER' },
  })
  // Numbers are unique per organization, and this one is new each run.
  ;({ batchId: importedBatchId, statementId: importedStatementId } =
    await importedBatch(org, '000034', 'APPROVED'))
  ;({ statementId: importedDraftId } = await importedBatch(
    org,
    '000035',
    'DRAFT',
  ))
  liveStatementId = (
    await owner.settlement.create({
      data: {
        organizationId,
        companyId,
        driverId,
        settlementNumber: `LIVE-${nonce}`,
        periodStart: new Date('2026-11-22T00:00:00Z'),
        periodEnd: new Date('2026-11-28T00:00:00Z'),
      },
    })
  ).id
})

afterAll(async () => {
  await owner?.$disconnect()
})

describe('an imported statement is history', () => {
  it('refuses an update, and a live statement beside it still takes one', async () => {
    await expect(
      inOrg((tx) =>
        tx.settlement.update({
          where: { id: importedStatementId },
          data: { netCents: 1 },
        }),
      ),
    ).rejects.toThrow(REFUSED)
    await inOrg((tx) =>
      tx.settlement.update({
        where: { id: liveStatementId },
        data: { notes: 'live' },
      }),
    )
    const row = await owner.settlement.findUniqueOrThrow({
      where: { id: importedStatementId },
    })
    expect(row.netCents).toBe(358_377)
  })

  it('refuses a delete', async () => {
    await expect(
      inOrg((tx) =>
        tx.settlement.delete({ where: { id: importedStatementId } }),
      ),
    ).rejects.toThrow(REFUSED)
  })

  it('refuses a line added to it', async () => {
    await expect(
      inOrg((tx) =>
        tx.settlementLine.create({
          data: {
            organizationId,
            settlementId: importedStatementId,
            type: 'BONUS',
            description: 'bonus',
            amountCents: 100,
            sortOrder: 1,
          },
        }),
      ),
    ).rejects.toThrow(REFUSED)
  })

  it('the app’s own writer cannot post an imported Unposted statement', async () => {
    await expect(
      inOrg((tx) => approveSettlement(tx, importedDraftId, userId)),
    ).rejects.toThrow(REFUSED)
    const row = await owner.settlement.findUniqueOrThrow({
      where: { id: importedDraftId },
    })
    expect(row.status).toBe('DRAFT')
  })

  it('a live row cannot be turned into an imported one', async () => {
    await expect(
      inOrg((tx) =>
        tx.settlement.update({
          where: { id: liveStatementId },
          data: { importedFrom: 'DATATRUCK' },
        }),
      ),
    ).rejects.toThrow(REFUSED)
  })
})

describe('an imported batch is history', () => {
  it('refuses an update and a soft delete', async () => {
    await expect(
      inOrg((tx) =>
        tx.settlementBatch.update({
          where: { id: importedBatchId },
          data: { notes: 'edited' },
        }),
      ),
    ).rejects.toThrow(REFUSED)
    await expect(
      inOrg((tx) =>
        tx.settlementBatch.update({
          where: { id: importedBatchId },
          data: { deletedAt: new Date() },
        }),
      ),
    ).rejects.toThrow(REFUSED)
  })

  it('refuses a live statement put into it — what refreshDraft would do first', async () => {
    await expect(
      inOrg((tx) =>
        tx.settlement.create({
          data: {
            organizationId,
            companyId,
            driverId,
            batchId: importedBatchId,
            settlementNumber: `DRAFT-${nonce}`,
            periodStart: new Date('2024-12-29T00:00:00Z'),
            periodEnd: new Date('2025-01-04T00:00:00Z'),
          },
        }),
      ),
    ).rejects.toThrow(REFUSED)
  })
})

describe('the carry-over floor', () => {
  it('never counts an imported batch, so a cleared cutover cannot reach back to 2024', async () => {
    const today = new Date('2026-12-01T15:00:00Z')
    await owner.organization.update({
      where: { id: organizationId },
      data: { payrollCutoverDate: null },
    })
    const floor = await inOrg((tx) => readCarryOverFloor(tx, companyId, today))
    // The imported batch starts 2024-12-29; with it ignored and no live
    // batch, the default is today.
    expect(floor.toISOString()).toBe('2026-12-01T00:00:00.000Z')
  })

  it('and a live batch still sets it, so the exclusion is not hiding every batch', async () => {
    await owner.settlementBatch.create({
      data: {
        organizationId,
        companyId,
        periodStart: new Date('2026-11-22T00:00:00Z'),
        periodEnd: new Date('2026-11-28T00:00:00Z'),
        statementDate: new Date('2026-12-02T00:00:00Z'),
        checkDate: new Date('2026-12-04T00:00:00Z'),
      },
    })
    const floor = await inOrg((tx) =>
      readCarryOverFloor(tx, companyId, new Date('2026-12-01T15:00:00Z')),
    )
    expect(floor.toISOString()).toBe('2026-11-22T00:00:00.000Z')
  })
})
