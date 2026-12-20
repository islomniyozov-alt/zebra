import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
// A plain .mjs script, imported for its pure functions rather than copied into
// TypeScript — a copy is what makes a guard test something other than the thing
// that ships. It resolves without a directive, so there is none: an unnecessary
// `@ts-expect-error` is itself a type error here, which is the compiler making
// the same point this file makes about guards that assert nothing.
import {
  ceilingKeys,
  claimRay,
  classify,
  credentialsFor,
  duplicateMatches,
  FETCH_RETRY_AFTER_MS,
  fetchTwice,
  knownGap,
  MATRIX_ROLES,
  markFor,
  matrixFindings,
  outcomeOf,
  readRouteMatrix,
  roleNamedBy,
  routesUnder,
  EXPORT_DIR,
  ROUTE_QUERY,
  anonRefused,
  exportLinksIn,
  SIGN_IN_ATTEMPTS,
  tally,
  WARM_UP_WINDOW_MS,
  warmUp,
} from '../scripts/sweep.mjs'

// §6.8, owner's ruling 2026-10-12 (closing GAPS 24): the sweep measures the
// application, not Neon waking up. One direct SELECT 1 and one GET /login
// answered 200, BEFORE the id-resolving connection that would otherwise be
// the wake-up nobody measured; both wall times go in the verdict file.
describe('the warm-up', () => {
  it('runs before the ids are resolved, and its record reaches the verdict file', () => {
    const script = readFileSync('scripts/sweep.mjs', 'utf8')
    expect(script).toMatch(
      /const coldStart = await warmUp\(pool, BASE\)[\s\S]*?await resolveIds\(pool\)/,
    )
    expect(script).toMatch(/coldStart,\s*signIns,\s*serverErrors,/)
    expect(WARM_UP_WINDOW_MS).toBe(120_000)
  })

  it('records both wall times and the status it stopped on', async () => {
    const pool = { query: async () => ({ rows: [{ '?column?': 1 }] }) }
    const fetchImpl = async () =>
      new Response('ok', { status: 200 }) as unknown as Response
    const cold = await warmUp(pool, 'https://zebra-dev.example.workers.dev', {
      fetchImpl,
    })
    expect(cold.loginStatus).toBe(200)
    expect(cold.directMs).toBeGreaterThanOrEqual(0)
    expect(cold.loginMs).toBeGreaterThanOrEqual(0)
    expect(typeof cold.at).toBe('string')
  })
})

