import { Prisma, type PayRuleType } from '@/generated/prisma/client'
import type { TxClient } from './tenancy'
import { percentOfCents } from './money'
import { asDate } from './sql-json'

// ---------------------------------------------------------------------------
// WHAT A DRIVER IS OWED FOR A LOAD (Phase 3 §5 step 6).
//
// FOUR CONCRETE RULES, and no fifth. The schema's `PayRuleType` carries a
// CUSTOM member with an `expression` column beside it — a sandboxed mini
// language for pay. That is refused here, in words, and the flag is recorded
// rather than silently resolved:
//
//   Paying a person by evaluating a string is a calculator nobody can review,
//   a parser nobody wrote, and an injection surface on the one table where the
//   output is somebody's wages. The four below cover every arrangement RAM and
//   Dolphins actually run. When a fifth is genuinely needed it should be a
//   fifth NAMED rule with its own arithmetic and its own test, not an
//   expression field.
//
// PERCENT_GROSS AND PERCENT_LINEHAUL ARE DIFFERENT CHOICES and the difference
// is real money. Gross includes the fuel surcharge and the accessorials;
// linehaul is the line rate alone. On a $2,450 + $380 load at 30% that is
// $849.00 against $735.00 — $114.00 a load, every load. A settlement screen
// that offers one "percentage" and picks a base for you is a screen that pays
// the wrong number quietly, so both are offered by name.
//
// THE RULE IS FROZEN, NOT REFERENCED. `payFor` returns the amount AND the
// snapshot that produced it, and the settlement line stores both (schema
// convention 5). Changing a driver's percentage next month must not rewrite
// what was already paid — and a regenerated settlement has to reproduce the
// old figure exactly, which it can only do from a copy.
// ---------------------------------------------------------------------------

/** The four this system pays by. `CUSTOM` is deliberately not among them. */
export const PAY_RULE_TYPES = [
  'PERCENT_GROSS',
  'PERCENT_LINEHAUL',
  'PER_MILE',
  'FLAT_PER_LOAD',
] as const

export type ConcretePayRuleType = (typeof PAY_RULE_TYPES)[number]

export function isConcretePayRule(
  type: PayRuleType,
): type is ConcretePayRuleType {
  return (PAY_RULE_TYPES as readonly string[]).includes(type)
}

/** What a rule needs to be usable. Which field depends on the type. */
export interface PayRule {
  id: string
  type: PayRuleType
  percentBps: number | null
  perMileCents: number | null
  flatCents: number | null
  effectiveFrom: Date
  effectiveTo: Date | null
}

/** The parts of a load the rules read. Nothing else is in scope. */
export interface PayableLoad {
  id: string
  loadNumber: string
  linehaulCents: number
  fuelSurchargeCents: number
  accessorialsCents: number
  totalRevenueCents: number
  actualMiles: number | null
  dispatchedMiles: number | null
}

export type PayFailure =
  | 'no_rule'
  | 'custom_unsupported'
  | 'rule_incomplete'
  | 'no_miles'

/**
 * The frozen record of how one figure was reached.
 *
 * Everything needed to recompute it by hand: the rule, the basis it was
 * applied to, and the result. A settlement line that says only "$849.00" is a
 * number a driver has to take on trust.
 */
export interface PaySnapshot {
  ruleId: string
  type: ConcretePayRuleType
  percentBps?: number
  perMileCents?: number
  flatCents?: number
  /** The figure the rule multiplied. Cents for percentages, miles for per-mile. */
  basis: number
  /** Which column `basis` came from, named so a reader can check it. */
  basisLabel:
    | 'totalRevenueCents'
    | 'linehaulCents'
    | 'actualMiles'
    | 'dispatchedMiles'
    | 'perLoad'
  amountCents: number
}

export type PayResult =
  | { ok: true; amountCents: number; snapshot: PaySnapshot }
  | { ok: false; reason: PayFailure }

/**
 * The rule in force on a date.
 *
 * Rules are a HISTORY, not a setting: `effectiveFrom` opens one and
 * `effectiveTo` closes it. The rule that applies to a load is the one in force
 * when the load ran, which is why generation passes the load's own date rather
 * than today's — regenerating last month's settlement must not apply this
 * month's percentage.
 */
