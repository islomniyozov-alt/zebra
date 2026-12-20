import type {
  OfficeCurrency,
  OfficeExpenseCategory,
} from '@/generated/prisma/client'
import type { TxClient } from './tenancy'
import { dateRange } from './date-range'
import { normalizeTypedDate, utcMidnight } from './typed-date'
import type { RawParams } from './list-view'
import {
  isOfficeCurrency,
  officeAmounts,
  parseAmount,
  parseRate,
  rateInForce,
  type OfficeCurrencyCode,
  type OfficeMoneyError,
  type RateStep,
} from './office-money'
import {
  addMonths,
  isMonth,
  ledgerLines,
  monthFirst,
  monthKey,
  salaryFor,
  type EmployeeBook,
  type Month,
  type MonthLine,
} from './office-pay'

// ---------------------------------------------------------------------------
// THE DUSHANBE OFFICE (TMS §6.12; DUSHANBE-OFFICE-BRIEF.md, §6 for the
// rework).
//
// The Tajikistan side's books: expenses, cash in, the employees and their
// pay, one TJS-per-USD rate. The Cash book that lists them all is
// office-cash.ts (v11.77). KEPT APART FROM ACCOUNTING — these
// tables are read here and nowhere else, and this module imports nothing that
// reads a settlement, an invoice, a payment, a load or driver pay
// (tests/office-isolation.test.ts holds both directions by reading the
// source).
//
// ONE PREDICATE PER BEHAVIOUR. A deleted row is excluded by `liveOfficeRow`.
// The rate on an entry is `rateInForce`. A month's pay is `ledgerLines`
// (office-pay.ts). A team key is checked by `officeTeamKey`. Every record of
// the Cash book is filtered by `cashBookList` (office-cash.ts), which the
// page and the CSV both call.
// ---------------------------------------------------------------------------

export const OFFICE_CATEGORIES = [
  'RENT',
  'UTILITIES',
  'INTERNET_PHONE',
  'OFFICE_SUPPLIES',
  'COFFEE_KITCHEN',
  'EQUIPMENT',
  'TRANSPORT',
  'OTHER',
] as const satisfies readonly OfficeExpenseCategory[]

/**
 * THE BUILT-IN TEAMS, in the owner's order (addendum 2, brief §6 R10). A team
 * added in Settings is an `OfficeCustomTeam` row, not a code here.
 */
export const OFFICE_TEAMS = [
  'DISPATCH',
  'UPDATER',
  'FLEET',
  'ACCOUNTING',
  'SAFETY',
  'CLEANING',
  'OTHER',
] as const
export type OfficeBuiltInTeam = (typeof OFFICE_TEAMS)[number]

export const isOfficeCategory = (
  value: unknown,
): value is OfficeExpenseCategory =>
  (OFFICE_CATEGORIES as readonly unknown[]).includes(value)

export const isBuiltInTeam = (value: unknown): value is OfficeBuiltInTeam =>
  (OFFICE_TEAMS as readonly unknown[]).includes(value)

/** A team OWNER or ADMIN added in Settings. */
export interface OfficeCustomTeamRow {
  id: string
  name: string
}

/**
 * THE team-key check (R10): a built-in code, or the id of a team added in
 * THIS organization. Every write that names a team asks this and nothing else.
 */
export function officeTeamKey(
  key: string,
  customs: readonly OfficeCustomTeamRow[],
): boolean {
  return isBuiltInTeam(key) || customs.some((team) => team.id === key)
}

/**
 * The team select (R10): the built-ins but OTHER in the owner's order, the
 * added teams by name, then OTHER.
 */
export function teamChoices(
  customs: readonly OfficeCustomTeamRow[],
  label: (code: OfficeBuiltInTeam) => string,
): { value: string; label: string }[] {
  const builtIn = OFFICE_TEAMS.filter((code) => code !== 'OTHER').map(
    (code) => ({ value: code, label: label(code) }),
  )
  const added = [...customs]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((team) => ({ value: team.id, label: team.name }))
  return [...builtIn, ...added, { value: 'OTHER', label: label('OTHER') }]
}

/** A team key in words — a built-in's label or the added team's name. */
export function teamName(
  key: string,
  customs: readonly OfficeCustomTeamRow[],
  label: (code: OfficeBuiltInTeam) => string,
): string {
  if (isBuiltInTeam(key)) return label(key)
  return customs.find((team) => team.id === key)?.name ?? key
}

/** THE soft-delete predicate (brief D5). Every reader of the books uses it. */
export const liveOfficeRow = { deletedAt: null } as const

