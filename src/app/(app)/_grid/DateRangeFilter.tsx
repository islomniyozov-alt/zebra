'use client'

import { useState } from 'react'
import { cx } from '@/lib/cx'
import {
  dateRange,
  presetOf,
  presetRange,
  rangeChip,
  RANGE_PRESETS,
  type DateRange,
  type RangePreset,
} from '@/lib/date-range'
import {
  CONTROL_IDLE,
  CONTROL_ON,
  Popover,
  useListWriter,
} from '../loads/ToolbarControls'

// §7.4 v11.64 (owner's brief 2026-12-02) — ONE DATE RANGE CONTROL, on the
// loads list (Pickup date, Delivery date) and on Invoices, Payments and
// Statements. Closed it is a chip: its label, and the applied range with an ×
// beside it ("Delivery 10/25 – 10/31 ×"). Open it is the presets — Today,
// This week, Last week, This month — as shortcuts ABOVE a From – To pair of
// date inputs, typed or picked, any range.
//
// THE URL HOLDS THE TWO DATES AND NOTHING ELSE (`fromParam`, `toParam`): a
// preset only fills them, so the list, its counts and its export read one
// range one way (`dateRange` in `src/lib/date-range.ts`), whatever wrote it.

const INPUT =
  'h-control-compact rounded-control border border-border-strong bg-surface px-z2 font-mono text-xs text-ink focus:border-accent focus:outline-none'

export interface DateRangeLabels {
  label: string
  from: string
  to: string
  clear: string
  presets: Record<RangePreset, string>
}

export function DateRangeFilter({
  fromParam,
  toParam,
  today,
  labels,
  drop = [],
}: {
  fromParam: string
  toParam: string
  /** The list's today, `YYYY-MM-DD`, which the presets count from. */
  today: string
  labels: DateRangeLabels
  /** Parameters a range replaces — the retired `period` on the grids. */
  drop?: readonly string[]
}) {
  const { params, replace } = useListWriter()
  const applied = dateRange(params.get(fromParam), params.get(toParam))
  // THE INPUTS HOLD WHAT IS BEING TYPED; the URL holds what is applied. A
  // `to` typed before its `from` waits here instead of writing half a range.
  const [draft, setDraft] = useState({
    from: applied?.from ?? '',
    to: applied?.to ?? '',
  })
  const [shown, setShown] = useState(applied)
  if (shown?.from !== applied?.from || shown?.to !== applied?.to) {
    setShown(applied)
    setDraft({ from: applied?.from ?? '', to: applied?.to ?? '' })
  }

  const write = (range: DateRange | null) =>
    replace((query) => {
      query.delete(fromParam)
      query.delete(toParam)
      for (const key of drop) query.delete(key)
      if (range === null) return
      query.set(fromParam, range.from)
      query.set(toParam, range.to)
    })

  const type = (bound: 'from' | 'to', value: string) => {
    const next = { ...draft, [bound]: value }
    setDraft(next)
    if (next.from === '' && next.to === '') return write(null)
    const range = dateRange(next.from, next.to)
    if (range !== null) write(range)
  }

  const pressed = presetOf(applied, today)

  return (
    <div className="inline-flex items-center">
      <Popover
        active={applied !== null}
        label={
          applied ? (
            <span>
              {labels.label}{' '}
              <span className="font-mono tabular-nums" dir="ltr">
                {rangeChip(applied, today)}
              </span>
            </span>
          ) : (
            labels.label
          )
        }
      >
        <div className="flex flex-wrap gap-z1">
          {RANGE_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              aria-pressed={pressed === preset}
              onClick={() => write(presetRange(preset, today))}
              className={cx(
                'h-control-compact rounded-control border px-z2 text-xs font-medium',
                pressed === preset ? CONTROL_ON : CONTROL_IDLE,
              )}
            >
              {labels.presets[preset]}
            </button>
          ))}
        </div>
        <fieldset className="flex flex-col gap-z1">
          <legend className="mb-z1 text-xs font-medium uppercase tracking-[0.04em] text-ink-3">
            {labels.label}
          </legend>
          <div className="flex items-center gap-z1">
            <input
              type="date"
              aria-label={`${labels.label}: ${labels.from}`}
              value={draft.from}
              onChange={(event) => type('from', event.target.value)}
              className={INPUT}
            />
            <span aria-hidden className="text-xs text-ink-3">
              –
            </span>
            <input
              type="date"
              aria-label={`${labels.label}: ${labels.to}`}
              value={draft.to}
              min={draft.from || undefined}
              onChange={(event) => type('to', event.target.value)}
              className={INPUT}
            />
          </div>
        </fieldset>
        {applied ? (
          <button
            type="button"
            onClick={() => write(null)}
            className="self-start text-xs font-medium text-accent hover:underline"
          >
            {labels.clear}
          </button>
        ) : null}
      </Popover>
      {applied ? (
        <button
          type="button"
          aria-label={`${labels.clear}: ${labels.label}`}
          onClick={() => write(null)}
          className="ms-z1 inline-flex h-control-compact items-center rounded-control px-z1 text-sm leading-none text-ink-3 hover:bg-surface-3 hover:text-ink"
        >
          ×
        </button>
      ) : null}
    </div>
  )
}
