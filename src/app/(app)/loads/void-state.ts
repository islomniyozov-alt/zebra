// The Void bar's state, in a PLAIN module: a 'use server' file may only export
// async functions (TMS §6.7 v11.80).

export interface VoidState {
  /** `confirm`: the dialog is open with this plan. `done`: the result line. */
  step: 'idle' | 'confirm' | 'done'
  mode: 'void' | 'restore'
  /** How many the write would act on — posted back as `expect` on confirm. */
  count: number
  /** "{n} loads, {total}", or "{n} loads" for a role without the figures. */
  body: string | null
  /** One line per load that stays: "L-1042: invoiced". */
  refused: string[]
  /** The result, or a refusal of the whole request. */
  summary: string | null
  error: string | null
  /** Bumped on every answer, so the dialog reopens on a second preview. */
  nonce: number
  /** Bumped on every write, which ends a "select all". */
  writes: number
  /** The loads the last Void wrote: the result line's Undo restores these. */
  undoIds: string[]
}

export const VOID_INITIAL: VoidState = {
  step: 'idle',
  mode: 'void',
  count: 0,
  body: null,
  refused: [],
  summary: null,
  error: null,
  nonce: 0,
  writes: 0,
  undoIds: [],
}
