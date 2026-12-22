import type { LoadBillingStatus, Prisma } from '@/generated/prisma/client'
import { listedAuthorities } from './companies'
import { listWhere, loadListWhere, type LoadListParams } from './load-list'
import { viewContext } from './load-views'
import { can, type AuthorizedSession } from './permissions'
import { POSTED_STATEMENTS } from './closed-record'
import { refreshDraft } from './settlement-batch'
import { companyScopeFilter, type TxClient } from './tenancy'

// ---------------------------------------------------------------------------
// VOID, ONE LOAD OR MANY (TMS-DESIGN-SYSTEM.md §6.7 v11.80; owner's brief
// 2026-12-21).
//
// VOID IS `deletedAt` AND NOTHING ELSE. Every reader of loads already leaves a
// deleted load out — the lists and their counts (`loadListWhere`, `baseSql`),
// gross (`dashboard-kpis`), the invoice queue, settlement batches
// (`SETTLEABLE_LOAD`) and Needs you (`LIVE` in dashboard-counts) — so voiding
// rides the predicate they share instead of a second filter added beside each
// one, which is the filter somebody forgets. And because Void writes one
// column, Undo restores EXACTLY the prior state by clearing it: there is
// nothing else to put back.
//
// ONE PREDICATE. `voidRefusal` decides whether a load may be voided; the
// confirm dialog (`planVoid`) and the write (`voidLoads`) both ask it, so the
// dialog cannot promise a void the write then refuses.
// ---------------------------------------------------------------------------

/** Why a load stays. Each is shown with the load's number. */
export type VoidRefusal =
  | 'closedHistory'
  | 'factored'
  | 'paymentApplied'
  | 'invoiced'
  | 'statementPosted'
  /** Outside what this role may void (one uncrewed load at a time). */
  | 'scope'

/** Billing states that mean an invoice exists for the load. */
const INVOICED_STATES: ReadonlySet<LoadBillingStatus> = new Set([
  'INVOICED',
  'PARTIALLY_PAID',
  'PAID',
  'DISPUTED',
  'WRITTEN_OFF',
])

/** Everything `voidRefusal` reads about one load. */
export interface VoidFacts {
  billingStatus: LoadBillingStatus
  filedAt: Date | null
  /** A line on an invoice that is not deleted and not void. */
  onLiveInvoice: boolean
  /** A payment applied to any such invoice. */
  paymentApplied: boolean
  /** On a statement that is Posted (APPROVED) or PAID. */
  onPostedStatement: boolean
}

/**
 * Why this load may not be voided, or null when it may.
 *
 * THE ORDER IS THE MOST SPECIFIC REASON FIRST: a paid load is also invoiced,
 * and "a payment is applied" says more about why it stays.
 */
export function voidRefusal(facts: VoidFacts): VoidRefusal | null {
  if (facts.billingStatus === 'CLOSED_IN_DATATRUCK') return 'closedHistory'
  if (facts.billingStatus === 'FILED_WITH_FACTOR' || facts.filedAt !== null) {
    return 'factored'
  }
  if (
    facts.paymentApplied ||
    facts.billingStatus === 'PAID' ||
    facts.billingStatus === 'PARTIALLY_PAID'
  ) {
    return 'paymentApplied'
  }
  if (facts.onLiveInvoice || INVOICED_STATES.has(facts.billingStatus)) {
    return 'invoiced'
  }
  if (facts.onPostedStatement) return 'statementPosted'
  return null
}

/**
 * What this person may void.
 *
 * `full`: any number of loads, and Undo — Owner, Admin, Accounting
 * (`load.void:update`). `single`: one load at a time with no driver and no
 * truck — a role with `load:delete` and not `load.void` (Dispatcher,
 * Manager). `none`: no checkbox, no bar.
 */
export type VoidScope = 'full' | 'single' | 'none'

export function voidScopeOf(session: AuthorizedSession): VoidScope {
  if (can(session, 'update', 'load.void')) return 'full'
  if (can(session, 'delete', 'load')) return 'single'
  return 'none'
}

/** The most loads one Void or Undo acts on. A view larger than this is refused whole. */
export const VOID_LIMIT = 2000

/** Posted and Paid — the list a closed record reads (`closed-record.ts`). */
const POSTED = POSTED_STATEMENTS

/** The columns and relations `voidRefusal` and the dialog need. */
const VOID_SELECT = {
  id: true,
  loadNumber: true,
  billingStatus: true,
  filedAt: true,
  driverId: true,
  truckId: true,
  totalRevenueCents: true,
  invoiceLines: {
    where: { invoice: { deletedAt: null, status: { not: 'VOID' } } },
    select: {
      invoice: { select: { _count: { select: { applications: true } } } },
    },
  },
  settlementLoadLines: {
    where: { settlement: { deletedAt: null } },
    select: { settlement: { select: { status: true, batchId: true } } },
  },
  settlementLines: {
    where: { settlement: { deletedAt: null } },
    select: { settlement: { select: { status: true, batchId: true } } },
  },
} as const satisfies Prisma.LoadSelect

