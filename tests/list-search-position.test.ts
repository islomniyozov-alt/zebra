import { describe, expect, it } from 'vitest'
import {
  LIST_SEARCH_PAGES,
  LIST_SEARCH_ROUTES,
  listSearchFindings,
} from '../scripts/list-search-position.mjs'

// ---------------------------------------------------------------------------
// THE SWEEP'S SEARCH BAR CHECK (TMS §7.4 v11.75): every page that renders the
// bar is rendered by the sweep, and the rule fires on each way to break it.
// ---------------------------------------------------------------------------

const good = {
  path: '/x',
  status: 200,
  bars: 1,
  hasTabs: true,
  after: 'tabs',
  filterRowBefore: false,
  tableBefore: false,
  width: 1200,
  columnWidth: 1200,
}

describe('the routes', () => {
  it('render every page that renders the bar', () => {
    const rendered = new Set(
      LIST_SEARCH_ROUTES.map((route) => route.split('?')[0]!.slice(1)),
    )
    expect(LIST_SEARCH_PAGES.filter((page) => !rendered.has(page))).toEqual([])
  })
})

describe('the rule', () => {
  it('passes a bar straight under the tabs, or the heading without tabs', () => {
    expect(listSearchFindings([good])).toEqual([])
    expect(
      listSearchFindings([{ ...good, hasTabs: false, after: 'head' }]),
    ).toEqual([])
  })

  it.each([
    ['no bar', { bars: 0 }],
    ['two bars', { bars: 2 }],
    ['under a filter row, not the tabs', { after: 'div' }],
    ['under the heading on a page with tabs', { after: 'head' }],
    ['a filter row above it', { filterRowBefore: true }],
    ['a table above it', { tableBefore: true }],
    ['narrower than its column', { width: 600 }],
    ['a page that did not answer', { status: 500 }],
  ])('fires on %s', (_name, over) => {
    expect(listSearchFindings([{ ...good, ...over }])).toHaveLength(1)
  })
})
