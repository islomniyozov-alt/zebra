/**
 * The Needs crew form's last answer (TMS §6.7 v11.76), in words already —
 * a client component cannot call `t`.
 */
export interface NeedsCrewState {
  /** "3 assigned · 1 refused · 2 names remembered …", or null. */
  summary: string | null
  /** One line per refused load, naming it and why. */
  refusals: string[]
  /** One line per load assigned over a compliance expiry (§2.4). */
  warnings: string[]
  /** Loads left at Booked for a missing rate con. */
  held: string[]
}

export const NEEDS_CREW_INITIAL: NeedsCrewState = {
  summary: null,
  refusals: [],
  warnings: [],
  held: [],
}
