import Link from 'next/link'
import { notFound } from 'next/navigation'
import { currentUserCan, withCurrentOrg } from '@/lib/auth-context'
import { getLocaleContext } from '@/lib/locale'
import type { RawParams } from '@/lib/list-view'
import {
  currentSalary,
  employeeMonth,
  ledgerThrough,
  officeToday,
  readOfficeEmployees,
  readOfficeRates,
  readOfficeTeams,
  teamName,
} from '@/lib/office'
import {
  addMonths,
  isMonth,
  ledgerLines,
  monthKey,
  type MonthLine,
} from '@/lib/office-pay'
import { formatMinor, tjsToInput } from '@/lib/office-money'
import { cx } from '@/lib/cx'
import { Table, type Column } from '@/components/ui/Table'
import { EmptyState } from '@/components/ui/EmptyState'
import { Button } from '@/components/ui/Button'
import { PageHeader } from '../../../_grid/PageHeader'
import { DeleteRow, PaymentForm } from '../../OfficeForms'
import { officeTabHref } from '../../OfficeTabs'
import {
  formErrors,
  formWords,
  hrefWith,
  param,
  searchOf,
  teamLabel,
} from '../../office-page'

// ---------------------------------------------------------------------------
// DUSHANBE OFFICE → AN EMPLOYEE (TMS §6.12 v11.77; DUSHANBE-OFFICE-BRIEF.md
// §6 R3–R6, §8 G9). The MONTH first (`?month=YYYY-MM`, this month by
// default): salary − advances − carry-in = net, paid, remaining, Settled at
// 0 — `employeeMonth`, the line the Pay page read before v11.77 — with
// "Record payment" FOR that month, prefilled with the remaining. Then one
// line per month from the first month anything happens — from `ledgerLines`
// — and every live advance and payment, each with Delete.
// ---------------------------------------------------------------------------

interface Entry {
  id: string
  kind: 'advance' | 'salary'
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
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<RawParams>
}) {
  if (!(await currentUserCan('read', 'office'))) notFound()
  const { id } = await params
  const raw = await searchParams
  const { t, locale } = await getLocaleContext()
  const [mayDelete, mayCreate] = await Promise.all([
    currentUserCan('delete', 'office'),
    currentUserCan('create', 'office'),
  ])

  const today = officeToday(new Date())
  const askedMonth = param(raw.month)
  const month = isMonth(askedMonth) ? askedMonth : monthKey(today)
  const paying = mayCreate && param(raw.pay) !== null

  const data = await withCurrentOrg('read', 'office', async (tx) => ({
    employees: await readOfficeEmployees(tx),
    teams: await readOfficeTeams(tx),
    rates: paying ? await readOfficeRates(tx) : [],
  }))
  const employee = data.employees.find((row) => row.id === id)
  if (!employee) notFound()

  const lines = ledgerLines(employee, ledgerThrough(employee, today)).reverse()
  const path = `/office/employees/${employee.id}`
  const search = searchOf(raw)
  const back = hrefWith(path, search, { pay: null })
  const line = employeeMonth(employee, month)
  const monthHref = (value: string) =>
    hrefWith(path, search, {
      month: value === monthKey(today) ? null : value,
      pay: null,
    })
  const chip = (on: boolean) =>
    cx(
      'inline-flex h-control-compact items-center rounded-control border px-z2 text-xs font-medium',
      'transition-colors duration-120 ease-out',
      on
        ? 'border-accent bg-accent-soft text-accent'
        : 'border-border-strong bg-surface text-ink-2 hover:bg-surface-3',
    )
  const figure = (label: string, value: number, strong = false) => (
    <div className="flex flex-col gap-z1">
      <dt className="text-xs font-medium uppercase text-ink-2">{label}</dt>
      <dd
        className={cx(
          'font-mono tabular-nums',
          strong ? 'text-md font-semibold text-ink' : 'text-base text-ink',
        )}
      >
        {formatMinor(value, locale)}
      </dd>
    </div>
  )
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
      kind: 'salary' as const,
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
    ...(employee.title ? [employee.title] : []),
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
        action={
          <Link href={officeTabHref('employees')}>
            <Button variant="ghost" size="compact">
              {t('office.employees.back')}
            </Button>
          </Link>
        }
      />
      <p className="border-b border-border bg-surface px-gutter py-z2 text-sm text-ink-2">
        {subtitle}
      </p>
      <section
        aria-label={t('office.month.title')}
        className="flex flex-col gap-z3 border-b border-border bg-surface-2 px-gutter py-z3"
      >
        <div className="flex flex-wrap items-center gap-z2">
          <Link href={monthHref(addMonths(month, -1))} className={chip(false)}>
            ← {addMonths(month, -1)}
          </Link>
          <span
            className="font-mono text-md font-semibold text-ink"
            dir="ltr"
            aria-current="true"
          >
            {month}
          </span>
          <Link href={monthHref(addMonths(month, 1))} className={chip(false)}>
            {addMonths(month, 1)} →
          </Link>
          {month !== monthKey(today) ? (
            <Link href={monthHref(monthKey(today))} className={chip(true)}>
              {t('office.pay.thisMonth')}
            </Link>
          ) : null}
          <span className="ms-auto">
            {line.settled ? (
              <span className="text-sm text-success">
                {t('office.status.settled')}
              </span>
            ) : mayCreate ? (
              <Link href={hrefWith(path, search, { pay: '1' })}>
                <Button variant="primary" size="compact">
                  {t('office.pay.record')}
                </Button>
              </Link>
            ) : null}
          </span>
        </div>
        <dl
          data-office-month
          className="grid grid-cols-2 gap-z3 sm:grid-cols-3 lg:grid-cols-6"
        >
          {figure(t('office.col.salary'), line.salary)}
          {figure(t('office.col.advances'), line.advances)}
          {figure(t('office.col.carryIn'), line.carryIn)}
          {figure(t('office.col.net'), line.net)}
          {figure(t('office.col.paid'), line.paid)}
          {figure(t('office.col.remaining'), line.remaining, true)}
        </dl>
      </section>
      {paying ? (
        <PaymentForm
          key={`${employee.id}:${month}`}
          title={`${t('office.pay.record')} — ${employee.name}, ${month}`}
          staffId={employee.id}
          payMonth={month}
          today={today}
          remaining={line.remaining > 0 ? tjsToInput(line.remaining) : ''}
          rates={data.rates}
          words={formWords(t)}
          extra={{ note: t('office.field.note') }}
          errors={formErrors(t)}
          back={back}
          cancelHref={back}
          locale={locale}
        />
      ) : null}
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
