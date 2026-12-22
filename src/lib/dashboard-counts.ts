import { Prisma } from '@/generated/prisma/client'
import { CLOSED_RECORD_SQL } from '@/lib/closed-record'
import { agingSumsSql } from '@/lib/factoring'
import { asNumber } from '@/lib/sql-json'
import {
  dqfChecklist,
  dqfIncompleteCount,
  dqfRoster,
  type DqfRosterRow,
  isQualifiable,
} from '@/lib/dqf'

/** Plain transaction client, as the other reporting modules declare it. */
type TxClient = Prisma.TransactionClient

// ---------------------------------------------------------------------------
// THE NEEDS-YOU COUNTS, IN ONE STATEMENT.
//
// Owner's ruling, 2026-10-01, ruling 3. Each row was its own `count` — nine
// round trips to us-east-2 on the first screen of the day, serialised by Prisma
// on the transaction's single connection however they were written. Phase 5 §7
// flag 31 is the history: this screen once expired a transaction in production
// at 6034ms and showed an owner a 500.
//
// ── EIGHT OF THE NINE. COMPLIANCE KEEPS ITS OWN, AND HERE IS WHY ─────────
//
// The ruling says nine. It is eight, and that is a flag rather than an
// oversight.
//
// `complianceCount` does not run a count. It calls `complianceQueue`, which
// BUILDS ROWS — reading each authority's own `complianceWarnDays` to decide
// the horizon, and folding in the carrier-level policies a truck INHERITS
// rather than holds. Reproducing that in SQL would be a second expression of
// the compliance horizon, over DOT data, to save one round trip. Flag 88 is
// about exactly that trade and the answer there was a test; here the safer
// answer is not to make the copy.
//
// So the page is not the ruling's six, and the extra statements are compliance.
// Reported rather than quietly rounded down.
//
// THIS COMMENT USED TO SAY "4 + 1 + 1 + 1 = SEVEN" AND SEVEN WAS NEVER TRUE.
// `complianceCount` does not run one statement either — `complianceQueue`
// builds its rows out of THREE reads, so `actionQueue` is four and the page was
// NINE the day this said seven. The seven was arithmetic over the reads as
// written, which is the baseline-you-supplied failure AGENTS.md names; part
// 3's budget was then derived from it. `scripts/measure-dashboard-page.ts`
// asks the driver instead, and the answer at w13 on dev was FOURTEEN across six
// concurrent transactions for a money role and NINE for a dispatcher, the
// largest of them four. Phase 5 §7 flag 43.
//
// SIXTEEN AND ELEVEN SINCE 2026-10-07, measured the same way: the 30/60/90
// horizons left this statement for `complianceHorizons` (queue item 20 (8)),
// which is the Needs-you queue read once at 90 days and costs its two
// statements in a seventh transaction. Two statements bought one definition;
// the alternative was the panel counting what the row drops.
//
// ── ONE STATEMENT, AND THE LOAD TABLE SCANNED ONCE ──────────────────────
//
// Five of the eight are Load predicates, so they are `COUNT(*) FILTER` over a
// single scan rather than five scans. The other three are scalar subqueries in
// the same SELECT — still one statement, still one round trip.
//
// ── THE SQL IS A SECOND EXPRESSION AND THE TEST IS THE MITIGATION ───────
//
// The ruling asks that each filter be "the same predicate function its screen
// uses". IT CANNOT LITERALLY BE: the screens hold Prisma `where` objects and
// this holds SQL. Two expressions of one rule is flag 88, and the mitigation is
// the one `by-company.ts` already uses — `tests/integration/dashboard.test.ts`
// runs BOTH over the same seeded rows and requires the same number, ONE CASE
// PER ROW, NAMED. A filter that drifts from its predicate fails by the row's
// own name rather than as a total that is quietly short.
// ---------------------------------------------------------------------------

/** The eight rows this statement answers for. `compliance` is not among them. */
export const COUNTED_ROWS = [
  'podMissing',
  'noRate',
  'readyToInvoice',
  'unassignedFinished',
  'unassigned',
  'overdue',
  'unapplied',
  'draftSettlements',
] as const

export type CountedRow = (typeof COUNTED_ROWS)[number]

