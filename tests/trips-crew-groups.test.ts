import { describe, expect, it } from 'vitest'
import { plateKey } from '@/lib/ordered-match'
import {
  crewNameKey,
  crewSeatFor,
  groupCrewRefusals,
  plateIndex,
  tractorValues,
  type CrewAlias,
  type CrewResolvers,
  type CrewSeat,
} from '@/lib/trips-crew'

// ---------------------------------------------------------------------------
// THE CREW ON THE RELAY TRIPS PREVIEW (TMS §7.15 part 2, v11.71; owner's brief
// 2026-12-17). The December export's crew list was 198 lines for 26 distinct
// values. These pin the four moves that shrink it without seating a guess:
// a slashed truck value is a list, an alias a person chose decides first, two
// trucks are still refused by name, and what is left is one row per value.
// ---------------------------------------------------------------------------

const trucks = [
  { id: 'trk_1', unit: '1047', plate: 'P1270469' },
  { id: 'trk_2', unit: '1048', plate: '426544' },
  { id: 'trk_3', unit: '1049', plate: 'P1270470' },
]

function resolver(
  extra: Partial<CrewResolvers> = {},
  aliases: Record<string, CrewAlias> = {},
): CrewResolvers {
  return {
    driverIdsFor: (name) =>
      crewNameKey(name) === 'ali karimov' ? ['drv_1'] : [],
    truckIdsFor: (unit) =>
      trucks.filter((t) => t.unit === unit.trim()).map((t) => t.id),
    truckIdsByPlate: (plate) =>
      trucks
        .filter((t) => plateKey(t.plate) === plateKey(plate))
        .map((t) => t.id),
    truckUnitOf: (id) => trucks.find((t) => t.id === id)?.unit ?? id,
    aliasFor: (column, value) =>
      aliases[
        `${column}|${column === 'truck' ? plateKey(value) : crewNameKey(value)}`
      ],
    ...extra,
  }
}

describe('a tractor cell is a list', () => {
  it('splits on the slash and drops a repeat by plate key', () => {
    expect(tractorValues(['P1270469 / 426544'])).toEqual(['P1270469', '426544'])
    expect(tractorValues(['P1270469', 'p1-270469', ' 426544 '])).toEqual([
      'P1270469',
      '426544',
    ])
    expect(tractorValues([' / ', ''])).toEqual([])
  })

  it('seats a slashed value when one half matches and the other matches nobody', () => {
    const seat = crewSeatFor(
      { driverNames: [], tractorIds: ['P1270469 / 999999'] },
      resolver(),
    )
    expect(seat).toEqual({
      kind: 'seated',
      driverId: null,
      truckId: 'trk_1',
      truckKey: 'plate',
    })
  })

  it('seats legs naming the unit and the plate of the SAME truck', () => {
    const seat = crewSeatFor(
      { driverNames: [], tractorIds: ['1047', 'P1270469'] },
      resolver(),
    )
    expect(seat.kind).toBe('seated')
    if (seat.kind !== 'seated') return
    expect(seat.truckId).toBe('trk_1')
  })

  it('REFUSES a value list that lands on two different trucks, naming both', () => {
    const seat = crewSeatFor(
      { driverNames: [], tractorIds: ['P1270469 / 426544'] },
      resolver(),
    )
    expect(seat).toEqual({
      kind: 'refused',
      reasons: [
        {
          column: 'truck',
          value: 'P1270469 / 426544',
          why: 'file_disagrees',
          candidates: ['1047', '1048'],
          candidateIds: ['trk_1', 'trk_2'],
        },
      ],
    })
  })

  it('names every value when none of them matches', () => {
    const seat = crewSeatFor(
      { driverNames: [], tractorIds: ['X1 / X2'] },
      resolver(),
    )
    expect(seat.kind).toBe('refused')
    if (seat.kind !== 'refused') return
    expect(seat.reasons.map((r) => [r.value, r.why])).toEqual([
      ['X1', 'matches_nobody'],
      ['X2', 'matches_nobody'],
    ])
  })
})

describe("the roster's registration is a list too", () => {
  // Dev's fleet stores "44254PF/IRP"; Relay prints "44254PF". 26 trips of the
  // December export named three such trucks and matched nobody.
  const index = plateIndex(
    [
      { id: 'trk_a', plate: '44254PF/IRP' },
      { id: 'trk_b', plate: '43625PF / IRP' },
      { id: 'trk_c', plate: 'P1270460' },
    ],
    [{ id: 'trk_c', from: 'OLD1/OLD2', to: 'P1270460' }],
  )

  it('indexes each part of a slashed plate, and the whole', () => {
    expect(index.get(plateKey('44254PF'))).toEqual(['trk_a'])
    expect(index.get(plateKey('43625PF'))).toEqual(['trk_b'])
    expect(index.get(plateKey('44254PF/IRP'))).toEqual(['trk_a'])
    expect(index.get(plateKey('OLD2'))).toEqual(['trk_c'])
  })

  it('a part two trucks share lists both, so the matcher refuses it', () => {
    expect(index.get(plateKey('IRP'))).toEqual(['trk_a', 'trk_b'])
  })

  it('a plate with no slash is indexed once, as before', () => {
    expect(index.get(plateKey('P1270460'))).toEqual(['trk_c'])
  })
})

