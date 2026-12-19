import type { DateRange } from './date-range'
import { monthsIn } from './office'
import { monthFirst, monthLast } from './office-pay'

// ---------------------------------------------------------------------------
// THE DUSHANBE OFFICE'S CASH (TMS §6.12 v11.73, owner's brief 2026-12-19).
//
// Funded is the cash brought in; spent is the cash that left, EACH ON ITS OWN
// DATE: an expense on its date, an advance on the day it was given, a salary
// payment on the day it was paid — not the month it is for. A salary payment
// is already net of the month's advances (office-pay.ts, `remaining`), so an
// advance later deducted from salary is counted once, as the advance.
// Salaries owed are not cash and are not here.
//
// RESERVE = FUNDED − SPENT, everything up to a date. `cashMovements` is the
// one place a row becomes a movement; `officeCash` sums them and nothing
// else does (tests/office-cash.test.ts holds the identity for every range).
// ---------------------------------------------------------------------------

export interface CashTotals {
  tjs: number
  usd: number
}

/** One movement of cash: in (funding) or out (everything spent). */
export interface CashMovement {
  /** `YYYY-MM-DD`. */
  day: string
  direction: 'in' | 'out'
  amountTjsDirams: number
  amountUsdCents: number
}

interface Stored {
  amountTjsDirams: number
  amountUsdCents: number
}

/** What the cash is computed from — the LIVE rows, as the readers give them. */
export interface CashBooks {
  funding: readonly (Stored & { date: Date })[]
  expenses: readonly (Stored & { date: Date })[]
  employees: readonly {
    advances: readonly (Stored & { date: Date })[]
    /** `date` is the day paid; `payMonth` is NOT read here. */
    payments: readonly (Stored & { date: Date })[]
  }[]
}

const day = (date: Date): string => date.toISOString().slice(0, 10)

/** THE rows as movements. Every figure here is a stored one. */
export function cashMovements(books: CashBooks): CashMovement[] {
  const move =
    (direction: 'in' | 'out') =>
    (row: Stored & { date: Date }): CashMovement => ({
      day: day(row.date),
      direction,
      amountTjsDirams: row.amountTjsDirams,
      amountUsdCents: row.amountUsdCents,
    })
  return [
    ...books.funding.map(move('in')),
    ...books.expenses.map(move('out')),
    ...books.employees.flatMap((employee) => [
      ...employee.advances.map(move('out')),
      ...employee.payments.map(move('out')),
    ]),
  ]
}

export interface CashFigures {
  funded: CashTotals
  spent: CashTotals
  /** funded − spent. */
  reserve: CashTotals
}

const zero = (): CashTotals => ({ tjs: 0, usd: 0 })

/** Funded, spent and reserve over the movements `keep` lets through. */
function figures(
  movements: readonly CashMovement[],
  keep: (movement: CashMovement) => boolean,
): CashFigures {
  const funded = zero()
  const spent = zero()
  for (const movement of movements) {
    if (!keep(movement)) continue
    const into = movement.direction === 'in' ? funded : spent
    into.tjs += movement.amountTjsDirams
    into.usd += movement.amountUsdCents
  }
  return {
    funded,
    spent,
    reserve: { tjs: funded.tjs - spent.tjs, usd: funded.usd - spent.usd },
  }
}

export interface CashLine {
  /** `YYYY-MM`, or `total` for the closing row. */
  month: string
  /** In the month (the closing row: in the range). */
  funded: CashTotals
  spent: CashTotals
  /** Everything funded less everything spent, through the line's last day. */
  reserve: CashTotals
}

/**
 * THE cash: the block's figures over everything, and one line per month of
 * the range — the month's funded and spent, and the reserve at its end. The
 * closing row is the range's funded and spent, and the reserve at its end.
 * A month is clipped to the range, as the Summary's are.
 */
export function officeCash(
  books: CashBooks,
  range: DateRange,
): { overall: CashFigures; lines: CashLine[]; total: CashLine } {
  const movements = cashMovements(books)
  const overall = figures(movements, () => true)
  const months = monthsIn(range)
  const reserveThrough = (last: string) =>
    figures(movements, (movement) => movement.day <= last).reserve
  const lines = months.map((month): CashLine => {
    const from = monthFirst(month) < range.from ? range.from : monthFirst(month)
    const to = monthLast(month) > range.to ? range.to : monthLast(month)
    const own = figures(
      movements,
      (movement) => movement.day >= from && movement.day <= to,
    )
    return {
      month,
      funded: own.funded,
      spent: own.spent,
      reserve: reserveThrough(to),
    }
  })
  const inRange = figures(
    movements,
    (movement) => movement.day >= range.from && movement.day <= range.to,
  )
  return {
    overall,
    lines,
    total: {
      month: 'total',
      funded: inRange.funded,
      spent: inRange.spent,
      reserve: reserveThrough(range.to),
    },
  }
}
