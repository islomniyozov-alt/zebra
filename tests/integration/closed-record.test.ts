import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { retryingClient } from '../retrying-client'
import { companyScopeFilter, withOrg, type TxClient } from '@/lib/tenancy'
import { createBroker } from '@/lib/brokers'
import { createLoad } from '@/lib/loads'
import {
  SETTLEMENT_BATCH_TIMEOUT_MS,
  finaliseBatch,
  openBatch,
} from '@/lib/settlement-batch'
import { loadCountGroups } from '@/lib/load-list-counts'
import { listWhere, loadListWhere, readLoadListParams } from '@/lib/load-list'
import { needsCrewWhere } from '@/lib/load-tabs'
import { unassignedFinishedWhere } from '@/lib/load-views'
import { needsYouCounts } from '@/lib/dashboard-counts'
import { CLOSED_RECORD_SQL, closedRecordWhere } from '@/lib/closed-record'
import { runVoid, type VoidRequest } from '@/lib/load-void'
import type { AuthorizedSession } from '@/lib/permissions'
import { weekOf, type Week } from '@/lib/settlement-week'
import { Prisma, type PrismaClient, type Role } from '@/generated/prisma/client'

// ---------------------------------------------------------------------------
// CLOSED RECORDS LEAVE NEEDS CREW (TMS §6.7 v11.83), AGAINST THE DATABASE.
//
// One load per way of being closed — Posted statement, live invoice, paid,
// factored, closed in Datatruck — each missing its truck, beside an open one
// and one whose only invoice is Void. Through zebra_app and row-level
// security: Needs crew (Prisma and its SQL count) and the dashboard's
// "Finished with no driver" leave the closed ones out; `?crewClosed=1`
// lists exactly them; and the Prisma predicate, its SQL and Void's refusals
// give one answer per load.
// ---------------------------------------------------------------------------

let owner: PrismaClient
let organizationId = ''
let companyId = ''
let userId = ''
let brokerId = ''
let truckId = ''
let driverId = ''

const nonce = Math.random().toString(36).slice(2, 8)
const WEEK = weekOf(new Date(Date.UTC(2026, 7, 12)))
const DAY = 86_400_000
const NOW = new Date(Date.UTC(2026, 11, 21, 12))