// ── ROWS ────────────────────────────────────────────────────────────────────

/** What every money row stores (brief §6 R2). */
interface StoredAmounts {
  currency: OfficeCurrency
  amountMinor: number
  rateTjsPerUsd4: number
  amountTjsDirams: number
  amountUsdCents: number
}

export interface OfficeExpenseRow extends StoredAmounts {
  id: string
  date: Date
  category: OfficeExpenseCategory
  description: string
  paidTo: string | null
  enteredByName: string | null
  createdAt: Date
}

export interface OfficeAdvanceRow extends StoredAmounts {
  id: string
  date: Date
  staffId: string
  staffName: string
  teamKey: string
  note: string | null
  enteredByName: string | null
  createdAt: Date
}

export interface OfficePaymentRow extends StoredAmounts {
  id: string
  date: Date
  payMonth: Date
  staffId: string
  note: string | null
  enteredByName: string | null
  createdAt: Date
}

/** Cash brought into the office (brief §7, migration 82). `office.funding` only. */
export interface OfficeFundingRow extends StoredAmounts {
  id: string
  date: Date
  broughtBy: string | null
  note: string | null
  enteredByName: string | null
  createdAt: Date
}

/** An employee with everything their months are computed from. */
export interface OfficeEmployee extends EmployeeBook {
  name: string
  teamKey: string
  /** Optional (migration 85). */
  title: string | null
  active: boolean
  advances: OfficeAdvanceRow[]
  payments: OfficePaymentRow[]
}

const amountColumns = {
  currency: true,
  amountMinor: true,
  rateTjsPerUsd4: true,
  amountTjsDirams: true,
  amountUsdCents: true,
} as const

const isoDay = (date: Date): string => date.toISOString().slice(0, 10)

/** Every live expense, newest first. One statement. */
export async function readOfficeExpenses(
  tx: TxClient,
): Promise<OfficeExpenseRow[]> {
  const rows = await tx.officeExpense.findMany({
    where: liveOfficeRow,
    orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
    select: {
      id: true,
      date: true,
      category: true,
      description: true,
      paidTo: true,
      ...amountColumns,
      createdAt: true,
      enteredBy: { select: { name: true } },
    },
  })
  return rows.map(({ enteredBy, ...row }) => ({
    ...row,
    enteredByName: enteredBy?.name ?? null,
  }))
}

/**
 * Every live funding row, newest first. One statement. The caller holds
 * `office.funding:read` — OWNER and ADMIN — and nothing else calls it.
 */
export async function readOfficeFunding(
  tx: TxClient,
): Promise<OfficeFundingRow[]> {
  const rows = await tx.officeFunding.findMany({
    where: liveOfficeRow,
    orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
    select: {
      id: true,
      date: true,
      broughtBy: true,
      note: true,
      ...amountColumns,
      createdAt: true,
      enteredBy: { select: { name: true } },
    },
  })
  return rows.map(({ enteredBy, ...row }) => ({
    ...row,
    enteredByName: enteredBy?.name ?? null,
  }))
}

/**
 * Every employee with their salary steps and their LIVE advances and payments
 * — the books the ledger, Pay and Summary compute from. One statement
 * (`relationJoins`). Active first, then by name.
 */
export async function readOfficeEmployees(
  tx: TxClient,
): Promise<OfficeEmployee[]> {
  const rows = await tx.officeStaff.findMany({
    orderBy: [{ active: 'desc' }, { name: 'asc' }],
    select: {
      id: true,
      name: true,
      teamKey: true,
      title: true,
      active: true,
      startDate: true,
      salaries: { select: { fromMonth: true, amountTjsDirams: true } },
      advances: {
        where: liveOfficeRow,
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        select: {
          id: true,
          date: true,
          note: true,
          ...amountColumns,
          createdAt: true,
          enteredBy: { select: { name: true } },
        },
      },
      payments: {
        where: liveOfficeRow,
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        select: {
          id: true,
          date: true,
          payMonth: true,
          note: true,
          ...amountColumns,
          createdAt: true,
          enteredBy: { select: { name: true } },
        },
      },
    },
  })
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    teamKey: row.teamKey,
    title: row.title,
    active: row.active,
    startDate: isoDay(row.startDate),
    salaries: row.salaries.map((step) => ({
      fromMonth: monthKey(step.fromMonth),
      amountTjsDirams: step.amountTjsDirams,
    })),
    advances: row.advances.map(({ enteredBy, ...advance }) => ({
      ...advance,
      staffId: row.id,
      staffName: row.name,
      teamKey: row.teamKey,
      enteredByName: enteredBy?.name ?? null,
    })),
    payments: row.payments.map(({ enteredBy, ...payment }) => ({
      ...payment,
      staffId: row.id,
      enteredByName: enteredBy?.name ?? null,
    })),
  }))
}

