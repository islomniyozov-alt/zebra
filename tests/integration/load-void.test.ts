import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { retryingClient } from '../retrying-client'
import { withOrg, type TxClient } from '@/lib/tenancy'
import { createBroker } from '@/lib/brokers'
import { createLoad } from '@/lib/loads'
import {
  SETTLEMENT_BATCH_TIMEOUT_MS,
  finaliseBatch,
  openBatch,
  refreshDraft,
} from '@/lib/settlement-batch'
import { SETTLEABLE_LOAD } from '@/lib/settlements'
import { loadCountGroups } from '@/lib/load-list-counts'
import { readLoadListParams } from '@/lib/load-list'
import {
  rebuildDrafts,
  runVoid,
  type InTransaction,
  type VoidRequest,
} from '@/lib/load-void'
import { voidSettlement } from '@/lib/settlements'
import { draftNumberFor } from '@/lib/settlement-number'
import { enrichLoad, planTripWrite, planTripWrites } from '@/lib/trips-writer'
import type { PlannedTrip } from '@/lib/trips-import'
import type { AuthorizedSession } from '@/lib/permissions'
import { weekOf, type Week } from '@/lib/settlement-week'
import type { PrismaClient, Role } from '@/generated/prisma/client'

// ---------------------------------------------------------------------------
// VOID, ONE LOAD OR MANY, AGAINST THE DATABASE (TMS §6.7 v11.80).
//
// Through zebra_app and row-level security: Void writes `deletedAt` and
// nothing else, and Undo puts the row back EXACTLY; each refusal is named per
// load while the rest are voided; a voided load leaves an Unposted statement
// and never reaches a batch; a Dispatcher voids one uncrewed load; "select
// all" re-reads the view and refuses a view that moved; the lists' SQL count
// follows `?voided=1`; and a Relay trips file sees a voided trip as voided.
// ---------------------------------------------------------------------------

let owner: PrismaClient
let organizationId = ''
let companyId = ''
let userId = ''
let brokerId = ''
let truckId = ''
let driverId = ''
let driverTwoId = ''

const nonce = Math.random().toString(36).slice(2, 8)
const WEEK = weekOf(new Date(Date.UTC(2026, 7, 12)))
const NEXT_WEEK = weekOf(new Date(Date.UTC(2026, 7, 19)))
const DAY = 86_400_000
const NOW = new Date(Date.UTC(2026, 11, 21, 12))

const inOrg = <T>(fn: (tx: TxClient) => Promise<T>): Promise<T> =>
  withOrg(organizationId, fn, {
    attribution: { userId, ip: null, userAgent: 'load-void.test' },
    timeoutMs: SETTLEMENT_BATCH_TIMEOUT_MS,
    maxWaitMs: 15_000,
  })

const session = (role: Role): AuthorizedSession => ({
  userId,
  organizationId,
  role,
  companyScopes: [],
})

const request = (over: Partial<VoidRequest>): VoidRequest => ({
  mode: 'void',
  step: 'confirm',
  ids: [],
  all: false,
  params: readLoadListParams({}),
  expect: null,
  ...over,
})

const run = (role: Role, over: Partial<VoidRequest>) =>
  inOrg((tx) => runVoid(tx, session(role), request(over), NOW))

/** Each batch's rebuild in its own transaction, as the action does (v11.82). */
const eachInOwn: InTransaction = (fn) => inOrg(fn)

beforeAll(async () => {
  owner = retryingClient(process.env.DIRECT_DATABASE_URL!)
  organizationId = (
    await owner.organization.create({
      data: { name: `Void ${nonce}`, slug: `void-${nonce}` },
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
      data: { email: `void-${nonce}@example.test`, name: 'Void Tester' },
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
        unitNumber: `V-${nonce}`,
        vin: `VINV${nonce}0000000`,
      },
    })
  ).id
  const drivers: string[] = []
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
    drivers.push(driver.id)
  }
  driverId = drivers[0]!
  driverTwoId = drivers[1]!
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

/** A booked load with no crew, its reference tagged for the view tests. */
async function bareLoad(reference: string) {
  const load = await inOrg((tx) =>
    createLoad(
      tx,
      organizationId,
      {
        companyId,
        customerId: brokerId,
        referenceNumber: reference,
        stops: [
          {
            type: 'PICKUP',
            city: 'Whiteland',
            state: 'IN',
            scheduledAt: new Date(WEEK.start.getTime() + DAY),
          },
          {
            type: 'DELIVERY',
            city: 'Gastonia',
            state: 'NC',
            scheduledAt: new Date(WEEK.start.getTime() + 2 * DAY),
          },
        ],
        linehaulCents: 125_000,
      },
      { byUserId: userId },
    ),
  )
  return load.id
}

