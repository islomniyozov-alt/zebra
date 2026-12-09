'use client'

import { useActionState, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select, type SelectOption } from '@/components/ui/Select'
import {
  closeDeductionAction,
  editDeductionAction,
  saveDeductionAction,
} from '../deduction-actions'
import { DEDUCTION_INITIAL, type DeductionState } from '../deduction-state'

// ---------------------------------------------------------------------------
// WHAT COMES OFF A DRIVER'S CHEQUE, ENTERED BY A PERSON.
//
// `RecurringDeduction` has been in the schema since Phase 3 and no screen had
// ever written one. Every statement diff on the four replayed dev weeks showed
// Datatruck's deductions against Zebra's $0.00 — not an engine gap, this gap.
//
// ── THE ROW SAYS EVERYTHING THAT WAS SAVED (TMS §6.4 part 2 v11.66) ───────
//
// Type, cadence, amount, from – until, description, notes, and who added it
// and when, with Edit and End. Owner's bug report 2026-12-09: a Save that
// left "Nothing comes off this driver yet" on screen, and description and
// notes nowhere, gave nobody a way to tell whether it had been kept. After a
// Save the panel says so, names the Unposted batches it recalculated, resets
// the form, and the action's `revalidatePath` puts the row in the list (§0
// rule 15). "Nothing comes off" prints only when there is no row at all.
//
// ── THE CADENCE DECIDES WHICH FIELDS EXIST, NOT WHICH ARE ENABLED ─────────
//
// Same posture as `PayRules`: only the field the cadence uses is rendered. A
// disabled input still posts, and a leftover month total on a weekly rule is a
// figure the writer refuses and a reader would otherwise trust.
//
// TARGET IS OFFERED ONLY FOR ESCROW, because escrow is the only type
// `deductions.ts` stops at one.
//
// EVERY FIELD HAS AN ID OF ITS OWN. `Input` derives one from its label when
// given none, and the Accounting tab carries three forms with a "Notes" and
// two with an amount — a label would focus another form's field.
// ---------------------------------------------------------------------------

export interface DeductionRowView {
  id: string
  type: string
  description: string | null
  /** Pre-formatted by the server: "$450.00 / wk of $1,800.00". */
  figure: string
  /** "$2,500.00 target", or null. */
  target: string | null
  from: string
  to: string | null
  isRunning: boolean
  /** The cadence in words. */
  cadence: string
  notes: string | null
  /** Who added it (its audit CREATE row), or null. */
  addedBy: string | null
  addedOn: string
  isSplit: boolean
  /** The figures as the edit form shows them: "450.00". */
  amountInput: string
  monthlyTotalInput: string
  targetInput: string
}

interface Labels {
  title: string
  hint: string
  add: string
  type: string
  description: string
  descriptionHint: string
  amount: string
  cadence: string
  monthlyTotal: string
  monthlyTotalHint: string
  target: string
  targetHint: string
  from: string
  to: string
  toHint: string
  open: string
  notes: string
  save: string
  close: string
  closeHint: string
  none: string
  edit: string
  saveEdit: string
  cancel: string
  /** "Added by {name} on {date}". */
  addedBy: string
  /** "Added on {date}". */
  addedOn: string
  saved: string
  /** "… in {batches}." */
  recalculated: string
  noBatch: string
}

interface Props {
  driverId: string
  rows: readonly DeductionRowView[]
  types: readonly SelectOption[]
  cadences: readonly SelectOption[]
  today: string
  /** A role without `driver.pay:update` reads what comes off and does not set it. */
  readOnly: boolean
  translate: Record<string, string>
  labels: Labels
}

/** What a successful write says: saved, and where it was recalculated. */
function SavedNote({
  state,
  labels,
}: {
  state: DeductionState
  labels: Labels
}) {
  if (state.error || !state.savedId) return null
  return (
    <p role="status" className="text-sm text-ink-2">
      {labels.saved}{' '}
      {state.refreshed.length > 0
        ? labels.recalculated.replace('{batches}', state.refreshed.join(', '))
        : labels.noBatch}
    </p>
  )
}

