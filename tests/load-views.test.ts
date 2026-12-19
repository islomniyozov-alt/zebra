import { readFileSync } from 'node:fs'
import { isLoadTab } from '@/lib/load-tabs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  LOAD_VIEWS,
  deliveryRangeWhere,
  isLoadViewName,
  pickupRangeWhere,
  viewContext,
  viewWhere,
  type LoadViewName,
} from '@/lib/load-views'

/**
 * A request's context. 15:00 UTC on 2026-10-08 is the same date in every US
 * zone.
 */
const CTX = viewContext([], new Date('2026-10-08T15:00:00Z'))

/**
 * EVERY VIEW IS A QUEUE. The two date ranges stopped being views in v11.64:
 * they are filters of their own (`pickupRangeWhere`, `deliveryRangeWhere`),
 * asserted below to keep the archive.
 */
const QUEUE_VIEWS = Object.keys(LOAD_VIEWS) as LoadViewName[]
const RANGE = { from: '2026-10-01', to: '2026-10-07' }

// ---------------------------------------------------------------------------
// THE NAMED VIEWS, AND THE THREE THINGS THE AGREEMENT TEST CANNOT SEE.
//
// `tests/integration/dashboard.test.ts` proves each Needs-you count equals what
// its destination lists. That is the owner's ruling and it holds — but
// `watch-guard` refused three breaks against it, and each refusal was correct
// and worth writing down.
//
//   "podMissing's view forgets closed history" DID NOT FIRE, because the count
//   and the destination BOTH call `podMissingWhere`. Break the shared function
//   and both sides move together, so they still agree. AGREEMENT AND
//   CORRECTNESS ARE DIFFERENT CLAIMS: one function with two readers can only
//   ever prove the readers match. What the predicate SAYS is guarded in the
//   integration file's closed-history describe, which seeds an archived load
//   and requires the count not to move.
//
//   "the loads list stops resolving the named view" DID NOT FIRE, because the
//   integration test calls `viewWhere` itself rather than rendering the page.
//   So the page could stop applying the view entirely and nothing would notice
//   — which is the same mistake the ruling corrected one level up: testing a
//   function instead of the destination. Guarded below BY READING THE SOURCE,
//   and that is admitted to be a source check rather than behaviour.
//
//   "an unknown view name narrows to nothing" DID NOT FIRE, because no test
//   passes one. Guarded below.
// ---------------------------------------------------------------------------

const LOADS_PAGE = join(
  process.cwd(),
  'src',
  'app',
  '(app)',
  'loads',
  'page.tsx',
)

describe('an unknown view narrows nothing', () => {
  // A TYPO'D VIEW MUST NOT RETURN AN IMPOSSIBLE PREDICATE. An empty list reads
  // as "no loads are in this state" — a confident answer to a question nobody
  // asked. An unfiltered list is obviously not what was meant.
  it.each(['podmissing', 'POD_MISSING', 'nope', '', 'podMissing '])(
    '%s resolves to an empty where, not an impossible one',
    (name) => {
      expect(viewWhere(name, CTX)).toEqual({})
    },
  )

  it('and undefined does the same, which is the no-view case', () => {
    expect(viewWhere(undefined, CTX)).toEqual({})
  })

  // NO RANGE NARROWS NOTHING, by the same rule as a typo.
  it('a missing range narrows nothing', () => {
    expect(pickupRangeWhere(CTX.zones, null)).toEqual({})
    expect(deliveryRangeWhere(CTX.zones, null)).toEqual({})
  })

  // THE OLD RANGE VIEWS ARE NOT NAMES ANY MORE: `?view=pickup` alone narrows
  // nothing; `readLoadListParams` turns it, with its dates, into the range.
  it.each(['pickup', 'delivery'])('%s is no longer a view', (name) => {
    expect(isLoadViewName(name)).toBe(false)
  })

  // THE CASE-SENSITIVITY IS DELIBERATE and asserted so it cannot drift into a
  // fuzzy match: the names are URL tokens the dashboard writes, not something a
  // person types.
  it('recognises exactly the registry names', () => {
    for (const name of Object.keys(LOAD_VIEWS)) {
      expect(isLoadViewName(name)).toBe(true)
      expect(viewWhere(name, CTX)).not.toEqual({})
    }
    expect(isLoadViewName('podmissing')).toBe(false)
  })
})

describe('every view excludes the archive', () => {
  // CLOSED HISTORY IS IN NO QUEUE. 13,517 loads on dev ran, were billed and
  // were paid in another system; `billing-status.ts` records what counting them
  // cost once already — "14,346 delivered, waiting on a POD", which is not a
  // queue anybody can work.
  //
  // ASSERTED ON THE PREDICATE ITSELF, per view, because the agreement test
  // cannot: both of its sides call these functions.
  //
  // UNPAID SAYS IT WITH AN INCLUDE-LIST rather than the shared `not`, so its
  // clause is checked for what it names. The two range views are the
  // deliberate exception, asserted below so the exception cannot spread.
  it.each(QUEUE_VIEWS)('%s carries the billing-axis clause', (name) => {
    const where = viewWhere(name, CTX)
    if (name === 'unpaid') {
      const billing = where.billingStatus as { in: string[] }
      expect(billing.in.length).toBeGreaterThan(0)
      expect(billing.in).not.toContain('CLOSED_IN_DATATRUCK')
      return
    }
    expect(where).toMatchObject({
      billingStatus: { not: 'CLOSED_IN_DATATRUCK' },
    })
  })

  it.each([
    ['pickup', pickupRangeWhere],
    ['delivery', deliveryRangeWhere],
  ] as const)(
    'the %s range keeps the archive, because it is a filter',
    (_, where) => {
      expect(where(CTX.zones, RANGE)).not.toHaveProperty('billingStatus')
      expect(where(CTX.zones, RANGE)).toMatchObject({ deletedAt: null })
    },
  )

  it('and none of them is soft-deleted freight', () => {
    for (const name of Object.keys(LOAD_VIEWS)) {
      expect(viewWhere(name, CTX)).toMatchObject({ deletedAt: null })
    }
  })
})

