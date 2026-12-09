import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { retryingClient } from '../retrying-client'
import { txReader, withOrg } from '@/lib/tenancy'
import {
  editDeduction,
  endDeduction,
  saveDeduction,
} from '@/lib/deduction-change'
import {
  refreshDraft,
  SETTLEMENT_BATCH_TIMEOUT_MS,
} from '@/lib/settlement-batch'
import { readDriverRecordHead } from '@/lib/driver-record-head'
import { weekOf } from '@/lib/settlement-week'
import type { PrismaClient } from '@/generated/prisma/client'

// ---------------------------------------------------------------------------
// A SAVED DEDUCTION IS ON THE NEXT UNPOSTED STATEMENT (TMS §6.4 part 2
// v11.66; owner's bug report 2026-12-09).
//
// Against the database: an Unposted batch is drafted with the driver on it
// and NO deduction; the deduction is saved through the panel's own writer;
// and the driver's DRAFT statement in that batch now carries the Insurance
// line — with nobody pressing Refresh. Edit moves the figure on the draft,
// End takes it off, and a FINAL batch is never touched. The driver page's
// read names who added it, from the audit row the save wrote.
// ---------------------------------------------------------------------------

let owner: PrismaClient
let organizationId = ''
let companyId = ''
let userId = ''
let driverId = ''
let openBatchId = ''
let finalBatchId = ''

const nonce = Math.random().toString(36).slice(2, 8)
const USER_NAME = `Deduction Keeper ${nonce}`

const inOrg = <T>(fn: Parameters<typeof withOrg<T>>[1]): Promise<T> =>
  withOrg(organizationId, fn, {
    attribution: { userId, ip: null, userAgent: 'deduction-change.test' },
    timeoutMs: SETTLEMENT_BATCH_TIMEOUT_MS,
  })

/** An Unposted week, and a FINAL one before it. */
const OPEN_WEEK = weekOf(new Date(Date.UTC(2026, 10, 18)))
const FINAL_WEEK = weekOf(new Date(Date.UTC(2026, 10, 11)))

async function insuranceLines(batchId: string) {
  return owner.settlementDeductionLine.findMany({
    where: {
      type: 'Insurance',
      settlement: { batchId, driverId, status: 'DRAFT' },
    },
    select: { totalCents: true, description: true },
  })
}

beforeAll(async () => {
  owner = retryingClient(process.env.DIRECT_DATABASE_URL!)

  const organization = await owner.organization.create({
    data: { name: `Deduction ${nonce}`, slug: `deduction-${nonce}` },
  })
  organizationId = organization.id
  const company = await owner.company.create({
    data: {
      organizationId,
      name: `Deduction Co ${nonce}`,
      addressLine1: '1 Main St',
      city: 'Dayton',
      state: 'OH',
      postalCode: '45426',
    },
  })
  companyId = company.id
  const user = await owner.user.create({
    data: { email: `deduction-${nonce}@example.test`, name: USER_NAME },
  })
  userId = user.id
  await owner.membership.create({
    data: { userId, organizationId, role: 'ACCOUNTING' },
  })
  const driver = await owner.driver.create({
    data: {
      organizationId,
      companyId,
      firstName: 'INSURED',
      lastName: `DRIVER ${nonce}`,
    },
  })
  driverId = driver.id
  await owner.driverPayRule.create({
    data: {
      organizationId,
      driverId,
      type: 'PERCENT_GROSS',
      percentBps: 8800,
      effectiveFrom: new Date(Date.UTC(2026, 0, 1)),
    },
  })
  // A STANDING ESCROW, so the idle driver has a DRAFT statement in every
  // refresh (settlement-batch.test.ts: an idle owner-operator still gets one).
  // Without it "the same draft row" below could be true of no row at all.
  await owner.recurringDeduction.create({
    data: {
      organizationId,
      driverId,
      type: 'Escrow',
      description: 'Security Deposit',
      amountCents: 25_000,
      cadence: 'WEEKLY',
      effectiveFrom: new Date(Date.UTC(2026, 0, 1)),
    },
  })

  const open = await owner.settlementBatch.create({
    data: {
      organizationId,
      periodStart: OPEN_WEEK.start,
      periodEnd: OPEN_WEEK.end,
      statementDate: new Date(Date.UTC(2026, 10, 25)),
      checkDate: new Date(Date.UTC(2026, 10, 27)),
    },
  })
  openBatchId = open.id
  const final = await owner.settlementBatch.create({
    data: {
      organizationId,
      periodStart: FINAL_WEEK.start,
      periodEnd: FINAL_WEEK.end,
      statementDate: new Date(Date.UTC(2026, 10, 18)),
      checkDate: new Date(Date.UTC(2026, 10, 20)),
    },
  })
  finalBatchId = final.id

  // BOTH DRAFTED BEFORE THE DEDUCTION EXISTS — the state Islom's driver was
  // in. Then the earlier one is made FINAL by status, which is all the
  // refresh reads.
  for (const id of [openBatchId, finalBatchId]) {
    const drafted = await inOrg((tx) => refreshDraft(tx, id))
    expect(drafted.ok).toBe(true)
  }
  await owner.settlementBatch.update({
    where: { id: finalBatchId },
    data: { status: 'FINAL' },
  })
}, 300_000)

