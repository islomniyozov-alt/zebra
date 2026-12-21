import { describe, expect, it } from 'vitest'
import {
  cashBookCsv,
  cashBookList,
  cashBookRows,
  cashBookTotals,
  categoryTotals,
  expenseTabList,
  withRunning,
  type CashBookRow,
  type CashBookSource,
} from '@/lib/office-cash'
import type {
  OfficeAdvanceRow,
  OfficeEmployee,
  OfficeExpenseRow,
  OfficeFundingRow,
  OfficePaymentRow,
} from '@/lib/office'
import { payMonthLine } from '@/lib/office-pay'

// ---------------------------------------------------------------------------
// THE CASH BOOK (TMS §6.12 v11.77; DUSHANBE-OFFICE-BRIEF.md §8.4).
// Cash left = Cash in − Spent over every range, in both currencies; each
// row's running Cash left is everything in less everything out through it,
// whatever the filter; spent is cash out on its own date, and an advance
// later deducted from salary is spent once. OFFICE (no funding read) gets no
// Cash-in row and no Cash in / Cash left figure.
// ---------------------------------------------------------------------------

const at = (iso: string) => new Date(`${iso}T00:00:00.000Z`)
let serial = 0
const base = (iso: string, tjs: number, usd: number) => {
  serial += 1
  return {
    id: `r${serial}`,
    date: at(iso),
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, serial)),
    currency: 'TJS' as const,
    amountMinor: tjs,
    rateTjsPerUsd4: 109_400,
    amountTjsDirams: tjs,
    amountUsdCents: usd,
    enteredByName: null,
  }
}
const funding = (iso: string, tjs: number, usd: number): OfficeFundingRow => ({
  ...base(iso, tjs, usd),
  broughtBy: 'Islom',
  note: null,
})
const expense = (
  iso: string,
  tjs: number,
  usd: number,
  category: OfficeExpenseRow['category'] = 'RENT',
): OfficeExpenseRow => ({
  ...base(iso, tjs, usd),
  category,
  description: 'Office rent',
  paidTo: 'Landlord',
})
const advance = (
  staffId: string,
  iso: string,
  tjs: number,
  usd: number,
): OfficeAdvanceRow => ({
  ...base(iso, tjs, usd),
  staffId,
  staffName: staffId,
  teamKey: 'DISPATCH',
  note: null,
})
const payment = (
  staffId: string,
  iso: string,
  forMonth: string,
  tjs: number,
  usd: number,
): OfficePaymentRow => ({
  ...base(iso, tjs, usd),
  staffId,
  payMonth: at(`${forMonth}-01`),
  note: null,
})
const employee = (
  id: string,
  advances: OfficeAdvanceRow[],
  payments: OfficePaymentRow[],
): OfficeEmployee => ({
  id,
  name: `Name ${id}`,
  teamKey: 'DISPATCH',
  title: null,
  active: true,
  startDate: '2026-01-01',
  salaries: [{ fromMonth: '2026-01', amountTjsDirams: 100_000 }],
  advances,
  payments,
})

// A deterministic spread over 2026, in and out, both currencies.
function source(): CashBookSource {
  let seed = 7
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648)
  const day = () => {
    const month = String((next() % 12) + 1).padStart(2, '0')
    const date = String((next() % 28) + 1).padStart(2, '0')
    return `2026-${month}-${date}`
  }
  const amount = () => {
    const tjs = (next() % 500_000) + 1
    return [tjs, Math.round(tjs / 10.94)] as const
  }
  const many = <T>(
    count: number,
    make: (d: string, a: readonly [number, number]) => T,
  ) => Array.from({ length: count }, () => make(day(), amount()))
  return {
    funding: many(30, (d, [tjs, usd]) => funding(d, tjs, usd)),
    expenses: many(40, (d, [tjs, usd]) => expense(d, tjs, usd)),
    employees: [
      employee(
        's1',
        many(10, (d, [tjs, usd]) => advance('s1', d, tjs, usd)),
        many(12, (d, [tjs, usd]) => payment('s1', d, d.slice(0, 7), tjs, usd)),
      ),
      employee(
        's2',
        many(5, (d, [tjs, usd]) => advance('s2', d, tjs, usd)),
        many(6, (d, [tjs, usd]) => payment('s2', d, d.slice(0, 7), tjs, usd)),
      ),
    ],
  }
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
const day = (row: CashBookRow) => row.date.toISOString().slice(0, 10)

