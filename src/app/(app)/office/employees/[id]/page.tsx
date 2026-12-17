import { notFound } from 'next/navigation'
import { currentUserCan, withCurrentOrg } from '@/lib/auth-context'
import { getLocaleContext } from '@/lib/locale'
import {
  currentSalary,
  ledgerThrough,
  officeToday,
  readOfficeEmployees,
  readOfficeTeams,
  teamName,
} from '@/lib/office'
import { ledgerLines, type MonthLine } from '@/lib/office-pay'
import { formatMinor } from '@/lib/office-money'
import { Table, type Column } from '@/components/ui/Table'
import { EmptyState } from '@/components/ui/EmptyState'
import { PageHeader } from '../../../_grid/PageHeader'
import { DeleteRow } from '../../OfficeForms'
import { formErrors, teamLabel } from '../../office-page'

// ---------------------------------------------------------------------------
// DUSHANBE OFFICE → AN EMPLOYEE'S LEDGER (TMS §6.12; DUSHANBE-OFFICE-BRIEF.md
// §6 R3–R5). One line per month from the first month anything happens to this
// month — salary, advances, carry-in, paid, remaining, running balance — from
// `ledgerLines`, the function the Pay view and the Summary read; then every
// live advance and payment, each with Delete.
// ---------------------------------------------------------------------------

interface Entry {
  id: string
  kind: 'advance' | 'payment'
  date: Date
  forMonth: string
  amountMinor: number
  currency: string
  amountTjsDirams: number
  amountUsdCents: number
  note: string | null
  enteredByName: string | null
  createdAt: Date
}

export default async function OfficeEmployeeLedgerPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  if (!(await currentUserCan('read', 'office'))) notFound()
  const { id } = await params
  const { t, locale } = await getLocaleContext()
  const mayDelete = await currentUserCan('delete', 'office')

  const data = await withCurrentOrg('read', 'office', async (tx) => ({
    employees: await readOfficeEmployees(tx),
    teams: await readOfficeTeams(tx),
  }))
  const employee = data.employees.find((row) => row.id === id)
  if (!employee) notFound()

  const today = officeToday(new Date())
  const lines = ledgerLines(employee, ledgerThrough(employee, today)).reverse()
  const path = `/office/employees/${employee.id}`
  const minor = (value: number) => (
    <span className="font-mono tabular-nums">{formatMinor(value, locale)}</span>
  )

  const ledgerColumns: Column<MonthLine>[] = [
    {
      key: 'month',
      header: t('office.summary.month'),
      render: (row) => (
        <span className="font-mono" dir="ltr">
          {row.month}
        </span>
      ),
    },
    {
      key: 'salary',
      header: t('office.col.salary'),
      align: 'end',
      render: (row) => minor(row.salary),
    },
    {
      key: 'advances',
      header: t('office.col.advances'),
      align: 'end',
      render: (row) => minor(row.advances),
    },
    {
      key: 'carryIn',
      header: t('office.col.carryIn'),
      align: 'end',
      render: (row) => minor(row.carryIn),
    },
    {
      key: 'paid',
      header: t('office.col.paid'),
      align: 'end',
      render: (row) => minor(row.paid),
    },
    {
      key: 'remaining',
      header: t('office.col.remaining'),
      align: 'end',
      render: (row) => minor(row.remaining),
    },
    {
      key: 'balance',
      header: t('office.col.balance'),
      align: 'end',
      render: (row) => minor(row.balance),
    },
  ]

  const entries: Entry[] = [
    ...employee.advances.map((row) => ({
      ...row,
      kind: 'advance' as const,
      forMonth: row.date.toISOString().slice(0, 7),
    })),
    ...employee.payments.map((row) => ({
      ...row,
      kind: 'payment' as const,
      forMonth: row.payMonth.toISOString().slice(0, 7),
    })),
  ].sort((a, b) =>
    `${b.date.toISOString()}|${b.createdAt.toISOString()}`.localeCompare(
      `${a.date.toISOString()}|${a.createdAt.toISOString()}`,
    ),
  )

  const entryColumns: Column<Entry>[] = [
    {
      key: 'date',
      header: t('office.field.date'),
      render: (row) => (
        <span className="font-mono" dir="ltr">
          {row.date.toISOString().slice(0, 10)}
        </span>
      ),
    },
    {
      key: 'kind',
      header: t('office.field.kind'),
      render: (row) =>
        row.kind === 'advance'
          ? t('office.kind.advance')
          : t('office.kind.payment'),
    },
    {
      key: 'forMonth',
      header: t('office.field.forMonth'),
      render: (row) => (
        <span className="font-mono" dir="ltr">
          {row.forMonth}
        </span>
      ),
    },
    {
      key: 'amount',
      header: t('office.field.amount'),
      align: 'end',
      render: (row) => (
        <span className="font-mono tabular-nums">
          {formatMinor(row.amountMinor, locale)} {row.currency}
        </span>
      ),
    },
    {
      key: 'tjs',
      header: t('office.col.tjs'),
      align: 'end',
      render: (row) => minor(row.amountTjsDirams),
    },
    {
      key: 'usd',
      header: t('office.col.usd'),
      align: 'end',
      render: (row) => minor(row.amountUsdCents),
    },
    {
      key: 'note',
      header: t('office.field.note'),
      truncate: true,
      render: (row) => row.note ?? '—',
    },
    {
      key: 'enteredBy',
      header: t('office.field.enteredBy'),
      truncate: true,
      render: (row) => row.enteredByName ?? '—',
    },
  ]

  const label = teamLabel(t)
  const subtitle = [
    teamName(employee.teamKey, data.teams, label),
    `${t('office.field.salary')}: ${formatMinor(currentSalary(employee, today), locale)}`,
    `${t('office.field.startDate')}: ${employee.startDate}`,
    employee.active ? t('office.active.on') : t('office.active.off'),
  ].join(' · ')

  return (
    <>
      <PageHeader
        title={employee.name}
        breadcrumb={[
          t('nav.group.office'),
          t('office.employees.title'),
          employee.name,
        ]}
      />
      <p className="border-b border-border bg-surface px-gutter py-z2 text-sm text-ink-2">
        {subtitle}
      </p>
      <section className="flex flex-col">
        <h2 className="border-b border-border bg-surface px-gutter py-z2 text-md font-semibold text-ink">
          {t('office.ledger.title')}
        </h2>
        <Table
          columns={ledgerColumns}
          rows={lines}
          rowKey={(row) => row.month}
          caption={t('office.ledger.title')}
          empty={<EmptyState title={t('office.empty.ledger')} body="" />}
        />
      </section>
      <section className="flex flex-col">
        <h2 className="border-b border-border bg-surface px-gutter py-z2 text-md font-semibold text-ink">
          {t('office.ledger.entries')}
        </h2>
        <Table
          columns={entryColumns}
          rows={entries}
          rowKey={(row) => `${row.kind}:${row.id}`}
          caption={t('office.ledger.entries')}
          rowActions={
            mayDelete
              ? (row) => (
                  <DeleteRow
                    kind={row.kind}
                    id={row.id}
                    back={path}
                    label={t('office.delete')}
                    confirm={t('office.delete.confirm')}
                    errors={formErrors(t)}
                  />
                )
              : undefined
          }
          empty={<EmptyState title={t('office.empty.entries')} body="" />}
        />
      </section>
    </>
  )
}
