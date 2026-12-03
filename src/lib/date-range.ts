// ---------------------------------------------------------------------------
// A FROM – TO DATE RANGE ON A LIST (TMS-DESIGN-SYSTEM.md §7.4 v11.64; owner's
// brief 2026-12-02). Pure and client-safe: the range control, the loads
// list's predicates and the accounting lists all read a range through here,
// so "what range does this URL name" has one answer.
//
// A range is two calendar days, both inclusive, as `YYYY-MM-DD`. `from` alone
// is that one day; `to` before `from`, a malformed date, or `to` alone is no
// range at all — a list with no usable bounds is narrowed by nothing, never
// by an impossible predicate (load-views.ts, "an unknown name narrows
// nothing").
//
// THE PRESETS ARE SHORTCUTS THAT FILL THE TWO DATES, never a third kind of
// filter: the URL only ever holds the dates, so a preset chosen on Monday and
// opened from a bookmark on Friday still names Monday's week.
// ---------------------------------------------------------------------------

export interface DateRange {
  /** Inclusive, `YYYY-MM-DD`. */
  from: string
  /** Inclusive, `YYYY-MM-DD`. */
  to: string
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

const parts = (isoDate: string) =>
  isoDate.split('-').map(Number) as [number, number, number]

/** `YYYY-MM-DD` plus `days`, by calendar day. */
export function addDays(isoDate: string, days: number): string {
  const [year, month, day] = parts(isoDate)
  return new Date(Date.UTC(year, month - 1, day + days))
    .toISOString()
    .slice(0, 10)
}

/** A real calendar date in `YYYY-MM-DD`, not merely the shape of one. */
export function isIsoDate(value: string | null | undefined): value is string {
  return (
    typeof value === 'string' &&
    ISO_DATE.test(value) &&
    addDays(value, 0) === value
  )
}

/**
 * The range two URL values name, or null. `from` alone is that one day; an
 * empty `to` is no `to`.
 */
export function dateRange(
  from: string | null | undefined,
  to: string | null | undefined,
): DateRange | null {
  if (!isIsoDate(from)) return null
  const end = to === undefined || to === null || to === '' ? from : to
  if (!isIsoDate(end) || end < from) return null
  return { from, to: end }
}

export const RANGE_PRESETS = [
  'today',
  'thisWeek',
  'lastWeek',
  'thisMonth',
] as const

export type RangePreset = (typeof RANGE_PRESETS)[number]

/**
 * What each preset fills in, from `today`.
 *
 * THE WEEK IS THE SETTLEMENT WEEK, Sunday to Saturday (MONEY-DESIGN §0), the
 * week `deliversThisWeek` and every statement already use. THE MONTH is the
 * calendar month, the 1st to its last day — the owner's brief names it, and
 * it is a filter the reader chose, not a chart's default window (§6.2.8's
 * rolling-window ruling is about what a chart opens on).
 */
export function presetRange(preset: RangePreset, today: string): DateRange {
  const [year, month, day] = parts(today)
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
  const sunday = addDays(today, -weekday)
  switch (preset) {
    case 'today':
      return { from: today, to: today }
    case 'thisWeek':
      return { from: sunday, to: addDays(sunday, 6) }
    case 'lastWeek':
      return { from: addDays(sunday, -7), to: addDays(sunday, -1) }
    case 'thisMonth': {
      const first = `${today.slice(0, 8)}01`
      const last = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10)
      return { from: first, to: last }
    }
  }
}

/** Which preset a range is, if it is one, so that preset reads as pressed. */
export function presetOf(
  range: DateRange | null,
  today: string,
): RangePreset | null {
  if (range === null) return null
  return (
    RANGE_PRESETS.find((preset) => {
      const fill = presetRange(preset, today)
      return fill.from === range.from && fill.to === range.to
    }) ?? null
  )
}

/**
 * The chip's text: `10/25 – 10/31`, one day as `10/25`. US month/day, the
 * way the office writes a date; the year only when it is not this year's.
 */
export function rangeChip(range: DateRange, today: string): string {
  const short = (isoDate: string) => {
    const [year, month, day] = isoDate.split('-') as [string, string, string]
    const md = `${month}/${day}`
    return year === today.slice(0, 4) ? md : `${md}/${year.slice(2)}`
  }
  return range.from === range.to
    ? short(range.from)
    : `${short(range.from)} – ${short(range.to)}`
}

/**
 * A range as the half-open instants an accounting list's window reads:
 * midnight UTC of `from` up to (not including) midnight after `to`.
 */
export function rangeWindow(range: DateRange): { from: Date; to: Date } {
  return {
    from: new Date(`${range.from}T00:00:00.000Z`),
    to: new Date(`${addDays(range.to, 1)}T00:00:00.000Z`),
  }
}