export function Deductions({
  driverId,
  rows,
  types,
  cadences,
  today,
  readOnly,
  translate,
  labels,
}: Props) {
  const [state, act, pending] = useActionState<DeductionState, FormData>(
    saveDeductionAction.bind(null, driverId),
    DEDUCTION_INITIAL,
  )
  const [cadence, setCadence] = useState('WEEKLY')
  const [type, setType] = useState('Insurance')

  return (
    <section className="rounded-card border border-border bg-surface p-z4">
      <h2 className="text-md font-medium text-ink">{labels.title}</h2>
      <p className="mt-z1 max-w-[68ch] text-sm text-ink-3">{labels.hint}</p>

      {rows.length === 0 ? (
        <p className="mt-z3 text-sm text-ink-2">{labels.none}</p>
      ) : (
        <ul className="mt-z3 flex flex-col" aria-label={labels.title}>
          {rows.map((row) => (
            <DeductionRow
              key={row.id}
              driverId={driverId}
              row={row}
              today={today}
              readOnly={readOnly}
              translate={translate}
              labels={labels}
            />
          ))}
        </ul>
      )}

      {readOnly ? null : (
        <form action={act} className="mt-z4 flex flex-col gap-z3">
          <h3 className="text-sm font-medium text-ink-2">{labels.add}</h3>

          <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-z3">
            <Select
              id="deduction-new-type"
              name="type"
              label={labels.type}
              required
              options={types}
              value={type}
              onChange={(event) => setType(event.target.value)}
            />
            <Select
              id="deduction-new-cadence"
              name="cadence"
              label={labels.cadence}
              required
              options={cadences}
              value={cadence}
              onChange={(event) => setCadence(event.target.value)}
            />

            <Input
              id="deduction-new-amount"
              name="amount"
              label={labels.amount}
              required
              inputMode="decimal"
            />

            {/* ONLY WHERE THE SPLIT NEEDS IT. See the header. */}
            {cadence === 'MONTHLY_SPLIT_WEEKLY' ? (
              <Input
                id="deduction-new-monthly"
                name="monthlyTotal"
                label={labels.monthlyTotal}
                required
                inputMode="decimal"
                hint={labels.monthlyTotalHint}
              />
            ) : null}

            {/* AND ONLY FOR THE ONE TYPE THAT STOPS AT IT. */}
            {type === 'Escrow' ? (
              <Input
                id="deduction-new-target"
                name="target"
                label={labels.target}
                inputMode="decimal"
                hint={labels.targetHint}
              />
            ) : null}

            <Input
              id="deduction-new-from"
              name="effectiveFrom"
              label={labels.from}
              required
              defaultValue={today}
              inputMode="numeric"
            />
            <Input
              id="deduction-new-to"
              name="effectiveTo"
              label={labels.to}
              hint={labels.toHint}
              inputMode="numeric"
            />
            <Input
              id="deduction-new-description"
              name="description"
              label={labels.description}
              hint={labels.descriptionHint}
            />
            <Input id="deduction-new-notes" name="notes" label={labels.notes} />
          </div>

          {state.error ? (
            <p role="alert" className="text-sm text-danger">
              {translate[state.error] ?? state.error}
            </p>
          ) : null}
          <SavedNote state={state} labels={labels} />

          <div>
            <Button type="submit" disabled={pending}>
              {labels.save}
            </Button>
          </div>
        </form>
      )}
    </section>
  )
}

