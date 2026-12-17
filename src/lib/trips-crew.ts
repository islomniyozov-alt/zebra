// ---------------------------------------------------------------------------
// WHO THE RELAY FILE PUTS IN THE SEATS, AND WHEN IT REFUSES TO SAY.
//
// Owner's ruling, 2026-09-27: a bulk completed Relay file seats the driver and
// the truck from its own columns, by unique name and unique unit.
//
// ── THIS SUPERSEDES RULE 7, WHICH SAID SO ITSELF ──────────────────────────
//
// `trips-writer.ts` carried "driver or truck. Rule 7: the CSV's names are
// informational until name-matching is its own ruled feature." The names were
// parsed, shown in the preview, and never written. This ruling is that feature,
// which is the condition Rule 7 named for its own replacement — so the rule is
// superseded rather than broken, and the note there now points here.
//
// ── THE SAME THREE REFUSALS AS `crewFillFor` ──────────────────────────────
//
// The Datatruck importer's crew rule refuses a name matching nobody, a name
// matching two people, and a person already in the other seat. This does the
// same for the same reason: a seat filled by a guess is money paid to somebody
// who did not drive, and the driver finds out on Friday. Two importers, one
// posture, and the posture is stated in both places rather than inferred.
//
// ── A TRIP CARRYING TWO NAMES IS NOT A TEAM ───────────────────────────────
//
// `PlannedTrip.driverNames` is the DISTINCT set across the trip's usable legs,
// so two names means the legs disagree about who drove — a relay handoff, or a
// file covering a driver change mid-trip. That is not the same fact as a team
// run, which the Datatruck export states per load in its own `Co-Driver`
// column. Seating either of them would be a guess about which, so the trip is
// refused and both names are reported.
//
// MEASURED on `Trips - 2026-09-24T090710.426.csv`: 200 rows, 152 trips, and the
// file's own `Transit Operator Type` calls 198 rows Single Driver and 2 Team
// Driver — so the ambiguous case is rare and real, and worth naming rather than
// resolving.
// ---------------------------------------------------------------------------

import { matchByKeys, plateKey, type MatchKey } from './ordered-match'
import { nameKey } from './name-key'

/**
 * WHETHER A TRIP AT THIS STAGE GETS ITS CREW FROM THE FILE.
 *
 * ── ONLY A FINISHED TRIP, AND THE REASON IS THE DISPATCH GUARD ────────────
 *
 * The ruling is about bulk COMPLETED files, and the restriction is not mere
 * literalism. Writing a seat onto live freight is a dispatch, and a dispatch
 * runs `assertAssignable`: no INACTIVE driver, no SOLD truck, no asset whose
 * open assignment period is at another company, no overlapping load. Those
 * rules are correct about a plan.
 *
 * A COMPLETED ROW IS NOT A PLAN. It says who drove, past tense, and every one
 * of those four guards would refuse a true statement about it:
 *
 *   * roster-INACTIVE is admitted by ruling (2026-09-25) — "who drove it drove
 *     it", and the exclusion lives on new dispatch only;
 *   * a month's export names drivers across six companies while the import form
 *     picks one, so `other_authority` would refuse most of the file;
 *   * two of a driver's finished trips in one week overlap on paper, because
 *     their clocks came from two different exports.
 *
 * A bulk import is one transaction, so one refusal loses the file. So finished
 * trips get their seats written directly and live ones keep Rule 7's posture:
 * the names are shown and a human dispatches. The preview says which.
 */
export function stageSeatsCrew(stage: string): boolean {
  return stage === 'finished'
}

/**
 * THE TRUCK SEAT'S KEYS, IN ORDER (MONEY-DESIGN §2, amended 2026-11-17).
 *
 * `Tractor Vehicle ID` is tried as a unit number first — the 2026-09-27
 * ruling's key — and, only when no unit matches, as a licence plate: current
 * plate or plate history, normalised by `plateKey`. The first key that finds
 * anything decides (`matchByKeys`); two trucks on it is a refusal naming both.
 */
export const TRUCK_KEYS = ['unit', 'plate'] as const
export type TruckKey = (typeof TRUCK_KEYS)[number]

