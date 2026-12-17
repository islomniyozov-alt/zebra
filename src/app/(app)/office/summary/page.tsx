import Link from 'next/link'
import { notFound } from 'next/navigation'
import { currentUserCan, withCurrentOrg } from '@/lib/auth-context'
import { getLocaleContext } from '@/lib/locale'
import type { MessageKey } from '@/lib/i18n'
import type { RawParams } from '@/lib/list-view'
import { dateRange } from '@/lib/date-range'
import {
  lastTwelveMonths,
  OFFICE_CATEGORIES,
  officeSummary,
  officeToday,
  readOfficeEmployees,
  readOfficeExpenses,
  readOfficeRates,
  summaryRange,
  type MaybeTotals,
  type SummaryLine,
} from '@/lib/office'
import { formatMinor } from '@/lib/office-money'
import { cx } from '@/lib/cx'
import { Table, type Column } from '@/components/ui/Table'
import { EmptyState } from '@/components/ui/EmptyState'
import { Button } from '@/components/ui/Button'
import { PageHeader } from '../../_grid/PageHeader'
import { DateRangeFilter } from '../../_grid/DateRangeFilter'
import { rangeLabels } from '../../_grid/date-range-labels'
import { hrefWith, param, searchOf } from '../office-page'

// ---------------------------------------------------------------------------
// DUSHANBE OFFICE → SUMMARY (TMS §6.12; DUSHANBE-OFFICE-BRIEF.md §6 R7).
//
// One line per calendar month in the range, a month with nothing in it as a
// line of zeros. Two tables, because §7.1.7 caps a table at nine columns:
// Salaries owed, Advances, Salary paid, Expenses and Total office cost (owed
// + expenses); then the eight expense categories. One currency on screen —
// TJS by default, USD with `?cur=usd`; the CSV carries both. Owed, advances
// and paid are the employees' own month lines (the Pay view's figures);
// expenses come through `expenseList`. Owed salary in USD with no rate in
// force is shown as "—", not as zero.
// ---------------------------------------------------------------------------

const PATH = '/office/summary'

export default async function OfficeSummaryPage({
  searchParams,
}: {
  searchParams: Promise<RawParams>
}) {
  if (!(await currentUserCan('read', 'office'))) notFound()

  const raw = await searchParams
  const { t, locale } = await getLocaleContext()
  const mayExport = await currentUserCan('export', 'office')

  const data = await withCurrentOrg('read', 'office', async (tx) => ({
    expenses: await readOfficeExpenses(tx),
    employees: await readOfficeEmployees(tx),
    rates: await readOfficeRates(tx),
  }))

  const today = officeToday(new Date())
  const range = summaryRange(raw, today)
  const summary = officeSummary(
    data.expenses,
    data.employees,
    data.rates,
    range,
  )
  const currency = param(raw.cur) === 'usd' ? 'usd' : 'tjs'
  const search = searchOf(raw)
  const twelve = lastTwelveMonths(today)
  const onTwelve =
    dateRange(param(raw.from), param(raw.to)) === null ||
    (range.from === twelve.from && range.to === twelve.to)

  const figure = (value: number) => (
    <span className="font-mono tabular-nums">{formatMinor(value, locale)}</span>
  )
  const split = (totals: MaybeTotals) =>
    currency === 'tjs' ? (
      figure(totals.tjs)
    ) : totals.usd === null ? (
      <span className="text-ink-3">—</span>
    ) : (
      figure(totals.usd)
    )
  const unit = currency === 'tjs' ? t('office.col.tjs') : t('office.col.usd')

  const month: Column<SummaryLine> = {
    key: 'month',
    header: t('office.summary.month'),
    render: (row) => (
      <span className="font-mono" dir="ltr">
        {row.month}
      </span>
    ),
  }

  const column = (
    key: 'owed' | 'advances' | 'paid' | 'expenses' | 'total',
    header: string,
  ): Column<SummaryLine> => ({
    key,
    header: `${header}, ${unit}`,
    align: 'end',
    render: (row) => split(row[key]),
    foot: () => split(summary.total[key]),
  })

  const totalsColumns: Column<SummaryLine>[] = [
    month,
    column('owed', t('office.summary.owed')),
    column('advances', t('office.summary.advances')),
    column('paid', t('office.summary.paid')),
    column('expenses', t('office.summary.expenses')),
    column('total', t('office.summary.total')),
  ]

  const categoryColumns: Column<SummaryLine>[] = [
    month,
    ...OFFICE_CATEGORIES.map(
      (category): Column<SummaryLine> => ({
        key: category,
        header: t(`office.category.${category}` as MessageKey),
        align: 'end',
        render: (row) => split(row.byCategory[category]),
        foot: () => split(summary.total.byCategory[category]),
      }),
    ),
  ]

  const table = (caption: string, columns: Column<SummaryLine>[]) => (
    <section className="flex flex-col">
      <h2 className="border-b border-border bg-surface px-gutter py-z2 text-md font-semibold text-ink">
        {caption}
      </h2>
      <Table
        columns={columns}
        rows={summary.lines}
        footRows={summary.lines}
        rowKey={(row) => row.month}
        caption={caption}
        totals={{ label: t('office.total') }}
        empty={<EmptyState title={t('office.empty.hint')} body="" />}
      />
    </section>
  )

  const currencyHref = (value: 'usd' | 'tjs') =>
    hrefWith(PATH, search, { cur: value === 'tjs' ? null : value })
  const chip = (on: boolean) =>
    // The filter chip's own look (FilterBar), lit and idle.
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
        title={t('office.summary.title')}
        breadcrumb={[t('nav.group.office'), t('office.summary.title')]}
        action={
          mayExport ? (
            <a href={hrefWith(`${PATH}/export`, search, { cur: null })}>
              <Button variant="secondary" size="compact">
                {t('grid.export')}
              </Button>
            </a>
          ) : null
        }
      />
      <div className="flex flex-wrap items-center justify-between gap-z3 border-b border-border bg-surface px-gutter py-z2">
        <div className="flex flex-wrap items-center gap-z2">
          <Link
            href={hrefWith(PATH, search, { from: null, to: null })}
            className={chip(onTwelve)}
            aria-current={onTwelve ? 'true' : undefined}
          >
            {t('office.summary.last12')}
          </Link>
          <DateRangeFilter
            fromParam="from"
            toParam="to"
            today={today}
            labels={rangeLabels(t, 'office.field.date')}
          />
        </div>
        <div className="flex items-center gap-z2">
          <span className="text-xs text-ink-2">
            {t('office.summary.shownIn')}
          </span>
          <Link href={currencyHref('tjs')} className={chip(currency === 'tjs')}>
            {t('office.col.tjs')}
          </Link>
          <Link href={currencyHref('usd')} className={chip(currency === 'usd')}>
            {t('office.col.usd')}
          </Link>
        </div>
      </div>
      {table(t('office.summary.title'), totalsColumns)}
      {table(t('office.summary.byCategory'), categoryColumns)}
    </>
  )
}