/** The teams added in Settings, by name. */
export async function readOfficeTeams(
  tx: TxClient,
): Promise<OfficeCustomTeamRow[]> {
  return tx.officeCustomTeam.findMany({
    orderBy: { name: 'asc' },
    select: { id: true, name: true },
  })
}

export interface OfficeRateRow extends RateStep {
  id: string
  setByName: string | null
}

/** The rate history, newest effective date first. */
export async function readOfficeRates(tx: TxClient): Promise<OfficeRateRow[]> {
  const rows = await tx.officeRate.findMany({
    orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
    select: {
      id: true,
      effectiveFrom: true,
      rateTjsPerUsd4: true,
      createdAt: true,
      setBy: { select: { name: true } },
    },
  })
  return rows.map(({ setBy, effectiveFrom, ...row }) => ({
    ...row,
    effectiveFrom: isoDay(effectiveFrom),
    setByName: setBy?.name ?? null,
  }))
}

// ── THE LISTS: ONE PREDICATE EACH ──────────────────────────────────────────

const one = (value: RawParams[string]): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null

/**
 * The list's range from the URL, the way every From – To in Zebra reads it
 * (`dateRange`, §7.4.1). Written back in full so the filter and the chip
 * never disagree about half of it.
 */
export function officeRangeParams(raw: RawParams): RawParams {
  const range = dateRange(one(raw.from), one(raw.to))
  const rest: RawParams = { ...raw }
  delete rest.from
  delete rest.to
  return range === null ? rest : { ...rest, from: range.from, to: range.to }
}

/**
 * Today in Dushanbe, `YYYY-MM-DD`. The office is in Asia/Dushanbe (UTC+5, no
 * daylight saving), so at 3am there the US-side "today" is still yesterday.
 */
export function officeToday(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dushanbe',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

// ── THE EMPLOYEE'S MONTHS (R5, R6) ─────────────────────────────────────────

/** The last month the ledger runs to: this month, or a later entry's month. */
export function ledgerThrough(employee: EmployeeBook, today: string): Month {
  let through = monthKey(today)
  for (const month of [
    ...employee.advances.map((row) => monthKey(row.date)),
    ...employee.payments.map((row) => monthKey(row.payMonth)),
  ]) {
    if (month > through) through = month
  }
  return through
}

/** The salary shown on the employee: the one in force this month. */
export function currentSalary(employee: EmployeeBook, today: string): number {
  return salaryFor(employee, monthKey(today))
}

/** The last salary above zero — what activating again restores (R3). */
export function lastPaidSalary(employee: EmployeeBook): number {
  const steps = [...employee.salaries].sort((a, b) =>
    b.fromMonth.localeCompare(a.fromMonth),
  )
  return steps.find((step) => step.amountTjsDirams > 0)?.amountTjsDirams ?? 0
}

/** An employee's line for a month — the Pay view's row. */
export function employeeMonth(
  employee: OfficeEmployee,
  month: Month,
): MonthLine {
  const lines = ledgerLines(employee, month)
  const last = lines.at(-1)
  return last?.month === month
    ? last
    : {
        month,
        salary: 0,
        advances: 0,
        advancesUsd: 0,
        carryIn: 0,
        net: 0,
        paid: 0,
        paidUsd: 0,
        remaining: 0,
        carryOut: 0,
        settled: false,
        balance: 0,
      }
}

// ── THE FORMS ──────────────────────────────────────────────────────────────

/** Why a form was refused, as the last part of an `office.error.*` key. */
export type OfficeFormError =
  | OfficeMoneyError
  | 'dateRequired'
  | 'dateInvalid'
  | 'categoryInvalid'
  | 'descriptionRequired'
  | 'currencyInvalid'
  | 'noRate'
  | 'staffRequired'
  | 'staffInactive'
  | 'monthInvalid'
  | 'nameRequired'
  | 'teamInvalid'
  | 'teamExists'
  | 'notFound'
  | 'typeInvalid'

export type FormResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: OfficeFormError }

type Fields = Record<string, string | undefined>

const text = (fields: Fields, key: string): string => (fields[key] ?? '').trim()