/** What the file's columns resolve to for one trip. */
export type CrewSeat =
  | {
      kind: 'seated'
      driverId: string | null
      truckId: string | null
      /**
       * Which key seated the truck; `alias` when a person chose it on an
       * earlier preview (migration 80); null when no truck was seated.
       */
      truckKey: TruckKey | 'alias' | null
    }
  | { kind: 'refused'; reasons: CrewRefusal[] }

export interface CrewRefusal {
  /** `driver` or `truck`, so a report can group them. */
  column: 'driver' | 'truck'
  /** Exactly what the file said, for a report that names it. */
  value: string
  why: 'matches_nobody' | 'matches_two' | 'file_disagrees'
  /** The truck key that found two trucks — `plate` reads "by plate". */
  key?: TruckKey
  /**
   * AMBIGUOUS BY NAME: the units a plate landed on, so the refusal says which
   * two trucks share it rather than only that two do.
   */
  candidates?: string[]
  /**
   * The ids behind `candidates` (or the two drivers on one name), so the
   * preview can offer each with Use this (TMS §7.15 part 2).
   */
  candidateIds?: string[]
}

/** A driver or truck as the preview names it — "Name (inactive)", "1047 · P1270460". */
export interface CrewTarget {
  id: string
  label: string
  /** A driver whose roster status is INACTIVE. Always false for a truck. */
  inactive: boolean
}

/**
 * WHAT A PERSON CHOSE FOR A FILE VALUE (migration 80, TMS §7.15 part 2).
 * `id` null is Leave unseated: the value seats nobody and is not asked again.
 */
export interface CrewAlias {
  id: string | null
}

export interface CrewResolvers {
  /**
   * The alias a person saved for this value, if any — read BEFORE any name or
   * plate, so a choice made on one file decides the next.
   */
  aliasFor?: (
    column: 'driver' | 'truck',
    value: string,
  ) => CrewAlias | undefined
  /** Every driver id this name resolves to. Empty, one, or several. */
  driverIdsFor: (name: string) => readonly string[]
  /** Every truck id this unit number resolves to. */
  truckIdsFor: (unit: string) => readonly string[]
  /**
   * Every truck id this plate resolves to — current plate or plate history,
   * compared by `plateKey`. Absent: the plate key finds nothing.
   */
  truckIdsByPlate?: (plate: string) => readonly string[]
  /** A truck's unit number, to name the candidates of an ambiguous plate. */
  truckUnitOf?: (truckId: string) => string
  /** How the preview names a driver or truck id. */
  targetOf?: (column: 'driver' | 'truck', id: string) => CrewTarget
  /** The roster's closest match for an unmatched value, if any is close. */
  closestFor?: (column: 'driver' | 'truck', value: string) => CrewTarget | null
}

/**
 * ONE TRACTOR CELL MAY NAME SEVERAL VALUES. "P1270469 / 426544" is two plates
 * (TMS §7.15 part 2); any of them may match.
 */
export function tractorValues(values: readonly string[]): string[] {
  const out: string[] = []
  for (const value of values) {
    for (const part of value.split('/')) {
      const v = part.trim()
      if (v !== '' && !out.some((seen) => plateKey(seen) === plateKey(v))) {
        out.push(v)
      }
    }
  }
  return out
}

/**
 * Seat the driver and the truck a Relay trip names, or refuse and say why.
 *
 * BOTH SEATS ARE DECIDED INDEPENDENTLY and a refusal on one does not lose the
 * other: a trip whose truck is ambiguous still seats its driver, because the
 * driver is who gets paid and the truck is a link. The refusals accumulate so
 * the preview can name every one.
 *
 * AN EMPTY COLUMN IS NOT A REFUSAL. 7 of the fixture's 200 rows carry no driver
 * name and 9 no tractor; a file that simply does not say is not a file saying
 * something wrong, and counting it as a refusal would bury the nine that are.
 */
