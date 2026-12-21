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
import type { CashKind } from '@/lib/office'
import {
  addCategoryAction,
  addTeamAction,
  deleteRecordAction,
  saveEmployeeAction,
  renameCategoryAction,
  savePaymentAction,
  saveRecordAction,
  setCategoryHiddenAction,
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

export interface RecordValues {
  /** Null for a new record. */
  id: string | null
  kind: CashKind
  date: string
  amount: string
  currency: OfficeCurrencyCode
  category: string
  description: string
  paidTo: string
  broughtBy: string
  note: string
  staffId: string
  /** `YYYY-MM`, a salary payment's month. */
  payMonth: string
}

export interface RecordLabels {
  type: string
  kinds: Record<CashKind, string>
  category: string
  description: string
  paidTo: string
  broughtBy: string
  note: string
  person: string
  month: string
  monthHint: string
}

/**
 * THE Cash book's one form (v11.77, brief §8 G2): a Type, and the fields that
 * type has. Every type: date, amount + currency. Edit opens it with the type
 * fixed. `kinds` is what this session may add — no Cash in for OFFICE (G3).
 */
export function RecordForm({
  title,
  values,
  kinds,
  categories,
  people,
  rates,
  words,
  labels,
  errors,
  back,
  cancelHref,
  locale,
}: {
  title: string
  values: RecordValues
  kinds: readonly CashKind[]
  categories: readonly SelectOption[]
  people: readonly SelectOption[]
  rates: readonly RateStep[]
  words: FormWords
  labels: RecordLabels
  errors: Record<string, string>
  back: string
  cancelHref: string
  locale: string
}) {
  const [state, action, pending] = useActionState(saveRecordAction, INITIAL)
  const [kind, setKind] = useState<CashKind>(values.kind)
  const [date, setDate] = useState(values.date)
  const editing = values.id !== null
  return (
    <form action={action} className={PANEL} aria-label={title}>
      <h2 className="text-md font-semibold text-ink">{title}</h2>
      <input type="hidden" name="id" value={values.id ?? ''} />
      <input type="hidden" name="back" value={back} />
      {editing ? <input type="hidden" name="type" value={kind} /> : null}
      <div className={GRID}>
        <Select
          id="office-record-type"
          label={labels.type}
          name={editing ? undefined : 'type'}
          value={kind}
          disabled={editing}
          onChange={(event) => {
            const next = kinds.find((k) => k === event.target.value)
            if (next) setKind(next)
          }}
          options={kinds.map((k) => ({ value: k, label: labels.kinds[k] }))}
        />
        <DateField
          id="office-record-date"
          words={words}
          value={date}
          onChange={setDate}
        />
        {kind === 'in' ? (
          <>
            <Input
              id="office-record-brought-by"
              label={labels.broughtBy}
              name="broughtBy"
              defaultValue={values.broughtBy}
              maxLength={200}
            />
            <Input
              id="office-record-note"
              label={labels.note}
              name="note"
              defaultValue={values.note}
              maxLength={500}
            />
          </>
        ) : null}
        {kind === 'expense' ? (
          <>
            <Select
              id="office-record-category"
              label={labels.category}
              name="category"
              defaultValue={values.category}
              options={categories}
              required
            />
            <Input
              id="office-record-description"
              label={labels.description}
              name="description"
              defaultValue={values.description}
              maxLength={500}
              required
            />
            <Input
              id="office-record-paid-to"
              label={labels.paidTo}
              name="paidTo"
              defaultValue={values.paidTo}
              maxLength={200}
            />
          </>
        ) : null}
        {kind === 'advance' || kind === 'salary' ? (
          <>
            <Select
              id="office-record-person"
              label={labels.person}
              name="staffId"
              defaultValue={values.staffId}
              options={[{ value: '', label: '—' }, ...people]}
              required
            />
            {kind === 'salary' ? (
              <Input
                id="office-record-month"
                label={labels.month}
                name="payMonth"
                defaultValue={values.payMonth}
                placeholder={labels.monthHint}
                required
              />
            ) : null}
            <Input
              id="office-record-note"
              label={labels.note}
              name="note"
              defaultValue={values.note}
              maxLength={500}
            />
          </>
        ) : null}
      </div>
      <div className={GRID}>
        <AmountFields
          idPrefix="office-record"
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

/**
 * Record payment, opened on an employee's month (v11.77; brief §6 R4, R6): the payment is FOR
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
  title: string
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
    title: string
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
          id="office-employee-title"
          label={extra.title}
          name="title"
          defaultValue={values.title}
          maxLength={200}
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

/** Delete, asked once (§6.12). Soft: the row leaves every list and total. */
export function DeleteRow({
  kind,
  id,
  back,
  label,
  confirm,
  errors,
}: {
  kind: CashKind
  id: string
  back: string
  label: string
  confirm: string
  errors: Record<string, string>
}) {
  const [state, action, pending] = useActionState(deleteRecordAction, INITIAL)
  return (
    <form
      action={action}
      onSubmit={(event) => {
        if (!window.confirm(confirm)) event.preventDefault()
      }}
      className="inline-flex items-center gap-z1"
    >
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="type" value={kind} />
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

/** Settings → Dushanbe office: "Add category" (§9 H5). */
export function CategoryAddForm({
  labels,
  errors,
}: {
  labels: { name: string; add: string }
  errors: Record<string, string>
}) {
  const [state, action, pending] = useActionState(addCategoryAction, INITIAL)
  return (
    <form action={action} className="flex flex-wrap items-end gap-z3">
      <Input
        id="office-category-name"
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

/**
 * Settings → Dushanbe office: one category's row — its name as a field with
 * Rename, and Hide / Show (§9 H5). A built-in's empty name puts the
 * language's own label back.
 */
export function CategoryRow({
  entry,
  labels,
  errors,
}: {
  entry: { key: string; name: string; builtIn: boolean; hidden: boolean }
  labels: {
    name: string
    rename: string
    hide: string
    show: string
    hidden: string
  }
  errors: Record<string, string>
}) {
  const [renamed, rename, renaming] = useActionState(
    renameCategoryAction,
    INITIAL,
  )
  const [toggled, toggle, toggling] = useActionState(
    setCategoryHiddenAction,
    INITIAL,
  )
  return (
    <li
      data-office-category={entry.key}
      className="flex flex-wrap items-end gap-z3 border-t border-border py-z2"
    >
      <form action={rename} className="flex flex-wrap items-end gap-z2">
        <input type="hidden" name="key" value={entry.key} />
        <Input
          id={`office-category-${entry.key}`}
          label={labels.name}
          name="name"
          defaultValue={entry.name}
          maxLength={100}
          required={!entry.builtIn}
        />
        <Button
          type="submit"
          variant="secondary"
          size="compact"
          disabled={renaming}
        >
          {labels.rename}
        </Button>
      </form>
      <form action={toggle}>
        <input type="hidden" name="key" value={entry.key} />
        <input
          type="hidden"
          name="hidden"
          value={entry.hidden ? 'false' : 'true'}
        />
        <Button
          type="submit"
          variant="secondary"
          size="compact"
          disabled={toggling}
        >
          {entry.hidden ? labels.show : labels.hide}
        </Button>
      </form>
      {entry.hidden ? (
        <span className="text-xs text-ink-3">{labels.hidden}</span>
      ) : null}
      <ErrorLine state={renamed} errors={errors} />
      <ErrorLine state={toggled} errors={errors} />
    </li>
  )
}