describe('the loads list resolves the view it is given', () => {
  // ── A SOURCE CHECK, AND IT SAYS SO ──────────────────────────────────────
  //
  // The behavioural version needs the page rendered with a request, a session
  // and seeded money — which is the reason `accounting-surface.test.ts` reads
  // source for the same class of claim. What this catches is the page quietly
  // stopping: `watch-guard` replaced `viewWhere(viewParam)` with `{}` and the
  // integration suite stayed green, because it calls `viewWhere` directly.
  const source = readFileSync(LOADS_PAGE, 'utf8')

  // SINCE §6.7 THE CLAIM SPANS THREE FILES: the page reads the URL and hands
  // it to `readLoadListData`; that builds the `where` and reads the rows; the
  // builder resolves `?view=` through `viewWhere`. The footer's total comes
  // from the grouped count statement since chain two, and the integration
  // agreement test is what holds it to the rows.
  const builder = readFileSync(
    join(process.cwd(), 'src', 'lib', 'load-list.ts'),
    'utf8',
  )
  const reader = readFileSync(
    join(process.cwd(), 'src', 'lib', 'load-list-page.ts'),
    'utf8',
  )

  it('reads ?view= and resolves it through viewWhere', () => {
    expect(source).toMatch(
      /^\s*const listParams = readLoadListParams\(params\)$/m,
    )
    // SINCE v11.10 THE PAGE READS THROUGH THE TENANT READER, and the rows'
    // `where` is the SQL the counts use; the export keeps the Prisma
    // `loadListWhere`, and tests/integration/load-list.test.ts holds the two
    // equal view by view.
    expect(source).toMatch(
      /readLoadListData\(\s*reader,\s*session\.companyScopes,\s*listParams,/,
    )
    expect(reader).toContain('loadListRowsWhereSql(params, companyScopes, ctx)')
    expect(reader).toMatch(
      /^\s*const where = loadListWhere\(\s*params,\s*companyScopeFilter\(viewer\.companyScopes\),\s*ctx,?\s*\)$/m,
    )
    // The old range views are read off first (v11.64); every other name is
    // the view, resolved through viewWhere.
    expect(builder).toContain("const view = one('view')")
    expect(builder).toContain('view: legacy ? undefined : view,')
    expect(builder).toMatch(/^\s*view: viewWhere\(params\.view, ctx\),$/m)
  })

  // BOTH, NOT ONE. The count feeds the footer and the rows feed the table;
  // applying the view to only one produces "1–50 of 13,500" over a list of
  // 101 — the same disagreement the ruling closed, one level down.
  it('applies it to the rows AND the footer total', () => {
    expect(reader).toContain('loadListRowsWhereSql(params, companyScopes, ctx)')
    expect(reader).toContain('loadCountGroupsSql(params, companyScopes, ctx)')
    expect(
      readFileSync(
        join(process.cwd(), 'src', 'lib', 'load-list-counts.ts'),
        'utf8',
      ),
    ).toMatch(
      /AND COALESCE\(\$\{viewSql\(params, ctx\)\}, false\)\s+AND COALESCE\(\$\{tabSql\(params, ctx\)\}, false\)`/,
    )
    expect(source).toMatch(/^\s*const matching = counts\.matching$/m)
    expect(builder).toMatch(
      /return and\(where\.base, where\.status, where\.billing, where\.view, where\.tab\)/,
    )
  })

  it('and the dashboard links by name, never by a raw filter', () => {
    const dashboard = readFileSync(
      join(process.cwd(), 'src', 'lib', 'dashboard.ts'),
      'utf8',
    )
    // THE RULING: no raw filter params in URLs. A row linking at
    // `?status=DELIVERED` is the shape that disagreed with its own count.
    const loadHrefs = [...dashboard.matchAll(/href: '\/loads\?([^']+)'/g)].map(
      (hit) => hit[1]!,
    )
    expect(loadHrefs.length).toBeGreaterThan(0)
    for (const query of loadHrefs) {
      // A named view, optionally on a named tab (v11.76: Finished with no
      // driver opens Needs crew narrowed to its own view) — names both.
      expect(query, `/loads?${query} is not a named view`).toMatch(
        /^(tab=[A-Za-z]+&)?view=[A-Za-z]+$/,
      )
      const search = new URLSearchParams(query)
      expect(isLoadViewName(search.get('view') ?? '')).toBe(true)
      const tab = search.get('tab')
      if (tab !== null) expect(isLoadTab(tab), tab).toBe(true)
    }
  })
})
