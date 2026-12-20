import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { retryingClient } from '../retrying-client'
import { withOrg } from '@/lib/tenancy'
import { createBroker } from '@/lib/brokers'
import { LOAD_WRITE_TIMEOUT_MS, createLoad } from '@/lib/loads'
import { finaliseBatch, openBatch } from '@/lib/settlement-batch'
import { approveSettlement, markSettlementPaid } from '@/lib/settlements'
import { addAdjustmentToNext, addStatementCharge } from '@/lib/batch-charges'
import {
  netPayFrom,
  statementHistory,
  unpostStatement,
} from '@/lib/statement-post'
import { weekOf, type Week } from '@/lib/settlement-week'
import type { PrismaClient } from '@/generated/prisma/client'

// ---------------------------------------------------------------------------
// UNPOST, ADDITIONS & DEDUCTIONS, AND AN ADJUSTMENT AFTER PAID, AGAINST ROWS
// (TMS §6.2.10 part 10, v11.78).
//
// One driver's statement walked through the whole loop the brief describes:
// finalised, unposted, given an addition, posted again, paid, and then
// adjusted on the next statement — with Net pay held against the brief's own
// formula, read from the stored lines, at every step.
// ---------------------------------------------------------------------------

let owner: PrismaClient
let organizationId = ''
let companyId = ''
let userId = ''
let brokerId = ''
let truckId = ''
const driverIds: string[] = []

const nonce = Math.random().toString(36).slice(2, 8)
const WEEK = weekOf(new Date(Date.UTC(2026, 7, 12)))
const NEXT_WEEK = weekOf(new Date(Date.UTC(2026, 7, 19)))
const DAY = 86_400_000

const inOrg = <T>(fn: Parameters<typeof withOrg<T>>[1]): Promise<T> =>
  withOrg(organizationId, fn, {
    attribution: { userId, ip: null, userAgent: 'statement-unpost.test' },
    timeoutMs: LOAD_WRITE_TIMEOUT_MS,
  })

beforeAll(async () => {
  owner = retryingClient(process.env.DIRECT_DATABASE_URL!)
  organizationId = (
    await owner.organization.create({
      data: { name: `Unpost ${nonce}`, slug: `unpost-${nonce}` },
    })
  ).id
  companyId = (
    await owner.company.create({
      data: {
        organizationId,
        name: `RAM ${nonce}`,
        addressLine1: '1 Dock St',
        city: 'Dayton',
        state: 'OH',
        postalCode: '45426',
      },
    })
  ).id
  userId = (
    await owner.user.create({
      data: { email: `unpost-${nonce}@example.test`, name: 'Uktam Test' },
    })
  ).id
  await owner.membership.create({
    data: { userId, organizationId, role: 'ACCOUNTING' },
  })
  truckId = (
    await owner.truck.create({
      data: {
        organizationId,
        companyId,
        unitNumber: `U-${nonce}`,
        vin: `VINU${nonce}0000000`,
      },
    })
  ).id
  for (const first of ['ONE', 'TWO']) {
    const driver = await owner.driver.create({
      data: {
        organizationId,
        companyId,
        firstName: first,
        lastName: nonce.toUpperCase(),
      },
    })
    await owner.driverPayRule.create({
      data: {
        organizationId,
        driverId: driver.id,
        type: 'PERCENT_LINEHAUL',
        percentBps: 3000,
        effectiveFrom: new Date(Date.UTC(2026, 0, 1)),
      },
    })
    driverIds.push(driver.id)
  }
  brokerId = (
    await inOrg((tx) =>
      createBroker(tx, organizationId, { name: `BK ${nonce}` }),
    )
  ).id
}, 180_000)

afterAll(async () => {
  await owner?.organization
    .delete({ where: { id: organizationId } })
    .catch(() => undefined)
  await owner?.user.delete({ where: { id: userId } }).catch(() => undefined)
  await owner?.$disconnect().catch(() => undefined)
})

