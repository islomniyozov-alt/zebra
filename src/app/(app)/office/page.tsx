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
  readOfficeFunding,
  readOfficeRates,
  summaryRange,
  type MaybeTotals,
  type SummaryLine,
} from '@/lib/office'
import { formatMinor } from '@/lib/office-money'
import { officeCash, type CashLine, type CashTotals } from '@/lib/office-cash'
import { cx } from '@/lib/cx'
import { Table, type Column } from '@/components/ui/Table'
import { EmptyState } from '@/components/ui/EmptyState'
import { Button } from '@/components/ui/Button'
import { PageHeader } from '../_grid/PageHeader'
import { DateRangeFilter } from '../_grid/DateRangeFilter'
import { rangeLabels } from '../_grid/date-range-labels'
import { hrefWith, param, searchOf } from './office-page'

// ---------------------------------------------------------------------------
// DUSHANBE OFFICE → OVERVIEW (TMS §6.12; DUSHANBE-OFFICE-BRIEF.md §6 R7,
// §7). The Summary until v11.73, at /office/summary; the sidebar heading
// opens it now.
//
// THE CASH (v11.73) is `office.funding:read` — OWNER and ADMIN. For OFFICE
// the funding is never read and the block and its table are not rendered:
// absent from the payload, not hidden (§7). Funded, spent and reserve come
// from `officeCash` and nowhere else.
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

const PATH = '/office'

export default async function OfficeSummaryPage({
  searchParams,
}: {
  searchParams: Promise<RawParams>
}) {
  if (!(await currentUserCan('read', 'office'))) notFound()

  const raw = await searchParams
  const { t, locale } = await getLocaleContext()
  const [mayExport, seesCash] = await Promise.all([
    currentUserCan('export', 'office'),
    currentUserCan('read', 'office.funding'),
  ])

  const data = await withCurrentOrg('read', 'office', async (tx) => ({
    expenses: await readOfficeExpenses(tx),
    employees: await readOfficeEmployees(tx),
    rates: await readOfficeRates(tx),
  }))
  // A transaction of its own under `office.funding`, so the permission is
  // asked by the read itself and not only by the flag above.
  const funding = seesCash
    ? await withCurrentOrg('read', 'office.funding', (tx) =>
        readOfficeFunding(tx),
      )
    : null

  const today = officeToday(new Date())
  const range = summaryRange(raw, today)
  const summary = officeSummary(
    data.expenses,
    data.employees,
    data.rates,
    range,
  )
  const cash =
    funding === null
      ? null
      : officeCash(
          {
            funding,
            expenses: data.expenses,
            employees: data.employees,
          },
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

  const pick = (totals: CashTotals) =>
    figure(currency === 'tjs' ? totals.tjs : totals.usd)
  const cashColumns: Column<CashLine>[] = [
    {
      key: 'month',
      header: t('office.summary.month'),
      render: (row) => (
        <span className="font-mono" dir="ltr">
          {row.month}
        </span>
      ),
    },
    ...(['funded', 'spent', 'reserve'] as const).map(
      (key): Column<CashLine> => ({
        key,
        header: `${t(`office.cash.${key}` as MessageKey)}, ${unit}`,
        align: 'end',
        render: (row) => pick(row[key]),
        foot: () => (cash ? pick(cash.total[key]) : null),
      }),
    ),
  ]
  const tile = (label: string, totals: CashTotals) => (
    <div className="flex min-w-[12rem] flex-col gap-z1 rounded-control border border-border bg-surface px-z3 py-z2">
      <span className="text-xs font-medium uppercase tracking-[0.04em] text-ink-2">
        {label}
      </span>
      <span className="font-mono text-md tabular-nums text-ink">
        {formatMinor(totals.tjs, locale)} {t('office.col.tjs')}
      </span>
      <span className="font-mono text-sm tabular-nums text-ink-2">
        {formatMinor(totals.usd, locale)} {t('office.col.usd')}
      </span>
    </div>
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
        title={t('office.overview.title')}
        breadcrumb={[t('nav.group.office'), t('office.overview.title')]}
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
      {cash ? (
        <section
          className="flex flex-col gap-z3 border-b border-border bg-surface-2 px-gutter py-z3"
          aria-label={t('office.cash.title')}
          data-office-cash
        >
          <div className="flex flex-wrap items-center justify-between gap-z2">
            <h2 className="text-md font-semibold text-ink">
              {t('office.cash.title')}
            </h2>
            <Link
              href="/office/funding"
              className="text-sm text-accent hover:underline"
            >
              {t('office.cash.fundingLink')}
            </Link>
          </div>
          <div className="flex flex-wrap gap-z3">
            {tile(t('office.cash.funded'), cash.overall.funded)}
            {tile(t('office.cash.spent'), cash.overall.spent)}
            {tile(t('office.cash.reserve'), cash.overall.reserve)}
          </div>
          <p className="text-xs text-ink-2">{t('office.cash.hint')}</p>
        </section>
      ) : null}
      {cash ? (
        <section className="flex flex-col">
          <h2 className="border-b border-border bg-surface px-gutter py-z2 text-md font-semibold text-ink">
            {t('office.cash.byMonth')}
          </h2>
          <Table
            columns={cashColumns}
            rows={cash.lines}
            footRows={cash.lines}
            rowKey={(row) => row.month}
            caption={t('office.cash.byMonth')}
            totals={{ label: t('office.total') }}
            empty={<EmptyState title={t('office.empty.hint')} body="" />}
          />
        </section>
      ) : null}
      {table(t('office.overview.title'), totalsColumns)}
      {table(t('office.summary.byCategory'), categoryColumns)}
    </>
  )
}
