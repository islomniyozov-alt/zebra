import { notFound } from 'next/navigation'
import {
  currentUserCan,
  readCurrentOrg,
  withCurrentOrg,
} from '@/lib/auth-context'
import type { SessionContext } from '@/lib/session'
import { getLocaleContext } from '@/lib/locale'
import { formatCents } from '@/lib/money'
import { payWeekFor } from '@/lib/settlement-week'
import { recentWeeks, weekFromParam } from '@/lib/payroll'
import { readPayrollBatchesPage } from '@/lib/payroll-batches-page'
import {
  gridColumnsFromRow,
  readGridColumns,
  type GridId,
} from '@/lib/grid-columns'
import { BATCH_COLUMN_KEYS, BATCH_COLUMNS_HIDDEN } from '@/lib/list-columns'
import {
  applyList,
  columnFilterParam,
  sumCents,
  type RawParams,
} from '@/lib/list-view'
import {
  balanceShape,
  batchShape,
  type BalanceGridRow,
  type BatchGridRow,
} from '@/lib/accounting-grids'
import { Table, type Column } from '@/components/ui/Table'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { EmptyState } from '@/components/ui/EmptyState'
import { FilterBar } from '@/components/ui/FilterBar'
import { Tabs } from '@/components/ui/Tabs'
import { GridFooterNav } from '../../_grid/GridFooterNav'
import { PageHeader } from '../../_grid/PageHeader'
import { listRange, windowed } from '../../_grid/window-params'
import { PERIODS, isPeriodKey, periodWindow } from '@/lib/rolling-period'
import { viewContext } from '@/lib/load-views'
import { BatchFilters } from './BatchFilters'
import { ColumnFunnel } from '../../_grid/ColumnFunnel'
import { BulkStatus } from './BulkStatus'
import { GridToolbar } from '../../_grid/GridToolbar'
import { gridView, keepColumns, pagedFooterLabel } from '../../_grid/grid-page'
import Link from 'next/link'
import { Button } from '@/components/ui/Button'
import type { StatusTone } from '@/lib/status'
import { batchWord } from '@/lib/pay-status'
import { payrollStrip, payrollStripHref } from '../payroll-tabs'

// ACCOUNTING → PAYROLL (§6.2, §7.1.6): five tabs over one grid.
//
// ── EACH TAB IS A DIFFERENT QUESTION ──────────────────────────────────────
//
//   Batches            what runs exist, and what state each is in
//   Driver statements  one row per driver-week, across every run
//   Balances           what each driver has earned and owed this year
//   One-time charges   single lines somebody added to a week
//   Scheduled payments what comes off THIS week, every week
//
// None of them is a filter on another, which is §7.1.6's test. "Driver
// statements" is not "Batches, expanded" — a batch is a run and a statement is a
// document, and the second exists without the first for every settlement
// generated before batching.
//
// ── SCHEDULED PAYMENTS IS SCOPED TO THE WEEK, AND CHARGES IS NOT ──────────
//
// The one place this structure could have collapsed into a duplicate. Accounting
// → Charges is org-wide and every week: "who is not paying insurance", which
// needs no batch to answer. This tab is what comes off the week on screen. A rule
// dormant until November shows on one and not the other.

// ── STATUS, TONE AND LABEL: THE OFFICE'S WORDS (§6.2.10 part 7) ──────────
//
// Unposted · Partial posted · Posted · Paid, from `batchWord` in
// `src/lib/pay-status.ts` — typed by the enum there, so a status the map does
// not know fails to compile instead of rendering an empty badge (the cast this
// page once had). An unrecognised value shows raw rather than nothing at all.
const statusOf = (value: string) =>
  batchWord(value) ?? { tone: 'neutral' as StatusTone, label: null }

// TWO TABS: both are a run's totals (§6.2). Driver statements and the two
// charge grids became their own destinations under Payroll.
const TABS = ['batches', 'balances'] as const
type Tab = (typeof TABS)[number]

const GRID_FOR: Record<Tab, GridId> = {
  batches: 'payroll.batches',
  balances: 'payroll.balances',
}

