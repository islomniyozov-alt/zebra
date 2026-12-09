import { deriveBatchStatus, type StatementVote } from '@/lib/batch-status'
import { nameKey } from '@/lib/name-key'
import type { SettlementBatchStatus } from '@/generated/prisma/client'
import { AUTHORITY_BY_MC } from './drivers'
import { datatruckCents, parseDatatruckMoment } from './loads'

// ---------------------------------------------------------------------------
// DATATRUCK'S PAYROLL HISTORY, AS A PLAN (TMS §6.2.10 part 9, owner's ruling
// 2026-12-01; PAYROLL-IMPORT-BRIEF.md). Pure: the two exports in, the rows to
// write and every refusal out, by name. `scripts/import-datatruck-payroll.ts`
// is the shell that reads the files and the database and writes.
//
// HISTORY, NOT ARITHMETIC. Nothing here computes a figure the export did not
// print. The one sum it takes is the reconciliation, statement Net Pay
// against batch Amount, and that sum is a CHECK: it refuses on a mismatch and
// writes nothing it computed.
//
// THE RULINGS (brief §8, accepted as written):
//   R1 `posted` → APPROVED ("Posted"), the batch derived to FINAL. No row is
//      Paid: the export never says paid.
//   R2 a batch still `partial_posted` in Datatruck is skipped by name (post
//      it there and re-export); a statement in an `unposted` batch comes
//      across Unposted (DRAFT), history like the rest.
//   R5 a batch with no statements in the export is skipped by name.
//   R6 numbers kept verbatim; the series continue past the highest.
// ---------------------------------------------------------------------------

const BATCH_COLUMNS = [
  'Batch ID',
  'Post status',
  'Created by',
  'Created date',
  'Check date',
  'Period',
  'Settlements',
  'Amount',
  'Pay company',
  'Notes',
] as const

const STATEMENT_COLUMNS = [
  'Payee',
  'Batch number',
  'Settlement date',
  'Period',
  'Settlement number',
  'MC Number',
  'Status',
  'Trips',
  'Total pay',
  'Total gross',
  'Earnings',
  'Deductions',
  'Other pays',
  'Reimbursements',
  'Advances',
  'Net Pay',
  'Trucks',
] as const

export interface PlannedStatement {
  settlementNumber: string
  payee: string
  authority: string
  status: 'APPROVED' | 'DRAFT'
  periodStart: Date
  periodEnd: Date
  settlementDate: Date
  tripCount: number
  totalPayCents: number
  grossCents: number
  earningsCents: number
  deductionsCents: number
  otherPayCents: number
  reimbursementsCents: number
  advancesCents: number
  netCents: number
  unitNumber: string | null
}

export interface PlannedBatch {
  batchNumber: string
  authority: string
  status: SettlementBatchStatus
  periodStart: Date
  periodEnd: Date
  createdDate: Date
  checkDate: Date
  createdBy: string
  notes: string | null
  amountCents: number
  statements: PlannedStatement[]
}

export interface SkippedBatch {
  batchNumber: string
  authority: string
  period: string
  amountCents: number
  reason: 'no_statements' | 'partial_posted'
}

export interface PayrollPlan {
  batches: PlannedBatch[]
  skipped: SkippedBatch[]
  /** Every reason the export cannot be imported as it stands, by row. */
  refusals: string[]
  /** Net Pay over the planned statements, and Amount over the planned batches. */
  statementNetCents: number
  batchAmountCents: number
  /** The day after the last planned week, midnight UTC. Null with no batches. */
  cutover: Date | null
  highestBatchNumber: number
  highestStatementNumber: number
}

const DAY = 86_400_000

/** `Nov 15, 2026 - Nov 21, 2026` as two midnights, or null. */
export function parsePeriod(raw: string): { start: Date; end: Date } | null {
  const parts = raw.split(' - ')
  if (parts.length !== 2) return null
  const start = parseDatatruckMoment(parts[0]!)
  const end = parseDatatruckMoment(parts[1]!)
  if (!start || !end || end.getTime() < start.getTime()) return null
  return { start, end }
}

/** `SB-000476` → 476, `ST-006080` → 6080; null for any other shape. */
export function seriesValue(prefix: 'SB-' | 'ST-', raw: string): number | null {
  const match = new RegExp(`^${prefix}(\\d{6})$`).exec(raw)
  return match ? Number(match[1]) : null
}

