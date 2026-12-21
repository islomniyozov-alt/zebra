import { describe, expect, it } from 'vitest'
import {
  cashKindResource,
  categoryAllowed,
  categoryChoices,
  categoryCsvCell,
  categoryEntries,
  categoryName,
  officeCategoryKey,
  parseCategoryAdd,
  parseCategoryHide,
  parseCategoryRename,
  type OfficeCategoryRow,
  employeeMonth,
  OFFICE_TEAMS,
  officeTeamKey,
  officeToday,
  parseAdvanceForm,
  parseCashRecord,
  parseEmployeeForm,
  parseExpenseForm,
  parsePaymentForm,
  parseRateForm,
  teamChoices,
  teamName,
  type OfficeAdvanceRow,
  type OfficeEmployee,
  type OfficeExpenseRow,
  type OfficePaymentRow,
} from '@/lib/office'
import { cashBookCsv, cashBookList, cashBookRows } from '@/lib/office-cash'
import { officeReturnPath } from '@/lib/office-return'

// ---------------------------------------------------------------------------
// THE DUSHANBE OFFICE'S MONTHS, CASH BOOK LIST AND FORMS (TMS §6.12 v11.77;
// DUSHANBE-OFFICE-BRIEF.md §6, §8), as values.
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
  title: null,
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

describe('the Cash book lists expenses, advances and payments by one predicate', () => {
  const rows = cashBookRows({
    funding: [],
    expenses: EXPENSES,
    employees: EMPLOYEES,
  })

  it('filters expenses by range, category and search', () => {
    const expenses = { type: 'expense' }
    expect(
      cashBookList(rows, { ...expenses, from: '2026-10-03', to: '2026-11-05' }),
    ).toHaveLength(3)
    expect(cashBookList(rows, { category: 'RENT' })).toHaveLength(2)
    expect(cashBookList(rows, { q: 'landlord' })).toHaveLength(1)
  })

  it('filters advances and payments by employee, range and note', () => {
    const advances = cashBookList(rows, { type: 'advance' })
    expect(advances).toHaveLength(2)
    expect(advances[0]!.date.toISOString().slice(0, 10)).toBe('2026-11-12')
    expect(cashBookList(rows, { type: 'advance', staff: 's1' })).toHaveLength(2)
    expect(cashBookList(rows, { type: 'advance', staff: 's2' })).toHaveLength(0)
    expect(cashBookList(rows, { q: 'visa' })).toHaveLength(1)
    expect(
      cashBookList(rows, {
        type: 'advance',
        from: '2026-10-01',
        to: '2026-10-31',
      }),
    ).toHaveLength(1)
    expect(cashBookList(rows, { type: 'salary', staff: 's2' })).toHaveLength(1)
    // A salary payment is found by the month it is FOR.
    expect(cashBookList(rows, { type: 'salary', q: '2026-11' })).toHaveLength(1)
  })

  it('the ledger balance is owed − advances − paid over the same months', () => {
    const s1 = employeeMonth(EMPLOYEES[0]!, '2026-12')
    expect(s1.balance).toBe(3 * 500_000 - 700_000 - 800_000)
  })
})

