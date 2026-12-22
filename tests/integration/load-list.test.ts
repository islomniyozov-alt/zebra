import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { retryingClient } from '../retrying-client'
import {
  companyScopeFilter,
  tenantReader,
  txReader,
  withOrg,
  type TxClient,
} from '@/lib/tenancy'
import { readyToInvoiceCount } from '@/lib/invoices'
import { createBroker } from '@/lib/brokers'
import { LOAD_WRITE_TIMEOUT_MS, createLoad } from '@/lib/loads'
import { listedAuthorities } from '@/lib/companies'
import { LOAD_VIEWS, viewContext, type LoadViewName } from '@/lib/load-views'
import {
  billingCountWhere,
  listWhere,
  loadListWhere,
  READY,
  readLoadListParams,
  readyCountWhere,
  statusCountWhere,
  tabCountWhere,
  viewCountWhere,
} from '@/lib/load-list'
import { LOAD_TABS } from '@/lib/load-tabs'
import {
  BILLING_LOAD_TABS,
  billingTabCounts,
  readBillingTab,
} from '@/lib/billing-tabs'
import { loadListCounts } from '@/lib/load-list-counts'
import {
  LOADS_GRID,
  readLoadListData,
  readLoadListExport,
} from '@/lib/load-list-page'
import { readLoadRows } from '@/lib/load-list-rows'
import { loadFilterLabels } from '@/lib/load-filter-options'
import { readDensity, readSavedViews } from '@/lib/preferences'
import { keyFor } from '@/lib/grid-columns'
import { createPrismaClient, prisma, statementsOf } from '@/lib/db'
import { zoneMidnight, zoneWallClock } from '@/lib/stop-time'
import type {
  LoadBillingStatus,
  LoadOperationalStatus,
  PrismaClient,
} from '@/generated/prisma/client'

// ---------------------------------------------------------------------------
// THE LOADS LIST'S VIEWS, AGAINST REAL POSTGRES (TMS-DESIGN-SYSTEM.md §6.7).
//
// THE OWNER'S TEST: each counted chip's number equals the rows the list shows
// for that view, BOTH ABOVE ZERO, on rows the seed never makes:
//
//   * an Eastern stop stored at midnight in New York, which a Chicago reading
//     puts on the day before;
//   * a Relay-shaped stop with no state, at 23:30 in its authority's New York
//     zone, which a UTC reading puts on the day after;
//   * a load with two deliveries in different weeks, where only the FINAL one
//     decides "delivers this week".
//
// Both sides go through `load-list.ts`, which is what the page calls, and the
// membership of each view is asserted by load, not by count, because two wrong
// sets can have the same size.
// ---------------------------------------------------------------------------

let owner: PrismaClient
let organizationId = ''
let userId = ''
let chicagoId = ''
let newYorkId = ''
let brokerId = ''
let driverId = ''
const nonce = Math.random().toString(36).slice(2, 8)

/** A fixed Wednesday, far from a DST change. Chicago's date is 2026-11-18. */
const NOW = new Date('2026-11-18T18:00:00Z')
const CHI = 'America/Chicago'
const NYC = 'America/New_York'

const inOrg = <T>(fn: (tx: TxClient) => Promise<T>): Promise<T> =>
  withOrg(organizationId, fn, {
    attribution: { userId, ip: null, userAgent: 'load-list.test' },
    maxWaitMs: 20_000,
    timeoutMs: LOAD_WRITE_TIMEOUT_MS,
  })

const ids: Record<string, string> = {}
const numbers: Record<string, string> = {}

interface Stop {
  type: 'PICKUP' | 'DELIVERY'
  state: string | null
  name?: string
  at: Date
}

async function book(
  key: string,
  companyId: string,
  stops: Stop[],
  status: LoadOperationalStatus,
  billing: LoadBillingStatus = 'UNINVOICED',
) {
  const load = await inOrg((tx) =>
    createLoad(
      tx,
      organizationId,
      {
        companyId,
        customerId: brokerId,
        stops: stops.map((stop) => ({
          type: stop.type,
          state: stop.state,
          city: stop.state ? 'City' : null,
          name: stop.name ?? null,
          scheduledAt: stop.at,
        })),
      },
      { byUserId: userId },
    ),
  )
  // The states are fixtures, set directly: the engine's transitions are not
  // what this file tests.
  await owner.load.update({
    where: { id: load.id },
    data: { operationalStatus: status, billingStatus: billing },
  })
  ids[key] = load.id
  numbers[key] = load.loadNumber
}

