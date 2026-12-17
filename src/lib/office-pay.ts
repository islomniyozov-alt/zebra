// ---------------------------------------------------------------------------
// THE DUSHANBE OFFICE'S PAY ARITHMETIC (DUSHANBE-OFFICE-BRIEF.md §6 R3–R6;
// TMS §6.12). PURE: no database, no request — the readers in office.ts hand
// it an employee's book, and the ledger, the Pay view and the Summary all ask
// THIS module, so a month's figures are one number on all three.
//
// Everything is TJS dirams: a salary is in somoni, and an advance or a payment
// made in dollars carries the somoni figure stored on its row at saving.
// ---------------------------------------------------------------------------

/** `YYYY-MM`. */
export type Month = string

/** `YYYY-MM` of a `YYYY-MM-DD` or of a stored DATE. */
export const monthKey = (value: string | Date): Month =>
  (typeof value === 'string' ? value : value.toISOString()).slice(0, 7)

/** The month after (or `by` months after) a `YYYY-MM`. */
export function addMonths(month: Month, by: number): Month {
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1
  const next = index + by
  return `${Math.floor(next / 12)}-${String((next % 12) + 1).padStart(2, '0')}`
}

/** The first and last day of a month, `YYYY-MM-DD`. */
export function monthFirst(month: Month): string {
  return `${month}-01`
}
export function monthLast(month: Month): string {
  const [year, mon] = [Number(month.slice(0, 4)), Number(month.slice(5, 7))]
  const days = new Date(Date.UTC(year, mon, 0)).getUTCDate()
  return `${month}-${String(days).padStart(2, '0')}`
}

export const isMonth = (value: unknown): value is Month =>
  typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value)

/** What one employee's months are computed from. */
export interface EmployeeBook {
  id: string
  /** `YYYY-MM-DD`. */
  startDate: string
  salaries: readonly { fromMonth: Month; amountTjsDirams: number }[]
  advances: readonly {
    date: Date
    amountTjsDirams: number
    amountUsdCents: number
  }[]
  payments: readonly {
    payMonth: Date
    amountTjsDirams: number
    amountUsdCents: number
  }[]
}

/**
 * The salary owed for a month (R3): nothing before the start month; after it,
 * the step with the latest `fromMonth` on or before the month — or the
 * earliest step, when the start was moved earlier than every step.
 */
export function salaryFor(book: EmployeeBook, month: Month): number {
  if (month < monthKey(book.startDate)) return 0
  let best: { fromMonth: Month; amountTjsDirams: number } | null = null
  let earliest: { fromMonth: Month; amountTjsDirams: number } | null = null
  for (const step of book.salaries) {
    if (earliest === null || step.fromMonth < earliest.fromMonth)
      earliest = step
    if (step.fromMonth > month) continue
    if (best === null || step.fromMonth > best.fromMonth) best = step
  }
  return (best ?? earliest)?.amountTjsDirams ?? 0
}

/** One month of one employee (R5). Every figure in dirams but the USD ones. */
export interface MonthLine {
  month: Month
  salary: number
  advances: number
  advancesUsd: number
  carryIn: number
  /** max(0, salary − advances − carry-in). */
  net: number
  paid: number
  paidUsd: number
  /** max(0, salary − advances − carry-in − paid). */
  remaining: number
  /** max(0, advances + carry-in + paid − salary): what the next month deducts. */
  carryOut: number
  settled: boolean
  /** Salary owed so far − every advance − every payment, through this month. */
  balance: number
}

/** The first month anything happens in for this employee. */
function firstMonth(book: EmployeeBook): Month {
  let first = monthKey(book.startDate)
  for (const row of book.advances) {
    const month = monthKey(row.date)
    if (month < first) first = month
  }
  for (const row of book.payments) {
    const month = monthKey(row.payMonth)
    if (month < first) first = month
  }
  return first
}

/** The last month an advance or a payment falls in, or null. */
export function lastEntryMonth(book: EmployeeBook): Month | null {
  let last: Month | null = null
  for (const month of [
    ...book.advances.map((row) => monthKey(row.date)),
    ...book.payments.map((row) => monthKey(row.payMonth)),
  ]) {
    if (last === null || month > last) last = month
  }
  return last
}

/**
 * THE ARITHMETIC (R5), month by month from the first month anything happens
 * through `through`. The carry runs from each month into the next; nothing
 * else does.
 */
export function ledgerLines(book: EmployeeBook, through: Month): MonthLine[] {
  const advances = new Map<Month, { tjs: number; usd: number }>()
  for (const row of book.advances) {
    const key = monthKey(row.date)
    const into = advances.get(key) ?? { tjs: 0, usd: 0 }
    into.tjs += row.amountTjsDirams
    into.usd += row.amountUsdCents
    advances.set(key, into)
  }
  const payments = new Map<Month, { tjs: number; usd: number }>()
  for (const row of book.payments) {
    const key = monthKey(row.payMonth)
    const into = payments.get(key) ?? { tjs: 0, usd: 0 }
    into.tjs += row.amountTjsDirams
    into.usd += row.amountUsdCents
    payments.set(key, into)
  }
  const lines: MonthLine[] = []
  let carryIn = 0
  let balance = 0
  for (
    let month = firstMonth(book);
    month <= through;
    month = addMonths(month, 1)
  ) {
    const salary = salaryFor(book, month)
    const advanced = advances.get(month) ?? { tjs: 0, usd: 0 }
    const paid = payments.get(month) ?? { tjs: 0, usd: 0 }
    const owing = salary - advanced.tjs - carryIn
    const left = owing - paid.tjs
    balance += salary - advanced.tjs - paid.tjs
    const line: MonthLine = {
      month,
      salary,
      advances: advanced.tjs,
      advancesUsd: advanced.usd,
      carryIn,
      net: Math.max(0, owing),
      paid: paid.tjs,
      paidUsd: paid.usd,
      remaining: Math.max(0, left),
      carryOut: Math.max(0, -left),
      settled: salary > 0 && left <= 0,
      balance,
    }
    lines.push(line)
    carryIn = line.carryOut
    if (lines.length > 1200) break
  }
  return lines
}

const emptyLine = (month: Month): MonthLine => ({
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
})

/** THE month line for one employee — what the Pay view and Summary read. */
export function payMonthLine(book: EmployeeBook, month: Month): MonthLine {
  const lines = ledgerLines(book, month)
  return lines.at(-1)?.month === month ? lines.at(-1)! : emptyLine(month)
}

/**
 * Whether an employee has a row on the Pay view for a month (R6): every
 * active employee, and an inactive one with a salary, an advance or a payment
 * in it.
 */
export function onPayView(active: boolean, line: MonthLine): boolean {
  return active || line.salary > 0 || line.advances > 0 || line.paid > 0
}

/** The Pay view's column totals, in dirams. */
export interface PayTotals {
  salary: number
  advances: number
  carryIn: number
  net: number
  paid: number
  remaining: number
}

export function payTotals(lines: readonly MonthLine[]): PayTotals {
  const totals: PayTotals = {
    salary: 0,
    advances: 0,
    carryIn: 0,
    net: 0,
    paid: 0,
    remaining: 0,
  }
  for (const line of lines) {
    totals.salary += line.salary
    totals.advances += line.advances
    totals.carryIn += line.carryIn
    totals.net += line.net
    totals.paid += line.paid
    totals.remaining += line.remaining
  }
  return totals
}
