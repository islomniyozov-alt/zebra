'use client'

import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { cx } from '@/lib/cx'

// §6.7, the second pass (owner's brief 2026-11-16) — the loads list's one
// toolbar row: Filter · Pickup date · Delivery date · Reference search ·
// Authority · Export · Density · Columns. This file holds the pieces the row's
// controls share — the URL writer and the popover; the Filter popover is
// `LoadFilters`, and the two date ranges are `_grid/DateRangeFilter`.
//
// THE DATE RANGES ARE FILTERS OF THEIR OWN since v11.64 (`?pu_from&pu_to`,
// `?del_from&del_to`), not named views: both can be set at once, beside any
// view or tab.

export const CONTROL =
  'inline-flex h-control-compact items-center gap-z1 rounded-control border px-z2 text-xs font-medium'
export const CONTROL_IDLE =
  'border-border-strong bg-surface text-ink-2 hover:bg-surface-3'
export const CONTROL_ON = 'border-accent bg-accent-soft text-accent'

/** The URL writer every toolbar control shares: drops `page`, keeps the tab. */
export function useListWriter() {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  return {
    params,
    replace: (edit: (query: URLSearchParams) => void) => {
      const query = new URLSearchParams(params.toString())
      query.delete('page')
      edit(query)
      router.replace(query.size > 0 ? `${pathname}?${query}` : pathname, {
        scroll: false,
      })
    },
  }
}

/** A button and the panel it opens; closes on a click elsewhere and Escape. */
export function Popover({
  label,
  active,
  badge,
  width = 'w-[320px]',
  children,
}: {
  label: ReactNode
  active: boolean
  badge?: number
  width?: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const wrapper = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div ref={wrapper} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className={cx(CONTROL, active ? CONTROL_ON : CONTROL_IDLE)}
      >
        {label}
        {badge !== undefined && badge > 0 ? (
          <span className="rounded-full bg-accent px-z1 font-mono text-[11px] leading-[16px] text-surface tabular-nums">
            {badge}
          </span>
        ) : null}
      </button>
      {open ? (
        <div
          id={panelId}
          role="dialog"
          className={cx(
            'absolute start-0 top-[calc(100%+4px)] z-30 flex flex-col gap-z3 rounded-card border border-border-strong bg-surface p-z3 shadow-lg',
            width,
          )}
        >
          {children}
        </div>
      ) : null}
    </div>
  )
}
