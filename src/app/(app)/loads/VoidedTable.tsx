'use client'

import Link from 'next/link'
import { Table, type Column } from '@/components/ui/Table'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { EmptyState } from '@/components/ui/EmptyState'
import { operationalTone } from '@/lib/status'
import type { LoadOperationalStatus } from '@/generated/prisma/client'

// THE VOIDED LIST (TMS §6.7 v11.80): voided loads, when and by whom, with a
// checkbox per row for "Undo void". Rendered inside `LoadSelection`, whose
// bar holds the Undo.

export interface VoidedRow {
  id: string
  loadNumber: string
  reference: string | null
  operationalStatus: LoadOperationalStatus
  statusWord: string
  deliveryDate: string
  /** When, already formatted; "—" when unknown. */
  voidedAt: string
  voidedBy: string
  /** For a Dispatcher's one-load Undo: only uncrewed rows are offered. */
  uncrewed: boolean
}

export function VoidedTable({
  rows,
  offer,
  labels,
}: {
  rows: readonly VoidedRow[]
  /** Null: no checkbox (no void scope). */
  offer: 'all' | 'uncrewed' | null
  labels: {
    caption: string
    load: string
    reference: string
    status: string
    deliveryDate: string
    voidedAt: string
    voidedBy: string
    select: string
    emptyTitle: string
    emptyBody: string
  }
}) {
  const columns: Column<VoidedRow>[] = [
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
        <span className="font-mono text-xs" dir="ltr">
          {row.reference ?? '—'}
        </span>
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
      render: (row) => (
        <span className="font-mono tabular-nums">{row.deliveryDate}</span>
      ),
    },
    {
      key: 'voidedAt',
      header: labels.voidedAt,
      fit: 'content',
      render: (row) => (
        <span className="font-mono tabular-nums">{row.voidedAt}</span>
      ),
    },
    {
      key: 'voidedBy',
      header: labels.voidedBy,
      truncate: true,
      render: (row) => row.voidedBy,
    },
  ]
  return (
    <Table
      columns={columns}
      rows={rows}
      rowKey={(row) => row.id}
      caption={labels.caption}
      selection={
        offer === null
          ? undefined
          : {
              name: 'load',
              label: labels.select,
              offerFor:
                offer === 'uncrewed' ? (row) => row.uncrewed : undefined,
            }
      }
      empty={<EmptyState title={labels.emptyTitle} body={labels.emptyBody} />}
    />
  )
}