// §6.10, corrected 2026-10-23: the binding's string cannot name the origin
// role or say whether caching is off; the config Cloudflare holds can. The
// verdict and the id lookup live in scripts/hyperdrive-config.mjs (tested in
// tests/hyperdrive-config.test.ts) because the deploy reads the same answer;
// what is held here is that the sweep asks for dev's, before the warm-up,
// and refuses to start on the wrong one.
describe('the Hyperdrive read-back', () => {
  it('runs before the warm-up, for dev, and refuses the sweep on a bad answer', () => {
    const script = readFileSync('scripts/sweep.mjs', 'utf8')
    expect(script).toMatch(
      /const hyperdrive = readBackHyperdrive\('dev'\)[\s\S]*?if \(hyperdrive && !hyperdrive\.ok\) \{[\s\S]*?process\.exit\(1\)[\s\S]*?const coldStart = await warmUp\(pool, BASE\)/,
    )
    expect(script).not.toMatch(
      /function hyperdriveReadBack|function hyperdriveVerdict/,
    )
  })
})

// GAPS 26's first three sweeps recorded no GET at all and a browser POST
// duration on 2 of 21: the context closed the moment the URL changed, before
// the redirect target finished, and a 303 has no `responseEnd`. Both fixes
// are pinned here, because a sweep that silently measures nothing is the
// failure this whole instrument exists to prevent.
describe('the two-request capture', () => {
  const script = readFileSync('scripts/sweep.mjs', 'utf8')

  it('waits for the redirect target to load before the context closes', () => {
    expect(script).toMatch(
      /row\.outcome = 'ok'[\s\S]*?waitForLoadState\('load', \{ timeout: 60_000 \}\)[\s\S]*?signIns\.push\(row\)/,
    )
  })

  it('measures the render on its own GET, by that GET’s ray, with no window', () => {
    // §6.10, owner's ruling 2026-10-23: nothing written during the render
    // inside the sign-in POST reaches the tail, so after each sign-in the
    // sweep GETs /dashboard with the new session and reads that invocation.
    expect(script).toMatch(
      /if \(found\) row\.renderGet = await timedGet\('\/dashboard', found\)/,
    )
    // By the GET's ray and nothing else — then claimed once (2026-11-10).
    expect(script).toMatch(
      /const found = row\.renderGet\?\.ray \? tail\.lookup\(row\.renderGet\.ray\) : null/,
    )
    expect(script).not.toMatch(/renderFrom|renderTo|isRedirectRender/)
    // GAPS 37, owner's ruling (a): the GET's record keeps the invocation's
    // trimmed logs, so the `pg.connect` lines the render wrote are read
    // beside its cpuTime.
    expect(script).toMatch(
      /timings: lines,[\s\S]*?logs: render\?\.logs \?\? \[\],/,
    )
  })

  it('two sign-ins matched to one invocation is a problem, by name', () => {
    const rows = [
      { role: 'owner', attempt: 1, matchedRays: ['a1'] },
      { role: 'admin', attempt: 1, matchedRays: ['b2'] },
      { role: 'manager', attempt: 1, matchedRays: ['a1'] },
    ]
    const shared = duplicateMatches(rows)
    expect([...shared.keys()]).toEqual(['a1'])
    expect(shared.get('a1')!.map((row: { role: string }) => row.role)).toEqual([
      'owner',
      'manager',
    ])
    expect(duplicateMatches(rows.slice(0, 2)).size).toBe(0)
    expect(script).toMatch(
      /const shared = duplicateMatches\(signIns\)[\s\S]*?sums\.problems \+= shared\.size/,
    )
  })

  // §6.8, owner's brief 2026-11-10: the nightlies of 11-08 and 11-09 were
  // both NOT OK on `SHARED MATCH … accounting#1, driver#1`. A ray is now
  // claimed once; the second claimant is recorded and named, never measured.
  it('a ray is claimed once: the first sign-in keeps it, a later one is refused', () => {
    const claims = new Map<string, string>()
    expect(claimRay(claims, 'a57f384c3b6f5086-ORD', 'accounting#1')).toBe(true)
    // The same invocation, its colo suffix or not, is one ray.
    expect(claimRay(claims, 'a57f384c3b6f5086', 'driver#1')).toBe(false)
    expect(claims.get('a57f384c3b6f5086')).toBe('accounting#1')
    // The holder may claim its own ray again; another ray is free.
    expect(claimRay(claims, 'a57f384c3b6f5086-ORD', 'accounting#1')).toBe(true)
    expect(claimRay(claims, 'b1', 'driver#1')).toBe(true)
    // No ray is no claim.
    expect(claimRay(claims, null, 'driver#1')).toBe(false)
    expect(claimRay(claims, '', 'driver#1')).toBe(false)
    expect(claims.size).toBe(2)
  })

  it('the matcher claims every invocation it reads — the POST, the window, the render', () => {
    // One `claims` map per attachment, before the loop over sign-ins.
    expect(script).toMatch(
      /const claims = new Map\(\)\n\s+for \(const row of signIns\) \{\n\s+const claimant = `\$\{row\.role\}#\$\{row\.attempt\}`/,
    )
    expect(script).toMatch(
      /const events = candidates\.filter\(\(event\) =>\s*claim\(event, byRay \? 'sign-in POST' : 'sign-in POST in the window'\),?\s*\)/,
    )
    expect(script).toMatch(
      /const render = found && claim\(found, 'dashboard GET'\) \? found : null/,
    )
    // What a refused claimant records, word for word.
    expect(script).toContain(
      '`${what}: ray ${ray} already claimed by ${claims.get(ray)}`',
    )
  })

  // §6.10, amended 2026-11-12: the first deploy sweep's artifact read the
  // cause of the two nights' shared match — the dispatcher's own POST had no
  // tail event, the window handed it accounting's invocation, and that
  // invocation's own timing line said `role: ACCOUNTING`.
  it('the window serves a stalled sign-in only; a completed one with no event gets no neighbour', () => {
    expect(script).toMatch(
      /const seen = byRay\s*\?\s*\[byRay\]\s*:\s*row\.ray\s*\?\s*\[\]\s*:\s*tail\s*\.all\(\)/,
    )
    expect(script).toContain("'no tail event for this ray within 30 s'")
  })

  it('an invocation that names another role is refused by name, on either path', () => {
    const timing = (role: string | null) => ({
      logs: [
        {
          level: 'log',
          message: JSON.stringify({
            event: 'signin.timing',
            outcome: 'ok',
            role,
          }),
        },
      ],
    })
    expect(roleNamedBy(timing('ACCOUNTING'))).toBe('ACCOUNTING')
    expect(roleNamedBy(timing('accounting'))).toBe('ACCOUNTING')
    // A failed sign-in names nobody, and so does an invocation with no line.
    expect(roleNamedBy(timing(null))).toBeNull()
    expect(roleNamedBy({ logs: [] })).toBeNull()
    expect(roleNamedBy(undefined)).toBeNull()
    // The matcher asks before it claims, and records the mismatch in words.
    expect(script).toMatch(
      /const named = roleNamedBy\(event\)\s*\n\s*if \(named === null \|\| named === own\) return true/,
    )
    expect(script).toContain(
      '`${what}: ray ${rayOf(event)} names ${named}, not ${own}`',
    )
    expect(script).toContain("'every invocation seen names another role'")
  })

  it('a second claimant is said by name in the verdict and is a problem', () => {
    expect(script).toMatch(
      /const unmatched = signIns\.filter\(\(row\) => \(row\.unmatched \?\? \[\]\)\.length > 0\)[\s\S]*?console\.log\(`   UNMATCHED \$\{row\.role\}#\$\{row\.attempt\}: \$\{line\}`\)[\s\S]*?sums\.problems \+= unmatched\.length/,
    )
  })

  it('falls back to responseStart for a redirect, and says which it read', () => {
    expect(script).toMatch(
      /timing\.responseEnd >= 0\s*\?\s*Math\.round\(timing\.responseEnd\)\s*:\s*timing\.responseStart >= 0\s*\?\s*Math\.round\(timing\.responseStart\)/,
    )
    expect(script).toContain('row.postMsKind = msKind')
    expect(script).toContain('getMsKind: msKind')
  })
})

// Owner's brief, 2026-10-11: a stalled sign-in names its role and is retried
// once — once, because a sweep that retried until it got in would sweep a dev
// that cannot sign anybody in.
describe('a stalled sign-in', () => {
  it('is retried once and no more', () => {
    expect(SIGN_IN_ATTEMPTS).toBe(2)
  })

  it('names the role in both messages, and the last one is NOT OK', () => {
    const script = readFileSync('scripts/sweep.mjs', 'utf8')
    expect(script).toContain(
      '`${label} SIGN-IN STALLED, ${attempt} of ${SIGN_IN_ATTEMPTS} attempts: ${reason}. NOT OK.`',
    )
    expect(script).toContain(
      '`${label} sign-in stalled (attempt ${attempt} of ${SIGN_IN_ATTEMPTS}): ${reason} — retrying once.`',
    )
  })
})

// ---------------------------------------------------------------------------
// THE SWEEP'S ARITHMETIC, WITHOUT A WORKER.
//
// `npm run sweep` needs a deployed worker and a session, so it cannot run in
// `npm run check`. What CAN run here is the part that decides OK from NOT OK —
// and that is the part whose failure would be invisible, because a sweep that
// quietly classified a 500 as fine would print a clean verdict forever.
//
// THE LIST OF ROUTES IS THE OTHER HALF. It is derived from the filesystem
// precisely so that a new page cannot escape it; a test that hard-coded the
// expected routes would have to be edited every time a page is added, which is
// the same hand-maintained list this script exists to replace. So these assert
// the DERIVATION RULES instead: groups contribute nothing, every `page.tsx` is
// present, and nothing else is.
// ---------------------------------------------------------------------------

const ROUTES: string[] = routesUnder('src/app')

describe('the routes come from the filesystem', () => {
  it('finds one route per page.tsx and per export route handler, and no more', () => {
    // Counted from the artefact with a different method than the script uses:
    // a recursive glob over the same tree. Two readings of the same directory.
    const pages = globPages('src/app')
    const exports = globExportRoutes('src/app')
    // Six since the Dushanbe office's three CSVs (§6.12, v11.68); five since
    // the rework dropped Staff pay's (v11.72); six again with Funding's
    // (v11.73 — the Summary's moved to /office/export, still one); four
    // since v11.77's one page: Expenses' and Funding's out, /office/export
    // the Cash book's.
    expect(exports.length).toBe(4)
    expect(ROUTES.length).toBe(pages.length + exports.length)
  })

  it('includes the export routes, which the sweep fetched none of until 2026-11-16', () => {
    // Owner's report: Export CSV linked to /accounting/export for seven weeks
    // after the handler moved to /exports, and no instrument fetched either.
    for (const route of ['/exports', '/loads/export', '/trucks/export'])
      expect(ROUTES).toContain(route)
    // Only export handlers — not every route.ts (the API routes are not pages).
    expect(ROUTES.some((route) => route.startsWith('/api/'))).toBe(false)
    expect(EXPORT_DIR.test('export')).toBe(true)
    expect(EXPORT_DIR.test('exporter')).toBe(false)
  })

  it('strips route groups, which is the rule a hand-written list gets wrong', () => {
    // `src/app/(app)/loads/page.tsx` serves `/loads`, not `/(app)/loads`.
    expect(ROUTES.some((route) => route.includes('('))).toBe(false)
    expect(ROUTES).toContain('/loads')
    expect(ROUTES).toContain('/login')
  })

  it('keeps dynamic segments as segments, so they can be resolved', () => {
    expect(ROUTES).toContain('/loads/[id]')
    expect(ROUTES).toContain('/reset-password/[token]')
  })

  it('and includes the three screens that were returning 500', () => {
    // THE WHOLE REASON THIS SCRIPT EXISTS. Not a tautology: `/payroll/batches`
    // is the one no instrument covered, and the live check's six-route list
    // still does not name it.
    expect(ROUTES).toContain('/trucks')
    expect(ROUTES).toContain('/loads')
    expect(ROUTES).toContain('/payroll/batches')
  })
})

describe('the export routes and links (owner’s report 2026-11-16)', () => {
  it('asks /exports for the payments grid, the page its row mirrors', () => {
    expect(ROUTE_QUERY.get('/exports')).toBe('grid=payments.payments')
  })

  it('a route handler’s 401 refuses a stranger as a page’s redirect does', () => {
    expect(anonRefused(303)).toBe(true)
    expect(anonRefused(307)).toBe(true)
    expect(anonRefused(401)).toBe(true)
    expect(anonRefused(200)).toBe(false)
    expect(anonRefused(403)).toBe(false)
    expect(anonRefused(404)).toBe(false)
  })

  it('finds every export link a page renders, and nothing else', () => {
    const html =
      '<a href="/accounting/export?grid=payments.payments&amp;period=7d">Export CSV</a>' +
      '<a href="/loads/export?status=open">Export</a>' +
      '<a href="/exports?grid=payments.payments">x</a>' +
      '<a href="/exports?grid=payments.payments">again</a>' +
      '<a href="/accounting/payments?tab=unapplied">Unapplied</a>' +
      '<a href="/drivers/exporter">not an export segment</a>'
    expect(exportLinksIn(html)).toEqual([
      '/accounting/export?grid=payments.payments&period=7d',
      '/loads/export?status=open',
      '/exports?grid=payments.payments',
    ])
  })
})

describe('what a response means', () => {
  it('a 5xx is a server error', () => {
    expect(classify(500, '')).toBe('SERVER ERROR')
    expect(classify(503, '')).toBe('SERVER ERROR')
  })

  it('and so is a 200 that rendered the error boundary', () => {
    // THE CASE A STATUS LINE CANNOT SEE. Next can answer 200 with
    // `src/app/error.tsx` in the body.
    expect(classify(200, '<h1>Something went wrong on our side</h1>')).toBe(
      'ERROR BOUNDARY',
    )
  })

  it('the words it looks for are the words that page actually renders', () => {
    // A REWORDED ERROR PAGE WOULD TURN THE CHECK ABOVE OFF SILENTLY, and the
    // sweep would then report every broken screen as healthy — the one failure
    // mode that is worse than no sweep.
    const page = readFileSync('src/app/error.tsx', 'utf8')
    expect(page).toContain('Something went wrong on our side')
    expect(readFileSync('scripts/sweep.mjs', 'utf8')).toContain(
      'Something went wrong on our side',
    )
  })

  it('a redirect is neither a fault nor a render', () => {
    expect(classify(307, '')).toBe('redirect')
  })

  it('and its row is not labelled FAIL', () => {
    // The 2026-10-10 sweep printed two FAIL rows above "0 PROBLEMS".
    expect(markFor(classify(307, ''))).toBe('redir')
    expect(markFor(classify(200, ''))).toBe('ok   ')
    expect(markFor(classify(500, ''))).toBe('FAIL ')
    expect(markFor(classify(404, ''))).toBe('FAIL ')
  })

  it('and a 4xx says which', () => {
    expect(classify(404, '')).toBe('CLIENT ERROR 404')
  })
})

describe('the verdict', () => {
  const ok = { route: '/a', verdict: 'ok' }

  it("the owner's pass honours the table: a 404 where the row refuses the owner is not a problem", () => {
    // §6.8, 2026-11-12. The four portal rows refuse the owner; the first
    // deploy sweep after them was NOT OK on four `CLIENT ERROR 404`s that
    // were the table's own answer.
    const matrix = new Map([
      ['/portal', { owner: 'refuse', driver: 'reach', note: '' }],
      ['/loads', { owner: 'reach', driver: 'refuse', note: '' }],
    ])
    const sums = tally({
      authed: [ok, { route: '/portal', verdict: 'CLIENT ERROR 404' }],
      anon: [],
      unresolved: [],
      matrix,
    })
    expect(sums.problems).toBe(0)
    expect(sums.refusedByTable.map((row) => row.route)).toEqual(['/portal'])
    // NEITHER RENDERED NOR A PROBLEM — the arithmetic that keeps "rendered"
    // honest about what was looked at.
    expect(sums.rendered).toBe(1)
    expect(sums.clientErrors).toEqual([])

    // AND A 404 WHERE THE TABLE SAYS REACH IS THE FAULT IT ALWAYS WAS.
    const fault = tally({
      authed: [ok, { route: '/loads', verdict: 'CLIENT ERROR 404' }],
      anon: [],
      unresolved: [],
      matrix,
    })
    expect(fault.problems).toBe(1)
    expect(fault.clientErrors.map((row) => row.route)).toEqual(['/loads'])

    // WITHOUT A TABLE, EVERY 4xx IS A FAULT, as before.
    expect(
      tally({
        authed: [{ route: '/portal', verdict: 'CLIENT ERROR 404' }],
        anon: [],
        unresolved: [],
      }).problems,
    ).toBe(1)
    // The row's mark says so too.
    expect(markFor('CLIENT ERROR 404', true)).toBe('refus')
    expect(markFor('CLIENT ERROR 404', false)).toBe('FAIL ')
    expect(markFor('ok', true)).toBe('ok   ')
  })

  it('is clean when every page rendered and every stranger was refused', () => {
    const sums = tally({
      authed: [ok, { route: '/b', verdict: 'ok' }],
      anon: [
        { route: '/a', refused: true },
        { route: '/b', refused: true },
      ],
      unresolved: [],
    })
    expect(sums.problems).toBe(0)
    expect(sums.rendered).toBe(2)
  })

  it('counts a server error', () => {
    const sums = tally({
      authed: [ok, { route: '/b', verdict: 'SERVER ERROR' }],
      anon: [],
      unresolved: [],
    })
    expect(sums.problems).toBe(1)
    // AND IT IS NOT COUNTED AS RENDERED, which is the arithmetic that made the
    // first draft print "55 answered" beside "0 problems".
    expect(sums.rendered).toBe(1)
  })

  // ── THE MEMORY CEILING IS NAMED, NOT COUNTED (§6.8 v10.94; GAPS 44) ────
  // Owner's ruling 2026-11-13. The condition is the worker's own account of
  // the ray; `ceilingKeys` turns the recorded server errors into the set
  // `tally` exempts on. Four shapes, each the one the rule could get wrong.

  it('a 5xx whose worker account names the ceiling is named, not counted — owner pass and matrix half alike', () => {
    const recorded = [
      {
        role: 'owner',
        route: '/b',
        worker: {
          exceptions: [
            {
              name: 'Error',
              message: 'Dynamic import exceeded memory limits.',
            },
          ],
          logs: [],
        },
      },
      {
        role: 'accounting',
        route: '/b',
        worker: {
          exceptions: [],
          logs: [{ level: 'error', message: 'Worker exceeded memory limit.' }],
        },
      },
    ]
    const ceiling = ceilingKeys(recorded)
    expect([...ceiling]).toEqual(['owner|/b', 'accounting|/b'])
    const matrix = new Map([
      ['/b', { owner: 'reach', accounting: 'reach', note: '' }],
    ])
    const findings = matrixFindings(
      [
        { route: '/b', role: 'owner', status: 500, verdict: 'SERVER ERROR' },
        {
          route: '/b',
          role: 'accounting',
          status: 500,
          verdict: 'SERVER ERROR',
        },
      ],
      matrix,
    )
    const sums = tally({
      authed: [ok, { route: '/b', verdict: 'SERVER ERROR' }],
      anon: [],
      unresolved: [],
      findings,
      matrix,
      ceiling,
    })
    expect(sums.problems).toBe(0)
    expect(sums.errors).toEqual([])
    expect(sums.ceilingErrors.map((row) => row.route)).toEqual(['/b'])
    expect(sums.ceilingFindings.map((row) => row.role)).toEqual(['accounting'])
    expect(sums.fresh).toEqual([])
    // NAMED, NOT RENDERED: the arithmetic that keeps "rendered" honest.
    expect(sums.rendered).toBe(1)
  })

  it('a 5xx with NO worker account still counts — unreadable is not clean', () => {
    const ceiling = ceilingKeys([
      { role: 'owner', route: '/b', worker: null },
      {
        role: 'owner',
        route: '/c',
        workerNote: 'no tail event for this ray within 30 s',
      },
    ])
    expect(ceiling.size).toBe(0)
    const sums = tally({
      authed: [ok, { route: '/b', verdict: 'SERVER ERROR' }],
      anon: [],
      unresolved: [],
      ceiling,
    })
    expect(sums.problems).toBe(1)
  })

  it('any other exception still counts', () => {
    const ceiling = ceilingKeys([
      {
        role: 'owner',
        route: '/b',
        worker: {
          exceptions: [{ name: 'TypeError', message: 'x is not a function' }],
          logs: [{ level: 'error', message: 'a memory of something else' }],
        },
      },
    ])
    expect(ceiling.size).toBe(0)
    expect(
      tally({
        authed: [ok, { route: '/b', verdict: 'SERVER ERROR' }],
        anon: [],
        unresolved: [],
        ceiling,
      }).problems,
    ).toBe(1)
  })

  it("the exemption is per role and route: another role's 5xx on the same route is not covered by the owner's", () => {
    const ceiling = ceilingKeys([
      {
        role: 'owner',
        route: '/b',
        worker: {
          exceptions: [
            {
              name: 'Error',
              message: 'Dynamic import exceeded memory limits.',
            },
          ],
          logs: [],
        },
      },
    ])
    const matrix = new Map([
      ['/b', { owner: 'reach', driver: 'reach', note: '' }],
    ])
    const findings = matrixFindings(
      [{ route: '/b', role: 'driver', status: 500, verdict: 'SERVER ERROR' }],
      matrix,
    )
    const sums = tally({
      authed: [ok, { route: '/b', verdict: 'SERVER ERROR' }],
      anon: [],
      unresolved: [],
      findings,
      matrix,
      ceiling,
    })
    expect(sums.ceilingErrors.length).toBe(1)
    expect(sums.fresh.map((row) => row.role)).toEqual(['driver'])
    expect(sums.problems).toBe(1)
  })

  it('counts a page a stranger could read', () => {
    const sums = tally({
      authed: [ok],
      anon: [{ route: '/secret', refused: false }],
      unresolved: [],
    })
    expect(sums.problems).toBe(1)
  })

  it('counts a page that was never fetched at all', () => {
    // "WE DID NOT LOOK" IS NOT "WE LOOKED AND IT WAS FINE". A dynamic route with
    // no row behind it is the common case, and the temptation is to treat it as
    // a pass because nothing failed.
    const sums = tally({
      authed: [ok],
      anon: [{ route: '/a', refused: true }],
      unresolved: ['/claims/[id] (no Claim row in this organization)'],
    })
    expect(sums.problems).toBe(1)
  })

  it('and does not count a redirect', () => {
    const sums = tally({
      authed: [ok, { route: '/login', verdict: 'redirect' }],
      anon: [],
      unresolved: [],
    })
    expect(sums.problems).toBe(0)
    expect(sums.redirects.length).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// THE ROUTE MATRIX (TMS-DESIGN-SYSTEM.md §6.8, 2026-10-10).
//
// The sweep reads the table out of the design system, so these read it the same
// way and hold it to the filesystem: every protected page has exactly one row,
// and every row is a page. A new page with no decision about who may open it
// fails here by name, before any sweep runs.
// ---------------------------------------------------------------------------

const PUBLIC = new Set(['/login', '/reset-password', '/reset-password/[token]'])
const MATRIX = readRouteMatrix(readFileSync('TMS-DESIGN-SYSTEM.md', 'utf8'))

describe('the route matrix covers every protected page, and only those', () => {
  const protectedRoutes = ROUTES.filter((route) => !PUBLIC.has(route))

  it('reads the rows out of the design system', () => {
    expect(MATRIX.size).toBe(protectedRoutes.length)
    // 54 at §6.8's writing; 55 since §6.9's testing summary (2026-10-11); 59
    // since the driver portal's four pages (Phase 7 step 2, 2026-11-12); 62
    // since the three export routes (v11.12, 2026-11-16); 63 since Edit load,
    // `/loads/[id]/edit` (v11.60, 2026-11-26); 69 since the Dushanbe
    // office's three pages and three CSVs (§6.12, v11.68); 71 since its rework
    // (v11.72): Staff pay and its CSV out, Employees, an employee, Advances
    // and Pay in; 73 since Overview and the cash fund (v11.73): Summary and
    // its CSV out, `/office`, `/office/export`, Funding and its CSV in; 66
    // since the one page (v11.77): Expenses and its CSV, Advances, Pay,
    // Funding and its CSV and the employee list out. A pinned number so a
    // page cannot appear or vanish without this line moving.
    expect(protectedRoutes.length).toBe(66)
  })

  it.each(ROUTES.filter((route) => !PUBLIC.has(route)))(
    '%s has a row',
    (route) => {
      expect(MATRIX.has(route)).toBe(true)
    },
  )

  it('and names no page that does not exist', () => {
    expect(
      [...MATRIX.keys()].filter((route) => !ROUTES.includes(route)),
    ).toEqual([])
  })

  it('speaks only the three words, in every role column', () => {
    expect(MATRIX_ROLES).toEqual([
      'owner',
      'admin',
      'manager',
      'dispatcher',
      'accounting',
      'driver',
    ])
    for (const [route, row] of MATRIX) {
      for (const role of MATRIX_ROLES) {
        expect(['reach', 'refuse', 'redirect'], `${route} ${role}`).toContain(
          (row as Record<string, string>)[role],
        )
      }
    }
  })

  it('reads columns by header, so a reordered table cannot swap two roles', () => {
    // THE FAILURE THIS GUARDS: the table grew from two columns to six, and a
    // positional parser read the admin column as the dispatcher's.
    const table = [
      '<!-- route-matrix:start -->',
      '| Route | Driver | Owner | Note | Admin | Manager | Dispatcher | Accounting |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
      '| `/x` | refuse | reach | n | reach | reach | refuse | reach |',
      '<!-- route-matrix:end -->',
    ].join('\n')
    const row = readRouteMatrix(table).get('/x') as Record<string, string>
    expect(row.driver).toBe('refuse')
    expect(row.owner).toBe('reach')
    expect(row.dispatcher).toBe('refuse')
    expect(row.note).toBe('n')
    expect(() =>
      readRouteMatrix(table.replace('| Dispatcher ', '| Nobody ')),
    ).toThrow(/dispatcher/)
  })

  it('a driver reaches nothing org-wide: their own account and the portal', () => {
    // The owner's words, 2026-10-10: every office page is org-wide. Since
    // Phase 7 step 2 (2026-11-12) the driver's own surface is the portal —
    // four pages, each reading the driver's own rows and nothing else — and
    // the five office roles are refused there in turn.
    const reached = [...MATRIX]
      .filter(([, row]) => (row as Record<string, string>).driver === 'reach')
      .map(([route]) => route)
      .sort()
    expect(reached).toEqual([
      '/account',
      '/portal',
      '/portal/documents',
      '/portal/loads',
      '/portal/settlements',
    ])
    for (const route of reached.filter((r) => r.startsWith('/portal'))) {
      const row = MATRIX.get(route) as Record<string, string>
      for (const role of [
        'owner',
        'admin',
        'manager',
        'dispatcher',
        'accounting',
      ]) {
        expect(row[role], `${route} ${role}`).toBe('refuse')
      }
    }
  })

  it('credentials come from SEED_CHECK_<ROLE>_EMAIL / _PASSWORD (v11.65)', () => {
    expect(
      credentialsFor('accounting', {
        SEED_CHECK_ACCOUNTING_EMAIL: 'check-accounting@checks.zebra.test',
        SEED_CHECK_ACCOUNTING_PASSWORD: 'p',
      }),
    ).toMatchObject({
      ok: true,
      email: 'check-accounting@checks.zebra.test',
      password: 'p',
    })
  })

  it('never signs in as a person: the owner column refuses SEED_OWNER_* and any address off the check domain', () => {
    // The 2026-12-02 failure: the owner column read SEED_OWNER_*, the owner
    // reset a forgotten password, and every CI sweep failed at sign-in.
    const owner = credentialsFor('owner', {
      SEED_OWNER_EMAIL: 'owner@example.com',
      SEED_OWNER_PASSWORD: 'p',
    })
    expect(owner.ok).toBe(false)
    const person = credentialsFor('owner', {
      SEED_CHECK_OWNER_EMAIL: 'owner@example.com',
      SEED_CHECK_OWNER_PASSWORD: 'p',
    })
    expect(person.ok).toBe(false)
    expect(person.reason).toMatch(/not a check account/)
  })

  it('refuses without markers rather than checking an empty matrix', () => {
    expect(() => readRouteMatrix('# no table here')).toThrow(/markers/)
  })
})

describe('a disagreement with the matrix', () => {
  const matrix = new Map([
    [
      '/payroll/batches',
      { owner: 'reach', dispatcher: 'refuse', note: 'Payroll' },
    ],
    [
      '/safety/random',
      { owner: 'reach', dispatcher: 'refuse', note: 'GAPS 12' },
    ],
  ])

  it('maps a verdict to the matrix words', () => {
    expect(outcomeOf('ok')).toBe('reach')
    expect(outcomeOf('CLIENT ERROR 404')).toBe('refuse')
    expect(outcomeOf('redirect')).toBe('redirect')
    expect(outcomeOf('SERVER ERROR')).toBe('error')
    expect(knownGap('flagged — GAPS 12')).toBe('GAPS 12')
    expect(knownGap('Payroll')).toBeNull()
  })

  it('is NEW and fails the sweep unless the row names a GAPS row', () => {
    const findings = matrixFindings(
      [
        // A dispatcher who can open payroll: the failure this exists for.
        {
          route: '/payroll/batches',
          role: 'dispatcher',
          status: 200,
          verdict: 'ok',
        },
        // Known: the row says which GAPS row carries it.
        {
          route: '/safety/random',
          role: 'dispatcher',
          status: 200,
          verdict: 'ok',
        },
        // Agreeing rows are not findings.
        {
          route: '/payroll/batches',
          role: 'owner',
          status: 200,
          verdict: 'ok',
        },
      ],
      matrix,
    )
    expect(findings).toHaveLength(2)
    const sums = tally({ authed: [], anon: [], unresolved: [], findings })
    expect(sums.fresh.map((row) => row.route)).toEqual(['/payroll/batches'])
    expect(sums.known.map((row) => row.route)).toEqual(['/safety/random'])
    expect(sums.problems).toBe(1)
  })

  it('but a server error is never known, whatever the row says', () => {
    const findings = matrixFindings(
      [
        {
          route: '/safety/random',
          role: 'dispatcher',
          status: 500,
          verdict: 'SERVER ERROR',
        },
      ],
      matrix,
    )
    const sums = tally({ authed: [], anon: [], unresolved: [], findings })
    expect(sums.known).toEqual([])
    expect(sums.problems).toBe(1)
  })

  it('and a page with no row is a finding too', () => {
    const findings = matrixFindings(
      [{ route: '/new-page', role: 'dispatcher', status: 200, verdict: 'ok' }],
      matrix,
    )
    expect(findings[0]?.expected).toBe('(no row)')
    expect(
      tally({ authed: [], anon: [], unresolved: [], findings }).problems,
    ).toBe(1)
  })
})

// ── A FETCH THAT THROWS IS A FINDING, NOT A CRASH (nightly, 2026-10-27) ─────
// The second nightly run by hand after GAPS 27 died on page nine with
// `TypeError: fetch failed` (ECONNRESET) thrown through sweep(): 49 pages
// unswept, nothing recorded. These hold the shape that replaces it.
describe('a fetch that throws', () => {
  const answer = { status: 200, body: 'ok', to: null, ray: 'r1' }
  const reset = () =>
    Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('read ECONNRESET'), {
        code: 'ECONNRESET',
      }),
    })

  it('is tried once more after a short wait, and the second answer is the answer', async () => {
    let calls = 0
    const waited: number[] = []
    const got = await fetchTwice(
      async () => {
        calls += 1
        if (calls === 1) throw reset()
        return answer
      },
      async (ms) => {
        waited.push(ms)
      },
    )
    expect(got).toEqual(answer)
    expect(calls).toBe(2)
    expect(waited).toEqual([FETCH_RETRY_AFTER_MS])
    expect(FETCH_RETRY_AFTER_MS).toBe(1_500)
  })

  it('after two throws is an UNREACHABLE answer — never a throw', async () => {
    const got = await fetchTwice(
      async () => {
        throw reset()
      },
      async () => {},
    )
    expect(got.status).toBe(0)
    expect(got.ray).toBeNull()
    // The union narrows on the field itself: an answer has no `unreachable`.
    expect('unreachable' in got && got.unreachable).toMatch(
      /^ECONNRESET \(twice/,
    )
    expect(classify(got.status, got.body)).toBe('UNREACHABLE')
    expect(markFor('UNREACHABLE')).toBe('FAIL ')
  })

  it('and the tally counts it as a problem, not as a page rendered', () => {
    const sums = tally({
      authed: [
        { route: '/a', status: 200, verdict: 'ok' },
        { route: '/b', status: 0, verdict: 'UNREACHABLE' },
      ],
      anon: [],
      unresolved: [],
    })
    expect(sums.unreachable).toHaveLength(1)
    expect(sums.rendered).toBe(1)
    expect(sums.problems).toBe(1)
  })

  it('does not retry an answer — only a throw', async () => {
    let calls = 0
    const got = await fetchTwice(
      async () => {
        calls += 1
        return { ...answer, status: 500, body: 'boom' }
      },
      async () => {},
    )
    expect(got.status).toBe(500)
    expect(calls).toBe(1)
  })

  it('is what the sweep’s get() goes through', () => {
    const script = readFileSync('scripts/sweep.mjs', 'utf8')
    expect(script).toMatch(
      /const get = async \(path, headers\) =>\s*fetchTwice\(async \(\) => \{\s*const response = await fetch\(/,
    )
  })
})

/** A second reading of the same tree, so the count above is not self-confirming. */
function globExportRoutes(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(`${dir}/${entry.name}`)
      else if (
        entry.name === 'route.ts' &&
        ['export', 'exports'].includes(dir.split('/').at(-1) ?? '')
      )
        out.push(`${dir}/${entry.name}`)
    }
  }
  walk(root)
  return out
}

function globPages(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(`${dir}/${entry.name}`)
      else if (entry.name === 'page.tsx') out.push(`${dir}/${entry.name}`)
    }
  }
  walk(root)
  return out
}