export function ruleInForce(
  rules: readonly PayRule[],
  on: Date,
): PayRule | null {
  const at = on.getTime()
  const applicable = rules.filter(
    (rule) =>
      rule.effectiveFrom.getTime() <= at &&
      (rule.effectiveTo === null || rule.effectiveTo.getTime() >= at),
  )
  if (applicable.length === 0) return null

  // Latest start wins where two overlap. Overlapping rules are a data problem
  // the driver screen refuses to create, but a stale row from before that
  // refusal existed must not silently pay the older rate.
  return applicable.reduce((latest, rule) =>
    rule.effectiveFrom.getTime() > latest.effectiveFrom.getTime()
      ? rule
      : latest,
  )
}

/** What one load pays under one rule, with the record of how. */
export function payFor(load: PayableLoad, rule: PayRule | null): PayResult {
  if (!rule) return { ok: false, reason: 'no_rule' }
  if (rule.type === 'CUSTOM') return { ok: false, reason: 'custom_unsupported' }
  if (!isConcretePayRule(rule.type)) {
    return { ok: false, reason: 'custom_unsupported' }
  }

  switch (rule.type) {
    case 'PERCENT_GROSS':
    case 'PERCENT_LINEHAUL': {
      if (rule.percentBps === null) {
        return { ok: false, reason: 'rule_incomplete' }
      }
      // GROSS is everything the load billed; LINEHAUL is the line rate alone.
      // Naming the basis in the snapshot is what lets a driver check it.
      const gross = rule.type === 'PERCENT_GROSS'
      const basis = gross ? load.totalRevenueCents : load.linehaulCents

      // The same arithmetic the factoring fee uses, from the same function.
      // My first version routed this through `multiplyCents`, which MULTIPLIES
      // — 30% of $2,450.00 came out as $73,500.00 rather than $735.00, a
      // hundredfold overpayment that looks like a plausible number until you
      // read the currency.
      const amountCents = percentOfCents(basis, rule.percentBps)

      return {
        ok: true,
        amountCents,
        snapshot: {
          ruleId: rule.id,
          type: rule.type,
          percentBps: rule.percentBps,
          basis,
          basisLabel: gross ? 'totalRevenueCents' : 'linehaulCents',
          amountCents,
        },
      }
    }

    case 'PER_MILE': {
      if (rule.perMileCents === null) {
        return { ok: false, reason: 'rule_incomplete' }
      }
      // Actual miles if the load has them, dispatched if not. A per-mile load
      // with NEITHER is refused rather than paid zero — zero is a number that
      // looks like an answer.
      const miles = load.actualMiles ?? load.dispatchedMiles
      if (miles === null) return { ok: false, reason: 'no_miles' }

      const amountCents = miles * rule.perMileCents
      return {
        ok: true,
        amountCents,
        snapshot: {
          ruleId: rule.id,
          type: rule.type,
          perMileCents: rule.perMileCents,
          basis: miles,
          basisLabel:
            load.actualMiles === null ? 'dispatchedMiles' : 'actualMiles',
          amountCents,
        },
      }
    }

    case 'FLAT_PER_LOAD': {
      if (rule.flatCents === null) {
        return { ok: false, reason: 'rule_incomplete' }
      }
      return {
        ok: true,
        amountCents: rule.flatCents,
        snapshot: {
          ruleId: rule.id,
          type: rule.type,
          flatCents: rule.flatCents,
          basis: 1,
          basisLabel: 'perLoad',
          amountCents: rule.flatCents,
        },
      }
    }
  }
}

/**
 * Recompute a settlement line's amount from its own stored snapshot.
 *
 * This is what makes "a regenerated settlement reproduces exactly" checkable
 * rather than asserted: the snapshot alone must produce the figure beside it,
 * with no lookup of a rule that may since have changed.
 */
