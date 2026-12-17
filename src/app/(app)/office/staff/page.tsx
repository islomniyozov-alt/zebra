import Link from 'next/link'
import { notFound } from 'next/navigation'
import { currentUserCan, withCurrentOrg } from '@/lib/auth-context'
import { getLocaleContext } from '@/lib/locale'
import type { MessageKey } from '@/lib/i18n'
import type { RawParams } from '@/lib/list-view'
import {
  lastOfficeRate,
  OFFICE_TEAMS,
  officePaymentShape,
  officeRangeParams,
  officeToday,
  paymentList,
  readOfficePayments,
  readOfficeStaff,
  totalsOf,
  type OfficePaymentRow,
  type OfficeStaffRow,
} from '@/lib/office'
import {
  formatMinor,
  formatRate,
  rateToInput,
  tjsToInput,
} from '@/lib/office-money'
import { Table, type Column } from '@/components/ui/Table'
import { EmptyState } from '@/components/ui/EmptyState'
import { FilterBar } from '@/components/ui/FilterBar'
import { Tabs } from '@/components/ui/Tabs'
import { Button } from '@/components/ui/Button'
import { PageHeader } from '../../_grid/PageHeader'
import { GridFooterNav } from '../../_grid/GridFooterNav'
import { DateRangeFilter } from '../../_grid/DateRangeFilter'
import { rangeLabels } from '../../_grid/date-range-labels'
import { gridView, pagedFooterLabel } from '../../_grid/grid-page'
import { ActiveToggle, DeleteRow, PaymentForm, StaffForm } from '../OfficeForms'
import {
  formErrors,
  formWords,
  hrefWith,
  param,
  searchOf,
} from '../office-page'

// ---------------------------------------------------------------------------
// DUSHANBE OFFICE → STAFF PAY (TMS §6.12; DUSHANBE-OFFICE-BRIEF.md D6, D10,
// D11). Two tabs: Payments, the list every payment comes through
// `paymentList` for; and People, the staff list — not Zebra users, not
// drivers. Nobody is deleted from People; an inactive person is not offered
// on a new payment and stays everywhere else.
// ---------------------------------------------------------------------------

const PATH = '/office/staff'

