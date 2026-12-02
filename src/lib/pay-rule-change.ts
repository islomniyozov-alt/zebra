import type { TxClient } from './tenancy'
import {
  planChange,
  ruleFigures,
  saveDriverPayRule,
  type PayRule,
  type SaveRuleFailure,
  type SaveRuleInput,
} from './driver-pay'
import { refreshDraft } from './settlement-batch'

// ---------------------------------------------------------------------------
// CHANGE, CONFIRMED (TMS §6.4 part 2 v11.63, owner's ruling 2026-12-02).
//
// Accounting → Pay has one write: "from this date, pay this". It is shown
// before it is made — the rule it trims, a same-day rule it replaces, where
// it ends, the Unposted drafts it recalculates BY BATCH, and how many posted
// or paid statements keep their figures — and then made, in one transaction:
// `saveDriverPayRule` writes the timeline and each listed batch is refreshed
// by `refreshDraft`, the Refresh button's own function.
//
// WHICH DRAFTS. A load pays under the rule in force on its own date, and a
// load delivered on or after the change's first day can only sit in a batch
// whose period ends on or after it. So: this driver's DRAFT statements in an
// open (DRAFT or PARTIAL) live batch whose period ends on or after `from`.
// `refreshDraft` deletes only DRAFT statements, so an approved one in a
// PARTIAL batch keeps its figures. An IMPORTED batch is never touched —
// migration 78 refuses it, and Datatruck's history is not recomputed.
// ---------------------------------------------------------------------------

export interface ChangeBatch {
  batchId: string
  batchNumber: string | null
  periodStart: Date
  periodEnd: Date
}

type RuleFacts = Pick<
  PayRule,
  | 'id'
  | 'type'
  | 'percentBps'
  | 'perMileCents'
  | 'flatCents'
  | 'effectiveFrom'
  | 'effectiveTo'
>

export interface ChangePreview {
  from: Date
  /** The new rule's last moment, or null when it stays open. */
  until: Date | null
  trimmed: RuleFacts[]
  replaced: RuleFacts[]
  /** The later rule that bounds the new one. */
  next: RuleFacts | null
  batches: ChangeBatch[]
  /** Approved or paid statements dated on or after `from`: unchanged. */
  postedKept: number
}

export type ChangeOutcome =
  | { ok: false; reason: SaveRuleFailure }
  | {
      ok: true
      /** False for the confirmation read; true once written. */
      applied: boolean
      ruleId: string | null
      preview: ChangePreview
    }

export async function changePayRule(
  tx: TxClient,
  driverId: string,
  input: SaveRuleInput,
  options: { confirm: boolean },
): Promise<ChangeOutcome> {
  const figures = ruleFigures(input)
  if (!figures.ok) return figures
  if (Number.isNaN(input.effectiveFrom.getTime())) {
    return { ok: false, reason: 'bad_dates' }
  }

  const driver = await tx.driver.findFirst({
    where: { id: driverId, deletedAt: null },
    select: {
      id: true,
      payRules: {
        select: {
          id: true,
          type: true,
          percentBps: true,
          perMileCents: true,
          flatCents: true,
          effectiveFrom: true,
          effectiveTo: true,
        },
      },
    },
  })
  if (!driver) return { ok: false, reason: 'driver_not_found' }

  const plan = planChange(driver.payRules, input.effectiveFrom)
  const byId = new Map(driver.payRules.map((rule) => [rule.id, rule]))
  const pick = (ids: readonly string[]) =>
    ids.map((id) => byId.get(id)!).filter(Boolean)

  const [drafts, postedKept] = await Promise.all([
    tx.settlement.findMany({
      where: {
        driverId: driver.id,
        status: 'DRAFT',
        importedFrom: null,
        periodEnd: { gte: plan.from },
        batch: {
          deletedAt: null,
          importedFrom: null,
          status: { in: ['DRAFT', 'PARTIAL'] },
        },
      },
      select: {
        batch: {
          select: {
            id: true,
            batchNumber: true,
            periodStart: true,
            periodEnd: true,
          },
        },
      },
    }),
    tx.settlement.count({
      where: {
        driverId: driver.id,
        status: { in: ['APPROVED', 'PAID'] },
        periodEnd: { gte: plan.from },
      },
    }),
  ])

  const batches = new Map<string, ChangeBatch>()
  for (const draft of drafts) {
    const batch = draft.batch
    if (!batch || batches.has(batch.id)) continue
    batches.set(batch.id, {
      batchId: batch.id,
      batchNumber: batch.batchNumber,
      periodStart: batch.periodStart,
      periodEnd: batch.periodEnd,
    })
  }

  const preview: ChangePreview = {
    from: plan.from,
    until: plan.effectiveTo,
    trimmed: pick(plan.trim),
    replaced: pick(plan.replace),
    next: plan.nextId ? (byId.get(plan.nextId) ?? null) : null,
    batches: [...batches.values()].sort(
      (a, b) => a.periodStart.getTime() - b.periodStart.getTime(),
    ),
    postedKept,
  }

  if (!options.confirm) {
    return { ok: true, applied: false, ruleId: null, preview }
  }

  const saved = await saveDriverPayRule(tx, driver.id, input)
  if (!saved.ok) return saved
  for (const batch of preview.batches) {
    // Filtered to open live batches above, in this transaction, so a refusal
    // here is a batch that changed under us — say so rather than half-apply.
    const refreshed = await refreshDraft(tx, batch.batchId)
    if (!refreshed.ok) {
      throw new Error(
        `Pay change: batch ${batch.batchNumber ?? batch.batchId} could not be recalculated (${refreshed.reason.kind}).`,
      )
    }
  }
  return { ok: true, applied: true, ruleId: saved.ruleId, preview }
}
