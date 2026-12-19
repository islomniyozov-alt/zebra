import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { retryingClient } from '../retrying-client'
import { txReader, withOrg, type TxClient } from '@/lib/tenancy'
import { createBroker } from '@/lib/brokers'
import { LOAD_WRITE_TIMEOUT_MS, createLoad } from '@/lib/loads'
import { listedAuthorities } from '@/lib/companies'
import { viewContext } from '@/lib/load-views'
import { listWhere, loadListWhere, readLoadListParams } from '@/lib/load-list'
import { readLoadListData, readLoadListExport } from '@/lib/load-list-page'
import { readBillingTab } from '@/lib/billing-tabs'
import { zoneMidnight } from '@/lib/stop-time'
import type { PrismaClient } from '@/generated/prisma/client'

// ---------------------------------------------------------------------------
// THE ALL LOADS SEARCH, BOTH SPELLINGS, AGAINST REAL POSTGRES (TMS §7.4 v11.74).
//
// Two loads: the TARGET carries a value in every field the search reads, and
// the DECOY carries a near miss in each — one character off, the next day,
// the next cent. Every term is asked of the Prisma spelling (the export,
// Accounting's billing tabs) and of the SQL spelling (the page's rows and
// counts); each must answer the expected loads, by load, and the two must
// agree. A term expected to find something finds something: both sides > 0.
// ---------------------------------------------------------------------------

let owner: PrismaClient
let organizationId = ''
let userId = ''
const nonce = Math.random().toString(36).slice(2, 8)
const NOW = new Date('2026-12-19T18:00:00Z')
const CHI = 'America/Chicago'
const ids: Record<'target' | 'decoy', string> = { target: '', decoy: '' }

const inOrg = <T>(fn: (tx: TxClient) => Promise<T>): Promise<T> =>
  withOrg(organizationId, fn, {
    attribution: { userId, ip: null, userAgent: 'load-search.test' },
    maxWaitMs: 20_000,
    timeoutMs: LOAD_WRITE_TIMEOUT_MS,
  })

