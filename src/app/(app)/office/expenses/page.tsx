import Link from 'next/link'
import { notFound } from 'next/navigation'
import { currentUserCan, withCurrentOrg } from '@/lib/auth-context'
import { getLocaleContext } from '@/lib/locale'
import type { MessageKey } from '@/lib/i18n'
import type { RawParams } from '@/lib/list-view'
import {
  expenseList,
  OFFICE_CATEGORIES,
  officeExpenseShape,
  officeRangeParams,
  officeToday,
  readOfficeExpenses,
  readOfficeRates,
  totalsOf,
  type OfficeExpenseRow,
} from '@/lib/office'
import { formatMinor, formatRate, tjsToInput } from '@/lib/office-money'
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
import { DeleteRow, ExpenseForm } from '../OfficeForms'
import {
  formErrors,
  formWords,
  hrefWith,
  param,
  searchOf,
} from '../office-page'

// ---------------------------------------------------------------------------
// DUSHANBE OFFICE → EXPENSES (TMS §6.12; DUSHANBE-OFFICE-BRIEF.md D10).
//
// The office's expenses: the amount as entered with its currency, and the
// stored TJS, rate and USD (brief §6 R2). Every
// row comes through `expenseList` — the same predicate the CSV and the
// Summary call — and the totals line sums every page of the filtered set.
// ---------------------------------------------------------------------------

const PATH = '/office/expenses'

export default async function OfficeExpensesPage({
  searchParams,
}: {
  searchParams: Promise<RawParams>
}) {
  if (!(await currentUserCan('read', 'office'))) notFound()

  const raw = await searchParams
  const { t, locale } = await getLocaleContext()
  const [mayCreate, mayUpdate, mayDelete, mayExport] = await Promise.all([
    currentUserCan('create', 'office'),
    currentUserCan('update', 'office'),
    currentUserCan('delete', 'office'),
    currentUserCan('export', 'office'),
  ])

  const editId = mayUpdate ? param(raw.edit) : null
  const adding = mayCreate && param(raw.add) !== null && editId === null

  const data = await withCurrentOrg('read', 'office', async (tx) => {
    const expenses = await readOfficeExpenses(tx)
    const rates = adding || editId !== null ? await readOfficeRates(tx) : []
    return { expenses, rates }
  })

  const today = officeToday(new Date())
  const search = searchOf(raw)
  const params = officeRangeParams(raw)
  const view = gridView(data.expenses, params, officeExpenseShape, (rows) =>
    expenseList(rows, params),
  )
  const totals = totalsOf(view.filtered)
  const back = hrefWith(PATH, search, { add: null, edit: null })
  const cancelHref = back

  const minor = (value: number) => (
    <span className="font-mono tabular-nums">{formatMinor(value, locale)}</span>
  )
  const categoryLabel = (category: string) =>
    t(`office.category.${category}` as MessageKey)

  const columns: Column<OfficeExpenseRow>[] = [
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
      key: 'category',
      header: t('office.field.category'),
      sortable: true,
      render: (row) => categoryLabel(row.category),
    },
    {
      key: 'description',
      header: t('office.field.description'),
      sortable: true,
      truncate: true,
      render: (row) => row.description,
    },
    {
      key: 'paidTo',
      header: t('office.field.paidTo'),
      sortable: true,
      truncate: true,
      render: (row) => row.paidTo ?? '—',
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
      : (data.expenses.find((row) => row.id === editId) ?? null)
  const categories = OFFICE_CATEGORIES.map((category) => ({
    value: category,
    label: categoryLabel(category),
  }))
  const formExtra = {
    category: t('office.field.category'),
    description: t('office.field.description'),
    paidTo: t('office.field.paidTo'),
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
        title={t('office.expenses.title')}
        breadcrumb={[t('nav.group.office'), t('office.expenses.title')]}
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
                  {t('office.add.expense')}
                </Button>
              </Link>
            ) : null}
          </div>
        }
      />
      <ListSearch
        param="q"
        label={t('search.label')}
        placeholder={t('office.expenses.searchHint')}
      />
      {adding ? (
        <ExpenseForm
          title={t('office.add.expense')}
          values={{
            id: null,
            date: today,
            category: 'OTHER',
            description: '',
            paidTo: '',
            amount: '',
            currency: 'TJS',
          }}
          categories={categories}
          rates={data.rates}
          words={formWords(t)}
          extra={formExtra}
          errors={formErrors(t)}
          back={back}
          cancelHref={cancelHref}
          locale={locale}
        />
      ) : null}
      {editing ? (
        <ExpenseForm
          key={editing.id}
          title={t('office.edit.expense')}
          values={{
            id: editing.id,
            date: editing.date.toISOString().slice(0, 10),
            category: editing.category,
            description: editing.description,
            paidTo: editing.paidTo ?? '',
            amount: tjsToInput(editing.amountMinor),
            currency: editing.currency,
          }}
          categories={categories}
          rates={data.rates}
          words={formWords(t)}
          extra={formExtra}
          errors={formErrors(t)}
          back={back}
          cancelHref={cancelHref}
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
            param: 'category',
            label: t('office.field.category'),
            choices: categories,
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
        caption={t('office.expenses.title')}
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
                      kind="expense"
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
            title={t('office.empty.expenses')}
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