export interface NeedsYouCounts {
  counts: Record<CountedRow, number>
  /**
   * The two rows whose point is an amount, summed from the same scan that
   * counted them — so the figure and the number beside it cannot disagree.
   */
  amounts: { unassignedFinished: number; unapplied: number }
}

/**
 * Closed history, as SQL. The billing axis, not an `externalId` — owner's
 * ruling 1, and `billing-status.ts` argues it: a load legitimately reopened
 * stops being closed and starts counting again, which a row's origin can never
 * express.
 *
 * ONE FRAGMENT, spread into every Load filter below, exactly as
 * `NOT_CLOSED_HISTORY` is spread into every Prisma predicate.
 */
const NOT_CLOSED = Prisma.sql`l."billingStatus" <> 'CLOSED_IN_DATATRUCK'`

/** Alive and not cancelled. The floor under every Load row. */
const LIVE = Prisma.sql`l."deletedAt" IS NULL AND l."isCancelled" = false`

/**
 * Every Needs-you count except compliance, in one statement.
 *
 * `companyIds` empty means EVERY AUTHORITY — the same meaning
 * `companyScopeFilter` gives an empty scope, and it must be, because the two
 * are compared row for row in the suite. An empty array rendered as
 * `= ANY('{}')` would match nothing and silently empty the whole queue for an
 * unscoped owner, which is the one failure here that looks like good news.
 */
export async function needsYouCounts(
  tx: TxClient,
  companyIds: readonly string[],
  now: Date = new Date(),
): Promise<NeedsYouCounts> {
  const rows = await tx.$queryRaw<NeedsYouRow[]>(needsYouSql(companyIds, now))
  const row = rows[0]
  if (!row) {
    throw new Error('needsYouCounts: no row from a single-row SELECT.')
  }
  return needsYouFrom(row)
}

/** The Needs-you row's one row, from either transport (sql-json.ts). */
export interface NeedsYouRow {
  pod_missing: bigint | number
  no_rate: bigint | number
  ready_to_invoice: bigint | number
  unassigned_finished: bigint | number
  unassigned_finished_cents: bigint | number
  unassigned: bigint | number
  overdue: bigint | number
  unapplied: bigint | number
  unapplied_cents: bigint | number
  draft_settlements: bigint | number
}

export function needsYouFrom(row: NeedsYouRow): NeedsYouCounts {
  return {
    counts: {
      podMissing: asNumber(row.pod_missing),
      noRate: asNumber(row.no_rate),
      readyToInvoice: asNumber(row.ready_to_invoice),
      unassignedFinished: asNumber(row.unassigned_finished),
      unassigned: asNumber(row.unassigned),
      overdue: asNumber(row.overdue),
      unapplied: asNumber(row.unapplied),
      draftSettlements: asNumber(row.draft_settlements),
    },
    amounts: {
      unassignedFinished: asNumber(row.unassigned_finished_cents),
      unapplied: asNumber(row.unapplied_cents),
    },
  }
}

/**
 * The Needs-you counts' SQL — ONE TEXT, two readers (§6.1.1 v10.97):
 * `needsYouCounts` sends it on its own, the one-row statement names it.
 */