/** One delivered, POD-received trip in the given week for the driver. */
async function trip(driverId: string, cents: number, week: Week) {
  const load = await inOrg((tx) =>
    createLoad(
      tx,
      organizationId,
      {
        companyId,
        customerId: brokerId,
        referenceNumber: `U-${nonce}-${Math.random().toString(36).slice(2, 7)}`,
        stops: [
          {
            type: 'PICKUP',
            city: 'Whiteland',
            state: 'IN',
            scheduledAt: new Date(week.start.getTime() + DAY),
          },
          {
            type: 'DELIVERY',
            city: 'Gastonia',
            state: 'NC',
            scheduledAt: new Date(week.start.getTime() + 2 * DAY),
          },
        ],
        linehaulCents: cents,
      },
      { byUserId: userId },
    ),
  )
  await owner.load.update({
    where: { id: load.id },
    data: { truckId, driverId, operationalStatus: 'POD_RECEIVED' },
  })
  await owner.loadStatusEvent.create({
    data: {
      organizationId,
      loadId: load.id,
      axis: 'OPERATIONAL',
      toStatus: 'POD_RECEIVED',
      outcome: 'APPLIED',
      occurredAt: new Date(week.start.getTime() + 3 * DAY),
    },
  })
}

/** Stored net against the brief's formula, read from the stored lines. */
async function netHolds(settlementId: string) {
  const row = await owner.settlement.findUniqueOrThrow({
    where: { id: settlementId },
    select: {
      netCents: true,
      advancesCents: true,
      reimbursementsCents: true,
      loadLines: { select: { amountCents: true } },
      deductionLines: { select: { type: true, totalCents: true } },
    },
  })
  const parts = netPayFrom({
    loadLineAmounts: row.loadLines.map((line) => line.amountCents),
    lines: row.deductionLines,
    advancesPaidCents: row.advancesCents,
    reimbursementsCents: row.reimbursementsCents,
  })
  expect(parts.netCents).toBe(row.netCents)
  return parts
}

const batchStatus = async (batchId: string) =>
  (
    await owner.settlementBatch.findUniqueOrThrow({
      where: { id: batchId },
      select: { status: true },
    })
  ).status

const historyOf = async (settlementId: string) => {
  const rows = await owner.auditLog.findMany({
    where: { entityType: 'Settlement', entityId: settlementId },
    select: {
      createdAt: true,
      changes: true,
      user: { select: { name: true } },
    },
  })
  return statementHistory(
    rows.flatMap((row) => {
      const status = (
        row.changes as Record<
          string,
          { from: string | null; to: string | null }
        > | null
      )?.status
      return status
        ? [
            {
              at: row.createdAt,
              from: status.from,
              to: status.to,
              actor: row.user?.name ?? null,
            },
          ]
        : []
    }),
  ).map((event) => [event.kind, event.actor])
}

let batchId = ''
let statementId = ''
let statementNumber = ''
let chargeId = ''
let fuelId = ''