const inOrg = <T>(fn: (tx: TxClient) => Promise<T>): Promise<T> =>
  withOrg(organizationId, fn, {
    attribution: { userId, ip: null, userAgent: 'closed-record.test' },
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

beforeAll(async () => {
  owner = retryingClient(process.env.DIRECT_DATABASE_URL!)
  organizationId = (
    await owner.organization.create({
      data: { name: `Closed ${nonce}`, slug: `closed-${nonce}` },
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
      data: { email: `closed-${nonce}@example.test`, name: 'Closed Tester' },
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
        unitNumber: `C-${nonce}`,
        vin: `VINC${nonce}0000000`,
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

const CTX = { today: '2026-12-22', zones: ['America/Chicago'] }

/** Ids of `ids` a `where` matches, through the list's own composition. */
const listed = (ids: string[], query: Record<string, string>) =>
  inOrg(async (tx) =>
    (
      await tx.load.findMany({
        where: {
          AND: [
            { id: { in: ids } },
            listWhere(
              loadListWhere(
                readLoadListParams(query),
                companyScopeFilter([]),
                CTX,
              ),
            ),
          ],
        },
        select: { id: true },
      })
    )
      .map((row) => row.id)
      .sort(),
  )

/** The SQL count for `query`, over loads tagged `tag`. */
const counted = (query: Record<string, string>, tab?: 'needsCrew') =>
  inOrg(async (tx) =>
    (await loadCountGroups(tx, readLoadListParams(query), [], CTX))
      .filter((group) => (tab === 'needsCrew' ? group.needsCrew : true))
      .reduce((sum, group) => sum + group.n, 0),
  )

const sorted = (ids: string[]) => [...ids].sort()

describe('closed records and Needs crew', () => {
  const names = [
    'open',
    'voidInvoice',
    'posted',
    'invoiced',
    'paid',
    'factored',
    'datatruck',
  ] as const
  const id: Record<(typeof names)[number], string> = {
    open: '',
    voidInvoice: '',
    posted: '',
    invoiced: '',
    paid: '',
    factored: '',
    datatruck: '',
  }
  const CLOSED = [
    'posted',
    'invoiced',
    'paid',
    'factored',
    'datatruck',
  ] as const
  const OPEN = ['open', 'voidInvoice'] as const
  const tag = `CR-${nonce}`

  beforeAll(async () => {
    // POSTED FIRST AND ALONE: the batch takes every settleable load in its
    // week, so nothing else may be settleable when it opens.
    id.posted = await trip(driverId, WEEK)
    const opened = await inOrg((tx) =>
      openBatch(tx, {
        organizationId,
        period: WEEK,
        statementDate: WEEK.end,
        companyId,
      }),
    )
    if (!opened.ok) throw new Error('the batch did not open')
    const finalised = await inOrg((tx) =>
      finaliseBatch(tx, opened.batchId, userId),
    )
    if (!finalised.ok) throw new Error('the batch did not post')
    await owner.load.update({
      where: { id: id.posted },
      data: { truckId: null, referenceNumber: `${tag}-posted` },
    })

    for (const name of names) {
      if (name === 'posted') continue
      const load = await bareLoad(`${tag}-${name}`)
      // Finished, rated, driven — and no truck: the seat Needs crew is for.
      await owner.load.update({
        where: { id: load },
        data: { driverId, operationalStatus: 'POD_RECEIVED' },
      })
      id[name] = load
    }
    await invoiceFor(id.invoiced, false)
    await invoiceFor(id.paid, true)
    await invoiceFor(id.voidInvoice, false)
    await owner.invoice.updateMany({
      where: { lines: { some: { loadId: id.voidInvoice } } },
      data: { status: 'VOID' },
    })
    await owner.load.update({
      where: { id: id.factored },
      data: { billingStatus: 'FILED_WITH_FACTOR', filedAt: NOW },
    })
    await owner.load.update({
      where: { id: id.datatruck },
      data: { billingStatus: 'CLOSED_IN_DATATRUCK' },
    })
  }, 180_000)

  const all = () => names.map((name) => id[name])
  const of = (list: readonly (typeof names)[number][]) =>
    sorted(list.map((name) => id[name]))

  it('Needs crew leaves every closed record out, in Prisma and in its SQL count', async () => {
    expect(await listed(all(), { tab: 'needsCrew' })).toEqual(of(OPEN))
    const direct = await inOrg((tx) =>
      tx.load.findMany({
        where: { id: { in: all() }, ...needsCrewWhere() },
        select: { id: true },
      }),
    )
    expect(sorted(direct.map((row) => row.id))).toEqual(of(OPEN))
    expect(await counted({ ref: tag }, 'needsCrew')).toBe(OPEN.length)
  })

  it('Filters → "Closed, missing truck/driver" lists exactly the closed ones, and its count agrees', async () => {
    expect(await listed(all(), { crewClosed: '1' })).toEqual(of(CLOSED))
    expect(await counted({ ref: tag, crewClosed: '1' })).toBe(CLOSED.length)
    // Every tab under it: Needs crew is empty, All loads is the set.
    expect(await counted({ ref: tag, crewClosed: '1' }, 'needsCrew')).toBe(0)
  })

  it('a closed record with both seats filled is in neither', async () => {
    await owner.load.update({
      where: { id: id.invoiced },
      data: { truckId },
    })
    try {
      expect(await listed(all(), { crewClosed: '1' })).toEqual(
        sorted(CLOSED.filter((n) => n !== 'invoiced').map((n) => id[n])),
      )
      expect(await listed(all(), { tab: 'needsCrew' })).toEqual(of(OPEN))
    } finally {
      await owner.load.update({
        where: { id: id.invoiced },
        data: { truckId: null },
      })
    }
  })

  it('the dashboard\'s "Finished with no driver" counts what its view lists', async () => {
    const tile = await inOrg((tx) => needsYouCounts(tx, [], NOW))
    const view = await inOrg((tx) =>
      tx.load.count({ where: unassignedFinishedWhere() }),
    )
    expect(tile.counts.unassignedFinished).toBe(view)
    const inView = await inOrg((tx) =>
      tx.load.findMany({
        where: { id: { in: all() }, ...unassignedFinishedWhere() },
        select: { id: true },
      }),
    )
    expect(sorted(inView.map((row) => row.id))).toEqual(of(OPEN))
  })

  it("the Prisma predicate, its SQL and Void's refusals give one answer per load", async () => {
    const prisma = await inOrg((tx) =>
      tx.load.findMany({
        where: { id: { in: all() }, ...closedRecordWhere() },
        select: { id: true },
      }),
    )
    const sql = await inOrg((tx) =>
      tx.$queryRaw<{ id: string }[]>(
        Prisma.sql`SELECT l."id" FROM "Load" l
          WHERE l."id" = ANY(${all()}::text[]) AND ${CLOSED_RECORD_SQL}`,
      ),
    )
    const preview = await run('OWNER', { step: 'preview', ids: all() })
    if (preview.kind !== 'preview') throw new Error(preview.kind)
    expect(sorted(prisma.map((row) => row.id))).toEqual(of(CLOSED))
    expect(sorted(sql.map((row) => row.id))).toEqual(of(CLOSED))
    expect(sorted(preview.plan.refused.map((load) => load.id))).toEqual(
      of(CLOSED),
    )
  })
})
