'use client'

import { useState } from 'react'
import { cx } from '@/lib/cx'
import { dateRange, rangeChip } from '@/lib/date-range'
import { CONTROL_ON, Popover, useListWriter } from '../loads/ToolbarControls'

// DUSHANBE OFFICE → CASH BOOK → FILTERS (TMS §6.12 v11.79; DUSHANBE-OFFICE-
// BRIEF.md §9 H2). One button, closed by default — the Batches popover
// (§6.2.10 part 8) — holding Date From – To, Type, Employee and Category.
// Each applied filter is a chip beside the button with ×. The URL parameters
// are the ones `cashBookList` reads (`from`, `to`, `type`, `staff`,
// `category`), so the page and the CSV still filter through it alone.

const INPUT =
  'h-control-compact rounded-control border border-border-strong bg-surface px-z2 text-xs text-ink focus:border-accent focus:outline-none'

export interface Choice {
  value: string
  label: string
}

export interface CashBookFilterLabels {
  open: string
  date: string
  from: string
  to: string
  type: string
  employee: string
  category: string
  any: string
  clear: string
  clearAll: string
}

/** The three selects, each one URL parameter. */
const SELECTS = ['type', 'staff', 'category'] as const
type SelectParam = (typeof SELECTS)[number]

export function CashBookFilters({
  today,
  types,
  people,
  categories,
  labels,
}: {
  today: string
  types: readonly Choice[]
  people: readonly Choice[]
  categories: readonly Choice[]
  labels: CashBookFilterLabels
}) {
  const { params, replace } = useListWriter()
  const range = dateRange(params.get('from'), params.get('to'))

  const [draft, setDraft] = useState({
    from: range?.from ?? '',
    to: range?.to ?? '',
  })
  const [shown, setShown] = useState(range)
  if (shown?.from !== range?.from || shown?.to !== range?.to) {
    setShown(range)
    setDraft({ from: range?.from ?? '', to: range?.to ?? '' })
  }

  const clearRange = (query: URLSearchParams) => {
    query.delete('from')
    query.delete('to')
  }

  const type = (bound: 'from' | 'to', value: string) => {
    const next = { ...draft, [bound]: value }
    setDraft(next)
    const typed = dateRange(next.from, next.to)
    if (next.from === '' && next.to === '') replace(clearRange)
    else if (typed !== null)
      replace((query) => {
        clearRange(query)
        query.set('from', typed.from)
        query.set('to', typed.to)
      })
  }

  const choices: Record<SelectParam, readonly Choice[]> = {
    type: types,
    staff: people,
    category: categories,
  }
  const selectLabel: Record<SelectParam, string> = {
    type: labels.type,
    staff: labels.employee,
    category: labels.category,
  }
  const pick = (param: SelectParam, value: string) =>
    replace((query) => {
      if (value === '') query.delete(param)
      else query.set(param, value)
    })

  // What is applied, in the popover's order — each a chip with ×.
  const chips: { key: string; text: string; clear: () => void }[] = []
  if (range !== null)
    chips.push({
      key: 'date',
      text: `${labels.date} ${rangeChip(range, today)}`,
      clear: () => replace(clearRange),
    })
  for (const param of SELECTS) {
    const value = params.get(param)
    if (value === null || value === '') continue
    const chosen = choices[param].find((choice) => choice.value === value)
    chips.push({
      key: param,
      text: `${selectLabel[param]}: ${chosen?.label ?? value}`,
      clear: () => replace((query) => query.delete(param)),
    })
  }
  const clearAll = () =>
    replace((query) => {
      clearRange(query)
      for (const param of SELECTS) query.delete(param)
    })

  return (
    <div
      data-cash-filters
      className="flex flex-wrap items-center gap-z1 border-b border-border bg-surface px-gutter py-z2"
    >
      <Popover
        label={labels.open}
        active={chips.length > 0}
        badge={chips.length}
      >
        <fieldset className="flex flex-col gap-z1">
          <legend className="mb-z1 text-xs font-medium uppercase tracking-[0.04em] text-ink-3">
            {labels.date}
          </legend>
          <div className="flex items-center gap-z1">
            <input
              type="date"
              aria-label={`${labels.date}: ${labels.from}`}
              value={draft.from}
              onChange={(event) => type('from', event.target.value)}
              className={cx(INPUT, 'font-mono')}
            />
            <span aria-hidden className="text-xs text-ink-3">
              –
            </span>
            <input
              type="date"
              aria-label={`${labels.date}: ${labels.to}`}
              value={draft.to}
              min={draft.from || undefined}
              onChange={(event) => type('to', event.target.value)}
              className={cx(INPUT, 'font-mono')}
            />
          </div>
        </fieldset>
        {SELECTS.map((param) => (
          <label key={param} className="flex flex-col gap-z1">
            <span className="text-xs font-medium uppercase tracking-[0.04em] text-ink-3">
              {selectLabel[param]}
            </span>
            <select
              value={params.get(param) ?? ''}
              onChange={(event) => pick(param, event.target.value)}
              className={INPUT}
            >
              <option value="">{labels.any}</option>
              {choices[param].map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
            </select>
          </label>
        ))}
        {chips.length > 0 ? (
          <button
            type="button"
            onClick={clearAll}
            className="self-start text-xs font-medium text-accent hover:underline"
          >
            {labels.clearAll}
          </button>
        ) : null}
      </Popover>
      {chips.map((chip) => (
        <span
          key={chip.key}
          data-cash-filter-chip={chip.key}
          className={cx(
            'inline-flex h-control-compact items-center gap-z1 rounded-control border ps-z2 text-xs font-medium',
            CONTROL_ON,
          )}
        >
          <span dir="auto">{chip.text}</span>
          <button
            type="button"
            aria-label={`${labels.clear}: ${chip.text}`}
            onClick={chip.clear}
            className="inline-flex h-full items-center px-z1 text-sm leading-none hover:text-ink"
          >
            ×
          </button>
        </span>
      ))}
    </div>
  )
}
