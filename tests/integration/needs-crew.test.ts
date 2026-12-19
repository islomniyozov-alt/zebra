import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { retryingClient } from '../retrying-client'
import { withOrg, type TxClient } from '@/lib/tenancy'
import { LOAD_WRITE_TIMEOUT_MS } from '@/lib/loads'
import { assignNeedsCrew, type Actor, type CrewChoice } from '@/lib/needs-crew'
import { needsCrewWhere } from '@/lib/load-tabs'
import { loadCountGroups } from '@/lib/load-list-counts'
import { readLoadListParams } from '@/lib/load-list'
import { dropOrganization, seedOrganization, type OrgFixture } from './fixtures'
import type { PrismaClient } from '@/generated/prisma/client'

// ---------------------------------------------------------------------------
// ALL LOADS → NEEDS CREW AGAINST THE DATABASE (TMS §6.7 v11.76, migration 84).
//
// Through zebra_app and row-level security: a finished load is seated and its
// file names remembered; a live one goes through the dispatch guard; a filled
// seat is never moved; and the tab's SQL count is its Prisma rows.
// ---------------------------------------------------------------------------

let owner: PrismaClient
let org: OrgFixture
const nonce = Math.random().toString(36).slice(2, 8)

const run = <T>(fn: (tx: TxClient, actor: Actor) => Promise<T>): Promise<T> =>
  withOrg(
    org.organizationId,
    (tx) => fn(tx, { organizationId: org.organizationId, userId: org.userId }),
    {
      attribution: { userId: org.userId, ip: null, userAgent: 'needs-crew' },
      maxWaitMs: 15_000,
      timeoutMs: LOAD_WRITE_TIMEOUT_MS,
    },
  )

const assign = (choices: CrewChoice[]) => assignNeedsCrew(run, choices)

async function newLoad(
  status: 'POD_RECEIVED' | 'BOOKED',
  extra: {
    driverId?: string
    relayDriverNames?: string[]
    relayTractors?: string[]
  },
) {
  const customerId = org.ids.customer![0]!
  return owner.load.create({
    data: {
      organizationId: org.organizationId,
      companyId: org.companyId,
      loadNumber: `NC-${nonce}-${Math.random().toString(36).slice(2, 6)}`,
      customerId,
      operationalStatus: status,
      linehaulCents: 100_000,
      totalRevenueCents: 100_000,
      ...extra,
    },
    select: { id: true, loadNumber: true },
  })
}

beforeAll(async () => {
  owner = retryingClient(process.env.DIRECT_DATABASE_URL!)
  org = await seedOrganization(owner, 'needsCrew', nonce)
}, 180_000)

afterAll(async () => {
  await owner.tripCrewAlias.deleteMany({
    where: { organizationId: org.organizationId },
  })
  await dropOrganization(owner, org)
  await owner.$disconnect()
})

describe('a finished load', () => {
  it('is seated directly, keeps its status, and remembers the file’s one name and each plate', async () => {
    const driverId = org.ids.driver![0]!
    const truckId = org.ids.truck![0]!
    const load = await newLoad('POD_RECEIVED', {
      relayDriverNames: [`Nodir Ergashev ${nonce}`],
      relayTractors: [`PA${nonce} / PB${nonce}`],
    })
    const result = await assign([{ loadId: load.id, driverId, truckId }])
    expect(result.refused).toEqual([])
    expect(result.assigned.map((row) => row.loadId)).toEqual([load.id])
    expect(result.remembered).toBe(3)

    const after = await owner.load.findUniqueOrThrow({
      where: { id: load.id },
      select: { driverId: true, truckId: true, operationalStatus: true },
    })
    expect(after).toEqual({
      driverId,
      truckId,
      operationalStatus: 'POD_RECEIVED',
    })
    const history = await owner.loadAssignment.findMany({
      where: { loadId: load.id },
      select: { driverId: true, truckId: true, assignedByUserId: true },
    })
    expect(history).toEqual([
      { driverId, truckId, assignedByUserId: org.userId },
    ])
    const aliases = await owner.tripCrewAlias.findMany({
      where: { organizationId: org.organizationId },
      select: { column: true, value: true, driverId: true, truckId: true },
      orderBy: { value: 'asc' },
    })
    expect(aliases).toEqual(
      expect.arrayContaining([
        {
          column: 'DRIVER',
          value: `Nodir Ergashev ${nonce}`,
          driverId,
          truckId: null,
        },
        { column: 'TRUCK', value: `PA${nonce}`, driverId: null, truckId },
        { column: 'TRUCK', value: `PB${nonce}`, driverId: null, truckId },
      ]),
    )
  })

  it('a file that named two drivers is not guessed between', async () => {
    const load = await newLoad('POD_RECEIVED', {
      relayDriverNames: [`One ${nonce}`, `Two ${nonce}`],
    })
    const result = await assign([
      { loadId: load.id, driverId: org.ids.driver![0]!, truckId: null },
    ])
    expect(result.assigned.length).toBe(1)
    expect(result.remembered).toBe(0)
  })
})

describe('a filled seat', () => {
  it('is never moved; only the empty one is filled', async () => {
    const driverId = org.ids.driver![0]!
    const load = await newLoad('POD_RECEIVED', { driverId })
    const other = await owner.driver.create({
      data: {
        organizationId: org.organizationId,
        companyId: org.companyId,
        firstName: 'Other',
        lastName: nonce,
      },
      select: { id: true },
    })
    const result = await assign([
      { loadId: load.id, driverId: other.id, truckId: org.ids.truck![0]! },
    ])
    expect(result.refused).toEqual([])
    const after = await owner.load.findUniqueOrThrow({
      where: { id: load.id },
      select: { driverId: true, truckId: true },
    })
    expect(after.driverId).toBe(driverId)
    expect(after.truckId).toBe(org.ids.truck![0]!)
  })

  it('and a load with nothing empty chosen is refused by name', async () => {
    const load = await newLoad('POD_RECEIVED', {})
    const result = await assign([
      { loadId: load.id, driverId: null, truckId: null },
    ])
    expect(result.refused).toEqual([
      { loadId: load.id, loadNumber: load.loadNumber, why: 'nothing_to_fill' },
    ])
  })
})

describe('a live load', () => {
  it('goes through the dispatch guard: a conflict refuses it by name and writes nothing', async () => {
    // The fixture's own load holds this driver and truck with no stops — an
    // unbounded window, which overlaps every other (dispatch.ts).
    const load = await newLoad('BOOKED', {})
    const result = await assign([
      {
        loadId: load.id,
        driverId: org.ids.driver![0]!,
        truckId: org.ids.truck![0]!,
      },
    ])
    expect(result.assigned).toEqual([])
    expect(result.refused.map((r) => [r.loadId, r.why])).toEqual([
      [load.id, 'conflict'],
    ])
    const after = await owner.load.findUniqueOrThrow({
      where: { id: load.id },
      select: { driverId: true, truckId: true },
    })
    expect(after).toEqual({ driverId: null, truckId: null })
  })
})

describe('the tab counts what it lists', () => {
  it('the grouped SQL count equals the Prisma predicate’s rows, above zero', async () => {
    const { rows, counted } = await run(async (tx) => ({
      rows: await tx.load.count({ where: needsCrewWhere() }),
      counted: (
        await loadCountGroups(tx, readLoadListParams({}), [], {
          today: '2026-12-19',
          zones: ['America/Chicago'],
        })
      )
        .filter((group) => group.needsCrew)
        .reduce((sum, group) => sum + group.n, 0),
    }))
    expect(rows).toBeGreaterThan(0)
    expect(counted).toBe(rows)
  })
})
