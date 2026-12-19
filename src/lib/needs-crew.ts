import type { TxClient } from './tenancy'
import { PERSON_DRIVER } from './driver-kind'
import { FINISHED } from './dispatch-fields'
import {
  assertAssignable,
  assignmentReason,
  DispatchConflictError,
  loadWindow,
  type DispatchConflict,
} from './dispatch'
import { describeWarnings, dispatchWarnings } from './compliance'
import { applyAssignmentStatus } from './load-status'
import { saveTripCrewAlias } from './trips-crew-alias'
import { tractorValues } from './trips-crew'

// ---------------------------------------------------------------------------
// ALL LOADS → NEEDS CREW: PUTTING THE CREW ON AFTERWARDS (TMS §6.7 v11.76,
// owner's brief 2026-12-19).
//
// A Relay trip whose driver or truck the file named and Zebra could not seat
// imports anyway, with the seat empty. This is where the seat is filled — one
// load from its row, or many from the bar — and where the name the file used
// is REMEMBERED, so the next file seats it by itself.
//
// ── EMPTY SEATS ONLY ──────────────────────────────────────────────────────
//
// A seat already filled is never moved here; changing a driver who is on a
// load is the load's own edit.
//
// ── TWO PATHS, BY WHETHER THE FREIGHT HAS RUN ─────────────────────────────
//
// LIVE freight is a dispatch: `assertAssignable`, then `applyAssignmentStatus`
// — the board's path. FINISHED freight (`FINISHED`: delivered, POD in) is a
// record of who drove, and the dispatch guard refuses true statements about
// it (`stageSeatsCrew`'s comment lists the four), so its seats are written
// directly, as the trips import writes a finished trip's. Both write the
// assignment history row. Compliance expiries warn and do not block (§2.4):
// they come back with the result and are written as the row's reason.
//
// ── WHAT IS REMEMBERED ────────────────────────────────────────────────────
//
// `relayDriverNames` and `relayTractors` are what the last Relay trips file
// named for the load (migration 84). Exactly ONE driver name: assigning a
// driver saves it as an alias. Exactly ONE tractor value: assigning a truck
// saves each of its plates. None or several: nothing — which of two names
// drove is not something to guess.
// ---------------------------------------------------------------------------

export interface CrewChoice {
  loadId: string
  /** Null or blank: leave the driver seat as it is. */
  driverId: string | null
  truckId: string | null
}

export type CrewRefusal =
  | { loadId: string; loadNumber: string; why: 'not_found' }
  | { loadId: string; loadNumber: string; why: 'nothing_to_fill' }
  | { loadId: string; loadNumber: string; why: 'unknown_driver' }
  | { loadId: string; loadNumber: string; why: 'unknown_truck' }
  | {
      loadId: string
      loadNumber: string
      why: 'conflict'
      conflicts: readonly DispatchConflict[]
    }

export interface CrewAssignResult {
  assigned: { loadId: string; loadNumber: string; held: boolean }[]
  refused: CrewRefusal[]
  /** Aliases saved — names and plates the next Relay file will seat. */
  remembered: number
  /** Compliance expiries shown with the result (§2.4), one line per load. */
  warnings: { loadNumber: string; text: string }[]
}

export interface Actor {
  organizationId: string
  userId: string
}

/** The aliases a filled seat earns, from the file's values on the load. */
export function aliasesFor(
  load: {
    relayDriverNames: readonly string[]
    relayTractors: readonly string[]
  },
  filled: { driverId: string | null; truckId: string | null },
): { column: 'driver' | 'truck'; value: string; targetId: string }[] {
  const out: { column: 'driver' | 'truck'; value: string; targetId: string }[] =
    []
  if (filled.driverId !== null && load.relayDriverNames.length === 1) {
    out.push({
      column: 'driver',
      value: load.relayDriverNames[0]!,
      targetId: filled.driverId,
    })
  }
  if (filled.truckId !== null && load.relayTractors.length === 1) {
    for (const plate of tractorValues(load.relayTractors)) {
      out.push({ column: 'truck', value: plate, targetId: filled.truckId })
    }
  }
  return out
}

