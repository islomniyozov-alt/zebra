'use client'

import { startTransition, useActionState, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select, type SelectOption } from '@/components/ui/Select'
import { changePayRuleAction, deletePayRuleAction } from '../pay-actions'
import {
  PAY_CHANGE_INITIAL,
  PAY_DELETE_INITIAL,
  type PayChangeState,
  type PayDeleteState,
} from '../pay-state'
import type { PayHistoryRowView } from '@/lib/pay-rule-view'

// ACCOUNTING → PAY (TMS §6.4 part 2 v11.63, owner's ruling 2026-12-02).
//
// ONE LINE — the rule in force today, computed by the server from today —
// with Change and History. Change is "from this date, pay this", any date,
// and it is CONFIRMED before it is written: the first submit returns what it
// will do (the rule it trims, the drafts it recalculates by batch), and only
// the second, with the same fields, writes. Editing a field after the review
// takes the Confirm away, so what is confirmed is what was shown.
//
// THE FOUR RULES, BY NAME. "Percent of gross" and "percent of linehaul" are
// separate entries and not a percentage box with a base toggle: on a $2,450 +
// $380 + $160 load at 30% they differ by $162.00, every load. CUSTOM is not
// offered, and the engine refuses it too (driver-pay.ts).

interface Props {
  driverId: string
  /** "Pays 90% of gross since 2026-08-01", or null when no rule is on file. */
  summary: string | null
  history: readonly PayHistoryRowView[]
  types: readonly SelectOption[]
  today: string
  /** A role without `driver.pay:update` reads the line and History only. */
  readOnly: boolean
  translate: Record<string, string>
  labels: {
    title: string
    none: string
    change: string
    history: string
    type: string
    percent: string
    perMile: string
    flat: string
    effectiveFrom: string
    effectiveFromHint: string
    notes: string
    review: string
    reviewTitle: string
    batches: string
    confirm: string
    cancel: string
    grossHint: string
    linehaulHint: string
    delete: string
    deleteHint: string
  }
}