beforeAll(async () => {
  owner = retryingClient(process.env.DIRECT_DATABASE_URL!)
  const organization = await owner.organization.create({
    data: {
      name: `Load list ${nonce}`,
      slug: `load-list-${nonce}`,
      maxCompanies: 2,
      companies: {
        create: [
          { name: `Chicago ${nonce}`, timezone: CHI, isDefault: true },
          { name: `New York ${nonce}`, timezone: NYC },
        ],
      },
    },
    include: { companies: { orderBy: { name: 'asc' } } },
  })
  organizationId = organization.id
  chicagoId = organization.companies.find((c) => c.timezone === CHI)!.id
  newYorkId = organization.companies.find((c) => c.timezone === NYC)!.id

  const user = await owner.user.create({
    data: { email: `load-list-${nonce}@example.test`, name: 'List Tester' },
  })
  userId = user.id
  await owner.membership.create({
    data: { userId, organizationId, role: 'OWNER' },
  })
  brokerId = (
    await inOrg((tx) =>
      createBroker(tx, organizationId, { name: `Broker ${nonce}` }),
    )
  ).id
  driverId = (
    await owner.driver.create({
      data: {
        organizationId,
        companyId: chicagoId,
        firstName: 'Seat',
        lastName: `Two ${nonce}`,
      },
    })
  ).id

  // Upcoming: an Illinois pickup three days out.
  await book(
    'illinois',
    chicagoId,
    [
      { type: 'PICKUP', state: 'IL', at: zoneMidnight('2026-11-21', CHI) },
      { type: 'DELIVERY', state: 'TX', at: zoneMidnight('2026-11-22', CHI) },
    ],
    'BOOKED',
  )
  // Upcoming, ONLY IF DATED IN ITS AUTHORITY'S ZONE: no state, 23:30 in New
  // York on day seven, which is 04:30 UTC on day eight.
  await book(
    'relay',
    newYorkId,
    [
      {
        type: 'PICKUP',
        state: null,
        name: 'DFW6',
        at: zoneWallClock('2026-11-25', 23, 30, NYC),
      },
      {
        type: 'DELIVERY',
        state: null,
        name: 'MEM1',
        at: zoneWallClock('2026-11-26', 18, 0, NYC),
      },
    ],
    'BOOKED',
  )
  // Picks up today, ONLY IF DATED IN ITS STATE'S ZONE: midnight in New York is
  // 23:00 the day before in Chicago.
  await book(
    'eastern',
    chicagoId,
    [
      { type: 'PICKUP', state: 'NY', at: zoneMidnight('2026-11-18', NYC) },
      { type: 'DELIVERY', state: 'IL', at: zoneMidnight('2026-11-28', CHI) },
    ],
    'BOOKED',
  )
  // Not upcoming: day eight.
  await book(
    'dayEight',
    chicagoId,
    [
      { type: 'PICKUP', state: 'IL', at: zoneMidnight('2026-11-26', CHI) },
      { type: 'DELIVERY', state: 'TX', at: zoneMidnight('2026-11-27', CHI) },
    ],
    'BOOKED',
  )
  // Unpaid, and its FINAL delivery is this week (Sun 11-15 to Sat 11-21).
  await book(
    'owed',
    chicagoId,
    [
      { type: 'PICKUP', state: 'IL', at: zoneMidnight('2026-11-16', CHI) },
      { type: 'DELIVERY', state: 'TX', at: zoneMidnight('2026-11-20', CHI) },
    ],
    'DELIVERED',
    'UNINVOICED',
  )
  // Paid, so not unpaid. A delivery this week, but the FINAL one is next week.
  await book(
    'paid',
    chicagoId,
    [
      { type: 'PICKUP', state: 'IL', at: zoneMidnight('2026-11-16', CHI) },
      { type: 'DELIVERY', state: 'TX', at: zoneMidnight('2026-11-19', CHI) },
      { type: 'DELIVERY', state: 'OK', at: zoneMidnight('2026-11-23', CHI) },
    ],
    'DELIVERED',
    'PAID',
  )
  // Written off is a decision, not a debt.
  await book(
    'writtenOff',
    chicagoId,
    [
      { type: 'PICKUP', state: 'IL', at: zoneMidnight('2026-11-08', CHI) },
      { type: 'DELIVERY', state: 'TX', at: zoneMidnight('2026-11-10', CHI) },
    ],
    'POD_RECEIVED',
    'WRITTEN_OFF',
  )
  // Closed history: no queue counts it, and a date range still finds it.
  await book(
    'archive',
    chicagoId,
    [
      { type: 'PICKUP', state: 'IL', at: zoneMidnight('2026-11-11', CHI) },
      { type: 'DELIVERY', state: 'TX', at: zoneMidnight('2026-11-12', CHI) },
    ],
    'DELIVERED',
    'CLOSED_IN_DATATRUCK',
  )
  // Ready to invoice, and finished with nobody on it: POD in, a rate, no
  // invoice line, no seat. Its dates sit before every range below, so the only
  // views it joins are the ones it is for.
  await book(
    'ready',
    chicagoId,
    [
      { type: 'PICKUP', state: 'IL', at: zoneMidnight('2026-11-04', CHI) },
      { type: 'DELIVERY', state: 'TX', at: zoneMidnight('2026-11-05', CHI) },
    ],
    'POD_RECEIVED',
    'UNINVOICED',
  )
  await owner.load.update({
    where: { id: ids['ready']! },
    data: { linehaulCents: 120_000, totalRevenueCents: 120_000 },
  })
  // PRODUCTION'S SHAPE, AND THE ONE THAT CAUGHT A DEFECT ON DEV: direct-settled
  // freight whose billing COLUMN says READY_TO_INVOICE while the Ready
  // predicate refuses it. The grouped count once added the column's loads to
  // the predicate's under the one key and showed 1,603 against 849; the seed
  // makes no such row, so the agreement test agreed with the wrong number.
  await book(
    'relayReady',
    chicagoId,
    [
      { type: 'PICKUP', state: 'IL', at: zoneMidnight('2026-11-04', CHI) },
      { type: 'DELIVERY', state: 'TX', at: zoneMidnight('2026-11-05', CHI) },
    ],
    'POD_RECEIVED',
    'READY_TO_INVOICE',
  )
  await owner.load.update({
    where: { id: ids['relayReady']! },
    data: {
      linehaulCents: 90_000,
      totalRevenueCents: 90_000,
      directSettled: true,
    },
  })
  // THE SECOND PASS'S TABS (§6.7, 2026-11-16). Each status tab needs a load
  // the seed never makes in that state, dated before every range below so the
  // only views they join are the ones their states put them in.
  await book(
    'dispatched',
    chicagoId,
    [
      { type: 'PICKUP', state: 'IL', at: zoneMidnight('2026-11-01', CHI) },
      { type: 'DELIVERY', state: 'TX', at: zoneMidnight('2026-11-02', CHI) },
    ],
    'DISPATCHED',
  )
  // In transit, with a trailer, a zip and two documents — the second pass's
  // new cells, so the body's two spellings are compared on something.
  await book(
    'moving',
    chicagoId,
    [
      { type: 'PICKUP', state: 'IL', at: zoneMidnight('2026-11-01', CHI) },
      { type: 'DELIVERY', state: 'TX', at: zoneMidnight('2026-11-03', CHI) },
    ],
    'IN_TRANSIT',
  )
  const trailer = await owner.trailer.create({
    data: { organizationId, companyId: chicagoId, unitNumber: `T-${nonce}` },
  })
  await owner.load.update({
    where: { id: ids['moving']! },
    data: { trailerId: trailer.id },
  })
  await owner.loadStop.updateMany({
    where: { loadId: ids['moving']! },
    data: { postalCode: '60601' },
  })
  for (const type of ['POD', 'RATE_CONFIRMATION'] as const) {
    await owner.document.create({
      data: {
        organizationId,
        companyId: chicagoId,
        loadId: ids['moving']!,
        type,
        r2Key: `load-list-${nonce}-${type}`,
        filename: `${type}.pdf`,
        mimeType: 'application/pdf',
        sizeBytes: 1,
      },
    })
  }
  // Invoiced and partially paid: delivered and still owed, so both are Unpaid
  // too, and each is the one load its Billing → Invoice tab lists.
  await book(
    'invoiced',
    chicagoId,
    [
      { type: 'PICKUP', state: 'IL', at: zoneMidnight('2026-11-01', CHI) },
      { type: 'DELIVERY', state: 'TX', at: zoneMidnight('2026-11-02', CHI) },
    ],
    'DELIVERED',
    'INVOICED',
  )
  await book(
    'partial',
    chicagoId,
    [
      { type: 'PICKUP', state: 'IL', at: zoneMidnight('2026-11-01', CHI) },
      { type: 'DELIVERY', state: 'TX', at: zoneMidnight('2026-11-02', CHI) },
    ],
    'DELIVERED',
    'PARTIALLY_PAID',
  )
  // The driver sits in the second seat of one load and the first of another.
  await owner.load.update({
    where: { id: ids['illinois']! },
    data: { driverId },
  })
  await owner.load.update({
    where: { id: ids['relay']! },
    data: { coDriverId: driverId },
  })
}, 600_000)

