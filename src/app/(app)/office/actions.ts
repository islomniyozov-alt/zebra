'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { withCurrentOrg } from '@/lib/auth-context'
import {
  deleteOfficeExpense,
  deleteOfficePayment,
  parseExpenseForm,
  parsePaymentForm,
  parseStaffForm,
  saveOfficeExpense,
  saveOfficePayment,
  saveOfficeStaff,
  setOfficeStaffActive,
  type FormResult,
} from '@/lib/office'
import { officeReturnPath } from '@/lib/office-return'

// ---------------------------------------------------------------------------
// THE DUSHANBE OFFICE'S WRITES (TMS §6.12). AGENTS.md's shape: each action
// reads the form, calls ONE function in `src/lib/office.ts`, revalidates and
// returns. The rules — what a rate may be, who may be paid — live there,
// where a test reaches them without a session.
//
// Each runs behind `withCurrentOrg` with the office permission it needs, so
// a role without `office:create` cannot add a row by posting the form, and
// the audit extension attributes every write to the person.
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

/** Back to the list the form was opened from, its filters kept. */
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

export async function savePaymentAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const parsed = parsePaymentForm(fields(form))
  if (!parsed.ok) return { error: parsed.error }
  const id = idOf(form)
  const result = await withCurrentOrg(
    id === null ? 'create' : 'update',
    'office',
    (tx, session) => saveOfficePayment(tx, session, id, parsed.value),
  )
  return refused(result) ?? done(form, '/office/staff')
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
  return refused(result) ?? done(form, '/office/staff')
}

export async function saveStaffAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const parsed = parseStaffForm(fields(form))
  if (!parsed.ok) return { error: parsed.error }
  const id = idOf(form)
  const result = await withCurrentOrg(
    id === null ? 'create' : 'update',
    'office',
    (tx, session) => saveOfficeStaff(tx, session, id, parsed.value),
  )
  return refused(result) ?? done(form, '/office/staff?tab=people')
}

export async function setStaffActiveAction(
  _previous: OfficeFormState,
  form: FormData,
): Promise<OfficeFormState> {
  const id = idOf(form)
  if (id === null) return { error: 'notFound' }
  const active = form.get('active') === 'true'
  const result = await withCurrentOrg('update', 'office', (tx) =>
    setOfficeStaffActive(tx, id, active),
  )
  return refused(result) ?? done(form, '/office/staff?tab=people')
}
