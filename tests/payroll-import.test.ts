import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  closestDrivers,
  driverToCreate,
  splitPayeeName,
  matchPayee,
  parsePeriod,
  planPayroll,
  resolveAuthority,
  type RosterDriver,
} from '@/lib/datatruck/payroll'

// ---------------------------------------------------------------------------
// DATATRUCK'S PAYROLL HISTORY (TMS §6.2.10 part 9, owner's ruling 2026-12-01;
// PAYROLL-IMPORT-BRIEF.md §8). The plan is pure, so the rulings are pinned
// here; the database side — the triggers and the carry-over floor — is in
// tests/integration/payroll-import.test.ts.
//
// The fixture rows use the real exports' column names and value shapes,
// float tails included, and invented people.
// ---------------------------------------------------------------------------

const batch = (over: Record<string, string> = {}): Record<string, string> => ({
  'Batch ID': 'SB-000474',
  'Post status': 'posted',
  'Created by': 'Uktam Badalov',
  'Created date': 'Nov 18, 2026',
  'Check date': 'Nov 20, 2026',
  Period: 'Nov 08, 2026 - Nov 14, 2026',
  Settlements: '2',
  Amount: '4000.01',
  'Pay company': 'Dolphin Transport inc',
  Notes: '',
  ...over,
})

const statement = (
  over: Record<string, string> = {},
): Record<string, string> => ({
  Payee: 'TEST PAYEE ONE',
  'Batch number': 'SB-000474',
  'Settlement date': 'Nov 18, 2026',
  Period: 'Nov 08, 2026 - Nov 14, 2026',
  'Settlement number': 'ST-006001',
  'MC Number': 'Dolphin Transport inc',
  Status: 'posted',
  Trips: '5',
  'Total pay': '11980.54',
  'Total gross': '11980.54',
  Earnings: '3833.77',
  Deductions: '250',
  'Other pays': '0',
  Reimbursements: '0',
  Advances: '0',
  'Net Pay': '3583.77',
  Trucks: '3609',
  ...over,
})

const pair = () => [
  statement(),
  // A float tail, as 841 cells of the real export carry: 416.2400000000001
  // is 416.24, rounded on the digits.
  statement({
    Payee: 'TEST PAYEE TWO',
    'Settlement number': 'ST-006002',
    Earnings: '416.2400000000001',
    Deductions: '0',
    'Net Pay': '416.2400000000001',
    Trips: '1',
  }),
]

