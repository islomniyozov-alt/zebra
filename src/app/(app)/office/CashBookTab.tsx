import Link from 'next/link'
import { currentUserCan, withCurrentOrg } from '@/lib/auth-context'
import { getLocaleContext } from '@/lib/locale'
import type { MessageKey } from '@/lib/i18n'
import type { RawParams } from '@/lib/list-view'
import {
  CASH_KINDS,
  categoryChoices,
  categoryEntries,
  categoryName,
  isCashKind,
  officeRangeParams,
  officeToday,
  readOfficeCategories,
  readOfficeEmployees,
  readOfficeExpenses,
  readOfficeFunding,
  readOfficeRates,
  type CashKind,
  type OfficeBuiltInCategory,
} from '@/lib/office'
import {
  cashBookList,
  cashBookRows,
  cashBookShape,
  cashBookTotals,
  type CashBookRow,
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
import { gridView } from '../_grid/grid-page'
import { CashBookFilters } from './CashBookFilters'
import { DeleteRow, RecordForm, type RecordValues } from './OfficeForms'
import { OfficeTabs } from './OfficeTabs'
import { formErrors, formWords, hrefWith, param, searchOf } from './office-page'

// ---------------------------------------------------------------------------
// DUSHANBE OFFICE → THE CASH BOOK (TMS §6.12 v11.77; DUSHANBE-OFFICE-BRIEF.md
// §8). Three totals over the range — Cash in, Spent, Cash left — then "Add
// record" and one ledger of every record, newest first, with the cash on hand
// after each. Every row comes through `cashBookList`, the filter the CSV
// calls too; the totals through `cashBookTotals`, over the range only (G5).
//
// THE PAGE IS FIVE THINGS (§9 H1, v11.79): the tabs, the search bar, the
// totals, "Add record" and the ledger. Date, Type, Employee and Category sit
// behind one Filters button (`CashBookFilters`), closed by default. Nothing
// here adds, edits or deactivates an employee (H4) or edits a category (H5):
// those live on the Employees tab and in Settings.
//
// CASH IN IS `office.funding:read` (§7 F2, §8 G3). For OFFICE the funding is
// never read — its own transaction below, asked only when the session holds
// it — so no Cash-in row, chip or type and no Cash in or Cash left figure is
// in OFFICE's payload. Absent, not hidden.
// ---------------------------------------------------------------------------

const PATH = '/office'

const KIND_LABEL: Record<CashKind, MessageKey> = {
  in: 'office.kind.in',
  expense: 'office.kind.expense',
  advance: 'office.kind.advance',
  salary: 'office.kind.payment',
}

/** `edit=kind:id` from the URL. */
function editOf(value: string | null): { kind: CashKind; id: string } | null {
  if (value === null) return null
  const at = value.indexOf(':')
  const kind = value.slice(0, at)
  const id = value.slice(at + 1)
  return at > 0 && isCashKind(kind) && id !== '' ? { kind, id } : null
}

export async function CashBookTab({ raw }: { raw: RawParams }) {
  const { t, locale } = await getLocaleContext()
  const [mayCreate, mayUpdate, mayDelete, mayExport, seesCash, writesCash] =
    await Promise.all([
      currentUserCan('create', 'office'),
      currentUserCan('update', 'office'),
      currentUserCan('delete', 'office'),
      currentUserCan('export', 'office'),
      currentUserCan('read', 'office.funding'),
      currentUserCan('create', 'office.funding'),
    ])

  // What this session may add and edit: no Cash in without `office.funding`.
  const kinds = CASH_KINDS.filter((kind) =>
    kind === 'in' ? writesCash : mayCreate,
  )
  const asked = editOf(mayUpdate ? param(raw.edit) : null)
  const edit = asked !== null && kinds.includes(asked.kind) ? asked : null
  const adding = kinds.length > 0 && param(raw.add) !== null && edit === null
  const formOpen = adding || edit !== null

  const data = await withCurrentOrg('read', 'office', async (tx) => ({
    expenses: await readOfficeExpenses(tx),
    employees: await readOfficeEmployees(tx),
    categories: await readOfficeCategories(tx),
    rates: formOpen ? await readOfficeRates(tx) : [],
  }))
  // A transaction of its own under `office.funding`, so the permission is
  // asked by the read itself and not only by the flag above.
  const funding = seesCash
    ? await withCurrentOrg('read', 'office.funding', (tx) =>
        readOfficeFunding(tx),
      )
    : null

  const today = officeToday(new Date())
  const search = searchOf(raw)
  const params = officeRangeParams(raw)
  const rows = cashBookRows({
    funding,
    expenses: data.expenses,
    employees: data.employees,
  })
  const totals = cashBookTotals(rows, raw, funding !== null)
  const view = gridView(rows, params, cashBookShape, (all) =>
    cashBookList(all, params),
  )
  const back = hrefWith(PATH, search, { add: null, edit: null })

  const minor = (value: number) => formatMinor(value, locale)
  const builtInLabel = (code: OfficeBuiltInCategory) =>
    t(`office.category.${code}` as MessageKey)
  const categoryLabel = (key: string) =>
    categoryName(key, data.categories, builtInLabel)
  const kindLabels = Object.fromEntries(
    CASH_KINDS.map((kind) => [kind, t(KIND_LABEL[kind])]),
  ) as Record<CashKind, string>
  const visibleKinds = CASH_KINDS.filter((kind) => kind !== 'in' || seesCash)
  const tjsUsd = (value: CashTotals) => (
    <span className="flex flex-col items-end font-mono tabular-nums">
      <span>
        {minor(value.tjs)} {t('office.col.tjs')}
      </span>
      <span className="text-xs text-ink-3">
        {minor(value.usd)} {t('office.col.usd')}
      </span>
    </span>
  )

  const whoWhat = (row: CashBookRow): string => {
    const parts =
      row.kind === 'in'
        ? [row.broughtBy, row.note]
        : row.kind === 'expense'
          ? [row.description, row.paidTo]
          : row.kind === 'advance'
            ? [row.note]
            : [`${t('office.cashBook.forMonth')} ${row.payMonth}`, row.note]
    const text = parts
      .filter((part) => part !== null && part !== '')
      .join(' · ')
    return text === '' ? '—' : text
  }

  const columns: Column<CashBookRow>[] = [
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
      key: 'type',
      header: t('office.cashBook.type'),
      render: (row) => (
        <span className={row.kind === 'in' ? 'text-success' : undefined}>
          {kindLabels[row.kind]}
        </span>
      ),
    },
    {
      key: 'who',
      header: t('office.cashBook.who'),
      truncate: true,
      render: whoWhat,
    },
    {
      key: 'categoryOrEmployee',
      header: t('office.cashBook.categoryOrEmployee'),
      truncate: true,
      render: (row) =>
        row.category !== null ? (
          categoryLabel(row.category)
        ) : row.staffId !== null ? (
          <Link
            href={`/office/employees/${row.staffId}`}
            className="text-accent hover:underline"
          >
            {row.staffName}
          </Link>
        ) : (
          '—'
        ),
    },
    {
      key: 'amount',
      header: t('office.field.amount'),
      align: 'end',
      render: (row) => (
        <span className="flex flex-col items-end font-mono tabular-nums">
          <span>
            {row.kind === 'in' ? '+' : '−'}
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
    ...(funding !== null
      ? [
          {
            key: 'cashLeft',
            header: t('office.cash.left'),
            align: 'end',
            render: (row) => (row.cashLeft ? tjsUsd(row.cashLeft) : '—'),
          } satisfies Column<CashBookRow>,
        ]
      : []),
  ]

  // The form's choices: shown categories, plus an edited expense's own (H5).
  const hiddenSuffix = t('office.category.hiddenSuffix')
  const filterCategories = categoryEntries(data.categories, builtInLabel).map(
    (entry) => ({
      value: entry.key,
      label: entry.hidden ? `${entry.name} ${hiddenSuffix}` : entry.name,
    }),
  )
  const inactive = t('office.inactiveSuffix')
  const people = data.employees.map((employee) => ({
    value: employee.id,
    label: employee.active ? employee.name : `${employee.name} ${inactive}`,
  }))
  const editing =
    edit === null
      ? null
      : (rows.find((row) => row.kind === edit.kind && row.id === edit.id) ??
        null)
  const keep = editing?.category ?? null
  const categories = categoryChoices(data.categories, builtInLabel, keep)
  const fresh: RecordValues = {
    id: null,
    kind: kinds[0] ?? 'expense',
    date: today,
    amount: '',
    currency: 'TJS',
    category: categories.some((choice) => choice.value === 'OTHER')
      ? 'OTHER'
      : (categories[0]?.value ?? ''),
    description: '',
    paidTo: '',
    broughtBy: '',
    note: '',
    staffId: '',
    payMonth: monthKey(today),
  }
  const valuesOf = (row: CashBookRow): RecordValues => ({
    id: row.id,
    kind: row.kind,
    date: row.date.toISOString().slice(0, 10),
    amount: tjsToInput(row.amountMinor),
    currency: row.currency,
    category: row.category ?? '',
    description: row.description ?? '',
    paidTo: row.paidTo ?? '',
    broughtBy: row.broughtBy ?? '',
    note: row.note ?? '',
    staffId: row.staffId ?? '',
    payMonth: row.payMonth ?? monthKey(today),
  })
  const recordLabels = {
    type: t('office.cashBook.type'),
    kinds: kindLabels,
    category: t('office.field.category'),
    description: t('office.field.description'),
    paidTo: t('office.field.paidTo'),
    broughtBy: t('office.field.broughtBy'),
    note: t('office.field.note'),
    person: t('office.field.person'),
    month: t('office.field.forMonth'),
    monthHint: t('office.field.monthHint'),
  }
  const exportHref = hrefWith(`${PATH}/export`, search, {
    add: null,
    edit: null,
    page: null,
    per: null,
  })
  const mayTouch = (row: CashBookRow, may: boolean) =>
    row.kind === 'in' ? writesCash : may

  return (
    <>
      <PageHeader
        title={t('nav.group.office')}
        breadcrumb={[t('nav.group.office'), t('office.cashBook.title')]}
        action={
          <div className="flex items-center gap-z2">
            {mayExport ? (
              <a href={exportHref}>
                <Button variant="secondary" size="compact">
                  {t('grid.export')}
                </Button>
              </a>
            ) : null}
            {kinds.length > 0 ? (
              <Link href={hrefWith(PATH, search, { add: '1', edit: null })}>
                <Button variant="primary" size="compact">
                  {t('office.add.record')}
                </Button>
              </Link>
            ) : null}
          </div>
        }
      />
      <OfficeTabs active="cash" t={t} />
      <ListSearch
        param="q"
        label={t('search.label')}
        placeholder={t('office.cashBook.searchHint')}
      />
      <section
        aria-label={t('office.cashBook.totals')}
        className="border-b border-border bg-surface-2 px-gutter py-z3"
      >
        <dl className="grid grid-cols-1 gap-z3 sm:grid-cols-3">
          {totals.cashIn !== null ? (
            <div data-cash-total="in" className="flex flex-col gap-z1">
              <dt className="text-xs font-medium uppercase text-ink-2">
                {t('office.cash.in')}
              </dt>
              <dd>{totalFigure(totals.cashIn)}</dd>
            </div>
          ) : null}
          <div data-cash-total="spent" className="flex flex-col gap-z1">
            <dt className="text-xs font-medium uppercase text-ink-2">
              {t('office.cash.spent')}
            </dt>
            <dd>{totalFigure(totals.spent)}</dd>
          </div>
          {totals.cashLeft !== null ? (
            <div data-cash-total="left" className="flex flex-col gap-z1">
              <dt className="text-xs font-medium uppercase text-ink-2">
                {t('office.cash.left')}
              </dt>
              <dd>{totalFigure(totals.cashLeft)}</dd>
            </div>
          ) : null}
        </dl>
      </section>
      <CashBookFilters
        today={today}
        types={visibleKinds.map((kind) => ({
          value: kind,
          label: kindLabels[kind],
        }))}
        people={people}
        categories={filterCategories}
        labels={{
          open: t('batches.filters'),
          date: t('office.field.date'),
          from: t('loads.filter.range.from'),
          to: t('loads.filter.range.to'),
          type: t('office.cashBook.type'),
          employee: t('office.field.person'),
          category: t('office.field.category'),
          any: t('office.filter.any'),
          clear: t('office.filter.remove'),
          clearAll: t('filter.clear'),
        }}
      />
      {adding ? (
        <RecordForm
          title={t('office.add.record')}
          values={fresh}
          kinds={kinds}
          categories={categories}
          people={people}
          rates={data.rates}
          words={formWords(t)}
          labels={recordLabels}
          errors={formErrors(t)}
          back={back}
          cancelHref={back}
          locale={locale}
        />
      ) : null}
      {editing ? (
        <RecordForm
          key={editing.key}
          title={`${t('office.edit')} — ${kindLabels[editing.kind]}`}
          values={valuesOf(editing)}
          kinds={[editing.kind]}
          categories={categories}
          people={people}
          rates={data.rates}
          words={formWords(t)}
          labels={recordLabels}
          errors={formErrors(t)}
          back={back}
          cancelHref={back}
          locale={locale}
        />
      ) : null}
      <Table
        columns={columns}
        rows={view.paged.rows}
        rowKey={(row) => row.key}
        caption={t('office.cashBook.title')}
        sort={{
          key: view.sort.key,
          dir: view.sort.dir,
          hrefFor: view.sortFor(PATH),
          label: t('accounting.sortBy'),
        }}
        rowActions={
          mayUpdate || mayDelete || writesCash
            ? (row) => (
                <div className="flex items-center justify-end gap-z1">
                  {mayTouch(row, mayUpdate) ? (
                    <Link
                      href={hrefWith(PATH, search, {
                        edit: `${row.kind}:${row.id}`,
                        add: null,
                      })}
                      className="text-xs text-accent hover:underline"
                    >
                      {t('office.edit')}
                    </Link>
                  ) : null}
                  {mayTouch(row, mayDelete) ? (
                    <DeleteRow
                      kind={row.kind}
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
    </>
  )

  function totalFigure(value: CashTotals) {
    return (
      <span className="flex flex-col font-mono tabular-nums">
        <span className="text-md font-semibold text-ink">
          {minor(value.tjs)} {t('office.col.tjs')}
        </span>
        <span className="text-sm text-ink-2">
          {minor(value.usd)} {t('office.col.usd')}
        </span>
      </span>
    )
  }
}
