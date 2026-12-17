import type {
  OfficeExpenseCategory,
  OfficeTeam,
} from '@/generated/prisma/client'
import type { TxClient } from './tenancy'
import { addDays, dateRange, type DateRange } from './date-range'
import { normalizeTypedDate, utcMidnight } from './typed-date'
import {
  applyList,
  csvDay,
  readListParams,
  toCsv,
  type ListShape,
  type RawParams,
} from './list-view'
import {
  csvMinor,
  officeUsdCents,
  parseRate,
  parseTjs,
  type OfficeMoneyError,
} from './office-money'

// ---------------------------------------------------------------------------
// THE DUSHANBE OFFICE (TMS §6.12; DUSHANBE-OFFICE-BRIEF.md).
//
// The Tajikistan side's cash book: expenses, the people paid, and a Summary by
// month. KEPT APART FROM ACCOUNTING — these three tables are read here and
// nowhere else, and this module imports nothing that reads a settlement, an
// invoice, a payment, a load or driver pay (tests/office-isolation.test.ts
// holds both directions by reading the source).
//
// ONE PREDICATE PER BEHAVIOUR. A deleted row is excluded by `liveOfficeRow`
// and nothing else. A list is filtered by `expenseList` / `paymentList` and
// nothing else — the page, its CSV and the Summary all call the same two, so
// the Summary's total for a range is the lists' total for that range by
// construction, and the agreement test checks it anyway.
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

export const OFFICE_TEAMS = [
  'DISPATCH',
  'ACCOUNTING',
  'SAFETY',
  'FLEET',
  'UPDATER',
  'OTHER',
] as const satisfies readonly OfficeTeam[]

export const isOfficeCategory = (
  value: unknown,
): value is OfficeExpenseCategory =>
  (OFFICE_CATEGORIES as readonly unknown[]).includes(value)

export const isOfficeTeam = (value: unknown): value is OfficeTeam =>
  (OFFICE_TEAMS as readonly unknown[]).includes(value)

/** THE soft-delete predicate (brief D5). Every reader of the two books uses it. */
export const liveOfficeRow = { deletedAt: null } as const

// ── ROWS ────────────────────────────────────────────────────────────────────

export interface OfficeExpenseRow {
  id: string
  date: Date
  category: OfficeExpenseCategory
  description: string
  paidTo: string | null
  amountTjsDirams: number
  rateTjsPerUsd4: number
  amountUsdCents: number
  enteredByName: string | null
  createdAt: Date
}

export interface OfficePaymentRow {
  id: string
  date: Date
  staffId: string
  staffName: string
  team: OfficeTeam
  amountTjsDirams: number
  rateTjsPerUsd4: number
  amountUsdCents: number
  note: string | null
  enteredByName: string | null
  createdAt: Date
}

export interface OfficeStaffRow {
  id: string
  name: string
  team: OfficeTeam
  active: boolean
}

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
      amountTjsDirams: true,
      rateTjsPerUsd4: true,
      amountUsdCents: true,
      createdAt: true,
      enteredBy: { select: { name: true } },
    },
  })
  return rows.map(({ enteredBy, ...row }) => ({
    ...row,
    enteredByName: enteredBy?.name ?? null,
  }))
}

/** Every live staff payment, newest first, with the person. One statement. */
export async function readOfficePayments(
  tx: TxClient,
): Promise<OfficePaymentRow[]> {
  const rows = await tx.officeStaffPayment.findMany({
    where: liveOfficeRow,
    orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
    select: {
      id: true,
      date: true,
      staffId: true,
      amountTjsDirams: true,
      rateTjsPerUsd4: true,
      amountUsdCents: true,
      note: true,
      createdAt: true,
      staff: { select: { name: true, team: true } },
      enteredBy: { select: { name: true } },
    },
  })
  return rows.map(({ staff, enteredBy, ...row }) => ({
    ...row,
    staffName: staff.name,
    team: staff.team,
    enteredByName: enteredBy?.name ?? null,
  }))
}

/** The staff list, active first, then by name. */
export async function readOfficeStaff(tx: TxClient): Promise<OfficeStaffRow[]> {
  return tx.officeStaff.findMany({
    orderBy: [{ active: 'desc' }, { name: 'asc' }],
    select: { id: true, name: true, team: true, active: true },
  })
}

