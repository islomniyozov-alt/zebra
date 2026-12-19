import { describe, expect, it } from 'vitest'
import { cashMovements, officeCash, type CashBooks } from '@/lib/office-cash'
import { payMonthLine } from '@/lib/office-pay'

// ---------------------------------------------------------------------------
// THE CASH FUND (TMS §6.12 v11.73). Reserve = funded − spent, for every
// range; spent is cash out on its own date; an advance later deducted from
// salary is counted once.
// ---------------------------------------------------------------------------

const at = (iso: string) => new Date(`${iso}T00:00:00.000Z`)
const row = (iso: string, tjs: number, usd: number) => ({
  date: at(iso),
  amountTjsDirams: tjs,
  amountUsdCents: usd,
})

// A deterministic spread of rows over 2026, in and out, both currencies.
function books(): CashBooks {
  let seed = 7
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648)
  const day = () => {
    const month = String((next() % 12) + 1).padStart(2, '0')
    const date = String((next() % 28) + 1).padStart(2, '0')
    return `2026-${month}-${date}`
  }
  const rows = (count: number) =>
    Array.from({ length: count }, () => {
      const tjs = (next() % 500_000) + 1
      return row(day(), tjs, Math.round(tjs / 10.94))
    })
  return {
    funding: rows(30),
    expenses: rows(40),
    employees: [
      { advances: rows(10), payments: rows(12) },
      { advances: rows(5), payments: rows(6) },
    ],
  }
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)

describe('reserve = funded − spent', () => {
  const data = books()
  const moves = cashMovements(data)
  const through = (
    last: string,
    direction: 'in' | 'out',
    key: 'amountTjsDirams' | 'amountUsdCents',
  ) =>
    sum(
      moves
        .filter((m) => m.day <= last && m.direction === direction)
        .map((m) => m[key]),
    )

  const RANGES = [
    { from: '2026-01-01', to: '2026-12-31' },
    { from: '2026-03-15', to: '2026-07-09' },
    { from: '2026-06-01', to: '2026-06-30' },
    { from: '2025-11-01', to: '2026-02-10' },
    { from: '2026-12-20', to: '2027-03-01' },
  ]

  it('the block: reserve is funded less spent, over everything', () => {
    const { overall } = officeCash(data, RANGES[0]!)
    expect(overall.reserve.tjs).toBe(overall.funded.tjs - overall.spent.tjs)
    expect(overall.reserve.usd).toBe(overall.funded.usd - overall.spent.usd)
    expect(overall.funded.tjs).toBe(
      sum(data.funding.map((r) => r.amountTjsDirams)),
    )
    expect(overall.spent.tjs).toBe(
      sum(
        [
          ...data.expenses,
          ...data.employees.flatMap((e) => [...e.advances, ...e.payments]),
        ].map((r) => r.amountTjsDirams),
      ),
    )
  })

  for (const range of RANGES) {
    it(`every month line and the total, ${range.from} – ${range.to}`, () => {
      const cash = officeCash(data, range)
      let previous: { tjs: number; usd: number } | null = null
      for (const line of cash.lines) {
        const last =
          `${line.month}-31` > range.to ? range.to : `${line.month}-31`
        // At month end: everything funded through it less everything spent.
        expect(line.reserve.tjs, line.month).toBe(
          through(last, 'in', 'amountTjsDirams') -
            through(last, 'out', 'amountTjsDirams'),
        )
        expect(line.reserve.usd, line.month).toBe(
          through(last, 'in', 'amountUsdCents') -
            through(last, 'out', 'amountUsdCents'),
        )
        // And it moves by exactly the month's funded less its spent.
        if (previous !== null) {
          expect(line.reserve.tjs - previous.tjs, line.month).toBe(
            line.funded.tjs - line.spent.tjs,
          )
          expect(line.reserve.usd - previous.usd, line.month).toBe(
            line.funded.usd - line.spent.usd,
          )
        }
        previous = line.reserve
      }
      const before =
        cash.lines[0]!.reserve.tjs -
        (cash.lines[0]!.funded.tjs - cash.lines[0]!.spent.tjs)
      expect(cash.total.reserve.tjs).toBe(
        before + cash.total.funded.tjs - cash.total.spent.tjs,
      )
      expect(cash.total.funded.tjs).toBe(
        sum(cash.lines.map((l) => l.funded.tjs)),
      )
      expect(cash.total.spent.usd).toBe(sum(cash.lines.map((l) => l.spent.usd)))
    })
  }
})

describe('an advance later deducted from salary is spent ONCE', () => {
  it('salary 1,000, advance 300, the month paid at its remaining 700: spent 1,000', () => {
    const advance = row('2026-05-05', 30_000, 2_742)
    const book = {
      id: 's',
      startDate: '2026-01-01',
      salaries: [{ fromMonth: '2026-01', amountTjsDirams: 100_000 }],
      advances: [advance],
      payments: [] as {
        payMonth: Date
        amountTjsDirams: number
        amountUsdCents: number
        date: Date
      }[],
    }
    // What Pay offers to pay for May: the salary less the advance.
    const remaining = payMonthLine(book, '2026-05').remaining
    expect(remaining).toBe(70_000)
    const payment = {
      ...row('2026-06-02', remaining, 6_399),
      payMonth: at('2026-05-01'),
    }
    const cash = officeCash(
      {
        funding: [],
        expenses: [],
        employees: [{ advances: [advance], payments: [payment] }],
      },
      { from: '2026-05-01', to: '2026-06-30' },
    )
    expect(cash.overall.spent.tjs).toBe(100_000)
    // Each on its own day: the advance in May, the payment in June — though
    // the payment is FOR May.
    expect(cash.lines.map((line) => [line.month, line.spent.tjs])).toEqual([
      ['2026-05', 30_000],
      ['2026-06', 70_000],
    ])
  })

  it('salary owed and not paid is not spent', () => {
    const cash = officeCash(
      {
        funding: [row('2026-05-01', 500_000, 45_704)],
        expenses: [],
        employees: [{ advances: [], payments: [] }],
      },
      { from: '2026-05-01', to: '2026-05-31' },
    )
    expect(cash.overall.spent).toEqual({ tjs: 0, usd: 0 })
    expect(cash.overall.reserve).toEqual({ tjs: 500_000, usd: 45_704 })
  })
})
