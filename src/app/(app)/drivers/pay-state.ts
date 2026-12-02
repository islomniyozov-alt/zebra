import type { MessageKey } from '@/lib/i18n'
import type { PayReviewView } from '@/lib/pay-rule-view'

// Form state for the pay panel. Its own module because a `'use server'`
// file may export async functions and NOTHING else — a value export there is a
// runtime 500 with no message in the browser. See eslint.config.mjs.

/**
 * Change (TMS §6.4 part 2 v11.63): the first submit returns `review`, the
 * confirmation; the second, with `confirm`, writes and returns `done`.
 */
export interface PayChangeState {
  error: MessageKey | null
  review: PayReviewView | null
  /** The "Saved" sentence, with the batches recalculated. */
  done: string | null
}

export const PAY_CHANGE_INITIAL: PayChangeState = {
  error: null,
  review: null,
  done: null,
}

export interface PayDeleteState {
  error: MessageKey | null
}

export const PAY_DELETE_INITIAL: PayDeleteState = { error: null }

/** The pay-to form (§6.4 part 2, queue item 17). The error is already in words. */
export interface PayToState {
  error: string | null
  saved: boolean
}

export const PAY_TO_INITIAL: PayToState = { error: null, saved: false }
