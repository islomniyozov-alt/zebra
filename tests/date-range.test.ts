import { describe, expect, it } from 'vitest'
import {
  dateRange,
  presetOf,
  presetRange,
  rangeChip,
  rangeWindow,
} from '@/lib/date-range'
import { readLoadListParams } from '@/lib/load-list'
import { listRange } from '@/app/(app)/_grid/window-params'
import { FILTER_PARAMS } from '@/app/(app)/loads/LoadFilters'

// ---------------------------------------------------------------------------
// THE FROM – TO RANGE (TMS §7.4 v11.64; owner's brief 2026-12-02). Pure: what
// a URL's range is, what each preset fills in, what the chip says, and that
// the loads list and the accounting lists read a range the same way.
// ---------------------------------------------------------------------------

describe('the presets fill the two dates, from today', () => {
  // 2026-12-02 is a Wednesday; its settlement week is Sun 11-29 – Sat 12-05.
  const today = '2026-12-02'

  it.each([
    ['today', '2026-12-02', '2026-12-02'],
    ['thisWeek', '2026-11-29', '2026-12-05'],
    ['lastWeek', '2026-11-22', '2026-11-28'],
    ['thisMonth', '2026-12-01', '2026-12-31'],
  ] as const)('%s is %s – %s', (preset, from, to) => {
    expect(presetRange(preset, today)).toEqual({ from, to })
  })

  it('a Sunday opens its own week, and February ends on the 28th', () => {
    expect(presetRange('thisWeek', '2026-11-29')).toEqual({
      from: '2026-11-29',
      to: '2026-12-05',
    })
    expect(presetRange('lastWeek', '2027-01-02')).toEqual({
      from: '2026-12-20',
      to: '2026-12-26',
    })
    expect(presetRange('thisMonth', '2027-02-14')).toEqual({
      from: '2027-02-01',
      to: '2027-02-28',
    })
  })

  it('a range that is a preset reads as that preset, and any other as none', () => {
    expect(presetOf({ from: '2026-11-22', to: '2026-11-28' }, today)).toBe(
      'lastWeek',
    )
    expect(presetOf({ from: '2026-11-22', to: '2026-11-29' }, today)).toBeNull()
    expect(presetOf(null, today)).toBeNull()
  })
})

describe('the chip says the applied range', () => {
  it('as "10/25 – 10/31", one day as "10/25", another year with its year', () => {
    const today = '2026-12-02'
    expect(rangeChip({ from: '2026-10-25', to: '2026-10-31' }, today)).toBe(
      '10/25 – 10/31',
    )
    expect(rangeChip({ from: '2026-10-25', to: '2026-10-25' }, today)).toBe(
      '10/25',
    )
    expect(rangeChip({ from: '2025-12-28', to: '2026-01-03' }, today)).toBe(
      '12/28/25 – 01/03',
    )
  })
})

describe('the loads list reads its two ranges from the URL', () => {
  it('?pu_from&pu_to and ?del_from&del_to, both at once, beside a view', () => {
    const params = readLoadListParams({
      pu_from: '2026-11-01',
      pu_to: '2026-11-30',
      del_from: '2026-10-25',
      del_to: '2026-10-31',
      view: 'unpaid',
    })
    expect(params.pickup).toEqual({ from: '2026-11-01', to: '2026-11-30' })
    expect(params.delivery).toEqual({ from: '2026-10-25', to: '2026-10-31' })
    expect(params.view).toBe('unpaid')
  })

  it('a backwards or malformed range is no range, never an impossible one', () => {
    const params = readLoadListParams({
      pu_from: '2026-11-30',
      pu_to: '2026-11-01',
      del_from: '2026-02-30',
    })
    expect(params.pickup).toBeNull()
    expect(params.delivery).toBeNull()
  })

  it('the old ?view=delivery&from&to still opens its range, and the view goes', () => {
    const params = readLoadListParams({
      view: 'delivery',
      from: '2026-10-25',
      to: '2026-10-31',
    })
    expect(params.delivery).toEqual({ from: '2026-10-25', to: '2026-10-31' })
    expect(params.pickup).toBeNull()
    expect(params.view).toBeUndefined()
  })

  it('Clear filters removes both ranges', () => {
    for (const key of ['pu_from', 'pu_to', 'del_from', 'del_to']) {
      expect(FILTER_PARAMS).toContain(key)
    }
  })
})

describe('the accounting lists read the same range the same way', () => {
  it('writes the range back in full, and the window is its days end to end', () => {
    const got = listRange({ from: '2026-10-25', period: 'w13', q: 'acme' })
    expect(got.range).toEqual({ from: '2026-10-25', to: '2026-10-25' })
    expect(got.params).toEqual({
      q: 'acme',
      from: '2026-10-25',
      to: '2026-10-25',
    })
    expect(got.window).toEqual(
      rangeWindow({ from: '2026-10-25', to: '2026-10-25' }),
    )
    expect(got.window?.to.toISOString()).toBe('2026-10-26T00:00:00.000Z')
  })

  it('no range is no date filter: a lone or backwards bound is dropped, not half-applied', () => {
    for (const raw of [
      { to: '2026-10-31' },
      { from: '2026-10-31', to: '2026-10-01' },
      {},
    ]) {
      const got = listRange(raw)
      expect(got.window).toBeNull()
      expect(got.params).not.toHaveProperty('from')
      expect(got.params).not.toHaveProperty('to')
    }
  })

  it('and the loads list and the grids agree on what a URL range is', () => {
    for (const [from, to] of [
      ['2026-10-25', '2026-10-31'],
      ['2026-10-25', ''],
      ['2026-10-31', '2026-10-25'],
      ['10/25/2026', ''],
    ] as const) {
      expect(listRange({ from, to }).range).toEqual(dateRange(from, to))
      expect(
        readLoadListParams({ del_from: from, del_to: to }).delivery,
      ).toEqual(dateRange(from, to))
    }
  })
})
