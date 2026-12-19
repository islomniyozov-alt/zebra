import { ListSearch } from '@/components/ui/ListSearch'
import { rowMatches, searchWords } from '@/lib/search-words'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { currentUserCan, withCurrentOrg } from '@/lib/auth-context'
import { getLocaleContext } from '@/lib/locale'
import type { RawParams } from '@/lib/list-view'
import {
  employeeMonth,
  officeToday,
  readOfficeEmployees,
  readOfficeRates,
} from '@/lib/office'
import {
  addMonths,
  isMonth,
  monthKey,
  onPayView,
  payTotals,
  type MonthLine,
} from '@/lib/office-pay'
import { formatMinor, tjsToInput } from '@/lib/office-money'
import { cx } from '@/lib/cx'
import { Table, type Column } from '@/components/ui/Table'
import { EmptyState } from '@/components/ui/EmptyState'
import { PageHeader } from '../../_grid/PageHeader'
import { PaymentForm } from '../OfficeForms'
import {
  formErrors,
  formWords,
  hrefWith,
  param,
  searchOf,
} from '../office-page'

// ---------------------------------------------------------------------------
// DUSHANBE OFFICE → PAY (TMS §6.12; DUSHANBE-OFFICE-BRIEF.md §6 R4–R6).
//
// One month, one row per active employee — and any inactive one with
// something in that month — from `employeeMonth`, the same month line the
// ledger and the Summary read: salary − advances − carry-over = net to pay,
// paid so far, remaining, Settled at 0. "Record payment" opens the form on the
// row, and the payment belongs to THIS month whatever its date.
// ---------------------------------------------------------------------------

const PATH = '/office/pay'

interface PayRow {
  id: string
  name: string
  active: boolean
  line: MonthLine
}

export default async function OfficePayPage({
  searchParams,
}: {
  searchParams: Promise<RawParams>
}) {
  if (!(await currentUserCan('read', 'office'))) notFound()

  const raw = await searchParams
  const { t, locale } = await getLocaleContext()
  const mayCreate = await currentUserCan('create', 'office')

  const today = officeToday(new Date())
  const asked = param(raw.month)
  const month = isMonth(asked) ? asked : monthKey(today)
  const paying = mayCreate ? param(raw.pay) : null

  const data = await withCurrentOrg('read', 'office', async (tx) => ({
    employees: await readOfficeEmployees(tx),
    rates: paying === null ? [] : await readOfficeRates(tx),
  }))

  const rows: PayRow[] = data.employees
    .map((employee) => ({
      id: employee.id,
      name: employee.name,
      active: employee.active,
      line: employeeMonth(employee, month),
    }))
    .filter((row) => onPayView(row.active, row.line))
    // THE SEARCH BAR (§7.4 v11.75): the employee's name; the totals below are
    // over what it leaves.
    .filter((row) => rowMatches(searchWords(param(raw.q)), row.name))
  const totals = payTotals(rows.map((row) => row.line))
  const search = searchOf(raw)
  const back = hrefWith(PATH, search, { pay: null })
  const minor = (value: number) => (
    <span className="font-mono tabular-nums">{formatMinor(value, locale)}</span>
  )
  const inactive = t('office.inactiveSuffix')

  const columns: Column<PayRow>[] = [
    {
      key: 'name',
      header: t('office.field.person'),
      truncate: true,
      render: (row) => (
        <Link
          href={`/office/employees/${row.id}`}
          className="text-accent hover:underline"
        >
          {row.active ? row.name : `${row.name} ${inactive}`}
        </Link>
      ),
    },
    {
      key: 'salary',
      header: t('office.col.salary'),
      align: 'end',
      render: (row) => minor(row.line.salary),
      foot: () => minor(totals.salary),
    },
    {
      key: 'advances',
      header: t('office.col.advances'),
      align: 'end',
      render: (row) => minor(row.line.advances),
      foot: () => minor(totals.advances),
    },
    {
      key: 'carryIn',
      header: t('office.col.carryIn'),
      align: 'end',
      render: (row) => minor(row.line.carryIn),
      foot: () => minor(totals.carryIn),
    },
    {
      key: 'net',
      header: t('office.col.net'),
      align: 'end',
      render: (row) => minor(row.line.net),
      foot: () => minor(totals.net),
    },
    {
      key: 'paid',
      header: t('office.col.paid'),
      align: 'end',
      render: (row) => minor(row.line.paid),
      foot: () => minor(totals.paid),
    },
    {
      key: 'remaining',
      header: t('office.col.remaining'),
      align: 'end',
      render: (row) => minor(row.line.remaining),
      foot: () => minor(totals.remaining),
    },
    {
      key: 'status',
      header: t('office.col.status'),
      render: (row) =>
        row.line.settled ? (
          <span className="text-success">{t('office.status.settled')}</span>
        ) : row.line.salary > 0 ? (
          t('office.status.open')
        ) : (
          '—'
        ),
    },
  ]

  const payee = paying === null ? null : rows.find((row) => row.id === paying)
  const monthHref = (value: string) =>
    hrefWith(PATH, search, {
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

  return (
    <>
      <PageHeader
        title={t('office.pay.title')}
        breadcrumb={[t('nav.group.office'), t('office.pay.title')]}
      />
      <ListSearch
        param="q"
        label={t('search.label')}
        placeholder={t('office.pay.searchHint')}
      />
      <div className="flex flex-wrap items-center gap-z2 border-b border-border bg-surface px-gutter py-z2">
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
      </div>
      {payee ? (
        <PaymentForm
          key={`${payee.id}:${month}`}
          title={`${t('office.pay.record')} — ${payee.name}, ${month}`}
          staffId={payee.id}
          payMonth={month}
          today={today}
          remaining={
            payee.line.remaining > 0 ? tjsToInput(payee.line.remaining) : ''
          }
          rates={data.rates}
          words={formWords(t)}
          extra={{ note: t('office.field.note') }}
          errors={formErrors(t)}
          back={back}
          cancelHref={back}
          locale={locale}
        />
      ) : null}
      <Table
        columns={columns}
        rows={rows}
        footRows={rows}
        rowKey={(row) => row.id}
        caption={t('office.pay.title')}
        totals={{ label: t('office.total') }}
        rowActions={
          mayCreate
            ? (row) => (
                <Link
                  href={hrefWith(PATH, search, { pay: row.id })}
                  className="text-xs text-accent hover:underline"
                >
                  {t('office.pay.record')}
                </Link>
              )
            : undefined
        }
        empty={
          <EmptyState
            title={t('office.empty.pay')}
            body={t('office.empty.payHint')}
          />
        }
      />
    </>
  )
}