/** A delivered, POD-received trip in `week` for `driver`: settleable. */
async function trip(driver: string, week: Week) {
  const id = await bareLoad(`T-${nonce}-${Math.random().toString(36).slice(2)}`)
  await owner.load.update({
    where: { id },
    data: { truckId, driverId: driver, operationalStatus: 'POD_RECEIVED' },
  })
  await owner.loadStatusEvent.create({
    data: {
      organizationId,
      loadId: id,
      axis: 'OPERATIONAL',
      toStatus: 'POD_RECEIVED',
      outcome: 'APPLIED',
      occurredAt: new Date(week.start.getTime() + 3 * DAY),
    },
  })
  return id
}

async function invoiceFor(loadId: string, paid: boolean) {
  const invoice = await owner.invoice.create({
    data: {
      organizationId,
      companyId,
      invoiceNumber: `INV-${nonce}-${Math.random().toString(36).slice(2, 7)}`,
      customerId: brokerId,
      totalCents: 125_000,
      balanceCents: 125_000,
    },
  })
  await owner.invoiceLine.create({
    data: {
      invoiceId: invoice.id,
      organizationId,
      loadId,
      description: 'Linehaul',
      unitCents: 125_000,
      amountCents: 125_000,
    },
  })
  if (!paid) return
  const payment = await owner.payment.create({
    data: {
      organizationId,
      companyId,
      customerId: brokerId,
      method: 'ACH',
      receivedAt: new Date('2026-08-20'),
      amountCents: 125_000,
    },
  })
  await owner.paymentApplication.create({
    data: {
      paymentId: payment.id,
      invoiceId: invoice.id,
      organizationId,
      amountCents: 125_000,
    },
  })
}

/** The whole row, minus what any write moves. */
const rowOf = async (id: string) => {
  const { updatedAt: _updatedAt, ...row } = await owner.load.findUniqueOrThrow({
    where: { id },
  })
  return row
}

describe('Void and Undo', () => {
  it('Void writes deletedAt and nothing else, audited; Undo restores the row exactly', async () => {
    const id = await bareLoad(`P-${nonce}`)
    const before = await rowOf(id)

    const preview = await run('ACCOUNTING', { step: 'preview', ids: [id] })
    expect(preview.kind).toBe('preview')
    if (preview.kind !== 'preview') return
    expect(preview.plan.voidable.map((load) => load.id)).toEqual([id])
    expect(preview.plan.totalCents).toBe(before.totalRevenueCents)
    // A preview writes nothing.
    expect((await rowOf(id)).deletedAt).toBeNull()

    const done = await run('ACCOUNTING', { ids: [id] })
    expect(done).toMatchObject({ kind: 'done', count: 1, refused: [] })
    const voided = await rowOf(id)
    expect(voided.deletedAt).not.toBeNull()
    expect({ ...voided, deletedAt: null }).toEqual(before)

    const audit = await owner.auditLog.findMany({
      where: { entityType: 'Load', entityId: id, action: 'DELETE' },
      select: { userId: true },
    })
    expect(audit).toEqual([{ userId }])

    const undone = await run('ACCOUNTING', { mode: 'restore', ids: [id] })
    expect(undone).toMatchObject({ kind: 'done', mode: 'restore', count: 1 })
    expect(await rowOf(id)).toEqual(before)
    const restored = await owner.auditLog.count({
      where: { entityType: 'Load', entityId: id, action: 'RESTORE' },
    })
    expect(restored).toBe(1)
  })

  it('refuses each load that carries money, by reason, and voids the rest', async () => {
    const plain = await bareLoad(`R0-${nonce}`)
    const invoiced = await bareLoad(`R1-${nonce}`)
    await invoiceFor(invoiced, false)
    const paid = await bareLoad(`R2-${nonce}`)
    await invoiceFor(paid, true)
    const factored = await bareLoad(`R3-${nonce}`)
    await owner.load.update({
      where: { id: factored },
      data: { billingStatus: 'FILED_WITH_FACTOR', filedAt: NOW },
    })
    const closed = await bareLoad(`R4-${nonce}`)
    await owner.load.update({
      where: { id: closed },
      data: { billingStatus: 'CLOSED_IN_DATATRUCK' },
    })

    const done = await run('OWNER', {
      ids: [plain, invoiced, paid, factored, closed],
    })
    expect(done.kind).toBe('done')
    if (done.kind !== 'done') return
    expect(done.count).toBe(1)
    expect(
      Object.fromEntries(done.refused.map((load) => [load.id, load.reason])),
    ).toEqual({
      [invoiced]: 'invoiced',
      [paid]: 'paymentApplied',
      [factored]: 'factored',
      [closed]: 'closedHistory',
    })
    const live = await owner.load.findMany({
      where: { id: { in: [invoiced, paid, factored, closed] } },
      select: { deletedAt: true },
    })
    expect(live.every((row) => row.deletedAt === null)).toBe(true)
    expect((await rowOf(plain)).deletedAt).not.toBeNull()
  })
})