export function amountFromSnapshot(snapshot: PaySnapshot): number {
  switch (snapshot.type) {
    case 'PERCENT_GROSS':
    case 'PERCENT_LINEHAUL':
      return snapshot.percentBps === undefined
        ? Number.NaN
        : percentOfCents(snapshot.basis, snapshot.percentBps)
    case 'PER_MILE':
      return snapshot.perMileCents === undefined
        ? Number.NaN
        : snapshot.basis * snapshot.perMileCents
    case 'FLAT_PER_LOAD':
      return snapshot.flatCents ?? Number.NaN
  }
}

/** A stored snapshot, if it is one. JSON columns come back as `unknown`. */
export function readSnapshot(
  value: Prisma.JsonValue | null,
): PaySnapshot | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const candidate = value as Record<string, unknown>
  if (
    typeof candidate.ruleId !== 'string' ||
    typeof candidate.basis !== 'number' ||
    typeof candidate.amountCents !== 'number' ||
    typeof candidate.type !== 'string' ||
    !isConcretePayRule(candidate.type as PayRuleType)
  ) {
    return null
  }
  return candidate as unknown as PaySnapshot
}

// --- the rules on file ------------------------------------------------------
//
// A DRIVER'S PAY IS A TIMELINE, AND A CHANGE IS AN INSERT INTO IT (TMS §6.4
// part 2 v11.63, owner's ruling 2026-12-02). "From this date, pay this" is
// the only write there is:
//
//   - the rule running into that date is trimmed to the END of the day before;
//   - a rule starting that same day is replaced — removed when no statement
//     used it, else ended before it began, so History still shows it;
//   - the new rule runs until the day before the next later rule, or open.
//
// So a Change can never leave two rules on one day, and there is nothing to
// refuse. v11.51 refused a rule starting on or before the open rule's start
// ("already set" on a backdate) and offered a manual Close beside the form;
// both are gone, and `tests/integration/pay-rule-change.test.ts` holds the
// three bugs they produced.

export type SaveRuleFailure =
  | 'driver_not_found'
  | 'custom_unsupported'
  | 'bad_percent'
  | 'bad_per_mile'
  | 'bad_flat'
  | 'bad_dates'

export interface SaveRuleInput {
  type: PayRuleType
  percentBps?: number | null
  perMileCents?: number | null
  flatCents?: number | null
  /** Any day, past included. Read as that UTC day. */
  effectiveFrom: Date
  notes?: string | null
}

export interface RuleFigures {
  percentBps: number | null
  perMileCents: number | null
  flatCents: number | null
}

/**
 * The figure a type needs, and only that one. The others are cleared rather
 * than left behind — a stale percentBps on a PER_MILE rule is a number that
 * will eventually be read by something.
 */
export function ruleFigures(
  input: SaveRuleInput,
): { ok: true; figures: RuleFigures } | { ok: false; reason: SaveRuleFailure } {
  if (!isConcretePayRule(input.type)) {
    return { ok: false, reason: 'custom_unsupported' }
  }
  const figures: RuleFigures = {
    percentBps: null,
    perMileCents: null,
    flatCents: null,
  }
  if (input.type === 'PERCENT_GROSS' || input.type === 'PERCENT_LINEHAUL') {
    const bps = input.percentBps
    // 100% of gross to the driver leaves the carrier the fuel bill. It is
    // refused as an obvious keying error; 0 is refused because a rule that
    // pays nothing is a rule somebody forgot to finish.
    if (bps === null || bps === undefined || bps <= 0 || bps > 10_000) {
      return { ok: false, reason: 'bad_percent' }
    }
    figures.percentBps = bps
  }
  if (input.type === 'PER_MILE') {
    const cents = input.perMileCents
    if (cents === null || cents === undefined || cents <= 0) {
      return { ok: false, reason: 'bad_per_mile' }
    }
    figures.perMileCents = cents
  }
  if (input.type === 'FLAT_PER_LOAD') {
    const cents = input.flatCents
    if (cents === null || cents === undefined || cents <= 0) {
      return { ok: false, reason: 'bad_flat' }
    }
    figures.flatCents = cents
  }
  return { ok: true, figures }
}

const DAY = 86_400_000

/** Midnight UTC of the day `at` falls on. */
export function startOfUtcDay(at: Date): Date {
  return new Date(Math.floor(at.getTime() / DAY) * DAY)
}

