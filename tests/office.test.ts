import { describe, expect, it } from 'vitest'
import {
  advanceList,
  advancesOf,
  employeeMonth,
  expenseList,
  expensesCsv,
  lastTwelveMonths,
  monthsIn,
  OFFICE_TEAMS,
  officeSummary,
  officeTeamKey,
  officeToday,
  parseAdvanceForm,
  parseEmployeeForm,
  parseExpenseForm,
  parsePaymentForm,
  parseRateForm,
  summaryCsv,
  summaryRange,
  teamChoices,
  teamName,
  totalsOf,
  type OfficeAdvanceRow,
  type OfficeEmployee,
  type OfficeExpenseRow,
  type OfficePaymentRow,
} from '@/lib/office'
import { onPayView, payTotals } from '@/lib/office-pay'
import { officeReturnPath } from '@/lib/office-return'
import type { RateStep } from '@/lib/office-money'

// ---------------------------------------------------------------------------
// THE DUSHANBE OFFICE'S LISTS, PAY, SUMMARY AND FORMS (TMS §6.12;
// DUSHANBE-OFFICE-BRIEF.md §6), as values.
// ---------------------------------------------------------------------------

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`)

let seq = 0
const at = () => new Date(Date.UTC(2026, 11, 17, 0, 0, ++seq))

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
  currency: 'TJS',
  amountMinor: tjs,
  amountTjsDirams: tjs,
  rateTjsPerUsd4: 109_400,
  amountUsdCents: usd,
  enteredByName: 'Office',
  createdAt: at(),
  ...extra,
})

const advance = (
  staffId: string,
  date: string,
  tjs: number,
  usd: number,
  extra: Partial<OfficeAdvanceRow> = {},
): OfficeAdvanceRow => ({
  id: `a${++seq}`,
  date: day(date),
  staffId,
  staffName: `Employee ${staffId}`,
  teamKey: 'DISPATCH',
  currency: 'TJS',
  amountMinor: tjs,
  amountTjsDirams: tjs,
  rateTjsPerUsd4: 109_400,
  amountUsdCents: usd,
  note: null,
  enteredByName: 'Office',
  createdAt: at(),
  ...extra,
})

const payment = (
  staffId: string,
  payMonth: string,
  date: string,
  tjs: number,
  usd: number,
): OfficePaymentRow => ({
  id: `p${++seq}`,
  date: day(date),
  payMonth: day(`${payMonth}-01`),
  staffId,
  currency: 'TJS',
  amountMinor: tjs,
  amountTjsDirams: tjs,
  rateTjsPerUsd4: 109_400,
  amountUsdCents: usd,
  note: null,
  enteredByName: 'Office',
  createdAt: at(),
})

const employee = (
  id: string,
  extra: Partial<OfficeEmployee> = {},
): OfficeEmployee => ({
  id,
  name: `Employee ${id}`,
  teamKey: 'DISPATCH',
  active: true,
  startDate: '2026-10-01',
  salaries: [{ fromMonth: '2026-10', amountTjsDirams: 500_000 }],
  advances: [],
  payments: [],
  ...extra,
})

// ── THE MONTH'S ARITHMETIC (R5) ─────────────────────────────────────────────

describe('a month of pay: salary − advances − carry-over', () => {
  it('nets an advance against its own month, and pays down to Settled', () => {
    const aziz = employee('s1', {
      advances: [advance('s1', '2026-10-10', 100_000, 9_141)],
      payments: [payment('s1', '2026-10', '2026-10-31', 400_000, 36_563)],
    })
    const october = employeeMonth(aziz, '2026-10')
    expect(october).toMatchObject({
      salary: 500_000,
      advances: 100_000,
      carryIn: 0,
      net: 400_000,
      paid: 400_000,
      remaining: 0,
      carryOut: 0,
      settled: true,
      balance: 0,
    })
  })

  it('carries what advances exceed of the salary into the next month, and nothing more', () => {
    const aziz = employee('s1', {
      advances: [advance('s1', '2026-10-05', 700_000, 63_985)],
    })
    const october = employeeMonth(aziz, '2026-10')
    expect(october).toMatchObject({
      net: 0,
      remaining: 0,
      carryOut: 200_000,
      settled: true,
    })
    const november = employeeMonth(aziz, '2026-11')
    expect(november).toMatchObject({
      salary: 500_000,
      carryIn: 200_000,
      net: 300_000,
      remaining: 300_000,
      carryOut: 0,
      settled: false,
    })
    // December starts clean.
    expect(employeeMonth(aziz, '2026-12').carryIn).toBe(0)
  })

  it('keeps an unpaid remainder in its own month, carried by the balance only', () => {
    const aziz = employee('s1', {
      payments: [payment('s1', '2026-10', '2026-10-31', 300_000, 27_422)],
    })
    expect(employeeMonth(aziz, '2026-10').remaining).toBe(200_000)
    const november = employeeMonth(aziz, '2026-11')
    expect(november.carryIn).toBe(0)
    expect(november.net).toBe(500_000)
    expect(november.balance).toBe(700_000)
  })

  it('pays a payment to the month it is FOR, not the month of its date', () => {
    const aziz = employee('s1', {
      payments: [payment('s1', '2026-10', '2026-11-03', 500_000, 45_704)],
    })
    expect(employeeMonth(aziz, '2026-10').paid).toBe(500_000)
    expect(employeeMonth(aziz, '2026-11').paid).toBe(0)
  })

  it('owes nothing before the start month, and the salary in force after', () => {
    const aziz = employee('s1', {
      startDate: '2026-11-15',
      salaries: [
        { fromMonth: '2026-11', amountTjsDirams: 500_000 },
        { fromMonth: '2027-01', amountTjsDirams: 600_000 },
      ],
    })
    expect(employeeMonth(aziz, '2026-10').salary).toBe(0)
    expect(employeeMonth(aziz, '2026-12').salary).toBe(500_000)
    expect(employeeMonth(aziz, '2027-02').salary).toBe(600_000)
  })

  it('puts an inactive employee on Pay only with something in the month', () => {
    const gone = employee('s9', { active: false })
    expect(onPayView(false, employeeMonth(gone, '2026-10'))).toBe(true)
    expect(
      onPayView(
        false,
        employeeMonth(
          employee('s9', {
            active: false,
            salaries: [
              { fromMonth: '2026-10', amountTjsDirams: 500_000 },
              { fromMonth: '2026-11', amountTjsDirams: 0 },
            ],
          }),
          '2026-11',
        ),
      ),
    ).toBe(false)
  })
})

// ── THE LISTS ───────────────────────────────────────────────────────────────

const EXPENSES = [
  expense('2026-10-03', 'RENT', 1_094_000, 100_000, { paidTo: 'Landlord' }),
  expense('2026-10-20', 'COFFEE_KITCHEN', 21_880, 2_000),
  expense('2026-11-05', 'INTERNET_PHONE', 54_700, 5_000),
  expense('2026-12-01', 'RENT', 1_094_000, 100_000, {
    description: 'December rent',
  }),
  expense('2025-12-31', 'OTHER', 10_000, 914),
]

const EMPLOYEES: OfficeEmployee[] = [
  employee('s1', {
    advances: [
      advance('s1', '2026-10-10', 100_000, 9_141),
      advance('s1', '2026-11-12', 600_000, 54_845, { note: 'visa' }),
    ],
    payments: [
      payment('s1', '2026-10', '2026-10-31', 400_000, 36_563),
      payment('s1', '2026-12', '2026-12-30', 400_000, 36_563),
    ],
  }),
  employee('s2', {
    name: 'Employee s2',
    teamKey: 'UPDATER',
    startDate: '2026-11-01',
    salaries: [{ fromMonth: '2026-11', amountTjsDirams: 300_000 }],
    payments: [payment('s2', '2026-11', '2026-12-02', 300_000, 27_422)],
  }),
]
const RATES: RateStep[] = [
  { effectiveFrom: '2026-01-01', rateTjsPerUsd4: 109_400, createdAt: at() },
]

describe('the Expenses and Advances lists: one predicate each', () => {
  it('filters expenses by range, category and search', () => {
    expect(
      expenseList(EXPENSES, { from: '2026-10-03', to: '2026-11-05' }),
    ).toHaveLength(3)
    expect(expenseList(EXPENSES, { category: 'RENT' })).toHaveLength(2)
    expect(expenseList(EXPENSES, { q: 'landlord' })).toHaveLength(1)
  })

  it('filters advances by employee, range and note', () => {
    const rows = advancesOf(EMPLOYEES)
    expect(rows).toHaveLength(2)
    expect(rows[0]!.date.toISOString().slice(0, 10)).toBe('2026-11-12')
    expect(advanceList(rows, { staff: 's1' })).toHaveLength(2)
    expect(advanceList(rows, { staff: 's2' })).toHaveLength(0)
    expect(advanceList(rows, { q: 'visa' })).toHaveLength(1)
    expect(
      advanceList(rows, { from: '2026-10-01', to: '2026-10-31' }),
    ).toHaveLength(1)
  })
})

// ── THE SUMMARY AGREES WITH THE PAGES (R7) ──────────────────────────────────

describe('the Summary agrees with Pay, Advances and Expenses', () => {
  const range = { from: '2026-10-01', to: '2026-12-31' }
  const summary = officeSummary(EXPENSES, EMPLOYEES, RATES, range)

  for (const month of ['2026-10', '2026-11', '2026-12']) {
    it(`${month}: owed, advances and paid are the Pay view's column totals`, () => {
      const rows = EMPLOYEES.map((one) => employeeMonth(one, month)).filter(
        (line, index) => onPayView(EMPLOYEES[index]!.active, line),
      )
      const pay = payTotals(rows)
      const line = summary.lines.find((row) => row.month === month)!
      expect(pay.salary).toBeGreaterThan(0)
      expect(line.owed.tjs).toBe(pay.salary)
      expect(line.advances.tjs).toBe(pay.advances)
      expect(line.paid.tjs).toBe(pay.paid)
    })
  }

  it('advances total what the Advances list totals over the range — both above zero', () => {
    const listed = totalsOf(advanceList(advancesOf(EMPLOYEES), range))
    expect(listed.tjs).toBeGreaterThan(0)
    expect(summary.total.advances).toEqual(listed)
  })

  it('expenses total what the Expenses list totals — both above zero', () => {
    const listed = totalsOf(expenseList(EXPENSES, range))
    expect(listed.usd).toBeGreaterThan(0)
    expect(summary.total.expenses).toEqual(listed)
    const byCategory = Object.values(summary.total.byCategory).reduce(
      (sum, totals) => sum + totals.tjs,
      0,
    )
    expect(byCategory).toBe(listed.tjs)
  })

  it('total office cost is salaries owed + expenses', () => {
    expect(summary.total.owed.tjs).toBeGreaterThan(0)
    expect(summary.total.total.tjs).toBe(
      summary.total.owed.tjs + summary.total.expenses.tjs,
    )
    expect(summary.total.total.usd).toBe(
      summary.total.owed.usd! + summary.total.expenses.usd,
    )
  })

  it('the ledger balance is owed − advances − paid over the same months', () => {
    const s1 = employeeMonth(EMPLOYEES[0]!, '2026-12')
    expect(s1.balance).toBe(3 * 500_000 - 700_000 - 800_000)
  })

  it('owed in USD is unknown, not zero, with no rate in force', () => {
    const none = officeSummary(EXPENSES, EMPLOYEES, [], range)
    expect(none.lines[0]!.owed.usd).toBeNull()
    expect(none.total.total.usd).toBeNull()
  })

  it('writes a line of zeros for a quiet month', () => {
    const quiet = officeSummary(EXPENSES, EMPLOYEES, RATES, {
      from: '2026-08-01',
      to: '2026-09-30',
    })
    expect(quiet.lines.map((line) => line.month)).toEqual([
      '2026-08',
      '2026-09',
    ])
    expect(quiet.total.total).toEqual({ tjs: 0, usd: 0 })
  })
})

