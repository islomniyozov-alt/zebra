import type { Prisma } from '@/generated/prisma/client'
import { syncBatchStatus } from './batch-status'
import { chargeScopeWhere } from './charge-scope'

type TxClient = Prisma.TransactionClient

// ---------------------------------------------------------------------------
// WHAT POSTING A BATCH STATEMENT DOES, AND WHAT UNPOSTING UNDOES (TMS §6.2.10
// part 10, v11.78; owner's brief 2026-12-20).
//
// ONE STEP, TWO DIRECTIONS. Posting moves the escrow the statement held, claims
// the fuel and toll transactions it charged, and marks taken the one-time
// charges its batch took. Until v11.78 only `finaliseBatch` did that; a single
// Post from the statement page or the statements grid changed the status and
// nothing else, so the escrow ledger never heard about a statement posted one
// at a time. Both paths now call `applyPostEffects`, and Unpost calls
// `undoPostEffects`, which removes exactly the same rows — so Post, Unpost,
// Post leaves the ledger where one Post would have.
//
// THE ROWS ARE FOUND THE SAME WAY BOTH TIMES: escrow and transactions by the
// statement they point at, charges by driver, the batch's period and the
// batch's authority (`chargeScopeWhere`, MONEY-DESIGN §4). Two batches of one
// scope never overlap (the overlap ruling), so no other statement's charge is
// in that set.
// ---------------------------------------------------------------------------

export interface PostScope {
  organizationId: string
  companyId: string | null
  periodStart: Date
  periodEnd: Date
}

export interface PostedStatement {
  id: string
  driverId: string
  deductionLines: readonly { type: string; totalCents: number }[]
}

/** Post's side of the ledger, for ONE statement, inside the caller's tx. */
export async function applyPostEffects(
  tx: TxClient,
  batch: PostScope,
  settlement: PostedStatement,
): Promise<void> {
  // ESCROW MOVES AT POST AND ONLY AT POST. A draft that incremented the ledger
  // would let refreshing a draft three times hold three weeks of escrow off one
  // week's pay.
  const escrow = settlement.deductionLines
    .filter((line) => line.type === 'Escrow')
    .reduce((sum, line) => sum + Math.abs(line.totalCents), 0)
  if (escrow > 0) {
    await tx.driverEscrowEntry.create({
      data: {
        organizationId: batch.organizationId,
        driverId: settlement.driverId,
        amountCents: escrow,
        settlementId: settlement.id,
        occurredAt: batch.periodEnd,
      },
    })
  }

  // The one-offs this statement took, marked so no later batch takes them
  // again — and only this authority's (MONEY-DESIGN §4).
  await tx.settlementCharge.updateMany({
    where: {
      driverId: settlement.driverId,
      settledAt: null,
      appliesOn: { gte: batch.periodStart, lte: batch.periodEnd },
      ...chargeScopeWhere(batch.companyId),
    },
    data: { settledAt: new Date() },
  })

  // §6.2.3: `settlementId` on a transaction is the record that it has been
  // charged once, pointing at the one document that charged it.
  const claim = {
    driverId: settlement.driverId,
    deletedAt: null,
    settlementId: null,
  }
  await Promise.all([
    tx.fuelTransaction.updateMany({
      where: {
        ...claim,
        purchasedAt: { gte: batch.periodStart, lte: batch.periodEnd },
      },
      data: { settlementId: settlement.id },
    }),
    tx.tollTransaction.updateMany({
      where: {
        ...claim,
        incurredAt: { gte: batch.periodStart, lte: batch.periodEnd },
      },
      data: { settlementId: settlement.id },
    }),
  ])
}

/** Unpost's side: exactly the rows `applyPostEffects` wrote, released. */
export async function undoPostEffects(
  tx: TxClient,
  batch: PostScope,
  settlement: { id: string; driverId: string },
): Promise<void> {
  await tx.driverEscrowEntry.deleteMany({
    where: { settlementId: settlement.id },
  })
  await tx.settlementCharge.updateMany({
    where: {
      driverId: settlement.driverId,
      settledAt: { not: null },
      appliesOn: { gte: batch.periodStart, lte: batch.periodEnd },
      ...chargeScopeWhere(batch.companyId),
    },
    data: { settledAt: null },
  })
  await Promise.all([
    tx.fuelTransaction.updateMany({
      where: { settlementId: settlement.id },
      data: { settlementId: null },
    }),
    tx.tollTransaction.updateMany({
      where: { settlementId: settlement.id },
      data: { settlementId: null },
    }),
  ])
}

export type UnpostRefusal =
  | 'not_found'
  /** Datatruck history (§6.2.10 part 9) is read-only. */
  | 'imported'
  /** Paid is money that left: adjust the next statement instead. */
  | 'paid'
  /** Already Unposted, or void. */
  | 'not_posted'

/**
 * POSTED → UNPOSTED (§6.2.10 part 10). The statement keeps its number and its
 * id; its figures are untouched until somebody changes something, and then it
 * is recomputed as any draft is. The batch's status is derived again.
 */
