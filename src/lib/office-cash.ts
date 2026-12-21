import type { OfficeCurrency } from '@/generated/prisma/client'
import {
  applyList,
  csvDay,
  readListParams,
  toCsv,
  type ListShape,
  type RawParams,
} from './list-view'
import { csvMinor } from './office-money'
import { monthKey } from './office-pay'
import {
  categoryCsvCell,
  isCashKind,
  officeRangeParams,
  type CashKind,
  rateCell,
  type OfficeEmployee,
  type OfficeCategoryRow,
  type OfficeExpenseRow,
  type OfficeFundingRow,
} from './office'

// ---------------------------------------------------------------------------
// THE DUSHANBE OFFICE'S CASH BOOK (TMS §6.12 v11.77; DUSHANBE-OFFICE-BRIEF.md
// §8). One ledger of every record — Cash in, Expense, Advance, Salary payment
// — each the row of its own table, newest first.
//
// SPENT is cash out, each on its OWN date (§7 F3): an expense on its date, an
// advance on the day it was given, a salary payment on the day PAID — not the
// month it is for. A salary payment is already net of the month's advances
// (office-pay.ts, `remaining`), so an advance later deducted from salary is
// counted once, as the advance. Salaries owed are not cash and are not here.
//
// ONE PREDICATE PER BEHAVIOUR. `flowOf` is the one place a record is in
// or out. `cashBookRows` is the one place a running Cash left is computed —
// over EVERY live record, so a filter never changes a row's figure (G6).
// `cashBookList` is the one filter, which the page and the CSV both call.
// `cashBookTotals` is the one sum, over the range only (G5): Cash left =
// Cash in − Spent, so the three figures add up on screen.
//
// CASH IN IS `office.funding` (§7 F2, §8 G3). The caller passes `funding:
// null` when the session does not hold it — OFFICE — and then no Cash-in row,
// no Cash in or Cash left total and no running Cash left exist in what this
// module returns. Absent, not hidden.
// ---------------------------------------------------------------------------

export interface CashTotals {
  tjs: number
  usd: number
}

/** THE flow of a record: Cash in is in, everything else is spent. */
export const flowOf = (kind: CashKind): 'in' | 'out' =>
  kind === 'in' ? 'in' : 'out'

/** One record of the cash book. */
export interface CashBookRow {
  /** `kind:id` — unique across the four tables. */
  key: string
  id: string
  kind: CashKind
  date: Date
  createdAt: Date
  staffId: string | null
  staffName: string | null
  /** The expense's category key (§9); null on every other type. */
  category: string | null
  description: string | null
  paidTo: string | null
  broughtBy: string | null
  note: string | null
  /** A salary payment's month, `YYYY-MM`. */
  payMonth: string | null
  currency: OfficeCurrency
  amountMinor: number
  rateTjsPerUsd4: number
  amountTjsDirams: number
  amountUsdCents: number
  enteredByName: string | null
  /** The cash on hand after this record; null where funding is not read. */
  cashLeft: CashTotals | null
}

/** What the cash book is built from — the LIVE rows, as the readers give them. */
export interface CashBookSource {
  /** Null when the session does not hold `office.funding` (OFFICE). */
  funding: readonly OfficeFundingRow[] | null
  expenses: readonly OfficeExpenseRow[]
  employees: readonly OfficeEmployee[]
}

const blank = {
  staffId: null,
  staffName: null,
  category: null,
  description: null,
  paidTo: null,
  broughtBy: null,
  note: null,
  payMonth: null,
  cashLeft: null,
} as const

/** Date, then entry, then the type and id so two records never tie. */
const orderKey = (row: CashBookRow): string =>
  `${row.date.toISOString()}|${row.createdAt.toISOString()}|${row.kind}|${row.id}`

/**
 * THE cash book's records, newest first, each with the cash on hand after it
 * when the funding was read (G6): everything in less everything out, through
 * that record, in date order and then entry order.
 */