type VoidRow = Prisma.LoadGetPayload<{ select: typeof VOID_SELECT }>

/** One load's facts, from the row `VOID_SELECT` read. */
export function voidFactsOf(row: VoidRow): VoidFacts {
  const statements = [...row.settlementLoadLines, ...row.settlementLines]
  return {
    billingStatus: row.billingStatus,
    filedAt: row.filedAt,
    onLiveInvoice: row.invoiceLines.length > 0,
    paymentApplied: row.invoiceLines.some(
      (line) => line.invoice._count.applications > 0,
    ),
    onPostedStatement: statements.some((line) =>
      (POSTED as readonly string[]).includes(line.settlement.status),
    ),
  }
}

/** The batches whose Unposted statements carry this load. */
function draftBatchesOf(row: VoidRow): string[] {
  return [...row.settlementLoadLines, ...row.settlementLines]
    .filter((line) => line.settlement.status === 'DRAFT')
    .map((line) => line.settlement.batchId)
    .filter((id): id is string => id !== null)
}

/** One load the dialog lists. */
export interface VoidPlanLoad {
  id: string
  loadNumber: string
  totalRevenueCents: number
}

export interface VoidPlan {
  /** Loads the write will void (or, for Undo, restore). */
  voidable: VoidPlanLoad[]
  /** Loads that stay, each with its reason. */
  refused: (VoidPlanLoad & { reason: VoidRefusal })[]
  /** Sum of `voidable`'s total revenue, in cents. */
  totalCents: number
}

/**
 * What Void would do to these loads — the dialog's content and the write's
 * plan, from one read.
 *
 * `single` scope takes one load with no driver and no truck; anything else is
 * refused as `scope`, load by load, so the dialog says which and why.
 */
export async function planVoid(
  tx: TxClient,
  ids: readonly string[],
  scope: VoidScope,
): Promise<VoidPlan & { draftBatches: string[] }> {
  const rows = await tx.load.findMany({
    where: { id: { in: [...ids] }, deletedAt: null },
    select: VOID_SELECT,
    orderBy: { loadNumber: 'asc' },
  })
  const voidable: VoidPlanLoad[] = []
  const refused: VoidPlan['refused'] = []
  const draftBatches = new Set<string>()
  for (const row of rows) {
    const load = {
      id: row.id,
      loadNumber: row.loadNumber,
      totalRevenueCents: row.totalRevenueCents,
    }
    const reason =
      scopeRefusal(scope, rows.length, row) ?? voidRefusal(voidFactsOf(row))
    if (reason !== null) {
      refused.push({ ...load, reason })
      continue
    }
    voidable.push(load)
    for (const batchId of draftBatchesOf(row)) draftBatches.add(batchId)
  }
  return {
    voidable,
    refused,
    totalCents: voidable.reduce((sum, load) => sum + load.totalRevenueCents, 0),
    draftBatches: [...draftBatches],
  }
}

/** `single` scope: one load, uncrewed. Null when the scope allows it. */
function scopeRefusal(
  scope: VoidScope,
  count: number,
  row: { driverId: string | null; truckId: string | null },
): VoidRefusal | null {
  if (scope === 'full') return null
  if (scope === 'none') return 'scope'
  if (count !== 1) return 'scope'
  return row.driverId === null && row.truckId === null ? null : 'scope'
}

export interface VoidResult {
  voided: number
  /** The loads this write voided — what one Undo puts back. */
  voidedIds: string[]
  refused: VoidPlan['refused']
  /** Batches whose Unposted statements carried a voided load. */
  draftBatches: string[]
}

/**
 * Void these loads: the ones `planVoid` allows, and nothing else.
 *
 * `deletedAt` and nothing else, through `updateMany` so the audit extension
 * writes one DELETE row per load (who and when). The `deletedAt: null` guard
 * makes a second click a no-op rather than a new timestamp.
 *
 * THE DRAFTS ARE NOT REBUILT HERE (TMS §6.7 v11.82). A load on an Unposted
 * statement leaves it when its batch is rebuilt by `rebuildDrafts`, each batch
 * in a transaction of its own after this one commits: one rebuild of a
 * 33-statement batch took ~26 s on dev, and a selection's batches have no
 * bound, so inside this transaction they ran the void past its budget.
 */