describe('today', () => {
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
    expect(refused({ category: '' })).toEqual({
      ok: false,
      error: 'categoryInvalid',
    })
    // An unknown key passes the parse: whether a key is this organization's
    // is `categoryAllowed`'s, asked by the write (§9 H6), tested below.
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

  it('an employee has a name, a team, an optional title, a salary and a start date', () => {
    const aziz = {
      name: ' Aziz ',
      team: 'CLEANING',
      salary: '5000',
      startDate: '12/1/2026',
    }
    expect(parseEmployeeForm(aziz, today)).toEqual({
      ok: true,
      value: {
        name: 'Aziz',
        teamKey: 'CLEANING',
        title: null,
        salaryTjsDirams: 500_000,
        startDate: '2026-12-01',
      },
    })
    expect(
      parseEmployeeForm({ ...aziz, title: ' Night cleaner ' }, today),
    ).toMatchObject({ ok: true, value: { title: 'Night cleaner' } })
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

describe('"Add record": one form, a Type, that type’s own parse (v11.77 G2)', () => {
  const today = new Date('2026-12-17T12:00:00.000Z')
  const common = { date: '12/17/2026', amount: '100', currency: 'TJS' }

  it('each type parses with its own fields', () => {
    expect(
      parseCashRecord({ ...common, type: 'in', broughtBy: 'Islom' }, today),
    ).toMatchObject({
      ok: true,
      value: { kind: 'in', value: { broughtBy: 'Islom' } },
    })
    expect(
      parseCashRecord(
        { ...common, type: 'expense', category: 'RENT', description: 'Rent' },
        today,
      ),
    ).toMatchObject({
      ok: true,
      value: { kind: 'expense', value: { category: 'RENT' } },
    })
    expect(
      parseCashRecord({ ...common, type: 'advance', staffId: 's1' }, today),
    ).toMatchObject({
      ok: true,
      value: { kind: 'advance', value: { staffId: 's1' } },
    })
    expect(
      parseCashRecord(
        { ...common, type: 'salary', staffId: 's1', payMonth: '2026-11' },
        today,
      ),
    ).toMatchObject({
      ok: true,
      value: { kind: 'salary', value: { payMonth: '2026-11' } },
    })
  })

  it('and keeps every refusal its type had', () => {
    expect(parseCashRecord({ ...common, type: 'expense' }, today)).toEqual({
      ok: false,
      error: 'categoryInvalid',
    })
    expect(parseCashRecord({ ...common, type: 'advance' }, today)).toEqual({
      ok: false,
      error: 'staffRequired',
    })
    expect(
      parseCashRecord({ ...common, type: 'salary', staffId: 's1' }, today),
    ).toEqual({ ok: false, error: 'monthInvalid' })
    expect(parseCashRecord({ ...common, type: 'loan' }, today)).toEqual({
      ok: false,
      error: 'typeInvalid',
    })
  })

  it('Cash in is written under office.funding, the rest under office', () => {
    expect(cashKindResource('in')).toBe('office.funding')
    for (const kind of ['expense', 'advance', 'salary'] as const) {
      expect(cashKindResource(kind)).toBe('office')
    }
  })
})

describe('where a form returns to', () => {
  it('the page it came from, with the form closed', () => {
    expect(
      officeReturnPath(
        '/office?tab=cash&type=advance&edit=advance:a1',
        '/office',
      ),
    ).toBe('/office?tab=cash&type=advance')
    expect(officeReturnPath('/office', '/x')).toBe('/office')
    expect(
      officeReturnPath('/office/employees/s1?month=2026-11&pay=1', '/office'),
    ).toBe('/office/employees/s1?month=2026-11')
  })

  it('and nowhere outside the section', () => {
    for (const back of [
      'https://evil.example/office',
      '//evil.example/office',
      '/loads',
      '/officers',
      '/office/../loads',
      null,
    ]) {
      expect(officeReturnPath(back, '/office'), String(back)).toBe('/office')
    }
  })
})

describe('the CSV', () => {
  it('the amount as entered, its currency, both stored figures, codes not labels', () => {
    const rows = cashBookRows({
      funding: [],
      expenses: EXPENSES,
      employees: [],
    })
    const lines = cashBookCsv(
      cashBookList(rows, { category: 'RENT' }),
      false,
      [],
    )
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n')
    expect(lines[0]).toBe(
      'date,type,employee,category,description,paid_to,brought_by,pay_month,note,currency,amount,amount_tjs,rate_tjs_per_usd,amount_usd,entered_by',
    )
    expect(lines[1]).toBe(
      '2026-12-01,expense,,RENT,December rent,,,,,TJS,10940.00,10940.00,10.9400,1000.00,Office',
    )
  })
})

// ── CATEGORIES (§9 H5, H6) ──────────────────────────────────────────────────

describe('expense categories, as Settings leaves them', () => {
  const label = (code: string) => `L:${code}`
  const rows: OfficeCategoryRow[] = [
    { id: 'c-ink', builtIn: null, name: 'Printer ink', hidden: false },
    { id: 'c-old', builtIn: null, name: 'Bottled water', hidden: true },
    { id: 'o-rent', builtIn: 'RENT', name: 'Office rent', hidden: false },
    { id: 'o-tr', builtIn: 'TRANSPORT', name: null, hidden: true },
  ]

  it('lists every category in THE order: built-ins but Other, added by name, Other', () => {
    expect(categoryEntries(rows, label).map((entry) => entry.key)).toEqual([
      'RENT',
      'UTILITIES',
      'INTERNET_PHONE',
      'OFFICE_SUPPLIES',
      'COFFEE_KITCHEN',
      'EQUIPMENT',
      'TRANSPORT',
      'c-old',
      'c-ink',
      'OTHER',
    ])
  })

  it('names a key by its rename, the language, or the added name', () => {
    expect(categoryName('RENT', rows, label)).toBe('Office rent')
    expect(categoryName('UTILITIES', rows, label)).toBe('L:UTILITIES')
    expect(categoryName('TRANSPORT', rows, label)).toBe('L:TRANSPORT')
    expect(categoryName('c-ink', rows, label)).toBe('Printer ink')
  })

  it('offers only shown categories, plus the edited expense\u2019s own', () => {
    const offered = categoryChoices(rows, label, null).map((c) => c.value)
    expect(offered).not.toContain('TRANSPORT')
    expect(offered).not.toContain('c-old')
    expect(offered).toContain('c-ink')
    expect(offered).toHaveLength(8)
    const editing = categoryChoices(rows, label, 'c-old').map((c) => c.value)
    expect(editing).toContain('c-old')
    expect(editing).toHaveLength(9)
  })

  it('a key is a built-in code or an added category of THIS organization', () => {
    expect(officeCategoryKey('RENT', rows)).toBe(true)
    expect(officeCategoryKey('c-ink', rows)).toBe(true)
    // A rename row's id is not a key: the built-in's code is.
    expect(officeCategoryKey('o-rent', rows)).toBe(false)
    expect(officeCategoryKey('FUEL', rows)).toBe(false)
    expect(officeCategoryKey('c-elsewhere', rows)).toBe(false)
  })

  it('refuses an unknown key and a hidden one, but keeps an expense\u2019s own', () => {
    expect(categoryAllowed('FUEL', rows, null)).toBe('categoryInvalid')
    expect(categoryAllowed('TRANSPORT', rows, null)).toBe('categoryHidden')
    expect(categoryAllowed('c-old', rows, null)).toBe('categoryHidden')
    expect(categoryAllowed('c-old', rows, 'c-old')).toBeNull()
    expect(categoryAllowed('TRANSPORT', rows, 'RENT')).toBe('categoryHidden')
    expect(categoryAllowed('RENT', rows, null)).toBeNull()
    expect(categoryAllowed('c-ink', rows, null)).toBeNull()
  })

  it('the CSV writes a built-in\u2019s code and an added one\u2019s name, never an id', () => {
    expect(categoryCsvCell('RENT', rows)).toBe('RENT')
    expect(categoryCsvCell('c-ink', rows)).toBe('Printer ink')
  })

  it('parses the three Settings forms', () => {
    expect(parseCategoryAdd({ name: '  Printer   ink ' })).toEqual({
      ok: true,
      value: { name: 'Printer ink' },
    })
    expect(parseCategoryAdd({ name: ' ' })).toEqual({
      ok: false,
      error: 'nameRequired',
    })
    expect(parseCategoryRename({ key: 'RENT', name: '' })).toEqual({
      ok: true,
      value: { key: 'RENT', name: '' },
    })
    expect(parseCategoryHide({ key: 'RENT', hidden: 'true' })).toEqual({
      ok: true,
      value: { key: 'RENT', hidden: true },
    })
    expect(parseCategoryHide({ key: 'RENT', hidden: 'yes' })).toEqual({
      ok: false,
      error: 'notFound',
    })
  })
})
