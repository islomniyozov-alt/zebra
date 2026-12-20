import { notFound } from 'next/navigation'
import { currentUserCan } from '@/lib/auth-context'
import type { RawParams } from '@/lib/list-view'
import { CashBookTab } from './CashBookTab'
import { EmployeesTab } from './EmployeesTab'
import { officeTabOf } from './OfficeTabs'
import { param } from './office-page'

// ---------------------------------------------------------------------------
// DUSHANBE OFFICE (TMS §6.12 v11.77; DUSHANBE-OFFICE-BRIEF.md §8). One page,
// two tabs: the Cash book (default) and Employees (`?tab=employees`). The one
// sidebar item opens it; OFFICE lands here at sign-in.
// ---------------------------------------------------------------------------

export default async function OfficePage({
  searchParams,
}: {
  searchParams: Promise<RawParams>
}) {
  if (!(await currentUserCan('read', 'office'))) notFound()
  const raw = await searchParams
  return officeTabOf(param(raw.tab)) === 'employees' ? (
    <EmployeesTab raw={raw} />
  ) : (
    <CashBookTab raw={raw} />
  )
}
