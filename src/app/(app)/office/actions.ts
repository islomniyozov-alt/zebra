'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { withCurrentOrg } from '@/lib/auth-context'
import {
  addOfficeTeam,
  deleteOfficeAdvance,
  deleteOfficeExpense,
  deleteOfficeFunding,
  deleteOfficePayment,
  officeToday,
  parseAdvanceForm,
  parseEmployeeForm,
  parseExpenseForm,
  parseFundingForm,
  parsePaymentForm,
  parseRateForm,
  parseTeamForm,
  saveOfficeAdvance,
  saveOfficeEmployee,
  saveOfficeExpense,
  saveOfficeFunding,
  saveOfficePayment,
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

export async function saveExpenseAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const parsed = parseExpenseForm(fields(form))
  if (!parsed.ok) return { error: parsed.error }
  const id = idOf(form)
  const result = await withCurrentOrg(
    id === null ? 'create' : 'update',
    'office',
    (tx, session) => saveOfficeExpense(tx, session, id, parsed.value),
  )
  return refused(result) ?? done(form, '/office/expenses')
}

export async function deleteExpenseAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const id = idOf(form)
  if (id === null) return { error: 'notFound' }
  const result = await withCurrentOrg('delete', 'office', (tx, session) =>
    deleteOfficeExpense(tx, session, id),
  )
  return refused(result) ?? done(form, '/office/expenses')
}

/** The cash fund (v11.73): `office.funding` — OWNER and ADMIN, never OFFICE. */
export async function saveFundingAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const parsed = parseFundingForm(fields(form))
  if (!parsed.ok) return { error: parsed.error }
  const id = idOf(form)
  const result = await withCurrentOrg(
    id === null ? 'create' : 'update',
    'office.funding',
    (tx, session) => saveOfficeFunding(tx, session, id, parsed.value),
  )
  return refused(result) ?? done(form, '/office/funding')
}

export async function deleteFundingAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const id = idOf(form)
  if (id === null) return { error: 'notFound' }
  const result = await withCurrentOrg(
    'delete',
    'office.funding',
    (tx, session) => deleteOfficeFunding(tx, session, id),
  )
  return refused(result) ?? done(form, '/office/funding')
}

export async function saveAdvanceAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const parsed = parseAdvanceForm(fields(form))
  if (!parsed.ok) return { error: parsed.error }
  const result = await withCurrentOrg('create', 'office', (tx, session) =>
    saveOfficeAdvance(tx, session, parsed.value),
  )
  return refused(result) ?? done(form, '/office/advances')
}

export async function deleteAdvanceAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const id = idOf(form)
  if (id === null) return { error: 'notFound' }
  const result = await withCurrentOrg('delete', 'office', (tx, session) =>
    deleteOfficeAdvance(tx, session, id),
  )
  return refused(result) ?? done(form, '/office/advances')
}

export async function savePaymentAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const parsed = parsePaymentForm(fields(form))
  if (!parsed.ok) return { error: parsed.error }
  const result = await withCurrentOrg('create', 'office', (tx, session) =>
    saveOfficePayment(tx, session, parsed.value),
  )
  return refused(result) ?? done(form, '/office/pay')
}

export async function deletePaymentAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const id = idOf(form)
  if (id === null) return { error: 'notFound' }
  const result = await withCurrentOrg('delete', 'office', (tx, session) =>
    deleteOfficePayment(tx, session, id),
  )
  return refused(result) ?? done(form, '/office/pay')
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
  return refused(result) ?? done(form, '/office/employees')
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
  return refused(result) ?? done(form, '/office/employees')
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
