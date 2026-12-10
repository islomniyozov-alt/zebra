import { neonConfig } from '@neondatabase/serverless'
import { existsSync, readFileSync } from 'node:fs'
import { createPrismaClient } from '@/lib/db'
import { asRecords, readXlsx } from '@/lib/datatruck/xlsx'
import {
  CREATED_FROM_IMPORT_NOTE,
  datatruckIdsByName,
  driverToCreate,
  matchPayee,
  planPayroll,
  resolveAuthority,
  type PayeeMatch,
  type PlannedBatch,
  type RosterDriver,
} from '@/lib/datatruck/payroll'
import { formatCents } from '@/lib/money'
import { savePayrollCutover } from '@/lib/payroll-cutover'
import { BATCH_SERIES, STATEMENT_SERIES } from '@/lib/settlement-number'
import { assertTenancy } from './datatruck-tenancy'
import { describeError, readChunked, readRetrying } from './neon-read-retry'

// ---------------------------------------------------------------------------
// DATATRUCK'S PAYROLL HISTORY INTO ZEBRA (TMS §6.2.10 part 9, owner's ruling
// 2026-12-01; PAYROLL-IMPORT-BRIEF.md). The rule is `src/lib/datatruck/
// payroll.ts`; this is the shell around it.
//
//   npx tsx --env-file=.env scripts/import-datatruck-payroll.ts                     dev, preview
//   npx tsx --env-file=.env scripts/import-datatruck-payroll.ts --write --org <id>  dev, write
//   npx tsx --env-file=.env scripts/import-datatruck-payroll.ts --production        production, preview
//   npx tsx --env-file=.env scripts/import-datatruck-payroll.ts --production --payees  the payee list only
//   npx tsx --env-file=.env scripts/import-datatruck-payroll.ts --production --write --org cmsbsc82y0000nsvsa6yffuyh
//
// THE OWNER'S NUMBERS AS A GATE (2026-12-09): `--expect-batches N`,
// `--expect-statements N` and `--require-matched` make a count that differs,
// or any payee that would be CREATED, an open item — so the preview says
// READY only on exactly those numbers with every payee matched, and `--write`
// with the same flags refuses otherwise:
//
//   ... --production --expect-batches 269 --expect-statements 3101 --require-matched
//
// Credentials come from `.env` through `--env-file`; never source it in a shell.
//
// PREVIEW BY DEFAULT, AND THE PREVIEW SAYS EVERYTHING BY NAME: the
// organization, each authority and its Company, every payee and how it
// matched, every unmatched payee with the three closest driver names, the
// batches skipped and why, what is already in Zebra, the counters, the
// cutover, any live batch the history overlaps, and the reconciliation.
//
// `--write` IS A SECOND DECISION AND REFUSES ON ANYTHING OPEN: a refusal from
// the plan, an unmatched or ambiguous payee, an authority with no Company, a
// live batch overlapping a week of history, a number already used by a row
// Zebra made, or an imported row whose figures differ from the export.
//
// AN UNMATCHED PAYEE IS CREATED (owner's ruling 2026-12-01): an Inactive
// driver under the authority of the payee's latest statement, named as
// Datatruck prints it, noted "Created from Datatruck payroll import", with no
// pay rule. The preview lists every one under WILL CREATE with the closest
// existing drivers. To use an existing driver instead, the owner maps the
// payee in `corpus/datatruck/payroll-payee-aliases.json`
// (`{"PAYEE AS EXPORTED": "<driver id>"}`, never committed). An ambiguous
// payee is still refused until mapped.
//
// `--org` IS STATED, NOT DISCOVERED. Dev's organization has production's name
// and slug, so a write names the id it means and the script refuses any other.
// For production that id is also checked against the one the owner stated.
//
// IDEMPOTENT. A batch or statement already imported with the same figures is
// skipped, so a run that dies half way is re-run with the same command. Each
// batch is one transaction with its statements; there are no third-party
// calls, so nothing is held across one.
//
// THE CONNECTION IS THE OWNER'S, as every seed's (`datatruck-tenancy.ts`):
// row-level security is not watching, so every write names its organization
// and `assertTenancy` stands in for the policy. Migration 78's triggers still
// fire for the owner, so nothing written here can be edited afterwards.
// ---------------------------------------------------------------------------