/**
 * "The last rate used" (brief D3): the rate on the most recently ENTERED live
 * row, expenses and staff payments both, by `createdAt` — not by the row's
 * date, so back-dating a March expense today does not make March's rate the
 * default. Null when nothing has been entered.
 */
export async function lastOfficeRate(tx: TxClient): Promise<number | null> {
  const pick = { rateTjsPerUsd4: true, createdAt: true } as const
  const expense = await tx.officeExpense.findFirst({
    where: liveOfficeRow,
    orderBy: { createdAt: 'desc' },
    select: pick,
  })
  const payment = await tx.officeStaffPayment.findFirst({
    where: liveOfficeRow,
    orderBy: { createdAt: 'desc' },
    select: pick,
  })
  return newestRate([expense, payment])
}

/** The rate of the newest of the candidates, or null. Pure, for the test. */
export function newestRate(
  candidates: readonly ({ rateTjsPerUsd4: number; createdAt: Date } | null)[],
): number | null {
  let best: { rateTjsPerUsd4: number; createdAt: Date } | null = null
  for (const candidate of candidates) {
    if (candidate === null) continue
    if (best === null || candidate.createdAt > best.createdAt) best = candidate
  }
  return best?.rateTjsPerUsd4 ?? null
}

// ── THE LISTS: ONE PREDICATE EACH ──────────────────────────────────────────

const one = (value: RawParams[string]): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null

/**
 * The list's range from the URL, the way every From – To in Zebra reads it
 * (`dateRange`, §7.4.1): `from` alone is that one day, `to` alone or a
 * backwards pair is no range. Written back in full so the filter and the chip
 * never disagree about half of it.
 */
export function officeRangeParams(raw: RawParams): RawParams {
  const range = dateRange(one(raw.from), one(raw.to))
  const rest: RawParams = { ...raw }
  delete rest.from
  delete rest.to
  return range === null ? rest : { ...rest, from: range.from, to: range.to }
}

const dateSort = (row: { date: Date; createdAt: Date }) =>
  // By the row's date, and within a day by when it was entered. ISO strings
  // sort as the instants they name.
  `${row.date.toISOString()}|${row.createdAt.toISOString()}`

export const officeExpenseShape: ListShape<OfficeExpenseRow> = {
  searchText: (row) => `${row.description} ${row.paidTo ?? ''}`,
  dateOf: (row) => row.date,
  sorts: {
    date: dateSort,
    category: (row) => row.category,
    description: (row) => row.description,
    paidTo: (row) => row.paidTo,
    tjs: (row) => row.amountTjsDirams,
    rate: (row) => row.rateTjsPerUsd4,
    usd: (row) => row.amountUsdCents,
    enteredBy: (row) => row.enteredByName,
  },
  defaultSort: 'date',
  defaultDir: 'desc',
}

export const officePaymentShape: ListShape<OfficePaymentRow> = {
  searchText: (row) => `${row.staffName} ${row.note ?? ''}`,
  dateOf: (row) => row.date,
  sorts: {
    date: dateSort,
    person: (row) => row.staffName,
    team: (row) => row.team,
    tjs: (row) => row.amountTjsDirams,
    rate: (row) => row.rateTjsPerUsd4,
    usd: (row) => row.amountUsdCents,
    note: (row) => row.note,
    enteredBy: (row) => row.enteredByName,
  },
  defaultSort: 'date',
  defaultDir: 'desc',
}

/**
 * THE Expenses filter: range, category, search — then sorted. The page, the
 * CSV and the Summary all call this, and nothing else filters an expense.
 */
export function expenseList(
  rows: readonly OfficeExpenseRow[],
  raw: RawParams,
): OfficeExpenseRow[] {
  const params = officeRangeParams(raw)
  const category = one(params.category)
  const kept = isOfficeCategory(category)
    ? rows.filter((row) => row.category === category)
    : rows
  return applyList(kept, readListParams(params), officeExpenseShape, params)
}

/** THE Staff pay filter: range, team, person, search — then sorted. */
export function paymentList(
  rows: readonly OfficePaymentRow[],
  raw: RawParams,
): OfficePaymentRow[] {
  const params = officeRangeParams(raw)
  const team = one(params.team)
  const staff = one(params.staff)
  const kept = rows.filter(
    (row) =>
      (!isOfficeTeam(team) || row.team === team) &&
      (staff === null || row.staffId === staff),
  )
  return applyList(kept, readListParams(params), officePaymentShape, params)
}