/**
 * Fill the empty seats of ONE load, inside the caller's transaction. Returns
 * a refusal by name, or what was filled. The caller holds `load:update`.
 */
async function fillOne(
  tx: TxClient,
  actor: Actor,
  choice: CrewChoice,
): Promise<CrewAssignResult> {
  // THIS LOAD'S OWN RESULT, merged by the caller after the commit — so a
  // transaction that is retried cannot count its load twice.
  const result: CrewAssignResult = {
    assigned: [],
    refused: [],
    remembered: 0,
    warnings: [],
  }
  const load = await tx.load.findFirst({
    where: { id: choice.loadId, deletedAt: null, isCancelled: false },
    select: {
      id: true,
      loadNumber: true,
      companyId: true,
      operationalStatus: true,
      driverId: true,
      truckId: true,
      relayDriverNames: true,
      relayTractors: true,
    },
  })
  if (!load) {
    result.refused.push({
      loadId: choice.loadId,
      loadNumber: '',
      why: 'not_found',
    })
    return result
  }
  const named = { loadId: load.id, loadNumber: load.loadNumber }
  const driverId = load.driverId === null ? choice.driverId || null : null
  const truckId = load.truckId === null ? choice.truckId || null : null
  if (driverId === null && truckId === null) {
    result.refused.push({ ...named, why: 'nothing_to_fill' })
    return result
  }
  if (driverId !== null) {
    const driver = await tx.driver.findFirst({
      where: { id: driverId, deletedAt: null, ...PERSON_DRIVER },
      select: { id: true },
    })
    if (!driver) {
      result.refused.push({ ...named, why: 'unknown_driver' })
      return result
    }
  }
  if (truckId !== null) {
    const truck = await tx.truck.findFirst({
      where: { id: truckId, deletedAt: null },
      select: { id: true },
    })
    if (!truck) {
      result.refused.push({ ...named, why: 'unknown_truck' })
      return result
    }
  }

  const seats = {
    driverId: driverId ?? load.driverId,
    truckId: truckId ?? load.truckId,
  }
  const finished = (FINISHED as readonly string[]).includes(
    load.operationalStatus,
  )
  if (!finished) {
    try {
      await assertAssignable(tx, seats, {
        loadId: load.id,
        companyId: load.companyId,
        ...(await loadWindow(tx, load.id)),
      })
    } catch (error) {
      if (error instanceof DispatchConflictError) {
        result.refused.push({
          ...named,
          why: 'conflict',
          conflicts: error.conflicts,
        })
        return result
      }
      throw error
    }
  }

  const warnings = finished
    ? []
    : await dispatchWarnings(tx, {
        truckId: seats.truckId,
        driverId: seats.driverId,
      })
  const reason = assignmentReason({
    compliance: warnings.length > 0 ? describeWarnings(warnings) : null,
    rateConOverride: null,
  })
  if (warnings.length > 0) {
    result.warnings.push({
      loadNumber: load.loadNumber,
      text: describeWarnings(warnings),
    })
  }

  await tx.load.update({
    where: { id: load.id },
    data: {
      ...(driverId !== null ? { driverId } : {}),
      ...(truckId !== null ? { truckId } : {}),
    },
  })
  await tx.loadAssignment.create({
    data: {
      loadId: load.id,
      organizationId: actor.organizationId,
      truckId: seats.truckId,
      driverId: seats.driverId,
      assignedByUserId: actor.userId,
      ...(reason !== null ? { reason } : {}),
    },
  })
  const outcome = finished
    ? null
    : await applyAssignmentStatus(tx, load.id, actor.userId, {
        operationalStatus: load.operationalStatus,
        ...seats,
      })

  for (const alias of aliasesFor(load, { driverId, truckId })) {
    const saved = await saveTripCrewAlias(
      tx,
      actor.organizationId,
      alias,
      actor.userId,
    )
    if (saved.ok) result.remembered += 1
  }
  result.assigned.push({ ...named, held: outcome?.result === 'held' })
  return result
}

/**
 * Fill the empty seats of every load chosen — the row's Assign (one) or the
 * bar's (many). One load refused does not stop the others; each is refused
 * by name. One transaction per load, so a refusal or a failure leaves the
 * loads before it written.
 */
