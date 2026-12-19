import Link from 'next/link'
import { notFound } from 'next/navigation'
import { currentUserCan, withCurrentOrg } from '@/lib/auth-context'
import { getLocaleContext } from '@/lib/locale'
import type { RawParams } from '@/lib/list-view'
import {
  advanceList,
  advancesOf,
  officeAdvanceShape,
  officeRangeParams,
  officeToday,
  readOfficeEmployees,
  readOfficeRates,
  readOfficeTeams,
  teamName,
  totalsOf,
  type OfficeAdvanceRow,
} from '@/lib/office'
import { formatMinor } from '@/lib/office-money'
import { Table, type Column } from '@/components/ui/Table'
import { EmptyState } from '@/components/ui/EmptyState'
import { FilterBar } from '@/components/ui/FilterBar'
import { ListSearch } from '@/components/ui/ListSearch'
import { Button } from '@/components/ui/Button'
import { PageHeader } from '../../_grid/PageHeader'
import { GridFooterNav } from '../../_grid/GridFooterNav'
import { DateRangeFilter } from '../../_grid/DateRangeFilter'
import { rangeLabels } from '../../_grid/date-range-labels'
import { gridView, pagedFooterLabel } from '../../_grid/grid-page'
import { AdvanceForm, DeleteRow } from '../OfficeForms'
import {
  formErrors,
  formWords,
  hrefWith,
  param,
  searchOf,
  teamLabel,
} from '../office-page'

// ---------------------------------------------------------------------------
// DUSHANBE OFFICE → ADVANCES (TMS §6.12; DUSHANBE-OFFICE-BRIEF.md §6 R2, R5,
// R9). Cash handed to an employee ahead of pay, deducted from the salary of
// its date's month. Every row comes through `advanceList`; the totals line
// sums every page of the filtered set. Delete only — a wrong advance is
// deleted and entered again.
// ---------------------------------------------------------------------------

const PATH = '/office/advances'

export default async function OfficeAdvancesPage({
  searchParams,
}: {
  searchParams: Promise<RawParams>
}) {
  if (!(await currentUserCan('read', 'office'))) notFound()

  const raw = await searchParams
  const { t, locale } = await getLocaleContext()
  const [mayCreate, mayDelete] = await Promise.all([
    currentUserCan('create', 'office'),
    currentUserCan('delete', 'office'),
  ])
  const adding = mayCreate && param(raw.add) !== null

  const data = await withCurrentOrg('read', 'office', async (tx) => ({
    employees: await readOfficeEmployees(tx),
    teams: await readOfficeTeams(tx),
    rates: adding ? await readOfficeRates(tx) : [],
  }))

  const today = officeToday(new Date())
  const search = searchOf(raw)
  const back = hrefWith(PATH, search, { add: null })
  const params = officeRangeParams(raw)
  const view = gridView(
    advancesOf(data.employees),
    params,
    officeAdvanceShape,
    (rows) => advanceList(rows, params),
  )
  const totals = totalsOf(view.filtered)
  const label = teamLabel(t)
  const inactive = t('office.inactiveSuffix')
  const minor = (value: number) => (
    <span className="font-mono tabular-nums">{formatMinor(value, locale)}</span>
  )

  const columns: Column<OfficeAdvanceRow>[] = [
    {
      key: 'date',
      header: t('office.field.date'),
      sortable: true,
      render: (row) => (
        <span className="font-mono" dir="ltr">
          {row.date.toISOString().slice(0, 10)}
        </span>
      ),
    },
    {
      key: 'person',
      header: t('office.field.person'),
      sortable: true,
      truncate: true,
      render: (row) => (
        <Link
          href={`/office/employees/${row.staffId}`}
          className="text-accent hover:underline"
        >
          {row.staffName}
        </Link>
      ),
    },
    {
      key: 'team',
      header: t('office.field.team'),
      render: (row) => teamName(row.teamKey, data.teams, label),
    },
    {
      key: 'amount',
      header: t('office.field.amount'),
      align: 'end',
      sortable: true,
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
      sortable: true,
      render: (row) => minor(row.amountTjsDirams),
      foot: () => minor(totals.tjs),
    },
    {
      key: 'usd',
      header: t('office.col.usd'),
      align: 'end',
      sortable: true,
      render: (row) => minor(row.amountUsdCents),
      foot: () => minor(totals.usd),
    },
    {
      key: 'note',
      header: t('office.field.note'),
      sortable: true,
      truncate: true,
      render: (row) => row.note ?? '—',
    },
    {
      key: 'enteredBy',
      header: t('office.field.enteredBy'),
      sortable: true,
      truncate: true,
      render: (row) => row.enteredByName ?? '—',
    },
  ]

  const people = data.employees
    .filter((row) => row.active)
    .map((row) => ({ value: row.id, label: row.name }))

  return (
    <>
      <PageHeader
        title={t('office.advances.title')}
        breadcrumb={[t('nav.group.office'), t('office.advances.title')]}
        action={
          mayCreate ? (
            <Link href={hrefWith(PATH, search, { add: '1' })}>
              <Button variant="primary" size="compact">
                {t('office.add.advance')}
              </Button>
            </Link>
          ) : null
        }
      />
      <ListSearch
        param="q"
        label={t('search.label')}
        placeholder={t('office.advances.searchHint')}
      />
      {adding ? (
        <AdvanceForm
          title={t('office.add.advance')}
          today={today}
          people={people}
          staffId={param(raw.staff) ?? ''}
          rates={data.rates}
          words={formWords(t)}
          extra={{
            person: t('office.field.person'),
            note: t('office.field.note'),
          }}
          errors={formErrors(t)}
          back={back}
          cancelHref={back}
          locale={locale}
        />
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-z3 border-b border-border bg-surface px-gutter py-z2">
        <DateRangeFilter
          fromParam="from"
          toParam="to"
          today={today}
          labels={rangeLabels(t, 'office.field.date')}
        />
      </div>
      <FilterBar
        groups={[
          {
            param: 'staff',
            label: t('office.field.person'),
            choices: data.employees.map((row) => ({
              value: row.id,
              label: row.active ? row.name : `${row.name} ${inactive}`,
            })),
            truncate: true,
          },
        ]}
        clearLabel={t('filter.clear')}
        moreLabel={t('filter.more')}
      />
      <Table
        columns={columns}
        rows={view.paged.rows}
        footRows={view.filtered}
        rowKey={(row) => row.id}
        caption={t('office.advances.title')}
        sort={{
          key: view.sort.key,
          dir: view.sort.dir,
          hrefFor: view.sortFor(PATH),
          label: t('accounting.sortBy'),
        }}
        totals={{
          label: pagedFooterLabel(
            t('office.total'),
            t('grid.rows'),
            view.paged,
          ),
        }}
        rowActions={
          mayDelete
            ? (row) => (
                <DeleteRow
                  kind="advance"
                  id={row.id}
                  back={back}
                  label={t('office.delete')}
                  confirm={t('office.delete.confirm')}
                  errors={formErrors(t)}
                />
              )
            : undefined
        }
        empty={
          <EmptyState
            title={t('office.empty.advances')}
            body={t('office.empty.hint')}
          />
        }
      />
      <GridFooterNav
        paged={view.paged}
        per={view.params.per}
        path={PATH}
        search={search}
        hrefForPage={view.hrefForPage(PATH)}
        labels={{
          of: t('grid.of'),
          previous: t('grid.previous'),
          next: t('grid.next'),
          perPage: t('grid.perPage'),
        }}
      />
    </>
  )
}
