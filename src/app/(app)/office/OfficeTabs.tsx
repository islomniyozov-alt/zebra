import { Tabs } from '@/components/ui/Tabs'
import type { MessageKey } from '@/lib/i18n'

// The Dushanbe office's two tabs (TMS §6.12 v11.77): Cash book at `/office`,
// Employees at `/office?tab=employees`. A tab switch drops the other tab's
// filters — they are a different question (§7.1.6).

export type OfficeTab = 'cash' | 'employees'

export const officeTabOf = (value: unknown): OfficeTab =>
  value === 'employees' ? 'employees' : 'cash'

export function officeTabHref(tab: OfficeTab): string {
  return tab === 'employees' ? '/office?tab=employees' : '/office'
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
      ]}
      active={active}
      hrefFor={(key) => officeTabHref(officeTabOf(key))}
      label={t('nav.group.office')}
    />
  )
}
