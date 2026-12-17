// ---------------------------------------------------------------------------
// USE THIS AND LEAVE UNSEATED, REMEMBERED (migration 80, TMS §7.15 part 2).
//
// The trips preview groups what the roster does not match into one row per
// distinct value, with the closest Zebra driver or truck. A person's choice
// on that row is saved here, for the organization, and `resolveTripCrew`
// reads it before any name or plate — so the next file, and the preview that
// reads again at once, seat from it.
//
// THE ONLY WAY a seat goes to a driver or truck whose name or plate is not the
// one in the row, and only because somebody pressed Use this. A target that is
// not this organization's (row-level security hides it), is a referral payee,
// or is gone, is refused by name; so is a DRIVER row pointing at a truck — the
// migration's CHECK is the database's half of that.
// ---------------------------------------------------------------------------
import { PERSON_DRIVER } from './driver-kind'
import type { TxClient } from './tenancy'
import { crewAliasKey } from './trips-writer'

export interface TripCrewAliasInput {
  column: 'driver' | 'truck'
  /** The value exactly as the file wrote it. */
  value: string
  /** The driver or truck chosen; null is Leave unseated. */
  targetId: string | null
}

export type TripCrewAliasResult =
  | { ok: true }
  | { ok: false; reason: 'empty_value' | 'unknown_target' }

export async function saveTripCrewAlias(
  tx: TxClient,
  organizationId: string,
  input: TripCrewAliasInput,
  chosenByUserId: string | null,
): Promise<TripCrewAliasResult> {
  const value = input.value.trim()
  const valueKey = crewAliasKey(input.column, value)
  if (valueKey === '') return { ok: false, reason: 'empty_value' }

  if (input.targetId !== null) {
    const found =
      input.column === 'driver'
        ? await tx.driver.findFirst({
            where: { id: input.targetId, deletedAt: null, ...PERSON_DRIVER },
            select: { id: true },
          })
        : await tx.truck.findFirst({
            where: { id: input.targetId, deletedAt: null },
            select: { id: true },
          })
    if (!found) return { ok: false, reason: 'unknown_target' }
  }

  const column = input.column === 'driver' ? 'DRIVER' : 'TRUCK'
  const target = {
    driverId: input.column === 'driver' ? input.targetId : null,
    truckId: input.column === 'truck' ? input.targetId : null,
  }
  await tx.tripCrewAlias.upsert({
    where: {
      organizationId_column_valueKey: { organizationId, column, valueKey },
    },
    create: {
      organizationId,
      column,
      value,
      valueKey,
      ...target,
      chosenByUserId,
    },
    update: { value, ...target, chosenByUserId },
  })
  return { ok: true }
}