/** A typed date (brief D4): 12/17/2026, 12/17/26, 2026-12-17. */
function parseDate(input: string, today: Date): FormResult<string> {
  if (input === '') return { ok: false, error: 'dateRequired' }
  const iso = normalizeTypedDate(input, today)
  return iso === null
    ? { ok: false, error: 'dateInvalid' }
    : { ok: true, value: iso }
}

/** One amount and its currency, as entered (brief §6 R2). */
export interface EnteredAmount {
  currency: OfficeCurrencyCode
  amountMinor: number
}

function parseEntered(fields: Fields): FormResult<EnteredAmount> {
  const currency = text(fields, 'currency') || 'TJS'
  if (!isOfficeCurrency(currency))
    return { ok: false, error: 'currencyInvalid' }
  const amount = parseAmount(text(fields, 'amount'))
  if (!amount.ok) return amount
  return { ok: true, value: { currency, amountMinor: amount.value } }
}

export interface ExpenseInput extends EnteredAmount {
  date: string
  category: OfficeExpenseCategory
  description: string
  paidTo: string | null
}

export function parseExpenseForm(
  fields: Fields,
  today: Date = new Date(),
): FormResult<ExpenseInput> {
  const date = parseDate(text(fields, 'date'), today)
  if (!date.ok) return date
  const category = text(fields, 'category')
  if (!isOfficeCategory(category))
    return { ok: false, error: 'categoryInvalid' }
  const description = text(fields, 'description')
  if (description === '') return { ok: false, error: 'descriptionRequired' }
  const amount = parseEntered(fields)
  if (!amount.ok) return amount
  const paidTo = text(fields, 'paidTo')
  return {
    ok: true,
    value: {
      date: date.value,
      category,
      description,
      paidTo: paidTo === '' ? null : paidTo,
      ...amount.value,
    },
  }
}

export interface AdvanceInput extends EnteredAmount {
  staffId: string
  date: string
  note: string | null
}

export function parseAdvanceForm(
  fields: Fields,
  today: Date = new Date(),
): FormResult<AdvanceInput> {
  const staffId = text(fields, 'staffId')
  if (staffId === '') return { ok: false, error: 'staffRequired' }
  const date = parseDate(text(fields, 'date'), today)
  if (!date.ok) return date
  const amount = parseEntered(fields)
  if (!amount.ok) return amount
  const note = text(fields, 'note')
  return {
    ok: true,
    value: {
      staffId,
      date: date.value,
      note: note === '' ? null : note,
      ...amount.value,
    },
  }
}

export interface PaymentInput extends AdvanceInput {
  /** The month the payment is FOR (R4). */
  payMonth: Month
}

export function parsePaymentForm(
  fields: Fields,
  today: Date = new Date(),
): FormResult<PaymentInput> {
  const payMonth = text(fields, 'payMonth')
  if (!isMonth(payMonth)) return { ok: false, error: 'monthInvalid' }
  const advance = parseAdvanceForm(fields, today)
  if (!advance.ok) return advance
  return { ok: true, value: { ...advance.value, payMonth } }
}

export interface FundingInput extends EnteredAmount {
  date: string
  broughtBy: string | null
  note: string | null
}

export function parseFundingForm(
  fields: Fields,
  today: Date = new Date(),
): FormResult<FundingInput> {
  const date = parseDate(text(fields, 'date'), today)
  if (!date.ok) return date
  const amount = parseEntered(fields)
  if (!amount.ok) return amount
  const broughtBy = text(fields, 'broughtBy')
  const note = text(fields, 'note')
  return {
    ok: true,
    value: {
      date: date.value,
      broughtBy: broughtBy === '' ? null : broughtBy,
      note: note === '' ? null : note,
      ...amount.value,
    },
  }
}

export interface EmployeeInput {
  name: string
  teamKey: string
  title: string | null
  salaryTjsDirams: number
  startDate: string
}

export function parseEmployeeForm(
  fields: Fields,
  today: Date = new Date(),
): FormResult<EmployeeInput> {
  const name = text(fields, 'name')
  if (name === '') return { ok: false, error: 'nameRequired' }
  const teamKey = text(fields, 'team')
  if (teamKey === '') return { ok: false, error: 'teamInvalid' }
  const salary = parseAmount(text(fields, 'salary'))
  if (!salary.ok) return salary
  const start = parseDate(text(fields, 'startDate'), today)
  if (!start.ok) return start
  const title = text(fields, 'title')
  return {
    ok: true,
    value: {
      name,
      teamKey,
      title: title === '' ? null : title,
      salaryTjsDirams: salary.value,
      startDate: start.value,
    },
  }
}