/** The last millisecond of a UTC day — where a rule's last day ends. */
export function endOfUtcDay(day: Date): Date {
  return new Date(startOfUtcDay(day).getTime() + DAY - 1)
}

export interface RuleSpan {
  id: string
  effectiveFrom: Date
  effectiveTo: Date | null
}

export interface ChangePlan {
  /** The new rule's first day, midnight UTC. */
  from: Date
  /** Rules running into `from`: each ends at the end of the day before. */
  trim: string[]
  /** Rules starting on `from`'s day: replaced by the new one. */
  replace: string[]
  /** The next later rule, which bounds the new one; or null. */
  nextId: string | null
  /** Where the new rule ends: the day before `nextId` starts, else open. */
  effectiveTo: Date | null
}

/**
 * Where a rule from `effectiveFrom` goes in the timeline, pure. By DAY: a rule
 * an importer wrote at 05:00 starts on its day like every other.
 */
export function planChange(
  rules: readonly RuleSpan[],
  effectiveFrom: Date,
): ChangePlan {
  const from = startOfUtcDay(effectiveFrom)
  const at = from.getTime()
  const trim: string[] = []
  const replace: string[] = []
  let next: RuleSpan | null = null
  for (const rule of rules) {
    const start = startOfUtcDay(rule.effectiveFrom).getTime()
    if (start === at) {
      replace.push(rule.id)
    } else if (start < at) {
      // A rule that ended before its own start (one replaced earlier) runs
      // into nothing; neither does one that ended before this day.
      const end = rule.effectiveTo?.getTime() ?? Infinity
      if (end >= at && end >= rule.effectiveFrom.getTime()) trim.push(rule.id)
    } else if (
      next === null ||
      start < startOfUtcDay(next.effectiveFrom).getTime()
    ) {
      next = rule
    }
  }
  return {
    from,
    trim,
    replace,
    nextId: next?.id ?? null,
    effectiveTo: next
      ? new Date(startOfUtcDay(next.effectiveFrom).getTime() - 1)
      : null,
  }
}

/**
 * EVER USED BY A STATEMENT, as one SQL predicate on a `DriverPayRule` alias.
 * Every line the engine writes carries the rule it was paid under in
 * `payRuleSnapshot.ruleId` — the load lines, the older settlement lines, and
 * the statement's own column — whatever the statement's status. The History
 * read and `deletePayRule` both send this text, so "may this be deleted" is
 * answered one way.
 */
export function payRuleUsedSql(alias: string): Prisma.Sql {
  const r = Prisma.raw(`"${alias.replace(/[^a-z_]/gi, '')}"`)
  return Prisma.sql`(
    EXISTS (SELECT 1 FROM "SettlementLoadLine" l
             WHERE l."driverId" = ${r}."driverId"
               AND l."payRuleSnapshot"->>'ruleId' = ${r}.id)
    OR EXISTS (SELECT 1 FROM "SettlementLine" sl
                 JOIN "Settlement" s ON s.id = sl."settlementId"
                WHERE s."driverId" = ${r}."driverId"
                  AND sl."payRuleSnapshot"->>'ruleId' = ${r}.id)
    OR EXISTS (SELECT 1 FROM "Settlement" s
                WHERE s."driverId" = ${r}."driverId"
                  AND s."payRuleSnapshot"->>'ruleId' = ${r}.id))`
}

async function ruleUsed(tx: TxClient, ruleId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ used: boolean }[]>(Prisma.sql`
    SELECT ${payRuleUsedSql('r')} AS used
      FROM "DriverPayRule" r WHERE r.id = ${ruleId}`)
  return rows[0]?.used === true
}

export type SaveRuleResult =
  | {
      ok: true
      ruleId: string
      /** The rule running into the new one, trimmed to the day before; or null. */
      supersededRuleId: string | null
      plan: ChangePlan
    }
  | { ok: false; reason: SaveRuleFailure }

/**
 * Write a rule from a date, with the timeline around it, in the caller's
 * transaction. Never refuses on dates — `planChange` decides where it goes.
 * Every write passes through the audit extension like every other.
 */