neonConfig.webSocketConstructor ??= WebSocket
neonConfig.poolQueryViaFetch = false

const args = process.argv.slice(2)
const WRITE = args.includes('--write')
const PRODUCTION = args.includes('--production')
const ORG_ARG = (() => {
  const at = args.indexOf('--org')
  return at >= 0 ? (args[at + 1] ?? '') : null
})()
// THE PAYEE LIST ALONE. Reads Company and Driver and nothing migration 78
// added, so it runs on a database that does not have migration 78 yet. The
// owner maps the payees from it before the migration and the write.
const PAYEES_ONLY = args.includes('--payees')
const REQUIRE_MATCHED = args.includes('--require-matched')
const countArg = (
  flag: string,
): { raw: string | null; value: number | null } => {
  const at = args.indexOf(flag)
  if (at < 0) return { raw: null, value: null }
  const raw = args[at + 1] ?? ''
  if (!/^\d+$/.test(raw)) {
    console.error(
      `${flag} takes a whole number, not "${raw}". Nothing was read.`,
    )
    process.exit(2)
  }
  return { raw, value: Number(raw) }
}
const EXPECT_BATCHES = countArg('--expect-batches')
const EXPECT_STATEMENTS = countArg('--expect-statements')
const KNOWN = new Set([
  '--write',
  '--production',
  '--payees',
  '--org',
  ORG_ARG ?? '',
  '--require-matched',
  '--expect-batches',
  EXPECT_BATCHES.raw ?? '',
  '--expect-statements',
  EXPECT_STATEMENTS.raw ?? '',
])
const unknown = args.filter((a) => !KNOWN.has(a))
if (unknown.length > 0) {
  console.error(`Unknown argument(s): ${unknown.join(' ')}. Nothing was read.`)
  process.exit(2)
}
if (PAYEES_ONLY && WRITE) {
  console.error(
    '--payees reads only; it does not take --write. Nothing was read.',
  )
  process.exit(2)
}

const BATCH_EXPORT = 'corpus/datatruck/payroll_batches_2026_12_01_13_25_29.xlsx'
const STATEMENT_EXPORT =
  'corpus/datatruck/driver-settlements_2026_12_01_13_28_30.xlsx'
const DRIVER_EXPORTS = [
  'corpus/datatruck/drivers_2026_09_07_10_11_36.xlsx',
  'corpus/datatruck/drivers_2026_09_09_07_36_17.xlsx',
  'corpus/datatruck/all-drivers_2026_09_09_07_56_22.xlsx',
]
const ALIAS_FILE = 'corpus/datatruck/payroll-payee-aliases.json'

const ORGANIZATION_SLUG = 'zebra'
/**
 * Keys per IN (…) on the big existence reads; see neon-read-retry.ts. 200
 * died on every attempt from Islom's network (dev, 2026-12-10); 25 and 50 both
 * read clean, so 25 keeps the frame at half of what was seen to pass.
 */
const READ_CHUNK = 25
/** Stated by the owner who ran the migration ritual, not discovered here. */
const PRODUCTION_ORGANIZATION_ID = 'cmsbsc82y0000nsvsa6yffuyh'

function target() {
  const url = PRODUCTION
    ? process.env.PROD_DIRECT_DATABASE_URL
    : process.env.DIRECT_DATABASE_URL
  if (!url) {
    throw new Error(
      PRODUCTION
        ? 'PROD_DIRECT_DATABASE_URL is not set.'
        : 'DIRECT_DATABASE_URL is not set.',
    )
  }
  return {
    url,
    label: PRODUCTION ? 'PRODUCTION' : 'DEV',
    host: new URL(url).hostname,
    expectOrganizationId: PRODUCTION ? PRODUCTION_ORGANIZATION_ID : null,
  }
}