export interface RateInput {
  effectiveFrom: string
  rateTjsPerUsd4: number
}

export function parseRateForm(
  fields: Fields,
  today: Date = new Date(),
): FormResult<RateInput> {
  const date = parseDate(text(fields, 'effectiveFrom'), today)
  if (!date.ok) return date
  const rate = parseRate(text(fields, 'rate'))
  if (!rate.ok) return rate
  return {
    ok: true,
    value: { effectiveFrom: date.value, rateTjsPerUsd4: rate.value },
  }
}

export function parseTeamForm(fields: Fields): FormResult<{ name: string }> {
  const name = text(fields, 'name').replace(/\s+/g, ' ')
  if (name === '') return { ok: false, error: 'nameRequired' }
  return { ok: true, value: { name } }
}

// ── THE WRITES ─────────────────────────────────────────────────────────────
//
// Each runs inside the caller's tenant transaction (`withCurrentOrg`), so the
// audit extension writes its row for every create and update, the soft delete
// included (brief D5).

export interface Actor {
  organizationId: string
  userId: string
}

/**
 * THE stored figures for an entry dated `isoDate` (R1, R2): the rate in force
 * that day, or the refusal by name. Two statements at most: the history is a
 * handful of rows.
 */
async function amountsOn(
  tx: TxClient,
  isoDate: string,
  entered: EnteredAmount,
): Promise<FormResult<StoredAmounts>> {
  const rates = await readOfficeRates(tx)
  const rate = rateInForce(rates, isoDate)
  if (rate === null) return { ok: false, error: 'noRate' }
  return {
    ok: true,
    value: officeAmounts(entered.currency, entered.amountMinor, rate),
  }
}

/** Add an expense (`id` null) or change a live one, at the rate on its date. */
export async function saveOfficeExpense(
  tx: TxClient,
  actor: Actor,
  id: string | null,
  input: ExpenseInput,
): Promise<FormResult<{ id: string }>> {
  if (id !== null) {
    const live = await tx.officeExpense.findFirst({
      where: { id, ...liveOfficeRow },
      select: { id: true },
    })
    if (!live) return { ok: false, error: 'notFound' }
  }
  const amounts = await amountsOn(tx, input.date, input)
  if (!amounts.ok) return amounts
  const data = {
    date: utcMidnight(input.date),
    category: input.category,
    description: input.description,
    paidTo: input.paidTo,
    ...amounts.value,
  }
  if (id === null) {
    const created = await tx.officeExpense.create({
      data: {
        ...data,
        organizationId: actor.organizationId,
        enteredByUserId: actor.userId,
      },
      select: { id: true },
    })
    return { ok: true, value: created }
  }
  await tx.officeExpense.update({ where: { id }, data })
  return { ok: true, value: { id } }
}

/** Soft-delete a live expense: it leaves every list, total and CSV (D5). */
export async function deleteOfficeExpense(
  tx: TxClient,
  actor: Actor,
  id: string,
): Promise<FormResult<{ id: string }>> {
  const live = await tx.officeExpense.findFirst({
    where: { id, ...liveOfficeRow },
    select: { id: true },
  })
  if (!live) return { ok: false, error: 'notFound' }
  await tx.officeExpense.update({
    where: { id },
    data: { deletedAt: new Date(), deletedByUserId: actor.userId },
  })
  return { ok: true, value: live }
}

/**
 * Add funding (`id` null) or change a live row, at the rate on its date
 * (brief §7). The caller's transaction holds `office.funding`.
 */
export async function saveOfficeFunding(
  tx: TxClient,
  actor: Actor,
  id: string | null,
  input: FundingInput,
): Promise<FormResult<{ id: string }>> {
  if (id !== null) {
    const live = await tx.officeFunding.findFirst({
      where: { id, ...liveOfficeRow },
      select: { id: true },
    })
    if (!live) return { ok: false, error: 'notFound' }
  }
  const amounts = await amountsOn(tx, input.date, input)
  if (!amounts.ok) return amounts
  const data = {
    date: utcMidnight(input.date),
    broughtBy: input.broughtBy,
    note: input.note,
    ...amounts.value,
  }
  if (id === null) {
    const created = await tx.officeFunding.create({
      data: {
        ...data,
        organizationId: actor.organizationId,
        enteredByUserId: actor.userId,
      },
      select: { id: true },
    })
    return { ok: true, value: created }
  }
  await tx.officeFunding.update({ where: { id }, data })
  return { ok: true, value: { id } }
}