export function needsYouSql(
  companyIds: readonly string[],
  now: Date = new Date(),
): Prisma.Sql {
  const scoped = companyIds.length > 0
  const loadScope = scoped
    ? Prisma.sql`AND l."companyId" = ANY(${[...companyIds]})`
    : Prisma.empty
  const invoiceScope = scoped
    ? Prisma.sql`AND i."companyId" = ANY(${[...companyIds]})`
    : Prisma.empty
  const paymentScope = scoped
    ? Prisma.sql`AND p."companyId" = ANY(${[...companyIds]})`
    : Prisma.empty
  const settlementScope = scoped
    ? Prisma.sql`AND s."companyId" = ANY(${[...companyIds]})`
    : Prisma.empty

  // READY TO INVOICE, as `readyToInvoiceWhere` asks it: POD in, a rate on it,
  // not direct-settled, and on NO live invoice line. `invoiceLines: { none }`
  // is the honest test — `billingStatus` is a cache of it and caches drift —
  // so this is NOT EXISTS over InvoiceLine rather than a status read.
  const notInvoiced = Prisma.sql`
    NOT EXISTS (
      SELECT 1 FROM "InvoiceLine" il WHERE il."loadId" = l."id"
    )
  `

  return Prisma.sql`
    SELECT
      -- ── FIVE LOAD ROWS, ONE SCAN ────────────────────────────────────
      (SELECT COUNT(*) FILTER (
         WHERE ${NOT_CLOSED} AND l."operationalStatus" = 'DELIVERED'
       )::bigint
       FROM "Load" l WHERE ${LIVE} ${loadScope}) AS pod_missing,

      (SELECT COUNT(*) FILTER (
         WHERE ${NOT_CLOSED}
           AND l."operationalStatus" = 'POD_RECEIVED'
           AND l."totalRevenueCents" <= 0
       )::bigint
       FROM "Load" l WHERE ${LIVE} ${loadScope}) AS no_rate,

      (SELECT COUNT(*) FILTER (
         WHERE ${NOT_CLOSED}
           AND l."operationalStatus" = 'POD_RECEIVED'
           AND l."totalRevenueCents" > 0
           AND l."directSettled" = false
           AND ${notInvoiced}
       )::bigint
       FROM "Load" l WHERE ${LIVE} ${loadScope}) AS ready_to_invoice,

      -- FINISHED AND ATTACHED TO NOBODY. Either half missing is the alarm.
      (SELECT COUNT(*) FILTER (
         WHERE ${NOT_CLOSED}
           AND l."operationalStatus" = 'POD_RECEIVED'
           AND l."totalRevenueCents" > 0
           AND (l."driverId" IS NULL OR l."truckId" IS NULL)
           AND NOT ${CLOSED_RECORD_SQL}
       )::bigint
       FROM "Load" l WHERE ${LIVE} ${loadScope}) AS unassigned_finished,

      -- THE SAME FILTER, SUMMED. One expression of the predicate, two
      -- aggregates over it, so the count and the amount cannot disagree.
      (SELECT COALESCE(SUM(l."totalRevenueCents") FILTER (
         WHERE ${NOT_CLOSED}
           AND l."operationalStatus" = 'POD_RECEIVED'
           AND l."totalRevenueCents" > 0
           AND (l."driverId" IS NULL OR l."truckId" IS NULL)
           AND NOT ${CLOSED_RECORD_SQL}
       ), 0)::bigint
       FROM "Load" l WHERE ${LIVE} ${loadScope}) AS unassigned_finished_cents,

      (SELECT COUNT(*) FILTER (
         WHERE ${NOT_CLOSED}
           AND l."operationalStatus" IN ('AVAILABLE', 'BOOKED')
           AND (l."driverId" IS NULL OR l."truckId" IS NULL)
       )::bigint
       FROM "Load" l WHERE ${LIVE} ${loadScope}) AS unassigned,

      -- ── AND THE THREE THAT ARE NOT LOADS ────────────────────────────
      (SELECT COUNT(*)::bigint FROM "Invoice" i
       WHERE i."deletedAt" IS NULL
         AND i."isFactored" = false
         AND i."balanceCents" > 0
         AND i."status" NOT IN ('DRAFT', 'VOID', 'WRITTEN_OFF')
         AND i."dueDate" < ${now}
         ${invoiceScope}) AS overdue,

      (SELECT COUNT(*)::bigint FROM "Payment" p
       WHERE p."deletedAt" IS NULL AND p."unappliedCents" > 0
         ${paymentScope}) AS unapplied,

      (SELECT COALESCE(SUM(p."unappliedCents"), 0)::bigint FROM "Payment" p
       WHERE p."deletedAt" IS NULL AND p."unappliedCents" > 0
         ${paymentScope}) AS unapplied_cents,

      (SELECT COUNT(*)::bigint FROM "Settlement" s
       WHERE s."deletedAt" IS NULL AND s."status" = 'DRAFT'
         ${settlementScope}) AS draft_settlements
  `
}