const RANGES = [
  {},
  { from: '2026-01-01', to: '2026-12-31' },
  { from: '2026-03-15', to: '2026-07-09' },
  { from: '2026-06-01', to: '2026-06-30' },
  { from: '2025-11-01', to: '2026-02-10' },
  { from: '2026-12-20', to: '2027-03-01' },
]

describe('Cash left = Cash in − Spent (G5)', () => {
  const data = source()
  const rows = cashBookRows(data)

  for (const range of RANGES) {
    it(`over ${JSON.stringify(range)}`, () => {
      const totals = cashBookTotals(rows, range, true)
      const inRange = rows.filter(
        (row) =>
          (range.from === undefined || day(row) >= range.from) &&
          (range.to === undefined || day(row) <= range.to),
      )
      const cashIn = inRange.filter((row) => row.kind === 'in')
      const out = inRange.filter((row) => row.kind !== 'in')
      // Built from the rows by hand, not from the function under test.
      expect(totals.cashIn).toEqual({
        tjs: sum(cashIn.map((r) => r.amountTjsDirams)),
        usd: sum(cashIn.map((r) => r.amountUsdCents)),
      })
      expect(totals.spent).toEqual({
        tjs: sum(out.map((r) => r.amountTjsDirams)),
        usd: sum(out.map((r) => r.amountUsdCents)),
      })
      expect(totals.cashLeft).toEqual({
        tjs: totals.cashIn!.tjs - totals.spent.tjs,
        usd: totals.cashIn!.usd - totals.spent.usd,
      })
    })
  }

  it('the whole range has both sides above zero, so the identity is not 0 = 0 − 0', () => {
    const totals = cashBookTotals(rows, {}, true)
    expect(totals.cashIn!.tjs).toBeGreaterThan(0)
    expect(totals.spent.tjs).toBeGreaterThan(0)
  })

  it('the type, employee, category and search filters do not move the totals', () => {
    const plain = cashBookTotals(
      rows,
      { from: '2026-03-01', to: '2026-09-30' },
      true,
    )
    for (const extra of [
      { type: 'expense' },
      { staff: 's1' },
      { category: 'RENT' },
      { q: 'Landlord' },
    ]) {
      expect(
        cashBookTotals(
          rows,
          { from: '2026-03-01', to: '2026-09-30', ...extra },
          true,
        ),
        JSON.stringify(extra),
      ).toEqual(plain)
    }
  })
})

describe('the running Cash left (G6)', () => {
  const data = source()
  const rows = cashBookRows(data)

  it('is newest first, and every row is everything in less everything out through it', () => {
    const oldestFirst = [...rows].reverse()
    let tjs = 0
    let usd = 0
    for (const row of oldestFirst) {
      const sign = row.kind === 'in' ? 1 : -1
      tjs += sign * row.amountTjsDirams
      usd += sign * row.amountUsdCents
      expect(row.cashLeft, row.key).toEqual({ tjs, usd })
    }
    for (let i = 1; i < rows.length; i += 1) {
      expect(day(rows[i - 1]!) >= day(rows[i]!)).toBe(true)
    }
    // Over all time the newest row's figure IS the Cash left total.
    expect(rows[0]!.cashLeft).toEqual(cashBookTotals(rows, {}, true).cashLeft)
  })

  it('a filter never changes a row’s figure', () => {
    const byKey = new Map(rows.map((row) => [row.key, row.cashLeft]))
    for (const raw of [
      { type: 'advance' },
      { staff: 's2' },
      { from: '2026-05-01', to: '2026-05-31' },
      { q: 'Landlord' },
    ]) {
      const listed = cashBookList(rows, raw)
      expect(listed.length, JSON.stringify(raw)).toBeGreaterThan(0)
      for (const row of listed) {
        expect(row.cashLeft, `${JSON.stringify(raw)} ${row.key}`).toEqual(
          byKey.get(row.key),
        )
      }
    }
  })
})