/** Soft-delete a live funding row: it leaves the list, the CSV and the cash. */
export async function deleteOfficeFunding(
  tx: TxClient,
  actor: Actor,
  id: string,
): Promise<FormResult<{ id: string }>> {
  const live = await tx.officeFunding.findFirst({
    where: { id, ...liveOfficeRow },
    select: { id: true },
  })
  if (!live) return { ok: false, error: 'notFound' }
  await tx.officeFunding.update({
    where: { id },
    data: { deletedAt: new Date(), deletedByUserId: actor.userId },
  })
  return { ok: true, value: live }
}

/**
 * Add a cash advance (`id` null) or change a live one (v11.77, brief §8 G8 —
 * R9 had "a wrong one is deleted"). The employee must be active for a NEW
 * advance and for one moved to another employee (R6); an edit that keeps its
 * employee is not asked, so a leaver's old advance can be corrected. The rate
 * is the one in force on the (new) date.
 */
export async function saveOfficeAdvance(
  tx: TxClient,
  actor: Actor,
  id: string | null,
  input: AdvanceInput,
): Promise<FormResult<{ id: string }>> {
  const live =
    id === null
      ? null
      : await tx.officeAdvance.findFirst({
          where: { id, ...liveOfficeRow },
          select: { id: true, staffId: true },
        })
  if (id !== null && !live) return { ok: false, error: 'notFound' }
  const employee = await tx.officeStaff.findFirst({
    where: { id: input.staffId },
    select: { id: true, active: true },
  })
  if (!employee) return { ok: false, error: 'staffRequired' }
  if (!employee.active && live?.staffId !== input.staffId) {
    return { ok: false, error: 'staffInactive' }
  }
  const amounts = await amountsOn(tx, input.date, input)
  if (!amounts.ok) return amounts
  const data = {
    staffId: input.staffId,
    date: utcMidnight(input.date),
    note: input.note,
    ...amounts.value,
  }
  if (live) {
    await tx.officeAdvance.update({ where: { id: live.id }, data })
    return { ok: true, value: { id: live.id } }
  }
  const created = await tx.officeAdvance.create({
    data: {
      ...data,
      organizationId: actor.organizationId,
      enteredByUserId: actor.userId,
    },
    select: { id: true },
  })
  return { ok: true, value: created }
}

export async function deleteOfficeAdvance(
  tx: TxClient,
  actor: Actor,
  id: string,
): Promise<FormResult<{ id: string }>> {
  const live = await tx.officeAdvance.findFirst({
    where: { id, ...liveOfficeRow },
    select: { id: true },
  })
  if (!live) return { ok: false, error: 'notFound' }
  await tx.officeAdvance.update({
    where: { id },
    data: { deletedAt: new Date(), deletedByUserId: actor.userId },
  })
  return { ok: true, value: live }
}

/**
 * Record a payment FOR a month (R4), or change a live one (v11.77, brief §8
 * G8). An inactive employee may still be paid — a leaver's last month is
 * paid after they leave (R6).
 */
export async function saveOfficePayment(
  tx: TxClient,
  actor: Actor,
  id: string | null,
  input: PaymentInput,
): Promise<FormResult<{ id: string }>> {
  if (id !== null) {
    const live = await tx.officeStaffPayment.findFirst({
      where: { id, ...liveOfficeRow },
      select: { id: true },
    })
    if (!live) return { ok: false, error: 'notFound' }
  }
  const employee = await tx.officeStaff.findFirst({
    where: { id: input.staffId },
    select: { id: true },
  })
  if (!employee) return { ok: false, error: 'staffRequired' }
  const amounts = await amountsOn(tx, input.date, input)
  if (!amounts.ok) return amounts
  const data = {
    staffId: input.staffId,
    date: utcMidnight(input.date),
    payMonth: utcMidnight(monthFirst(input.payMonth)),
    note: input.note,
    ...amounts.value,
  }
  if (id !== null) {
    await tx.officeStaffPayment.update({ where: { id }, data })
    return { ok: true, value: { id } }
  }
  const created = await tx.officeStaffPayment.create({
    data: {
      ...data,
      organizationId: actor.organizationId,
      enteredByUserId: actor.userId,
    },
    select: { id: true },
  })
  return { ok: true, value: created }
}