export interface Totals {
  tjs: number
  usd: number
}

/** TJS and USD over the rows given — the stored figures, never a rate. */
export function totalsOf(
  rows: readonly { amountTjsDirams: number; amountUsdCents: number }[],
): Totals {
  let tjs = 0
  let usd = 0
  for (const row of rows) {
    tjs += row.amountTjsDirams
    usd += row.amountUsdCents
  }
  return { tjs, usd }
}

/**
 * Today in Dushanbe, `YYYY-MM-DD` — the day the presets and the 12-month view
 * count from. The office is in Asia/Dushanbe (UTC+5, no daylight saving), so
 * at 3am there the US-side "today" would still be yesterday.
 */
export function officeToday(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dushanbe',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

// ── THE SUMMARY (brief D12) ────────────────────────────────────────────────

/** `YYYY-MM` of a stored date. */
export const monthOf = (date: Date): string => date.toISOString().slice(0, 7)

/**
 * The 12-month view: the first of the month eleven months back through the
 * last day of this month. The Summary's default and its own preset.
 */
export function lastTwelveMonths(today: string): DateRange {
  const year = Number(today.slice(0, 4))
  const month = Number(today.slice(5, 7))
  const startIndex = year * 12 + (month - 1) - 11
  const from = `${Math.floor(startIndex / 12)}-${String((startIndex % 12) + 1).padStart(2, '0')}-01`
  const nextIndex = year * 12 + month
  const nextFirst = `${Math.floor(nextIndex / 12)}-${String((nextIndex % 12) + 1).padStart(2, '0')}-01`
  return { from, to: addDays(nextFirst, -1) }
}

/** The Summary's range: the URL's, or the 12-month view. */
export function summaryRange(raw: RawParams, today: string): DateRange {
  return dateRange(one(raw.from), one(raw.to)) ?? lastTwelveMonths(today)
}

/** Every `YYYY-MM` the range touches, oldest first. */
export function monthsIn(range: DateRange): string[] {
  const months: string[] = []
  let year = Number(range.from.slice(0, 4))
  let month = Number(range.from.slice(5, 7))
  const last = range.to.slice(0, 7)
  for (;;) {
    const key = `${year}-${String(month).padStart(2, '0')}`
    months.push(key)
    if (key >= last || months.length > 1200) break
    month += 1
    if (month === 13) {
      month = 1
      year += 1
    }
  }
  return months
}

export interface SummaryLine {
  /** `YYYY-MM`, or `total` for the closing row. */
  month: string
  total: Totals
  expenses: Totals
  staff: Totals
  byCategory: Record<OfficeExpenseCategory, Totals>
  byTeam: Record<OfficeTeam, Totals>
}

const zero = (): Totals => ({ tjs: 0, usd: 0 })

function emptyLine(month: string): SummaryLine {
  return {
    month,
    total: zero(),
    expenses: zero(),
    staff: zero(),
    byCategory: Object.fromEntries(
      OFFICE_CATEGORIES.map((category) => [category, zero()]),
    ) as Record<OfficeExpenseCategory, Totals>,
    byTeam: Object.fromEntries(
      OFFICE_TEAMS.map((team) => [team, zero()]),
    ) as Record<OfficeTeam, Totals>,
  }
}

const add = (
  into: Totals,
  row: { amountTjsDirams: number; amountUsdCents: number },
) => {
  into.tjs += row.amountTjsDirams
  into.usd += row.amountUsdCents
}

/**
 * The month-by-month table over a range, with a closing total.
 *
 * THE ROWS COME THROUGH THE LISTS' OWN PREDICATES (`expenseList`,
 * `paymentList`) with only the range set, so a row the Expenses page counts
 * for March is the row the Summary counts for March. A month with nothing in
 * it is a line of zeros, not a missing line.
 */
export function officeSummary(
  expenses: readonly OfficeExpenseRow[],
  payments: readonly OfficePaymentRow[],
  range: DateRange,
): { lines: SummaryLine[]; total: SummaryLine } {
  const window = { from: range.from, to: range.to }
  const lines = new Map(
    monthsIn(range).map((month) => [month, emptyLine(month)]),
  )
  const total = emptyLine('total')
  for (const row of expenseList(expenses, window)) {
    for (const line of [lines.get(monthOf(row.date)), total]) {
      if (!line) continue
      add(line.total, row)
      add(line.expenses, row)
      add(line.byCategory[row.category], row)
    }
  }
  for (const row of paymentList(payments, window)) {
    for (const line of [lines.get(monthOf(row.date)), total]) {
      if (!line) continue
      add(line.total, row)
      add(line.staff, row)
      add(line.byTeam[row.team], row)
    }
  }
  return { lines: [...lines.values()], total }
}

// ── THE FORMS ──────────────────────────────────────────────────────────────

/** Why a form was refused, as the last part of an `office.error.*` key. */
export type OfficeFormError =
  | OfficeMoneyError
  | 'dateRequired'
  | 'dateInvalid'
  | 'categoryInvalid'
  | 'descriptionRequired'
  | 'staffRequired'
  | 'staffInactive'
  | 'nameRequired'
  | 'teamInvalid'
  | 'notFound'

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

interface Money {
  amountTjsDirams: number
  rateTjsPerUsd4: number
  amountUsdCents: number
}

/** TJS and rate, and the USD figure computed from them — once (brief D2). */
function parseMoney(fields: Fields): FormResult<Money> {
  const tjs = parseTjs(text(fields, 'tjs'))
  if (!tjs.ok) return tjs
  const rate = parseRate(text(fields, 'rate'))
  if (!rate.ok) return rate
  return {
    ok: true,
    value: {
      amountTjsDirams: tjs.value,
      rateTjsPerUsd4: rate.value,
      amountUsdCents: officeUsdCents(tjs.value, rate.value),
    },
  }
}

export interface ExpenseInput extends Money {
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
  const money = parseMoney(fields)
  if (!money.ok) return money
  const paidTo = text(fields, 'paidTo')
  return {
    ok: true,
    value: {
      date: date.value,
      category,
      description,
      paidTo: paidTo === '' ? null : paidTo,
      ...money.value,
    },
  }
}

export interface PaymentInput extends Money {
  date: string
  staffId: string
  note: string | null
}

export function parsePaymentForm(
  fields: Fields,
  today: Date = new Date(),
): FormResult<PaymentInput> {
  const staffId = text(fields, 'staffId')
  if (staffId === '') return { ok: false, error: 'staffRequired' }
  const date = parseDate(text(fields, 'date'), today)
  if (!date.ok) return date
  const money = parseMoney(fields)
  if (!money.ok) return money
  const note = text(fields, 'note')
  return {
    ok: true,
    value: {
      date: date.value,
      staffId,
      note: note === '' ? null : note,
      ...money.value,
    },
  }
}

export interface StaffInput {
  name: string
  team: OfficeTeam
}

export function parseStaffForm(fields: Fields): FormResult<StaffInput> {
  const name = text(fields, 'name')
  if (name === '') return { ok: false, error: 'nameRequired' }
  const team = text(fields, 'team')
  if (!isOfficeTeam(team)) return { ok: false, error: 'teamInvalid' }
  return { ok: true, value: { name, team } }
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

/** Add an expense (`id` null) or change a live one. */
export async function saveOfficeExpense(
  tx: TxClient,
  actor: Actor,
  id: string | null,
  input: ExpenseInput,
): Promise<FormResult<{ id: string }>> {
  const data = { ...input, date: utcMidnight(input.date) }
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
  const live = await tx.officeExpense.findFirst({
    where: { id, ...liveOfficeRow },
    select: { id: true },
  })
  if (!live) return { ok: false, error: 'notFound' }
  await tx.officeExpense.update({ where: { id }, data })
  return { ok: true, value: live }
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
 * Add a staff payment or change a live one. A NEW payment, or one moved to
 * another person, must name an ACTIVE person (D6); an edit that keeps an
 * inactive person keeps them — the payment is history.
 */
export async function saveOfficePayment(
  tx: TxClient,
  actor: Actor,
  id: string | null,
  input: PaymentInput,
): Promise<FormResult<{ id: string }>> {
  const person = await tx.officeStaff.findFirst({
    where: { id: input.staffId },
    select: { id: true, active: true },
  })
  if (!person) return { ok: false, error: 'staffRequired' }
  const data = { ...input, date: utcMidnight(input.date) }
  if (id === null) {
    if (!person.active) return { ok: false, error: 'staffInactive' }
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
  const live = await tx.officeStaffPayment.findFirst({
    where: { id, ...liveOfficeRow },
    select: { id: true, staffId: true },
  })
  if (!live) return { ok: false, error: 'notFound' }
  if (live.staffId !== input.staffId && !person.active) {
    return { ok: false, error: 'staffInactive' }
  }
  await tx.officeStaffPayment.update({ where: { id }, data })
  return { ok: true, value: { id } }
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

/** Add a person (`id` null) or rename / re-team one. */
export async function saveOfficeStaff(
  tx: TxClient,
  actor: Actor,
  id: string | null,
  input: StaffInput,
): Promise<FormResult<{ id: string }>> {
  if (id === null) {
    const created = await tx.officeStaff.create({
      data: { ...input, organizationId: actor.organizationId },
      select: { id: true },
    })
    return { ok: true, value: created }
  }
  const found = await tx.officeStaff.findFirst({
    where: { id },
    select: { id: true },
  })
  if (!found) return { ok: false, error: 'notFound' }
  await tx.officeStaff.update({ where: { id }, data: input })
  return { ok: true, value: found }
}

/** Active on or off. Nobody is deleted from the staff list (D6). */
export async function setOfficeStaffActive(
  tx: TxClient,
  id: string,
  active: boolean,
): Promise<FormResult<{ id: string }>> {
  const found = await tx.officeStaff.findFirst({
    where: { id },
    select: { id: true },
  })
  if (!found) return { ok: false, error: 'notFound' }
  await tx.officeStaff.update({ where: { id }, data: { active } })
  return { ok: true, value: found }
}

// ── THE CSVs (§7.1.5): every page of the filtered set, codes not labels ────

export function expensesCsv(rows: readonly OfficeExpenseRow[]): string {
  return toCsv(
    [
      'date',
      'category',
      'description',
      'paid_to',
      'amount_tjs',
      'rate_tjs_per_usd',
      'amount_usd',
      'entered_by',
    ],
    rows.map((row) => [
      csvDay(row.date),
      row.category,
      row.description,
      row.paidTo,
      csvMinor(row.amountTjsDirams),
      rateCell(row.rateTjsPerUsd4),
      csvMinor(row.amountUsdCents),
      row.enteredByName,
    ]),
  )
}

export function paymentsCsv(rows: readonly OfficePaymentRow[]): string {
  return toCsv(
    [
      'date',
      'person',
      'team',
      'amount_tjs',
      'rate_tjs_per_usd',
      'amount_usd',
      'note',
      'entered_by',
    ],
    rows.map((row) => [
      csvDay(row.date),
      row.staffName,
      row.team,
      csvMinor(row.amountTjsDirams),
      rateCell(row.rateTjsPerUsd4),
      csvMinor(row.amountUsdCents),
      row.note,
      row.enteredByName,
    ]),
  )
}

/** Both currencies for every column, one line per month and the total. */
export function summaryCsv(summary: {
  lines: readonly SummaryLine[]
  total: SummaryLine
}): string {
  const pair = (name: string) => [`${name}_tjs`, `${name}_usd`]
  const header = [
    'month',
    ...pair('total'),
    ...pair('expenses'),
    ...OFFICE_CATEGORIES.flatMap((category) => pair(category.toLowerCase())),
    ...pair('staff'),
    ...OFFICE_TEAMS.flatMap((team) => pair(`team_${team.toLowerCase()}`)),
  ]
  const cells = (totals: Totals) => [csvMinor(totals.tjs), csvMinor(totals.usd)]
  const line = (row: SummaryLine) => [
    row.month,
    ...cells(row.total),
    ...cells(row.expenses),
    ...OFFICE_CATEGORIES.flatMap((category) => cells(row.byCategory[category])),
    ...cells(row.staff),
    ...OFFICE_TEAMS.flatMap((team) => cells(row.byTeam[team])),
  ]
  return toCsv(header, [...summary.lines, summary.total].map(line))
}

/** A rate as a CSV cell: four decimals, a dot, no separator. */
function rateCell(rate4: number): string {
  return `${Math.trunc(rate4 / 10_000)}.${String(rate4 % 10_000).padStart(4, '0')}`
}