export async function assignNeedsCrew(
  /** One tenant transaction under `load:update`, with who is acting. */
  run: <T>(fn: (tx: TxClient, actor: Actor) => Promise<T>) => Promise<T>,
  choices: readonly CrewChoice[],
): Promise<CrewAssignResult> {
  const result: CrewAssignResult = {
    assigned: [],
    refused: [],
    remembered: 0,
    warnings: [],
  }
  for (const choice of choices) {
    const one = await run((tx, actor) => fillOne(tx, actor, choice))
    result.assigned.push(...one.assigned)
    result.refused.push(...one.refused)
    result.remembered += one.remembered
    result.warnings.push(...one.warnings)
  }
  return result
}

// ── THE FORM (one form for the whole tab) ──────────────────────────────────

/**
 * The tab's form as choices. A row's Assign posts `only=<loadId>` and that
 * row's `driver:<id>` / `truck:<id>`; the bar posts `bulk` with `bulkDriver`
 * / `bulkTruck` and every ticked `load`. A blank select is "leave as is".
 * Pure, so a test reaches it without a session.
 */
export function crewChoicesFrom(
  entries: readonly (readonly [string, string])[],
): CrewChoice[] {
  const get = (key: string) =>
    entries.find(([name]) => name === key)?.[1]?.trim() ?? ''
  const only = get('only')
  if (only !== '') {
    return [
      {
        loadId: only,
        driverId: get(`driver:${only}`) || null,
        truckId: get(`truck:${only}`) || null,
      },
    ]
  }
  if (get('bulk') === '') return []
  const driverId = get('bulkDriver') || null
  const truckId = get('bulkTruck') || null
  const ids = [
    ...new Set(
      entries
        .filter(([name, value]) => name === 'load' && value.trim() !== '')
        .map(([, value]) => value.trim()),
    ),
  ]
  return ids.map((loadId) => ({ loadId, driverId, truckId }))
}

// ── WHAT THE TAB READS BESIDE THE LIST ─────────────────────────────────────

export interface CrewOption {
  id: string
  label: string
}

export interface NeedsCrewExtras {
  /** Per load on the page: its seats and what the file named. */
  loads: Record<
    string,
    {
      hasDriver: boolean
      hasTruck: boolean
      relayDriverNames: string[]
      relayTractors: string[]
    }
  >
  drivers: CrewOption[]
  trucks: CrewOption[]
}

/**
 * Three statements, on this tab only: the page's loads' seats and file crew,
 * the drivers, the trucks. Inactive drivers are offered and marked — who
 * drove a finished trip drove it; a live load refuses them by name.
 */
export async function readNeedsCrewExtras(
  tx: TxClient,
  loadIds: readonly string[],
  inactive: string,
): Promise<NeedsCrewExtras> {
  const [loads, drivers, trucks] = await Promise.all([
    loadIds.length === 0
      ? []
      : tx.load.findMany({
          where: { id: { in: [...loadIds] } },
          select: {
            id: true,
            driverId: true,
            truckId: true,
            relayDriverNames: true,
            relayTractors: true,
          },
        }),
    tx.driver.findMany({
      where: { deletedAt: null, ...PERSON_DRIVER },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
      select: { id: true, firstName: true, lastName: true, status: true },
    }),
    tx.truck.findMany({
      where: { deletedAt: null },
      orderBy: { unitNumber: 'asc' },
      select: { id: true, unitNumber: true, plate: true },
    }),
  ])
  return {
    loads: Object.fromEntries(
      loads.map((load) => [
        load.id,
        {
          hasDriver: load.driverId !== null,
          hasTruck: load.truckId !== null,
          relayDriverNames: load.relayDriverNames,
          relayTractors: load.relayTractors,
        },
      ]),
    ),
    drivers: drivers.map((driver) => ({
      id: driver.id,
      label: `${driver.firstName} ${driver.lastName}${
        driver.status === 'INACTIVE' ? ` ${inactive}` : ''
      }`,
    })),
    trucks: trucks.map((truck) => ({
      id: truck.id,
      label: truck.plate
        ? `${truck.unitNumber} · ${truck.plate}`
        : truck.unitNumber,
    })),
  }
}
