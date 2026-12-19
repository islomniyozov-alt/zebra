'use client'

import Link from 'next/link'
import { useActionState, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select, type SelectOption } from '@/components/ui/Select'
import { normalizeTypedDate } from '@/lib/typed-date'
import {
  formatMinor,
  formatRate,
  officeAmounts,
  OFFICE_CURRENCIES,
  parseAmount,
  rateInForce,
  type OfficeCurrencyCode,
  type RateStep,
} from '@/lib/office-money'
import {
  addTeamAction,
  deleteAdvanceAction,
  deleteExpenseAction,
  deleteFundingAction,
  deletePaymentAction,
  saveAdvanceAction,
  saveEmployeeAction,
  saveExpenseAction,
  saveFundingAction,
  savePaymentAction,
  setEmployeeActiveAction,
  setRateAction,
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
  amount: string
  currency: string
  rateOn: string
  noRate: string
  tjs: string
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
 * The amount, its currency, and what will be stored (§6.12, brief §6 R2):
 * the rate in force on the typed date and the other currency's figure, from
 * the same `rateInForce` and `officeAmounts` the save calls — so what is saved
 * is what was seen.
 */
function AmountFields({
  idPrefix,
  words,
  rates,
  date,
  amount,
  currency,
  locale,
}: {
  idPrefix: string
  words: FormWords
  rates: readonly RateStep[]
  date: string
  amount: string
  currency: OfficeCurrencyCode
  locale: string
}) {
  const [typed, setTyped] = useState(amount)
  const [unit, setUnit] = useState<OfficeCurrencyCode>(currency)
  const iso = normalizeTypedDate(date, new Date())
  const rate = iso === null ? null : rateInForce(rates, iso)
  const parsed = parseAmount(typed)
  const stored =
    rate !== null && parsed.ok ? officeAmounts(unit, parsed.value, rate) : null
  const other =
    stored === null
      ? '—'
      : unit === 'TJS'
        ? `${formatMinor(stored.amountUsdCents, locale)} ${words.usd}`
        : `${formatMinor(stored.amountTjsDirams, locale)} ${words.tjs}`
  return (
    <>
      <Input
        id={`${idPrefix}-amount`}
        label={words.amount}
        name="amount"
        inputMode="decimal"
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        required
      />
      <Select
        id={`${idPrefix}-currency`}
        label={words.currency}
        name="currency"
        value={unit}
        onChange={(event) =>
          setUnit(event.target.value === 'USD' ? 'USD' : 'TJS')
        }
        options={OFFICE_CURRENCIES.map((code) => ({
          value: code,
          label: code === 'TJS' ? words.tjs : words.usd,
        }))}
      />
      <div className="flex flex-col gap-z1">
        <span className="text-sm font-medium text-ink-2">
          {rate === null
            ? words.rateOn
            : `${words.rateOn} ${formatRate(rate, locale)}`}
        </span>
        <output
          htmlFor={`${idPrefix}-amount ${idPrefix}-currency`}
          className="flex h-control items-center font-mono text-base tabular-nums text-ink"
        >
          {rate === null && iso !== null ? (
            <span className="text-sm text-warning">{words.noRate}</span>
          ) : (
            other
          )}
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

/** The date field, held in state so the amount's rate follows it. */
function DateField({
  id,
  words,
  value,
  onChange,
  name = 'date',
  label,
}: {
  id: string
  words: FormWords
  value: string
  onChange: (value: string) => void
  name?: string
  label?: string
}) {
  return (
    <Input
      id={id}
      label={label ?? words.date}
      name={name}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={words.dateHint}
      required
    />
  )
}

export interface ExpenseValues {
  id: string | null
  date: string
  category: string
  description: string
  paidTo: string
  amount: string
  currency: OfficeCurrencyCode
}

export function ExpenseForm({
  title,
  values,
  categories,
  rates,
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
  rates: readonly RateStep[]
  words: FormWords
  extra: { category: string; description: string; paidTo: string }
  errors: Record<string, string>
  back: string
  cancelHref: string
  locale: string
}) {
  const [state, action, pending] = useActionState(saveExpenseAction, INITIAL)
  const [date, setDate] = useState(values.date)
  return (
    <form action={action} className={PANEL} aria-label={title}>
      <h2 className="text-md font-semibold text-ink">{title}</h2>
      <input type="hidden" name="id" value={values.id ?? ''} />
      <input type="hidden" name="back" value={back} />
      <div className={GRID}>
        <DateField
          id="office-expense-date"
          words={words}
          value={date}
          onChange={setDate}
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
        <AmountFields
          idPrefix="office-expense"
          words={words}
          rates={rates}
          date={date}
          amount={values.amount}
          currency={values.currency}
          locale={locale}
        />
        <Actions words={words} pending={pending} cancelHref={cancelHref} />
      </div>
      <ErrorLine state={state} errors={errors} />
    </form>
  )
}

export interface FundingValues {
  id: string | null
  date: string
  broughtBy: string
  note: string
  amount: string
  currency: OfficeCurrencyCode
}

/** Cash brought into the office (v11.73, brief §7). OWNER and ADMIN. */
export function FundingForm({
  title,
  values,
  rates,
  words,
  extra,
  errors,
  back,
  cancelHref,
  locale,
}: {
  title: string
  values: FundingValues
  rates: readonly RateStep[]
  words: FormWords
  extra: { broughtBy: string; note: string }
  errors: Record<string, string>
  back: string
  cancelHref: string
  locale: string
}) {
  const [state, action, pending] = useActionState(saveFundingAction, INITIAL)
  const [date, setDate] = useState(values.date)
  return (
    <form action={action} className={PANEL} aria-label={title}>
      <h2 className="text-md font-semibold text-ink">{title}</h2>
      <input type="hidden" name="id" value={values.id ?? ''} />
      <input type="hidden" name="back" value={back} />
      <div className={GRID}>
        <DateField
          id="office-funding-date"
          words={words}
          value={date}
          onChange={setDate}
        />
        <Input
          id="office-funding-brought-by"
          label={extra.broughtBy}
          name="broughtBy"
          defaultValue={values.broughtBy}
          maxLength={200}
        />
        <Input
          id="office-funding-note"
          label={extra.note}
          name="note"
          defaultValue={values.note}
          maxLength={500}
        />
      </div>
      <div className={GRID}>
        <AmountFields
          idPrefix="office-funding"
          words={words}
          rates={rates}
          date={date}
          amount={values.amount}
          currency={values.currency}
          locale={locale}
        />
        <Actions words={words} pending={pending} cancelHref={cancelHref} />
      </div>
      <ErrorLine state={state} errors={errors} />
    </form>
  )
}

/** A cash advance (brief §6 R5). New only: a wrong one is deleted (R9). */
export function AdvanceForm({
  title,
  today,
  people,
  staffId,
  rates,
  words,
  extra,
  errors,
  back,
  cancelHref,
  locale,
}: {
  title: string
  today: string
  people: readonly SelectOption[]
  staffId: string
  rates: readonly RateStep[]
  words: FormWords
  extra: { person: string; note: string }
  errors: Record<string, string>
  back: string
  cancelHref: string
  locale: string
}) {
  const [state, action, pending] = useActionState(saveAdvanceAction, INITIAL)
  const [date, setDate] = useState(today)
  return (
    <form action={action} className={PANEL} aria-label={title}>
      <h2 className="text-md font-semibold text-ink">{title}</h2>
      <input type="hidden" name="back" value={back} />
      <div className={GRID}>
        <Select
          id="office-advance-person"
          label={extra.person}
          name="staffId"
          defaultValue={staffId}
          options={[{ value: '', label: '—' }, ...people]}
          required
        />
        <DateField
          id="office-advance-date"
          words={words}
          value={date}
          onChange={setDate}
        />
        <Input
          id="office-advance-note"
          label={extra.note}
          name="note"
          maxLength={500}
        />
      </div>
      <div className={GRID}>
        <AmountFields
          idPrefix="office-advance"
          words={words}
          rates={rates}
          date={date}
          amount=""
          currency="TJS"
          locale={locale}
        />
        <Actions words={words} pending={pending} cancelHref={cancelHref} />
      </div>
      <ErrorLine state={state} errors={errors} />
    </form>
  )
}

/**
 * Record payment, opened on a Pay row (brief §6 R4, R6): the payment is FOR
 * the row's month whatever its date. Prefilled with the remaining amount.
 */
export function PaymentForm({
  title,
  staffId,
  payMonth,
  today,
  remaining,
  rates,
  words,
  extra,
  errors,
  back,
  cancelHref,
  locale,
}: {
  title: string
  staffId: string
  payMonth: string
  today: string
  remaining: string
  rates: readonly RateStep[]
  words: FormWords
  extra: { note: string }
  errors: Record<string, string>
  back: string
  cancelHref: string
  locale: string
}) {
  const [state, action, pending] = useActionState(savePaymentAction, INITIAL)
  const [date, setDate] = useState(today)
  return (
    <form action={action} className={PANEL} aria-label={title}>
      <h2 className="text-md font-semibold text-ink">{title}</h2>
      <input type="hidden" name="back" value={back} />
      <input type="hidden" name="staffId" value={staffId} />
      <input type="hidden" name="payMonth" value={payMonth} />
      <div className={GRID}>
        <DateField
          id="office-payment-date"
          words={words}
          value={date}
          onChange={setDate}
        />
        <Input
          id="office-payment-note"
          label={extra.note}
          name="note"
          maxLength={500}
        />
      </div>
      <div className={GRID}>
        <AmountFields
          idPrefix="office-payment"
          words={words}
          rates={rates}
          date={date}
          amount={remaining}
          currency="TJS"
          locale={locale}
        />
        <Actions words={words} pending={pending} cancelHref={cancelHref} />
      </div>
      <ErrorLine state={state} errors={errors} />
    </form>
  )
}

export interface EmployeeValues {
  id: string | null
  name: string
  team: string
  salary: string
  startDate: string
}

export function EmployeeForm({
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
  values: EmployeeValues
  teams: readonly SelectOption[]
  words: FormWords
  extra: {
    name: string
    team: string
    salary: string
    salaryHint: string
    startDate: string
  }
  errors: Record<string, string>
  back: string
  cancelHref: string
}) {
  const [state, action, pending] = useActionState(saveEmployeeAction, INITIAL)
  return (
    <form action={action} className={PANEL} aria-label={title}>
      <h2 className="text-md font-semibold text-ink">{title}</h2>
      <input type="hidden" name="id" value={values.id ?? ''} />
      <input type="hidden" name="back" value={back} />
      <div className={GRID}>
        <Input
          id="office-employee-name"
          label={extra.name}
          name="name"
          defaultValue={values.name}
          maxLength={200}
          required
        />
        <Select
          id="office-employee-team"
          label={extra.team}
          name="team"
          defaultValue={values.team}
          options={teams}
          required
        />
        <Input
          id="office-employee-salary"
          label={extra.salary}
          name="salary"
          inputMode="decimal"
          defaultValue={values.salary}
          hint={values.id === null ? undefined : extra.salaryHint}
          required
        />
        <Input
          id="office-employee-start"
          label={extra.startDate}
          name="startDate"
          defaultValue={values.startDate}
          placeholder={words.dateHint}
          required
        />
        <Actions words={words} pending={pending} cancelHref={cancelHref} />
      </div>
      <ErrorLine state={state} errors={errors} />
    </form>
  )
}

const DELETES = {
  expense: deleteExpenseAction,
  advance: deleteAdvanceAction,
  payment: deletePaymentAction,
  funding: deleteFundingAction,
} as const

/** Delete, asked once (§6.12). Soft: the row leaves every list and total. */
export function DeleteRow({
  kind,
  id,
  back,
  label,
  confirm,
  errors,
}: {
  kind: keyof typeof DELETES
  id: string
  back: string
  label: string
  confirm: string
  errors: Record<string, string>
}) {
  const [state, action, pending] = useActionState(DELETES[kind], INITIAL)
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

/** Active on or off. Nobody is deleted (§6.12, brief §6 R3). */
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
  const [, action, pending] = useActionState(setEmployeeActiveAction, INITIAL)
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

/** Settings → Dushanbe office: a new rate from a date on (brief §6 R1). */
export function RateForm({
  today,
  words,
  labels,
  errors,
}: {
  today: string
  words: FormWords
  labels: { effectiveFrom: string; rate: string }
  errors: Record<string, string>
}) {
  const [state, action, pending] = useActionState(setRateAction, INITIAL)
  return (
    <form action={action} className="flex flex-wrap items-end gap-z3">
      <Input
        id="office-rate-from"
        label={labels.effectiveFrom}
        name="effectiveFrom"
        defaultValue={today}
        placeholder={words.dateHint}
        required
      />
      <Input
        id="office-rate-value"
        label={labels.rate}
        name="rate"
        inputMode="decimal"
        required
      />
      <Button type="submit" variant="primary" disabled={pending}>
        {words.save}
      </Button>
      <ErrorLine state={state} errors={errors} />
    </form>
  )
}

/** Settings → Dushanbe office: a team (addendum 2, brief §6 R10). */
export function TeamForm({
  labels,
  errors,
}: {
  labels: { name: string; add: string }
  errors: Record<string, string>
}) {
  const [state, action, pending] = useActionState(addTeamAction, INITIAL)
  return (
    <form action={action} className="flex flex-wrap items-end gap-z3">
      <Input
        id="office-team-name"
        label={labels.name}
        name="name"
        maxLength={100}
        required
      />
      <Button type="submit" variant="secondary" disabled={pending}>
        {labels.add}
      </Button>
      <ErrorLine state={state} errors={errors} />
    </form>
  )
}