// ---------------------------------------------------------------------------
// THE THREE PANELS' SCALAR FIGURES, IN THE SAME ONE STATEMENT.
//
// Dashboard part 3. The budget is ten statements for the page and the page was
// MEASURED at nine before this — `complianceCount` is three, not the one I had
// reported — so there was room for one new statement, not three.
//
// Everything here is a COUNT or a SUM, which means it is a scalar subquery, and
// scalar subqueries cost nothing extra in a SELECT that already has eight of
// them. Only "top drivers" returns rows, so only that needs a statement of its
// own.
//
// ── WHAT IS DELIBERATELY NOT HERE ────────────────────────────────────────
//
// THE NEEDS-YOU COMPLIANCE ROW. It asks each authority's own
// `complianceWarnDays` through `complianceQueue`, which builds rows. Folding it
// in would mean re-expressing a DOT horizon in SQL to save a round trip, which
// the owner ruled against on 2026-10-01 and which §6.1.1 records.
//
// AND THE 30/60/90 FIGURES, SINCE 2026-10-07. They lived here as three
// COUNT(*) subqueries over every live ComplianceItem, on the argument that
// three fixed horizons were "a different question". They were the same
// question with the subject rule missing: production read 54 on the row and
// 96 on the panel, the 42 being sold trucks' lapsed registrations and
// renewed-then-superseded records the queue drops. The figures are now
// `complianceHorizons` in compliance.ts — the queue read once at 90 days and
// bucketed — which is the 2026-10-01 ruling honoured the other way round: the
// SQL is removed rather than taught the subject rule. Queue item 20 (8).
//
// THE DQF DONUT. `dqfFactsForDrivers` is two statements and the checklist rule
// lives in `dqf.ts`; the same argument applies and it keeps its own reader.
// ---------------------------------------------------------------------------

export interface PanelFigures {
  fleet: {
    trucksPaired: number
    trucksIdle: number
    driversPaired: number
    driversIdle: number
    movingNow: number
  }
  /**
   * Receivables aging. Invoiced, unpaid, NON-FACTORED only.
   *
   * NULL FOR A ROLE WITHOUT `load.financials`, and null because the subqueries
   * were not in the SELECT — §6.1.1's ruling is that Cash's query does not run,
   * not that its answer is discarded.
   */
  aging: {
    d0_30: number
    d31_60: number
    d61_90: number
    d90plus: number
  } | null
  /** Settlement pipeline for the window, by batch status. Null as `aging`. */
  pipeline: {
    draftCents: number
    finalCents: number
    paidCents: number
  } | null
}

/**
 * Every scalar figure the three panels need, in one statement.
 *
 * `companyIds` empty means EVERY AUTHORITY, the same meaning
 * `companyScopeFilter` gives an empty scope. An empty array rendered as
 * `= ANY('{}')` would match nothing and empty all three panels at once, which
 * is the failure here that looks like good news.
 *
 * ── THE WINDOW APPLIES TO THE PIPELINE AND TO NOTHING ELSE ───────────────
 *
 * A settlement belongs to a period, so "draft / final / paid for this window"
 * is a real question. The fleet is a fact about NOW — "moving now" cannot be
 * asked of last March — and an invoice ages against today whatever window the
 * picker shows. Scoping those to the period would answer a question nobody
 * asked and leave the panels empty on a short window.
 */
export async function panelFigures(
  tx: TxClient,
  companyIds: readonly string[],
  period: { from: Date; to: Date },
  now: Date = new Date(),
  options: { cash: boolean } = { cash: true },
): Promise<PanelFigures> {
  const rows = await tx.$queryRaw<PanelRow[]>(
    panelSql(companyIds, period, now, options),
  )
  const row = rows[0]
  if (!row) {
    throw new Error('panelFigures: no row from a single-row SELECT.')
  }
  return panelFrom(row, options)
}

/** The panels' one row, from either transport (sql-json.ts). */
export interface PanelRow {
  trucks_paired: bigint | number
  trucks_idle: bigint | number
  drivers_paired: bigint | number
  drivers_idle: bigint | number
  moving_now: bigint | number
  d0_30?: bigint | number
  d31_60?: bigint | number
  d61_90?: bigint | number
  d90plus?: bigint | number
  draft_cents?: bigint | number
  final_cents?: bigint | number
  paid_cents?: bigint | number
}

