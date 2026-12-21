import { notFound } from 'next/navigation'
import { currentUserCan } from '@/lib/auth-context'
import type { RawParams } from '@/lib/list-view'
import { CashBookTab } from './CashBookTab'
import { EmployeesTab } from './EmployeesTab'
import { ExpensesTab } from './ExpensesTab'
import { officeTabOf } from './OfficeTabs'
import { param } from './office-page'

// ---------------------------------------------------------------------------
// DUSHANBE OFFICE (TMS §6.12 v11.77, v11.81; DUSHANBE-OFFICE-BRIEF.md §8,
// §10). One page, three tabs: the Cash book (default), Employees
// (`?tab=employees`) and Expenses (`?tab=expenses`). The one
// sidebar item opens it; OFFICE lands here at sign-in.
// ---------------------------------------------------------------------------

export default async function OfficePage({
  searchParams,
}: {
  searchParams: Promise<RawParams>
}) {
  if (!(await currentUserCan('read', 'office'))) notFound()
  const raw = await searchParams
  const tab = officeTabOf(param(raw.tab))
  if (tab === 'employees') return <EmployeesTab raw={raw} />
  if (tab === 'expenses') return <ExpensesTab raw={raw} />
  return <CashBookTab raw={raw} />
}