export function cashBookRows(source: CashBookSource): CashBookRow[] {
  const rows: CashBookRow[] = [
    ...(source.funding ?? []).map(
      (row): CashBookRow => ({
        ...blank,
        key: `in:${row.id}`,
        id: row.id,
        kind: 'in',
        date: row.date,
        createdAt: row.createdAt,
        broughtBy: row.broughtBy,
        note: row.note,
        currency: row.currency,
        amountMinor: row.amountMinor,
        rateTjsPerUsd4: row.rateTjsPerUsd4,
        amountTjsDirams: row.amountTjsDirams,
        amountUsdCents: row.amountUsdCents,
        enteredByName: row.enteredByName,
      }),
    ),
    ...source.expenses.map(
      (row): CashBookRow => ({
        ...blank,
        key: `expense:${row.id}`,
        id: row.id,
        kind: 'expense',
        date: row.date,
        createdAt: row.createdAt,
        category: row.category,
        description: row.description,
        paidTo: row.paidTo,
        currency: row.currency,
        amountMinor: row.amountMinor,
        rateTjsPerUsd4: row.rateTjsPerUsd4,
        amountTjsDirams: row.amountTjsDirams,
        amountUsdCents: row.amountUsdCents,
        enteredByName: row.enteredByName,
      }),
    ),
    ...source.employees.flatMap((employee) => [
      ...employee.advances.map(
        (row): CashBookRow => ({
          ...blank,
          key: `advance:${row.id}`,
          id: row.id,
          kind: 'advance',
          date: row.date,
          createdAt: row.createdAt,
          staffId: employee.id,
          staffName: employee.name,
          note: row.note,
          currency: row.currency,
          amountMinor: row.amountMinor,
          rateTjsPerUsd4: row.rateTjsPerUsd4,
          amountTjsDirams: row.amountTjsDirams,
          amountUsdCents: row.amountUsdCents,
          enteredByName: row.enteredByName,
        }),
      ),
      ...employee.payments.map(
        (row): CashBookRow => ({
          ...blank,
          key: `salary:${row.id}`,
          id: row.id,
          kind: 'salary',
          date: row.date,
          createdAt: row.createdAt,
          staffId: employee.id,
          staffName: employee.name,
          note: row.note,
          payMonth: monthKey(row.payMonth),
          currency: row.currency,
          amountMinor: row.amountMinor,
          rateTjsPerUsd4: row.rateTjsPerUsd4,
          amountTjsDirams: row.amountTjsDirams,
          amountUsdCents: row.amountUsdCents,
          enteredByName: row.enteredByName,
        }),
      ),
    ]),
  ]
  rows.sort((a, b) => orderKey(a).localeCompare(orderKey(b)))
  if (source.funding !== null) {
    const onHand = { tjs: 0, usd: 0 }
    for (const row of rows) {
      const sign = flowOf(row.kind) === 'in' ? 1 : -1
      onHand.tjs += sign * row.amountTjsDirams
      onHand.usd += sign * row.amountUsdCents
      row.cashLeft = { ...onHand }
    }
  }
  return rows.reverse()
}

export const cashBookShape: ListShape<CashBookRow> = {
  // THE SEARCH BAR (§7.4): who / what, the employee, the month paid for.
  searchText: (row) =>
    [
      row.description,
      row.paidTo,
      row.broughtBy,
      row.note,
      row.staffName,
      row.payMonth,
    ]
      .filter((part) => part !== null)
      .join(' '),
  amountsOf: (row) => [
    row.amountMinor,
    row.amountTjsDirams,
    row.amountUsdCents,
  ],
  dateOf: (row) => row.date,
  sorts: { date: orderKey },
  defaultSort: 'date',
  defaultDir: 'desc',
}

const one = (value: RawParams[string]): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null

/**
 * THE cash book filter: the range, the type, the employee, the category and
 * the search — then sorted. The page and the CSV both call it, and nothing
 * else filters a record (§8.4).
 */
export function cashBookList(
  rows: readonly CashBookRow[],
  raw: RawParams,
): CashBookRow[] {
  const params = officeRangeParams(raw)
  const kind = one(params.type)
  const staff = one(params.staff)
  const category = one(params.category)
  const kept = rows.filter(
    (row) =>
      (!isCashKind(kind) || row.kind === kind) &&
      (staff === null || row.staffId === staff) &&
      (category === null || row.category === category),
  )
  return applyList(kept, readListParams(params), cashBookShape, params)
}

export interface CashBookTotals {
  /** Null when the funding was not read (OFFICE). */
  cashIn: CashTotals | null
  spent: CashTotals
  /** Cash in − Spent; null when the funding was not read. */
  cashLeft: CashTotals | null
}

/**
 * THE range test the totals share (G5, J3): the Date filter's From – To, as
 * `officeRangeParams` reads it; every row when none.
 */
function rangeOf(raw: RawParams): (row: CashBookRow) => boolean {
  const params = officeRangeParams(raw)
  const from = one(params.from)
  const to = one(params.to)
  return (row) => {
    const day = row.date.toISOString().slice(0, 10)
    return (from === null || day >= from) && (to === null || day <= to)
  }
}

/**
 * THE three totals over the range only (G5) — the type, employee, category
 * and search filters narrow the table, not these. All time when no range.
 */