export function panelFrom(
  row: PanelRow,
  options: { cash: boolean },
): PanelFigures {
  return {
    fleet: {
      trucksPaired: asNumber(row.trucks_paired),
      trucksIdle: asNumber(row.trucks_idle),
      driversPaired: asNumber(row.drivers_paired),
      driversIdle: asNumber(row.drivers_idle),
      movingNow: asNumber(row.moving_now),
    },
    aging: options.cash
      ? {
          d0_30: asNumber(row.d0_30),
          d31_60: asNumber(row.d31_60),
          d61_90: asNumber(row.d61_90),
          d90plus: asNumber(row.d90plus),
        }
      : null,
    pipeline: options.cash
      ? {
          draftCents: asNumber(row.draft_cents),
          finalCents: asNumber(row.final_cents),
          paidCents: asNumber(row.paid_cents),
        }
      : null,
  }
}

/** The panels' SQL — ONE TEXT, two readers (§6.1.1 v10.97). */
export function panelSql(
  companyIds: readonly string[],
  period: { from: Date; to: Date },
  now: Date = new Date(),
  options: { cash: boolean } = { cash: true },
): Prisma.Sql {
  // ── THE CASH HALF IS A PROPERTY OF THE STATEMENT, NOT OF THE RESULT ────
  //
  // §6.1.1 makes Cash money-roles-only and the ruling is that its QUERY DOES
  // NOT RUN. Filtering the returned object would have run seven subqueries over
  // the carrier's receivables to throw the answer away, which satisfies the
  // letter and not the rule.
  //
  // Fleet and compliance are not money and stay in the SELECT for everybody, so
  // a dispatcher still gets both panels in ONE round trip. The alternative —
  // two statements, one per audience — spends an extra round trip on every
  // money role to save one on a dispatcher.
  //
  // `cashColumns` below is where that happens.
  const scoped = companyIds.length > 0
  const ids = [...companyIds]
  const sc = (alias: string) =>
    scoped
      ? Prisma.sql`AND ${Prisma.raw(`"${alias}"."companyId"`)} = ANY(${ids})`
      : Prisma.empty

  // A DRIVER WHO STILL WORKS HERE, and not a referral payee. Owner's ruling
  // 2026-09-24: a commission carried as a Driver row would inflate "how many
  // drivers do we have", which is read for insurance and CSA exposure.
  const liveDriver = Prisma.sql`
    dr."deletedAt" IS NULL AND dr."status" <> 'INACTIVE' AND dr."kind" <> 'PAYEE'
  `

  // THE SEVEN CASH COLUMNS, AS ONE FRAGMENT. They END the SELECT list since
  // the compliance horizons left it (queue item 20 (8)), so they carry their
  // own LEADING comma and appear or vanish together — dropping them one at a
  // time would leave a dangling comma for the first role that cannot see
  // money, and a trailing comma would dangle for everybody.
  const cashColumns = options.cash
    ? Prisma.sql`,
      -- ── CASH: AGING, FROM THE SHARED FRAGMENT ───────────────────────
      --
      -- agingSumsSql lives in factoring.ts, four lines from
      -- agingBucketFor, which is the authority on where a bucket ends.
      -- (NO BACKTICKS: this is inside a tagged template. Third time in this
      -- file, and the header already warns about it twice.)
      -- This file carried its own copy for one day and the copy was OFF BY
      -- ONE: it compared a 30-day interval with >, which is
      -- daysPastDue < 30, so an invoice exactly thirty days past due was
      -- current on the invoices screen and 31-60 here. Flag 46.
      ${agingSumsSql(sc('i'), now)},

      -- ── CASH: THE SETTLEMENT PIPELINE FOR THE WINDOW ────────────────
      --
      -- NET PAY, by the status of the BATCH rather than of the settlement: the
      -- batch is what moves through draft, final and paid, and a settlement's
      -- own status does not carry "paid". Scoped to the period because a
      -- settlement belongs to one.
      (SELECT COALESCE(SUM(s."netCents"), 0)::bigint FROM "Settlement" s
       JOIN "SettlementBatch" b ON b."id" = s."batchId"
       WHERE s."deletedAt" IS NULL AND b."deletedAt" IS NULL
         AND b."status" = 'DRAFT'
         ${sc('s')}
         AND s."periodStart" >= ${period.from}
         AND s."periodStart" < ${period.to}) AS draft_cents,
      (SELECT COALESCE(SUM(s."netCents"), 0)::bigint FROM "Settlement" s
       JOIN "SettlementBatch" b ON b."id" = s."batchId"
       WHERE s."deletedAt" IS NULL AND b."deletedAt" IS NULL
         AND b."status" = 'FINAL'
         ${sc('s')}
         AND s."periodStart" >= ${period.from}
         AND s."periodStart" < ${period.to}) AS final_cents,
      (SELECT COALESCE(SUM(s."netCents"), 0)::bigint FROM "Settlement" s
       JOIN "SettlementBatch" b ON b."id" = s."batchId"
       WHERE s."deletedAt" IS NULL AND b."deletedAt" IS NULL
         AND b."status" = 'PAID'
         ${sc('s')}
         AND s."periodStart" >= ${period.from}
         AND s."periodStart" < ${period.to}) AS paid_cents
  `
    : Prisma.empty
  return Prisma.sql`
    SELECT
      -- ── FLEET: FIVE TILES, TWO SCANS ────────────────────────────────
      --
      -- A truck is paired when a LIVE DRIVER POINTS AT IT. The pairing lives on
      -- Driver.assignedTruckId and only there, so this is the only direction
      -- the schema can answer it from.
      --
      -- NO BACKTICKS IN THESE COMMENTS. This is inside a tagged template, so a
      -- backtick CLOSES IT — the same trap dashboard-kpis.ts documents, walked
      -- into a second time in a new file.
      (SELECT COUNT(*)::bigint FROM "Truck" t
       WHERE t."deletedAt" IS NULL AND t."status" <> 'SOLD'
         ${sc('t')}
         AND EXISTS (
           SELECT 1 FROM "Driver" dr
           WHERE dr."assignedTruckId" = t."id" AND ${liveDriver}
         )) AS trucks_paired,

      -- NOT EXISTS over the SAME filter, so a truck whose only driver has been
      -- retired counts as idle rather than as spoken for.
      (SELECT COUNT(*)::bigint FROM "Truck" t
       WHERE t."deletedAt" IS NULL AND t."status" <> 'SOLD'
         ${sc('t')}
         AND NOT EXISTS (
           SELECT 1 FROM "Driver" dr
           WHERE dr."assignedTruckId" = t."id" AND ${liveDriver}
         )) AS trucks_idle,

      (SELECT COUNT(*)::bigint FROM "Driver" dr
       WHERE ${liveDriver} ${sc('dr')}
         AND dr."assignedTruckId" IS NOT NULL) AS drivers_paired,

      (SELECT COUNT(*)::bigint FROM "Driver" dr
       WHERE ${liveDriver} ${sc('dr')}
         AND dr."assignedTruckId" IS NULL) AS drivers_idle,

      (SELECT COUNT(*)::bigint FROM "Load" l
       WHERE l."deletedAt" IS NULL AND l."isCancelled" = false
         AND l."billingStatus" <> 'CLOSED_IN_DATATRUCK'
         AND l."operationalStatus" IN ('DISPATCHED', 'IN_TRANSIT')
         ${sc('l')}) AS moving_now
      -- NO COMPLIANCE HERE. The 30/60/90 figures were three COUNT(*) over
      -- ComplianceItem at this spot until 2026-10-07; they are the Needs-you
      -- row's own reader now (complianceHorizons). See the header.
      ${cashColumns}
  `
}

