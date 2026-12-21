import { Tabs } from '@/components/ui/Tabs'
import type { MessageKey } from '@/lib/i18n'

// The Dushanbe office's three tabs (TMS §6.12 v11.77, v11.81): Cash book at
// `/office`, Employees at `/office?tab=employees`, Expenses at
// `/office?tab=expenses`. A tab switch drops the other tab's
// filters — they are a different question (§7.1.6).

export type OfficeTab = 'cash' | 'employees' | 'expenses'

export const officeTabOf = (value: unknown): OfficeTab =>
  value === 'employees' || value === 'expenses' ? value : 'cash'

export function officeTabHref(tab: OfficeTab): string {
  return tab === 'cash' ? '/office' : `/office?tab=${tab}`
}

export function OfficeTabs({
  active,
  t,
}: {
  active: OfficeTab
  t: (key: MessageKey) => string
}) {
  return (
    <Tabs
      tabs={[
        { key: 'cash', label: t('office.cashBook.title') },
        { key: 'employees', label: t('office.employees.title') },
        { key: 'expenses', label: t('office.expenses.tab') },
      ]}
      active={active}
      hrefFor={(key) => officeTabHref(officeTabOf(key))}
      label={t('nav.group.office')}
    />
  )
}