afterAll(async () => {
  await owner.organization
    .delete({ where: { id: organizationId } })
    .catch(() => {})
  await owner.user.delete({ where: { id: userId } }).catch(() => {})
  await owner.$disconnect()
})

/** The ids the list shows for these URL params, and the chip's count. */
async function read(
  query: Record<string, string>,
  chip?: LoadViewName,
): Promise<{ listed: string[]; chipCount: number | null }> {
  return inOrg(async (tx) => {
    const ctx = viewContext(await listedAuthorities(tx, []), NOW)
    const where = loadListWhere(readLoadListParams(query), {}, ctx)
    const rows = await tx.load.findMany({
      where: listWhere(where),
      select: { id: true },
    })
    const listed = rows.map((row) => row.id)
    if (chip === undefined) return { listed, chipCount: null }
    // THE CHIP IS COUNTED FROM THE LIST WITH NO VIEW, as the page does.
    const bare = loadListWhere(
      readLoadListParams({ ...query, view: '' }),
      {},
      ctx,
    )
    const chipCount = await tx.load.count({
      where: viewCountWhere(bare, chip, ctx),
    })
    return { listed, chipCount }
  })
}

const keysOf = (listed: string[]) =>
  Object.keys(ids)
    .filter((key) => listed.includes(ids[key]!))
    .sort()