export interface DriverGrossRow {
  driverId: string
  driverName: string
  grossCents: number
  loads: number
}

/**
 * Top drivers by gross for the window. THE ONE NEW STATEMENT.
 *
 * ── BOTH CREW SEATS ARE CREDITED, WHICH IS THE WHOLE POINT ───────────────
 *
 * §6.1.1 and the settlement engine: a team load pays two drivers, so it credits
 * two. This reads `SettlementLoadLine`, which already carries one row per
 * driver per load — the same table `driverPayByCompany` sums — so the crediting
 * falls out of the schema rather than being arranged here.
 *
 * AND THAT IS THE OPPOSITE OF HOW THE LOAD COUNT WORKS. One load, two drivers
 * paid, two drivers credited, and the per-driver `loads` figure therefore sums
 * to MORE than the window's load count. Reading the two side by side and
 * calling the difference a bug is the mistake this paragraph exists to prevent.
 *
 * FINAL AND PAID ONLY. A draft is recomputed on every refresh, so including it
 * would move a driver up the list because somebody opened a screen.
 */
export async function topDriversByGross(
  tx: TxClient,
  companyIds: readonly string[],
  period: { from: Date; to: Date },
  limit = 10,
): Promise<TopDrivers> {
  return topDriversFrom(
    await tx.$queryRaw<TopDriverRow[]>(topDriversSql(companyIds, period)),
    limit,
  )
}

