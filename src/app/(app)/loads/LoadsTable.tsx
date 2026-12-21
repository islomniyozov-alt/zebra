'use client'
import type { Warning, WarningName } from '@/lib/warnings'
import { WarningCell } from '@/components/WarningCell'

import Link from 'next/link'
import { useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { CopyLoadNumber } from './CopyLoadNumber'
import {
  ExpandToggle,
  RowDetail,
  RowMenu,
  type ExpandLabels,
  type MenuLabels,
  type RowStop,
} from './RowParts'
import { Table, type Column } from '@/components/ui/Table'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { EmptyState } from '@/components/ui/EmptyState'
import { Button } from '@/components/ui/Button'
import { useRouter, usePathname } from 'next/navigation'
import { keepColumns } from '../_grid/grid-page'
import { anyFilter, FILTER_PARAMS } from './LoadFilters'
import { billingTone, operationalTone, type StatusTone } from '@/lib/status'
import type {
  LoadBillingStatus,
  LoadOperationalStatus,
} from '@/generated/prisma/client'

// The Loads screen's table. FIFTEEN COLUMNS DECLARED — fourteen when the
// organization holds a single authority (§6.3) — AND TWELVE SHOWN, behind
// §7.1.4's chooser, in Datatruck's order (§6.7, the second pass, 2026-11-16).
//
// This comment said "eight, or seven" and was accurate when it was written. The
// warnings column arrived on 2026-09-20, took the count to ten for every
// multi-authority carrier, and §7.1's throw in `Table` turned the screen into a
// 500 that nobody saw until the UAT live check on 2026-10-04. A column count in
// a comment is a count nobody re-runs; `tests/list-columns.test.ts` re-runs this
// one.

export interface LoadRow {
  id: string
  loadNumber: string
  /** Amazon's Trip ID, or whatever the broker calls this freight. */
  reference: string | null
  companyName: string
  customerId: string
  customerName: string
  /** Both seats when there are two, primary first (§6.7 item 3). */
  drivers: readonly { id: string; name: string }[]
  pickup: string
  delivery: string
  /** Shown on hover over the place (§6.7, the second pass). */
  pickupZip: string | null
  deliveryZip: string | null
  /** The final delivery's local date, already formatted (§6.7 item 5). */
  deliveryDate: string
  truckId: string | null
  truck: string
  trailerId: string | null
  trailer: string
  /** `RC · BOL · POD`, `+n` for other kinds, or an em dash. */
  documents: string
  operationalStatus: LoadOperationalStatus
  /** The pill's word from `loadStatusWord` (§3.4 v11.44); the tone stays the status's. */
  statusWord: string
  billingStatus: LoadBillingStatus
  /** Pre-formatted in the request's locale. Money never crosses as a number. */
  rate: string
  isCancelled: boolean
  warnings: readonly Warning[]
  /** Every stop in order, for the expand (§6.7 item 8). */
  stops: readonly RowStop[]
  /**
   * Whether the menu offers Attach POD: the role may upload, and the load is
   * not cancelled, not at POD received, and not direct-settled. Decided on the
   * server, where the permission is.
   */
  attachPod: boolean
}

interface LoadsTableProps {
  rows: readonly LoadRow[]
  showCompanyColumn: boolean
  /** The grid's cap, from `gridColumnCap` (§7.1.7): ten on this list. */
  columnCap: number
  expandLabels: ExpandLabels
  menuLabels: MenuLabels
  /**
   * The columns this person keeps (§7.1.7). Decided on the server, where the
   * preference row is — and where the chooser that changes them is rendered,
   * because a bar of its own here would cost a visible row (standing rule 1).
   * `readGridColumns` is what guarantees this is nine or fewer, so this
   * component never hands `Table` a count that throws.
   */
  visible: readonly string[]
  labels: {
    /** The warnings column header, and the two strings inside a cell. */
    warnings: string
    warningCount: string
    warningClear: string
    warningNames: Record<WarningName, string>
    caption: string
    load: string
    reference: string
    company: string
    customer: string
    driver: string
    pickup: string
    delivery: string
    deliveryDate: string
    truck: string
    trailer: string
    documents: string
    copy: string
    copied: string
    copyFailed: string
    status: string
    billing: string
    rate: string
    emptyTitle: string
    emptyBody: string
    emptyFilteredTitle: string
    emptyFilteredBody: string
    clearFilters: string
  }
  /** Pre-translated maps. Functions cannot cross to a client component. */
  statusLabels: Record<string, string>
  billingLabels: Record<string, string>
  /**
   * Which records this role may open (§6.7 item 3). A role without `read` on
   * the target gets the name as plain text, because a link that 404s is a
   * broken screen rather than a permission.
   */
  mayOpen: {
    customer: boolean
    driver: boolean
    truck: boolean
    trailer: boolean
  }
  /**
   * The checkbox per row for the selection bar (§6.7 v11.80), or absent for a
   * role that may not void. `uncrewed`: only rows with no driver and no truck
   * are offered — a Dispatcher's one-load void.
   */
  selectable?: { label: string; offer: 'all' | 'uncrewed' }
}

/**
 * A name that opens its record, raised above the row's overlay so clicking it
 * opens the record and clicking the rest of the cell opens the load (§7.1).
 */
function RecordLink({ href, children }: { href: string; children: string }) {
  return (
    <Link
      href={href}
      className="relative z-10 text-ink underline-offset-2 hover:text-accent hover:underline"
    >
      {children}
    </Link>
  )
}

export function LoadsTable({
  rows,
  showCompanyColumn,
  columnCap,
  expandLabels,
  menuLabels,
  visible,
  labels,
  statusLabels,
  billingLabels,
  mayOpen,
  selectable,
}: LoadsTableProps) {
  const params = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  // THE TAB IS NOT A FILTER: an empty Dispatched tab is a quiet day, not a
  // narrowing with a way out.
  const filtered = anyFilter(params)
  // WHICH ROWS ARE OPEN. Component state and nothing else (§6.7 item 8): a
  // reload closes them all, and nothing is stored.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  // §6.7 COLUMN WIDTHS (2026-11-07, owner's review on dev): the columns that
  // are never truncated — load, DEL date, truck, status, billing, rate,
  // warnings — are FITTED to their content, and the five that truncate share
  // what is left: authority, broker, pickup and delivery at one each, driver
  // at two because it holds two seats. Before this, the browser gave a
  // twelve-character date 202 px while Driver had 123 px and cut 70 rows of
  // 100. `tests/table-column-widths.test.tsx` renders this and reads the
  // declarations below.
  /** A place, its zip on hover. */
  const place = (text: string, zip: string | null) => (
    <span title={zip ? `${text} ${zip}` : undefined}>{text}</span>
  )

  // THE ORDER IS `LOAD_COLUMN_KEYS`' ORDER, Datatruck's (§6.7, the second
  // pass): `keepColumns` keeps this array's order, never the preference's.
  const columns: Column<LoadRow>[] = [
    {
      key: 'loadNumber',
      header: labels.load,
      fit: 'content',
      // THE REFERENCE IS ITS OWN COLUMN since 2026-11-16 (§6.7, the second
      // pass). What rides with the number now is the WARNINGS DOT: the column
      // is off by default, and a load with something to fix still says so —
      // in words for a screen reader and on hover, never colour alone.
      //
      // Never truncated. These are the fields people copy and read down a
      // phone.
      render: (row) => (
        <span className="inline-flex items-center gap-z1 align-middle">
          <span className="z-identifier">{row.loadNumber}</span>
          {row.warnings.length === 0 ? null : (
            <span
              role="img"
              data-warning-dot
              aria-label={labels.warningCount.replace(
                '{n}',
                String(row.warnings.length),
              )}
              title={row.warnings
                .map((warning) => labels.warningNames[warning.name])
                .join(', ')}
              className="inline-block size-[6px] shrink-0 rounded-full bg-warning"
            />
          )}
        </span>
      ),
      // §6.7 item 4: outside the row's named link, which `trailing` is for.
      trailing: (row) => (
        <CopyLoadNumber
          value={row.loadNumber}
          labels={{
            copy: labels.copy,
            copied: labels.copied,
            failed: labels.copyFailed,
          }}
        />
      ),
    },
    {
      key: 'reference',
      header: labels.reference,
      fit: 'content',
      render: (row) =>
        row.reference === null ? (
          '—'
        ) : (
          <span className="font-mono text-xs" dir="ltr">
            {row.reference}
          </span>
        ),
    },
    {
      key: 'status',
      header: labels.status,
      fit: 'content',
      render: (row) => (
        // Operational: filled. Billing: outlined. Same hue vocabulary,
        // different construction, so the two are distinguishable at a glance
        // (§7.2).
        <StatusBadge
          tone={operationalTone(row.operationalStatus)}
          label={statusLabels[row.statusWord] ?? row.statusWord}
          variant="filled"
        />
      ),
    },
    {
      key: 'customer',
      header: labels.customer,
      truncate: true,
      render: (row) =>
        mayOpen.customer ? (
          <RecordLink href={`/brokers/${row.customerId}`}>
            {row.customerName}
          </RecordLink>
        ) : (
          row.customerName
        ),
    },
    {
      key: 'driver',
      header: labels.driver,
      truncate: true,
      share: 2,
      // BOTH SEATS, each its own link. An empty seat is an em dash, never blank.
      render: (row) =>
        row.drivers.length === 0
          ? '—'
          : row.drivers.map((driver, index) => (
              <span key={driver.id}>
                {index > 0 ? ' · ' : null}
                {mayOpen.driver ? (
                  <RecordLink href={`/drivers/${driver.id}`}>
                    {driver.name}
                  </RecordLink>
                ) : (
                  driver.name
                )}
              </span>
            )),
    },
    {
      key: 'truck',
      header: labels.truck,
      fit: 'content',
      render: (row) =>
        mayOpen.truck && row.truckId !== null ? (
          <span className="z-identifier">
            <RecordLink href={`/trucks/${row.truckId}`}>{row.truck}</RecordLink>
          </span>
        ) : (
          <span className="z-identifier">{row.truck}</span>
        ),
    },
    {
      key: 'trailer',
      header: labels.trailer,
      fit: 'content',
      render: (row) =>
        mayOpen.trailer && row.trailerId !== null ? (
          <span className="z-identifier">
            <RecordLink href={`/trailers/${row.trailerId}`}>
              {row.trailer}
            </RecordLink>
          </span>
        ) : (
          <span className="z-identifier">{row.trailer}</span>
        ),
    },
    ...(showCompanyColumn
      ? [
          {
            key: 'company',
            header: labels.company,
            truncate: true,
            render: (row: LoadRow) => row.companyName,
          },
        ]
      : []),
    {
      key: 'pickup',
      header: labels.pickup,
      truncate: true,
      // City, ST; the zip on hover; the facility in the expand (§6.7).
      render: (row) => place(row.pickup, row.pickupZip),
    },
    {
      key: 'delivery',
      header: labels.delivery,
      truncate: true,
      render: (row) => place(row.delivery, row.deliveryZip),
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
      key: 'documents',
      header: labels.documents,
      fit: 'content',
      render: (row) => (
        <span className="font-mono text-xs text-ink-2">{row.documents}</span>
      ),
    },
    {
      key: 'billing',
      header: labels.billing,
      fit: 'content',
      render: (row) => (
        <StatusBadge
          tone={billingTone(row.billingStatus)}
          label={billingLabels[row.billingStatus] ?? row.billingStatus}
          variant="outlined"
        />
      ),
    },
    {
      key: 'rate',
      header: labels.rate,
      align: 'end',
      fit: 'content',
      // Money: right-aligned, tabular, mono, never truncated (§8).
      render: (row) => <span className="z-identifier">{row.rate}</span>,
    },
    {
      key: 'warnings',
      header: labels.warnings,
      fit: 'content',
      render: (row) => (
        <WarningCell
          warnings={row.warnings}
          labels={{
            count: labels.warningCount,
            clear: labels.warningClear,
            names: labels.warningNames,
          }}
        />
      ),
    },
  ]

  const stripeTone = (row: LoadRow): StatusTone =>
    operationalTone(row.operationalStatus)

  return (
    <Table
      columns={keepColumns(columns, visible)}
      columnCap={columnCap}
      rowLead={(row) => (
        <ExpandToggle
          open={expanded.has(row.id)}
          onToggle={() => toggle(row.id)}
          loadNumber={row.loadNumber}
          labels={expandLabels}
        />
      )}
      rowDetail={(row) =>
        expanded.has(row.id) ? (
          <RowDetail
            loadId={row.id}
            stops={row.stops}
            warnings={row.warnings}
            labels={expandLabels}
          />
        ) : null
      }
      rowActions={(row) => (
        <RowMenu
          loadId={row.id}
          loadNumber={row.loadNumber}
          attachPod={row.attachPod}
          labels={menuLabels}
        />
      )}
      rows={rows}
      selection={
        selectable
          ? {
              name: 'load',
              label: selectable.label,
              offerFor:
                selectable.offer === 'uncrewed'
                  ? (row) => row.drivers.length === 0 && row.truckId === null
                  : undefined,
            }
          : undefined
      }
      rowKey={(row) => row.id}
      rowHref={(row) => `/loads/${row.id}`}
      stripeTone={stripeTone}
      isCancelled={(row) => row.isCancelled}
      caption={labels.caption}
      empty={
        // Two different sentences, because they are two different facts. An
        // empty table because nothing exists yet is not an empty table because
        // the filters exclude everything, and only the second has an obvious
        // way out (§10).
        filtered ? (
          <EmptyState
            title={labels.emptyFilteredTitle}
            body={labels.emptyFilteredBody}
            action={
              <Button
                variant="secondary"
                onClick={() => {
                  // Every filter, never the tab (§6.7, the second pass).
                  const next = new URLSearchParams(params.toString())
                  for (const key of [...FILTER_PARAMS, 'page']) next.delete(key)
                  router.replace(
                    next.size > 0 ? `${pathname}?${next}` : pathname,
                    {
                      scroll: false,
                    },
                  )
                }}
              >
                {labels.clearFilters}
              </Button>
            }
          />
        ) : (
          <EmptyState title={labels.emptyTitle} body={labels.emptyBody} />
        )
      }
    />
  )
}
