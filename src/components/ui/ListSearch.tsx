'use client'

import { useEffect, useRef, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'

// ---------------------------------------------------------------------------
// THE SEARCH BAR, PLATFORM-WIDE (TMS §7.4 v11.75, owner's brief 2026-12-19).
//
// One component, one look, one place on every list page: its own full-width
// row directly under the tabs — or under the page heading where a page has no
// tabs — and above every filter row, which stays where it was. A magnifier,
// the word SEARCH, and a placeholder naming what THIS page matches.
//
// ENTER, OR A 300 MS PAUSE. This replaces v11.52's "submit, not keystroke":
// the owner asked for the pause. The pause is the debounce, so a nine-letter
// trip id typed at speed is one search, not nine; Enter skips the wait.
// Clearing the box removes the term and restores the list.
//
// THE TERM IS IN THE URL, so a shared link, a reload and the page's Export
// all read the same search. The page goes back to 1: a search typed on page 4
// that kept `page=4` lands past the end of a two-page answer.
//
// The sweep checks the position on every page (`listSearchPosition` in
// scripts/sweep.mjs): straight after the tabs or the heading, before any
// filter row or table, the full width of the content.
// ---------------------------------------------------------------------------

/** The pause, in milliseconds, after which typing searches. */
export const SEARCH_PAUSE_MS = 300

export interface ListSearchProps {
  /** The query-string key. Appears in the shared URL and the export's. */
  param: string
  /** The visible label: SEARCH, in the reader's language. */
  label: string
  /** What this page matches, in words. */
  placeholder: string
}

/** The URL after a search for `value` — pure, so a test can read it. */
export function searchedQuery(
  current: URLSearchParams,
  param: string,
  value: string,
): URLSearchParams {
  const next = new URLSearchParams(current.toString())
  const trimmed = value.trim()
  if (trimmed === '') next.delete(param)
  else next.set(param, trimmed)
  next.delete('page')
  return next
}

export function ListSearch({ param, label, placeholder }: ListSearchProps) {
  const params = useSearchParams()
  const pathname = usePathname()
  const router = useRouter()
  const current = params.get(param) ?? ''
  const [value, setValue] = useState(current)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sent = useRef(current)

  // A term changed from outside — a tab, Clear filters, the back button —
  // shows in the box; one this bar sent is already there.
  useEffect(() => {
    if (current !== sent.current) {
      sent.current = current
      setValue(current)
    }
  }, [current])

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    [],
  )

  const go = (text: string) => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    if (text.trim() === sent.current) return
    sent.current = text.trim()
    const next = searchedQuery(
      new URLSearchParams(params.toString()),
      param,
      text,
    )
    router.replace(next.size > 0 ? `${pathname}?${next}` : pathname, {
      scroll: false,
    })
  }

  return (
    <form
      role="search"
      data-list-search
      className="flex items-center gap-z2 border-b border-border bg-surface px-gutter py-z2"
      onSubmit={(event) => {
        event.preventDefault()
        go(value)
      }}
    >
      <svg
        aria-hidden
        viewBox="0 0 16 16"
        className="h-4 w-4 shrink-0 text-ink-3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
      >
        <circle cx="7" cy="7" r="4.5" />
        <path d="M10.5 10.5 14 14" strokeLinecap="round" />
      </svg>
      <label
        htmlFor={`search-${param}`}
        className="shrink-0 text-xs font-medium uppercase tracking-[0.04em] text-ink-3"
      >
        {label}
      </label>
      <input
        id={`search-${param}`}
        name={param}
        type="search"
        dir="ltr"
        autoComplete="off"
        value={value}
        placeholder={placeholder}
        onChange={(event) => {
          const text = event.target.value
          setValue(text)
          if (timer.current) clearTimeout(timer.current)
          timer.current = setTimeout(() => go(text), SEARCH_PAUSE_MS)
        }}
        className="h-control-compact min-w-0 flex-1 rounded-control border border-border-strong bg-surface px-z2 font-mono text-xs text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
      />
    </form>
  )
}
