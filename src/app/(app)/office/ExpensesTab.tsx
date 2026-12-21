import Link from 'next/link'
import { currentUserCan, withCurrentOrg } from '@/lib/auth-context'
import { getLocaleContext } from '@/lib/locale'
import { cx } from '@/lib/cx'
import type { MessageKey } from '@/lib/i18n'
import type { RawParams } from '@/lib/list-view'
import {
  CASH_KINDS,
  categoryChoices,
  categoryEntries,
  categoryName,
  isCashKind,
  officeCategoryKey,
  officeRangeParams,
  officeToday,
  readOfficeCategories,
  readOfficeEmployees,
  readOfficeExpenses,
  readOfficeRates,
  type OfficeBuiltInCategory,
} from '@/lib/office'
import {
  cashBookRows,
  cashBookShape,
  categoryTotals,
  expenseTabList,
  withRunning,
  type CashTotals,
} from '@/lib/office-cash'
import { monthKey } from '@/lib/office-pay'
import { formatMinor, tjsToInput } from '@/lib/office-money'
import { Table, type Column } from '@/components/ui/Table'
import { EmptyState } from '@/components/ui/EmptyState'
import { ListSearch } from '@/components/ui/ListSearch'
import { Button } from '@/components/ui/Button'
import { PageHeader } from '../_grid/PageHeader'
import { GridFooterNav } from '../_grid/GridFooterNav'
import { DateRangeFilter } from '../_grid/DateRangeFilter'
import { rangeLabels } from '../_grid/date-range-labels'
import { gridView } from '../_grid/grid-page'
import {
  CategoryAddForm,
  CategoryRow,
  DeleteRow,
  RecordForm,
  type RecordValues,
} from './OfficeForms'
import { OfficeTabs } from './OfficeTabs'
import {
  formErrors,
  formWords,
  hrefWith,
  kindLabelsOf,
  param,
  recordLabelsOf,
  searchOf,
} from './office-page'

// ---------------------------------------------------------------------------
// DUSHANBE OFFICE → EXPENSES (TMS §6.12 v11.81; DUSHANBE-OFFICE-BRIEF.md §10).
// Every category down the left with its total over the range, All first; the
// selected one's expenses on the right with a running total.
//
// ONE PREDICATE (J2): the table is `expenseTabList` — `cashBookList` with the
// type pinned to Expense — and Export is `/office/export?type=expense…`, the
// same `cashBookList`. The figures on the left are `categoryTotals`, over the
// range only (J3).
//
// MANAGING CATEGORIES (J6) is `organization:update` — OWNER and ADMIN. For any
// other session the controls are not rendered and nothing they need is read
// for them; OFFICE uses the tab without them.
// ---------------------------------------------------------------------------

const PATH = '/office'

