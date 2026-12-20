import { ListSearch } from '@/components/ui/ListSearch'
import { rowMatches, searchWords } from '@/lib/search-words'
import Link from 'next/link'
import { currentUserCan, withCurrentOrg } from '@/lib/auth-context'
import { getLocaleContext } from '@/lib/locale'
import type { RawParams } from '@/lib/list-view'
import {
  currentSalary,
  lastPaidSalary,
  ledgerThrough,
  officeToday,
  readOfficeEmployees,
  readOfficeTeams,
  teamChoices,
  teamName,
  type OfficeEmployee,
} from '@/lib/office'
import { ledgerLines } from '@/lib/office-pay'
import { formatMinor, tjsToInput } from '@/lib/office-money'
import { Table, type Column } from '@/components/ui/Table'
import { EmptyState } from '@/components/ui/EmptyState'
import { Button } from '@/components/ui/Button'
import { PageHeader } from '../_grid/PageHeader'
import { ActiveToggle, EmployeeForm } from './OfficeForms'
import { OfficeTabs } from './OfficeTabs'
import {
  formErrors,
  formWords,
  hrefWith,
  param,
  searchOf,
  teamLabel,
} from './office-page'

// ---------------------------------------------------------------------------
// DUSHANBE OFFICE → THE EMPLOYEES TAB (TMS §6.12 v11.77; DUSHANBE-OFFICE-
// BRIEF.md §6 R3, R10, §8). The people the office pays — not Zebra users, not
// drivers. Name, team, title, the salary in force this month, active, and
// the running balance through this month from the same `ledgerLines` the
// employee's page shows. Nobody is deleted; a changed salary applies from
// this month. The name opens the employee, where the month and Record
// payment live (no Pay page).
// ---------------------------------------------------------------------------

const PATH = '/office'

export async function EmployeesTab({ raw }: { raw: RawParams }) {
  const { t, locale } = await getLocaleContext()
  const [mayCreate, mayUpdate] = await Promise.all([
    currentUserCan('create', 'office'),
    currentUserCan('update', 'office'),
  ])
  const editId = mayUpdate ? param(raw.edit) : null
  const adding = mayCreate && param(raw.add) !== null && editId === null

  const data = await withCurrentOrg('read', 'office', async (tx) => ({
    employees: await readOfficeEmployees(tx),
    teams: await readOfficeTeams(tx),
  }))

  const today = officeToday(new Date())
  const search = searchOf(raw)
  const back = hrefWith(PATH, search, { add: null, edit: null })
  const label = teamLabel(t)
  const teams = teamChoices(data.teams, label)
  // THE SEARCH BAR (§7.4 v11.75): the name and the team as shown.
  const words = searchWords(param(raw.q))
  const listed = data.employees.filter((employee) =>
    rowMatches(
      words,
      `${employee.name} ${teamName(employee.teamKey, data.teams, label)} ${employee.title ?? ''}`,
    ),
  )
  const minor = (value: number) => (
    <span className="font-mono tabular-nums">{formatMinor(value, locale)}</span>
  )
  const balanceOf = (employee: OfficeEmployee) =>
    ledgerLines(employee, ledgerThrough(employee, today)).at(-1)?.balance ?? 0

  const columns: Column<OfficeEmployee>[] = [
    {
      key: 'name',
      header: t('office.field.name'),
      truncate: true,
      render: (row) => (
        <Link
          href={`/office/employees/${row.id}`}
          className="text-accent hover:underline"
        >
          {row.name}
        </Link>
      ),
    },
    {
      key: 'team',
      header: t('office.field.team'),
      render: (row) => teamName(row.teamKey, data.teams, label),
    },
    {
      key: 'title',
      header: t('office.field.title'),
      truncate: true,
      render: (row) => row.title ?? '—',
    },
    {
      key: 'salary',
      header: t('office.field.salary'),
      align: 'end',
      render: (row) => minor(currentSalary(row, today)),
    },
    {
      key: 'active',
      header: t('office.field.active'),
      render: (row) =>
        row.active ? t('office.active.on') : t('office.active.off'),
    },
    {
      key: 'balance',
      header: t('office.col.balance'),
      align: 'end',
      render: (row) => minor(balanceOf(row)),
    },
  ]

  const editing =
    editId === null
      ? null
      : (data.employees.find((row) => row.id === editId) ?? null)
  const extra = {
    name: t('office.field.name'),
    team: t('office.field.team'),
    title: t('office.field.title'),
    salary: t('office.field.salary'),
    salaryHint: t('office.field.salaryHint'),
    startDate: t('office.field.startDate'),
  }

  return (
    <>
      <PageHeader
        title={t('nav.group.office')}
        breadcrumb={[t('nav.group.office'), t('office.employees.title')]}
        action={
          mayCreate ? (
            <Link href={hrefWith(PATH, search, { add: '1', edit: null })}>
              <Button variant="primary" size="compact">
                {t('office.add.employee')}
              </Button>
            </Link>
          ) : null
        }
      />
      <OfficeTabs active="employees" t={t} />
      <ListSearch
        param="q"
        label={t('search.label')}
        placeholder={t('office.employees.searchHint')}
      />
      {adding ? (
        <EmployeeForm
          title={t('office.add.employee')}
          values={{
            id: null,
            name: '',
            team: 'DISPATCH',
            title: '',
            salary: '',
            startDate: today,
          }}
          teams={teams}
          words={formWords(t)}
          extra={extra}
          errors={formErrors(t)}
          back={back}
          cancelHref={back}
        />
      ) : null}
      {editing ? (
        <EmployeeForm
          key={editing.id}
          title={t('office.edit.employee')}
          values={{
            id: editing.id,
            name: editing.name,
            team: editing.teamKey,
            title: editing.title ?? '',
            salary: tjsToInput(
              currentSalary(editing, today) || lastPaidSalary(editing),
            ),
            startDate: editing.startDate,
          }}
          teams={teams}
          words={formWords(t)}
          extra={extra}
          errors={formErrors(t)}
          back={back}
          cancelHref={back}
        />
      ) : null}
      <Table
        columns={columns}
        rows={listed}
        rowKey={(row) => row.id}
        caption={t('office.employees.title')}
        stripeTone={(row) => (row.active ? 'neutral' : 'warning')}
        rowActions={
          mayUpdate
            ? (row) => (
                <div className="flex items-center justify-end gap-z1">
                  <Link
                    href={hrefWith(PATH, search, { edit: row.id, add: null })}
                    className="text-xs text-accent hover:underline"
                  >
                    {t('office.edit')}
                  </Link>
                  <ActiveToggle
                    id={row.id}
                    active={row.active}
                    back={back}
                    label={
                      row.active
                        ? t('office.active.deactivate')
                        : t('office.active.activate')
                    }
                  />
                </div>
              )
            : undefined
        }
        empty={<EmptyState title={t('office.empty.employees')} body="" />}
      />
    </>
  )
}