describe('Unpost', () => {
  it('a finalised statement unposts: same id and number, Unposted, the batch PARTIAL, and what Post took is released', async () => {
    await trip(driverIds[0]!, 100_000, WEEK)
    await trip(driverIds[1]!, 200_000, WEEK)
    // A one-time deduction and a fill-up inside the week, for the driver
    // whose statement is walked through.
    chargeId = (
      await owner.settlementCharge.create({
        data: {
          organizationId,
          driverId: driverIds[0]!,
          type: 'Insurance',
          description: 'Cargo',
          amountCents: -5_000,
          appliesOn: new Date(WEEK.start.getTime() + DAY),
          companyId,
        },
      })
    ).id
    fuelId = (
      await owner.fuelTransaction.create({
        data: {
          organizationId,
          companyId,
          driverId: driverIds[0]!,
          purchasedAt: new Date(WEEK.start.getTime() + DAY),
          gallons: '50.000',
          totalCents: 20_000,
        },
      })
    ).id

    const opened = await inOrg((tx) =>
      openBatch(tx, {
        organizationId,
        period: WEEK,
        statementDate: WEEK.end,
        companyId,
      }),
    )
    expect(opened.ok).toBe(true)
    if (!opened.ok) return
    batchId = opened.batchId
    const finalised = await inOrg((tx) => finaliseBatch(tx, batchId, userId))
    expect(finalised.ok).toBe(true)
    expect(await batchStatus(batchId)).toBe('FINAL')

    const posted = await owner.settlement.findFirstOrThrow({
      where: { batchId, driverId: driverIds[0]! },
      select: { id: true, settlementNumber: true, netCents: true },
    })
    statementId = posted.id
    statementNumber = posted.settlementNumber
    expect(statementNumber).toMatch(/^ST-/)
    const before = await netHolds(statementId)
    expect(
      (
        await owner.settlementCharge.findUniqueOrThrow({
          where: { id: chargeId },
        })
      ).settledAt,
    ).not.toBeNull()
    expect(
      (await owner.fuelTransaction.findUniqueOrThrow({ where: { id: fuelId } }))
        .settlementId,
    ).toBe(statementId)

    const outcome = await inOrg((tx) =>
      unpostStatement(tx, statementId, userId),
    )
    expect(outcome).toEqual({ ok: true })

    const after = await owner.settlement.findUniqueOrThrow({
      where: { id: statementId },
      select: {
        status: true,
        settlementNumber: true,
        approvedAt: true,
        netCents: true,
      },
    })
    expect(after).toEqual({
      status: 'DRAFT',
      settlementNumber: statementNumber,
      approvedAt: null,
      netCents: posted.netCents,
    })
    expect((await netHolds(statementId)).netCents).toBe(before.netCents)
    expect(await batchStatus(batchId)).toBe('PARTIAL')
    expect(
      (
        await owner.settlementCharge.findUniqueOrThrow({
          where: { id: chargeId },
        })
      ).settledAt,
    ).toBeNull()
    expect(
      (await owner.fuelTransaction.findUniqueOrThrow({ where: { id: fuelId } }))
        .settlementId,
    ).toBeNull()
  })

  it('an addition on the unposted statement: same id and number, Net pay up by it, the formula holding', async () => {
    const before = await netHolds(statementId)
    const added = await inOrg((tx) =>
      addStatementCharge(tx, {
        settlementId: statementId,
        direction: 'addition',
        type: 'Bonus',
        description: 'Safety bonus',
        amountCents: 10_000,
      }),
    )
    expect(added).toEqual({ ok: true, settlementId: statementId })
    const row = await owner.settlement.findUniqueOrThrow({
      where: { id: statementId },
      select: {
        settlementNumber: true,
        status: true,
        deductionLines: { select: { type: true, totalCents: true } },
      },
    })
    expect(row.settlementNumber).toBe(statementNumber)
    expect(row.status).toBe('DRAFT')
    expect(row.deductionLines).toContainEqual({
      type: 'Bonus',
      totalCents: 10_000,
    })
    const after = await netHolds(statementId)
    expect(after.netCents).toBe(before.netCents + 10_000)
    expect(after.additionsCents).toBe(before.additionsCents + 10_000)
  })

  it('posted again from the statement: the same number, FINAL, the charges and the fill-up taken again', async () => {
    const posted = await inOrg((tx) =>
      approveSettlement(tx, statementId, userId),
    )
    expect(posted.ok).toBe(true)
    const row = await owner.settlement.findUniqueOrThrow({
      where: { id: statementId },
      select: { status: true, settlementNumber: true },
    })
    expect(row).toEqual({
      status: 'APPROVED',
      settlementNumber: statementNumber,
    })
    expect(await batchStatus(batchId)).toBe('FINAL')
    await netHolds(statementId)
    expect(
      (
        await owner.settlementCharge.findUniqueOrThrow({
          where: { id: chargeId },
        })
      ).settledAt,
    ).not.toBeNull()
    expect(
      (await owner.fuelTransaction.findUniqueOrThrow({ where: { id: fuelId } }))
        .settlementId,
    ).toBe(statementId)
  })

  it('the history says who and when: posted, unposted, posted again', async () => {
    expect(await historyOf(statementId)).toEqual([
      ['posted', 'Uktam Test'],
      ['unposted', 'Uktam Test'],
      ['reposted', 'Uktam Test'],
    ])
  })
})