export interface TopDrivers {
  top: DriverGrossRow[]
  restCount: number
  restCents: number
}

/** One driver's row, from either transport (sql-json.ts). */
export interface TopDriverRow {
  driver_id: string
  first_name: string
  last_name: string
  gross: bigint | number
  loads: bigint | number
}

/**
 * The rows, top and rest. ORDER RESTORED HERE: inside the one-row statement
 * the rows arrive through `json_agg`, which promises no order, so they are
 * sorted by gross as the query sorted them — ties broken by driver id, the
 * same tie the query would leave to chance.
 */
export function topDriversFrom(
  rows: readonly TopDriverRow[],
  limit = 10,
): TopDrivers {
  const all = rows
    .map((row) => ({
      driverId: row.driver_id,
      driverName: `${row.last_name}, ${row.first_name}`,
      grossCents: asNumber(row.gross),
      loads: asNumber(row.loads),
    }))
    .sort(
      (a, b) =>
        b.grossCents - a.grossCents || a.driverId.localeCompare(b.driverId),
    )
  const top = all.slice(0, limit)
  const rest = all.slice(limit)
  return {
    top,
    restCount: rest.length,
    restCents: rest.reduce((sum, row) => sum + row.grossCents, 0),
  }
}

/** Top drivers' SQL — ONE TEXT, two readers (§6.1.1 v10.97). */
export function topDriversSql(
  companyIds: readonly string[],
  period: { from: Date; to: Date },
): Prisma.Sql {
  const scoped = companyIds.length > 0
  const scope = scoped
    ? Prisma.sql`AND s."companyId" = ANY(${[...companyIds]})`
    : Prisma.empty

  return Prisma.sql`
    SELECT
      d."id" AS driver_id,
      d."firstName" AS first_name,
      d."lastName" AS last_name,
      -- GROSS IS THE FREIGHT, NOT THE PAY, and the schema is what settles it.
      --
      -- This summed line."amountCents" for one commit, which is the DRIVER'S
      -- pay for the line. Settlement.grossCents is documented as "what the
      -- percentage was taken OF" and earningsCents as the pay, so the engine
      -- already fixes what the word means on a driver's own statement — and
      -- §6.1.1 asks for "top drivers by gross". Summing pay under that heading
      -- would have put a second meaning for gross on a screen whose KPI strip
      -- uses the first one, eight inches above.
      --
      -- A TEAM LOAD THEREFORE CREDITS ITS FULL GROSS TO BOTH SEATS, so this
      -- column sums ABOVE the window's gross wherever teams ran. That is said
      -- on screen (the team note), because a reader subtracting one from the
      -- other and finding a gap is the predictable misreading.
      SUM(line."grossCents")::bigint AS gross,
      COUNT(DISTINCT line."loadId")::bigint AS loads
    FROM "SettlementLoadLine" line
    JOIN "Settlement" s ON s."id" = line."settlementId"
    JOIN "SettlementBatch" b ON b."id" = s."batchId"
    JOIN "Driver" d ON d."id" = line."driverId"
    WHERE b."status" IN ('FINAL', 'PAID')
      AND b."deletedAt" IS NULL
      AND s."deletedAt" IS NULL
      ${scope}
      AND s."periodStart" >= ${period.from}
      AND s."periodStart" < ${period.to}
    GROUP BY d."id", d."firstName", d."lastName"
    ORDER BY SUM(line."grossCents") DESC
  `
}

