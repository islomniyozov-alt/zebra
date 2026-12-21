'use client'

import Link from 'next/link'
import { useActionState, useCallback, useState } from 'react'
import { Table, type Column } from '@/components/ui/Table'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { EmptyState } from '@/components/ui/EmptyState'
import { Button } from '@/components/ui/Button'
import { operationalTone } from '@/lib/status'
import type { LoadOperationalStatus } from '@/generated/prisma/client'
import { assignCrewAction } from './needs-crew-actions'
import { NEEDS_CREW_INITIAL } from './needs-crew-state'
import { VoidControls, type VoidLabels } from './VoidControls'

// ---------------------------------------------------------------------------
// ALL LOADS → NEEDS CREW (TMS §6.7 v11.76, owner's brief 2026-12-19).
//
// ONE FORM FOR THE WHOLE TAB. A row's Assign is a submit button carrying
// `only=<id>` beside that row's two selects; the bar's is `bulk`, with its own
// two selects and every ticked box. The server reads which it was
// (`crewChoicesFrom`) — so there is no form inside a form and nothing held in
// client state that could go stale.
//
// A FILLED SEAT IS A NAME, NOT A SELECT: this tab never moves one.
// ---------------------------------------------------------------------------

export interface NeedsCrewRow {
  id: string
  loadNumber: string
  reference: string | null
  operationalStatus: LoadOperationalStatus
  statusWord: string
  deliveryDate: string
  /** Names already in the seats, or null for an empty seat. */
  driver: string | null
  truck: string | null
  /** What the Relay trips file named for this load (migration 84). */
  fileDrivers: readonly string[]
  fileTractors: readonly string[]
}

interface Option {
  id: string
  label: string
}

export interface NeedsCrewLabels {
  caption: string
  load: string
  reference: string
  status: string
  deliveryDate: string
  fromFile: string
  driver: string
  truck: string
  leaveAsIs: string
  assign: string
  assignSelected: string
  selected: string
  select: string
  warnings: string
  emptyTitle: string
  emptyBody: string
}