function missingColumns(
  records: readonly Record<string, string>[],
  columns: readonly string[],
): string[] {
  const first = records[0]
  if (!first) return [...columns]
  return columns.filter((column) => !(column in first))
}

/**
 * The plan. `batches` and `statements` are `asRecords` of the two exports.
 */
export function planPayroll(
  batchRecords: readonly Record<string, string>[],
  statementRecords: readonly Record<string, string>[],
): PayrollPlan {
  const refusals: string[] = []
  const plan: PayrollPlan = {
    batches: [],
    skipped: [],
    refusals,
    statementNetCents: 0,
    batchAmountCents: 0,
    cutover: null,
    highestBatchNumber: 0,
    highestStatementNumber: 0,
  }

  const missingB = missingColumns(batchRecords, BATCH_COLUMNS)
  const missingS = missingColumns(statementRecords, STATEMENT_COLUMNS)
  if (missingB.length > 0) {
    refusals.push(`batches export: missing column(s) ${missingB.join(', ')}`)
  }
  if (missingS.length > 0) {
    refusals.push(`statements export: missing column(s) ${missingS.join(', ')}`)
  }
  if (refusals.length > 0) return plan

  const cents = (where: string, column: string, raw: string): number => {
    try {
      return datatruckCents(raw)
    } catch {
      refusals.push(
        `${where}: ${column} is not an amount: ${JSON.stringify(raw)}`,
      )
      return 0
    }
  }
  const day = (where: string, column: string, raw: string): Date => {
    const at = parseDatatruckMoment(raw)
    if (!at)
      refusals.push(`${where}: ${column} is not a date: ${JSON.stringify(raw)}`)
    return at ?? new Date(0)
  }
  const authorityOf = (where: string, raw: string): string => {
    const name = AUTHORITY_BY_MC[raw]
    if (!name)
      refusals.push(
        `${where}: authority ${JSON.stringify(raw)} is not one Zebra knows`,
      )
    return name ?? raw
  }

  // ── STATEMENTS, GROUPED BY BATCH ──────────────────────────────────────
  const byBatch = new Map<string, PlannedStatement[]>()
  const seenStatements = new Set<string>()
  for (const row of statementRecords) {
    const number = row['Settlement number']!
    const where = number || `statement row for ${row['Payee']}`
    if (seriesValue('ST-', number) === null) {
      refusals.push(`${where}: settlement number is not ST-NNNNNN`)
    }
    if (seenStatements.has(number)) refusals.push(`${where}: appears twice`)
    seenStatements.add(number)

    const status = row['Status']
    if (status !== 'posted' && status !== 'unposted') {
      refusals.push(
        `${where}: status ${JSON.stringify(status)} is not posted or unposted`,
      )
    }
    const period = parsePeriod(row['Period']!)
    if (!period)
      refusals.push(
        `${where}: period ${JSON.stringify(row['Period'])} does not parse`,
      )
    const trips = Number(row['Trips'])
    if (!Number.isInteger(trips) || trips < 0) {
      refusals.push(
        `${where}: Trips ${JSON.stringify(row['Trips'])} is not a count`,
      )
    }

    const statement: PlannedStatement = {
      settlementNumber: number,
      payee: row['Payee']!.trim(),
      authority: authorityOf(where, row['MC Number']!),
      status: status === 'posted' ? 'APPROVED' : 'DRAFT',
      periodStart: period?.start ?? new Date(0),
      periodEnd: period?.end ?? new Date(0),
      settlementDate: day(where, 'Settlement date', row['Settlement date']!),
      tripCount: Number.isInteger(trips) ? trips : 0,
      totalPayCents: cents(where, 'Total pay', row['Total pay']!),
      grossCents: cents(where, 'Total gross', row['Total gross']!),
      earningsCents: cents(where, 'Earnings', row['Earnings']!),
      deductionsCents: cents(where, 'Deductions', row['Deductions']!),
      otherPayCents: cents(where, 'Other pays', row['Other pays']!),
      reimbursementsCents: cents(
        where,
        'Reimbursements',
        row['Reimbursements']!,
      ),
      advancesCents: cents(where, 'Advances', row['Advances']!),
      netCents: cents(where, 'Net Pay', row['Net Pay']!),
      unitNumber: row['Trucks']!.trim() || null,
    }
    if (statement.payee === '') refusals.push(`${where}: no payee`)

    // THE EXPORT'S OWN ARITHMETIC, AS A CHECK. Held on all 3,101 rows of the
    // 2026-12-01 export. A row where it fails is a file somebody edited, or a
    // column Datatruck changed the meaning of, and it is refused, not fixed.
    const expected =
      statement.earningsCents -
      statement.deductionsCents +
      statement.otherPayCents +
      statement.reimbursementsCents -
      statement.advancesCents
    if (expected !== statement.netCents) {
      refusals.push(
        `${where}: Net Pay ${statement.netCents} is not Earnings − Deductions + Other pays + Reimbursements − Advances (${expected})`,
      )
    }

    const list = byBatch.get(row['Batch number']!) ?? []
    list.push(statement)
    byBatch.set(row['Batch number']!, list)
  }

  // ── BATCHES ──────────────────────────────────────────────────────────
  const seenBatches = new Set<string>()
  for (const row of batchRecords) {
    const number = row['Batch ID']!
    const where = number || 'a batch row'
    if (seriesValue('SB-', number) === null) {
      refusals.push(`${where}: batch id is not SB-NNNNNN`)
    }
    if (seenBatches.has(number)) refusals.push(`${where}: appears twice`)
    seenBatches.add(number)

    const authority = authorityOf(where, row['Pay company']!)
    const amountCents = cents(where, 'Amount', row['Amount']!)
    const statements = byBatch.get(number) ?? []
    const status = row['Post status']

    if (statements.length === 0) {
      plan.skipped.push({
        batchNumber: number,
        authority,
        period: row['Period']!,
        amountCents,
        reason: 'no_statements',
      })
      continue
    }
    if (status === 'partial_posted') {
      plan.skipped.push({
        batchNumber: number,
        authority,
        period: row['Period']!,
        amountCents,
        reason: 'partial_posted',
      })
      continue
    }
    if (status !== 'posted' && status !== 'unposted') {
      refusals.push(
        `${where}: post status ${JSON.stringify(status)} is not one this importer knows`,
      )
    }

    const period = parsePeriod(row['Period']!)
    if (!period)
      refusals.push(
        `${where}: period ${JSON.stringify(row['Period'])} does not parse`,
      )
    const declared = Number(row['Settlements'])
    if (declared !== statements.length) {
      refusals.push(
        `${where}: Settlements says ${row['Settlements']} but the export has ${statements.length}`,
      )
    }
    for (const statement of statements) {
      if (statement.authority !== authority) {
        refusals.push(
          `${statement.settlementNumber}: authority ${statement.authority} is not its batch's (${authority})`,
        )
      }
      if (
        period &&
        (statement.periodStart.getTime() !== period.start.getTime() ||
          statement.periodEnd.getTime() !== period.end.getTime())
      ) {
        refusals.push(
          `${statement.settlementNumber}: period is not its batch's`,
        )
      }
    }
    const net = statements.reduce(
      (sum, statement) => sum + statement.netCents,
      0,
    )
    if (net !== amountCents) {
      refusals.push(
        `${where}: Amount ${amountCents} is not the sum of its statements' Net Pay (${net})`,
      )
    }

    plan.batches.push({
      batchNumber: number,
      authority,
      status: deriveBatchStatus(statements.map((s): StatementVote => s.status)),
      periodStart: period?.start ?? new Date(0),
      periodEnd: period?.end ?? new Date(0),
      createdDate: day(where, 'Created date', row['Created date']!),
      checkDate: day(where, 'Check date', row['Check date']!),
      createdBy: row['Created by']!.trim(),
      notes: row['Notes']!.trim() || null,
      amountCents,
      statements,
    })
    byBatch.delete(number)
  }

  // A statement whose batch is skipped is skipped with it; one whose batch is
  // not in the batches export at all is an export that does not agree.
  const skippedNumbers = new Set(plan.skipped.map((s) => s.batchNumber))
  for (const [batchNumber, statements] of byBatch) {
    if (skippedNumbers.has(batchNumber)) continue
    refusals.push(
      `${batchNumber}: ${statements.length} statement(s) name a batch the batches export does not have`,
    )
  }

  plan.batchAmountCents = plan.batches.reduce(
    (sum, b) => sum + b.amountCents,
    0,
  )
  plan.statementNetCents = plan.batches.reduce(
    (sum, b) => sum + b.statements.reduce((s, x) => s + x.netCents, 0),
    0,
  )
  const lastEnd = Math.max(0, ...plan.batches.map((b) => b.periodEnd.getTime()))
  plan.cutover = plan.batches.length > 0 ? new Date(lastEnd + DAY) : null
  plan.highestBatchNumber = Math.max(
    0,
    ...plan.batches.map((b) => seriesValue('SB-', b.batchNumber) ?? 0),
  )
  plan.highestStatementNumber = Math.max(
    0,
    ...plan.batches.flatMap((b) =>
      b.statements.map((s) => seriesValue('ST-', s.settlementNumber) ?? 0),
    ),
  )
  return plan
}