describe('spent is cash out on its own date (F3, G4)', () => {
  it('salary 1,000, advance 300, the month paid at its remaining 700: spent 1,000, each in its month', () => {
    const adv = advance('s', '2026-05-05', 30_000, 2_742)
    const book = employee('s', [adv], [])
    // What the employee's month offers to pay for May: salary less the advance.
    const remaining = payMonthLine(book, '2026-05').remaining
    expect(remaining).toBe(70_000)
    const paid = payment('s', '2026-06-02', '2026-05', remaining, 6_399)
    const rows = cashBookRows({
      funding: [],
      expenses: [],
      employees: [employee('s', [adv], [paid])],
    })
    expect(cashBookTotals(rows, {}, true).spent.tjs).toBe(100_000)
    expect(
      cashBookTotals(rows, { from: '2026-05-01', to: '2026-05-31' }, true).spent
        .tjs,
    ).toBe(30_000)
    expect(
      cashBookTotals(rows, { from: '2026-06-01', to: '2026-06-30' }, true).spent
        .tjs,
    ).toBe(70_000)
  })

  it('salary owed and not paid is not spent', () => {
    const rows = cashBookRows({
      funding: [funding('2026-05-01', 500_000, 45_704)],
      expenses: [],
      employees: [employee('s', [], [])],
    })
    const totals = cashBookTotals(rows, {}, true)
    expect(totals.spent).toEqual({ tjs: 0, usd: 0 })
    expect(totals.cashLeft).toEqual({ tjs: 500_000, usd: 45_704 })
  })
})

describe('OFFICE: the funding is not read (G3)', () => {
  const data = source()
  const office = cashBookRows({ ...data, funding: null })

  it('no Cash-in row and no running Cash left', () => {
    expect(office.length).toBeGreaterThan(0)
    expect(office.some((row) => row.kind === 'in')).toBe(false)
    expect(office.every((row) => row.cashLeft === null)).toBe(true)
  })

  it('Spent only: no Cash in, no Cash left', () => {
    const totals = cashBookTotals(office, {}, false)
    expect(totals.cashIn).toBeNull()
    expect(totals.cashLeft).toBeNull()
    expect(totals.spent).toEqual(
      cashBookTotals(cashBookRows(data), {}, true).spent,
    )
  })

  it('the CSV has no Cash left columns and no Cash-in row', () => {
    const csv = cashBookCsv(office, false, [])
    expect(csv).not.toContain('cash_left')
    expect(
      csv
        .split('\r\n')
        .slice(1)
        .some((line) => line.split(',')[1] === 'in'),
    ).toBe(false)
    const owner = cashBookCsv(cashBookRows(data), true, [])
    expect(owner).toContain('cash_left_tjs')
    expect(
      owner
        .split('\r\n')
        .slice(1)
        .some((line) => line.split(',')[1] === 'in'),
    ).toBe(true)
  })
})

describe('one predicate: the page and the CSV list the same rows (§8.4)', () => {
  const rows = cashBookRows(source())
  for (const raw of [
    { type: 'expense' },
    { type: 'salary', staff: 's1' },
    { category: 'RENT', from: '2026-02-01', to: '2026-12-31' },
    { q: 'Landlord' },
  ]) {
    it(JSON.stringify(raw), () => {
      const listed = cashBookList(rows, raw)
      const csvLines = cashBookCsv(listed, true, []).trimEnd().split('\r\n')
      // Both sides above zero, so agreement is not two empty lists.
      expect(listed.length).toBeGreaterThan(0)
      expect(csvLines.length - 1).toBe(listed.length)
    })
  }

  it('each filter keeps only what it names, and a near miss keeps nothing', () => {
    expect(
      cashBookList(rows, { type: 'advance' }).every(
        (r) => r.kind === 'advance',
      ),
    ).toBe(true)
    expect(
      cashBookList(rows, { staff: 's2' }).every((r) => r.staffId === 's2'),
    ).toBe(true)
    expect(
      cashBookList(rows, { category: 'RENT' }).every(
        (r) => r.category === 'RENT',
      ),
    ).toBe(true)
    expect(cashBookList(rows, { staff: 's9' })).toEqual([])
    expect(cashBookList(rows, { q: 'Landlordz' })).toEqual([])
  })
})

