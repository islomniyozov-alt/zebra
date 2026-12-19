// ---------------------------------------------------------------------------
// THE SEARCH BAR, IN THE SAME PLACE ON EVERY LIST PAGE (TMS §7.4 v11.75,
// owner's brief 2026-12-19).
//
// Rendered as the owner, each list page must have exactly ONE bar
// (`[data-list-search]`), and it must sit:
//
//   * straight after the tabs (`[data-page-tabs]`) when the page has tabs,
//     or straight after the page heading (`[data-page-head]`) when it has
//     none — its previous sibling, nothing between;
//   * before every filter row (`[data-filter-bar]`) and every table;
//   * the full width of the column it sits in.
//
// A page that answered anything but 200, or rendered no bar, is a problem
// too — unmeasured is not clean. `tests/list-search-position.test.ts` holds
// the route list to the pages that render the bar, and the findings to the
// rule, both ways.
// ---------------------------------------------------------------------------

/**
 * Every page that renders the bar: the owner's list, and every page that
 * searched before it. `tests/one-search-box.test.ts` reads each page's source.
 */
export const LIST_SEARCH_PAGES = [
  'loads',
  'accounting/invoices',
  'accounting/payments',
  'accounting/reports',
  'payroll/batches',
  'payroll/batches/new',
  'payroll/charges',
  'payroll/statements',
  'drivers',
  'trucks',
  'trailers',
  'users',
  'safety',
  'office/expenses',
  'office/funding',
  'office/employees',
  'office/advances',
  'office/pay',
]

/** One route per list page, on the view that carries the bar. */
export const LIST_SEARCH_ROUTES = [
  '/loads',
  '/accounting/invoices',
  '/accounting/invoices?tab=uninvoiced',
  '/accounting/payments',
  '/accounting/reports?cut=driver',
  '/payroll/batches',
  '/payroll/batches/new',
  '/payroll/charges',
  '/payroll/statements',
  '/drivers',
  '/trucks',
  '/trailers',
  '/users',
  '/safety',
  '/office/expenses',
  '/office/funding',
  '/office/employees',
  '/office/advances',
  '/office/pay',
]

/** One problem line per page that breaks the rule; none when it holds. */
export function listSearchFindings(rows) {
  const problems = []
  for (const row of rows) {
    const where = row.path
    if (row.status !== 200) {
      problems.push(`${where}: answered ${row.status}, bar not measured`)
      continue
    }
    if (row.bars !== 1) {
      problems.push(`${where}: ${row.bars} search bars, expected exactly 1`)
      continue
    }
    const expected = row.hasTabs ? 'tabs' : 'head'
    if (row.after !== expected)
      problems.push(
        `${where}: bar follows ${row.after ?? 'nothing'}, expected the ${expected === 'tabs' ? 'tabs' : 'page heading'}`,
      )
    if (row.filterRowBefore)
      problems.push(`${where}: a filter row sits above the bar`)
    if (row.tableBefore) problems.push(`${where}: a table sits above the bar`)
    if (Math.abs(row.width - row.columnWidth) > 1)
      problems.push(
        `${where}: bar ${row.width}px wide in a ${row.columnWidth}px column`,
      )
  }
  return problems
}

/** In the page: where the bar is, read from the DOM. */
function measureBar() {
  const bars = [...document.querySelectorAll('[data-list-search]')]
  const bar = bars[0]
  if (!bar) return { bars: 0 }
  const prev = bar.previousElementSibling
  const after = prev?.hasAttribute('data-page-tabs')
    ? 'tabs'
    : prev?.hasAttribute('data-page-head')
      ? 'head'
      : prev
        ? prev.tagName.toLowerCase()
        : null
  const precedes = (selector) =>
    [...document.querySelectorAll(selector)].some(
      (element) =>
        element.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING,
    )
  const box = bar.getBoundingClientRect()
  const column = bar.parentElement.getBoundingClientRect()
  return {
    bars: bars.length,
    hasTabs: document.querySelector('[data-page-tabs]') !== null,
    after,
    filterRowBefore: precedes('[data-filter-bar]'),
    tableBefore: precedes('table'),
    width: Math.round(box.width),
    columnWidth: Math.round(column.width),
  }
}

/** Render every list page with `cookie`; one row per page. */
export async function measureListSearch(
  browser,
  base,
  cookie,
  routes = LIST_SEARCH_ROUTES,
) {
  const cookies = cookie
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const at = part.indexOf('=')
      return { name: part.slice(0, at), value: part.slice(at + 1), url: base }
    })
  const context = await browser.newContext({
    viewport: { width: 1366, height: 768 },
  })
  await context.addCookies(cookies)
  const page = await context.newPage()
  const rows = []
  for (const path of routes) {
    const response = await page
      .goto(new URL(path, base).href, { waitUntil: 'load', timeout: 90_000 })
      .catch(() => null)
    const status = response?.status() ?? 0
    const measured = status === 200 ? await page.evaluate(measureBar) : {}
    rows.push({ path, status, ...measured })
  }
  await context.close()
  return rows
}

/** Print the rows and the verdict; returns the problem count. */
export function reportListSearch(rows) {
  for (const row of rows)
    console.log(
      `   ${String(row.status).padEnd(3)} ${row.path.padEnd(38)} bars ${row.bars ?? '-'}, after ${row.after ?? '-'}, ${row.width ?? '-'}/${row.columnWidth ?? '-'}px`,
    )
  const problems = listSearchFindings(rows)
  for (const line of problems) console.log(`   SEARCH BAR ${line}`)
  console.log(
    problems.length === 0
      ? `SEARCH BAR: ${rows.length} list page(s), the bar in the same place on every one — OK.`
      : `SEARCH BAR: ${problems.length} PROBLEM(S) in ${rows.length} page(s) — NOT OK.`,
  )
  return problems.length
}