beforeAll(async () => {
  owner = retryingClient(process.env.DIRECT_DATABASE_URL!)
  const organization = await owner.organization.create({
    data: {
      name: `Load search ${nonce}`,
      slug: `load-search-${nonce}`,
      maxCompanies: 2,
      companies: {
        create: [
          { name: `Alpha Haul ${nonce}`, timezone: CHI, isDefault: true },
          { name: `Bravo Haul ${nonce}`, timezone: CHI },
        ],
      },
    },
    include: { companies: { orderBy: { name: 'asc' } } },
  })
  organizationId = organization.id
  const alpha = organization.companies[0]!
  const bravo = organization.companies[1]!
  const user = await owner.user.create({
    data: { email: `load-search-${nonce}@example.test`, name: 'Searcher' },
  })
  userId = user.id
  await owner.membership.create({
    data: { userId, organizationId, role: 'OWNER' },
  })

  const side = async (
    key: 'target' | 'decoy',
    companyId: string,
    v: {
      customer: string
      first: string
      last: string
      truck: string
      trailer: string
      ref: string
      po: string
      bol: string
      pickupName: string
      pickupCity: string
      deliveryCity: string
      deliveryRef: string
      location: string
      facilityCode: string
      pickup: string
      delivery: string
      linehaul: number
      total: number
    },
  ) => {
    const customerId = (
      await inOrg((tx) =>
        createBroker(tx, organizationId, { name: v.customer }),
      )
    ).id
    const driver = await owner.driver.create({
      data: {
        organizationId,
        companyId,
        firstName: v.first,
        lastName: v.last,
      },
    })
    const truck = await owner.truck.create({
      data: { organizationId, companyId, unitNumber: v.truck },
    })
    const trailer = await owner.trailer.create({
      data: { organizationId, companyId, unitNumber: v.trailer },
    })
    const location = await owner.location.create({
      data: {
        organizationId,
        name: v.location,
        facilityCode: v.facilityCode,
      },
    })
    const load = await inOrg((tx) =>
      createLoad(
        tx,
        organizationId,
        {
          companyId,
          customerId,
          referenceNumber: v.ref,
          poNumber: v.po,
          bolNumber: v.bol,
          driverId: driver.id,
          truckId: truck.id,
          trailerId: trailer.id,
          stops: [
            {
              type: 'PICKUP',
              locationId: location.id,
              name: v.pickupName,
              city: v.pickupCity,
              state: 'TX',
              scheduledAt: zoneMidnight(v.pickup, CHI),
            },
            {
              type: 'DELIVERY',
              city: v.deliveryCity,
              state: 'TN',
              referenceNumber: v.deliveryRef,
              scheduledAt: zoneMidnight(v.delivery, CHI),
            },
          ],
        },
        { byUserId: userId },
      ),
    )
    // The money and the states are fixtures, set directly.
    await owner.load.update({
      where: { id: load.id },
      data: {
        linehaulCents: v.linehaul,
        totalRevenueCents: v.total,
        operationalStatus: 'DELIVERED',
        billingStatus: key === 'target' ? 'PARTIALLY_PAID' : 'UNINVOICED',
      },
    })
    ids[key] = load.id
    return { load, customerId, companyId }
  }

  const target = await side('target', alpha.id, {
    customer: `Kestrel Freight ${nonce}`,
    first: 'Dilshod',
    last: `Nazarov${nonce}`,
    truck: `T4471${nonce}`,
    trailer: `TR5309${nonce}`,
    ref: `T-115HXB4HH${nonce}`,
    po: `PO88213${nonce}`,
    bol: `BOL66120${nonce}`,
    pickupName: `DFW6${nonce}`,
    pickupCity: `Fortworth${nonce}`,
    deliveryCity: `Memphis${nonce}`,
    deliveryRef: `DEL4410${nonce}`,
    location: `Haslet dock ${nonce}`,
    facilityCode: `HSLX${nonce}`,
    pickup: '2026-11-21',
    delivery: '2026-11-23',
    linehaul: 179_142,
    total: 185_000,
  })
  await side('decoy', bravo.id, {
    customer: `Osprey Lines ${nonce}`,
    first: 'Rustam',
    last: `Karimov${nonce}`,
    truck: `T4472${nonce}`,
    trailer: `TR5308${nonce}`,
    ref: `T-115HXB4HJ${nonce}`,
    po: `PO88214${nonce}`,
    bol: `BOL66121${nonce}`,
    pickupName: `ONT8${nonce}`,
    pickupCity: `Ontario${nonce}`,
    deliveryCity: `Dallas${nonce}`,
    deliveryRef: `DEL4411${nonce}`,
    location: `Rialto yard ${nonce}`,
    facilityCode: `RLTY${nonce}`,
    pickup: '2026-11-22',
    delivery: '2026-11-24',
    linehaul: 179_143,
    total: 185_100,
  })

  // The target is on a live invoice; a DELETED invoice carries the decoy's
  // number-alike, which must find nothing.
  const invoice = await owner.invoice.create({
    data: {
      organizationId,
      companyId: target.companyId,
      customerId: target.customerId,
      invoiceNumber: `INV7731${nonce}`,
      totalCents: 185_000,
      balanceCents: 120_055,
    },
  })
  await owner.invoiceLine.create({
    data: {
      organizationId,
      invoiceId: invoice.id,
      loadId: ids.target,
      description: 'Linehaul',
      unitCents: 185_000,
      amountCents: 185_000,
    },
  })
  const gone = await owner.invoice.create({
    data: {
      organizationId,
      companyId: target.companyId,
      customerId: target.customerId,
      invoiceNumber: `INV7732${nonce}`,
      totalCents: 300_000,
      balanceCents: 300_000,
      deletedAt: new Date(),
    },
  })
  await owner.invoiceLine.create({
    data: {
      organizationId,
      invoiceId: gone.id,
      loadId: ids.decoy,
      description: 'Linehaul',
      unitCents: 300_000,
      amountCents: 300_000,
    },
  })
}, 300_000)

afterAll(async () => {
  await owner.organization
    .delete({ where: { id: organizationId } })
    .catch(() => {})
  await owner.user.delete({ where: { id: userId } }).catch(() => {})
  await owner.$disconnect()
})

type Key = 'target' | 'decoy'
const keysOf = (found: readonly string[]): Key[] =>
  (['decoy', 'target'] as const).filter((key) => found.includes(ids[key]))

/** One term through both spellings, and a tab when given. */
async function search(ref: string, tab?: string) {
  const query = tab ? { ref, tab } : { ref }
  return inOrg(async (tx) => {
    const ctx = viewContext(await listedAuthorities(tx, []), NOW)
    const params = readLoadListParams(query)
    const prisma = await tx.load.findMany({
      where: listWhere(loadListWhere(params, {}, ctx)),
      select: { id: true },
    })
    const page = await readLoadListData(txReader(tx), [], params, {
      page: 1,
      pageSize: 100,
      now: NOW,
      locale: 'en-US',
      userId,
    })
    return {
      prisma: keysOf(prisma.map((row) => row.id)),
      sql: keysOf(page.rows.map((row) => row.id)),
      tabCount: page.counts.tabs[(tab ?? 'all') as 'all'],
    }
  })
}