const heading = (text: string) => {
  console.log(`\n${text}`)
  console.log('─'.repeat(Math.max(text.length, 62)))
}
const day = (at: Date) => at.toISOString().slice(0, 10)
const money = (cents: number) => formatCents(cents, 'en-US')

async function records(path: string): Promise<Record<string, string>[]> {
  return asRecords(await readXlsx(new Uint8Array(readFileSync(path))))
}

/** The figures an imported statement must still carry, for idempotency. */
const statementFigures = (s: {
  grossCents: number
  earningsCents: number
  deductionsCents: number
  otherPayCents: number
  reimbursementsCents: number
  advancesCents: number
  netCents: number
}) =>
  [
    s.grossCents,
    s.earningsCents,
    s.deductionsCents,
    s.otherPayCents,
    s.reimbursementsCents,
    s.advancesCents,
    s.netCents,
  ].join('/')

async function main(): Promise<void> {
  const [batchRecords, statementRecords] = await Promise.all([
    records(BATCH_EXPORT),
    records(STATEMENT_EXPORT),
  ])
  const driverRecords = (await Promise.all(DRIVER_EXPORTS.map(records))).flat()
  const aliases: Record<string, string> = existsSync(ALIAS_FILE)
    ? (JSON.parse(readFileSync(ALIAS_FILE, 'utf8')) as Record<string, string>)
    : {}

  console.log(`batches     ${BATCH_EXPORT} (${batchRecords.length} rows)`)
  console.log(
    `statements  ${STATEMENT_EXPORT} (${statementRecords.length} rows)`,
  )
  console.log(
    `drivers     ${DRIVER_EXPORTS.length} exports, ${driverRecords.length} rows`,
  )
  console.log(
    `aliases     ${existsSync(ALIAS_FILE) ? `${ALIAS_FILE} (${Object.keys(aliases).length})` : 'none'}`,
  )
  console.log(
    `mode        ${WRITE ? 'WRITE' : PAYEES_ONLY ? 'payees only' : 'preview only'}`,
  )

  const plan = planPayroll(batchRecords, statementRecords)
  const where = target()
  const db = createPrismaClient(where.url)
  const open: string[] = [...plan.refusals]

  try {
    const tenancy = await readRetrying('tenancy', () =>
      assertTenancy(db, {
        label: where.label,
        host: where.host,
        slug: ORGANIZATION_SLUG,
        expectOrganizationId: where.expectOrganizationId,
      }),
    )
    const organizationId = tenancy.organizationId

    // ── AUTHORITIES ─────────────────────────────────────────────────────
    heading('AUTHORITIES')
    // Keyed by the plan's authority name; every later lookup goes through it.
    const companyByName = new Map<string, string>()
    const authorities = [
      ...new Set(plan.batches.map((b) => b.authority)),
    ].sort()
    for (const name of authorities) {
      const resolved = resolveAuthority(name, tenancy.companies)
      const count = plan.batches.filter((b) => b.authority === name).length
      if ('id' in resolved) {
        companyByName.set(name, resolved.id)
        console.log(
          `  ${name.padEnd(32)} → ${resolved.name}  ${resolved.id}  (${count} batches)`,
        )
      } else {
        console.log(
          `  ${name.padEnd(32)} → ${resolved.candidates.length === 0 ? 'NO COMPANY' : `AMBIGUOUS: ${resolved.candidates.join(', ')}`}  (${count} batches)`,
        )
        open.push(
          `authority ${name} matches ${resolved.candidates.length} companies here`,
        )
      }
    }

    // ── PAYEES ──────────────────────────────────────────────────────────
    const drivers: RosterDriver[] = await readRetrying('drivers', () =>
      db.driver.findMany({
        where: { organizationId },
        select: { id: true, firstName: true, lastName: true, externalId: true },
      }),
    )
    const idsByName = datatruckIdsByName(driverRecords)
    const statementsByPayee = new Map<string, number>()
    for (const b of plan.batches) {
      for (const s of b.statements) {
        statementsByPayee.set(
          s.payee,
          (statementsByPayee.get(s.payee) ?? 0) + 1,
        )
      }
    }
    const matches = new Map<string, PayeeMatch>()
    for (const payee of statementsByPayee.keys()) {
      matches.set(
        payee,
        matchPayee(payee, { aliases, datatruckIdsByName: idsByName, drivers }),
      )
    }
    const tally = {
      alias: 0,
      datatruck_id: 0,
      name: 0,
      ambiguous: 0,
      unmatched: 0,
    }
    for (const m of matches.values()) tally[m.kind] += 1
    heading(`PAYEES — ${matches.size} (against ${drivers.length} drivers here)`)
    console.log(`  by alias           ${tally.alias}`)
    console.log(`  by Datatruck ID    ${tally.datatruck_id}`)
    console.log(`  by name            ${tally.name}`)
    console.log(`  ambiguous          ${tally.ambiguous}`)
    console.log(`  unmatched          ${tally.unmatched}`)
    const byPayee = (a: [string, PayeeMatch], b: [string, PayeeMatch]) =>
      a[0].localeCompare(b[0])
    // AMBIGUOUS IS STILL A REFUSAL: that payee is somebody already here.
    const ambiguous = [...matches]
      .filter(([, m]) => m.kind === 'ambiguous')
      .sort(byPayee)
    if (ambiguous.length > 0) {
      heading('AMBIGUOUS — MAP BEFORE --write')
      for (const [payee, m] of ambiguous) {
        if (m.kind !== 'ambiguous') continue
        console.log(`  ${payee}`)
        for (const d of m.candidates) {
          console.log(
            `      ${d.firstName} ${d.lastName}  ${d.id}  dt=${d.externalId ?? '-'}`,
          )
        }
        open.push(`payee ${payee} matches ${m.candidates.length} drivers`)
      }
    }
    // UNMATCHED IS CREATED (owner's ruling 2026-12-01): Inactive, under the
    // authority of the latest statement, no pay rule — unless mapped first.
    const toCreate = [...matches]
      .filter(([, m]) => m.kind === 'unmatched')
      .sort(byPayee)
      .map(([payee, m]) => ({
        ...driverToCreate(payee, plan.batches),
        closest: m.kind === 'unmatched' ? m.closest : [],
      }))
    if (toCreate.length > 0) {
      heading(
        `WILL CREATE — ${toCreate.length} Inactive driver(s), no pay rule (map in ${ALIAS_FILE} instead to use an existing one)`,
      )
      for (const c of toCreate) {
        const company = companyByName.get(c.authority)
        console.log(
          `  ${c.firstName} | ${c.lastName}   under ${c.authority}  (${c.statements} statement${c.statements === 1 ? '' : 's'})`,
        )
        for (const near of c.closest) {
          console.log(
            `      closest ${near.score.toFixed(2)}  ${near.driver.firstName} ${near.driver.lastName}  ${near.driver.id}`,
          )
        }
        if (!company)
          open.push(`payee ${c.payee}: authority ${c.authority} has no Company`)
        // 0 UNMATCHED REQUIRED: the owner added the missing drivers by hand,
        // so a payee still left to create is a driver this run cannot find.
        if (REQUIRE_MATCHED)
          open.push(`payee ${c.payee} is unmatched (--require-matched)`)
      }
    }
    if (PAYEES_ONLY) {
      heading(
        ambiguous.length === 0
          ? `${toCreate.length} TO CREATE, NONE AMBIGUOUS.`
          : `${ambiguous.length} AMBIGUOUS PAYEE(S) TO MAP (${ALIAS_FILE}); ${toCreate.length} TO CREATE.`,
      )
      return
    }

    // ── SKIPPED BY RULING ─────────────────────────────────────────────
    heading(`SKIPPED — ${plan.skipped.length} batch(es)`)
    for (const s of plan.skipped) {
      const why =
        s.reason === 'no_statements'
          ? 'no statements in the export (R5)'
          : 'still part-posted in Datatruck; post it and re-export (R2)'
      console.log(
        `  ${s.batchNumber}  ${s.authority}  ${s.period}  ${money(s.amountCents)}  — ${why}`,
      )
    }

    // ── ALREADY IN ZEBRA ─────────────────────────────────────────────
    const batchNumbers = plan.batches.map((b) => b.batchNumber)
    const statementNumbers = plan.batches.flatMap((b) =>
      b.statements.map((s) => s.settlementNumber),
    )
    // IN CHUNKS, ONE AFTER ANOTHER (scripts/neon-read-retry.ts): ~3,000
    // numbers in one IN (…), two reads in parallel, was where the preview
    // died from Islom's PC on a bare ErrorEvent, 2026-12-10.
    const existingBatches = await readChunked(
      'existing batches',
      batchNumbers,
      READ_CHUNK,
      (slice) =>
        db.settlementBatch.findMany({
          where: { organizationId, batchNumber: { in: slice } },
          select: { batchNumber: true, importedFrom: true },
        }),
    )
    const existingStatements = await readChunked(
      'existing statements',
      statementNumbers,
      READ_CHUNK,
      (slice) =>
        db.settlement.findMany({
          where: { organizationId, settlementNumber: { in: slice } },
          select: {
            settlementNumber: true,
            importedFrom: true,
            grossCents: true,
            earningsCents: true,
            deductionsCents: true,
            otherPayCents: true,
            reimbursementsCents: true,
            advancesCents: true,
            netCents: true,
          },
        }),
    )
    const importedBatches = new Set<string>()
    for (const b of existingBatches) {
      if (b.importedFrom) importedBatches.add(b.batchNumber!)
      else open.push(`${b.batchNumber} already exists as a batch Zebra made`)
    }
    const planned = new Map(
      plan.batches.flatMap((b) =>
        b.statements.map((s) => [s.settlementNumber, s] as const),
      ),
    )
    for (const s of existingStatements) {
      if (!s.importedFrom) {
        open.push(
          `${s.settlementNumber} already exists as a statement Zebra made`,
        )
      } else if (
        statementFigures(s) !==
        statementFigures(planned.get(s.settlementNumber)!)
      ) {
        open.push(`${s.settlementNumber} was imported with different figures`)
      }
    }
    heading('ALREADY IN ZEBRA')
    console.log(
      `  batches     ${existingBatches.length} of ${batchNumbers.length} (${importedBatches.size} imported)`,
    )
    console.log(
      `  statements  ${existingStatements.length} of ${statementNumbers.length}`,
    )

    // ── LIVE BATCHES THE HISTORY OVERLAPS ─────────────────────────────
    const live = await readRetrying('live batches', () =>
      db.settlementBatch.findMany({
        where: { organizationId, importedFrom: null, deletedAt: null },
        select: {
          batchNumber: true,
          companyId: true,
          periodStart: true,
          periodEnd: true,
        },
      }),
    )
    const overlaps: string[] = []
    for (const b of plan.batches) {
      const companyId = companyByName.get(b.authority)
      for (const l of live) {
        const sameScope = l.companyId === null || l.companyId === companyId
        if (
          sameScope &&
          l.periodStart <= b.periodEnd &&
          l.periodEnd >= b.periodStart
        ) {
          overlaps.push(
            `${b.batchNumber} (${day(b.periodStart)}..${day(b.periodEnd)}) overlaps live ${l.batchNumber ?? 'draft'} (${day(l.periodStart)}..${day(l.periodEnd)})`,
          )
        }
      }
    }
    heading(`LIVE ZEBRA BATCHES OVERLAPPING THE HISTORY — ${overlaps.length}`)
    for (const o of overlaps) console.log(`  ${o}`)
    open.push(...overlaps.map((o) => `overlap: ${o}`))

    // ── COUNTERS AND CUTOVER ─────────────────────────────────────────
    const counters = await readRetrying('series counters', () =>
      db.seriesCounter.findMany({
        where: {
          organizationId,
          key: { in: [BATCH_SERIES, STATEMENT_SERIES] },
        },
        select: { key: true, value: true },
      }),
    )
    const organization = await readRetrying('organization', () =>
      db.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { payrollCutoverDate: true },
      }),
    )
    const counter = (key: string) =>
      counters.find((c) => c.key === key)?.value ?? 0
    heading('SERIES AND CUTOVER')
    console.log(
      `  ${BATCH_SERIES.padEnd(22)} ${counter(BATCH_SERIES)} → ${Math.max(counter(BATCH_SERIES), plan.highestBatchNumber)}`,
    )
    console.log(
      `  ${STATEMENT_SERIES.padEnd(22)} ${counter(STATEMENT_SERIES)} → ${Math.max(counter(STATEMENT_SERIES), plan.highestStatementNumber)}`,
    )
    console.log(
      `  payroll cutover        ${organization.payrollCutoverDate ? day(organization.payrollCutoverDate) : '(default)'} → ${plan.cutover ? day(plan.cutover) : '(none)'}`,
    )

    // ── RECONCILIATION ──────────────────────────────────────────────
    const statements = plan.batches.reduce((n, b) => n + b.statements.length, 0)
    heading('RECONCILIATION')
    console.log(`  batches to import       ${plan.batches.length}`)
    console.log(`  statements to import    ${statements}`)
    console.log(`  sum of statement Net    ${money(plan.statementNetCents)}`)
    console.log(`  sum of batch Amount     ${money(plan.batchAmountCents)}`)
    if (plan.statementNetCents !== plan.batchAmountCents) {
      open.push('statement Net Pay does not sum to batch Amount')
    }
    if (
      EXPECT_BATCHES.value !== null &&
      plan.batches.length !== EXPECT_BATCHES.value
    ) {
      open.push(
        `${plan.batches.length} batches to import, ${EXPECT_BATCHES.value} expected (--expect-batches)`,
      )
    }
    if (
      EXPECT_STATEMENTS.value !== null &&
      statements !== EXPECT_STATEMENTS.value
    ) {
      open.push(
        `${statements} statements to import, ${EXPECT_STATEMENTS.value} expected (--expect-statements)`,
      )
    }

    if (open.length > 0) {
      heading(
        `OPEN — ${open.length}. ${WRITE ? 'NOTHING WAS WRITTEN.' : '--write would refuse.'}`,
      )
      for (const o of open.slice(0, 60)) console.log(`  ${o}`)
      if (open.length > 60) console.log(`  … and ${open.length - 60} more`)
      process.exitCode = WRITE ? 1 : 0
      return
    }

    if (!WRITE) {
      heading(
        'READY. Re-run with --write --org <the id above> once it is agreed.',
      )
      return
    }
    if (ORG_ARG !== organizationId) {
      throw new Error(
        `--write names organization ${JSON.stringify(ORG_ARG)} but this target is ${organizationId}. Nothing was written.`,
      )
    }

    // ── WRITE ────────────────────────────────────────────────────────
    heading('WRITING')
    // The drivers first, in one transaction, so a batch never names a payee
    // that has no row yet. A re-run finds them by name and creates none.
    const created = new Map<string, string>()
    if (toCreate.length > 0) {
      await db.$transaction(async (tx) => {
        for (const c of toCreate) {
          const row = await tx.driver.create({
            data: {
              organizationId,
              companyId: companyByName.get(c.authority)!,
              firstName: c.firstName,
              lastName: c.lastName,
              status: 'INACTIVE',
              notes: CREATED_FROM_IMPORT_NOTE,
            },
            select: { id: true },
          })
          created.set(c.payee, row.id)
        }
      })
      console.log(`  created ${created.size} Inactive driver(s)`)
    }
    const driverOf = (payee: string) => {
      const fresh = created.get(payee)
      if (fresh) return fresh
      const m = matches.get(payee)!
      if (m.kind === 'ambiguous' || m.kind === 'unmatched')
        throw new Error(`unreachable: ${payee}`)
      return m.driverId
    }
    let wroteBatches = 0
    let wroteStatements = 0
    for (const batch of plan.batches) {
      if (importedBatches.has(batch.batchNumber)) continue
      await writeBatch(
        db,
        organizationId,
        companyByName.get(batch.authority)!,
        batch,
        driverOf,
      )
      wroteBatches += 1
      wroteStatements += batch.statements.length
      if (wroteBatches % 25 === 0) console.log(`  ${wroteBatches} batches…`)
    }
    await db.$transaction(async (tx) => {
      for (const [key, value] of [
        [BATCH_SERIES, plan.highestBatchNumber],
        [STATEMENT_SERIES, plan.highestStatementNumber],
      ] as const) {
        await tx.$executeRaw`
          INSERT INTO "SeriesCounter" ("id", "organizationId", "key", "value", "updatedAt")
          VALUES (gen_random_uuid()::text, ${organizationId}, ${key}, ${value}, now())
          ON CONFLICT ("organizationId", "key")
            DO UPDATE SET value = GREATEST("SeriesCounter".value, ${value}), "updatedAt" = now()`
      }
      if (plan.cutover) {
        const saved = await savePayrollCutover(
          tx,
          organizationId,
          day(plan.cutover),
        )
        if (!saved.ok) throw new Error(`cutover refused: ${saved.reason}`)
      }
    })
    console.log(
      `  wrote ${wroteBatches} batches and ${wroteStatements} statements; counters raised; cutover ${plan.cutover ? day(plan.cutover) : 'unchanged'}.`,
    )
  } finally {
    await db.$disconnect()
  }
}