export function PayRules({
  driverId,
  summary,
  history,
  types,
  today,
  readOnly,
  translate,
  labels,
}: Props) {
  const [changing, setChanging] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const [type, setType] = useState('PERCENT_GROSS')
  const [figure, setFigure] = useState('')
  const [from, setFrom] = useState(today)
  const [notes, setNotes] = useState('')
  const [reviewedKey, setReviewedKey] = useState<string | null>(null)

  const [state, act, pending] = useActionState<PayChangeState, FormData>(
    async (previous, formData) => {
      const next = await changePayRuleAction(driverId, previous, formData)
      // §0 rule 15: a save shows its result by itself — the form closes and
      // the line above it is the new rule.
      if (next.done) {
        setChanging(false)
        setFigure('')
        setNotes('')
        setReviewedKey(null)
      }
      return next
    },
    PAY_CHANGE_INITIAL,
  )

  const isPercent = type === 'PERCENT_GROSS' || type === 'PERCENT_LINEHAUL'
  const key = JSON.stringify([type, figure, from, notes])
  const confirmReady = state.review !== null && reviewedKey === key

  const submit = (confirm: boolean) => {
    const data = new FormData()
    data.set('type', type)
    // Only the figure this rule type uses is sent. A leftover is a number
    // that ends up on the saved rule.
    data.set(
      isPercent ? 'percent' : type === 'PER_MILE' ? 'perMile' : 'flat',
      figure,
    )
    data.set('effectiveFrom', from)
    data.set('notes', notes)
    if (confirm) data.set('confirm', '1')
    else setReviewedKey(key)
    startTransition(() => act(data))
  }

  return (
    <section className="rounded-card border border-border bg-surface p-z4">
      <h2 className="text-md font-medium text-ink">{labels.title}</h2>

      <div className="mt-z2 flex flex-wrap items-center gap-z3">
        <p className="text-sm font-medium text-ink">{summary ?? labels.none}</p>
        <div className="ms-auto flex items-center gap-z2">
          {readOnly ? null : (
            <Button
              type="button"
              variant="secondary"
              size="compact"
              onClick={() => setChanging((open) => !open)}
            >
              {labels.change}
            </Button>
          )}
          {history.length > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="compact"
              onClick={() => setShowHistory((open) => !open)}
            >
              {labels.history}
            </Button>
          ) : null}
        </div>
      </div>

      {state.done && !changing ? (
        <p role="status" className="mt-z2 text-sm text-ink-2">
          {state.done}
        </p>
      ) : null}

      {changing && !readOnly ? (
        <form
          className="mt-z4 flex flex-col gap-z3"
          onSubmit={(event) => {
            event.preventDefault()
            submit(confirmReady)
          }}
        >
          <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-z3">
            <Select
              name="type"
              label={labels.type}
              required
              options={types}
              value={type}
              onChange={(event) => setType(event.target.value)}
            />
            <Input
              name="figure"
              label={
                isPercent
                  ? labels.percent
                  : type === 'PER_MILE'
                    ? labels.perMile
                    : labels.flat
              }
              required
              inputMode="decimal"
              value={figure}
              onChange={(event) => setFigure(event.target.value)}
              hint={
                type === 'PERCENT_GROSS'
                  ? labels.grossHint
                  : type === 'PERCENT_LINEHAUL'
                    ? labels.linehaulHint
                    : undefined
              }
            />
            <Input
              name="effectiveFrom"
              label={labels.effectiveFrom}
              hint={labels.effectiveFromHint}
              required
              inputMode="numeric"
              value={from}
              onChange={(event) => setFrom(event.target.value)}
            />
            <Input
              name="notes"
              label={labels.notes}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
            />
          </div>

          {confirmReady && state.review ? (
            <div className="rounded-control border border-border-strong p-z3 text-sm">
              <p className="font-medium text-ink">{labels.reviewTitle}</p>
              <ul className="mt-z1 flex list-disc flex-col gap-z1 ps-z4 text-ink-2">
                {state.review.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              {state.review.batches.length > 0 ? (
                <>
                  <p className="mt-z2 text-ink-2">{labels.batches}</p>
                  <ul className="mt-z1 flex flex-col gap-z1 ps-z4 font-mono text-xs text-ink">
                    {state.review.batches.map((batch) => (
                      <li key={batch}>{batch}</li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="mt-z2 text-ink-3">{state.review.noBatches}</p>
              )}
              <p className="mt-z2 text-ink-3">{state.review.posted}</p>
            </div>
          ) : null}

          <div className="flex items-center gap-z3">
            <Button type="submit" variant="secondary" disabled={pending}>
              {confirmReady ? labels.confirm : labels.review}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={() => {
                setChanging(false)
                setReviewedKey(null)
              }}
            >
              {labels.cancel}
            </Button>
            {state.error ? (
              <p role="alert" className="text-sm text-danger">
                {translate[state.error] ?? state.error}
              </p>
            ) : null}
          </div>
        </form>
      ) : null}

      {showHistory ? (
        <ul className="mt-z4 flex flex-col">
          {history.map((rule) => (
            <li
              key={rule.id}
              className="flex flex-wrap items-baseline gap-x-z3 gap-y-z1 border-b border-border py-z2 text-sm last:border-b-0"
            >
              <span className="font-medium text-ink">{rule.figure}</span>
              <span className="font-mono text-xs text-ink-3">
                {rule.from} → {rule.to}
              </span>
              <span
                className={
                  rule.isCurrent
                    ? 'rounded-control border border-border-strong px-z2 text-xs text-ink-2'
                    : 'text-xs text-ink-3'
                }
              >
                {rule.status}
              </span>
              <span className="text-xs text-ink-3">{rule.set}</span>
              {rule.changed ? (
                <span className="text-xs text-ink-3">{rule.changed}</span>
              ) : null}
              {rule.notes ? (
                <span className="text-ink-3">{rule.notes}</span>
              ) : null}
              {rule.deletable && !readOnly ? (
                <DeleteRule
                  driverId={driverId}
                  ruleId={rule.id}
                  translate={translate}
                  labels={{ delete: labels.delete, hint: labels.deleteHint }}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}

function DeleteRule({
  driverId,
  ruleId,
  translate,
  labels,
}: {
  driverId: string
  ruleId: string
  translate: Record<string, string>
  labels: { delete: string; hint: string }
}) {
  const [state, act, pending] = useActionState<PayDeleteState>(
    deletePayRuleAction.bind(null, driverId, ruleId),
    PAY_DELETE_INITIAL,
  )
  return (
    <form action={act} className="ms-auto flex items-center gap-z2">
      <Button
        type="submit"
        variant="ghost"
        size="compact"
        disabled={pending}
        title={labels.hint}
      >
        {labels.delete}
      </Button>
      {state.error ? (
        <span role="alert" className="text-xs text-danger">
          {translate[state.error] ?? state.error}
        </span>
      ) : null}
    </form>
  )
}