export async function saveDriverPayRule(
  tx: TxClient,
  driverId: string,
  input: SaveRuleInput,
): Promise<SaveRuleResult> {
  const driver = await tx.driver.findFirst({
    where: { id: driverId, deletedAt: null },
    select: { id: true, organizationId: true },
  })
  if (!driver) return { ok: false, reason: 'driver_not_found' }

  const figures = ruleFigures(input)
  if (!figures.ok) return figures
  if (Number.isNaN(input.effectiveFrom.getTime())) {
    return { ok: false, reason: 'bad_dates' }
  }

  const existing = await tx.driverPayRule.findMany({
    where: { driverId: driver.id },
    select: { id: true, effectiveFrom: true, effectiveTo: true },
  })
  const plan = planChange(existing, input.effectiveFrom)
  const dayBefore = new Date(plan.from.getTime() - 1)

  if (plan.trim.length > 0) {
    await tx.driverPayRule.updateMany({
      where: { id: { in: plan.trim } },
      data: { effectiveTo: dayBefore },
    })
  }
  for (const id of plan.replace) {
    if (await ruleUsed(tx, id)) {
      // ENDED BEFORE IT BEGAN: never in force (`ruleInForce` needs from <= at
      // <= to), and still in History beside the statements that used it.
      await tx.driverPayRule.update({
        where: { id },
        data: { effectiveTo: dayBefore },
      })
    } else {
      await tx.driverPayRule.delete({ where: { id } })
    }
  }

  const created = await tx.driverPayRule.create({
    data: {
      driverId: driver.id,
      organizationId: driver.organizationId,
      type: input.type,
      ...figures.figures,
      effectiveFrom: plan.from,
      effectiveTo: plan.effectiveTo,
      notes: input.notes?.trim() || null,
    },
    select: { id: true },
  })

  return {
    ok: true,
    ruleId: created.id,
    supersededRuleId: plan.trim[0] ?? null,
    plan,
  }
}

export type DeleteRuleResult =
  | { ok: true; extendedRuleId: string | null }
  | { ok: false; reason: 'not_found' | 'used' }

/**
 * Delete a rule NO STATEMENT EVER USED (v11.63). One a statement used is
 * corrected with a Change. Its days go back to the rule before it when that
 * rule ended the day before — undoing a mistaken Change leaves no gap.
 */
export async function deletePayRule(
  tx: TxClient,
  driverId: string,
  ruleId: string,
): Promise<DeleteRuleResult> {
  const rules = await tx.driverPayRule.findMany({
    where: { driverId },
    select: { id: true, effectiveFrom: true, effectiveTo: true },
  })
  const rule = rules.find((candidate) => candidate.id === ruleId)
  if (!rule) return { ok: false, reason: 'not_found' }
  if (await ruleUsed(tx, rule.id)) return { ok: false, reason: 'used' }

  const startsAt = startOfUtcDay(rule.effectiveFrom).getTime()
  const before =
    rule.effectiveTo !== null &&
    rule.effectiveTo.getTime() < rule.effectiveFrom.getTime()
      ? null
      : (rules.find(
          (candidate) =>
            candidate.id !== rule.id &&
            candidate.effectiveTo !== null &&
            candidate.effectiveTo.getTime() + 1 === startsAt,
        ) ?? null)

  await tx.driverPayRule.delete({ where: { id: rule.id } })
  if (before) {
    await tx.driverPayRule.update({
      where: { id: before.id },
      data: { effectiveTo: rule.effectiveTo },
    })
  }
  return { ok: true, extendedRuleId: before?.id ?? null }
}

export type PayRuleStatus = 'current' | 'upcoming' | 'ended' | 'replaced'

export interface PayRuleRow extends PayRule {
  notes: string | null
  createdAt: Date
  /** Who set it — its audit CREATE row; null when no person did. */
  createdBy: string | null
  /** Its latest audit UPDATE, if it has one. */
  changedAt: Date | null
  changedBy: string | null
  /** A statement line was paid under it, so it cannot be deleted. */
  used: boolean
  /** True where this rule covers today. Computed, never stored. */
  isCurrent: boolean
  status: PayRuleStatus
}