// ── THE EXPENSES TAB (TMS §6.12 v11.81; brief §10.4) ────────────────────────

describe('the Expenses tab', () => {
  const KEYS = ['RENT', 'UTILITIES', 'OTHER', 'c-ink'] as const
  const spread = (): CashBookRow[] => {
    const data = source()
    return cashBookRows({
      ...data,
      expenses: data.expenses.map((row, index) => ({
        ...row,
        category: KEYS[index % KEYS.length]!,
      })),
    })
  }

  it('the lines sum to All, and All is Spent less advances and payments, over every range', () => {
    const rows = spread()
    for (const range of RANGES) {
      const totals = categoryTotals(rows, range)
      const lines = Object.values(totals.byKey)
      expect(sum(lines.map((line) => line.tjs))).toBe(totals.all.tjs)
      expect(sum(lines.map((line) => line.usd))).toBe(totals.all.usd)
      // Against a second instrument: the Cash book's Spent, less what the
      // Cash book counts that is not an expense, over the same range.
      const spent = cashBookTotals(rows, range, true).spent
      const notExpense = cashBookList(rows, range).filter(
        (row) => row.kind === 'advance' || row.kind === 'salary',
      )
      expect(totals.all.tjs).toBe(
        spent.tjs - sum(notExpense.map((row) => row.amountTjsDirams)),
      )
      expect(totals.all.usd).toBe(
        spent.usd - sum(notExpense.map((row) => row.amountUsdCents)),
      )
    }
    expect(categoryTotals(rows, {}).all.tjs).toBeGreaterThan(0)
  })

  it('the totals follow the range only, not the category or the search', () => {
    const rows = spread()
    const range = { from: '2026-03-01', to: '2026-09-30' }
    const plain = categoryTotals(rows, range)
    expect(
      categoryTotals(rows, { ...range, category: 'RENT', q: 'x' }),
    ).toEqual(plain)
    expect(plain).not.toEqual(categoryTotals(rows, {}))
  })

  it('lists expenses only, of the selected category, and agrees with its line', () => {
    const rows = spread()
    const range = { from: '2026-02-01', to: '2026-11-30' }
    const listed = expenseTabList(rows, { ...range, category: 'UTILITIES' })
    expect(listed.length).toBeGreaterThan(0)
    expect(listed.every((row) => row.kind === 'expense')).toBe(true)
    expect(listed.every((row) => row.category === 'UTILITIES')).toBe(true)
    expect(sum(listed.map((row) => row.amountTjsDirams))).toBe(
      categoryTotals(rows, range).byKey.UTILITIES!.tjs,
    )
    // The type is pinned: asking for advances on this tab still lists expenses.
    expect(
      expenseTabList(rows, { type: 'advance' }).every(
        (row) => row.kind === 'expense',
      ),
    ).toBe(true)
  })

  it('the page and the CSV list the same expenses (one predicate, both > 0)', () => {
    const rows = spread()
    const raw = { from: '2026-01-15', to: '2026-10-15', category: 'RENT' }
    const page = expenseTabList(rows, raw)
    // The Export link is /office/export?type=expense&…, which runs this.
    const csv = cashBookList(rows, { ...raw, type: 'expense' })
    expect(page.length).toBeGreaterThan(0)
    expect(csv.map((row) => row.key)).toEqual(page.map((row) => row.key))
  })

  it('the running total adds oldest to newest; the top row is the sum shown', () => {
    const rows = spread()
    const listed = expenseTabList(rows, { category: 'OTHER' })
    const shown = withRunning(listed)
    expect(shown.length).toBeGreaterThan(1)
    expect(shown[0]!.running.tjs).toBe(
      sum(listed.map((row) => row.amountTjsDirams)),
    )
    expect(shown[0]!.running.usd).toBe(
      sum(listed.map((row) => row.amountUsdCents)),
    )
    const oldest = shown.at(-1)!
    expect(oldest.running.tjs).toBe(oldest.amountTjsDirams)
  })
})
