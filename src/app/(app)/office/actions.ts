'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { withCurrentOrg } from '@/lib/auth-context'
import {
  addOfficeCategory,
  addOfficeTeam,
  cashKindResource,
  deleteCashRecord,
  isCashKind,
  officeToday,
  parseCashRecord,
  parseCategoryAdd,
  parseCategoryHide,
  parseCategoryRename,
  parseEmployeeForm,
  parsePaymentForm,
  parseRateForm,
  parseTeamForm,
  saveCashRecord,
  saveOfficeEmployee,
  saveOfficePayment,
  renameOfficeCategory,
  setOfficeCategoryHidden,
  setOfficeEmployeeActive,
  setOfficeRate,
  type FormResult,
} from '@/lib/office'
import { officeReturnPath } from '@/lib/office-return'

// ---------------------------------------------------------------------------
// THE DUSHANBE OFFICE'S WRITES (TMS §6.12). AGENTS.md's shape: each action
// reads the form, calls ONE function in `src/lib/office.ts`, revalidates and
// returns. The rules — the rate in force, who may be advanced, what a team
// key may be — live there, where a test reaches them without a session.
//
// Each runs behind `withCurrentOrg` with the permission it needs: `office:*`
// for the section's own entries, and `organization:update` (OWNER, ADMIN)
// for the rate and the teams in Settings, which OFFICE does not hold.
// ---------------------------------------------------------------------------

export interface OfficeFormState {
  /** The `office.error.*` key's last part, or null. */
  error: string | null
}

const fields = (form: FormData): Record<string, string> =>
  Object.fromEntries(
    [...form.entries()].flatMap(([key, value]) =>
      typeof value === 'string' ? [[key, value]] : [],
    ),
  )

const idOf = (form: FormData): string | null => {
  const id = form.get('id')
  return typeof id === 'string' && id !== '' ? id : null
}

/** Back to the page the form was opened from, its filters kept. */
function done(form: FormData, fallback: string): never {
  revalidatePath('/office', 'layout')
  redirect(officeReturnPath(form.get('back'), fallback))
}

function refused(result: FormResult<unknown>): OfficeFormState | null {
  return result.ok ? null : { error: result.error }
}

/**
 * "Add record" and Edit on the Cash book (v11.77, brief §8 G2): the form's
 * Type picks the table, and the write asks that type's permission — Cash in
 * `office.funding` (OWNER, ADMIN), the rest `office`.
 */
export async function saveRecordAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const parsed = parseCashRecord(fields(form))
  if (!parsed.ok) return { error: parsed.error }
  const id = idOf(form)
  const result = await withCurrentOrg(
    id === null ? 'create' : 'update',
    cashKindResource(parsed.value.kind),
    (tx, session) => saveCashRecord(tx, session, id, parsed.value),
  )
  return refused(result) ?? done(form, '/office')
}

/** Delete on a Cash book or employee row: soft, under the type's permission. */
export async function deleteRecordAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const id = idOf(form)
  const kind = form.get('type')
  if (id === null || !isCashKind(kind)) return { error: 'notFound' }
  const result = await withCurrentOrg(
    'delete',
    cashKindResource(kind),
    (tx, session) => deleteCashRecord(tx, session, kind, id),
  )
  return refused(result) ?? done(form, '/office')
}

/** Record payment on an employee's month (v11.77, brief §8 G9). */
export async function savePaymentAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const parsed = parsePaymentForm(fields(form))
  if (!parsed.ok) return { error: parsed.error }
  const result = await withCurrentOrg('create', 'office', (tx, session) =>
    saveOfficePayment(tx, session, null, parsed.value),
  )
  return refused(result) ?? done(form, '/office')
}

export async function saveEmployeeAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const parsed = parseEmployeeForm(fields(form))
  if (!parsed.ok) return { error: parsed.error }
  const id = idOf(form)
  const today = officeToday(new Date())
  const result = await withCurrentOrg(
    id === null ? 'create' : 'update',
    'office',
    (tx, session) => saveOfficeEmployee(tx, session, id, parsed.value, today),
  )
  return refused(result) ?? done(form, '/office?tab=employees')
}

export async function setEmployeeActiveAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const id = idOf(form)
  if (id === null) return { error: 'notFound' }
  const active = form.get('active') === 'true'
  const today = officeToday(new Date())
  const result = await withCurrentOrg('update', 'office', (tx, session) =>
    setOfficeEmployeeActive(tx, session, id, active, today),
  )
  return refused(result) ?? done(form, '/office?tab=employees')
}

/** Settings → Dushanbe office: the rate. OWNER and ADMIN only (R1). */
export async function setRateAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const parsed = parseRateForm(fields(form))
  if (!parsed.ok) return { error: parsed.error }
  const result = await withCurrentOrg('update', 'organization', (tx, session) =>
    setOfficeRate(tx, session, parsed.value),
  )
  if (!result.ok) return { error: result.error }
  revalidatePath('/settings')
  revalidatePath('/office', 'layout')
  return { error: null }
}

/** Settings → Dushanbe office: a team. OWNER and ADMIN only (R10). */
export async function addTeamAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const parsed = parseTeamForm(fields(form))
  if (!parsed.ok) return { error: parsed.error }
  const result = await withCurrentOrg('update', 'organization', (tx, session) =>
    addOfficeTeam(tx, session, parsed.value),
  )
  if (!result.ok) return { error: result.error }
  revalidatePath('/settings')
  revalidatePath('/office', 'layout')
  return { error: null }
}

/** Settings → Dushanbe office: add a category. OWNER and ADMIN only (§9 H5). */
export async function addCategoryAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const parsed = parseCategoryAdd(fields(form))
  if (!parsed.ok) return { error: parsed.error }
  const result = await withCurrentOrg('update', 'organization', (tx, session) =>
    addOfficeCategory(tx, session, parsed.value),
  )
  if (!result.ok) return { error: result.error }
  revalidatePath('/settings')
  revalidatePath('/office', 'layout')
  return { error: null }
}

/** Settings → Dushanbe office: rename a category (§9 H5). */
export async function renameCategoryAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const parsed = parseCategoryRename(fields(form))
  if (!parsed.ok) return { error: parsed.error }
  const result = await withCurrentOrg('update', 'organization', (tx, session) =>
    renameOfficeCategory(tx, session, parsed.value),
  )
  if (!result.ok) return { error: result.error }
  revalidatePath('/settings')
  revalidatePath('/office', 'layout')
  return { error: null }
}

/** Settings → Dushanbe office: hide or show a category (§9 H5). */
export async function setCategoryHiddenAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const parsed = parseCategoryHide(fields(form))
  if (!parsed.ok) return { error: parsed.error }
  const result = await withCurrentOrg('update', 'organization', (tx, session) =>
    setOfficeCategoryHidden(tx, session, parsed.value),
  )
  if (!result.ok) return { error: result.error }
  revalidatePath('/settings')
  revalidatePath('/office', 'layout')
  return { error: null }
}