const CASES: [string, string, Key[]][] = [
  ['load number', '', []], // filled in below from the target's own number
  ['trip / reference', `T-115HXB4HH${nonce}`, ['target']],
  ['reference, lower case and partial', `115hxb4hh${nonce}`, ['target']],
  ['PO', `PO88213${nonce}`, ['target']],
  ['BOL', `BOL66120${nonce}`, ['target']],
  ['customer / broker', `Kestrel`, ['target']],
  ['authority', `Alpha`, ['target']],
  ['driver, first then last', `Dilshod Nazarov${nonce}`, ['target']],
  ['driver, last then first', `Nazarov${nonce} Dilshod`, ['target']],
  ['truck #', `T4471${nonce}`, ['target']],
  ['trailer #', `TR5309${nonce}`, ['target']],
  ['pickup facility name', `DFW6${nonce}`, ['target']],
  ['pickup city', `Fortworth${nonce}`, ['target']],
  ['delivery city', `memphis${nonce}`, ['target']],
  ['delivery PU/DEL number', `DEL4410${nonce}`, ['target']],
  ['saved location name', `Haslet`, ['target']],
  ['saved facility code', `HSLX${nonce}`, ['target']],
  ['invoice number', `INV7731${nonce}`, ['target']],
  ['rate to the cent', '1791.42', ['target']],
  ['rate as a whole dollar, with a comma', '1,791', ['decoy', 'target']],
  ['rate with a dollar sign', '$1791.42', ['target']],
  ['total', '1,850.00', ['target']],
  ['invoice balance', '1200.55', ['target']],
  ['pickup date with the year', '11/21/2026', ['target']],
  ['delivery date without the year', '11/23', ['target']],
  ['ISO date', '2026-11-22', ['decoy']],
  ['two words, both on the target', `Kestrel Memphis${nonce}`, ['target']],
]

const NEAR_MISSES: [string, string][] = [
  ['the next reference', `T-115HXB4HK${nonce}`],
  ['the next PO', `PO88215${nonce}`],
  ['the next truck', `T4473${nonce}`],
  ['the next invoice number', `INV7733${nonce}`],
  ["a deleted invoice's number", `INV7732${nonce}`],
  ["a deleted invoice's amount", '3,000.00'],
  ['the next cent', '1791.44'],
  ['the next dollar', '1,793'],
  ['a bare number is not an amount', '179142'],
  ['a day with nothing on it', '11/25/2026'],
  ['two people, one on each load', `Dilshod Karimov${nonce}`],
  ['two words, one on each load', `Kestrel Dallas${nonce}`],
]

describe('every field type is found, and both spellings agree', () => {
  it.each(CASES.slice(1))(
    '%s: %s',
    async (_name, term, expected) => {
      const found = await search(term)
      expect(found.prisma).toEqual(expected)
      expect(found.sql).toEqual(expected)
      expect(found.prisma.length).toBeGreaterThan(0)
    },
    120_000,
  )

  it('load number', async () => {
    const target = await owner.load.findUniqueOrThrow({
      where: { id: ids.target },
      select: { loadNumber: true },
    })
    const decoy = await owner.load.findUniqueOrThrow({
      where: { id: ids.decoy },
      select: { loadNumber: true },
    })
    // Asked with the authority's name, so the other authority's load of the
    // same number (each counts its own) is not an answer too.
    const found = await search(`${target.loadNumber} Alpha`)
    expect(found.prisma).toEqual(['target'])
    expect(found.sql).toEqual(['target'])
    expect(decoy.loadNumber).not.toBe('')
  }, 120_000)
})

describe('a near miss is not found, by either spelling', () => {
  it.each(NEAR_MISSES)(
    '%s: %s',
    async (_name, term) => {
      const found = await search(term)
      expect(found.prisma).toEqual([])
      expect(found.sql).toEqual([])
    },
    120_000,
  )
})

describe('the same box on the Delivered and Unpaid tabs, and its counts', () => {
  it.each([
    ['delivered', 'Kestrel', ['target']],
    ['unpaid', 'Kestrel', ['target']],
    ['delivered', '1,791', ['decoy', 'target']],
    ['unpaid', `Karimov${nonce}`, ['decoy']],
  ] as const)(
    '%s, %s',
    async (tab, term, expected) => {
      const found = await search(term, tab)
      expect(found.prisma).toEqual(expected)
      expect(found.sql).toEqual(expected)
      expect(found.tabCount).toBe(expected.length)
      expect(found.tabCount).toBeGreaterThan(0)
    },
    120_000,
  )

  it('the export and Accounting’s billing tab read the same search', async () => {
    const { exported, billing } = await inOrg(async (tx) => {
      const exported = await readLoadListExport(
        tx,
        { userId, companyScopes: [] },
        readLoadListParams({ ref: `Kestrel 1,791` }),
        NOW,
      )
      const billing = await readBillingTab(
        tx,
        [],
        'partiallyPaid',
        { ref: `Kestrel 1,791` },
        viewContext(await listedAuthorities(tx, []), NOW),
        { now: NOW, locale: 'en-US' },
      )
      return { exported, billing }
    })
    expect(exported.rowCount).toBe(1)
    expect(keysOf(billing.map((row) => row.id))).toEqual(['target'])
  }, 120_000)
})