export default async function OfficeStaffPage({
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

  const tab = param(raw.tab) === 'people' ? 'people' : 'payments'
  const editId = mayUpdate ? param(raw.edit) : null
  const adding = mayCreate && param(raw.add) !== null && editId === null

  const data = await withCurrentOrg('read', 'office', async (tx) => {
    const payments = await readOfficePayments(tx)
    const staff = await readOfficeStaff(tx)
    const rate = tab === 'payments' && adding ? await lastOfficeRate(tx) : null
    return { payments, staff, rate }
  })

  const today = officeToday(new Date())
  const search = searchOf(raw)
  const back = hrefWith(PATH, search, { add: null, edit: null })
  const teamLabel = (team: string) => t(`office.team.${team}` as MessageKey)
  const teams = OFFICE_TEAMS.map((team) => ({
    value: team,
    label: teamLabel(team),
  }))
  const tabHref = (key: string) =>
    hrefWith(PATH, new URLSearchParams(), {
      tab: key === 'payments' ? null : key,
    })

  const header = (
    <>
      <PageHeader
        title={t('office.staff.title')}
        breadcrumb={[t('nav.group.office'), t('office.staff.title')]}
        action={
          <div className="flex items-center gap-z2">
            {mayExport && tab === 'payments' ? (
              <a
                href={hrefWith(`${PATH}/export`, search, {
                  add: null,
                  edit: null,
                  page: null,
                  per: null,
                  tab: null,
                })}
              >
                <Button variant="secondary" size="compact">
                  {t('grid.export')}
                </Button>
              </a>
            ) : null}
            {mayCreate ? (
              <Link href={hrefWith(PATH, search, { add: '1', edit: null })}>
                <Button variant="primary" size="compact">
                  {tab === 'people'
                    ? t('office.add.person')
                    : t('office.add.payment')}
                </Button>
              </Link>
            ) : null}
          </div>
        }
      />
      <Tabs
        tabs={[
          { key: 'payments', label: t('office.tab.payments') },
          {
            key: 'people',
            label: t('office.tab.people'),
            count: data.staff.length,
          },
        ]}
        active={tab}
        hrefFor={tabHref}
        label={t('grid.tabs')}
      />
    </>
  )

  if (tab === 'people') {
    const editing =
      editId === null
        ? null
        : (data.staff.find((row) => row.id === editId) ?? null)
    const staffExtra = {
      name: t('office.field.name'),
      team: t('office.field.team'),
    }
    const columns: Column<OfficeStaffRow>[] = [
      {
        key: 'name',
        header: t('office.field.name'),
        render: (row) => row.name,
      },
      {
        key: 'team',
        header: t('office.field.team'),
        render: (row) => teamLabel(row.team),
      },
      {
        key: 'active',
        header: t('office.field.active'),
        render: (row) =>
          row.active ? t('office.active.on') : t('office.active.off'),
      },
    ]
    return (
      <>
        {header}
        {adding ? (
          <StaffForm
            title={t('office.add.person')}
            values={{ id: null, name: '', team: 'DISPATCH' }}
            teams={teams}
            words={formWords(t)}
            extra={staffExtra}
            errors={formErrors(t)}
            back={back}
            cancelHref={back}
          />
        ) : null}
        {editing ? (
          <StaffForm
            key={editing.id}
            title={t('office.edit.person')}
            values={editing}
            teams={teams}
            words={formWords(t)}
            extra={staffExtra}
            errors={formErrors(t)}
            back={back}
            cancelHref={back}
          />
        ) : null}
        <Table
          columns={columns}
          rows={data.staff}
          rowKey={(row) => row.id}
          caption={t('office.tab.people')}
          stripeTone={(row) => (row.active ? 'neutral' : 'warning')}
          rowActions={
            mayUpdate
              ? (row) => (
                  <div className="flex items-center justify-end gap-z1">
                    <Link
                      href={hrefWith(PATH, search, { edit: row.id, add: null })}
                      className="text-xs text-accent hover:underline"
                    >
                      {t('office.edit')}
                    </Link>
                    <ActiveToggle
                      id={row.id}
                      active={row.active}
                      back={back}
                      label={
                        row.active
                          ? t('office.active.deactivate')
                          : t('office.active.activate')
                      }
                    />
                  </div>
                )
              : undefined
          }
          empty={<EmptyState title={t('office.empty.staff')} body="" />}
        />
      </>
    )
  }

  const params = officeRangeParams(raw)
  const view = gridView(data.payments, params, officePaymentShape, (rows) =>
    paymentList(rows, params),
  )
  const totals = totalsOf(view.filtered)
  const minor = (value: number) => (
    <span className="font-mono tabular-nums">{formatMinor(value, locale)}</span>
  )
  const inactive = t('office.inactiveSuffix')
  const personLabel = (row: OfficeStaffRow) =>
    row.active ? row.name : `${row.name} ${inactive}`

  const columns: Column<OfficePaymentRow>[] = [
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
      render: (row) => row.staffName,
    },
    {
      key: 'team',
      header: t('office.field.team'),
      sortable: true,
      render: (row) => teamLabel(row.team),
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
      : (data.payments.find((row) => row.id === editId) ?? null)
  // A NEW payment offers active people only; an edit also keeps the person
  // it already names, active or not (D6).
  const peopleFor = (keep: string | null) =>
    data.staff
      .filter((row) => row.active || row.id === keep)
      .map((row) => ({ value: row.id, label: personLabel(row) }))
  const paymentExtra = {
    person: t('office.field.person'),
    note: t('office.field.note'),
  }

  return (
    <>
      {header}
      {adding ? (
        <PaymentForm
          title={t('office.add.payment')}
          values={{
            id: null,
            date: today,
            staffId: '',
            note: '',
            tjs: '',
            rate: data.rate === null ? '' : rateToInput(data.rate),
          }}
          people={peopleFor(null)}
          words={formWords(t)}
          extra={paymentExtra}
          errors={formErrors(t)}
          back={back}
          cancelHref={back}
          locale={locale}
        />
      ) : null}
      {editing ? (
        <PaymentForm
          key={editing.id}
          title={t('office.edit.payment')}
          values={{
            id: editing.id,
            date: editing.date.toISOString().slice(0, 10),
            staffId: editing.staffId,
            note: editing.note ?? '',
            tjs: tjsToInput(editing.amountTjsDirams),
            rate: rateToInput(editing.rateTjsPerUsd4),
          }}
          people={peopleFor(editing.staffId)}
          words={formWords(t)}
          extra={paymentExtra}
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
          { param: 'team', label: t('office.field.team'), choices: teams },
          {
            param: 'staff',
            label: t('office.field.person'),
            choices: data.staff.map((row) => ({
              value: row.id,
              label: personLabel(row),
            })),
            truncate: true,
          },
        ]}
        search={{
          param: 'q',
          label: t('office.search'),
          placeholder: t('office.staff.searchHint'),
        }}
        clearLabel={t('filter.clear')}
        moreLabel={t('filter.more')}
      />
      <Table
        columns={columns}
        rows={view.paged.rows}
        footRows={view.filtered}
        rowKey={(row) => row.id}
        caption={t('office.tab.payments')}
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
                      kind="payment"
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
            title={t('office.empty.payments')}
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