// ---------------------------------------------------------------------------
// PAYEE → DRIVER. The statements export carries no driver ID, only `Payee`.
//
//   1. an alias the owner wrote (corpus file, never committed) — his word wins;
//   2. the payee's nameKey → the Datatruck Driver ID(s) the driver exports
//      give that name → the Zebra driver whose `externalId` is that ID;
//   3. the payee's nameKey → a Zebra driver's own name, first + last OR
//      last + first (hired after the September exports, entered by hand).
//      The export prints "SULTONZODA YUSUF"; the owner types "Yusuf
//      Sultonzoda" (owner's instruction 2026-12-09: match by name as well as
//      by Datatruck ID, exact and case-insensitive).
//
// EXACT KEYS ONLY, as every importer here (name-key.ts): the same words,
// whitespace and case aside, in either of the two orders — never a near
// spelling. Two candidates is a
// refusal by name, never a pick. The closest names are SUGGESTIONS for the
// owner to read, printed beside an unmatched payee and never used to match.
// ---------------------------------------------------------------------------

export interface RosterDriver {
  id: string
  firstName: string
  lastName: string
  externalId: string | null
}

export type PayeeMatch =
  | { kind: 'alias' | 'datatruck_id' | 'name'; driverId: string }
  | { kind: 'ambiguous'; candidates: RosterDriver[] }
  | { kind: 'unmatched'; closest: { driver: RosterDriver; score: number }[] }