export async function deleteOfficePayment(
  tx: TxClient,
  actor: Actor,
  id: string,
): Promise<FormResult<{ id: string }>> {
  const live = await tx.officeStaffPayment.findFirst({
    where: { id, ...liveOfficeRow },
    select: { id: true },
  })
  if (!live) return { ok: false, error: 'notFound' }
  await tx.officeStaffPayment.update({
    where: { id },
    data: { deletedAt: new Date(), deletedByUserId: actor.userId },
  })
  return { ok: true, value: live }
}

// ── THE CASH BOOK'S ONE FORM (v11.77, brief §8 G2) ─────────────────────────
//
// "Add record" has a Type; each type is the row of its own table and goes
// through that table's parse and write, so every rule those writes had
// stands. Cash in is `office.funding`; the rest is `office`.

/** The four types, in the form's order. */
export const CASH_KINDS = ['in', 'expense', 'advance', 'salary'] as const
export type CashKind = (typeof CASH_KINDS)[number]

export const isCashKind = (value: unknown): value is CashKind =>
  (CASH_KINDS as readonly unknown[]).includes(value)

/** THE permission a type is written under. */
export const cashKindResource = (
  kind: CashKind,
): 'office' | 'office.funding' => (kind === 'in' ? 'office.funding' : 'office')

export type CashRecord =
  | { kind: 'in'; value: FundingInput }
  | { kind: 'expense'; value: ExpenseInput }
  | { kind: 'advance'; value: AdvanceInput }
  | { kind: 'salary'; value: PaymentInput }

/** The form's `type` and its fields, through that type's own parse. */
export function parseCashRecord(
  fields: Fields,
  today: Date = new Date(),
): FormResult<CashRecord> {
  const kind = text(fields, 'type')
  const wrap = <K extends CashKind, V>(
    k: K,
    parsed: FormResult<V>,
  ): FormResult<{ kind: K; value: V }> =>
    parsed.ok ? { ok: true, value: { kind: k, value: parsed.value } } : parsed
  switch (kind) {
    case 'in':
      return wrap('in', parseFundingForm(fields, today))
    case 'expense':
      return wrap('expense', parseExpenseForm(fields, today))
    case 'advance':
      return wrap('advance', parseAdvanceForm(fields, today))
    case 'salary':
      return wrap('salary', parsePaymentForm(fields, today))
    default:
      return { ok: false, error: 'typeInvalid' }
  }
}

/** Add (`id` null) or change a record, through its table's own write. */
export async function saveCashRecord(
  tx: TxClient,
  actor: Actor,
  id: string | null,
  record: CashRecord,
): Promise<FormResult<{ id: string }>> {
  switch (record.kind) {
    case 'in':
      return saveOfficeFunding(tx, actor, id, record.value)
    case 'expense':
      return saveOfficeExpense(tx, actor, id, record.value)
    case 'advance':
      return saveOfficeAdvance(tx, actor, id, record.value)
    case 'salary':
      return saveOfficePayment(tx, actor, id, record.value)
  }
}

/** Soft-delete a record, through its table's own delete. */
export async function deleteCashRecord(
  tx: TxClient,
  actor: Actor,
  kind: CashKind,
  id: string,
): Promise<FormResult<{ id: string }>> {
  switch (kind) {
    case 'in':
      return deleteOfficeFunding(tx, actor, id)
    case 'expense':
      return deleteOfficeExpense(tx, actor, id)
    case 'advance':
      return deleteOfficeAdvance(tx, actor, id)
    case 'salary':
      return deleteOfficePayment(tx, actor, id)
  }
}

/** Write the salary step from a month on, replacing that month's step. */
async function setSalaryFrom(
  tx: TxClient,
  actor: Actor,
  staffId: string,
  month: Month,
  amountTjsDirams: number,
): Promise<void> {
  const fromMonth = utcMidnight(monthFirst(month))
  await tx.officeSalary.upsert({
    where: { staffId_fromMonth: { staffId, fromMonth } },
    create: {
      organizationId: actor.organizationId,
      staffId,
      fromMonth,
      amountTjsDirams,
    },
    update: { amountTjsDirams },
  })
}

/**
 * Add an employee (`id` null) or change one (R3). A new employee's salary is
 * owed from the start month; a changed salary applies from THIS month (or the
 * start month, if that is later), and earlier months keep what they owed.
 */
