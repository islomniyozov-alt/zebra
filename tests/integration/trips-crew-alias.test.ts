import { existsSync, readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { retryingClient } from '../retrying-client'
import { withOrg } from '@/lib/tenancy'
import { LOAD_WRITE_TIMEOUT_MS } from '@/lib/loads'
import { parseTripsCsv } from '@/lib/trips-csv'
import { planTrips, type PlannedTrip } from '@/lib/trips-import'
import { resolveTripCrew } from '@/lib/trips-writer'
import { saveTripCrewAlias } from '@/lib/trips-crew-alias'
import {
  crewSeatFor,
  groupCrewRefusals,
  tractorValues,
  type CrewSeat,
} from '@/lib/trips-crew'
import { nameKey } from '@/lib/name-key'
import { plateKey } from '@/lib/ordered-match'
import type { PrismaClient } from '@/generated/prisma/client'

// ---------------------------------------------------------------------------
// THE CREW ON THE RELAY TRIPS PREVIEW, AGAINST REAL POSTGRES (TMS §7.15 part
// 2, v11.71; migration 80). What the node tests cannot reach: the roster read
// in either order, inactive drivers, a slashed registration, and the alias a
// person saves — read back through row-level security on the next resolve.
//
// AND THE AGREEMENT ON THE DECEMBER EXPORT. Two claims, both from the brief:
// the seated count RISES once a person answers the rows, and NO trip is
// seated to a driver or truck the row did not name — by name in either order,
// by unit, by a plate or a part of one — unless a person chose it for a value
// the row carries.
// ---------------------------------------------------------------------------

let owner: PrismaClient
let organizationId = ''
let companyId = ''
let userId = ''
const nonce = Math.random().toString(36).slice(2, 8)
const N = nonce.toUpperCase()

const inOrg = <T>(fn: Parameters<typeof withOrg<T>>[1]): Promise<T> =>
  withOrg(organizationId, fn, {
    attribution: { userId, ip: null, userAgent: 'trips-crew-alias.test' },
    maxWaitMs: 20_000,
    timeoutMs: LOAD_WRITE_TIMEOUT_MS,
  })

const ids = {
  reversed: '',
  inactive: '',
  removed: '',
  payee: '',
  slashedTruck: '',
  plainTruck: '',
}

beforeAll(async () => {
  owner = retryingClient(process.env.DIRECT_DATABASE_URL!)
  organizationId = (
    await owner.organization.create({
      data: { name: `Crew ${nonce}`, slug: `crew-${nonce}` },
    })
  ).id
  companyId = (
    await owner.company.create({
      data: { organizationId, name: `Crew Carrier ${nonce}` },
    })
  ).id
  userId = (
    await owner.user.create({
      data: { email: `crew-${nonce}@example.test`, name: 'Crew Tester' },
    })
  ).id
  await owner.membership.create({
    data: { userId, organizationId, role: 'OWNER' },
  })
  const driver = (firstName: string, lastName: string, extra = {}) =>
    owner.driver
      .create({
        data: {
          organizationId,
          companyId,
          firstName,
          lastName,
          ...extra,
        },
      })
      .then((d) => d.id)
  ids.reversed = await driver('Yusuf', `Sultonzoda${N}`)
  ids.inactive = await driver('Old', `Hand${N}`, { status: 'INACTIVE' })
  ids.removed = await driver('Gone', `Away${N}`, { deletedAt: new Date() })
  ids.payee = await driver('Referral', `Payee${N}`, { kind: 'PAYEE' })
  ids.slashedTruck = (
    await owner.truck.create({
      data: {
        organizationId,
        companyId,
        unitNumber: `U1${N}`,
        plate: `PF${N}/IRP`,
      },
    })
  ).id
  ids.plainTruck = (
    await owner.truck.create({
      data: {
        organizationId,
        companyId,
        unitNumber: `U2${N}`,
        plate: `Q${N}`,
      },
    })
  ).id
}, 300_000)

afterAll(async () => {
  await owner.organization
    .delete({ where: { id: organizationId } })
    .catch(() => {})
  await owner.user.delete({ where: { id: userId } }).catch(() => {})
  await owner.$disconnect()
})

const trip = (driverNames: string[], tractorIds: string[]): PlannedTrip =>
  ({
    tripId: `T-${nonce}`,
    stops: [],
    totalMiles: null,
    emptyMiles: null,
    driverNames,
    trailerIds: [],
    tractorIds,
    cancelledLegs: 0,
    stage: 'finished',
  }) as unknown as PlannedTrip

async function seatOf(driverNames: string[], tractorIds: string[]) {
  const t = trip(driverNames, tractorIds)
  return inOrg(async (tx) => crewSeatFor(t, await resolveTripCrew(tx, [t])))
}

describe('the roster, read the ways Relay prints it', () => {
  it('matches a driver written last name first', async () => {
    const seat = await seatOf([`SULTONZODA${N} yusuf`], [])
    expect(seat).toMatchObject({ kind: 'seated', driverId: ids.reversed })
  })

  it('matches an inactive driver, and names them inactive', async () => {
    const t = trip([`Old Hand${N}`], [])
    const { seat, target } = await inOrg(async (tx) => {
      const resolve = await resolveTripCrew(tx, [t])
      return {
        seat: crewSeatFor(t, resolve),
        target: resolve.targetOf!('driver', ids.inactive),
      }
    })
    expect(seat).toMatchObject({ kind: 'seated', driverId: ids.inactive })
    expect(target).toEqual({
      id: ids.inactive,
      label: `Old Hand${N}`,
      inactive: true,
    })
  })

  it('does not match a removed driver or a payee', async () => {
    for (const name of [`Gone Away${N}`, `Referral Payee${N}`]) {
      const seat = await seatOf([name], [])
      expect(seat).toMatchObject({
        kind: 'refused',
        reasons: [{ why: 'matches_nobody' }],
      })
    }
  })

  it('matches a part of a slashed registration', async () => {
    const seat = await seatOf([], [`PF${N}`])
    expect(seat).toMatchObject({
      kind: 'seated',
      truckId: ids.slashedTruck,
      truckKey: 'plate',
    })
  })

  it('seats a slashed file value when one half matches', async () => {
    const seat = await seatOf([], [`NOPE${N} / Q${N}`])
    expect(seat).toMatchObject({ kind: 'seated', truckId: ids.plainTruck })
  })

  it('refuses a slashed file value that lands on two trucks, naming both', async () => {
    const seat = await seatOf([], [`PF${N} / Q${N}`])
    expect(seat.kind).toBe('refused')
    if (seat.kind !== 'refused') return
    expect(seat.reasons[0]).toMatchObject({
      why: 'file_disagrees',
      candidates: [`U1${N}`, `U2${N}`],
    })
  })
})

describe('Use this and Leave unseated, remembered', () => {
  const save = (
    column: 'driver' | 'truck',
    value: string,
    targetId: string | null,
  ) =>
    inOrg((tx) =>
      saveTripCrewAlias(
        tx,
        organizationId,
        { column, value, targetId },
        userId,
      ),
    )

  it('refuses an empty value and a target that is not a driver here', async () => {
    expect(await save('driver', '   ', ids.reversed)).toEqual({
      ok: false,
      reason: 'empty_value',
    })
    for (const target of [ids.plainTruck, ids.removed, ids.payee, 'nope']) {
      expect(await save('driver', `Someone ${N}`, target)).toEqual({
        ok: false,
        reason: 'unknown_target',
      })
    }
    expect(await save('truck', `ZZ${N}`, ids.reversed)).toEqual({
      ok: false,
      reason: 'unknown_target',
    })
  })

  it('seats the next resolve from the choice, by the matcher key', async () => {
    const value = `Iskandar K Ibragimov${N}`
    expect(await save('driver', value, ids.reversed)).toEqual({ ok: true })
    // The file's next spelling of the same words, by `nameKey`.
    const seat = await seatOf([`  iskandar k  IBRAGIMOV${N} `], [])
    expect(seat).toMatchObject({ kind: 'seated', driverId: ids.reversed })

    expect(await save('truck', `P1-27${N}`, ids.plainTruck)).toEqual({
      ok: true,
    })
    const truck = await seatOf([], [`p127${N}`])
    expect(truck).toMatchObject({
      kind: 'seated',
      truckId: ids.plainTruck,
      truckKey: 'alias',
    })
  })

  it('a second choice replaces the first: Leave unseated is no seat and no refusal', async () => {
    const value = `Iskandar K Ibragimov${N}`
    expect(await save('driver', value, null)).toEqual({ ok: true })
    const seat = await seatOf([value], [])
    expect(seat).toEqual({
      kind: 'seated',
      driverId: null,
      truckId: null,
      truckKey: null,
    })
    const rows = await owner.tripCrewAlias.findMany({
      where: { organizationId, column: 'DRIVER' },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ driverId: null, chosenByUserId: userId })
  })

  it('a choice whose driver was since removed is asked again', async () => {
    const value = `Will Leave${N}`
    const leaving = await owner.driver.create({
      data: {
        organizationId,
        companyId,
        firstName: 'Will',
        lastName: `Leaver${N}`,
      },
    })
    expect(await save('driver', value, leaving.id)).toEqual({ ok: true })
    await owner.driver.update({
      where: { id: leaving.id },
      data: { deletedAt: new Date() },
    })
    const seat = await seatOf([value], [])
    expect(seat).toMatchObject({
      kind: 'refused',
      reasons: [{ why: 'matches_nobody' }],
    })
  })

  it('the database refuses a DRIVER row pointing at a truck', async () => {
    await expect(
      owner.tripCrewAlias.create({
        data: {
          organizationId,
          column: 'DRIVER',
          value: 'x',
          valueKey: `x${nonce}`,
          truckId: ids.plainTruck,
        },
      }),
    ).rejects.toThrow(/TripCrewAlias_target_matches_column|check constraint/i)
  })
})

// ── THE AGREEMENT, ON THE DECEMBER EXPORT ──────────────────────────────────
// The corpus is gitignored, so CI and a fresh clone skip this; it runs where
// the file is, which is where the brief was measured.
const DECEMBER = 'corpus/relay-trips/Trips_1217_1715-7c3d.csv'

describe.skipIf(!existsSync(DECEMBER))('the December export', () => {
  let trips: PlannedTrip[] = []
  let org = ''
  let orgCompany = ''

  const inDecember = <T>(fn: Parameters<typeof withOrg<T>>[1]): Promise<T> =>
    withOrg(org, fn, {
      attribution: { userId, ip: null, userAgent: 'trips-crew-alias.test' },
      maxWaitMs: 20_000,
      timeoutMs: LOAD_WRITE_TIMEOUT_MS,
    })

  beforeAll(async () => {
    trips = planTrips(
      parseTripsCsv(readFileSync(DECEMBER, 'utf8')).legs,
      'trip',
    ).trips
    org = (
      await owner.organization.create({
        data: { name: `December ${nonce}`, slug: `december-${nonce}` },
      })
    ).id
    orgCompany = (
      await owner.company.create({
        data: { organizationId: org, name: `December Carrier ${nonce}` },
      })
    ).id
    // A ROSTER BUILT FROM THE FILE, one shape per name in turn: written last
    // name first, written as is but INACTIVE, and a near spelling (a middle
    // name the file leaves out) that only a person may choose. Trucks the
    // same: a slashed registration holding the value, or a near plate.
    const names = [
      ...new Map(
        trips.flatMap((t) => t.driverNames).map((n) => [nameKey(n), n]),
      ).values(),
    ]
    const roster = names.map((name, i) => {
      const words = name.trim().split(/\s+/)
      const first = words[0]!
      const last = words.slice(1).join(' ') || 'X'
      const shape = i % 3
      return {
        organizationId: org,
        companyId: orgCompany,
        firstName: shape === 0 ? last : first,
        lastName: shape === 0 ? first : shape === 1 ? last : `Middle ${last}`,
        ...(shape === 1 ? { status: 'INACTIVE' as const } : {}),
      }
    })
    await owner.driver.createMany({ data: roster })
    const values = [
      ...new Map(
        trips
          .flatMap((t) => tractorValues(t.tractorIds))
          .map((v) => [plateKey(v), v]),
      ).values(),
    ]
    await owner.truck.createMany({
      data: values.map((value, i) => ({
        organizationId: org,
        companyId: orgCompany,
        unitNumber: `D${i}-${nonce}`,
        plate: i % 2 === 0 ? `${value}/IRP` : `${value}9`,
      })),
    })
  }, 300_000)

  afterAll(async () => {
    await owner.organization.delete({ where: { id: org } }).catch(() => {})
  })

  const seatedCount = (seats: CrewSeat[]) =>
    seats.filter(
      (s) => s.kind === 'seated' && (s.driverId !== null || s.truckId !== null),
    ).length

  /** Every seat is one the row named, or one a person chose for its value. */
  async function assertNamedByTheRow(seats: CrewSeat[]) {
    const [drivers, trucks, aliases] = await Promise.all([
      owner.driver.findMany({ where: { organizationId: org } }),
      owner.truck.findMany({ where: { organizationId: org } }),
      owner.tripCrewAlias.findMany({ where: { organizationId: org } }),
    ])
    const chose = (column: 'DRIVER' | 'TRUCK', key: string, id: string) =>
      aliases.some(
        (a) =>
          a.column === column &&
          a.valueKey === key &&
          (column === 'DRIVER' ? a.driverId : a.truckId) === id,
      )
    let checked = 0
    seats.forEach((seat, i) => {
      if (seat.kind !== 'seated') return
      const t = trips[i]!
      if (seat.driverId !== null) {
        const d = drivers.find((x) => x.id === seat.driverId)!
        const own = [
          nameKey(`${d.firstName} ${d.lastName}`),
          nameKey(`${d.lastName} ${d.firstName}`),
        ]
        const keys = t.driverNames.map(nameKey)
        expect(
          keys.some((k) => own.includes(k) || chose('DRIVER', k, d.id)),
          `${t.tripId}: ${t.driverNames.join(' / ')} seated to ${d.firstName} ${d.lastName}`,
        ).toBe(true)
        checked += 1
      }
      if (seat.truckId !== null) {
        const tr = trucks.find((x) => x.id === seat.truckId)!
        const own = new Set(
          [tr.unitNumber, tr.plate ?? '', ...(tr.plate ?? '').split('/')]
            .map(plateKey)
            .filter((k) => k !== ''),
        )
        const keys = tractorValues(t.tractorIds).map(plateKey)
        expect(
          keys.some((k) => own.has(k) || chose('TRUCK', k, tr.id)),
          `${t.tripId}: ${t.tractorIds.join(' / ')} seated to ${tr.unitNumber} · ${tr.plate}`,
        ).toBe(true)
        checked += 1
      }
    })
    // An invariant over nothing proves nothing.
    expect(checked).toBeGreaterThan(100)
  }

  it('seats more once a person answers the rows, and never a seat the row did not name', async () => {
    const before = await inDecember(async (tx) => {
      const resolve = await resolveTripCrew(tx, trips)
      const seats = trips.map((t) => crewSeatFor(t, resolve))
      return { seats, groups: groupCrewRefusals(seats, resolve) }
    })
    await assertNamedByTheRow(before.seats)
    const answerable = before.groups.filter((g) => g.suggestions.length > 0)
    expect(answerable.length).toBeGreaterThan(0)

    // Use this on every row that offers a match — what the person would do.
    for (const group of answerable) {
      const saved = await inDecember((tx) =>
        saveTripCrewAlias(
          tx,
          org,
          {
            column: group.column,
            value: group.value,
            targetId: group.suggestions[0]!.id,
          },
          userId,
        ),
      )
      expect(saved).toEqual({ ok: true })
    }

    const after = await inDecember(async (tx) => {
      const resolve = await resolveTripCrew(tx, trips)
      const seats = trips.map((t) => crewSeatFor(t, resolve))
      return { seats, groups: groupCrewRefusals(seats, resolve) }
    })
    await assertNamedByTheRow(after.seats)
    expect(seatedCount(after.seats)).toBeGreaterThan(seatedCount(before.seats))
    expect(after.groups.length).toBeLessThan(before.groups.length)
  }, 300_000)
})