describe('statements', () => {
  it('a load on a Posted statement stays', async () => {
    const id = await trip(driverId, WEEK)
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
    const finalised = await inOrg((tx) =>
      finaliseBatch(tx, opened.batchId, userId),
    )
    expect(finalised.ok).toBe(true)

    const done = await run('ADMIN', { ids: [id] })
    expect(done).toMatchObject({
      kind: 'done',
      count: 0,
      refused: [{ id, reason: 'statementPosted' }],
    })
    expect((await rowOf(id)).deletedAt).toBeNull()
  })

  it('a load on an Unposted statement leaves it, and never reaches a batch again', async () => {
    const keep = await trip(driverTwoId, NEXT_WEEK)
    const gone = await trip(driverTwoId, NEXT_WEEK)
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
    const linesOf = async () =>
      (
        await owner.settlementLoadLine.findMany({
          where: { settlement: { batchId: opened.batchId } },
          select: { loadId: true },
        })
      )
        .map((line) => line.loadId)
        .sort()
    expect(await linesOf()).toEqual([keep, gone].sort())

    const done = await run('ACCOUNTING', { ids: [gone] })
    expect(done).toMatchObject({ kind: 'done', count: 1, ids: [gone] })
    if (done.kind !== 'done') return
    expect(done.draftBatches.map((batch) => batch.id)).toEqual([opened.batchId])
    // THE VOID COMMITTED BEFORE THE REBUILD RAN: the draft still carries it
    // until `rebuildDrafts` runs the batch in a transaction of its own.
    expect(await linesOf()).toEqual([keep, gone].sort())
    expect(await rebuildDrafts(eachInOwn, done.draftBatches)).toEqual({
      rebuilt: 1,
      failed: [],
    })
    expect(await linesOf()).toEqual([keep])

    // A later rebuild of the same draft does not bring it back.
    const again = await inOrg((tx) => refreshDraft(tx, opened.batchId))
    expect(again.ok).toBe(true)
    expect(await linesOf()).toEqual([keep])
    // And it is not settleable at all.
    const settleable = await inOrg((tx) =>
      tx.load.count({ where: { id: gone, ...SETTLEABLE_LOAD } }),
    )
    expect(settleable).toBe(0)
  })
})