describe('each counted chip agrees with its list, both above zero', () => {
  it('Upcoming: booked, first pickup today through day seven', async () => {
    const { listed, chipCount } = await read({ view: 'upcoming' }, 'upcoming')
    expect(keysOf(listed)).toEqual(['eastern', 'illinois', 'relay'])
    expect(chipCount).toBe(listed.length)
    expect(chipCount).toBeGreaterThan(0)
  }, 300_000)

  it('Unpaid: delivered or POD in, and still owed', async () => {
    const { listed, chipCount } = await read({ view: 'unpaid' }, 'unpaid')
    expect(keysOf(listed)).toEqual([
      'invoiced',
      'owed',
      'partial',
      'ready',
      'relayReady',
    ])
    expect(chipCount).toBe(listed.length)
    expect(chipCount).toBeGreaterThan(0)
  }, 300_000)
})

// ---------------------------------------------------------------------------
// THE SECOND PASS (§6.7, owner's brief 2026-11-16): SIX TABS ON /loads, AND THE
// INVOICING CHIPS AS TABS OF BILLING → INVOICE. Each count equals its rows,
// both above zero, membership by load.
// ---------------------------------------------------------------------------

describe('each loads tab agrees with its list, both above zero', () => {
  const DELIVERED = [
    'archive',
    'invoiced',
    'owed',
    'paid',
    'partial',
    'ready',
    'relayReady',
    'writtenOff',
  ]
  // ALL LOADS IS EVERY FIXTURE, read when the case runs: `ids` fills in
  // `beforeAll`, after this block is collected.
  const EXPECTED: Record<string, string[]> = {
    upcoming: ['eastern', 'illinois', 'relay'],
    dispatched: ['dispatched'],
    inTransit: ['moving'],
    delivered: DELIVERED,
    unpaid: ['invoiced', 'owed', 'partial', 'ready', 'relayReady'],
  }

  it.each(['all', ...LOAD_TABS])(
    '%s',
    async (tab) => {
      const { listed } = await read(tab === 'all' ? {} : { tab })
      const counted = await inOrg(async (tx) => {
        const ctx = viewContext(await listedAuthorities(tx, []), NOW)
        // FROM A DIFFERENT TAB, as the page counts it: a tab's number ignores
        // the active tab.
        const counts = await loadListCounts(
          tx,
          readLoadListParams({
            tab: tab === 'dispatched' ? 'paid' : 'dispatched',
          }),
          [],
          ctx,
        )
        return counts.tabs[tab as keyof typeof counts.tabs]
      })
      expect(keysOf(listed)).toEqual(
        tab === 'all'
          ? Object.keys(ids).sort()
          : tab === 'needsCrew'
            ? // NEEDS CREW (§6.7 v11.76): no load here holds a truck, so every
              // one is missing a seat — except the closed records (v11.83):
              // the archive load, closed history, and the four whose billing
              // says an invoice exists. `closed-record.test.ts` holds the
              // predicate itself.
              Object.keys(ids)
                .filter(
                  (key) =>
                    ![
                      'archive',
                      'invoiced',
                      'partial',
                      'paid',
                      'writtenOff',
                    ].includes(key),
                )
                .sort()
            : EXPECTED[tab],
      )
      expect(counted).toBe(listed.length)
      expect(counted).toBeGreaterThan(0)
    },
    300_000,
  )
})