export function crewSeatFor(
  trip: { driverNames: readonly string[]; tractorIds: readonly string[] },
  resolve: CrewResolvers,
): CrewSeat {
  const reasons: CrewRefusal[] = []

  const driverId = pick(
    trip.driverNames,
    'driver',
    resolve.driverIdsFor,
    reasons,
    resolve.aliasFor,
  )
  const truck = pickTruck(trip.tractorIds, resolve, reasons)

  if (reasons.length > 0) return { kind: 'refused', reasons }
  return {
    kind: 'seated',
    driverId,
    truckId: truck?.id ?? null,
    truckKey: truck?.key ?? null,
  }
}

/**
 * The truck seat through the ordered keys. The same three refusals as a name
 * — the file disagreeing with itself, nobody, two — and a plate's two are
 * named by unit.
 */
function pickTruck(
  values: readonly string[],
  resolve: CrewResolvers,
  reasons: CrewRefusal[],
): { id: string; key: TruckKey | 'alias' } | null {
  // A LIST, NOT A DISAGREEMENT (TMS §7.15 part 2). A slashed cell or legs that
  // name different values are each tried; the trip seats when every value that
  // matches lands on the SAME truck. A value that matches nobody does not veto
  // one that does — "match either" — but is still named if nothing matched.
  const named = tractorValues(values)
  if (named.length === 0) return null
  const keys: MatchKey<TruckKey>[] = [
    { key: 'unit', idsFor: resolve.truckIdsFor },
    { key: 'plate', idsFor: resolve.truckIdsByPlate ?? (() => []) },
  ]
  const hits: { id: string; key: TruckKey | 'alias' }[] = []
  const nobody: string[] = []
  for (const value of named) {
    const alias = resolve.aliasFor?.('truck', value)
    if (alias !== undefined) {
      if (alias.id !== null) hits.push({ id: alias.id, key: 'alias' })
      continue
    }
    const match = matchByKeys(value, keys)
    if (match.kind === 'one') {
      hits.push({ id: match.id, key: match.key })
    } else if (match.kind === 'none') {
      nobody.push(value)
    } else {
      reasons.push({
        column: 'truck',
        value,
        why: 'matches_two',
        key: match.key,
        candidates: match.ids.map((id) => resolve.truckUnitOf?.(id) ?? id),
        candidateIds: [...match.ids],
      })
      return null
    }
  }
  const distinct = [...new Set(hits.map((hit) => hit.id))]
  if (distinct.length === 1) return hits[0]!
  if (distinct.length > 1) {
    reasons.push({
      column: 'truck',
      value: named.join(' / '),
      why: 'file_disagrees',
      candidates: distinct.map((id) => resolve.truckUnitOf?.(id) ?? id),
      candidateIds: distinct,
    })
    return null
  }
  for (const value of nobody) {
    reasons.push({ column: 'truck', value, why: 'matches_nobody' })
  }
  return null
}

function pick(
  values: readonly string[],
  column: 'driver' | 'truck',
  idsFor: (value: string) => readonly string[],
  reasons: CrewRefusal[],
  aliasFor?: CrewResolvers['aliasFor'],
): string | null {
  const named = values.map((value) => value.trim()).filter((v) => v !== '')
  if (named.length === 0) return null

  // THE FILE DISAGREEING WITH ITSELF IS ITS OWN REFUSAL, distinct from a name
  // that cannot be found. One is a data question for the fleet and the other is
  // a roster question for the office.
  if (named.length > 1) {
    reasons.push({ column, value: named.join(' / '), why: 'file_disagrees' })
    return null
  }

  const only = named[0]!
  // A PERSON'S CHOICE FIRST (migration 80). Leave unseated seats nobody and
  // is not a refusal: somebody already answered it.
  const alias = aliasFor?.(column, only)
  if (alias !== undefined) return alias.id
  const hits = idsFor(only)
  if (hits.length === 0) {
    reasons.push({ column, value: only, why: 'matches_nobody' })
    return null
  }
  if (hits.length > 1) {
    reasons.push({
      column,
      value: only,
      why: 'matches_two',
      candidateIds: [...hits],
    })
    return null
  }
  return hits[0]!
}

/** One row of the preview's crew list: a distinct value still unmatched. */
export interface CrewGroup {
  column: 'driver' | 'truck'
  /** The value as the file first wrote it. */
  value: string
  why: CrewRefusal['why']
  /** How many of the file's trips name it. */
  trips: number
  /** What Use this may choose: the closest match, or the two it matches. */
  suggestions: CrewTarget[]
}