/** Where a rule stands today. "Current" is `ruleInForce`'s answer, no other. */
export function ruleStatus(
  rule: RuleSpan,
  currentId: string | null,
  now: Date,
): PayRuleStatus {
  if (rule.id === currentId) return 'current'
  if (
    rule.effectiveTo !== null &&
    rule.effectiveTo.getTime() < rule.effectiveFrom.getTime()
  ) {
    return 'replaced'
  }
  if (rule.effectiveFrom.getTime() > now.getTime()) return 'upcoming'
  return 'ended'
}

/**
 * The rules with their History facts, as ONE SQL text on a driver id. The
 * driver page's one-statement head names it as a CTE; `payRulesFor` sends it
 * alone. One spelling, so the two cannot disagree.
 */
export function payRulesSql(driverId: Prisma.Sql): Prisma.Sql {
  const lastUpdate = Prisma.sql`
    FROM "AuditLog" a LEFT JOIN "User" u ON u.id = a."userId"
   WHERE a."organizationId" = r."organizationId"
     AND a."entityType" = 'DriverPayRule' AND a."entityId" = r.id
     AND a.action::text = 'UPDATE'
   ORDER BY a."createdAt" DESC, a.id DESC LIMIT 1`
  return Prisma.sql`
    SELECT r.id, r.type::text AS type, r."percentBps", r."perMileCents",
           r."flatCents", r."effectiveFrom", r."effectiveTo", r.notes,
           r."createdAt",
           (SELECT u.name FROM "AuditLog" a JOIN "User" u ON u.id = a."userId"
             WHERE a."organizationId" = r."organizationId"
               AND a."entityType" = 'DriverPayRule' AND a."entityId" = r.id
               AND a.action::text = 'CREATE'
             ORDER BY a."createdAt", a.id LIMIT 1) AS "createdBy",
           (SELECT a."createdAt" ${lastUpdate}) AS "changedAt",
           (SELECT u.name ${lastUpdate}) AS "changedBy",
           ${payRuleUsedSql('r')} AS used
      FROM "DriverPayRule" r WHERE r."driverId" = ${driverId}`
}

/** `payRulesSql`'s rows, from either transport, newest first, as rows. */
export function payRuleRowsFrom(
  raw: readonly Record<string, unknown>[],
  now: Date,
): PayRuleRow[] {
  // `asDate`, never `new Date(text)`: inside the head's json_agg a timestamp
  // arrives with no zone ("2026-01-01T00:00:00"), which `new Date` reads as
  // LOCAL time — five hours late on a UTC-5 machine, caught by
  // driver-record-head.test.ts on 2026-12-02.
  const at = asDate
  const num = (value: unknown): number | null =>
    value === null || value === undefined ? null : Number(value)
  const rules = raw
    .map((row) => ({
      id: String(row.id),
      type: row.type as PayRuleType,
      percentBps: num(row.percentBps),
      perMileCents: num(row.perMileCents),
      flatCents: num(row.flatCents),
      effectiveFrom: at(row.effectiveFrom)!,
      effectiveTo: at(row.effectiveTo),
      notes: (row.notes as string | null) ?? null,
      createdAt: at(row.createdAt)!,
      createdBy: (row.createdBy as string | null) ?? null,
      changedAt: at(row.changedAt),
      changedBy: (row.changedBy as string | null) ?? null,
      used: row.used === true,
    }))
    .sort(
      (a, b) =>
        b.effectiveFrom.getTime() - a.effectiveFrom.getTime() ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )
  const current = ruleInForce(rules, now)
  return rules.map((rule) => ({
    ...rule,
    isCurrent: rule.id === current?.id,
    status: ruleStatus(rule, current?.id ?? null, now),
  }))
}

export async function payRulesFor(
  tx: TxClient,
  driverId: string,
  now: Date = new Date(),
): Promise<PayRuleRow[]> {
  const raw = await tx.$queryRaw<Record<string, unknown>[]>(
    payRulesSql(Prisma.sql`${driverId}`),
  )
  return payRuleRowsFrom(raw, now)
}
