'use client'

import { useState } from 'react'
import { cx } from '@/lib/cx'
import { dateRange, rangeChip } from '@/lib/date-range'
import { PERIODS, isPeriodKey, type PeriodKey } from '@/lib/rolling-period'
import {
  CONTROL_IDLE,
  CONTROL_ON,
  Popover,
  useListWriter,
} from '../../loads/ToolbarControls'

// §6.2.10 part 8, v11.67 (owner's brief 2026-12-09) — Driver Pay → Batches.
// THE DEFAULT IS EVERY BATCH, newest first, no period. The period presets
// (`?period=`) and the date range (`?from&to`, by check date) live inside
// Filters and narrow the list only when chosen; one or the other, never both.
// Applied, a chip beside the button names it — "Last 13 weeks" or
// "10/25 – 10/31" — with × to clear.

const INPUT =
  'h-control-compact rounded-control border border-border-strong bg-surface px-z2 font-mono text-xs text-ink focus:border-accent focus:outline-none'

export interface BatchFilterLabels {
  open: string
  period: string
  range: string
  from: string
  to: string
  clear: string
  periods: Record<PeriodKey, string>
}

export function BatchFilters({
  today,
  labels,
}: {
  today: string
  labels: BatchFilterLabels
}) {
  const { params, replace } = useListWriter()
  const periodParam = params.get('period')
  const period: PeriodKey | null =
    periodParam !== null && isPeriodKey(periodParam) ? periodParam : null
  const range =
    period === null ? dateRange(params.get('from'), params.get('to')) : null

  const [draft, setDraft] = useState({
    from: range?.from ?? '',
    to: range?.to ?? '',
  })
  const [shown, setShown] = useState(range)
  if (shown?.from !== range?.from || shown?.to !== range?.to) {
    setShown(range)
    setDraft({ from: range?.from ?? '', to: range?.to ?? '' })
  }

  const clear = (query: URLSearchParams) => {
    query.delete('period')
    query.delete('from')
    query.delete('to')
  }

  const choose = (key: PeriodKey) =>
    replace((query) => {
      clear(query)
      if (key !== period) query.set('period', key)
    })

  const type = (bound: 'from' | 'to', value: string) => {
    const next = { ...draft, [bound]: value }
    setDraft(next)
    const typed = dateRange(next.from, next.to)
    if (next.from === '' && next.to === '') replace(clear)
    else if (typed !== null)
      replace((query) => {
        clear(query)
        query.set('from', typed.from)
        query.set('to', typed.to)
      })
  }

  const applied =
    period !== null
      ? labels.periods[period]
      : range !== null
        ? rangeChip(range, today)
        : null

  return (
    <div className="inline-flex items-center gap-z1">
      <Popover label={labels.open} active={applied !== null}>
        <fieldset className="flex flex-col gap-z1">
          <legend className="mb-z1 text-xs font-medium uppercase tracking-[0.04em] text-ink-3">
            {labels.period}
          </legend>
          <div className="flex flex-wrap gap-z1">
            {PERIODS.map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={key === period}
                onClick={() => choose(key)}
                className={cx(
                  'h-control-compact rounded-control border px-z2 text-xs font-medium',
                  key === period ? CONTROL_ON : CONTROL_IDLE,
                )}
              >
                {labels.periods[key]}
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset className="flex flex-col gap-z1">
          <legend className="mb-z1 text-xs font-medium uppercase tracking-[0.04em] text-ink-3">
            {labels.range}
          </legend>
          <div className="flex items-center gap-z1">
            <input
              type="date"
              aria-label={`${labels.range}: ${labels.from}`}
              value={draft.from}
              onChange={(event) => type('from', event.target.value)}
              className={INPUT}
            />
            <span aria-hidden className="text-xs text-ink-3">
              –
            </span>
            <input
              type="date"
              aria-label={`${labels.range}: ${labels.to}`}
              value={draft.to}
              min={draft.from || undefined}
              onChange={(event) => type('to', event.target.value)}
              className={INPUT}
            />
          </div>
        </fieldset>
        {applied !== null ? (
          <button
            type="button"
            onClick={() => replace(clear)}
            className="self-start text-xs font-medium text-accent hover:underline"
          >
            {labels.clear}
          </button>
        ) : null}
      </Popover>
      {applied !== null ? (
        <span
          className={cx(
            'inline-flex h-control-compact items-center gap-z1 rounded-control border ps-z2 text-xs font-medium',
            CONTROL_ON,
          )}
        >
          <span
            className={period === null ? 'font-mono tabular-nums' : undefined}
            dir="ltr"
          >
            {applied}
          </span>
          <button
            type="button"
            aria-label={`${labels.clear}: ${applied}`}
            onClick={() => replace(clear)}
            className="inline-flex h-full items-center px-z1 text-sm leading-none hover:text-ink"
          >
            ×
          </button>
        </span>
      ) : null}
    </div>
  )
}