export async function voidLoads(
  tx: TxClient,
  ids: readonly string[],
  scope: VoidScope,
  now: Date,
): Promise<VoidResult> {
  if (ids.length > VOID_LIMIT) {
    throw new Error(`voidLoads: ${ids.length} loads is over ${VOID_LIMIT}.`)
  }
  const plan = await planVoid(tx, ids, scope)
  const voidIds = plan.voidable.map((load) => load.id)
  const { count } =
    voidIds.length === 0
      ? { count: 0 }
      : await tx.load.updateMany({
          where: { id: { in: voidIds }, deletedAt: null },
          data: { deletedAt: now },
        })
  // THE IDS UNDO PUTS BACK. The guard above means a load voided by someone
  // else a moment earlier is not counted; only then are they re-read.
  const voidedIds =
    count === voidIds.length
      ? voidIds
      : (
          await tx.load.findMany({
            where: { id: { in: voidIds }, deletedAt: now },
            select: { id: true },
          })
        ).map((row) => row.id)
  return {
    voided: count,
    voidedIds,
    refused: plan.refused,
    draftBatches: plan.draftBatches,
  }
}

/** Runs `fn` in one transaction of its own — `withCurrentOrg` in the action. */
export type InTransaction = <T>(fn: (tx: TxClient) => Promise<T>) => Promise<T>

/** One batch whose Unposted statements a void touched. */
export interface DraftBatch {
  id: string
  batchNumber: string | null
}

/**
 * Rebuild each batch a void touched, EACH IN A TRANSACTION OF ITS OWN (TMS
 * §6.7 v11.82), so no count of loads or batches meets one transaction's
 * budget. `refreshDraft`'s reader (`SETTLEABLE_LOAD`) leaves a deleted load
 * out, so a rebuilt draft no longer carries a voided load.
 *
 * A REBUILD THAT FAILS IS NAMED, NOT THROWN: the loads are already voided and
 * committed, and the person is told which batch to open and Refresh. A
 * batch that is no longer a draft has nothing to rebuild and is neither.
 */
export async function rebuildDrafts(
  inTransaction: InTransaction,
  batches: readonly DraftBatch[],
): Promise<{ rebuilt: number; failed: DraftBatch[] }> {
  let rebuilt = 0
  const failed: DraftBatch[] = []
  for (const batch of batches) {
    try {
      const refreshed = await inTransaction((tx) => refreshDraft(tx, batch.id))
      if (refreshed.ok) rebuilt += 1
    } catch (error) {
      console.error(
        JSON.stringify({
          event: 'void.rebuild.failed',
          batch: batch.batchNumber,
          error: String((error as Error)?.message ?? error).slice(0, 500),
        }),
      )
      failed.push(batch)
    }
  }
  return { rebuilt, failed }
}

/**
 * What Undo would restore: voided loads only, under the same scope rule.
 * Nothing is refused for money — a voided load carried none (Void refused it).
 */
export async function planRestore(
  tx: TxClient,
  ids: readonly string[],
  scope: VoidScope,
): Promise<VoidPlan> {
  const rows = await tx.load.findMany({
    where: { id: { in: [...ids] }, deletedAt: { not: null } },
    select: {
      id: true,
      loadNumber: true,
      totalRevenueCents: true,
      driverId: true,
      truckId: true,
    },
    orderBy: { loadNumber: 'asc' },
  })
  const voidable: VoidPlanLoad[] = []
  const refused: VoidPlan['refused'] = []
  for (const row of rows) {
    const load = {
      id: row.id,
      loadNumber: row.loadNumber,
      totalRevenueCents: row.totalRevenueCents,
    }
    const reason = scopeRefusal(scope, rows.length, row)
    if (reason !== null) refused.push({ ...load, reason })
    else voidable.push(load)
  }
  return {
    voidable,
    refused,
    totalCents: voidable.reduce((sum, load) => sum + load.totalRevenueCents, 0),
  }
}

/** Undo: clear `deletedAt` on the loads `planRestore` allows. */
export async function restoreLoads(
  tx: TxClient,
  ids: readonly string[],
  scope: VoidScope,
): Promise<{ restored: number; refused: VoidPlan['refused'] }> {
  if (ids.length > VOID_LIMIT) {
    throw new Error(`restoreLoads: ${ids.length} loads is over ${VOID_LIMIT}.`)
  }
  const plan = await planRestore(tx, ids, scope)
  const restoreIds = plan.voidable.map((load) => load.id)
  const { count } =
    restoreIds.length === 0
      ? { count: 0 }
      : await tx.load.updateMany({
          where: { id: { in: restoreIds }, deletedAt: { not: null } },
          data: { deletedAt: null },
        })
  return { restored: count, refused: plan.refused }
}

/**
 * "Select all N in this view": the ids of every load the list's URL selects,
 * read from the list's own `where` — never a list the browser assembled.
 *
 * Over `VOID_LIMIT` returns null, and the caller refuses the whole request:
 * voiding the first two thousand of a larger view would act on an order
 * nobody chose.
 */