describe('each Billing → Invoice load tab agrees with its list, both above zero', () => {
  const EXPECTED: Record<(typeof BILLING_LOAD_TABS)[number], string[]> = {
    podReceived: ['ready', 'relayReady', 'writtenOff'],
    uninvoiced: [
      'dayEight',
      'dispatched',
      'eastern',
      'illinois',
      'moving',
      'owed',
      'ready',
      'relay',
    ],
    invoiced: ['invoiced'],
    partiallyPaid: ['partial'],
    paid: ['paid'],
  }

  it.each([...BILLING_LOAD_TABS])(
    '%s',
    async (tab) => {
      const { counted, rows } = await inOrg(async (tx) => {
        const ctx = viewContext(await listedAuthorities(tx, []), NOW)
        return {
          counted: (await billingTabCounts(tx, [], {}, ctx))[tab],
          rows: await readBillingTab(tx, [], tab, {}, ctx, {
            now: NOW,
            locale: 'en-US',
          }),
        }
      })
      const listed = rows.map((row) => row.id)
      expect(keysOf(listed)).toEqual(EXPECTED[tab])
      expect(counted).toBe(listed.length)
      expect(counted).toBeGreaterThan(0)
    },
    300_000,
  )

  it('narrows by authority as the chips did', async () => {
    const { counted, rows } = await inOrg(async (tx) => {
      const ctx = viewContext(await listedAuthorities(tx, []), NOW)
      const narrow = { company: newYorkId }
      return {
        counted: (await billingTabCounts(tx, [], narrow, ctx)).uninvoiced,
        rows: await readBillingTab(tx, [], 'uninvoiced', narrow, ctx, {
          now: NOW,
          locale: 'en-US',
        }),
      }
    })
    expect(keysOf(rows.map((row) => row.id))).toEqual(['relay'])
    expect(counted).toBe(1)
  }, 300_000)
})

describe('the date views read each stop on its own day', () => {
  it('Picks up today finds the New York midnight a Chicago reading misses', async () => {
    const { listed } = await read({ view: 'picksUpToday' })
    expect(keysOf(listed)).toEqual(['eastern'])
  }, 300_000)

  it('Delivers this week reads the FINAL delivery', async () => {
    const { listed } = await read({ view: 'deliversThisWeek' })
    expect(keysOf(listed)).toEqual(['owed'])
  }, 300_000)

  it('a pickup range finds the stateless stop on its authority-zone day', async () => {
    const { listed } = await read({
      pu_from: '2026-11-25',
      pu_to: '2026-11-25',
    })
    expect(keysOf(listed)).toEqual(['relay'])
  }, 300_000)

  it('a delivery range keeps the archive and the paid', async () => {
    const { listed } = await read({
      del_from: '2026-11-10',
      del_to: '2026-11-23',
    })
    // Illinois delivers on the 22nd and Paid's FINAL delivery is the 23rd, both
    // inside. The archive load is closed history, and a range keeps it.
    expect(keysOf(listed)).toEqual([
      'archive',
      'illinois',
      'owed',
      'paid',
      'writtenOff',
    ])
  }, 300_000)
})

describe('filters combine, and none overwrites another', () => {
  it('a reference search survives a view that carries its own OR', async () => {
    // `unassigned` is an OR over the two seats, and the search is an OR over
    // two columns. Spread into one object, the second replaced the first.
    const { listed } = await read({
      view: 'unassigned',
      ref: numbers['dayEight']!,
    })
    expect(keysOf(listed)).toEqual(['dayEight'])
  }, 300_000)

  it('the driver filter matches either seat', async () => {
    const { listed } = await read({ driver: driverId })
    expect(keysOf(listed)).toEqual(['illinois', 'relay'])
  }, 300_000)

  // THE SEARCH BOX READS NAMES TOO (TMS §7.4 v11.52, Uktam item 2): the
  // driver in either seat and the customer, beside number and reference.
  it('a search by a driver name finds either seat, and by the customer finds all', async () => {
    const { listed } = await read({ ref: `Two ${nonce}` })
    expect(keysOf(listed)).toEqual(['illinois', 'relay'])
    const { listed: byCustomer } = await read({ ref: `broker ${nonce}` })
    expect(byCustomer).toHaveLength(Object.keys(ids).length)
    const { listed: none } = await read({ ref: `nobody-${nonce}` })
    expect(none).toEqual([])
  }, 300_000)

  it('the broker filter narrows to the broker', async () => {
    const { listed } = await read({ customer: brokerId })
    expect(listed).toHaveLength(Object.keys(ids).length)
    const { listed: none } = await read({ customer: 'no-such-broker' })
    expect(none).toEqual([])
  }, 300_000)
})

// ---------------------------------------------------------------------------
// CHAIN TWO (2026-10-09): THE GROUPED STATEMENT, THE EXPORT, THE BUDGET.
// ---------------------------------------------------------------------------

/** A Prisma `groupBy` result as a record, zeros left out like the SQL's. */
const byKey = <K extends string>(
  rows: readonly ({ _count: { _all: number } } & Record<K, string>)[],
  key: K,
): Record<string, number> =>
  Object.fromEntries(rows.map((row) => [row[key], row._count._all]))