async function writeBatch(
  db: ReturnType<typeof createPrismaClient>,
  organizationId: string,
  companyId: string,
  batch: PlannedBatch,
  driverOf: (payee: string) => string,
): Promise<void> {
  const notes = [`Created in Datatruck by ${batch.createdBy}`, batch.notes]
    .filter(Boolean)
    .join('\n')
  await db.$transaction(async (tx) => {
    const created = await tx.settlementBatch.create({
      data: {
        organizationId,
        companyId,
        batchNumber: batch.batchNumber,
        periodStart: batch.periodStart,
        periodEnd: batch.periodEnd,
        statementDate: batch.createdDate,
        checkDate: batch.checkDate,
        status: batch.status,
        finalizedAt: batch.status === 'FINAL' ? batch.createdDate : null,
        notes,
        importedFrom: 'DATATRUCK',
      },
      select: { id: true },
    })
    await tx.settlement.createMany({
      data: batch.statements.map((s) => ({
        organizationId,
        companyId,
        batchId: created.id,
        settlementNumber: s.settlementNumber,
        driverId: driverOf(s.payee),
        periodStart: s.periodStart,
        periodEnd: s.periodEnd,
        status: s.status,
        approvedAt: s.status === 'APPROVED' ? s.settlementDate : null,
        grossCents: s.grossCents,
        earningsCents: s.earningsCents,
        deductionsCents: s.deductionsCents,
        otherPayCents: s.otherPayCents,
        reimbursementsCents: s.reimbursementsCents,
        advancesCents: s.advancesCents,
        netCents: s.netCents,
        unitNumber: s.unitNumber,
        importedFrom: 'DATATRUCK' as const,
        importedTotalPayCents: s.totalPayCents,
        importedTripCount: s.tripCount,
      })),
    })
  })
}

main().catch((error: unknown) => {
  // In words, always: a bare ErrorEvent printed as an object said nothing.
  console.error(describeError(error))
  process.exit(1)
})