// ---------------------------------------------------------------------------
// THE DQF SPLIT: how many qualifiable drivers have a complete file.
//
// ── IT IS IN `lib` BECAUSE IT IS A RULE, AND IT COSTS THREE STATEMENTS ───
//
// This loop lived inline in the dashboard page for one commit, which put a
// compliance rule somewhere no test could reach it without standing up
// `withCurrentOrg` — AGENTS.md's domain-logic rule, and the reason it moved
// before anything else in part 3 was measured: the instrument that counts the
// page's statements would otherwise have had to re-express the rule to run it,
// and a second expression of a compliance rule is what flag 88 is about.
//
// THREE STATEMENTS, REPORTED RATHER THAN HIDDEN: a roster read, then
// `dqfFactsForDrivers`' two. The one-statement version would be the checklist
// rewritten in SQL, which the owner ruled against for the Needs-you compliance
// row on 2026-10-01 and which §6.1.1 records. So the authoritative reader is
// called and the cost is a number in the report.
//
// `isQualifiable` IS THE FILTER AND IT IS THE ONLY ONE. The Datatruck import
// brought terminated drivers and referral payees, and a roster figure counting
// them would be reporting on nobody — but the query says nothing about that,
// deliberately. See the note at the `where`: it said the same thing in SQL for
// one commit, and a guard that refused to fire is what found the duplication.
// ---------------------------------------------------------------------------

export interface DqfSplit {
  complete: number
  incomplete: number
}

export async function dqfSplit(
  tx: TxClient,
  companyIds: readonly string[],
  now: Date,
): Promise<DqfSplit> {
  // ONE STATEMENT (§6.1.1 v10.95): the roster WITH its facts, `dqfRoster`,
  // where this read the roster and then `dqfFactsForDrivers`' two. The
  // paragraph below still holds, word for word — the scope is the only
  // predicate in that statement too, and `isQualifiable` is applied here.
  //
  // ── NO PREDICATE IN IT BUT THE SCOPE. `isQualifiable` IS THE WHOLE RULE ──
  //
  // The roster query carried `deletedAt: null`, `status: { not: 'INACTIVE' }`
  // and `PERSON_DRIVER` for one commit, which are precisely the three things
  // `isQualifiable` refuses — the same rule written twice, once in SQL and
  // once in TypeScript, over DOT data.
  //
  // IT WAS FOUND BY A BREAK THAT WOULD NOT FIRE. Deleting the `isQualifiable`
  // filter below left the figure unchanged, because the query had already
  // removed everything it would have caught; deleting the query's clauses
  // left it unchanged for the mirror reason. Neither half was observably
  // load-bearing, so the test could not say which one did the work — flag
  // 88's shape exactly, and the guard is what exposed it.
  //
  // The duplication also had a live hazard: if `isQualifiable` ever admits
  // somebody these clauses exclude — an INACTIVE driver whose file still
  // matters at audit — the rows would be gone before the rule was asked.
  //
  // SO THE SCOPE IS THE ONLY FILTER, and the cost is reading the terminated
  // drivers and referral payees — and now their facts — before discarding
  // them: 108 extra rows on dev, against a figure read for DOT exposure.
  return dqfSplitFrom(await dqfRoster(tx, companyIds), now)
}

/** The ring's figure from the roster — the pure half both readers share. */
export function dqfSplitFrom(
  roster: readonly DqfRosterRow[],
  now: Date,
): DqfSplit {
  const qualifiable = roster.filter((driver) => isQualifiable(driver))
  const facts = new Map(roster.map((driver) => [driver.id, driver.facts]))

  let incomplete = 0
  for (const driver of qualifiable) {
    const entries = dqfChecklist(
      // A DRIVER WITH NO FACTS HAS NO FILE, which is a true statement and
      // counts as incomplete. The fallback carries the driver's OWN hire date
      // rather than null — `DqfFacts` requires it and the checklist dates
      // requirements from it, so a null would make an undated file look
      // timeless.
      facts.get(driver.id) ?? {
        hireDate: driver.hireDate,
        documents: [],
        compliance: [],
      },
      now,
    )
    if (dqfIncompleteCount(entries) > 0) incomplete++
  }

  return { complete: qualifiable.length - incomplete, incomplete }
}