export async function ExpensesTab({ raw }: { raw: RawParams }) {
  const { t, locale } = await getLocaleContext()
  const [mayCreate, mayUpdate, mayDelete, mayExport, writesCash, manages] =
    await Promise.all([
      currentUserCan('create', 'office'),
      currentUserCan('update', 'office'),
      currentUserCan('delete', 'office'),
      currentUserCan('export', 'office'),
      currentUserCan('create', 'office.funding'),
      currentUserCan('update', 'organization'),
    ])

  const kinds = CASH_KINDS.filter((kind) =>
    kind === 'in' ? writesCash : mayCreate,
  )
  const editId = mayUpdate ? editIdOf(param(raw.edit)) : null
  const adding = mayCreate && param(raw.add) !== null && editId === null
  const formOpen = adding || editId !== null

  const data = await withCurrentOrg('read', 'office', async (tx) => ({
    expenses: await readOfficeExpenses(tx),
    employees: await readOfficeEmployees(tx),
    categories: await readOfficeCategories(tx),
    rates: formOpen ? await readOfficeRates(tx) : [],
  }))

  const today = officeToday(new Date())
  const search = searchOf(raw)
  const asked = param(raw.category)
  const selected =
    asked !== null && officeCategoryKey(asked, data.categories) ? asked : null
  const params = officeRangeParams({
    ...raw,
    category: selected ?? undefined,
  })
  const rows = cashBookRows({
    funding: null,
    expenses: data.expenses,
    employees: data.employees,
  })
  const totals = categoryTotals(rows, params)
  const view = gridView(rows, params, cashBookShape, (all) =>
    expenseTabList(all, params),
  )
  // The running total over EVERY shown row (J4), then the page's slice.
  const shown = withRunning(view.filtered)
  const byKey = new Map(shown.map((row) => [row.key, row]))
  const pageRows = view.paged.rows.map((row) => byKey.get(row.key)!)

  const minor = (value: number) => formatMinor(value, locale)
  const builtInLabel = (code: OfficeBuiltInCategory) =>
    t(`office.category.${code}` as MessageKey)
  const entries = categoryEntries(data.categories, builtInLabel)
  const hiddenSuffix = t('office.category.hiddenSuffix')
  const back = hrefWith(PATH, search, { add: null, edit: null })
  const lineHref = (key: string | null) =>
    hrefWith(PATH, search, {
      category: key,
      page: null,
      add: null,
      edit: null,
    })
  const exportHref = hrefWith('/office/export', search, {
    tab: null,
    type: 'expense',
    category: selected,
    add: null,
    edit: null,
    page: null,
    per: null,
  })

  const tjsUsd = (value: CashTotals, strong = false) => (
    <span className="flex flex-col items-end font-mono tabular-nums">
      <span className={strong ? 'font-semibold text-ink' : undefined}>
        {minor(value.tjs)} {t('office.col.tjs')}
      </span>
      <span className="text-xs text-ink-3">
        {minor(value.usd)} {t('office.col.usd')}
      </span>
    </span>
  )
  const zero: CashTotals = { tjs: 0, usd: 0 }

  type Shown = (typeof shown)[number]
  const columns: Column<Shown>[] = [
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
    ...(selected === null
      ? [
          {
            key: 'category',
            header: t('office.field.category'),
            truncate: true,
            render: (row) =>
              row.category === null
                ? '—'
                : categoryName(row.category, data.categories, builtInLabel),
          } satisfies Column<Shown>,
        ]
      : []),
    {
      key: 'description',
      header: t('office.field.description'),
      truncate: true,
      render: (row) => row.description ?? '—',
    },
    {
      key: 'paidTo',
      header: t('office.field.paidTo'),
      truncate: true,
      render: (row) => row.paidTo ?? '—',
    },
    {
      key: 'amount',
      header: t('office.field.amount'),
      align: 'end',
      render: (row) => (
        <span className="flex flex-col items-end font-mono tabular-nums">
          <span>
            {minor(row.amountMinor)} {row.currency}
          </span>
          <span className="text-xs text-ink-3">
            {row.currency === 'TJS'
              ? `${minor(row.amountUsdCents)} ${t('office.col.usd')}`
              : `${minor(row.amountTjsDirams)} ${t('office.col.tjs')}`}
          </span>
        </span>
      ),
    },
    {
      key: 'running',
      header: t('office.expenses.running'),
      align: 'end',
      render: (row) => tjsUsd(row.running),
    },
  ]

  // The form (J5): the Cash book's, Type preset to Expense and the category.
  const editing =
    editId === null ? null : (rows.find((row) => row.key === editId) ?? null)
  const keep = editing?.category ?? null
  const formCategories = categoryChoices(data.categories, builtInLabel, keep)
  const presetCategory =
    selected !== null &&
    formCategories.some((choice) => choice.value === selected)
      ? selected
      : formCategories.some((choice) => choice.value === 'OTHER')
        ? 'OTHER'
        : (formCategories[0]?.value ?? '')
  const inactive = t('office.inactiveSuffix')
  const people = data.employees.map((employee) => ({
    value: employee.id,
    label: employee.active ? employee.name : `${employee.name} ${inactive}`,
  }))
  const blank: RecordValues = {
    id: null,
    kind: 'expense',
    date: today,
    amount: '',
    currency: 'TJS',
    category: presetCategory,
    description: '',
    paidTo: '',
    broughtBy: '',
    note: '',
    staffId: '',
    payMonth: monthKey(today),
  }
  const formShared = {
    categories: formCategories,
    people,
    rates: data.rates,
    words: formWords(t),
    labels: recordLabelsOf(t),
    errors: formErrors(t),
    back,
    cancelHref: back,
    locale,
  }
  const kindLabels = kindLabelsOf(t)
  const errors = formErrors(t)

  return (
    <>
      <PageHeader
        title={t('nav.group.office')}
        breadcrumb={[t('nav.group.office'), t('office.expenses.tab')]}
        action={
          <div className="flex items-center gap-z2">
            {mayExport ? (
              <a href={exportHref}>
                <Button variant="secondary" size="compact">
                  {t('grid.export')}
                </Button>
              </a>
            ) : null}
            {kinds.includes('expense') ? (
              <Link href={hrefWith(PATH, search, { add: '1', edit: null })}>
                <Button variant="primary" size="compact">
                  {t('office.add.expense')}
                </Button>
              </Link>
            ) : null}
          </div>
        }
      />
      <OfficeTabs active="expenses" t={t} />
      <ListSearch
        param="q"
        label={t('search.label')}
        placeholder={t('office.expenses.searchHint')}
      />
      <div className="flex flex-wrap items-center gap-z3 border-b border-border bg-surface px-gutter py-z2">
        <DateRangeFilter
          fromParam="from"
          toParam="to"
          today={today}
          labels={rangeLabels(t, 'office.field.date')}
        />
      </div>
      {adding ? (
        <RecordForm
          title={t('office.add.expense')}
          values={blank}
          kinds={kinds}
          {...formShared}
        />
      ) : null}
      {editing ? (
        <RecordForm
          key={editing.key}
          title={`${t('office.edit')} — ${kindLabels.expense}`}
          values={{
            ...blank,
            id: editing.id,
            date: editing.date.toISOString().slice(0, 10),
            amount: tjsToInput(editing.amountMinor),
            currency: editing.currency,
            category: editing.category ?? presetCategory,
            description: editing.description ?? '',
            paidTo: editing.paidTo ?? '',
          }}
          kinds={['expense']}
          {...formShared}
        />
      ) : null}
      <div className="grid grid-cols-1 md:grid-cols-[minmax(220px,280px)_1fr]">
        <nav
          aria-label={t('office.field.category')}
          data-expense-categories
          className="border-b border-border bg-surface-2 md:border-b-0 md:border-e"
        >
          <ul className="flex flex-col py-z1">
            {[
              {
                key: null,
                name: t('office.expenses.all'),
                total: totals.all,
              },
              ...entries.map((entry) => ({
                key: entry.key as string | null,
                name: entry.hidden
                  ? `${entry.name} ${hiddenSuffix}`
                  : entry.name,
                total: totals.byKey[entry.key] ?? zero,
              })),
            ].map((line) => {
              const lit = line.key === selected
              return (
                <li key={line.key ?? 'all'}>
                  <Link
                    href={lineHref(line.key)}
                    aria-current={lit ? 'page' : undefined}
                    data-expense-line={line.key ?? 'all'}
                    className={cx(
                      'flex items-start justify-between gap-z2 border-s-2 px-gutter py-z2 text-sm',
                      lit
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-transparent text-ink hover:bg-surface-3',
                    )}
                  >
                    <span className="min-w-0 truncate">{line.name}</span>
                    {tjsUsd(line.total, lit)}
                  </Link>
                </li>
              )
            })}
          </ul>
        </nav>
        <div className="min-w-0">
          <Table
            columns={columns}
            rows={pageRows}
            rowKey={(row) => row.key}
            caption={t('office.expenses.tab')}
            sort={{
              key: view.sort.key,
              dir: view.sort.dir,
              hrefFor: view.sortFor(PATH),
              label: t('accounting.sortBy'),
            }}
            rowActions={
              mayUpdate || mayDelete
                ? (row) => (
                    <div className="flex items-center justify-end gap-z1">
                      {mayUpdate ? (
                        <Link
                          href={hrefWith(PATH, search, {
                            edit: row.key,
                            add: null,
                          })}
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
                          errors={errors}
                        />
                      ) : null}
                    </div>
                  )
                : undefined
            }
            empty={
              <EmptyState
                title={t('office.empty.records')}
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
        </div>
      </div>
      {manages ? (
        <section
          data-manage-categories
          aria-labelledby="manage-categories"
          className="flex flex-col gap-z2 border-t border-border bg-surface px-gutter py-z4"
        >
          <h2 id="manage-categories" className="text-md font-semibold text-ink">
            {t('office.settings.categories')}
          </h2>
          <p className="text-sm text-ink-3">
            {t('office.settings.categoriesBody')}
          </p>
          <ul className="flex max-w-[720px] flex-col">
            {entries.map((entry) => (
              <CategoryRow
                key={entry.key}
                entry={entry}
                labels={{
                  name: t('office.settings.categoryName'),
                  rename: t('office.settings.rename'),
                  hide: t('office.settings.hide'),
                  show: t('office.settings.show'),
                  hidden: t('office.settings.hiddenNote'),
                }}
                errors={errors}
              />
            ))}
          </ul>
          <CategoryAddForm
            labels={{
              name: t('office.settings.categoryName'),
              add: t('office.settings.addCategory'),
            }}
            errors={errors}
          />
        </section>
      ) : null}
    </>
  )
}

/** `edit=expense:<id>` from the URL; only an expense is edited here. */
function editIdOf(value: string | null): string | null {
  if (value === null) return null
  const at = value.indexOf(':')
  const kind = value.slice(0, at)
  return at > 0 &&
    isCashKind(kind) &&
    kind === 'expense' &&
    value.length > at + 1
    ? value
    : null
}
