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
  OFFICE_TEAMS,
  officeSummary,
  officeToday,
  readOfficeExpenses,
  readOfficePayments,
  summaryRange,
  type SummaryLine,
  type Totals,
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
// DUSHANBE OFFICE → SUMMARY (TMS §6.12; DUSHANBE-OFFICE-BRIEF.md D12).
//
// One line per calendar month in the range, a month with nothing in it as a
// line of zeros. Three tables, because §7.1.7 caps a table at nine columns:
// the month's totals (TJS, USD, expenses, staff), then the expense categories,
// then the staff teams. The split columns read USD, or TJS with `?cur=tjs`.
// Every figure is a sum of STORED amounts — no rate is read (D2) — over the
// rows `expenseList` and `paymentList` select for the range.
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

  const data = await withCurrentOrg('read', 'office', async (tx) => {
    const expenses = await readOfficeExpenses(tx)
    const payments = await readOfficePayments(tx)
    return { expenses, payments }
  })

  const today = officeToday(new Date())
  const range = summaryRange(raw, today)
  const summary = officeSummary(data.expenses, data.payments, range)
  const currency = param(raw.cur) === 'tjs' ? 'tjs' : 'usd'
  const search = searchOf(raw)
  const twelve = lastTwelveMonths(today)
  const onTwelve =
    dateRange(param(raw.from), param(raw.to)) === null ||
    (range.from === twelve.from && range.to === twelve.to)

  const figure = (value: number) => (
    <span className="font-mono tabular-nums">{formatMinor(value, locale)}</span>
  )
  const split = (totals: Totals) =>
    figure(currency === 'tjs' ? totals.tjs : totals.usd)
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

  const totalsColumns: Column<SummaryLine>[] = [
    month,
    {
      key: 'totalTjs',
      header: t('office.summary.totalTjs'),
      align: 'end',
      render: (row) => figure(row.total.tjs),
      foot: () => figure(summary.total.total.tjs),
    },
    {
      key: 'totalUsd',
      header: t('office.summary.totalUsd'),
      align: 'end',
      render: (row) => figure(row.total.usd),
      foot: () => figure(summary.total.total.usd),
    },
    {
      key: 'expenses',
      header: `${t('office.summary.expenses')}, ${unit}`,
      align: 'end',
      render: (row) => split(row.expenses),
      foot: () => split(summary.total.expenses),
    },
    {
      key: 'staff',
      header: `${t('office.summary.staff')}, ${unit}`,
      align: 'end',
      render: (row) => split(row.staff),
      foot: () => split(summary.total.staff),
    },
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

  const teamColumns: Column<SummaryLine>[] = [
    month,
    ...OFFICE_TEAMS.map(
      (team): Column<SummaryLine> => ({
        key: team,
        header: t(`office.team.${team}` as MessageKey),
        align: 'end',
        render: (row) => split(row.byTeam[team]),
        foot: () => split(summary.total.byTeam[team]),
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
    hrefWith(PATH, search, { cur: value === 'usd' ? null : value })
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
            {t('office.summary.splitIn')}
          </span>
          <Link href={currencyHref('usd')} className={chip(currency === 'usd')}>
            {t('office.col.usd')}
          </Link>
          <Link href={currencyHref('tjs')} className={chip(currency === 'tjs')}>
            {t('office.col.tjs')}
          </Link>
        </div>
      </div>
      {table(t('office.summary.title'), totalsColumns)}
      {table(t('office.summary.byCategory'), categoryColumns)}
      {table(t('office.summary.byTeam'), teamColumns)}
    </>
  )
}