describe('the 12-month view', () => {
  it('is this month and the eleven before it', () => {
    expect(lastTwelveMonths('2026-12-17')).toEqual({
      from: '2026-01-01',
      to: '2026-12-31',
    })
    expect(monthsIn(lastTwelveMonths('2026-03-02'))).toHaveLength(12)
    expect(summaryRange({}, '2026-12-17')).toEqual(
      lastTwelveMonths('2026-12-17'),
    )
  })

  it('counts from today in Dushanbe, five hours ahead of UTC', () => {
    expect(officeToday(new Date('2026-12-31T20:00:00.000Z'))).toBe('2027-01-01')
  })
})

// ── TEAMS (R10) ─────────────────────────────────────────────────────────────

describe('teams: seven built in, more added in Settings', () => {
  const label = (code: string) => code.toLowerCase()
  const added = [
    { id: 'ct1', name: 'Translators' },
    { id: 'ct2', name: 'Billing desk' },
  ]

  it('are the owner’s seven, in the owner’s order', () => {
    expect(OFFICE_TEAMS).toEqual([
      'DISPATCH',
      'UPDATER',
      'FLEET',
      'ACCOUNTING',
      'SAFETY',
      'CLEANING',
      'OTHER',
    ])
  })

  it('the select: built-ins, the added teams by name, then Other', () => {
    expect(teamChoices(added, label).map((choice) => choice.value)).toEqual([
      'DISPATCH',
      'UPDATER',
      'FLEET',
      'ACCOUNTING',
      'SAFETY',
      'CLEANING',
      'ct2',
      'ct1',
      'OTHER',
    ])
  })

  it('a key is a built-in code or an added team of this organization', () => {
    expect(officeTeamKey('CLEANING', [])).toBe(true)
    expect(officeTeamKey('ct1', added)).toBe(true)
    expect(officeTeamKey('ct9', added)).toBe(false)
    expect(officeTeamKey('PILOT', added)).toBe(false)
    expect(teamName('ct1', added, label)).toBe('Translators')
    expect(teamName('FLEET', added, label)).toBe('fleet')
  })
})