describe('the plan', () => {
  it('stores the figures as exported, Posted as APPROVED, the batch FINAL', () => {
    const plan = planPayroll([batch()], pair())
    expect(plan.refusals).toEqual([])
    expect(plan.batches).toHaveLength(1)
    const [b] = plan.batches
    expect(b!.status).toBe('FINAL')
    expect(b!.authority).toBe('Dolphins Transport')
    expect(b!.statements[0]).toMatchObject({
      status: 'APPROVED',
      grossCents: 1_198_054,
      totalPayCents: 1_198_054,
      earningsCents: 383_377,
      deductionsCents: 25_000,
      netCents: 358_377,
      tripCount: 5,
      unitNumber: '3609',
    })
    expect(b!.statements[1]!.netCents).toBe(41_624)
    expect(plan.statementNetCents).toBe(plan.batchAmountCents)
  })

  it('the cutover is the day after the last planned week, and the series run past the highest', () => {
    const plan = planPayroll([batch()], pair())
    expect(plan.cutover?.toISOString()).toBe('2026-11-15T00:00:00.000Z')
    expect(plan.highestBatchNumber).toBe(474)
    expect(plan.highestStatementNumber).toBe(6002)
  })

  it('a batch with no statements is skipped by name (R5)', () => {
    const plan = planPayroll(
      [batch(), batch({ 'Batch ID': 'SB-000034', Settlements: '34' })],
      pair(),
    )
    expect(plan.refusals).toEqual([])
    expect(plan.skipped).toEqual([
      expect.objectContaining({
        batchNumber: 'SB-000034',
        reason: 'no_statements',
      }),
    ])
  })

  it('a batch still part-posted in Datatruck is skipped with its statements, and the cutover ignores it (R2)', () => {
    const plan = planPayroll(
      [
        batch(),
        batch({
          'Batch ID': 'SB-000476',
          'Post status': 'partial_posted',
          Period: 'Nov 15, 2026 - Nov 21, 2026',
          Settlements: '1',
        }),
      ],
      [
        ...pair(),
        statement({
          'Batch number': 'SB-000476',
          'Settlement number': 'ST-006080',
          Period: 'Nov 15, 2026 - Nov 21, 2026',
          Status: 'unposted',
        }),
      ],
    )
    expect(plan.refusals).toEqual([])
    expect(plan.skipped.map((s) => [s.batchNumber, s.reason])).toEqual([
      ['SB-000476', 'partial_posted'],
    ])
    expect(plan.cutover?.toISOString()).toBe('2026-11-15T00:00:00.000Z')
    expect(plan.highestStatementNumber).toBe(6002)
  })

  it('an unposted 2025 batch comes across Unposted, history like the rest (R2)', () => {
    const plan = planPayroll(
      [
        batch({
          'Post status': 'unposted',
          Settlements: '1',
          Amount: '3583.77',
        }),
      ],
      [statement({ Status: 'unposted' })],
    )
    expect(plan.refusals).toEqual([])
    expect(plan.batches[0]!.status).toBe('DRAFT')
    expect(plan.batches[0]!.statements[0]!.status).toBe('DRAFT')
  })

  it('refuses, by row, an Amount that is not its statements’ Net Pay', () => {
    const plan = planPayroll([batch({ Amount: '4000.00' })], pair())
    expect(plan.refusals).toEqual([
      "SB-000474: Amount 400000 is not the sum of its statements' Net Pay (400001)",
    ])
  })

  it('refuses a statement whose Net Pay is not the export’s own arithmetic', () => {
    const rows = pair()
    rows[0]!['Net Pay'] = '3583.78'
    const plan = planPayroll([batch({ Amount: '4000.02' })], rows)
    expect(plan.refusals).toEqual([
      'ST-006001: Net Pay 358378 is not Earnings − Deductions + Other pays + Reimbursements − Advances (358377)',
    ])
  })

  it('refuses an authority Zebra does not know, and a statement whose batch is missing', () => {
    const plan = planPayroll(
      [batch({ 'Pay company': 'NEW CARRIER LLC' })],
      [
        ...pair().map((s) => ({ ...s, 'MC Number': 'NEW CARRIER LLC' })),
        statement({
          'Batch number': 'SB-000999',
          'Settlement number': 'ST-006003',
        }),
      ],
    )
    expect(plan.refusals).toContain(
      'SB-000474: authority "NEW CARRIER LLC" is not one Zebra knows',
    )
    expect(plan.refusals).toContain(
      'SB-000999: 1 statement(s) name a batch the batches export does not have',
    )
  })

  it('refuses a missing column by name rather than reading blanks', () => {
    const rows = pair().map(({ Earnings: _dropped, ...rest }) => rest)
    expect(planPayroll([batch()], rows).refusals).toEqual([
      'statements export: missing column(s) Earnings',
    ])
  })

  it('parses a period as two midnights, never through new Date(text)', () => {
    expect(parsePeriod('Aug 24, 2025 - Aug 24, 2025')).toEqual({
      start: new Date('2025-08-24T00:00:00.000Z'),
      end: new Date('2025-08-24T00:00:00.000Z'),
    })
    expect(parsePeriod('Nov 21, 2026 - Nov 15, 2026')).toBeNull()
  })
})

describe('payee → driver', () => {
  const driver = (
    id: string,
    firstName: string,
    lastName: string,
    externalId: string | null = null,
  ): RosterDriver => ({ id, firstName, lastName, externalId })
  const drivers = [
    driver('d-1', 'Test', 'Payee One', '1001'),
    driver('d-2', 'Test', 'Payee Two'),
    driver('d-3', 'Yusuf', 'Sultonzoda'),
    driver('d-4', 'Same', 'Name'),
    driver('d-5', 'Same', 'Name'),
  ]
  const idsByName = new Map([['test payee one', new Set(['1001'])]])
  const match = (payee: string, aliases: Record<string, string> = {}) =>
    matchPayee(payee, { aliases, datatruckIdsByName: idsByName, drivers })

  it('through the Datatruck ID first, then the name, then the owner’s alias', () => {
    expect(match('TEST PAYEE ONE')).toEqual({
      kind: 'datatruck_id',
      driverId: 'd-1',
    })
    expect(match('test  payee two')).toEqual({ kind: 'name', driverId: 'd-2' })
    expect(match('SULTONZODI YUSUF', { 'SULTONZODI YUSUF': 'd-3' })).toEqual({
      kind: 'alias',
      driverId: 'd-3',
    })
  })

  it('two drivers with one name is refused, never picked', () => {
    expect(match('SAME NAME')).toMatchObject({ kind: 'ambiguous' })
    // In either order: "NAME SAME" is still the same two drivers.
    expect(match('NAME SAME')).toMatchObject({ kind: 'ambiguous' })
  })

  it('a driver entered by hand matches the export’s last-name-first payee, exactly', () => {
    // The export prints the surname first; the roster stores first + last.
    expect(match('SULTONZODA YUSUF')).toEqual({ kind: 'name', driverId: 'd-3' })
    expect(match('  yusuf   SULTONZODA ')).toEqual({
      kind: 'name',
      driverId: 'd-3',
    })
    // EXACT: one letter off is not a match, whichever order.
    expect(match('SULTONZODI YUSUF').kind).toBe('unmatched')
    // Last + first is the surname whole: "PAYEE TWO TEST" is d-2, but a
    // shuffle of the words is neither order and matches nobody.
    expect(match('PAYEE TWO TEST')).toEqual({ kind: 'name', driverId: 'd-2' })
    expect(match('TWO PAYEE TEST').kind).toBe('unmatched')
  })

  it('an unmatched payee carries the closest names, word order ignored', () => {
    const result = match('SULTONZODI YUSUF')
    expect(result.kind).toBe('unmatched')
    if (result.kind !== 'unmatched') return
    expect(result.closest[0]!.driver.id).toBe('d-3')
    expect(closestDrivers('SULTONZODI YUSUF', drivers, 2)).toHaveLength(2)
  })

  it('an alias naming a driver that is not here is no match at all', () => {
    expect(match('SULTONZODI YUSUF', { 'SULTONZODI YUSUF': 'gone' }).kind).toBe(
      'unmatched',
    )
  })
})