export async function unpostStatement(
  tx: TxClient,
  settlementId: string,
  userId: string | null,
): Promise<{ ok: true } | { ok: false; reason: UnpostRefusal }> {
  const settlement = await tx.settlement.findFirst({
    where: { id: settlementId, deletedAt: null },
    select: {
      id: true,
      driverId: true,
      status: true,
      importedFrom: true,
      batch: {
        select: {
          id: true,
          organizationId: true,
          companyId: true,
          periodStart: true,
          periodEnd: true,
          importedFrom: true,
        },
      },
    },
  })
  if (!settlement) return { ok: false, reason: 'not_found' }
  if (settlement.importedFrom !== null || settlement.batch?.importedFrom) {
    return { ok: false, reason: 'imported' }
  }
  if (settlement.status === 'PAID') return { ok: false, reason: 'paid' }
  if (settlement.status !== 'APPROVED') {
    return { ok: false, reason: 'not_posted' }
  }

  if (settlement.batch) {
    await undoPostEffects(tx, settlement.batch, settlement)
  }
  await tx.settlement.update({
    where: { id: settlement.id },
    data: { status: 'DRAFT', approvedAt: null, approvedByUserId: null },
  })
  if (settlement.batch) {
    await syncBatchStatus(tx, settlement.batch.id, userId)
  }
  return { ok: true }
}

// ── HISTORY: WHO POSTED, UNPOSTED AND PAID IT (§6.2.10 part 10) ───────────
//
// PURE. The audit log's status changes, in time order, as the statement page
// prints them. A post that follows an unpost is "Posted again".

export type StatementEventKind = 'posted' | 'reposted' | 'unposted' | 'paid'

export interface StatementEvent {
  kind: StatementEventKind
  at: Date
  /** Name or email; null for a write nobody was signed in for. */
  actor: string | null
}

export function statementHistory(
  rows: readonly {
    at: Date
    from: string | null
    to: string | null
    actor: string | null
  }[],
): StatementEvent[] {
  const events: StatementEvent[] = []
  let unposted = false
  for (const row of [...rows].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    if (row.to === 'APPROVED' && row.from === 'DRAFT') {
      events.push({
        kind: unposted ? 'reposted' : 'posted',
        at: row.at,
        actor: row.actor,
      })
    } else if (row.from === 'APPROVED' && row.to === 'DRAFT') {
      unposted = true
      events.push({ kind: 'unposted', at: row.at, actor: row.actor })
    } else if (row.to === 'PAID') {
      events.push({ kind: 'paid', at: row.at, actor: row.actor })
    }
  }
  return events
}

// ── NET PAY, IN THE BRIEF'S OWN TERMS (§6.2.10 part 10) ──────────────────
//
// PURE, and built from the statement's STORED LINES — not from its stored
// totals — so a test can hold the stored `netCents` against it on a statement
// posted, unposted, given an addition and posted again:
//
//   net = earnings + additions − deductions − advances − fuel − tolls
//
// Earnings are the trip lines. A positive line is an addition, and so are the
// two summary figures the engine keeps without a line (an advance paid out,
// a reimbursement). A negative line is fuel (`Fuel`), tolls (`Tolls`), an
// advance taken back (`Advance`), or a deduction — every other label.

export interface NetPayParts {
  earningsCents: number
  additionsCents: number
  deductionsCents: number
  advancesCents: number
  fuelCents: number
  tollsCents: number
  netCents: number
}

export function netPayFrom(input: {
  loadLineAmounts: readonly number[]
  lines: readonly { type: string; totalCents: number }[]
  /** Stored summary figures that have no line (positive, paid out). */
  advancesPaidCents: number
  reimbursementsCents: number
}): NetPayParts {
  const sum = (values: readonly number[]) =>
    values.reduce((total, value) => total + value, 0)
  const off = (keep: (type: string) => boolean) =>
    -sum(
      input.lines
        .filter((line) => line.totalCents < 0 && keep(line.type))
        .map((line) => line.totalCents),
    )
  const earningsCents = sum(input.loadLineAmounts)
  const additionsCents =
    sum(
      input.lines
        .filter((line) => line.totalCents > 0)
        .map((line) => line.totalCents),
    ) +
    input.advancesPaidCents +
    input.reimbursementsCents
  const fuelCents = off((type) => type === 'Fuel')
  const tollsCents = off((type) => type === 'Tolls')
  const advancesCents = off((type) => type === 'Advance')
  const deductionsCents = off(
    (type) => type !== 'Fuel' && type !== 'Tolls' && type !== 'Advance',
  )
  return {
    earningsCents,
    additionsCents,
    deductionsCents,
    advancesCents,
    fuelCents,
    tollsCents,
    netCents:
      earningsCents +
      additionsCents -
      deductionsCents -
      advancesCents -
      fuelCents -
      tollsCents,
  }
}
