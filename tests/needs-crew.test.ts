import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { aliasesFor, crewChoicesFrom } from '@/lib/needs-crew'
import { LOAD_TABS, needsCrewWhere, tabWhere } from '@/lib/load-tabs'
import { inTab, type CountGroup } from '@/lib/load-list-counts'
import { fileCrewOf } from '@/lib/trips-writer'
import { translator } from '@/lib/i18n'

// ---------------------------------------------------------------------------
// ALL LOADS → NEEDS CREW (TMS §6.7 v11.76, owner's brief 2026-12-19).
// ---------------------------------------------------------------------------

describe('the tab', () => {
  it('is the seventh, after Unpaid, and its predicate is no driver OR no truck', () => {
    expect(LOAD_TABS.at(-1)).toBe('needsCrew')
    expect(LOAD_TABS.indexOf('needsCrew')).toBe(LOAD_TABS.indexOf('unpaid') + 1)
    const where = needsCrewWhere()
    expect(where.OR).toEqual([{ driverId: null }, { truckId: null }])
    expect(where.isCancelled).toBe(false)
    expect(where.deletedAt).toBeNull()
    expect(tabWhere('needsCrew', { today: '2026-12-19', zones: [] })).toEqual(
      where,
    )
  })

  it('counts a group by its own flag', () => {
    const group = (needsCrew: boolean): CountGroup => ({
      op: 'POD_RECEIVED',
      bs: 'UNINVOICED',
      cancelled: false,
      inView: true,
      ready: false,
      upcoming: false,
      unpaid: false,
      needsCrew,
      n: 3,
    })
    expect(inTab(group(true), 'needsCrew')).toBe(true)
    expect(inTab(group(false), 'needsCrew')).toBe(false)
  })

  it('has a word in both locales', () => {
    expect(translator('en')('loads.tab.needsCrew')).toBe('Needs crew')
    expect(translator('ru')('loads.tab.needsCrew')).not.toBe(
      'loads.tab.needsCrew',
    )
  })

  it('the dashboard row opens it, narrowed to its own view', () => {
    const dashboard = readFileSync(
      join(process.cwd(), 'src', 'lib', 'dashboard.ts'),
      'utf8',
    )
    expect(dashboard).toContain(
      "href: '/loads?tab=needsCrew&view=unassignedFinished'",
    )
  })
})

describe('the form: one row, or the selected rows', () => {
  it("a row's Assign reads that row's two selects and nothing else", () => {
    expect(
      crewChoicesFrom([
        ['load', 'b'],
        ['driver:a', 'd1'],
        ['truck:a', ''],
        ['driver:b', 'd2'],
        ['bulkDriver', 'd9'],
        ['only', 'a'],
      ]),
    ).toEqual([{ loadId: 'a', driverId: 'd1', truckId: null }])
  })

  it('the bar applies its two selects to every ticked load, once each', () => {
    expect(
      crewChoicesFrom([
        ['load', 'a'],
        ['load', 'b'],
        ['load', 'a'],
        ['driver:a', 'ignored'],
        ['bulkDriver', ''],
        ['bulkTruck', 't1'],
        ['bulk', '1'],
      ]),
    ).toEqual([
      { loadId: 'a', driverId: null, truckId: 't1' },
      { loadId: 'b', driverId: null, truckId: 't1' },
    ])
  })

  it('neither button: nothing', () => {
    expect(crewChoicesFrom([['load', 'a']])).toEqual([])
  })
})

describe('what an assignment remembers', () => {
  const load = (drivers: string[], tractors: string[]) => ({
    relayDriverNames: drivers,
    relayTractors: tractors,
  })

  it('one driver name and one tractor: the name, and each plate of the tractor', () => {
    expect(
      aliasesFor(load(['Akmal Rahimov'], ['P1270469 / 426544']), {
        driverId: 'd1',
        truckId: 't1',
      }),
    ).toEqual([
      { column: 'driver', value: 'Akmal Rahimov', targetId: 'd1' },
      { column: 'truck', value: 'P1270469', targetId: 't1' },
      { column: 'truck', value: '426544', targetId: 't1' },
    ])
  })

  it('two names, or two tractors, are not guessed between', () => {
    expect(
      aliasesFor(load(['A B', 'C D'], ['P1', 'P2']), {
        driverId: 'd1',
        truckId: 't1',
      }),
    ).toEqual([])
  })

  it('a seat not filled here earns nothing, and a file that named none either', () => {
    expect(
      aliasesFor(load(['A B'], ['P1']), { driverId: null, truckId: null }),
    ).toEqual([])
    expect(aliasesFor(load([], []), { driverId: 'd1', truckId: 't1' })).toEqual(
      [],
    )
  })
})

describe("the import records the file's crew on the load", () => {
  it('distinct, trimmed, blanks dropped, as the file wrote them', () => {
    expect(
      fileCrewOf({
        driverNames: [' Akmal Rahimov ', 'Akmal Rahimov', ''],
        tractorIds: ['P1270469 / 426544', ' '],
      }),
    ).toEqual({
      relayDriverNames: ['Akmal Rahimov'],
      relayTractors: ['P1270469 / 426544'],
    })
  })

  it('in the same statement as the seats, on both write paths', () => {
    const writer = readFileSync(
      join(process.cwd(), 'src', 'lib', 'trips-writer.ts'),
      'utf8',
    )
    const seat = writer.slice(writer.indexOf('async function seatCrew('))
    const body = seat.slice(0, seat.indexOf('\n}\n'))
    expect(body).toContain('fileCrewOf(trip)')
    expect(body.match(/tx\.load\.update\(/g)?.length).toBe(1)
    // And seatCrew is what both paths call.
    expect(writer.match(/await seatCrew\(/g)?.length).toBe(2)
  })
})

describe('the action and the page', () => {
  const read = (...path: string[]) =>
    readFileSync(join(process.cwd(), ...path), 'utf8')

  it('the action asks load:update and calls the one function', () => {
    const action = read('src', 'app', '(app)', 'loads', 'needs-crew-actions.ts')
    expect(action).toMatch(/withCurrentOrg\('update', 'load'/)
    expect(action).toContain('assignNeedsCrew(')
    expect(action).toContain('crewChoicesFrom(')
  })

  it('the page draws the tab with its own table, controls only with load:update', () => {
    const page = read('src', 'app', '(app)', 'loads', 'page.tsx')
    expect(page).toContain("activeTab === 'needsCrew'")
    expect(page).toContain('<NeedsCrewTable')
    expect(page).toMatch(/currentUserCan\('update', 'load'\)/)
    expect(page).toContain('mayAssign={mayAssignCrew}')
  })

  it('a filled seat is a name, never a select', () => {
    const table = read('src', 'app', '(app)', 'loads', 'NeedsCrewTable.tsx')
    expect(table).toMatch(/if \(filled !== null\)\s*return/)
  })
})
