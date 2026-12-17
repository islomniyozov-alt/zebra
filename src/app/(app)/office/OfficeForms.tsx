'use client'

import Link from 'next/link'
import { useActionState, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select, type SelectOption } from '@/components/ui/Select'
import { formatCents } from '@/lib/money'
import { officeUsdCents, parseRate, parseTjs } from '@/lib/office-money'
import {
  deleteExpenseAction,
  deletePaymentAction,
  saveExpenseAction,
  savePaymentAction,
  saveStaffAction,
  setStaffActiveAction,
  type OfficeFormState,
} from './actions'

// ---------------------------------------------------------------------------
// THE DUSHANBE OFFICE'S FORMS (TMS §6.12). Words arrive translated from the
// server; errors arrive as `office.error.*` codes and are looked up in the
// `errors` map the page hands over, so nothing here holds a sentence.
// ---------------------------------------------------------------------------

const INITIAL: OfficeFormState = { error: null }

export interface FormWords {
  save: string
  cancel: string
  date: string
  dateHint: string
  tjs: string
  rate: string
  rateHint: string
  usd: string
}

function ErrorLine({
  state,
  errors,
}: {
  state: OfficeFormState
  errors: Record<string, string>
}) {
  if (!state.error) return null
  return (
    <p role="alert" className="text-base text-danger">
      {errors[state.error] ?? state.error}
    </p>
  )
}

/**
 * TJS, rate, and the USD figure they make — shown as it is typed, so what is
 * saved is what was seen (§6.12). The same `officeUsdCents` the save calls.
 */
function MoneyFields({
  idPrefix,
  words,
  tjs,
  rate,
  locale,
}: {
  idPrefix: string
  words: FormWords
  tjs: string
  rate: string
  locale: string
}) {
  const [typedTjs, setTjs] = useState(tjs)
  const [typedRate, setRate] = useState(rate)
  const amount = parseTjs(typedTjs)
  const quote = parseRate(typedRate)
  const usd =
    amount.ok && quote.ok
      ? formatCents(officeUsdCents(amount.value, quote.value), locale)
      : '—'
  return (
    <>
      <Input
        id={`${idPrefix}-tjs`}
        label={words.tjs}
        name="tjs"
        inputMode="decimal"
        value={typedTjs}
        onChange={(event) => setTjs(event.target.value)}
        required
      />
      <Input
        id={`${idPrefix}-rate`}
        label={words.rate}
        name="rate"
        inputMode="decimal"
        value={typedRate}
        onChange={(event) => setRate(event.target.value)}
        hint={rate !== '' ? words.rateHint : undefined}
        required
      />
      <div className="flex flex-col gap-z1">
        <span className="text-sm font-medium text-ink-2">{words.usd}</span>
        <output
          htmlFor={`${idPrefix}-tjs ${idPrefix}-rate`}
          className="flex h-control items-center font-mono text-base tabular-nums text-ink"
        >
          {usd}
        </output>
      </div>
    </>
  )
}

function Actions({
  words,
  pending,
  cancelHref,
}: {
  words: FormWords
  pending: boolean
  cancelHref: string
}) {
  return (
    <div className="flex items-end gap-z2">
      <Button type="submit" variant="primary" disabled={pending}>
        {words.save}
      </Button>
      <Link href={cancelHref}>
        <Button type="button" variant="ghost">
          {words.cancel}
        </Button>
      </Link>
    </div>
  )
}

const PANEL =
  'flex flex-col gap-z3 border-b border-border bg-surface-2 px-gutter py-z3'
const GRID = 'grid grid-cols-1 gap-z3 sm:grid-cols-3 lg:grid-cols-6'

export interface ExpenseValues {
  id: string | null
  date: string
  category: string
  description: string
  paidTo: string
  tjs: string
  rate: string
}

export function ExpenseForm({
  title,
  values,
  categories,
  words,
  extra,
  errors,
  back,
  cancelHref,
  locale,
}: {
  title: string
  values: ExpenseValues
  categories: readonly SelectOption[]
  words: FormWords
  extra: { category: string; description: string; paidTo: string }
  errors: Record<string, string>
  back: string
  cancelHref: string
  locale: string
}) {
  const [state, action, pending] = useActionState(saveExpenseAction, INITIAL)
  return (
    <form action={action} className={PANEL} aria-label={title}>
      <h2 className="text-md font-semibold text-ink">{title}</h2>
      <input type="hidden" name="id" value={values.id ?? ''} />
      <input type="hidden" name="back" value={back} />
      <div className={GRID}>
        <Input
          id="office-expense-date"
          label={words.date}
          name="date"
          defaultValue={values.date}
          placeholder={words.dateHint}
          required
        />
        <Select
          id="office-expense-category"
          label={extra.category}
          name="category"
          defaultValue={values.category}
          options={categories}
          required
        />
        <Input
          id="office-expense-description"
          label={extra.description}
          name="description"
          defaultValue={values.description}
          maxLength={500}
          required
        />
        <Input
          id="office-expense-paid-to"
          label={extra.paidTo}
          name="paidTo"
          defaultValue={values.paidTo}
          maxLength={200}
        />
      </div>
      <div className={GRID}>
        <MoneyFields
          idPrefix="office-expense"
          words={words}
          tjs={values.tjs}
          rate={values.rate}
          locale={locale}
        />
        <Actions words={words} pending={pending} cancelHref={cancelHref} />
      </div>
      <ErrorLine state={state} errors={errors} />
    </form>
  )
}