export function NeedsCrewTable({
  rows,
  drivers,
  trucks,
  mayAssign,
  voidScope = null,
  viewTotal = 0,
  voidLabels,
  labels,
}: {
  rows: readonly NeedsCrewRow[]
  drivers: readonly Option[]
  trucks: readonly Option[]
  /** `load:update`. Without it: no selects, no boxes, no buttons. */
  mayAssign: boolean
  /**
   * Void on this tab too (§6.7 v11.80): `full` any number, `single` one row
   * with no driver and no truck. Null: no Void.
   */
  voidScope?: 'full' | 'single' | null
  /** Every load the tab holds, for "Select all N in this view". */
  viewTotal?: number
  voidLabels?: VoidLabels
  labels: NeedsCrewLabels
}) {
  const [state, submit, pending] = useActionState(
    assignCrewAction,
    NEEDS_CREW_INITIAL,
  )
  const [ticked, setTicked] = useState(0)
  const resetTicked = useCallback(() => setTicked(0), [])
  // A BOX FOR WHOEVER CAN ACT ON IT: assign, void, or both.
  const selectable = mayAssign || voidScope !== null
  const offerFor =
    !mayAssign && voidScope === 'single'
      ? (row: NeedsCrewRow) => row.driver === null && row.truck === null
      : undefined
  const offered = offerFor ? rows.filter(offerFor).length : rows.length

  const picker = (name: string, options: readonly Option[], label: string) => (
    <select
      name={name}
      aria-label={label}
      defaultValue=""
      disabled={pending}
      className="h-control-compact max-w-[14rem] rounded-control border border-border-strong bg-surface px-z1 text-xs text-ink"
    >
      <option value="">{labels.leaveAsIs}</option>
      {options.map((option) => (
        <option key={option.id} value={option.id}>
          {option.label}
        </option>
      ))}
    </select>
  )

  const seat = (
    row: NeedsCrewRow,
    which: 'driver' | 'truck',
  ): React.ReactNode => {
    const filled = which === 'driver' ? row.driver : row.truck
    if (filled !== null)
      return <span className="text-sm text-ink">{filled}</span>
    if (!mayAssign) return <span className="text-sm text-ink-3">—</span>
    return picker(
      `${which}:${row.id}`,
      which === 'driver' ? drivers : trucks,
      `${which === 'driver' ? labels.driver : labels.truck} ${row.loadNumber}`,
    )
  }

  const columns: Column<NeedsCrewRow>[] = [
    {
      key: 'loadNumber',
      header: labels.load,
      fit: 'content',
      render: (row) => (
        <Link
          href={`/loads/${row.id}`}
          className="font-mono text-sm text-accent hover:underline"
        >
          {row.loadNumber}
        </Link>
      ),
    },
    {
      key: 'reference',
      header: labels.reference,
      fit: 'content',
      render: (row) => (
        <span className="font-mono text-sm">{row.reference ?? '—'}</span>
      ),
    },
    {
      key: 'status',
      header: labels.status,
      fit: 'content',
      render: (row) => (
        <StatusBadge
          tone={operationalTone(row.operationalStatus)}
          label={row.statusWord}
          variant="filled"
        />
      ),
    },
    {
      key: 'deliveryDate',
      header: labels.deliveryDate,
      fit: 'content',
      render: (row) => row.deliveryDate,
    },
    {
      key: 'fromFile',
      header: labels.fromFile,
      truncate: true,
      render: (row) => {
        const named = [...row.fileDrivers, ...row.fileTractors]
        return named.length === 0 ? (
          <span className="text-ink-3">—</span>
        ) : (
          <span
            className="font-mono text-xs text-ink-2"
            title={named.join(' · ')}
          >
            {named.join(' · ')}
          </span>
        )
      },
    },
    {
      key: 'driver',
      header: labels.driver,
      render: (row) => seat(row, 'driver'),
    },
    { key: 'truck', header: labels.truck, render: (row) => seat(row, 'truck') },
    ...(mayAssign
      ? [
          {
            key: 'assign',
            header: '',
            align: 'end' as const,
            fit: 'content' as const,
            render: (row: NeedsCrewRow) =>
              row.driver !== null && row.truck !== null ? null : (
                <Button
                  type="submit"
                  name="only"
                  value={row.id}
                  variant="secondary"
                  size="compact"
                  disabled={pending}
                >
                  {labels.assign}
                </Button>
              ),
          },
        ]
      : []),
  ]

  return (
    <form
      action={submit}
      data-needs-crew
      // ANY RESET CLEARS THE COUNT. React resets this form after Assign, which
      // unticks every box without a change event; the bar must not keep
      // saying "100 selected" over a page with nothing ticked.
      onReset={() => setTicked(0)}
      onChange={(event) => {
        const form = event.currentTarget
        setTicked(
          form.querySelectorAll<HTMLInputElement>('input[name="load"]:checked')
            .length,
        )
      }}
      className="flex flex-col"
    >
      {selectable ? (
        <div
          data-needs-crew-bar
          className={
            ticked > 0
              ? 'flex flex-wrap items-center gap-z2 border-b border-border bg-accent-soft px-gutter py-z2'
              : 'flex flex-wrap items-center gap-z2 px-gutter empty:hidden'
          }
        >
          {ticked > 0 ? (
            <span className="text-sm font-medium text-ink">
              {labels.selected.replace('{n}', String(ticked))} —
            </span>
          ) : null}
          {mayAssign && ticked > 0 ? (
            <>
              {picker('bulkDriver', drivers, labels.driver)}
              {picker('bulkTruck', trucks, labels.truck)}
              <Button
                type="submit"
                name="bulk"
                value="1"
                variant="primary"
                size="compact"
                disabled={pending}
              >
                {labels.assignSelected}
              </Button>
            </>
          ) : null}
          {voidScope !== null && voidLabels ? (
            <VoidControls
              ticked={ticked}
              offered={offered}
              viewTotal={viewTotal}
              scope={voidScope}
              mode="void"
              onDone={resetTicked}
              labels={voidLabels}
            />
          ) : null}
        </div>
      ) : null}

      {state.summary !== null ? (
        <div
          role="status"
          className="flex flex-col gap-z1 border-b border-border bg-surface-2 px-gutter py-z2 text-sm"
        >
          <p className="font-medium text-ink">{state.summary}</p>
          {[...state.refusals, ...state.held].map((line) => (
            <p key={line} className="text-danger">
              {line}
            </p>
          ))}
          {state.warnings.length > 0 ? (
            <div className="text-warning">
              <p>{labels.warnings}</p>
              {state.warnings.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <Table
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        caption={labels.caption}
        selection={
          selectable
            ? { name: 'load', label: labels.select, offerFor }
            : undefined
        }
        empty={<EmptyState title={labels.emptyTitle} body={labels.emptyBody} />}
      />
    </form>
  )
}
