import { describe, expect, it } from 'vitest'
import {
  expenseList,
  expensesCsv,
  lastTwelveMonths,
  monthsIn,
  newestRate,
  officeSummary,
  officeToday,
  parseExpenseForm,
  parsePaymentForm,
  parseStaffForm,
  paymentList,
  paymentsCsv,
  summaryCsv,
  summaryRange,
  totalsOf,
  type OfficeExpenseRow,
  type OfficePaymentRow,
} from '@/lib/office'
import { officeReturnPath } from '@/lib/office-return'

// ---------------------------------------------------------------------------
// THE DUSHANBE OFFICE'S LISTS, SUMMARY AND FORMS (TMS §6.12), as values.
// ---------------------------------------------------------------------------

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`)

let seq = 0
const expense = (
  date: string,
  category: OfficeExpenseRow['category'],
  tjs: number,
  usd: number,
  extra: Partial<OfficeExpenseRow> = {},
): OfficeExpenseRow => ({
  id: `e${++seq}`,
  date: day(date),
  category,
  description: `Expense ${seq}`,
  paidTo: null,
  amountTjsDirams: tjs,
  rateTjsPerUsd4: 109_400,
  amountUsdCents: usd,
  enteredByName: 'Office',
  createdAt: new Date(`2026-12-17T0${seq % 10}:00:00.000Z`),
  ...extra,
})

const payment = (
  date: string,
  staffId: string,
  team: OfficePaymentRow['team'],
  tjs: number,
  usd: number,
  extra: Partial<OfficePaymentRow> = {},
): OfficePaymentRow => ({
  id: `p${++seq}`,
  date: day(date),
  staffId,
  staffName: `Person ${staffId}`,
  team,
  amountTjsDirams: tjs,
  rateTjsPerUsd4: 109_400,
  amountUsdCents: usd,
  note: null,
  enteredByName: 'Office',
  createdAt: new Date(`2026-12-17T0${seq % 10}:00:00.000Z`),
  ...extra,
})

const EXPENSES = [
  expense('2026-10-03', 'RENT', 1_094_000, 100_000, { paidTo: 'Landlord' }),
  expense('2026-10-20', 'COFFEE_KITCHEN', 21_880, 2_000),
  expense('2026-11-05', 'INTERNET_PHONE', 54_700, 5_000),
  expense('2026-12-01', 'RENT', 1_094_000, 100_000, {
    description: 'December rent',
  }),
  // Outside every range below that ends in 2026.
  expense('2025-12-31', 'OTHER', 10_000, 914),
]

const PAYMENTS = [
  payment('2026-10-31', 's1', 'DISPATCH', 547_000, 50_000),
  payment('2026-11-30', 's1', 'DISPATCH', 547_000, 50_000),
  payment('2026-11-30', 's2', 'UPDATER', 328_200, 30_000, {
    note: 'November, half month',
  }),
  payment('2026-12-15', 's3', 'ACCOUNTING', 437_600, 40_000),
]

describe('the Expenses list: one predicate', () => {
  it('filters by the range, inclusive of both days', () => {
    const rows = expenseList(EXPENSES, { from: '2026-10-03', to: '2026-11-05' })
    expect(rows.map((row) => row.date.toISOString().slice(0, 10))).toEqual([
      '2026-11-05',
      '2026-10-20',
      '2026-10-03',
    ])
  })

  it('reads `from` alone as that one day', () => {
    expect(expenseList(EXPENSES, { from: '2026-10-20' })).toHaveLength(1)
  })

  it('filters by category, and ignores a category that is not one', () => {
    expect(expenseList(EXPENSES, { category: 'RENT' })).toHaveLength(2)
    expect(expenseList(EXPENSES, { category: 'NONSENSE' })).toHaveLength(5)
  })

  it('searches the description and the paid-to, any case', () => {
    expect(expenseList(EXPENSES, { q: 'landlord' })).toHaveLength(1)
    expect(expenseList(EXPENSES, { q: 'DECEMBER' })).toHaveLength(1)
  })

  it('is newest first by default', () => {
    const rows = expenseList(EXPENSES, {})
    expect(rows[0]!.date.toISOString().slice(0, 10)).toBe('2026-12-01')
    expect(rows.at(-1)!.date.toISOString().slice(0, 10)).toBe('2025-12-31')
  })
})

describe('the Staff pay list: one predicate', () => {
  it('filters by team, by person and by range together', () => {
    expect(paymentList(PAYMENTS, { team: 'DISPATCH' })).toHaveLength(2)
    expect(paymentList(PAYMENTS, { staff: 's2' })).toHaveLength(1)
    expect(
      paymentList(PAYMENTS, {
        team: 'DISPATCH',
        from: '2026-11-01',
        to: '2026-11-30',
      }),
    ).toHaveLength(1)
  })

  it('searches the person and the note', () => {
    expect(paymentList(PAYMENTS, { q: 'half month' })).toHaveLength(1)
    expect(paymentList(PAYMENTS, { q: 'person s3' })).toHaveLength(1)
  })
})

describe('the Summary agrees with the lists', () => {
  const range = { from: '2026-10-01', to: '2026-12-31' }
  const summary = officeSummary(EXPENSES, PAYMENTS, range)
  const listed = {
    expenses: totalsOf(expenseList(EXPENSES, range)),
    staff: totalsOf(paymentList(PAYMENTS, range)),
  }

  it('totals what the two lists total over the same range — both above zero', () => {
    expect(listed.expenses.tjs).toBeGreaterThan(0)
    expect(listed.staff.usd).toBeGreaterThan(0)
    expect(summary.total.expenses).toEqual(listed.expenses)
    expect(summary.total.staff).toEqual(listed.staff)
    expect(summary.total.total).toEqual({
      tjs: listed.expenses.tjs + listed.staff.tjs,
      usd: listed.expenses.usd + listed.staff.usd,
    })
  })

  it('and the lines sum to the total, month by month', () => {
    const sum = summary.lines.reduce(
      (acc, line) => ({
        tjs: acc.tjs + line.total.tjs,
        usd: acc.usd + line.total.usd,
      }),
      { tjs: 0, usd: 0 },
    )
    expect(sum).toEqual(summary.total.total)
    expect(sum.usd).toBeGreaterThan(0)
  })

  it('splits by category to the expense total, and by team to the staff total', () => {
    const byCategory = Object.values(summary.total.byCategory).reduce(
      (acc, totals) => acc + totals.usd,
      0,
    )
    const byTeam = Object.values(summary.total.byTeam).reduce(
      (acc, totals) => acc + totals.tjs,
      0,
    )
    expect(byCategory).toBe(summary.total.expenses.usd)
    expect(byTeam).toBe(summary.total.staff.tjs)
    expect(summary.total.byCategory.RENT.usd).toBe(200_000)
    expect(summary.total.byTeam.DISPATCH.usd).toBe(100_000)
  })

  it('puts each row in the month of its date', () => {
    const november = summary.lines.find((line) => line.month === '2026-11')!
    expect(november.expenses.usd).toBe(5_000)
    expect(november.staff.usd).toBe(80_000)
  })

  it('leaves out what falls outside the range', () => {
    // The 2025-12-31 expense: in the list unfiltered, not in this Summary.
    expect(summary.total.byCategory.OTHER.usd).toBe(0)
  })

  it('reads the STORED dollar figure, never the rate', () => {
    const odd = [
      expense('2026-10-10', 'EQUIPMENT', 10_000, 777, { rateTjsPerUsd4: 1 }),
    ]
    expect(officeSummary(odd, [], range).total.total.usd).toBe(777)
  })

  it('writes a line of zeros for a month with nothing in it', () => {
    const quiet = officeSummary(EXPENSES, PAYMENTS, {
      from: '2026-08-01',
      to: '2026-10-31',
    })
    expect(quiet.lines.map((line) => line.month)).toEqual([
      '2026-08',
      '2026-09',
      '2026-10',
    ])
    expect(quiet.lines[0]!.total).toEqual({ tjs: 0, usd: 0 })
  })
})

describe('the 12-month view', () => {
  it('is this month and the eleven before it', () => {
    expect(lastTwelveMonths('2026-12-17')).toEqual({
      from: '2026-01-01',
      to: '2026-12-31',
    })
    expect(lastTwelveMonths('2026-03-02')).toEqual({
      from: '2025-04-01',
      to: '2026-03-31',
    })
    expect(monthsIn(lastTwelveMonths('2026-03-02'))).toHaveLength(12)
  })

  it('is the Summary’s default, and a range in the URL replaces it', () => {
    expect(summaryRange({}, '2026-12-17')).toEqual(
      lastTwelveMonths('2026-12-17'),
    )
    expect(
      summaryRange({ from: '2026-11-01', to: '2026-11-30' }, '2026-12-17'),
    ).toEqual({ from: '2026-11-01', to: '2026-11-30' })
  })

  it('counts from today in Dushanbe, five hours ahead of UTC', () => {
    // 20:00 UTC on the 31st is 01:00 on the 1st in Dushanbe.
    expect(officeToday(new Date('2026-12-31T20:00:00.000Z'))).toBe('2027-01-01')
  })
})

describe('"the last rate used"', () => {
  it('is the most recently ENTERED row’s, not the latest-dated one’s', () => {
    expect(
      newestRate([
        { rateTjsPerUsd4: 109_400, createdAt: new Date('2026-12-01') },
        { rateTjsPerUsd4: 110_000, createdAt: new Date('2026-12-10') },
      ]),
    ).toBe(110_000)
    expect(newestRate([null, null])).toBeNull()
  })
})

describe('the forms', () => {
  const today = new Date('2026-12-17T12:00:00.000Z')
  const good = {
    date: '12/17/2026',
    category: 'RENT',
    description: 'December rent',
    paidTo: '',
    tjs: '10,940',
    rate: '10.94',
  }

  it('accept a date typed as 12/17/2026, and store the USD they compute', () => {
    expect(parseExpenseForm(good, today)).toEqual({
      ok: true,
      value: {
        date: '2026-12-17',
        category: 'RENT',
        description: 'December rent',
        paidTo: null,
        amountTjsDirams: 1_094_000,
        rateTjsPerUsd4: 109_400,
        amountUsdCents: 100_000,
      },
    })
  })

  it('refuse each missing or wrong field by name', () => {
    const refused = (fields: Record<string, string>) =>
      parseExpenseForm({ ...good, ...fields }, today)
    expect(refused({ date: '' })).toEqual({ ok: false, error: 'dateRequired' })
    expect(refused({ date: '13/45/2026' })).toEqual({
      ok: false,
      error: 'dateInvalid',
    })
    expect(refused({ category: 'FUEL' })).toEqual({
      ok: false,
      error: 'categoryInvalid',
    })
    expect(refused({ description: ' ' })).toEqual({
      ok: false,
      error: 'descriptionRequired',
    })
    expect(refused({ rate: '0' })).toEqual({
      ok: false,
      error: 'rateNotPositive',
    })
    expect(refused({ tjs: '-1' })).toEqual({
      ok: false,
      error: 'amountNotPositive',
    })
  })

  it('a payment names a person; a person names a team', () => {
    expect(
      parsePaymentForm(
        { staffId: '', date: '12/17/2026', tjs: '1', rate: '1' },
        today,
      ),
    ).toEqual({ ok: false, error: 'staffRequired' })
    expect(parseStaffForm({ name: 'Aziz', team: 'PILOT' })).toEqual({
      ok: false,
      error: 'teamInvalid',
    })
    expect(parseStaffForm({ name: ' Aziz ', team: 'UPDATER' })).toEqual({
      ok: true,
      value: { name: 'Aziz', team: 'UPDATER' },
    })
  })
})

describe('where a form returns to', () => {
  it('the list it came from, with the form closed', () => {
    expect(
      officeReturnPath(
        '/office/expenses?category=RENT&edit=e1&add=1',
        '/office/expenses',
      ),
    ).toBe('/office/expenses?category=RENT')
  })

  it('and nowhere outside the section', () => {
    for (const back of [
      'https://evil.example/office/expenses',
      '//evil.example/office/expenses',
      '/loads',
      '/office/../loads',
      null,
    ]) {
      expect(officeReturnPath(back, '/office/expenses'), String(back)).toBe(
        '/office/expenses',
      )
    }
  })
})

describe('the CSVs', () => {
  it('carry codes and plain numbers, every row given', () => {
    const csv = expensesCsv(expenseList(EXPENSES, { category: 'RENT' }))
    const lines = csv
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n')
    expect(lines[0]).toBe(
      'date,category,description,paid_to,amount_tjs,rate_tjs_per_usd,amount_usd,entered_by',
    )
    expect(lines).toHaveLength(3)
    expect(lines[1]).toBe(
      '2026-12-01,RENT,December rent,,10940.00,10.9400,1000.00,Office',
    )
    expect(paymentsCsv(PAYMENTS).trim().split('\r\n')).toHaveLength(5)
  })

  it('the Summary’s file has both currencies for every column, and a total', () => {
    const csv = summaryCsv(
      officeSummary(EXPENSES, PAYMENTS, {
        from: '2026-10-01',
        to: '2026-12-31',
      }),
    )
    const lines = csv
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n')
    expect(lines).toHaveLength(5) // header, three months, total
    const header = lines[0]!.split(',')
    expect(header).toHaveLength(1 + 2 * (1 + 1 + 8 + 1 + 6))
    expect(header).toContain('rent_tjs')
    expect(header).toContain('team_updater_usd')
    expect(lines.at(-1)!.startsWith('total,')).toBe(true)
  })
})
