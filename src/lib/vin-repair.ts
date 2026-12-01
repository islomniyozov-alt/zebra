import { findDuplicateVins, retireAsset, type DuplicateVin } from './fleet'
import type { TxClient } from './tenancy'

// ---------------------------------------------------------------------------
// ONE VIN, ONE LIVE UNIT: THE REPAIR (TMS §6.5 part 6, v11.61).
//
// Truck 1024 on dev was two live rows with one VIN, one under Dolphins and one
// under RAM Haulage, and Transfer could not move either into the other's
// authority. Add, Edit and Restore now refuse such a VIN; this removes the
// duplicates that were written before they did.
//
// KEEP THE UNIT WITH HISTORY (owner's ruling 2026-12-01): the most rows that
// name it — loads, load assignments, documents, compliance items, inspections
// and maintenance — and on a tie the OLDEST. The rest are removed through
// `retireAsset`, the record's own Remove, which closes the open period at
// the same instant. A duplicate that an open load names is left, and named,
// because removing it would take the truck off freight that is moving.
//
// The script (`scripts/repair-duplicate-vins.ts`) picks the database, names
// the tenant and prints; the rule is here, where the integration test reaches
// it.
// ---------------------------------------------------------------------------

export const VIN_REPAIR_RULING = "owner's ruling 2026-12-01"

export interface VinRepairUnit {
  id: string
  unitNumber: string
  companyName: string
  createdAt: Date
  /** Rows that name this unit — the "history" the keep rule counts. */
  history: number
  /** Load numbers of open loads that name it. */
  openLoads: string[]
}

export interface VinRepairGroup {
  kind: DuplicateVin['kind']
  vin: string
  keep: VinRepairUnit
  remove: VinRepairUnit[]
  /** Duplicates an open load names: left live, by name. */
  left: VinRepairUnit[]
}

export interface VinRepairPlan {
  groups: VinRepairGroup[]
  /** Units actually removed — 0 on a preview. */
  written: number
  /** Duplicate VINs remaining after the write; null on a preview. */
  after: number | null
}

const HISTORY_COUNT = {
  loads: true,
  assignments: true,
  documents: true,
  complianceItems: true,
  inspections: true,
  maintenance: true,
} as const

const OPEN_LOAD = {
  deletedAt: null,
  isCancelled: false,
  operationalStatus: { notIn: ['DELIVERED' as const, 'POD_RECEIVED' as const] },
}

async function describe(
  tx: TxClient,
  group: DuplicateVin,
): Promise<VinRepairUnit[]> {
  const ids = group.units.map((unit) => unit.id)
  const counts =
    group.kind === 'truck'
      ? await tx.truck.findMany({
          where: { id: { in: ids } },
          select: { id: true, _count: { select: HISTORY_COUNT } },
        })
      : await tx.trailer.findMany({
          where: { id: { in: ids } },
          select: { id: true, _count: { select: HISTORY_COUNT } },
        })
  const historyById = new Map(
    counts.map((row) => [
      row.id,
      Object.values(row._count).reduce((sum, n) => sum + n, 0),
    ]),
  )
  const loads = await tx.load.findMany({
    where:
      group.kind === 'truck'
        ? { ...OPEN_LOAD, truckId: { in: ids } }
        : { ...OPEN_LOAD, trailerId: { in: ids } },
    select: { truckId: true, trailerId: true, loadNumber: true },
    orderBy: { loadNumber: 'asc' },
  })
  return group.units.map((unit) => ({
    ...unit,
    history: historyById.get(unit.id) ?? 0,
    openLoads: loads
      .filter(
        (load) =>
          (group.kind === 'truck' ? load.truckId : load.trailerId) === unit.id,
      )
      .map((load) => load.loadNumber),
  }))
}

/**
 * Which unit stays: the most history, then the oldest. Pure, so the rule is
 * pinned in a node test without a database.
 */
export function chooseKeeper<
  T extends { history: number; createdAt: Date; id: string },
>(units: readonly T[]): T {
  const sorted = [...units].sort(
    (a, b) =>
      b.history - a.history ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      a.id.localeCompare(b.id),
  )
  const keeper = sorted[0]
  if (!keeper) throw new Error('chooseKeeper: no units')
  return keeper
}

/** The plan alone: nothing is written. */
export async function planVinRepair(tx: TxClient): Promise<VinRepairGroup[]> {
  const groups: VinRepairGroup[] = []
  for (const duplicate of await findDuplicateVins(tx)) {
    const units = await describe(tx, duplicate)
    const keep = chooseKeeper(units)
    const others = units.filter((unit) => unit.id !== keep.id)
    groups.push({
      kind: duplicate.kind,
      vin: duplicate.vin,
      keep,
      remove: others.filter((unit) => unit.openLoads.length === 0),
      left: others.filter((unit) => unit.openLoads.length > 0),
    })
  }
  return groups
}

/** The line appended to a removed duplicate's notes. */
export function vinRepairNote(
  now: Date,
  keep: { unitNumber: string; companyName: string },
): string {
  return `Removed ${now.toISOString().slice(0, 10)}: duplicate VIN of unit ${keep.unitNumber} under ${keep.companyName} (${VIN_REPAIR_RULING})`
}

/**
 * Remove the duplicates — or only say which would go.
 *
 * PREVIEW BY DEFAULT: `write: false` returns the plan with `after` null.
 * `write: true` appends the reason to each removed unit's notes and removes
 * it through `retireAsset`, in the caller's transaction, whose attribution
 * the audit log records. A second run finds nothing and writes nothing.
 */
export async function repairDuplicateVins(
  tx: TxClient,
  options: { write: boolean; now: Date },
): Promise<VinRepairPlan> {
  const groups = await planVinRepair(tx)
  if (!options.write) return { groups, written: 0, after: null }

  let written = 0
  for (const group of groups) {
    for (const unit of group.remove) {
      const note = vinRepairNote(options.now, group.keep)
      if (group.kind === 'truck') {
        const current = await tx.truck.findUnique({
          where: { id: unit.id },
          select: { notes: true },
        })
        await tx.truck.update({
          where: { id: unit.id },
          data: { notes: joinNote(current?.notes, note) },
        })
      } else {
        const current = await tx.trailer.findUnique({
          where: { id: unit.id },
          select: { notes: true },
        })
        await tx.trailer.update({
          where: { id: unit.id },
          data: { notes: joinNote(current?.notes, note) },
        })
      }
      await retireAsset(tx, group.kind, unit.id)
      written += 1
    }
  }
  return { groups, written, after: (await findDuplicateVins(tx)).length }
}

function joinNote(existing: string | null | undefined, note: string): string {
  return [existing?.trim(), note]
    .filter((part) => part && part !== '')
    .join('\n')
}
