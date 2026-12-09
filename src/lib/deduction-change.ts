import type { TxClient } from './tenancy'
import {
  closeRecurringDeduction,
  saveRecurringDeduction,
  updateRecurringDeduction,
  type CloseDeductionResult,
  type SaveDeductionInput,
  type SaveDeductionResult,
  type UpdateDeductionResult,
} from './driver-deductions'
import { refreshDraft } from './settlement-batch'

// ---------------------------------------------------------------------------
// A DEDUCTION CHANGE REACHES THE NEXT UNPOSTED STATEMENT BY ITSELF (TMS §6.4
// part 2 v11.66; owner's bug report 2026-12-09).
//
// `driver-deductions.ts` writes the row. Until v11.66 that was all a Save did,
// and an Unposted draft computed before it went on printing $0.00 in the
// deductions column until somebody pressed that batch's Refresh — which
// nobody on the driver's page knows to do. So Save, Edit and End here write
// the row and then refresh, in the same transaction, every open live batch
// the deduction's days touch: the pattern `pay-rule-change.ts` set for pay.
//
// WHICH BATCHES. Unposted or Partial posted, not deleted, not imported (an
// imported batch is Datatruck's history and never recomputed), whose authority
// is the driver's or every authority, and whose period overlaps the days the
// change affects. `refreshDraft` deletes only DRAFT statements, so a posted
// one in a Partial batch keeps its figures.
// ---------------------------------------------------------------------------

export interface RefreshedBatch {
  batchId: string
  batchNumber: string | null
  periodStart: Date
  periodEnd: Date
}

/** The open live batches a span of days touches, for a driver's authority. */
export async function openBatchesTouching(
  tx: TxClient,
  driverId: string,
  span: { from: Date; to: Date | null },
): Promise<RefreshedBatch[]> {
  const driver = await tx.driver.findFirst({
    where: { id: driverId },
    select: { companyId: true },
  })
  if (!driver) return []
  const batches = await tx.settlementBatch.findMany({
    where: {
      deletedAt: null,
      importedFrom: null,
      status: { in: ['DRAFT', 'PARTIAL'] },
      periodEnd: { gte: span.from },
      ...(span.to ? { periodStart: { lte: span.to } } : {}),
      OR: [{ companyId: null }, { companyId: driver.companyId }],
    },
    orderBy: [{ periodStart: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      batchNumber: true,
      periodStart: true,
      periodEnd: true,
    },
  })
  return batches.map((batch) => ({
    batchId: batch.id,
    batchNumber: batch.batchNumber,
    periodStart: batch.periodStart,
    periodEnd: batch.periodEnd,
  }))
}

async function refreshAll(
  tx: TxClient,
  batches: readonly RefreshedBatch[],
): Promise<void> {
  for (const batch of batches) {
    // Filtered to open live batches in this transaction, so a refusal is a
    // batch that changed under us — say so rather than half-apply.
    const refreshed = await refreshDraft(tx, batch.batchId)
    if (!refreshed.ok) {
      throw new Error(
        `Deduction change: batch ${batch.batchNumber ?? batch.batchId} could not be recalculated (${refreshed.reason.kind}).`,
      )
    }
  }
}

export type DeductionChange<T> = T & { refreshed: RefreshedBatch[] }

/** Add a deduction, then recalculate the Unposted drafts its days touch. */
export async function saveDeduction(
  tx: TxClient,
  driverId: string,
  input: SaveDeductionInput,
): Promise<DeductionChange<SaveDeductionResult>> {
  const saved = await saveRecurringDeduction(tx, driverId, input)
  if (!saved.ok) return { ...saved, refreshed: [] }
  const batches = await openBatchesTouching(tx, driverId, {
    from: input.effectiveFrom,
    to: input.effectiveTo ?? null,
  })
  await refreshAll(tx, batches)
  return { ...saved, refreshed: batches }
}

/** Change a deduction's figures, then recalculate what its days touch. */
export async function editDeduction(
  tx: TxClient,
  deductionId: string,
  patch: Parameters<typeof updateRecurringDeduction>[2],
): Promise<DeductionChange<UpdateDeductionResult>> {
  const updated = await updateRecurringDeduction(tx, deductionId, patch)
  if (!updated.ok) return { ...updated, refreshed: [] }
  const row = await tx.recurringDeduction.findFirstOrThrow({
    where: { id: deductionId },
    select: { driverId: true, effectiveFrom: true, effectiveTo: true },
  })
  const batches = await openBatchesTouching(tx, row.driverId, {
    from: row.effectiveFrom,
    to: row.effectiveTo,
  })
  await refreshAll(tx, batches)
  return { ...updated, refreshed: batches }
}

/**
 * End a deduction on a date, then recalculate the drafts that no longer carry
 * it: every open batch whose period ends on or after the end date.
 */
export async function endDeduction(
  tx: TxClient,
  deductionId: string,
  on: Date,
): Promise<DeductionChange<CloseDeductionResult>> {
  const closed = await closeRecurringDeduction(tx, deductionId, on)
  if (!closed.ok) return { ...closed, refreshed: [] }
  const row = await tx.recurringDeduction.findFirstOrThrow({
    where: { id: deductionId },
    select: { driverId: true },
  })
  const batches = await openBatchesTouching(tx, row.driverId, {
    from: on,
    to: null,
  })
  await refreshAll(tx, batches)
  return { ...closed, refreshed: batches }
}
