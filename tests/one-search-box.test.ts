import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SEARCH_PAUSE_MS, searchedQuery } from '@/components/ui/ListSearch'
import {
  batchShape,
  invoiceAgeCounts,
  invoiceShape,
  paymentStateRows,
  type BatchGridRow,
  type InvoiceGridRow,
} from '@/lib/accounting-grids'
import { applyList, readListParams } from '@/lib/list-view'
import { LIST_SEARCH_PAGES } from '../scripts/list-search-position.mjs'
import type { PaymentRow } from '@/lib/payments'

// ---------------------------------------------------------------------------
// ONE SEARCH BAR, PLATFORM-WIDE (TMS §7.4 v11.75, owner's brief 2026-12-19;
// before it v11.52's one search box). Every list page renders the same
// `ListSearch`, as its own row; every count on the page is taken over the rows
// the search left. The position on the rendered page is the sweep's
// (`listSearchPosition`); the database side of All Loads' search is
// tests/integration/load-search.test.ts.
// ---------------------------------------------------------------------------

const source = (path: string) => readFileSync(path, 'utf8')

const pageSource = (page: string) =>
  source(join('src', 'app', '(app)', page, 'page.tsx'))

function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) sources(path, out)
    else if (/\.tsx?$/.test(entry.name)) out.push(path)
  }
  return out
}

describe('the bar', () => {
  it('writes the trimmed term and sends the reader back to page 1', () => {
    const next = searchedQuery(
      new URLSearchParams('page=4&tab=x'),
      'q',
      '  SB-000474 ',
    )
    expect(next.get('q')).toBe('SB-000474')
    expect(next.get('page')).toBeNull()
    expect(next.get('tab')).toBe('x')
  })

  it('an empty term removes the search rather than searching for nothing', () => {
    const next = searchedQuery(new URLSearchParams('q=old&page=2'), 'q', '   ')
    expect(next.has('q')).toBe(false)
    expect(next.has('page')).toBe(false)
  })

  it('searches after a 300 ms pause', () => {
    expect(SEARCH_PAUSE_MS).toBe(300)
  })

  it.each(LIST_SEARCH_PAGES)('%s renders the one bar', (page) => {
    // A page whose tabs are components beside it (the Dushanbe office,
    // v11.77) carries the bar in EACH tab; any other page, in its page.tsx.
    const dir = join('src', 'app', '(app)', page)
    const tabs = readdirSync(dir).filter((name) => /Tab\.tsx$/.test(name))
    const texts =
      tabs.length > 0
        ? tabs.map((name) => source(join(dir, name)))
        : [pageSource(page)]
    for (const text of texts) {
      expect(text).toContain('<ListSearch')
      expect(text).toContain("label={t('search.label')}")
    }
  })

  it('and no page keeps a search of its own inside a filter row', () => {
    const own = sources(join('src', 'app')).filter((file) =>
      /search=\{\{|<SearchBox|SearchBox'/.test(source(file)),
    )
    expect(own).toEqual([])
    expect(source('src/components/ui/FilterBar.tsx')).not.toMatch(
      /search\?: FilterSearch|<SearchBox/,
    )
  })
})

const invoice = (
  id: string,
  over: Partial<InvoiceGridRow> = {},
): InvoiceGridRow => ({
  id,
  invoiceNumber: id,
  customerName: 'Werner',
  companyId: 'c-ram',
  companyName: 'RAM Haulage',
  loadNumbers: ['L-1001'],
  issued: new Date('2026-11-01T12:00:00Z'),
  due: new Date('2026-12-01T12:00:00Z'),
  totalCents: 100_00,
  balanceCents: 100_00,
  status: 'SENT',
  isFactored: false,
  bucket: 'current',
  isOverdue: false,
  ...over,
})

describe('the counts respect the search', () => {
  it('the invoice age chips count what the search left', () => {
    const rows = [
      invoice('INV-1'),
      invoice('INV-2', { customerName: 'Amazon' }),
      invoice('INV-3', { customerName: 'Amazon', bucket: 'd31_60' }),
    ]
    expect(invoiceAgeCounts(rows, {})).toMatchObject({
      current: 2,
      d31_60: 1,
    })
    expect(invoiceAgeCounts(rows, { q: 'amazon' })).toMatchObject({
      current: 1,
      d31_60: 1,
    })
    expect(invoiceAgeCounts(rows, { q: 'werner' })).toMatchObject({
      current: 1,
      d31_60: 0,
    })
  })

  it('the Payments Applied chip counts what the search left', () => {
    const payment = (
      id: string,
      customerName: string,
      unappliedCents: number,
    ): PaymentRow => ({
      id,
      method: 'ACH',
      referenceNumber: id,
      receivedAt: new Date('2026-11-14T15:00:00Z'),
      amountCents: 100_00,
      unappliedCents,
      customerName,
      companyId: 'c-ram',
      companyName: 'RAM Haulage',
      appliedToCount: unappliedCents > 0 ? 0 : 1,
    })
    const rows = [
      payment('ach-1', 'Amazon', 0),
      payment('ach-2', 'Werner', 0),
      payment('ach-3', 'Amazon', 50_00),
    ]
    expect(paymentStateRows(rows, 'applied', {})).toHaveLength(2)
    expect(paymentStateRows(rows, 'applied', { q: 'werner' })).toHaveLength(1)
  })

  it('a batch is found by who created it', () => {
    const row = {
      batchNumber: 'SB-000474',
      status: 'UNPOSTED',
      payCompanyName: 'Dolphins Transport',
      notes: null,
      createdBy: 'Uktam Badalov',
    } as unknown as BatchGridRow
    expect(batchShape.searchText(row).toLowerCase()).toContain('uktam')
  })
})

describe('the invoice search, widened (v11.75)', () => {
  const rows = [
    invoice('INV-1', { loadNumbers: ['L-2207'], totalCents: 179_142 }),
    invoice('INV-2', { customerName: 'Amazon', balanceCents: 50_00 }),
  ]
  const find = (q: string) =>
    applyList(rows, readListParams({ q }), invoiceShape).map((row) => row.id)

  it('finds an invoice by a load on it, the authority, and an amount', () => {
    expect(find('L-2207')).toEqual(['INV-1'])
    expect(find('ram amazon')).toEqual(['INV-2'])
    expect(find('1791.42')).toEqual(['INV-1'])
    expect(find('1,791')).toEqual(['INV-1'])
    expect(find('$50')).toEqual(['INV-2'])
  })

  it('and not by a near miss', () => {
    expect(find('L-2208')).toEqual([])
    expect(find('1791.43')).toEqual([])
    expect(find('179142')).toEqual([])
  })
})