/**
 * Every number the bar shows, two ways: the one grouped SQL statement the page
 * runs, and the Prisma predicates the rows are defined by.
 */
async function bothWays(query: Record<string, string>) {
  return inOrg(async (tx) => {
    const ctx = viewContext(await listedAuthorities(tx, []), NOW)
    const params = readLoadListParams(query)
    const where = loadListWhere(params, {}, ctx)
    const sql = await loadListCounts(tx, params, [], ctx)
    const tabs = Object.fromEntries(
      await Promise.all(
        (['all', ...LOAD_TABS] as const).map(async (tab) => [
          tab,
          await tx.load.count({
            where: tabCountWhere(where, tab === 'all' ? undefined : tab, ctx),
          }),
        ]),
      ),
    )
    const [matching, status, billing, ready, upcoming, unpaid] =
      await Promise.all([
        tx.load.count({ where: listWhere(where) }),
        tx.load.groupBy({
          by: ['operationalStatus'],
          where: statusCountWhere(where),
          _count: { _all: true },
        }),
        tx.load.groupBy({
          by: ['billingStatus'],
          where: billingCountWhere(where),
          _count: { _all: true },
        }),
        tx.load.count({ where: readyCountWhere(where) }),
        tx.load.count({ where: viewCountWhere(where, 'upcoming', ctx) }),
        tx.load.count({ where: viewCountWhere(where, 'unpaid', ctx) }),
      ])
    // THE PAGE'S RULE SINCE THE COUNTS WENT IN: the Ready chip is the
    // predicate's count, and the column value of the same name is not a chip.
    const prismaBilling = byKey(billing, 'billingStatus')
    delete prismaBilling[READY]
    if (ready > 0) prismaBilling[READY] = ready
    return {
      sql,
      prisma: {
        status: byKey(status, 'operationalStatus'),
        billing: prismaBilling,
        upcoming,
        unpaid,
        tabs,
        matching,
      },
    }
  })
}

/** Filters crossed with every view, so a drift fails by the view's name. */
const FILTER_SETS: Record<string, string>[] = [
  {},
  { status: 'BOOKED' },
  { status: 'POD_RECEIVED' },
  { billing: 'UNINVOICED' },
  { billing: READY },
  // The second pass's tabs, a status tab and a view tab (§6.7, 2026-11-16).
  { tab: 'delivered' },
  { tab: 'upcoming' },
]

describe('the grouped statement agrees with the predicates, one case per view', () => {
  const views = Object.keys(LOAD_VIEWS) as LoadViewName[]

  it.each(views)(
    '%s',
    async (view) => {
      let seen = 0
      for (const filters of FILTER_SETS) {
        const { sql, prisma } = await bothWays({ view, ...filters })
        expect(sql, `${view} ${JSON.stringify(filters)}`).toEqual(prisma)
        seen += prisma.matching
      }
      // NOT VACUOUS: every view lists something in at least one filter set, so
      // agreement is never 0 = 0 for a view.
      expect(seen, `${view} listed nothing in any filter set`).toBeGreaterThan(
        0,
      )
    },
    600_000,
  )

  it('and with no view, the broker and the driver set', async () => {
    const sets: Record<string, string>[] = [
      {},
      { customer: brokerId },
      { driver: driverId },
      { ref: numbers['owed']! },
    ]
    for (const filters of sets) {
      const { sql, prisma } = await bothWays(filters)
      expect(sql, JSON.stringify(filters)).toEqual(prisma)
    }
  }, 600_000)

  // THE TWO RANGES ARE BASE FILTERS (v11.64): every tab, chip and the footer
  // honour them, in SQL as in Prisma, alone, together, and under a tab.
  it('and the pickup and delivery ranges, alone, together and under a tab', async () => {
    const pickup = { pu_from: '2026-11-01', pu_to: '2026-11-30' }
    const delivery = { del_from: '2026-11-10', del_to: '2026-11-23' }
    let seen = 0
    for (const filters of [
      pickup,
      delivery,
      { ...pickup, ...delivery },
      { ...delivery, tab: 'delivered' },
      { ...delivery, view: 'unpaid' },
    ]) {
      const { sql, prisma } = await bothWays(filters)
      expect(sql, JSON.stringify(filters)).toEqual(prisma)
      seen += prisma.matching
    }
    expect(seen).toBeGreaterThan(0)
  }, 600_000)
})

