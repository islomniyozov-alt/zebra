'use server'

import { revalidatePath } from 'next/cache'
import { withCurrentOrg } from '@/lib/auth-context'
import { getLocaleContext } from '@/lib/locale'
import type { MessageKey } from '@/lib/i18n'
import { readLoadListParams } from '@/lib/load-list'
import { rebuildDrafts, runVoid, type InTransaction } from '@/lib/load-void'
import { can } from '@/lib/permissions'
import { SETTLEMENT_BATCH_TIMEOUT_MS } from '@/lib/settlement-batch'
import type { VoidState } from './void-state'

// VOID AND UNDO (TMS §6.7 v11.80). Reads the form, calls `runVoid`, words the
// answer, revalidates. Who may, which loads and what is refused are all
// decided in `src/lib/load-void.ts`.

export async function voidAction(
  previous: VoidState,
  formData: FormData,
): Promise<VoidState> {
  const { t, locale } = await getLocaleContext()
  const mode = formData.get('voidMode') === 'restore' ? 'restore' : 'void'
  const step = formData.get('voidStep') === 'confirm' ? 'confirm' : 'preview'
  const all = formData.get('voidAll') === '1'
  const query = String(formData.get('voidQuery') ?? '')
  const expectRaw = formData.get('voidExpect')
  const request = {
    mode,
    step,
    ids: formData.getAll('load').map(String),
    all,
    params: readLoadListParams(
      Object.fromEntries(new URLSearchParams(query).entries()),
    ),
    expect: expectRaw === null ? null : Number(expectRaw),
  } as const

  const base: VoidState = {
    ...previous,
    mode,
    nonce: previous.nonce + 1,
    refused: [],
    summary: null,
    error: null,
    body: null,
    undoIds: [],
  }

  const { outcome, maySeeMoney } = await withCurrentOrg(
    'read',
    'load',
    async (tx, session) => ({
      outcome: await runVoid(tx, session, request, new Date()),
      maySeeMoney: can(session, 'read', 'load.financials'),
    }),
    { timeoutMs: SETTLEMENT_BATCH_TIMEOUT_MS },
  )

  if (outcome.kind === 'refused') {
    return {
      ...base,
      step: 'idle',
      error: t(`loads.void.error.${outcome.why}` as MessageKey),
    }
  }

  const refused =
    outcome.kind === 'preview' ? outcome.plan.refused : outcome.refused
  const refusedLines = refused.map(
    (load) =>
      `${load.loadNumber}: ${t(`loads.void.refused.${load.reason}` as MessageKey)}`,
  )

  if (outcome.kind === 'preview') {
    const n = outcome.plan.voidable.length
    const money = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: 'USD',
    })
    // THE FIGURE ONLY FOR A ROLE THAT MAY SEE IT (§1.3): the sentence is
    // chosen here, so the total never reaches a client that may not read it.
    const body =
      n === 0
        ? t('loads.void.noneVoidable')
        : mode === 'void' && maySeeMoney
          ? t('loads.void.bodyMoney')
              .replace('{n}', String(n))
              .replace('{total}', money.format(outcome.plan.totalCents / 100))
          : t(
              mode === 'void' ? 'loads.void.body' : 'loads.void.restoreBody',
            ).replace('{n}', String(n))
    return {
      ...base,
      step: 'confirm',
      count: n,
      body,
      refused: refusedLines,
    }
  }

  // EACH BATCH IN ITS OWN TRANSACTION, after the void committed (§6.7 v11.82).
  const inTransaction: InTransaction = (fn) =>
    withCurrentOrg('read', 'load', (tx) => fn(tx), {
      timeoutMs: SETTLEMENT_BATCH_TIMEOUT_MS,
    })
  const drafts = await rebuildDrafts(inTransaction, outcome.draftBatches)

  revalidatePath('/loads')
  const summary = [
    t(
      outcome.mode === 'void' ? 'loads.void.done' : 'loads.void.restored',
    ).replace('{n}', String(outcome.count)),
    drafts.rebuilt > 0
      ? t('loads.void.drafts').replace('{n}', String(drafts.rebuilt))
      : null,
    drafts.failed.length > 0
      ? t('loads.void.notRebuilt').replace(
          '{batches}',
          drafts.failed
            .map((batch) => batch.batchNumber ?? t('loads.void.unnumbered'))
            .join(', '),
        )
      : null,
  ]
    .filter(Boolean)
    .join(' ')
  return {
    ...base,
    step: 'done',
    count: 0,
    summary,
    refused: refusedLines,
    // ONE UNDO FOR THE WHOLE ACTION: exactly the loads this void wrote.
    undoIds: outcome.mode === 'void' ? outcome.ids : [],
    writes: previous.writes + 1,
  }
}