export async function viewLoadIds(
  tx: TxClient,
  viewer: { companyScopes: readonly string[] },
  params: LoadListParams,
  now: Date,
): Promise<string[] | null> {
  const authorities = await listedAuthorities(tx, viewer.companyScopes)
  const ctx = viewContext(authorities, now)
  const where = listWhere(
    loadListWhere(params, companyScopeFilter(viewer.companyScopes), ctx),
  )
  const rows = await tx.load.findMany({
    where,
    select: { id: true },
    take: VOID_LIMIT + 1,
  })
  return rows.length > VOID_LIMIT ? null : rows.map((row) => row.id)
}

/** When each of these voided loads was voided, and by whom (the audit log). */
export async function voidedFacts(
  tx: TxClient,
  ids: readonly string[],
): Promise<Record<string, { at: Date | null; by: string | null }>> {
  if (ids.length === 0) return {}
  const [loads, rows] = await Promise.all([
    tx.load.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, deletedAt: true },
    }),
    tx.auditLog.findMany({
      where: {
        entityType: 'Load',
        action: 'DELETE',
        entityId: { in: [...ids] },
      },
      select: { entityId: true, user: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
    }),
  ])
  const by = new Map<string, string | null>()
  for (const row of rows) {
    if (!by.has(row.entityId)) by.set(row.entityId, row.user?.name ?? null)
  }
  return Object.fromEntries(
    loads.map((load) => [
      load.id,
      { at: load.deletedAt, by: by.get(load.id) ?? null },
    ]),
  )
}

// ── ONE REQUEST, START TO FINISH ─────────────────────────────────────────────

/** What the bar posted, read by the action and nothing more. */
export interface VoidRequest {
  mode: 'void' | 'restore'
  step: 'preview' | 'confirm'
  /** Ticked rows. Ignored when `all`. */
  ids: readonly string[]
  /** "Select all N in this view": the view is re-read from `params`. */
  all: boolean
  params: LoadListParams
  /** On confirm of `all`: how many the preview promised. */
  expect: number | null
}

export type VoidOutcome =
  | { kind: 'refused'; why: 'noScope' | 'tooMany' | 'nothing' | 'stale' }
  | { kind: 'preview'; plan: VoidPlan }
  | {
      kind: 'done'
      mode: 'void' | 'restore'
      count: number
      /** The loads this write acted on — what Undo puts back after a void. */
      ids: string[]
      refused: VoidPlan['refused']
      /** For `rebuildDrafts`, after this transaction commits. */
      draftBatches: DraftBatch[]
    }

/**
 * A Void or Undo request, start to finish: who may, which loads, the plan,
 * and — on confirm — the write.
 *
 * "SELECT ALL" IS RE-READ ON CONFIRM. The preview and the write each read the
 * view from the URL; if the number the write would act on is not the number
 * the dialog showed, nothing is written and the person is shown the new plan
 * — the trips import's signature rule, for a list that moved under the dialog.
 */
export async function runVoid(
  tx: TxClient,
  session: AuthorizedSession,
  request: VoidRequest,
  now: Date,
): Promise<VoidOutcome> {
  const scope = voidScopeOf(session)
  if (scope === 'none') return { kind: 'refused', why: 'noScope' }
  if (request.all && scope !== 'full') {
    return { kind: 'refused', why: 'noScope' }
  }
  const ids = request.all
    ? await viewLoadIds(
        tx,
        session,
        { ...request.params, voided: request.mode === 'restore' },
        now,
      )
    : [...new Set(request.ids)]
  if (ids === null || ids.length > VOID_LIMIT) {
    return { kind: 'refused', why: 'tooMany' }
  }
  if (ids.length === 0) return { kind: 'refused', why: 'nothing' }

  const plan =
    request.mode === 'void'
      ? await planVoid(tx, ids, scope)
      : await planRestore(tx, ids, scope)
  if (request.step === 'preview') return { kind: 'preview', plan }
  if (request.all && request.expect !== plan.voidable.length) {
    return { kind: 'refused', why: 'stale' }
  }
  const act = plan.voidable.map((load) => load.id)
  if (request.mode === 'void') {
    const result = await voidLoads(tx, act, scope, now)
    const draftBatches =
      result.draftBatches.length === 0
        ? []
        : await tx.settlementBatch.findMany({
            where: { id: { in: result.draftBatches } },
            select: { id: true, batchNumber: true },
            orderBy: { batchNumber: 'asc' },
          })
    return {
      kind: 'done',
      mode: 'void',
      count: result.voided,
      ids: result.voidedIds,
      refused: plan.refused,
      draftBatches,
    }
  }
  const result = await restoreLoads(tx, act, scope)
  return {
    kind: 'done',
    mode: 'restore',
    count: result.restored,
    ids: [],
    refused: plan.refused,
    draftBatches: [],
  }
}