describe('the export is the list, every row of it', () => {
  it.each<Record<string, string>>([
    {},
    { view: 'unpaid' },
    { view: 'upcoming' },
    { driver: '' },
    { del_from: '2026-11-10', del_to: '2026-11-23' },
  ])(
    'export row count equals the list for %j, above zero',
    async (query) => {
      const { listed } = await read(query)
      const exported = await inOrg((tx) =>
        readLoadListExport(
          tx,
          { userId, companyScopes: [] },
          readLoadListParams(query),
          NOW,
        ),
      )
      expect(exported.rowCount).toBe(listed.length)
      expect(exported.rowCount).toBeGreaterThan(0)
      // A header and one line per row, CRLF-separated with a trailing break.
      const lines = exported.body.replace(/^﻿/, '').split('\r\n')
      expect(lines.filter((line) => line !== '')).toHaveLength(
        exported.rowCount + 1,
      )
      // The person's visible columns, in order, as codes.
      expect(
        lines[0]!.startsWith(
          'load_number,reference,status,broker,driver,truck,trailer,authority',
        ),
      ).toBe(true)
    },
    300_000,
  )

  it('names the file by the view and the default authority’s day', async () => {
    const unpaid = await inOrg((tx) =>
      readLoadListExport(
        tx,
        { userId, companyScopes: [] },
        readLoadListParams({ view: 'unpaid' }),
        NOW,
      ),
    )
    expect(unpaid.filename).toBe('zebra-loads-unpaid-2026-11-18.csv')
    const forged = await inOrg((tx) =>
      readLoadListExport(
        tx,
        { userId, companyScopes: [] },
        readLoadListParams({ view: 'x"; evil' }),
        NOW,
      ),
    )
    expect(forged.filename).toBe('zebra-loads-all-2026-11-18.csv')
  }, 300_000)
})

// ---------------------------------------------------------------------------
// THE PAGE'S TWO CALLS (§6.7 v11.10).
//
// `readLoadListData` reads the head (authorities, preferences, labels) and the
// body (rows, warnings, every chip) through a `TenantReader`, and its rows are
// a SECOND SPELLING of `readLoadRows(listWhere(…))` built from the counts'
// SQL fragments. So the Prisma reads are the reference here, view by view and
// filter by filter, through both transports — and the page is TWO statements
// as `zebra_app`, which is the budget this block used to state as "at most
// one counting statement".
// ---------------------------------------------------------------------------

async function byPrisma(query: Record<string, string>, page = 1, size = 100) {
  return inOrg(async (tx) => {
    const authorities = await listedAuthorities(tx, [])
    const ctx = viewContext(authorities, NOW)
    const params = readLoadListParams(query)
    const where = loadListWhere(params, {}, ctx)
    const columns = await tx.userPreference.findFirst({
      where: { userId, key: keyFor(LOADS_GRID) },
      select: { value: true, organizationId: true },
    })
    return {
      rows: await readLoadRows(tx, listWhere(where), {
        skip: (page - 1) * size,
        take: size,
        now: NOW,
        locale: 'en-US',
      }),
      counts: await loadListCounts(tx, params, [], ctx),
      authorities,
      ctx,
      filterLabels: await loadFilterLabels(tx, {
        customer: params.customer,
        driver: params.driver,
      }),
      savedViews: await readSavedViews(tx, userId, 'loads'),
      density: await readDensity(tx, userId),
      columnsRow: columns,
    }
  })
}