describe('Paid', () => {
  let paidSnapshot: unknown

  const snapshot = () =>
    owner.settlement.findUniqueOrThrow({
      where: { id: statementId },
      select: {
        status: true,
        settlementNumber: true,
        grossCents: true,
        earningsCents: true,
        deductionsCents: true,
        reimbursementsCents: true,
        advancesCents: true,
        otherPayCents: true,
        netCents: true,
        paidAt: true,
        deductionLines: {
          orderBy: { sortOrder: 'asc' },
          select: { type: true, totalCents: true, description: true },
        },
        loadLines: { select: { loadId: true, amountCents: true } },
      },
    })

  it('cannot be unposted, and nothing on it moves', async () => {
    const paid = await inOrg((tx) =>
      markSettlementPaid(tx, statementId, {
        method: 'ACH',
        reference: `ACH-${nonce}`,
      }),
    )
    expect(paid.ok).toBe(true)
    paidSnapshot = await snapshot()
    const refused = await inOrg((tx) =>
      unpostStatement(tx, statementId, userId),
    )
    expect(refused).toEqual({ ok: false, reason: 'paid' })
    expect(await snapshot()).toEqual(paidSnapshot)
  })

  it('an adjustment with no next statement yet waits, dated the day after, pointing back — and the Paid statement does not move', async () => {
    const outcome = await inOrg((tx) =>
      addAdjustmentToNext(tx, {
        settlementId: statementId,
        direction: 'deduction',
        type: 'Other',
        description: 'Overpaid detention',
        amountCents: 2_500,
      }),
    )
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.landedOn).toBeNull()
    const waiting = await owner.settlementCharge.findFirstOrThrow({
      where: {
        driverId: driverIds[0]!,
        description: `Adjustment to ${statementNumber} — Overpaid detention`,
      },
      select: { amountCents: true, appliesOn: true, settledAt: true },
    })
    expect(waiting.amountCents).toBe(-2_500)
    expect(waiting.settledAt).toBeNull()
    expect(waiting.appliesOn.getTime()).toBe(WEEK.end.getTime() + DAY)
    expect(await snapshot()).toEqual(paidSnapshot)
  })

  it('the next batch takes it, and an adjustment with a draft there lands on it', async () => {
    await trip(driverIds[0]!, 150_000, NEXT_WEEK)
    const opened = await inOrg((tx) =>
      openBatch(tx, {
        organizationId,
        period: NEXT_WEEK,
        statementDate: NEXT_WEEK.end,
        companyId,
      }),
    )
    expect(opened.ok).toBe(true)
    if (!opened.ok) return
    const draft = await owner.settlement.findFirstOrThrow({
      where: { batchId: opened.batchId, driverId: driverIds[0]! },
      select: {
        id: true,
        deductionLines: { select: { description: true, totalCents: true } },
      },
    })
    expect(draft.deductionLines).toContainEqual({
      description: `Adjustment to ${statementNumber} — Overpaid detention`,
      totalCents: -2_500,
    })
    const before = await netHolds(draft.id)

    const outcome = await inOrg((tx) =>
      addAdjustmentToNext(tx, {
        settlementId: statementId,
        direction: 'addition',
        type: 'Bonus',
        description: 'Missed bonus',
        amountCents: 7_000,
      }),
    )
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.landedOn).not.toBeNull()
    const landed = await owner.settlement.findUniqueOrThrow({
      where: { id: outcome.landedOn! },
      select: {
        batchId: true,
        deductionLines: { select: { description: true, totalCents: true } },
      },
    })
    expect(landed.batchId).toBe(opened.batchId)
    expect(landed.deductionLines).toContainEqual({
      description: `Adjustment to ${statementNumber} — Missed bonus`,
      totalCents: 7_000,
    })
    expect((await netHolds(outcome.landedOn!)).netCents).toBe(
      before.netCents + 7_000,
    )
    expect(await snapshot()).toEqual(paidSnapshot)
  })

  it('a Posted statement takes no adjustment; it is unposted instead', async () => {
    const other = await owner.settlement.findFirstOrThrow({
      where: { batchId, driverId: driverIds[1]! },
      select: { id: true },
    })
    expect(
      await inOrg((tx) =>
        addAdjustmentToNext(tx, {
          settlementId: other.id,
          direction: 'addition',
          type: 'Bonus',
          description: 'x',
          amountCents: 100,
        }),
      ),
    ).toEqual({ ok: false, reason: 'not_paid' })
  })
})

describe('imported history', () => {
  it('a statement imported from Datatruck is refused by name', async () => {
    const imported = await owner.settlement.create({
      data: {
        organizationId,
        companyId,
        driverId: driverIds[1]!,
        settlementNumber: `DT-${nonce}`,
        periodStart: new Date(Date.UTC(2025, 0, 6)),
        periodEnd: new Date(Date.UTC(2025, 0, 12)),
        status: 'APPROVED',
        importedFrom: 'DATATRUCK',
      },
      select: { id: true },
    })
    expect(
      await inOrg((tx) => unpostStatement(tx, imported.id, userId)),
    ).toEqual({ ok: false, reason: 'imported' })
    expect(
      (
        await owner.settlement.findUniqueOrThrow({
          where: { id: imported.id },
          select: { status: true },
        })
      ).status,
    ).toBe('APPROVED')
  })
})