export async function saveOfficeEmployee(
  tx: TxClient,
  actor: Actor,
  id: string | null,
  input: EmployeeInput,
  today: string,
): Promise<FormResult<{ id: string }>> {
  const customs = await readOfficeTeams(tx)
  if (!officeTeamKey(input.teamKey, customs)) {
    return { ok: false, error: 'teamInvalid' }
  }
  const startMonth = monthKey(input.startDate)
  const data = {
    name: input.name,
    teamKey: input.teamKey,
    title: input.title,
    startDate: utcMidnight(input.startDate),
  }
  if (id === null) {
    const created = await tx.officeStaff.create({
      data: { ...data, organizationId: actor.organizationId },
      select: { id: true },
    })
    await setSalaryFrom(
      tx,
      actor,
      created.id,
      startMonth,
      input.salaryTjsDirams,
    )
    return { ok: true, value: created }
  }
  const found = await tx.officeStaff.findFirst({
    where: { id },
    select: {
      id: true,
      startDate: true,
      salaries: { select: { fromMonth: true, amountTjsDirams: true } },
    },
  })
  if (!found) return { ok: false, error: 'notFound' }
  await tx.officeStaff.update({ where: { id }, data })
  const book: EmployeeBook = {
    id,
    startDate: input.startDate,
    salaries: found.salaries.map((step) => ({
      fromMonth: monthKey(step.fromMonth),
      amountTjsDirams: step.amountTjsDirams,
    })),
    advances: [],
    payments: [],
  }
  const thisMonth = monthKey(today)
  const from = startMonth > thisMonth ? startMonth : thisMonth
  if (
    found.salaries.length === 0 ||
    salaryFor(book, from) !== input.salaryTjsDirams
  ) {
    await setSalaryFrom(tx, actor, id, from, input.salaryTjsDirams)
  }
  return { ok: true, value: { id } }
}

/**
 * Active on or off (R3). Off: a salary of 0 from NEXT month — this month is
 * still owed. On again: the last salary above zero, from this month. Nobody
 * is deleted.
 */
export async function setOfficeEmployeeActive(
  tx: TxClient,
  actor: Actor,
  id: string,
  active: boolean,
  today: string,
): Promise<FormResult<{ id: string }>> {
  const found = await tx.officeStaff.findFirst({
    where: { id },
    select: {
      id: true,
      startDate: true,
      salaries: { select: { fromMonth: true, amountTjsDirams: true } },
    },
  })
  if (!found) return { ok: false, error: 'notFound' }
  await tx.officeStaff.update({ where: { id }, data: { active } })
  const thisMonth = monthKey(today)
  if (!active) {
    await setSalaryFrom(tx, actor, id, addMonths(thisMonth, 1), 0)
  } else {
    const restored = lastPaidSalary({
      id,
      startDate: isoDay(found.startDate),
      salaries: found.salaries.map((step) => ({
        fromMonth: monthKey(step.fromMonth),
        amountTjsDirams: step.amountTjsDirams,
      })),
      advances: [],
      payments: [],
    })
    await setSalaryFrom(tx, actor, id, thisMonth, restored)
  }
  return { ok: true, value: found }
}

/** Set the rate from a date on (R1). Append-only: history is kept. */
export async function setOfficeRate(
  tx: TxClient,
  actor: Actor,
  input: RateInput,
): Promise<FormResult<{ id: string }>> {
  const created = await tx.officeRate.create({
    data: {
      organizationId: actor.organizationId,
      effectiveFrom: utcMidnight(input.effectiveFrom),
      rateTjsPerUsd4: input.rateTjsPerUsd4,
      setByUserId: actor.userId,
    },
    select: { id: true },
  })
  return { ok: true, value: created }
}

/**
 * Add a team (R10). A name already used — a built-in's code or an added
 * team's name, case aside — is refused by name.
 */
export async function addOfficeTeam(
  tx: TxClient,
  actor: Actor,
  input: { name: string },
): Promise<FormResult<{ id: string }>> {
  const customs = await readOfficeTeams(tx)
  const lower = input.name.toLowerCase()
  if (
    customs.some((team) => team.name.toLowerCase() === lower) ||
    OFFICE_TEAMS.some((code) => code.toLowerCase() === lower)
  ) {
    return { ok: false, error: 'teamExists' }
  }
  const created = await tx.officeCustomTeam.create({
    data: {
      organizationId: actor.organizationId,
      name: input.name,
      createdByUserId: actor.userId,
    },
    select: { id: true },
  })
  return { ok: true, value: created }
}

/** A rate as a CSV cell: four decimals, a dot, no separator. */
export function rateCell(rate4: number): string {
  return `${Math.trunc(rate4 / 10_000)}.${String(rate4 % 10_000).padStart(4, '0')}`
}