const fullName = (d: RosterDriver) => `${d.firstName} ${d.lastName}`
const reversedName = (d: RosterDriver) => `${d.lastName} ${d.firstName}`

export function matchPayee(
  payee: string,
  input: {
    aliases: Readonly<Record<string, string>>
    datatruckIdsByName: ReadonlyMap<string, ReadonlySet<string>>
    drivers: readonly RosterDriver[]
  },
): PayeeMatch {
  const alias = input.aliases[payee]
  if (alias && input.drivers.some((d) => d.id === alias)) {
    return { kind: 'alias', driverId: alias }
  }

  const key = nameKey(payee)
  const ids = input.datatruckIdsByName.get(key)
  if (ids && ids.size > 0) {
    const byId = input.drivers.filter(
      (d) => d.externalId !== null && ids.has(d.externalId),
    )
    if (byId.length === 1)
      return { kind: 'datatruck_id', driverId: byId[0]!.id }
    if (byId.length > 1) return { kind: 'ambiguous', candidates: byId }
  }

  const byName = input.drivers.filter(
    (d) => nameKey(fullName(d)) === key || nameKey(reversedName(d)) === key,
  )
  if (byName.length === 1) return { kind: 'name', driverId: byName[0]!.id }
  if (byName.length > 1) return { kind: 'ambiguous', candidates: byName }

  return { kind: 'unmatched', closest: closestDrivers(payee, input.drivers, 3) }
}

const bigrams = (text: string): string[] => {
  const s = ` ${text} `
  const out: string[] = []
  for (let i = 0; i < s.length - 1; i += 1) out.push(s.slice(i, i + 2))
  return out
}

/** Dice coefficient over character bigrams, 0..1. */
export function nameSimilarity(a: string, b: string): number {
  const x = bigrams(a)
  const y = bigrams(b)
  if (x.length === 0 || y.length === 0) return 0
  const counts = new Map<string, number>()
  for (const g of y) counts.set(g, (counts.get(g) ?? 0) + 1)
  let shared = 0
  for (const g of x) {
    const n = counts.get(g) ?? 0
    if (n > 0) {
      shared += 1
      counts.set(g, n - 1)
    }
  }
  return (2 * shared) / (x.length + y.length)
}