export interface PaymentValues {
  id: string | null
  date: string
  staffId: string
  note: string
  tjs: string
  rate: string
}

export function PaymentForm({
  title,
  values,
  people,
  words,
  extra,
  errors,
  back,
  cancelHref,
  locale,
}: {
  title: string
  values: PaymentValues
  people: readonly SelectOption[]
  words: FormWords
  extra: { person: string; note: string }
  errors: Record<string, string>
  back: string
  cancelHref: string
  locale: string
}) {
  const [state, action, pending] = useActionState(savePaymentAction, INITIAL)
  return (
    <form action={action} className={PANEL} aria-label={title}>
      <h2 className="text-md font-semibold text-ink">{title}</h2>
      <input type="hidden" name="id" value={values.id ?? ''} />
      <input type="hidden" name="back" value={back} />
      <div className={GRID}>
        <Select
          id="office-payment-person"
          label={extra.person}
          name="staffId"
          defaultValue={values.staffId}
          options={[{ value: '', label: '—' }, ...people]}
          required
        />
        <Input
          id="office-payment-date"
          label={words.date}
          name="date"
          defaultValue={values.date}
          placeholder={words.dateHint}
          required
        />
        <Input
          id="office-payment-note"
          label={extra.note}
          name="note"
          defaultValue={values.note}
          maxLength={500}
        />
      </div>
      <div className={GRID}>
        <MoneyFields
          idPrefix="office-payment"
          words={words}
          tjs={values.tjs}
          rate={values.rate}
          locale={locale}
        />
        <Actions words={words} pending={pending} cancelHref={cancelHref} />
      </div>
      <ErrorLine state={state} errors={errors} />
    </form>
  )
}

export function StaffForm({
  title,
  values,
  teams,
  words,
  extra,
  errors,
  back,
  cancelHref,
}: {
  title: string
  values: { id: string | null; name: string; team: string }
  teams: readonly SelectOption[]
  words: FormWords
  extra: { name: string; team: string }
  errors: Record<string, string>
  back: string
  cancelHref: string
}) {
  const [state, action, pending] = useActionState(saveStaffAction, INITIAL)
  return (
    <form action={action} className={PANEL} aria-label={title}>
      <h2 className="text-md font-semibold text-ink">{title}</h2>
      <input type="hidden" name="id" value={values.id ?? ''} />
      <input type="hidden" name="back" value={back} />
      <div className={GRID}>
        <Input
          id="office-staff-name"
          label={extra.name}
          name="name"
          defaultValue={values.name}
          maxLength={200}
          required
        />
        <Select
          id="office-staff-team"
          label={extra.team}
          name="team"
          defaultValue={values.team}
          options={teams}
          required
        />
        <Actions words={words} pending={pending} cancelHref={cancelHref} />
      </div>
      <ErrorLine state={state} errors={errors} />
    </form>
  )
}

/** Delete, asked once (§6.12). Soft: the row leaves every list and total. */
export function DeleteRow({
  kind,
  id,
  back,
  label,
  confirm,
  errors,
}: {
  kind: 'expense' | 'payment'
  id: string
  back: string
  label: string
  confirm: string
  errors: Record<string, string>
}) {
  const [state, action, pending] = useActionState(
    kind === 'expense' ? deleteExpenseAction : deletePaymentAction,
    INITIAL,
  )
  return (
    <form
      action={action}
      onSubmit={(event) => {
        if (!window.confirm(confirm)) event.preventDefault()
      }}
      className="inline-flex items-center gap-z1"
    >
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="back" value={back} />
      <Button type="submit" variant="ghost" size="compact" disabled={pending}>
        {label}
      </Button>
      {state.error ? (
        <span role="alert" className="text-xs text-danger">
          {errors[state.error] ?? state.error}
        </span>
      ) : null}
    </form>
  )
}

/** Active on or off. Nobody is deleted from the staff list (§6.12). */
export function ActiveToggle({
  id,
  active,
  back,
  label,
}: {
  id: string
  active: boolean
  back: string
  label: string
}) {
  const [, action, pending] = useActionState(setStaffActiveAction, INITIAL)
  return (
    <form action={action} className="inline-flex">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="active" value={active ? 'false' : 'true'} />
      <input type="hidden" name="back" value={back} />
      <Button type="submit" variant="ghost" size="compact" disabled={pending}>
        {label}
      </Button>
    </form>
  )
}