describe('a Void statement keeps its placeholder (owner’s report 2026-12-22)', () => {
  it('a rebuild steps past the number a Void statement holds, and the void of its load goes through', async () => {
    // THE 500 ON DEV: an Unposted statement voided keeps `DRAFT-<batch>-<driver>`;
    // the driver's freight is settleable again, so the batch's next rebuild
    // made that driver a draft under the same number and Postgres refused it.
    const WEEK3 = weekOf(new Date(Date.UTC(2026, 7, 26)))
    const first = await trip(driverId, WEEK3)
    const opened = await inOrg((tx) =>
      openBatch(tx, {
        organizationId,
        period: WEEK3,
        statementDate: WEEK3.end,
        companyId,
      }),
    )
    expect(opened.ok).toBe(true)
    if (!opened.ok) return
    const base = draftNumberFor(opened.batchId, driverId)
    const draft = await owner.settlement.findFirstOrThrow({
      where: { batchId: opened.batchId, driverId, status: 'DRAFT' },
      select: { id: true, settlementNumber: true },
    })
    expect(draft.settlementNumber).toBe(base)
    expect((await inOrg((tx) => voidSettlement(tx, draft.id))).ok).toBe(true)

    // The driver's freight comes back; the Void row still holds `base`.
    const second = await trip(driverId, WEEK3)
    const refreshed = await inOrg((tx) => refreshDraft(tx, opened.batchId))
    expect(refreshed.ok).toBe(true)
    const rows = await owner.settlement.findMany({
      where: { batchId: opened.batchId, driverId },
      select: { status: true, settlementNumber: true },
      orderBy: { status: 'asc' },
    })
    // BOTH SIDES: the Void row keeps its number and the new draft has its own.
    expect(rows).toEqual([
      { status: 'DRAFT', settlementNumber: `${base}-2` },
      { status: 'VOID', settlementNumber: base },
    ])

    // And voiding a load on that batch — the owner's case — rebuilds it.
    const done = await run('ACCOUNTING', { ids: [second] })
    expect(done).toMatchObject({ kind: 'done', count: 1 })
    if (done.kind !== 'done') return
    expect(await rebuildDrafts(eachInOwn, done.draftBatches)).toEqual({
      rebuilt: 1,
      failed: [],
    })
    const lines = await owner.settlementLoadLine.findMany({
      where: { settlement: { batchId: opened.batchId } },
      select: { loadId: true },
    })
    expect(lines.map((line) => line.loadId).sort()).toEqual([first])
  })
})

describe('at any count (owner’s report 2026-12-22: 166 answered 500)', () => {
  it('voids 300 in one action — page, audit and Undo agree, and Undo puts back exactly those 300', async () => {
    const N = 300
    const tag = `V300${nonce}`
    const seed = await bareLoad(`${tag}-0`)
    // CLONED, NOT BOOKED ONE BY ONE: 299 `createLoad` transactions would be
    // the test's cost, not Void's. A clone is a booked load in every column
    // Void reads.
    const row = await owner.load.findUniqueOrThrow({ where: { id: seed } })
    const { id: _id, loadNumber, referenceNumber: _r, ...rest } = row
    void _id
    void _r
    await owner.load.createMany({
      data: Array.from({ length: N - 1 }, (_, k) => ({
        ...rest,
        loadNumber: `${loadNumber}-${k + 1}`,
        referenceNumber: `${tag}-${k + 1}`,
      })) as never,
    })
    const params = readLoadListParams({ ref: tag })
    const live = () =>
      owner.load.count({
        where: {
          organizationId,
          referenceNumber: { startsWith: tag },
          deletedAt: null,
        },
      })
    expect(await live()).toBe(N)

    const preview = await run('ACCOUNTING', {
      step: 'preview',
      all: true,
      params,
    })
    expect(preview.kind).toBe('preview')
    if (preview.kind !== 'preview') return
    expect(preview.plan.voidable).toHaveLength(N)

    const started = Date.now()
    const done = await run('ACCOUNTING', { all: true, params, expect: N })
    const elapsed = Date.now() - started
    expect(done).toMatchObject({ kind: 'done', mode: 'void', count: N })
    if (done.kind !== 'done') return
    // ONE SET-BASED WRITE: well inside the default 10 s transaction budget.
    expect(elapsed).toBeLessThan(10_000)

    // AGREEMENT, BOTH SIDES > 0: the ids Undo will carry, the rows the list
    // no longer shows, and the audit's DELETE rows are the same 300.
    expect(done.ids).toHaveLength(N)
    expect(await live()).toBe(0)
    const voided = await owner.load.findMany({
      where: {
        organizationId,
        referenceNumber: { startsWith: tag },
        deletedAt: { not: null },
      },
      select: { id: true },
    })
    expect(voided.map((load) => load.id).sort()).toEqual([...done.ids].sort())
    const audited = await owner.auditLog.count({
      where: {
        organizationId,
        entityType: 'Load',
        action: 'DELETE',
        entityId: { in: done.ids },
      },
    })
    expect(audited).toBe(N)

    // ONE UNDO FOR THE WHOLE ACTION: the ids the void returned.
    const undone = await run('ACCOUNTING', {
      mode: 'restore',
      ids: done.ids,
    })
    expect(undone).toMatchObject({ kind: 'done', mode: 'restore', count: N })
    expect(await live()).toBe(N)
  }, 180_000)
})