describe('the page’s two calls read what the Prisma reads read', () => {
  it('for every view, every filter set, and filters with a view, through both transports', async () => {
    // A STORED DENSITY AND A SAVED VIEW, so the preferences have something to
    // read and another user's rows would be told apart.
    await owner.userPreference.createMany({
      data: [
        { organizationId, userId, key: 'density', value: 'compact' },
        {
          organizationId,
          userId,
          key: 'view.loads',
          value: [{ name: 'Mine', slug: 'mine', query: 'view=unpaid' }],
        },
      ],
    })
    // EVERY VIEW ONCE, EVERY FILTER SET ONCE, AND TWO CROSSINGS — not the full
    // product, which ran 572 s on its own; each fragment is exercised on both
    // sides by a case of its own, and the counts' block above crosses them.
    const cases: Record<string, string>[] = [
      ...Object.keys(LOAD_VIEWS).map((view) => ({ view })),
      ...FILTER_SETS,
      { customer: brokerId },
      { driver: driverId },
      { ref: numbers['owed']! },
      { pu_from: '2026-11-01', pu_to: '2026-11-30', billing: READY },
      // BOTH RANGES AT ONCE, beside a view and a tab (v11.64).
      {
        pu_from: '2026-11-01',
        pu_to: '2026-11-30',
        del_from: '2026-11-10',
        del_to: '2026-11-30',
        view: 'unpaid',
        tab: 'delivered',
      },
      // THE OLD URL, from a saved view or a bookmark, still opens its range.
      { view: 'delivery', from: '2026-11-10', to: '2026-11-23' },
      { view: 'upcoming', status: 'BOOKED' },
    ]
    let nonEmpty = 0
    for (const [index, query] of cases.entries()) {
      const params = readLoadListParams(query)
      const options = {
        page: 1,
        pageSize: 100,
        now: NOW,
        locale: 'en-US',
        userId,
      }
      const expected = await byPrisma(query)
      const viaReader = await readLoadListData(
        tenantReader(prisma, organizationId),
        [],
        params,
        options,
      )
      expect(viaReader, `${JSON.stringify(query)} via the reader`).toEqual(
        expected,
      )
      // THE OTHER TRANSPORT ON EVERY FOURTH CASE: `$queryRaw` hands back
      // Dates and bigints where the reader hands back JSON.
      if (index % 4 === 0) {
        const inTx = await inOrg((tx) =>
          readLoadListData(txReader(tx), [], params, options),
        )
        expect(inTx, `${JSON.stringify(query)} in a transaction`).toEqual(
          expected,
        )
      }
      if (expected.rows.length > 0) nonEmpty += 1
    }
    // NOT VACUOUS: most cases list something, and the labels were read.
    expect(nonEmpty).toBeGreaterThan(cases.length / 2)
    const labelled = await readLoadListData(
      tenantReader(prisma, organizationId),
      [],
      readLoadListParams({ customer: brokerId, driver: driverId }),
      { page: 1, pageSize: 100, now: NOW, locale: 'en-US', userId },
    )
    expect(labelled.filterLabels.customer).toBeTruthy()
    expect(labelled.filterLabels.driver).toBeTruthy()
    expect(labelled.density).toBe('compact')
  }, 600_000)

  it('pages the same rows, newest booking first', async () => {
    for (const page of [1, 2, 3]) {
      const expected = await byPrisma({}, page, 4)
      const got = await readLoadListData(
        tenantReader(prisma, organizationId),
        [],
        readLoadListParams({}),
        { page, pageSize: 4, now: NOW, locale: 'en-US', userId },
      )
      expect(got.rows, `page ${page}`).toEqual(expected.rows)
      expect(got.rows.length, `page ${page}`).toBeGreaterThan(0)
    }
  }, 300_000)

  it('is TWO statements as zebra_app, and another organization reads none of these loads', async () => {
    const options = {
      page: 1,
      pageSize: 100,
      now: NOW,
      locale: 'en-US',
      userId,
    }
    const client = createPrismaClient(process.env.DATABASE_URL!)
    try {
      const at = statementsOf(client)!
      const data = await readLoadListData(
        tenantReader(client, organizationId),
        [],
        readLoadListParams({}),
        options,
      )
      expect(statementsOf(client)! - at).toBe(2)
      expect(data.rows.length).toBeGreaterThan(0)
    } finally {
      await client.$disconnect()
    }
    const other = await owner.organization.create({
      data: { name: `Load list other ${nonce}`, slug: `load-list-o-${nonce}` },
    })
    try {
      const asThem = tenantReader(prisma, other.id)
      const theirs = await readLoadListData(
        asThem,
        [],
        readLoadListParams({}),
        options,
      )
      expect(theirs.rows).toEqual([])
      expect(theirs.counts.matching).toBe(0)
    } finally {
      await owner.organization.delete({ where: { id: other.id } })
    }
  }, 300_000)
})

// ---------------------------------------------------------------------------
// TWO SCREENS, ONE READY NUMBER (owner's follow-up of 2026-10-10).
//
// `/accounting/invoices` counts its Ready tab through `readyToInvoiceCount`
// (the Prisma predicate); the `/loads` chip counts it in the grouped SQL
// statement. Direct-settled freight is excluded by both, and the fixture that
// proves it is `relayReady`: POD in, a rate, billing COLUMN READY_TO_INVOICE,
// direct-settled. It must be in neither number.
// ---------------------------------------------------------------------------

describe('the Ready number is the same on /accounting and /loads', () => {
  it.each([
    ['every authority', () => [] as string[]],
    ['one authority', () => [chicagoId]],
  ])(
    '%s, both above zero, direct-settled in neither',
    async (_, scopes) => {
      const companyScopes = scopes()
      const { chip, tab } = await inOrg(async (tx) => {
        const ctx = viewContext(await listedAuthorities(tx, companyScopes), NOW)
        const counts = await loadListCounts(
          tx,
          readLoadListParams({}),
          companyScopes,
          ctx,
        )
        return {
          chip: counts.billing[READY] ?? 0,
          tab: await readyToInvoiceCount(tx, companyScopeFilter(companyScopes)),
        }
      })
      expect(chip).toBe(tab)
      expect(tab).toBeGreaterThan(0)
      // Membership, not just size: the one ready load, and not the Relay one.
      const { listed } = await read({ billing: READY })
      expect(keysOf(listed)).toEqual(['ready'])
      expect(tab).toBe(1)
    },
    300_000,
  )
})
