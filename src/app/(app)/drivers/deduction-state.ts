import type { MessageKey } from '@/lib/i18n'

// Form state for the deduction and opening-balance panels. Its own module for
// the reason `pay-state.ts` gives: a `'use server'` file may export async
// functions and NOTHING else, and a value export there is a runtime 500 with
// nothing in the browser to explain it. See eslint.config.mjs.

export interface DeductionState {
  error: MessageKey | null
  savedId: string | null
  /**
   * The Unposted batches the write recalculated, by number (or by period when
   * a batch has none) — TMS §6.4 part 2 v11.66. The panel names them.
   */
  refreshed: string[]
}

export const DEDUCTION_INITIAL: DeductionState = {
  error: null,
  savedId: null,
  refreshed: [],
}

export interface OpeningState {
  error: MessageKey | null
  savedId: string | null
}

export const OPENING_INITIAL: OpeningState = { error: null, savedId: null }