/**
 * The drivers whose names read most like the payee — word order ignored,
 * because the export prints "SULTONZODI YUSUF" where a roster may say
 * "Yusuf Sultonzoda".
 */
export function closestDrivers(
  payee: string,
  drivers: readonly RosterDriver[],
  limit: number,
): { driver: RosterDriver; score: number }[] {
  const sorted = (text: string) => nameKey(text).split(' ').sort().join(' ')
  const target = nameKey(payee)
  const targetSorted = sorted(payee)
  return drivers
    .map((driver) => {
      const name = fullName(driver)
      return {
        driver,
        score: Math.max(
          nameSimilarity(target, nameKey(name)),
          nameSimilarity(targetSorted, sorted(name)),
        ),
      }
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        fullName(a.driver).localeCompare(fullName(b.driver)),
    )
    .slice(0, limit)
}

/** Datatruck Driver IDs by name key, from the driver exports' records. */
export function datatruckIdsByName(
  driverRecords: readonly Record<string, string>[],
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  for (const row of driverRecords) {
    const id = (row['Driver ID'] ?? '').trim()
    if (!id) continue
    const key = nameKey(`${row['First name'] ?? ''} ${row['Last name'] ?? ''}`)
    const set = out.get(key) ?? new Set<string>()
    set.add(id)
    out.set(key, set)
  }
  return out
}

// ---------------------------------------------------------------------------
// AUTHORITY → COMPANY. `AUTHORITY_BY_MC` names the carrier as the September
// seeds created it ("Dolphins Transport"); Zebra's companies have since been
// renamed to their legal names ("DOLPHINS TRANSPORT INC"). So the match is on
// a key that ignores case, punctuation, a trailing INC / LLC and a plural s —
// and it must find EXACTLY ONE company, or it refuses and names them. The
// preview prints every pairing for the owner to read.
// ---------------------------------------------------------------------------

/** "DOLPHINS TRANSPORT INC" and "Dolphin Transport inc" → "dolphin transport". */
export function authorityKey(name: string): string {
  const words = nameKey(name).replace(/[.,]/g, ' ').split(' ').filter(Boolean)
  while (
    words.length > 1 &&
    ['inc', 'llc', 'co', 'corp'].includes(words.at(-1)!)
  ) {
    words.pop()
  }
  return words
    .map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w))
    .join(' ')
}

export function resolveAuthority(
  authority: string,
  companies: readonly { id: string; name: string }[],
): { id: string; name: string } | { candidates: string[] } {
  const key = authorityKey(authority)
  const found = companies.filter((c) => authorityKey(c.name) === key)
  return found.length === 1
    ? found[0]!
    : { candidates: found.map((c) => c.name) }
}

// ---------------------------------------------------------------------------
// AN UNMATCHED PAYEE BECOMES A DRIVER (owner's ruling 2026-12-01, after the
// brief): Inactive, under the authority of the payee's latest statement,
// named as Datatruck prints it, with the note below and no pay rule — unless
// the owner maps the payee in the alias file first. Two candidates is still a
// refusal: that payee is somebody already here, and which one is his call.
// ---------------------------------------------------------------------------

export const CREATED_FROM_IMPORT_NOTE = 'Created from Datatruck payroll import'

export interface DriverToCreate {
  payee: string
  firstName: string
  lastName: string
  /** The plan's authority name, resolved to a Company by the shell. */
  authority: string
  statements: number
}

/** "DIANA GRANADOS ALVARADO" → first word, then the rest, as printed. */
export function splitPayeeName(payee: string): {
  firstName: string
  lastName: string
} {
  const words = payee.trim().split(/\s+/)
  return { firstName: words[0] ?? '', lastName: words.slice(1).join(' ') }
}

export function driverToCreate(
  payee: string,
  batches: readonly PlannedBatch[],
): DriverToCreate {
  let latest: { authority: string; end: number } | null = null
  let statements = 0
  for (const batch of batches) {
    for (const s of batch.statements) {
      if (s.payee !== payee) continue
      statements += 1
      if (!latest || s.periodEnd.getTime() > latest.end) {
        latest = { authority: s.authority, end: s.periodEnd.getTime() }
      }
    }
  }
  return {
    payee,
    ...splitPayeeName(payee),
    authority: latest?.authority ?? '',
    statements,
  }
}