describe('who may', () => {
  it('a Dispatcher voids one uncrewed load, and nothing more', async () => {
    const a = await bareLoad(`D1-${nonce}`)
    const b = await bareLoad(`D2-${nonce}`)
    const crewed = await bareLoad(`D3-${nonce}`)
    await owner.load.update({ where: { id: crewed }, data: { driverId } })

    const two = await run('DISPATCHER', { ids: [a, b] })
    expect(two).toMatchObject({ kind: 'done', count: 0 })
    if (two.kind === 'done') {
      expect(two.refused.map((load) => load.reason)).toEqual(['scope', 'scope'])
    }
    const onCrewed = await run('DISPATCHER', { ids: [crewed] })
    expect(onCrewed).toMatchObject({
      kind: 'done',
      count: 0,
      refused: [{ id: crewed, reason: 'scope' }],
    })
    expect(
      await run('DISPATCHER', { all: true, params: readLoadListParams({}) }),
    ).toEqual({ kind: 'refused', why: 'noScope' })

    expect(await run('DISPATCHER', { ids: [a] })).toMatchObject({
      kind: 'done',
      count: 1,
    })
    expect(await run('DRIVER', { ids: [b] })).toEqual({
      kind: 'refused',
      why: 'noScope',
    })
  })
})

describe('select all in this view', () => {
  it('re-reads the view, refuses one that moved, and Undo takes the voided view back', async () => {
    const tag = `VA${nonce}`
    const ids = [
      await bareLoad(`${tag}-1`),
      await bareLoad(`${tag}-2`),
      await bareLoad(`${tag}-3`),
    ].sort()
    const params = readLoadListParams({ ref: tag })

    const preview = await run('ACCOUNTING', {
      step: 'preview',
      all: true,
      params,
    })
    expect(preview.kind).toBe('preview')
    if (preview.kind !== 'preview') return
    expect(preview.plan.voidable.map((load) => load.id).sort()).toEqual(ids)

    // The dialog said 2; the view holds 3. Nothing is written.
    expect(await run('ACCOUNTING', { all: true, params, expect: 2 })).toEqual({
      kind: 'refused',
      why: 'stale',
    })
    const still = await owner.load.count({
      where: { id: { in: ids }, deletedAt: null },
    })
    expect(still).toBe(3)

    expect(
      await run('ACCOUNTING', { all: true, params, expect: 3 }),
    ).toMatchObject({ kind: 'done', count: 3 })

    // THE LISTS' SQL COUNT FOLLOWS `?voided=1`, in both directions.
    const counted = (voided: boolean) =>
      inOrg(async (tx) =>
        (
          await loadCountGroups(
            tx,
            readLoadListParams({
              ref: tag,
              ...(voided ? { voided: '1' } : {}),
            }),
            [],
            { today: '2026-12-21', zones: ['America/Chicago'] },
          )
        ).reduce((sum, group) => sum + group.n, 0),
      )
    expect(await counted(false)).toBe(0)
    expect(await counted(true)).toBe(3)

    const voidedParams = readLoadListParams({ ref: tag, voided: '1' })
    expect(
      await run('ACCOUNTING', {
        mode: 'restore',
        all: true,
        params: voidedParams,
        expect: 3,
      }),
    ).toMatchObject({ kind: 'done', mode: 'restore', count: 3 })
    expect(await counted(false)).toBe(3)
  })
})

describe('a Relay trips file', () => {
  it('sees a voided trip as voided, prefers a live load, and leaves it alone', async () => {
    const tripId = `T-VOID-${nonce}`
    const id = await bareLoad(tripId)
    await run('ACCOUNTING', { ids: [id] })
    const trip = { tripId } as PlannedTrip

    const single = await inOrg((tx) => planTripWrite(tx, trip))
    expect(single).toMatchObject({
      action: 'enrich',
      loadId: id,
      isVoided: true,
    })
    const many = await inOrg((tx) => planTripWrites(tx, [trip]))
    expect(many.get(tripId)).toEqual(single)

    if (single.action !== 'enrich') return
    const outcome = await inOrg((tx) =>
      enrichLoad(tx, organizationId, id, trip, new Map(), single),
    )
    expect(outcome).toMatchObject({ kind: 'unchanged', loadId: id })
    expect((await rowOf(id)).deletedAt).not.toBeNull()

    // A LIVE LOAD WITH THE SAME TRIP ID WINS over the voided one.
    const live = await bareLoad(tripId)
    expect(await inOrg((tx) => planTripWrite(tx, trip))).toMatchObject({
      loadId: live,
      isVoided: false,
    })
  })
})
