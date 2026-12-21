'use client'

import Link from 'next/link'
import { useCallback, useState, type ReactNode } from 'react'
import { VoidControls, type VoidLabels } from './VoidControls'

// ---------------------------------------------------------------------------
// THE SELECTION BAR ON EVERY ALL LOADS TAB (TMS §6.7 v11.80): "N selected —
// Assign crew · Void". The table inside renders the checkboxes (named `load`);
// this counts them and holds the bar. Needs crew has its own form and bar,
// with the same `VoidControls` in it.
// ---------------------------------------------------------------------------

export function LoadSelection({
  offered,
  viewTotal,
  scope,
  mode,
  assignHref,
  labels,
  children,
}: {
  offered: number
  viewTotal: number
  scope: 'full' | 'single'
  mode: 'void' | 'restore'
  /** Needs crew under the same filters; null where there is nothing to assign. */
  assignHref: string | null
  labels: VoidLabels & { selected: string; assignCrew: string }
  children: ReactNode
}) {
  const [ticked, setTicked] = useState(0)
  const reset = useCallback(() => setTicked(0), [])
  return (
    <form
      data-load-selection
      // ANY RESET CLEARS THE COUNT: a reset unticks without a change event.
      onReset={() => setTicked(0)}
      onChange={(event) =>
        setTicked(
          event.currentTarget.querySelectorAll<HTMLInputElement>(
            'input[name="load"]:checked',
          ).length,
        )
      }
      className="flex flex-col"
    >
      <div
        data-load-selection-bar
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
        {ticked > 0 && assignHref !== null ? (
          <Link
            href={assignHref}
            className="inline-flex h-control-compact items-center rounded-control border border-border-strong bg-surface px-z2 text-xs font-medium text-ink-2 hover:bg-surface-3"
          >
            {labels.assignCrew}
          </Link>
        ) : null}
        <VoidControls
          ticked={ticked}
          offered={offered}
          viewTotal={viewTotal}
          scope={scope}
          mode={mode}
          onDone={reset}
          labels={labels}
        />
      </div>
      {children}
    </form>
  )
}