export function cashBookTotals(
  rows: readonly CashBookRow[],
  raw: RawParams,
  fundingRead: boolean,
): CashBookTotals {
  const inRange = rangeOf(raw)
  const cashIn = { tjs: 0, usd: 0 }
  const spent = { tjs: 0, usd: 0 }
  for (const row of rows) {
    if (!inRange(row)) continue
    const into = flowOf(row.kind) === 'in' ? cashIn : spent
    into.tjs += row.amountTjsDirams
    into.usd += row.amountUsdCents
  }
  return fundingRead
    ? {
        cashIn,
        spent,
        cashLeft: { tjs: cashIn.tjs - spent.tjs, usd: cashIn.usd - spent.usd },
      }
    : { cashIn: null, spent, cashLeft: null }
}

/**
 * The CSV (§7.1.5): every page of the filtered set, codes not labels, both
 * currencies. The Cash left columns only where the funding was read.
 */
export function cashBookCsv(
  rows: readonly CashBookRow[],
  fundingRead: boolean,
  categories: readonly OfficeCategoryRow[],
): string {
  const header = [
    'date',
    'type',
    'employee',
    'category',
    'description',
    'paid_to',
    'brought_by',
    'pay_month',
    'note',
    'currency',
    'amount',
    'amount_tjs',
    'rate_tjs_per_usd',
    'amount_usd',
    ...(fundingRead ? ['cash_left_tjs', 'cash_left_usd'] : []),
    'entered_by',
  ]
  return toCsv(
    header,
    rows.map((row) => [
      csvDay(row.date),
      row.kind,
      row.staffName,
      row.category === null ? null : categoryCsvCell(row.category, categories),
      row.description,
      row.paidTo,
      row.broughtBy,
      row.payMonth,
      row.note,
      row.currency,
      csvMinor(row.amountMinor),
      csvMinor(row.amountTjsDirams),
      rateCell(row.rateTjsPerUsd4),
      csvMinor(row.amountUsdCents),
      ...(fundingRead
        ? [
            row.cashLeft === null ? '' : csvMinor(row.cashLeft.tjs),
            row.cashLeft === null ? '' : csvMinor(row.cashLeft.usd),
          ]
        : []),
      row.enteredByName,
    ]),
  )
}

// ── THE EXPENSES TAB (TMS §6.12 v11.81; brief §10) ──────────────────────────

/**
 * THE Expenses tab's list (J2): `cashBookList` with the type pinned to
 * Expense. The page calls this; its Export is `/office/export` with
 * `type=expense`, which runs the same `cashBookList`.
 */
export function expenseTabList(
  rows: readonly CashBookRow[],
  raw: RawParams,
): CashBookRow[] {
  return cashBookList(rows, { ...raw, type: 'expense' })
}

export interface CategoryTotals {
  /** Every expense in the range. */
  all: CashTotals
  /** By category key; a key with no expense in the range is absent. */
  byKey: Record<string, CashTotals>
}

/**
 * The left list's figures (J3): each category's expenses over the RANGE only
 * — the category and the search narrow the table, not these — and All, the
 * sum of the lines.
 */
export function categoryTotals(
  rows: readonly CashBookRow[],
  raw: RawParams,
): CategoryTotals {
  const inRange = rangeOf(raw)
  const all = { tjs: 0, usd: 0 }
  const byKey: Record<string, CashTotals> = {}
  for (const row of rows) {
    if (row.kind !== 'expense' || row.category === null || !inRange(row))
      continue
    const line = (byKey[row.category] ??= { tjs: 0, usd: 0 })
    line.tjs += row.amountTjsDirams
    line.usd += row.amountUsdCents
    all.tjs += row.amountTjsDirams
    all.usd += row.amountUsdCents
  }
  return { all, byKey }
}

/**
 * The running total (J4): the SHOWN rows added oldest to newest (date, then
 * entry), handed back in the order given — so on the newest-first table the
 * top row's figure is the total of what is shown.
 */
export function withRunning<R extends CashBookRow>(
  rows: readonly R[],
): (R & { running: CashTotals })[] {
  const oldestFirst = [...rows].sort(
    (a, b) =>
      a.date.getTime() - b.date.getTime() ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      a.key.localeCompare(b.key),
  )
  const running = new Map<string, CashTotals>()
  let tjs = 0
  let usd = 0
  for (const row of oldestFirst) {
    tjs += row.amountTjsDirams
    usd += row.amountUsdCents
    running.set(row.key, { tjs, usd })
  }
  return rows.map((row) => ({ ...row, running: running.get(row.key)! }))
}