/**
 * THE CREW LIST, ONE ROW PER DISTINCT VALUE (TMS §7.15 part 2). Was one line
 * per trip — 198 lines for 26 values on the December export. Grouped by the
 * same key the matcher compares on (name key for a driver, plate key for a
 * truck), most trips first.
 */
export function groupCrewRefusals(
  seats: readonly CrewSeat[],
  resolve: CrewResolvers,
): CrewGroup[] {
  const groups = new Map<string, CrewGroup & { refusal: CrewRefusal }>()
  for (const seat of seats) {
    if (seat.kind !== 'refused') continue
    const seen = new Set<string>()
    for (const refusal of seat.reasons) {
      const key = `${refusal.column}|${refusal.column === 'truck' ? plateKey(refusal.value) : nameKey(refusal.value)}`
      if (seen.has(key)) continue
      seen.add(key)
      const group = groups.get(key)
      if (group) group.trips += 1
      else
        groups.set(key, {
          column: refusal.column,
          value: refusal.value,
          why: refusal.why,
          trips: 1,
          suggestions: [],
          refusal,
        })
    }
  }
  return [...groups.values()]
    .map(({ refusal, ...group }) => ({
      ...group,
      suggestions: suggestionsFor(refusal, resolve),
    }))
    .sort(
      (a, b) =>
        b.trips - a.trips ||
        a.column.localeCompare(b.column) ||
        a.value.localeCompare(b.value),
    )
}

function suggestionsFor(
  refusal: CrewRefusal,
  resolve: CrewResolvers,
): CrewTarget[] {
  if (refusal.candidateIds && refusal.candidateIds.length > 0) {
    return refusal.candidateIds.map(
      (id) =>
        resolve.targetOf?.(refusal.column, id) ?? {
          id,
          label: id,
          inactive: false,
        },
    )
  }
  if (refusal.why !== 'matches_nobody') return []
  const closest = resolve.closestFor?.(refusal.column, refusal.value) ?? null
  return closest ? [closest] : []
}

/**
 * EVERY PLATE A TRUCK HAS CARRIED, keyed by `plateKey` (MONEY-DESIGN §2,
 * 2026-11-17): its current `plate`, and every value the audit log records on
 * its `plate` changes, from and to. A plate two trucks have carried — one
 * now, one before — lists both, and the matcher refuses it by name rather
 * than deciding which of them the file meant.
 */
export function plateIndex(
  trucks: readonly { id: string; plate: string | null }[],
  history: readonly { id: string; from: string | null; to: string | null }[],
): Map<string, string[]> {
  const index = new Map<string, string[]>()
  const put = (key: string, id: string) => {
    if (key === '') return
    const ids = index.get(key) ?? []
    if (!ids.includes(id)) ids.push(id)
    index.set(key, ids)
  }
  const add = (plate: string | null, id: string) => {
    if (plate === null) return
    put(plateKey(plate), id)
    // A SLASHED REGISTRATION IS SEVERAL VALUES, the roster's side of
    // `tractorValues` (TMS §7.15 part 2): the fleet stores "44254PF/IRP" and
    // Relay prints "44254PF". Each part is indexed; a part two trucks share
    // ("IRP") lists both, and the matcher refuses it rather than choosing.
    if (plate.includes('/')) {
      for (const part of plate.split('/')) put(plateKey(part), id)
    }
  }
  for (const truck of trucks) add(truck.plate, truck.id)
  for (const change of history) {
    add(change.from, change.id)
    add(change.to, change.id)
  }
  return index
}

/**
 * The key both sides of a name match are compared on.
 *
 * RE-EXPORTED, NOT REWRITTEN. This was a local copy that upper-cased while the
 * Datatruck seed's lower-cased, under a comment claiming the two were the same
 * normalisation — which is exactly the thing `name-key.ts` now exists to make
 * unrepeatable. The name stays so the call sites here read in this module's
 * vocabulary; the behaviour is the shared function's.
 */
export { nameKey as crewNameKey } from './name-key'
