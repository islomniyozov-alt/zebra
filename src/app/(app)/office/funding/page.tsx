import Link from 'next/link'
import { notFound } from 'next/navigation'
import { currentUserCan, withCurrentOrg } from '@/lib/auth-context'
import { getLocaleContext } from '@/lib/locale'
import type { RawParams } from '@/lib/list-view'
import {
  fundingList,
  officeFundingShape,
  officeRangeParams,
  officeToday,
  readOfficeFunding,
  readOfficeRates,
  totalsOf,
  type OfficeFundingRow,
} from '@/lib/office'
import { formatMinor, formatRate, tjsToInput } from '@/lib/office-money'
import { Table, type Column } from '@/components/ui/Table'
import { EmptyState } from '@/components/ui/EmptyState'
import { FilterBar } from '@/components/ui/FilterBar'
import { Button } from '@/components/ui/Button'
import { PageHeader } from '../../_grid/PageHeader'
import { GridFooterNav } from '../../_grid/GridFooterNav'
import { DateRangeFilter } from '../../_grid/DateRangeFilter'
import { rangeLabels } from '../../_grid/date-range-labels'
import { gridView, pagedFooterLabel } from '../../_grid/grid-page'
import { DeleteRow, FundingForm } from '../OfficeForms'
import {
  formErrors,
  formWords,
  hrefWith,
  param,
  searchOf,
} from '../office-page'

// ---------------------------------------------------------------------------
// DUSHANBE OFFICE → OVERVIEW → FUNDING (TMS §6.12 v11.73; brief §7).
//
// The cash brought into the office. `office.funding` — OWNER and ADMIN; the
// OFFICE role is answered 404 here, by the permission, not by the sidebar.
// Every row comes through `fundingList`, the same predicate the CSV calls;
// the totals line sums every page of the filtered set.
// ---------------------------------------------------------------------------

const PATH = '/office/funding'

export default async function OfficeFundingPage({
  searchParams,
}: {
  searchParams: Promise<RawParams>
}) {
  if (!(await currentUserCan('read', 'office.funding'))) notFound()

  const raw = await searchParams
  const { t, locale } = await getLocaleContext()
  const [mayCreate, mayUpdate, mayDelete, mayExport] = await Promise.all([
    currentUserCan('create', 'office.funding'),
    currentUserCan('update', 'office.funding'),
    currentUserCan('delete', 'office.funding'),
    currentUserCan('export', 'office.funding'),
  ])

  const editId = mayUpdate ? param(raw.edit) : null
  const adding = mayCreate && param(raw.add) !== null && editId === null

  const data = await withCurrentOrg('read', 'office.funding', async (tx) => {
    const funding = await readOfficeFunding(tx)
    const rates = adding || editId !== null ? await readOfficeRates(tx) : []
    return { funding, rates }
  })

  const today = officeToday(new Date())
  const search = searchOf(raw)
  const params = officeRangeParams(raw)
  const view = gridView(data.funding, params, officeFundingShape, (rows) =>
    fundingList(rows, params),
  )
  const totals = totalsOf(view.filtered)
  const back = hrefWith(PATH, search, { add: null, edit: null })

  const minor = (value: number) => (
    <span className="font-mono tabular-nums">{formatMinor(value, locale)}</span>
  )

  const columns: Column<OfficeFundingRow>[] = [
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
      key: 'rate',
      header: t('office.col.rate'),
      align: 'end',
      sortable: true,
      render: (row) => (
        <span className="font-mono tabular-nums">
          {formatRate(row.rateTjsPerUsd4, locale)}
        </span>
      ),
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
      key: 'broughtBy',
      header: t('office.field.broughtBy'),
      sortable: true,
      truncate: true,
      render: (row) => row.broughtBy ?? '—',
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

  const editing =
    editId === null
      ? null
      : (data.funding.find((row) => row.id === editId) ?? null)
  const formExtra = {
    broughtBy: t('office.field.broughtBy'),
    note: t('office.field.note'),
  }
  const exportHref = hrefWith(`${PATH}/export`, search, {
    add: null,
    edit: null,
    page: null,
    per: null,
  })

  return (
    <>
      <PageHeader
        title={t('office.funding.title')}
        breadcrumb={[
          t('nav.group.office'),
          t('office.overview.title'),
          t('office.funding.title'),
        ]}
        action={
          <div className="flex items-center gap-z2">
            {mayExport ? (
              <a href={exportHref}>
                <Button variant="secondary" size="compact">
                  {t('grid.export')}
                </Button>
              </a>
            ) : null}
            {mayCreate ? (
              <Link href={hrefWith(PATH, search, { add: '1', edit: null })}>
                <Button variant="primary" size="compact">
                  {t('office.add.funding')}
                </Button>
              </Link>
            ) : null}
          </div>
        }
      />
      {adding ? (
        <FundingForm
          title={t('office.add.funding')}
          values={{
            id: null,
            date: today,
            broughtBy: '',
            note: '',
            amount: '',
            currency: 'TJS',
          }}
          rates={data.rates}
          words={formWords(t)}
          extra={formExtra}
          errors={formErrors(t)}
          back={back}
          cancelHref={back}
          locale={locale}
        />
      ) : null}
      {editing ? (
        <FundingForm
          key={editing.id}
          title={t('office.edit.funding')}
          values={{
            id: editing.id,
            date: editing.date.toISOString().slice(0, 10),
            broughtBy: editing.broughtBy ?? '',
            note: editing.note ?? '',
            amount: tjsToInput(editing.amountMinor),
            currency: editing.currency,
          }}
          rates={data.rates}
          words={formWords(t)}
          extra={formExtra}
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
        groups={[]}
        search={{
          param: 'q',
          label: t('office.search'),
          placeholder: t('office.funding.searchHint'),
        }}
        clearLabel={t('filter.clear')}
        moreLabel={t('filter.more')}
      />
      <Table
        columns={columns}
        rows={view.paged.rows}
        footRows={view.filtered}
        rowKey={(row) => row.id}
        caption={t('office.funding.title')}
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
          mayUpdate || mayDelete
            ? (row) => (
                <div className="flex items-center justify-end gap-z1">
                  {mayUpdate ? (
                    <Link
                      href={hrefWith(PATH, search, { edit: row.id, add: null })}
                      className="text-xs text-accent hover:underline"
                    >
                      {t('office.edit')}
                    </Link>
                  ) : null}
                  {mayDelete ? (
                    <DeleteRow
                      kind="funding"
                      id={row.id}
                      back={back}
                      label={t('office.delete')}
                      confirm={t('office.delete.confirm')}
                      errors={formErrors(t)}
                    />
                  ) : null}
                </div>
              )
            : undefined
        }
        empty={
          <EmptyState
            title={t('office.empty.funding')}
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
