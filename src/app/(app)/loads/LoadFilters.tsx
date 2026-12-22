'use client'

import { cx } from '@/lib/cx'
import { TypeaheadFilter } from './TypeaheadFilter'
import {
  CONTROL_IDLE,
  CONTROL_ON,
  Popover,
  useListWriter,
} from './ToolbarControls'

// §6.7, the second pass — the "Filter" button that opens the toolbar row, and
// what it opens: the two date presets, the broker, the driver, and Clear
// filters. The badge counts how many of those are set, so a narrowed list says
// so without opening anything. The two date RANGES are controls of their own
// on the row (`_grid/DateRangeFilter`).
//
// A PRESET HERE IS A NAMED VIEW (`?view=`), a queue: Picks up today leaves out
// the cancelled and the archive. The ranges are filters (v11.64) and sit
// beside it; choosing one does not empty the other.

const PRESETS = ['picksUpToday', 'deliversThisWeek'] as const

/** The URL keys the toolbar filters on — what Clear filters removes. */
export const FILTER_PARAMS = [
  'view',
  'pu_from',
  'pu_to',
  'del_from',
  'del_to',
  // The pre-v11.64 range, which a saved view or a bookmark may still carry.
  'from',
  'to',
  'ref',
  'company',
  'customer',
  'driver',
  'status',
  'billing',
  // The voided list (§6.7 v11.80).
  'voided',
  // Closed records missing a seat (§6.7 v11.83).
  'crewClosed',
] as const

interface Props {
  selected: { customer: string | null; driver: string | null }
  /** Whether this person may void, and so is offered the voided list (v11.80). */
  showVoided?: boolean
  labels: {
    open: string
    /** "Voided loads" (§6.7 v11.80). */
    voided?: string
    /** "Closed, missing truck/driver" (§6.7 v11.83). */
    crewClosed: string
    dates: string
    picksUpToday: string
    deliversThisWeek: string
    clear: string
    broker: {
      label: string
      placeholder: string
      loading: string
      noMatch: string
      failed: string
      clear: string
    }
    driver: {
      label: string
      placeholder: string
      loading: string
      noMatch: string
      failed: string
      clear: string
    }
  }
}

/** How many of the popover's filters are set: what the badge says. */
export function activeFilterCount(params: URLSearchParams): number {
  const view = params.get('view')
  return (
    (view !== null && (PRESETS as readonly string[]).includes(view) ? 1 : 0) +
    (params.get('customer') ? 1 : 0) +
    (params.get('driver') ? 1 : 0) +
    (params.get('voided') === '1' ? 1 : 0) +
    (params.get('crewClosed') === '1' ? 1 : 0)
  )
}

/** Whether anything on the toolbar narrows the list; the tab does not. */
export function anyFilter(params: URLSearchParams): boolean {
  return FILTER_PARAMS.some((key) => params.get(key) !== null)
}

export function LoadFilters({ selected, showVoided = false, labels }: Props) {
  const { params, replace } = useListWriter()
  const view = params.get('view')
  const count = activeFilterCount(params)

  const preset = (name: (typeof PRESETS)[number], label: string) => {
    const active = view === name
    return (
      <button
        type="button"
        aria-pressed={active}
        onClick={() =>
          replace((query) => {
            if (active) query.delete('view')
            else query.set('view', name)
          })
        }
        className={cx(
          'h-control-compact rounded-control border px-z2 text-xs font-medium',
          active ? CONTROL_ON : CONTROL_IDLE,
        )}
      >
        {label}
      </button>
    )
  }

  return (
    <Popover label={labels.open} active={count > 0} badge={count}>
      <div className="flex flex-col gap-z1">
        <span className="text-xs font-medium uppercase tracking-[0.04em] text-ink-3">
          {labels.dates}
        </span>
        <div className="flex flex-wrap gap-z1">
          {preset('picksUpToday', labels.picksUpToday)}
          {preset('deliversThisWeek', labels.deliversThisWeek)}
        </div>
      </div>
      <TypeaheadFilter
        param="customer"
        selectedLabel={selected.customer}
        labels={labels.broker}
      />
      <TypeaheadFilter
        param="driver"
        selectedLabel={selected.driver}
        labels={labels.driver}
      />
      {/* CLOSED, MISSING TRUCK/DRIVER (§6.7 v11.83): closed records with an
       * empty seat, which Needs crew leaves out. A filter like the others;
       * the tab and the named view go with it, since Needs crew is always
       * empty under it. */}
      <button
        type="button"
        data-crew-closed-toggle
        aria-pressed={params.get('crewClosed') === '1'}
        onClick={() =>
          replace((query) => {
            if (query.get('crewClosed') === '1') {
              query.delete('crewClosed')
              return
            }
            query.set('crewClosed', '1')
            query.delete('tab')
            query.delete('view')
          })
        }
        className={cx(
          'h-control-compact self-start rounded-control border px-z2 text-xs font-medium',
          params.get('crewClosed') === '1' ? CONTROL_ON : CONTROL_IDLE,
        )}
      >
        {labels.crewClosed}
      </button>
      {/* THE VOIDED LIST (§6.7 v11.80): voided loads in place of live ones.
       * It has no tabs and no named view, so both go with it. */}
      {showVoided && labels.voided ? (
        <button
          type="button"
          data-voided-toggle
          aria-pressed={params.get('voided') === '1'}
          onClick={() =>
            replace((query) => {
              if (query.get('voided') === '1') {
                query.delete('voided')
                return
              }
              query.set('voided', '1')
              query.delete('tab')
              query.delete('view')
            })
          }
          className={cx(
            'h-control-compact self-start rounded-control border px-z2 text-xs font-medium',
            params.get('voided') === '1' ? CONTROL_ON : CONTROL_IDLE,
          )}
        >
          {labels.voided}
        </button>
      ) : null}
      {/* EVERY FILTER ON THE ROW, NEVER THE TAB: a tab is a question, not a
       * narrowing of one. */}
      {anyFilter(params) ? (
        <button
          type="button"
          onClick={() =>
            replace((query) => {
              for (const key of FILTER_PARAMS) query.delete(key)
            })
          }
          className="self-start text-xs font-medium text-accent hover:underline"
        >
          {labels.clear}
        </button>
      ) : null}
    </Popover>
  )
}