// ── THE FORMS ───────────────────────────────────────────────────────────────

describe('the forms', () => {
  const today = new Date('2026-12-17T12:00:00.000Z')
  const good = {
    date: '12/17/2026',
    category: 'RENT',
    description: 'December rent',
    paidTo: '',
    amount: '10,940',
    currency: 'TJS',
  }

  it('accept 12/17/2026 and one amount with its currency; no rate on the form', () => {
    expect(parseExpenseForm(good, today)).toEqual({
      ok: true,
      value: {
        date: '2026-12-17',
        category: 'RENT',
        description: 'December rent',
        paidTo: null,
        currency: 'TJS',
        amountMinor: 1_094_000,
      },
    })
    expect(
      parseExpenseForm({ ...good, amount: '100', currency: 'USD' }, today),
    ).toMatchObject({
      ok: true,
      value: { currency: 'USD', amountMinor: 10_000 },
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
    expect(refused({ currency: 'EUR' })).toEqual({
      ok: false,
      error: 'currencyInvalid',
    })
    expect(refused({ amount: '-1' })).toEqual({
      ok: false,
      error: 'amountNotPositive',
    })
  })

  it('an advance names an employee; a payment names its month', () => {
    expect(
      parseAdvanceForm({ staffId: '', date: '12/17/2026', amount: '1' }, today),
    ).toEqual({ ok: false, error: 'staffRequired' })
    expect(
      parsePaymentForm(
        { staffId: 's1', payMonth: '2026-13', date: '12/17/2026', amount: '1' },
        today,
      ),
    ).toEqual({ ok: false, error: 'monthInvalid' })
    expect(
      parsePaymentForm(
        { staffId: 's1', payMonth: '2026-11', date: '12/17/2026', amount: '1' },
        today,
      ),
    ).toMatchObject({
      ok: true,
      value: { payMonth: '2026-11', date: '2026-12-17' },
    })
  })

  it('an employee has a name, a team, a salary and a start date', () => {
    expect(
      parseEmployeeForm(
        {
          name: ' Aziz ',
          team: 'CLEANING',
          salary: '5000',
          startDate: '12/1/2026',
        },
        today,
      ),
    ).toEqual({
      ok: true,
      value: {
        name: 'Aziz',
        teamKey: 'CLEANING',
        salaryTjsDirams: 500_000,
        startDate: '2026-12-01',
      },
    })
    expect(
      parseEmployeeForm({ name: 'Aziz', team: 'CLEANING', salary: '' }, today),
    ).toEqual({ ok: false, error: 'amountRequired' })
  })

  it('a rate is above zero, four decimals at most', () => {
    expect(
      parseRateForm({ effectiveFrom: '12/17/2026', rate: '0' }, today),
    ).toEqual({ ok: false, error: 'rateNotPositive' })
    expect(
      parseRateForm({ effectiveFrom: '12/17/2026', rate: '10.94255' }, today),
    ).toEqual({ ok: false, error: 'rateInvalid' })
    expect(
      parseRateForm({ effectiveFrom: '12/17/2026', rate: '10.9425' }, today),
    ).toEqual({
      ok: true,
      value: { effectiveFrom: '2026-12-17', rateTjsPerUsd4: 109_425 },
    })
  })
})

describe('where a form returns to', () => {
  it('the page it came from, with the form closed', () => {
    expect(
      officeReturnPath('/office/pay?month=2026-11&pay=s1', '/office/pay'),
    ).toBe('/office/pay?month=2026-11')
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
  it('Expenses: the amount as entered, its currency, and both stored figures', () => {
    const lines = expensesCsv(expenseList(EXPENSES, { category: 'RENT' }))
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n')
    expect(lines[0]).toBe(
      'date,category,description,paid_to,currency,amount,amount_tjs,rate_tjs_per_usd,amount_usd,entered_by',
    )
    expect(lines[1]).toBe(
      '2026-12-01,RENT,December rent,,TJS,10940.00,10940.00,10.9400,1000.00,Office',
    )
  })

  it('Summary: both currencies for every column, and a total line', () => {
    const lines = summaryCsv(
      officeSummary(EXPENSES, EMPLOYEES, RATES, {
        from: '2026-10-01',
        to: '2026-12-31',
      }),
    )
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n')
    expect(lines).toHaveLength(5)
    const header = lines[0]!.split(',')
    expect(header).toHaveLength(1 + 2 * (4 + 8 + 1))
    expect(header).toContain('salaries_owed_usd')
    expect(header).toContain('total_office_cost_tjs')
    expect(lines.at(-1)!.startsWith('total,')).toBe(true)
  })
})
