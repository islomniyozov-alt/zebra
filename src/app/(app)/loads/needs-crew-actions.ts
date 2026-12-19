'use server'

import { revalidatePath } from 'next/cache'
import { withCurrentOrg } from '@/lib/auth-context'
import { getLocaleContext } from '@/lib/locale'
import { LOAD_WRITE_TIMEOUT_MS } from '@/lib/loads'
import { assignNeedsCrew, crewChoicesFrom } from '@/lib/needs-crew'
import type { MessageKey } from '@/lib/i18n'
import { NEEDS_CREW_INITIAL, type NeedsCrewState } from './needs-crew-state'

// ALL LOADS → NEEDS CREW (TMS §6.7 v11.76). AGENTS.md's shape: read the form,
// call ONE function in `src/lib/needs-crew.ts`, put its answer in words,
// revalidate. `load:update`, as the dispatch board asks; one transaction per
// load, so one refusal does not take the others with it.
export async function assignCrewAction(
  _previous: NeedsCrewState,
  form: FormData,
): Promise<NeedsCrewState> {
  const entries = [...form.entries()].flatMap(([key, value]) =>
    typeof value === 'string' ? [[key, value] as const] : [],
  )
  const choices = crewChoicesFrom(entries)
  if (choices.length === 0) return NEEDS_CREW_INITIAL
  const { t } = await getLocaleContext()
  const result = await assignNeedsCrew(
    (fn) =>
      withCurrentOrg('update', 'load', (tx, session) => fn(tx, session), {
        timeoutMs: LOAD_WRITE_TIMEOUT_MS,
      }),
    choices,
  )
  revalidatePath('/loads')
  revalidatePath('/dashboard')
  revalidatePath('/dispatch')

  // The board's own sentences for a conflict, joined (dispatch/actions.ts).
  const conflictWords = (
    conflicts: readonly {
      messageKey: string
      values: Record<string, string>
    }[],
  ) =>
    conflicts
      .map((conflict) =>
        Object.entries(conflict.values).reduce(
          (message, [key, value]) => message.replaceAll(`{${key}}`, value),
          t(conflict.messageKey as MessageKey),
        ),
      )
      .join(' ')
  return {
    summary: t('needsCrew.result')
      .replace('{assigned}', String(result.assigned.length))
      .replace('{refused}', String(result.refused.length))
      .replace('{remembered}', String(result.remembered)),
    refusals: result.refused.map(
      (refusal) =>
        `${refusal.loadNumber || refusal.loadId}: ${
          refusal.why === 'conflict'
            ? conflictWords(refusal.conflicts)
            : t(`needsCrew.why.${refusal.why}` as MessageKey)
        }`,
    ),
    warnings: result.warnings.map((w) => `${w.loadNumber}: ${w.text}`),
    held: result.assigned
      .filter((row) => row.held)
      .map((row) => `${row.loadNumber}: ${t('needsCrew.held')}`),
  }
}