// ── THE COLUMN KEYS, FOR THE PREFERENCE READ ────────────────────────────────
//
// Declared as data rather than derived from the `Column` arrays, because those
// are built inside the component with a translator and the preference has to be
// read in the same transaction as the rows. `tests/accounting-surface.test.ts`
// checks the two against each other, so a column added to one and not the other
// fails rather than quietly becoming unhideable.
const COLUMN_KEYS: Record<Tab, readonly string[]> = {
  // ELEVEN, SO PAST §7.1's NINE — the list and what starts hidden both live in
  // `src/lib/list-columns.ts` (§7.1.7), where one test counts every grid that
  // runs past the cap. This page rendered a 500 from the moment §6.2.9 added
  // gross, deductions and net to it.
  batches: BATCH_COLUMN_KEYS,
  balances: [
    'driver',
    'weeks',
    'opening',
    'gross',
    'deductions',
    'ytd',
    'escrow',
  ],
}

/** §7.1.7. Only the tab that is over the cap names any. */
const HIDDEN_BY_DEFAULT: Record<Tab, readonly string[]> = {
  batches: BATCH_COLUMNS_HIDDEN,
  balances: [],
}

const WEEKS_OFFERED = 12
const PATH = '/payroll/batches'

export default async function PayrollPage({
  searchParams,
}: {
  searchParams: Promise<RawParams>
}) {
  if (!(await currentUserCan('read', 'settlement'))) notFound()

  const raw = await searchParams
  const { t, locale } = await getLocaleContext()
  const mayOpen = await currentUserCan('create', 'settlement')
  const mayDelete = await currentUserCan('delete', 'settlement')
  // A DRIVER'S OWN MONEY IS A SEPARATE PERMISSION from a batch total. Three of
  // the five tabs are `driver.pay`, and a role holding only `settlement` sees
  // Batches and nothing under it.
  const maySeePay = await currentUserCan('read', 'driver.pay')

  const wanted = typeof raw.tab === 'string' ? raw.tab : null
  const requested: Tab = (TABS as readonly string[]).includes(wanted ?? '')
    ? (wanted as Tab)
    : 'batches'
  // AN UNPERMITTED TAB FALLS BACK RATHER THAN 404s. A link somebody was sent
  // should land them somewhere they can read, and the tab strip already does not
  // offer what they cannot see.
  const tab: Tab = !maySeePay && requested !== 'batches' ? 'batches' : requested

  const due = payWeekFor(new Date())
  const chosen =
    weekFromParam(typeof raw.week === 'string' ? raw.week : null) ?? due.period
  const offered = recentWeeks(due.period, WEEKS_OFFERED)
  const year = Number(raw.year) || new Date().getUTCFullYear()

  const search = new URLSearchParams(
    Object.entries(raw).flatMap(([key, value]) =>
      value === undefined
        ? []
        : [
            [key, Array.isArray(value) ? (value[0] ?? '') : value] as [
              string,
              string,
            ],
          ],
    ),
  )

  // THE CHEAP HALF ONLY. `payrollWeek` ran the engine over every driver to
  // find the blockers — 8,493ms and nine statements against 408ms for the
  // grid — so the page waited nine seconds to render four rows. The blockers
  // left this page altogether in §6.2.10 part 8: Create batch lists them.
  //
  // AND THE CHEAP HALF IS ONE STATEMENT (§6.2.9 v11.01): the chosen week's
  // batch, the opened weeks, the column preference and — on the Batches tab
  // only, as before — the grid, its breakdown and the pipeline strip, AS OF
  // TODAY and not windowed (§6.2.8's balance rule). Each is its own named CTE
  // in `readPayrollBatchesPage`.
  const pageInput = (session: SessionContext) => ({
    organizationId: session.organizationId,
    userId: session.userId,
    companyScopes: session.companyScopes,
    period: chosen,
    offered,
    batchesTab: tab === 'batches',
    grid: GRID_FOR[tab],
    balancesYear: tab === 'balances' ? year : null,
  })

  // ONE ROUND TRIP ON EITHER TAB (§6.2.9 v11.03, v11.06): the tenant and the
  // read together, no transaction around them — Balances' year rides in the
  // same statement as a CTE. A transaction opens only when the stored column
  // row is the legacy shape and must be rewritten.
  const data = await readCurrentOrg(
    'read',
    'settlement',
    async (reader, session) => {
      const reads = await readPayrollBatchesPage(reader, pageInput(session))
      const plan = gridColumnsFromRow(
        GRID_FOR[tab],
        COLUMN_KEYS[tab],
        HIDDEN_BY_DEFAULT[tab],
        reads.columnsRow,
      )
      const columns = plan.rewrite
        ? await withCurrentOrg('read', 'settlement', (tx) =>
            readGridColumns(
              tx,
              session.userId,
              GRID_FOR[tab],
              COLUMN_KEYS[tab],
              HIDDEN_BY_DEFAULT[tab],
              { row: reads.columnsRow },
            ),
          )
        : plan.visible
      return { ...reads, columns }
    },
  )

  const day = (value: Date) => value.toISOString().slice(0, 10)
  const money = (cents: number) => (
    <span className="font-mono tabular-nums">{formatCents(cents, locale)}</span>
  )
  const count = (value: number) => (
    <span className="font-mono tabular-nums">{value}</span>
  )
  const errors = {
    'grid.columns.errorEmpty': t('grid.columns.errorEmpty'),
    'grid.columns.errorGrid': t('grid.columns.errorGrid'),
  }
  // ONE CLIENT ISLAND PER HEADER, rather than a client boundary around the
  // grid: `Table` stays server-rendered and only the popover is interactive.
  const funnelFor = (columnKey: string, header: string) => (
    <ColumnFunnel
      param={columnFilterParam(columnKey)}
      column={header}
      labels={{
        open: t('grid.filterColumn'),
        apply: t('grid.filterApply'),
        clear: t('grid.filterClear'),
      }}
    />
  )

  const bulkLabels = {
    selected: t('grid.selected'),
    finalise: t('batches.finaliseSelected'),
    markPaid: t('batches.markPaidSelected'),
    remove: t('batches.deleteSelected'),
    clear: t('grid.clearSelection'),
    blocked: t('batches.bulkBlocked'),
    done: t('batches.bulkDone'),
  }
  const bulkReasons = {
    'batch.error.notFound': t('batch.error.notFound'),
    'batch.error.notDraft': t('batch.error.notDraft'),
    'batch.error.notAWeek': t('batch.error.notAWeek'),
    'batch.error.posted': t('batch.error.posted'),
    'batch.blockers': t('batch.blockers'),
  }

  const footerLabels = {
    of: t('grid.of'),
    previous: t('grid.previous'),
    next: t('grid.next'),
    perPage: t('grid.perPage'),
  }
  const toolbarLabels = {
    export: t('grid.export'),
    columns: t('grid.columns'),
    apply: t('grid.columns.apply'),
    cancel: t('grid.columns.cancel'),
    firstLocked: t('grid.columns.firstLocked'),
  }

  // ── THE FIVE COLUMN SETS ─────────────────────────────────────────────────

  const batchColumns: Column<BatchGridRow>[] = [
    {
      key: 'batchNumber',
      filterable: true,
      header: t('batches.batch'),
      sortable: true,
      render: (row) => (
        <span className="z-identifier font-mono" dir="ltr">
          {row.batchNumber ?? row.id.slice(0, 8)}
        </span>
      ),
    },
    {
      key: 'status',
      filterable: true,
      header: t('payroll.status'),
      sortable: true,
      render: (row) => {
        const state = statusOf(row.status)
        return (
          <StatusBadge
            tone={state.tone}
            label={state.label ? t(state.label) : row.status}
          />
        )
      },
    },
    {
      // §6.2.10 part 7 (R4): read from the batch's audit CREATE row.
      key: 'createdBy',
      filterable: true,
      header: t('batches.createdBy'),
      sortable: true,
      render: (row) => row.createdBy ?? <span className="text-ink-3">—</span>,
    },
    {
      key: 'created',
      header: t('batches.created'),
      sortable: true,
      render: (row) => (
        <span className="font-mono text-xs" dir="ltr">
          {day(row.createdAt)}
        </span>
      ),
    },
    {
      key: 'checkDate',
      header: t('batch.checkDate'),
      sortable: true,
      render: (row) => (
        <span className="font-mono text-xs" dir="ltr">
          {day(row.checkDate)}
        </span>
      ),
    },
    {
      key: 'period',
      header: t('batches.period'),
      sortable: true,
      render: (row) => (
        <span className="font-mono text-xs" dir="ltr">
          {day(row.periodStart)} — {day(row.periodEnd)}
        </span>
      ),
    },
    {
      key: 'statements',
      header: t('batches.statements'),
      align: 'end',
      sortable: true,
      render: (row) => count(row.statements),
      foot: (shown) => count(sumCents(shown, (row) => row.statements)),
    },
    // ── GROSS, DEDUCTIONS, NET — AND NOT AN EQUATION (§6.2.9) ──────────
    //
    // net = gross − deductions + reimbursements + other pay, so these three do
    // NOT subtract to each other. Gross sits first and Net last with Deductions
    // between them, in the order a statement reads, rather than gross and net
    // adjacent inviting the subtraction.
    {
      key: 'gross',
      header: t('payroll.gross'),
      align: 'end',
      sortable: true,
      render: (row) => money(row.grossCents),
      foot: (shown) => money(sumCents(shown, (row) => row.grossCents)),
    },
    {
      key: 'deductions',
      header: t('payroll.deductions'),
      align: 'end',
      sortable: true,
      render: (row) => money(row.deductionsCents),
      foot: (shown) => money(sumCents(shown, (row) => row.deductionsCents)),
    },
    {
      key: 'amount',
      header: t('batches.amount'),
      align: 'end',
      sortable: true,
      render: (row) => money(row.amountCents),
      foot: (shown) => money(sumCents(shown, (row) => row.amountCents)),
    },
    {
      key: 'payCompany',
      filterable: true,
      header: t('batches.payCompany'),
      sortable: true,
      // "ALL AUTHORITIES", because that is what a Zebra batch pays out of
      // (Islom, 2026-09-11) — and the names are on the breakdown rows under the
      // grid. Datatruck needs a real company here only because a batch there
      // belongs to one payer. Owner's ruling, 2026-09-28: no migration.
      render: (row) =>
        row.payCompanyName ?? (
          <span className="text-ink-2">{t('batches.allAuthorities')}</span>
        ),
    },
    {
      key: 'notes',
      filterable: true,
      header: t('batches.notes'),
      truncate: true,
      render: (row) => row.notes ?? <span className="text-ink-3">—</span>,
    },
  ]

  const balanceColumns: Column<BalanceGridRow>[] = [
    {
      key: 'driver',
      header: t('payroll.driver'),
      sortable: true,
      render: (row) => row.driverName,
    },
    {
      key: 'weeks',
      header: t('balances.weeks'),
      align: 'end',
      sortable: true,
      render: (row) => count(row.weeks),
      foot: (shown) => count(sumCents(shown, (row) => row.weeks)),
    },
    {
      key: 'opening',
      header: t('balances.opening'),
      align: 'end',
      sortable: true,
      render: (row) => money(row.openingNetCents),
      foot: (shown) => money(sumCents(shown, (row) => row.openingNetCents)),
    },
    {
      key: 'gross',
      header: t('payroll.gross'),
      align: 'end',
      sortable: true,
      render: (row) => money(row.grossCents),
      foot: (shown) => money(sumCents(shown, (row) => row.grossCents)),
    },
    {
      key: 'deductions',
      header: t('payroll.deductions'),
      align: 'end',
      sortable: true,
      render: (row) => money(row.deductionsCents),
      foot: (shown) => money(sumCents(shown, (row) => row.deductionsCents)),
    },
    {
      key: 'ytd',
      header: t('balances.ytd'),
      align: 'end',
      sortable: true,
      render: (row) => money(row.ytdNetCents),
      foot: (shown) => money(sumCents(shown, (row) => row.ytdNetCents)),
    },
    {
      key: 'escrow',
      header: t('balances.escrow'),
      align: 'end',
      sortable: true,
      render: (row) => money(row.escrowHeldCents),
      foot: (shown) => money(sumCents(shown, (row) => row.escrowHeldCents)),
    },
  ]

  // ── THE TAB STRIP ────────────────────────────────────────────────────────

  // ── NO PERIOD UNLESS ONE IS CHOSEN (§6.2.10 part 8, v11.67) ───────────
  //
  // Owner's brief 2026-12-09: the default is every batch, newest first. A
  // period preset (`?period=`) or a date range (`?from&to`), both by check
  // date (`dateOf`), narrows the list only when chosen inside Filters; a
  // preset wins over a range, and the control never writes both. Anything
  // else — no parameter, the old `?period=all` — is no date filter.
  const listWindow =
    typeof raw.period === 'string' && isPeriodKey(raw.period)
      ? periodWindow(raw.period, new Date())
      : listRange(raw).window

  const tabHref = (key: string) => {
    const next = new URLSearchParams(search)
    next.set('tab', key)
    // EACH TAB OWNS ITS SORT AND ITS PAGE (§7.1.6). Carrying `sort=amount` into a
    // grid with no amount column would silently fall back to that grid's default
    // while the URL claimed otherwise.
    next.delete('sort')
    next.delete('dir')
    next.delete('page')
    return `${PATH}?${next}`
  }

  // PAYROLL'S ONE STRIP (§6.2.10 part 7, R10): this page's two tabs keep the
  // week and the year in their links; Driver statements and One-time charges
  // are their own routes. `TABS` above is still what `?tab=` narrows against.
  const visibleTabs = payrollStrip({
    batches: true,
    pay: maySeePay,
    t,
  })
  const stripHref = (key: string) =>
    payrollStripHref(key, {
      batches: tabHref('batches'),
      balances: tabHref('balances'),
    })

  const header = (
    <>
      <PageHeader
        title={t('accounting.payroll.title')}
        breadcrumb={[t('nav.group.payroll'), t('payroll.tab.batches')]}
        action={
          // CREATE NEW BATCH (§6.2.10 part 8, Uktam item 3): the create flow
          // on the last full settlement week, as Open batch was. A week's
          // refresh, finalise and mark-paid are on the batch's own page.
          tab === 'batches' && mayOpen ? (
            <Link
              href={`/payroll/batches/new?from=${day(chosen.start)}&to=${day(chosen.end)}`}
            >
              <Button variant="primary" size="compact">
                {t('batch.createNew')}
              </Button>
            </Link>
          ) : null
        }
      />
      <Tabs
        tabs={visibleTabs}
        active={tab}
        hrefFor={stripHref}
        label={t('grid.tabs')}
      />
    </>
  )

  // ── ONE GRID, CHOSEN BY THE TAB ──────────────────────────────────────────
  //
  // Each branch is the same six steps — filter, sort, paginate, keep columns,
  // render, paginate control — over a different row type. `gridView` is the
  // arithmetic so that "paginate before filtering" is not reachable from here.
  //
  // THE BATCHES TAB IS THE TABLE (§6.2.10 part 8, Uktam item 3): no pipeline
  // strip, no week strip, no blockers banner. The blockers are in Create,
  // as "Drivers without a pay rule".

  if (tab === 'batches') {
    const view = gridView(
      data.batches,
      windowed(raw, listWindow),
      batchShape,
      applyList,
    )
    const columns = keepColumns(batchColumns, data.columns)
    return (
      <>
        {header}
        <div className="flex flex-wrap items-center gap-z3 border-b border-border bg-surface px-gutter py-z2">
          <BatchFilters
            today={viewContext([], new Date()).today}
            labels={{
              open: t('batches.filters'),
              period: t('dash.period'),
              range: t('batch.checkDate'),
              from: t('loads.filter.range.from'),
              to: t('loads.filter.range.to'),
              clear: t('loads.filter.range.clear'),
              periods: Object.fromEntries(
                PERIODS.map((key) => [key, t(`dash.period.${key}`)]),
              ) as Record<(typeof PERIODS)[number], string>,
            }}
          />
        </div>
        <FilterBar
          groups={[]}
          search={{
            param: 'q',
            label: t('accounting.search'),
            placeholder: t('batches.batch'),
          }}
          clearLabel={t('filter.clear')}
          moreLabel={t('filter.more')}
        />
        <div className="flex items-center justify-end gap-z2 border-b border-border bg-surface px-gutter py-z2">
          <GridToolbar
            grid="payroll.batches"
            columns={batchColumns.map((column) => ({
              key: column.key,
              header: column.header,
            }))}
            visible={data.columns}
            search={search}
            labels={toolbarLabels}
            errors={errors}
          />
        </div>
        <BulkStatus
          labels={bulkLabels}
          reasons={bulkReasons}
          mayDelete={mayDelete}
        >
          <Table
            columns={columns}
            rows={view.paged.rows}
            footRows={view.filtered}
            rowKey={(row) => row.id}
            rowHref={(row) => `/settlements/batches/${row.id}`}
            funnelFor={funnelFor}
            selection={{ name: 'batch', label: t('grid.select') }}
            // §6.2 — AN INDENTED CONTINUATION OF ITS PARENT ROW. It was
            // rendered after the table, which put it under the FOOT: four
            // batches and ten authority rows became two lists to match up by
            // number. A reader comparing shares of one week needs them
            // adjacent (rule 1).
            rowDetail={(row) =>
              row.breakdown.length === 0 ? null : (
                <span className="flex flex-wrap items-baseline gap-x-z4 gap-y-z1">
                  <span className="uppercase tracking-[0.04em] text-ink-3">
                    {t('batches.breakdown')}
                  </span>
                  {row.breakdown.map((company) => (
                    <span key={company.companyId}>
                      {company.companyName}{' '}
                      <span className="font-mono tabular-nums text-ink">
                        {formatCents(company.amountCents, locale)}
                      </span>{' '}
                      <span className="font-mono tabular-nums text-ink-3">
                        ({company.statements})
                      </span>
                    </span>
                  ))}
                </span>
              )
            }
            stripeTone={(row) => statusOf(row.status).tone}
            caption={t('payroll.tab.batches')}
            sort={{
              key: view.sort.key,
              dir: view.sort.dir,
              hrefFor: view.sortFor(PATH),
              label: t('accounting.sortBy'),
            }}
            totals={{
              label: pagedFooterLabel(
                t('accounting.total'),
                t('grid.rows'),
                view.paged,
              ),
            }}
            empty={
              <EmptyState
                title={t('batches.empty')}
                body={t('accounting.emptyHint')}
              />
            }
          />
        </BulkStatus>
        <GridFooterNav
          paged={view.paged}
          per={view.params.per}
          path={PATH}
          search={search}
          hrefForPage={view.hrefForPage(PATH)}
          labels={footerLabels}
        />
      </>
    )
  }

  // ── BALANCES IS THE OTHER TAB, AND THE TAIL ─────────────────────────────
  //
  // `batches` returns above, so `tab` is narrowed to this one here. Written as
  // a third guarded branch the function would have no final return, and the
  // two-tab shape would be stated twice — once in TABS and once in a chain of
  // ifs that has to agree with it.

  const view = gridView(data.balances, raw, balanceShape, applyList)
  const columns = keepColumns(balanceColumns, data.columns)
  return (
    <>
      {header}
      <FilterBar
        groups={[]}
        search={{
          param: 'q',
          label: t('accounting.search'),
          placeholder: t('payroll.driver'),
        }}
        clearLabel={t('filter.clear')}
        moreLabel={t('filter.more')}
      />
      <div className="flex items-center justify-between gap-z2 border-b border-border bg-surface px-gutter py-z2">
        {/* THE YEAR, because YTD is per calendar year and nothing else on this
         * grid says which one. A range would be wrong here: a YTD figure over
         * an arbitrary window is not a YTD figure. */}
        <span className="text-xs text-ink-2">
          {t('balances.year')}{' '}
          <span className="font-mono text-ink" dir="ltr">
            {year}
          </span>
        </span>
        <GridToolbar
          grid="payroll.balances"
          columns={balanceColumns.map((column) => ({
            key: column.key,
            header: column.header,
          }))}
          visible={data.columns}
          search={search}
          labels={toolbarLabels}
          errors={errors}
        />
      </div>
      <Table
        columns={columns}
        rows={view.paged.rows}
        footRows={view.filtered}
        rowKey={(row) => row.driverId}
        rowHref={(row) => `/drivers/${row.driverId}`}
        caption={t('payroll.tab.balances')}
        sort={{
          key: view.sort.key,
          dir: view.sort.dir,
          hrefFor: view.sortFor(PATH),
          label: t('accounting.sortBy'),
        }}
        totals={{
          label: pagedFooterLabel(
            t('accounting.total'),
            t('grid.rows'),
            view.paged,
          ),
        }}
        empty={
          <EmptyState
            title={t('balances.empty')}
            body={t('balances.emptyHint')}
          />
        }
      />
      <GridFooterNav
        paged={view.paged}
        per={view.params.per}
        path={PATH}
        search={search}
        hrefForPage={view.hrefForPage(PATH)}
        labels={footerLabels}
      />
    </>
  )
}
