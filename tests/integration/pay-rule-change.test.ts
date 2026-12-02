import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { retryingClient } from '../retrying-client'
import { withOrg, type TxClient } from '@/lib/tenancy'
import { LOAD_WRITE_TIMEOUT_MS } from '@/lib/loads'
import { deletePayRule, payRulesFor } from '@/lib/driver-pay'
import { changePayRule } from '@/lib/pay-rule-change'
import type { PrismaClient } from '@/generated/prisma/client'

// ---------------------------------------------------------------------------
// ACCOUNTING → PAY AGAINST REAL ROWS (TMS §6.4 part 2 v11.63).
//
// Every change goes through `changePayRule` as `zebra_app` in a tenant
// transaction with a person attributed — the way the Change button reaches
// it — so the audit rows History reads are the ones the app writes. Fixtures
// are made by the owner connection.
// ---------------------------------------------------------------------------

let owner: PrismaClient
let organizationId = ''
let companyId = ''
let userId = ''
const nonce = Math.random().toString(36).slice(2, 8)
const NOW = new Date('2026-12-02T15:00:00.000Z')

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`)

const inOrg = <T>(fn: (tx: TxClient) => Promise<T>): Promise<T> =>
  withOrg(organizationId, fn, {
    attribution: { userId, ip: null, userAgent: 'pay-rule-change.test' },
    timeoutMs: LOAD_WRITE_TIMEOUT_MS,
  })

const percent = (bps: number, from: string) => ({
  type: 'PERCENT_GROSS' as const,
  percentBps: bps,
  effectiveFrom: day(from),
})

async function newDriver(label: string) {
  return (
    await owner.driver.create({
      data: {
        organizationId,
        companyId,
        firstName: 'PAY',
        lastName: `${label} ${nonce}`.toUpperCase(),
      },
    })
  ).id
}

const timeline = async (driverId: string) =>
  (
    await owner.driverPayRule.findMany({
      where: { driverId },
      orderBy: { effectiveFrom: 'asc' },
    })
  ).map((rule) => [
    rule.percentBps,
    rule.effectiveFrom.toISOString().slice(0, 10),
    rule.effectiveTo?.toISOString() ?? null,
  ])

beforeAll(async () => {
  owner = retryingClient(process.env.DIRECT_DATABASE_URL!)
  const org = await owner.organization.create({
    data: { name: `Pay ${nonce}`, slug: `pay-rule-change-${nonce}` },
  })
  organizationId = org.id
  companyId = (
    await owner.company.create({
      data: {
        organizationId,
        name: `PAY ${nonce}`,
        addressLine1: '1 Dock St',
        city: 'Dayton',
        state: 'OH',
        postalCode: '45426',
      },
    })
  ).id
  userId = (
    await owner.user.create({
      data: { email: `pay-rule-${nonce}@example.test`, name: 'Uktam Test' },
    })
  ).id
  await owner.membership.create({
    data: { userId, organizationId, role: 'ACCOUNTING' },
  })
})

afterAll(async () => {
  await owner?.$disconnect()
})

describe('Change, from any date', () => {
  it('BUG 3: a backdate before the rule on file is written, not refused as "already set"', async () => {
    const driverId = await newDriver('backdate')
    await inOrg((tx) =>
      changePayRule(tx, driverId, percent(9000, '2026-08-01'), {
        confirm: true,
      }),
    )
    const back = await inOrg((tx) =>
      changePayRule(tx, driverId, percent(8800, '2026-07-01'), {
        confirm: true,
      }),
    )
    expect(back).toMatchObject({ ok: true, applied: true })
    expect(await timeline(driverId)).toEqual([
      [8800, '2026-07-01', '2026-07-31T23:59:59.999Z'],
      [9000, '2026-08-01', null],
    ])
  })

  it('BUG 2: a change effective today makes the earlier rule end yesterday, so the new one is Current', async () => {
    const driverId = await newDriver('today')
    await inOrg((tx) =>
      changePayRule(tx, driverId, percent(9000, '2026-08-01'), {
        confirm: true,
      }),
    )
    await inOrg((tx) =>
      changePayRule(tx, driverId, percent(8800, '2026-12-02'), {
        confirm: true,
      }),
    )
    const rules = await inOrg((tx) => payRulesFor(tx, driverId, NOW))
    expect(rules.map((rule) => [rule.percentBps, rule.status])).toEqual([
      [8800, 'current'],
      [9000, 'ended'],
    ])
    expect(rules[1]!.effectiveTo?.toISOString()).toBe(
      '2026-12-01T23:59:59.999Z',
    )
  })

  it('BUG 1: a used rule replaced on its own start day ends before it began and is never Current', async () => {
    const driverId = await newDriver('sameday')
    const first = await inOrg((tx) =>
      changePayRule(tx, driverId, percent(9000, '2026-12-02'), {
        confirm: true,
      }),
    )
    if (!first.ok || !first.ruleId) throw new Error('first change refused')
    // A statement was paid under it.
    await owner.settlement.create({
      data: {
        organizationId,
        companyId,
        driverId,
        settlementNumber: `USED-${nonce}`,
        periodStart: day('2026-12-02'),
        periodEnd: day('2026-12-02'),
        status: 'APPROVED',
        payRuleSnapshot: { ruleId: first.ruleId },
      },
    })
    await inOrg((tx) =>
      changePayRule(tx, driverId, percent(8800, '2026-12-02'), {
        confirm: true,
      }),
    )
    const rules = await inOrg((tx) => payRulesFor(tx, driverId, NOW))
    const replaced = rules.find((rule) => rule.id === first.ruleId)!
    expect(replaced.status).toBe('replaced')
    expect(replaced.isCurrent).toBe(false)
    expect(replaced.used).toBe(true)
    expect(rules.find((rule) => rule.isCurrent)?.percentBps).toBe(8800)
  })

  it('an UNUSED rule starting the same day is simply removed', async () => {
    const driverId = await newDriver('unused')
    await inOrg((tx) =>
      changePayRule(tx, driverId, percent(9000, '2026-09-01'), {
        confirm: true,
      }),
    )
    await inOrg((tx) =>
      changePayRule(tx, driverId, percent(8800, '2026-09-01'), {
        confirm: true,
      }),
    )
    expect(await timeline(driverId)).toEqual([[8800, '2026-09-01', null]])
  })
})

describe('the Unposted drafts, by batch', () => {
  it('lists and recalculates open drafts only — never a posted statement, never an imported batch', async () => {
    const driverId = await newDriver('drafts')
    await inOrg((tx) =>
      changePayRule(tx, driverId, percent(9000, '2026-08-01'), {
        confirm: true,
      }),
    )
    const batch = async (
      number: string,
      status: 'DRAFT' | 'PARTIAL',
      start: string,
      end: string,
      imported = false,
    ) =>
      owner.settlementBatch.create({
        data: {
          organizationId,
          batchNumber: `SB-${number}-${nonce}`,
          status,
          periodStart: day(start),
          periodEnd: day(end),
          statementDate: day(end),
          checkDate: day(end),
          ...(imported ? { importedFrom: 'DATATRUCK' as const } : {}),
        },
      })
    const statement = (
      batchId: string,
      number: string,
      status: 'DRAFT' | 'APPROVED',
      start: string,
      end: string,
      imported = false,
    ) =>
      owner.settlement.create({
        data: {
          organizationId,
          companyId,
          driverId,
          batchId,
          settlementNumber: `${number}-${nonce}`,
          periodStart: day(start),
          periodEnd: day(end),
          status,
          netCents: 123_456,
          ...(imported ? { importedFrom: 'DATATRUCK' as const } : {}),
        },
      })

    const open = await batch('900', 'PARTIAL', '2026-11-22', '2026-11-28')
    const draft = await statement(
      open.id,
      'D1',
      'DRAFT',
      '2026-11-22',
      '2026-11-28',
    )
    const before = await batch('901', 'DRAFT', '2026-09-06', '2026-09-12')
    await statement(before.id, 'D0', 'DRAFT', '2026-09-06', '2026-09-12')
    const imported = await batch(
      '902',
      'DRAFT',
      '2026-11-15',
      '2026-11-21',
      true,
    )
    await statement(
      imported.id,
      'I1',
      'DRAFT',
      '2026-11-15',
      '2026-11-21',
      true,
    )
    const posted = await batch('903', 'PARTIAL', '2026-11-08', '2026-11-14')
    const approved = await statement(
      posted.id,
      'P1',
      'APPROVED',
      '2026-11-08',
      '2026-11-14',
    )

    const review = await inOrg((tx) =>
      changePayRule(tx, driverId, percent(8800, '2026-10-01'), {
        confirm: false,
      }),
    )
    if (!review.ok) throw new Error('review refused')
    expect(review.applied).toBe(false)
    // Only the open batch ending on or after 1 October with this driver's draft.
    expect(review.preview.batches.map((b) => b.batchId)).toEqual([open.id])
    expect(review.preview.postedKept).toBe(1)
    // The review wrote nothing.
    expect(await timeline(driverId)).toEqual([[9000, '2026-08-01', null]])

    const done = await inOrg((tx) =>
      changePayRule(tx, driverId, percent(8800, '2026-10-01'), {
        confirm: true,
      }),
    )
    expect(done).toMatchObject({ ok: true, applied: true })
    // The draft was rebuilt (refreshDraft deletes and recomputes drafts).
    expect(
      await owner.settlement.findUnique({ where: { id: draft.id } }),
    ).toBeNull()
    // The approved statement keeps its figures, and the imported batch is untouched.
    expect(
      (await owner.settlement.findUniqueOrThrow({ where: { id: approved.id } }))
        .netCents,
    ).toBe(123_456)
    expect(
      await owner.settlement.count({ where: { batchId: imported.id } }),
    ).toBe(1)
  })
})

describe('Delete, and who did what', () => {
  it('deletes only an unused rule, gives its days back, and every write is audited with the person', async () => {
    const driverId = await newDriver('delete')
    const first = await inOrg((tx) =>
      changePayRule(tx, driverId, percent(9000, '2026-08-01'), {
        confirm: true,
      }),
    )
    const second = await inOrg((tx) =>
      changePayRule(tx, driverId, percent(8800, '2026-10-01'), {
        confirm: true,
      }),
    )
    if (!first.ok || !second.ok || !first.ruleId || !second.ruleId) {
      throw new Error('changes refused')
    }

    // History's facts come from the audit rows the app wrote.
    const rules = await inOrg((tx) => payRulesFor(tx, driverId, NOW))
    const ninety = rules.find((rule) => rule.id === first.ruleId)!
    expect(ninety.createdBy).toBe('Uktam Test')
    expect(ninety.changedBy).toBe('Uktam Test')
    expect(ninety.changedAt).not.toBeNull()

    // A rule a statement used is refused.
    await owner.settlement.create({
      data: {
        organizationId,
        companyId,
        driverId,
        settlementNumber: `PAID-${nonce}`,
        periodStart: day('2026-08-02'),
        periodEnd: day('2026-08-08'),
        status: 'PAID',
        payRuleSnapshot: { ruleId: first.ruleId },
      },
    })
    expect(
      await inOrg((tx) => deletePayRule(tx, driverId, first.ruleId!)),
    ).toEqual({ ok: false, reason: 'used' })

    // The unused one goes, and 90% runs on again with no gap.
    expect(
      await inOrg((tx) => deletePayRule(tx, driverId, second.ruleId!)),
    ).toEqual({ ok: true, extendedRuleId: first.ruleId })
    expect(await timeline(driverId)).toEqual([[9000, '2026-08-01', null]])

    const audit = await owner.auditLog.findMany({
      where: {
        organizationId,
        entityType: 'DriverPayRule',
        entityId: { in: [first.ruleId, second.ruleId] },
      },
      select: { action: true, entityId: true, userId: true },
    })
    const actions = audit.map(
      (row) =>
        `${row.entityId === first.ruleId ? 'first' : 'second'}:${row.action}`,
    )
    expect(actions).toEqual(
      expect.arrayContaining([
        'first:CREATE',
        'first:UPDATE',
        'second:CREATE',
        'second:DELETE',
      ]),
    )
    expect(audit.every((row) => row.userId === userId)).toBe(true)
  })
})