/** One deduction: everything that was saved, who added it, Edit and End. */
function DeductionRow({
  driverId,
  row,
  today,
  readOnly,
  translate,
  labels,
}: {
  driverId: string
  row: DeductionRowView
  today: string
  readOnly: boolean
  translate: Record<string, string>
  labels: Labels
}) {
  const [editing, setEditing] = useState(false)
  const [state, act, pending] = useActionState<DeductionState, FormData>(
    async (previous, formData) => {
      const next = await editDeductionAction(
        driverId,
        row.id,
        previous,
        formData,
      )
      // §0 rule 15: the edit closes and the row above it carries the figures.
      if (next.savedId) setEditing(false)
      return next
    },
    DEDUCTION_INITIAL,
  )
  const added = row.addedBy
    ? labels.addedBy
        .replace('{name}', row.addedBy)
        .replace('{date}', row.addedOn)
    : labels.addedOn.replace('{date}', row.addedOn)
  const field = (name: string) => `deduction-${row.id}-${name}`

  return (
    <li
      data-deduction={row.id}
      className="flex flex-col gap-z1 border-b border-border py-z2 text-sm last:border-b-0"
    >
      <div className="flex flex-wrap items-baseline gap-x-z3 gap-y-z1">
        <span className="font-medium text-ink">{row.type}</span>
        <span className="text-ink-2">{row.cadence}</span>
        <span className="font-mono tabular-nums text-ink">{row.figure}</span>
        {row.target ? (
          <span className="font-mono text-xs text-ink-2">{row.target}</span>
        ) : null}
        <span className="font-mono text-xs text-ink-3">
          {row.to ? `${row.from} – ${row.to}` : `${row.from} –`}
        </span>
        {row.isRunning ? (
          <span className="rounded-control border border-border-strong px-z2 text-xs text-ink-2">
            {labels.open}
          </span>
        ) : null}
        {readOnly ? null : (
          <span className="ms-auto">
            <Button
              type="button"
              variant="ghost"
              size="compact"
              onClick={() => setEditing((open) => !open)}
            >
              {editing ? labels.cancel : labels.edit}
            </Button>
          </span>
        )}
      </div>
      {row.description ? (
        <p className="text-ink-2">
          <span className="text-ink-3">{labels.description}: </span>
          {row.description}
        </p>
      ) : null}
      {row.notes ? (
        <p className="text-ink-2">
          <span className="text-ink-3">{labels.notes}: </span>
          {row.notes}
        </p>
      ) : null}
      <p className="text-xs text-ink-3">{added}</p>

      {state.savedId && !editing ? (
        <SavedNote state={state} labels={labels} />
      ) : null}

      {editing && !readOnly ? (
        <form action={act} className="mt-z2 flex flex-col gap-z3">
          <div className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-z3">
            <Input
              id={field('amount')}
              name="amount"
              label={labels.amount}
              required
              inputMode="decimal"
              defaultValue={row.amountInput}
            />
            {row.isSplit ? (
              <Input
                id={field('monthly')}
                name="monthlyTotal"
                label={labels.monthlyTotal}
                required
                inputMode="decimal"
                defaultValue={row.monthlyTotalInput}
              />
            ) : null}
            {row.type === 'Escrow' ? (
              <Input
                id={field('target')}
                name="target"
                label={labels.target}
                inputMode="decimal"
                defaultValue={row.targetInput}
              />
            ) : null}
            <Input
              id={field('description')}
              name="description"
              label={labels.description}
              defaultValue={row.description ?? ''}
            />
            <Input
              id={field('notes')}
              name="notes"
              label={labels.notes}
              defaultValue={row.notes ?? ''}
            />
          </div>
          {state.error ? (
            <p role="alert" className="text-sm text-danger">
              {translate[state.error] ?? state.error}
            </p>
          ) : null}
          <div>
            <Button type="submit" disabled={pending}>
              {labels.saveEdit}
            </Button>
          </div>
        </form>
      ) : null}

      {row.isRunning && !readOnly ? (
        <EndDeduction
          driverId={driverId}
          deductionId={row.id}
          today={today}
          translate={translate}
          labels={labels}
        />
      ) : null}
    </li>
  )
}

/**
 * End a deduction on a date.
 *
 * ITS OWN FORM, because it posts a different action with its own state. Sharing
 * one `useActionState` would make a failed end render its error under the add
 * form, where a person is not looking.
 */
function EndDeduction({
  driverId,
  deductionId,
  today,
  translate,
  labels,
}: {
  driverId: string
  deductionId: string
  today: string
  /** The page's error keys in words; a refusal printed its key (audit 2026-11-17). */
  translate: Record<string, string>
  labels: Labels
}) {
  const [state, act, pending] = useActionState<DeductionState, FormData>(
    closeDeductionAction.bind(null, driverId, deductionId),
    DEDUCTION_INITIAL,
  )
  return (
    <form action={act} className="flex flex-wrap items-end gap-z2">
      <Input
        id={`deduction-${deductionId}-end`}
        name="effectiveTo"
        label={labels.close}
        defaultValue={today}
        inputMode="numeric"
        hint={labels.closeHint}
      />
      <Button type="submit" variant="secondary" disabled={pending}>
        {labels.close}
      </Button>
      {state.error ? (
        <span role="alert" className="text-xs text-danger">
          {translate[state.error] ?? state.error}
        </span>
      ) : null}
      <SavedNote state={state} labels={labels} />
    </form>
  )
}