afterAll(async () => {
  await owner.$disconnect()
})

describe('a deduction change reaches the Unposted statement by itself', () => {
  let deductionId = ''

  it('the draft carries no Insurance before the save', async () => {
    expect(
      await owner.settlement.count({
        where: { batchId: openBatchId, driverId, status: 'DRAFT' },
      }),
    ).toBe(1)
    expect(await insuranceLines(openBatchId)).toEqual([])
  })

  it('Save writes the row AND puts the line on the Unposted draft', async () => {
    const saved = await inOrg((tx) =>
      saveDeduction(tx, driverId, {
        type: 'Insurance',
        description: 'Insurance (GL, AL, Cargo)',
        amountCents: 45_000,
        cadence: 'WEEKLY',
        effectiveFrom: new Date(Date.UTC(2026, 10, 1)),
        effectiveTo: null,
        notes: 'Agreed on the 8th',
      }),
    )
    expect(saved.ok).toBe(true)
    if (!saved.ok) return
    deductionId = saved.deductionId
    // THE OPEN BATCH ONLY. The FINAL one is a document.
    expect(saved.refreshed.map((b) => b.batchId)).toEqual([openBatchId])
    expect(await insuranceLines(openBatchId)).toEqual([
      { totalCents: -45_000, description: 'Insurance (GL, AL, Cargo)' },
    ])
    expect(
      await owner.settlementDeductionLine.count({
        where: { type: 'Insurance', settlement: { batchId: finalBatchId } },
      }),
    ).toBe(0)
  }, 300_000)

  it('the driver page reads the row whole, and who added it', async () => {
    const head = await inOrg((tx) =>
      readDriverRecordHead(txReader(tx), {
        driverId,
        organizationId,
        companyScopes: [],
        withSignIn: false,
        now: new Date(),
      }),
    )
    const row = head!.deductions.find((d) => d.id === deductionId)
    expect(row).toMatchObject({
      type: 'Insurance',
      cadence: 'WEEKLY',
      amountCents: 45_000,
      description: 'Insurance (GL, AL, Cargo)',
      notes: 'Agreed on the 8th',
      effectiveTo: null,
    })
    expect(head!.deductionAuthors[deductionId]).toBe(USER_NAME)
  }, 300_000)

  it('Edit moves the figure on the draft', async () => {
    const edited = await inOrg((tx) =>
      editDeduction(tx, deductionId, {
        amountCents: 50_000,
        description: 'Insurance (GL, AL, Cargo)',
        notes: 'Raised on the 9th',
      }),
    )
    expect(edited.ok).toBe(true)
    expect(edited.refreshed.map((b) => b.batchId)).toEqual([openBatchId])
    expect(
      (await insuranceLines(openBatchId)).map((l) => l.totalCents),
    ).toEqual([-50_000])
  }, 300_000)

  it('End before the week takes it off the draft', async () => {
    const ended = await inOrg((tx) =>
      endDeduction(tx, deductionId, new Date(Date.UTC(2026, 10, 8))),
    )
    expect(ended.ok).toBe(true)
    expect(ended.refreshed.map((b) => b.batchId)).toEqual([openBatchId])
    expect(await insuranceLines(openBatchId)).toEqual([])
  }, 300_000)

  it('a refused save recalculates nothing', async () => {
    const before = await owner.settlement.findFirstOrThrow({
      where: { batchId: openBatchId, driverId, status: 'DRAFT' },
      select: { id: true },
    })
    const refused = await inOrg((tx) =>
      saveDeduction(tx, driverId, {
        type: 'Insurance',
        amountCents: 0,
        cadence: 'WEEKLY',
        effectiveFrom: new Date(Date.UTC(2026, 10, 1)),
      }),
    )
    expect(refused).toEqual({ ok: false, reason: 'bad_amount', refreshed: [] })
    // THE SAME DRAFT ROW: a refresh would have deleted and re-created it.
    const after = await owner.settlement.findFirstOrThrow({
      where: { batchId: openBatchId, driverId, status: 'DRAFT' },
      select: { id: true },
    })
    expect(after.id).toBe(before.id)
  }, 300_000)
})