describe('a choice a person saved decides first', () => {
  it('an alias seats a driver the roster does not name that way', () => {
    const seat = crewSeatFor(
      { driverNames: ['Iskandar K Ibragimov'], tractorIds: [] },
      resolver({}, { 'driver|iskandar k ibragimov': { id: 'drv_9' } }),
    )
    expect(seat).toEqual({
      kind: 'seated',
      driverId: 'drv_9',
      truckId: null,
      truckKey: null,
    })
  })

  it('an alias seats a truck and says so', () => {
    const seat = crewSeatFor(
      { driverNames: [], tractorIds: ['ZZ 0001'] },
      resolver({}, { 'truck|ZZ0001': { id: 'trk_3' } }),
    )
    expect(seat).toEqual({
      kind: 'seated',
      driverId: null,
      truckId: 'trk_3',
      truckKey: 'alias',
    })
  })

  it('Leave unseated seats nobody AND is not asked again', () => {
    const seat = crewSeatFor(
      { driverNames: ['Nobody Known'], tractorIds: ['ZZ 0001'] },
      resolver(
        {},
        {
          'driver|nobody known': { id: null },
          'truck|ZZ0001': { id: null },
        },
      ),
    )
    expect(seat).toEqual({
      kind: 'seated',
      driverId: null,
      truckId: null,
      truckKey: null,
    })
  })

  it('an alias beats a name that would have matched two', () => {
    const seat = crewSeatFor(
      { driverNames: ['J Smith'], tractorIds: [] },
      resolver(
        { driverIdsFor: () => ['drv_a', 'drv_b'] },
        { 'driver|j smith': { id: 'drv_b' } },
      ),
    )
    expect(seat.kind).toBe('seated')
    if (seat.kind !== 'seated') return
    expect(seat.driverId).toBe('drv_b')
  })
})

describe('the crew list is one row per distinct value', () => {
  const refused = (
    ...reasons: Extract<CrewSeat, { kind: 'refused' }>['reasons']
  ): CrewSeat => ({ kind: 'refused', reasons })
  const seated: CrewSeat = {
    kind: 'seated',
    driverId: 'drv_1',
    truckId: null,
    truckKey: null,
  }

  it('counts trips per value, groups by the matcher key, most trips first', () => {
    const groups = groupCrewRefusals(
      [
        refused({ column: 'truck', value: 'P1-270470', why: 'matches_nobody' }),
        refused(
          { column: 'truck', value: 'p1270470', why: 'matches_nobody' },
          {
            column: 'driver',
            value: 'YUSUF Sultonzodi',
            why: 'matches_nobody',
          },
        ),
        refused({ column: 'truck', value: 'P1270470', why: 'matches_nobody' }),
        refused({
          column: 'driver',
          value: 'yusuf  sultonzodi',
          why: 'matches_nobody',
        }),
        seated,
      ],
      resolver(),
    )
    expect(groups.map((g) => [g.column, g.value, g.trips])).toEqual([
      ['truck', 'P1-270470', 3],
      ['driver', 'YUSUF Sultonzodi', 2],
    ])
  })

  it('a value counts once per trip even if two refusals name it', () => {
    const groups = groupCrewRefusals(
      [
        refused(
          { column: 'truck', value: 'X1', why: 'matches_nobody' },
          { column: 'truck', value: 'x-1', why: 'matches_nobody' },
        ),
      ],
      resolver(),
    )
    expect(groups).toHaveLength(1)
    expect(groups[0]!.trips).toBe(1)
  })

  it('suggests the closest match for nobody, and both for two', () => {
    const target = (id: string) => ({
      id,
      label: `label ${id}`,
      inactive: id === 'drv_old',
    })
    const groups = groupCrewRefusals(
      [
        refused({
          column: 'driver',
          value: 'Karimov Ali',
          why: 'matches_nobody',
        }),
        refused({
          column: 'truck',
          value: '1024',
          why: 'matches_two',
          key: 'unit',
          candidates: ['1024', '1024'],
          candidateIds: ['trk_a', 'trk_b'],
        }),
        refused({ column: 'truck', value: 'QQ', why: 'matches_nobody' }),
      ],
      resolver({
        targetOf: (_column, id) => target(id),
        closestFor: (column) =>
          column === 'driver' ? target('drv_old') : null,
      }),
    )
    const by = (value: string) => groups.find((g) => g.value === value)!
    expect(by('Karimov Ali').suggestions).toEqual([
      { id: 'drv_old', label: 'label drv_old', inactive: true },
    ])
    expect(by('1024').suggestions.map((s) => s.id)).toEqual(['trk_a', 'trk_b'])
    expect(by('QQ').suggestions).toEqual([])
  })

  it('a file that disagrees with itself on a NAME suggests nothing — no guess', () => {
    const groups = groupCrewRefusals(
      [refused({ column: 'driver', value: 'A / B', why: 'file_disagrees' })],
      resolver({
        closestFor: () => ({ id: 'x', label: 'x', inactive: false }),
      }),
    )
    expect(groups[0]!.suggestions).toEqual([])
  })
})