describe('an unmatched payee becomes a driver (owner ruling 2026-12-01)', () => {
  it('named as Datatruck prints it: the first word, then the rest', () => {
    expect(splitPayeeName('DIANA GRANADOS ALVARADO')).toEqual({
      firstName: 'DIANA',
      lastName: 'GRANADOS ALVARADO',
    })
    expect(splitPayeeName('  Marlon   Krishtian ')).toEqual({
      firstName: 'Marlon',
      lastName: 'Krishtian',
    })
  })

  it('under the authority of the payee’s latest statement, with the count', () => {
    const plan = planPayroll(
      [
        batch(),
        batch({
          'Batch ID': 'SB-000480',
          'Pay company': 'RAM Haulage LLC',
          Period: 'Nov 15, 2026 - Nov 21, 2026',
          Settlements: '1',
          Amount: '3583.77',
        }),
      ],
      [
        ...pair(),
        statement({
          'Batch number': 'SB-000480',
          'Settlement number': 'ST-006090',
          'MC Number': 'RAM Haulage LLC',
          Period: 'Nov 15, 2026 - Nov 21, 2026',
        }),
      ],
    )
    expect(plan.refusals).toEqual([])
    expect(driverToCreate('TEST PAYEE ONE', plan.batches)).toEqual({
      payee: 'TEST PAYEE ONE',
      firstName: 'TEST',
      lastName: 'PAYEE ONE',
      authority: 'RAM Haulage',
      statements: 2,
    })
  })
})

describe('authority → company', () => {
  const companies = [
    { id: 'c-dol', name: 'DOLPHINS TRANSPORT INC' },
    { id: 'c-ram', name: 'RAM Haulage' },
    { id: 'c-mid', name: 'MIDWEST GLOBAL LOGISTICS LLC' },
  ]

  it('matches the renamed legal names, one company each', () => {
    expect(resolveAuthority('Dolphins Transport', companies)).toMatchObject({
      id: 'c-dol',
    })
    expect(resolveAuthority('RAM Haulage', companies)).toMatchObject({
      id: 'c-ram',
    })
    expect(
      resolveAuthority('Midwest Global Logistics LLC', companies),
    ).toMatchObject({ id: 'c-mid' })
  })

  it('two companies with one key is refused and both are named; none is NO COMPANY', () => {
    expect(
      resolveAuthority('Dolphins Transport', [
        ...companies,
        { id: 'x', name: 'Dolphin Transport, LLC' },
      ]),
    ).toEqual({
      candidates: ['DOLPHINS TRANSPORT INC', 'Dolphin Transport, LLC'],
    })
    expect(
      resolveAuthority('American Soldier Transport LLC', companies),
    ).toEqual({ candidates: [] })
  })
})

describe('the rules that live outside the plan', () => {
  it('the carry-over floor’s fallback counts no imported batch', () => {
    expect(readFileSync('src/lib/payroll-cutover.ts', 'utf8')).toContain(
      'AND x."importedFrom" IS NULL',
    )
  })

  it('migration 78 guards both rows and all five child tables', () => {
    const sql = readFileSync(
      'prisma/migrations/20261201120000_migration_78/migration.sql',
      'utf8',
    )
    for (const table of ['Settlement', 'SettlementBatch']) {
      expect(sql).toContain(
        `ON "${table}"\n  FOR EACH ROW EXECUTE FUNCTION zebra_refuse_imported_change()`,
      )
    }
    for (const table of [
      'SettlementLine',
      'SettlementLoadLine',
      'SettlementDeductionLine',
      'SettlementCharge',
      'SettlementBatchExclusion',
    ]) {
      expect(sql).toContain(
        `ON "${table}"\n  FOR EACH ROW EXECUTE FUNCTION zebra_refuse_child_of_imported()`,
      )
    }
  })

  it('the importer is on the production fence, and refuses an unknown argument', () => {
    expect(readFileSync('tests/prod-url-guard.test.ts', 'utf8')).toContain(
      "'import-datatruck-payroll.ts'",
    )
    expect(
      readFileSync('scripts/import-datatruck-payroll.ts', 'utf8'),
    ).toContain('Unknown argument(s)')
  })
})
