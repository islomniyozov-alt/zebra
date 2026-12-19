// ---------------------------------------------------------------------------
// EVERY PAGE, FETCHED, WITH AND WITHOUT A SESSION.
//
//   node -r dotenv/config scripts/sweep.mjs              # deployed dev
//   VERIFY_BASE=http://localhost:3000 node -r dotenv/config scripts/sweep.mjs
//
// ── WHY THIS EXISTS ───────────────────────────────────────────────────────
//
// On 2026-10-04 three screens were returning 500 in production and had been for
// weeks: `/trucks` for every organization, `/loads` for every carrier with more
// than one authority, and `/payroll/batches` for every user. Nothing in this
// repository was watching. `npm run check` was green throughout — it type-checks
// and unit-tests and never renders a page. `scripts/live-check.mjs` caught two of
// the three, because it happens to GET six app routes with a session; the third
// is on a screen its list does not name, and it was found by hand.
//
// A hand-written list of six routes is what let the third one live. So this
// enumerates from the FILESYSTEM — every `page.tsx` under `src/app` — and the
// only way to leave a page out of the sweep is to delete the page.
//
// ── IT ASKS TWO QUESTIONS OF EVERY PAGE ───────────────────────────────────
//
//   WITH A SESSION:    does it answer without a server error?
//   WITHOUT ONE:       does it refuse, rather than render?
//
// The second half is nearly free — a redirect costs no database work — and it
// covers the worse class: a screen that forgets to ask who is looking. The live
// check asks that of six routes; this asks it of all of them.
//
// ── A 200 IS NOT PROOF, SO THE BODY IS READ TOO ───────────────────────────
//
// Next can answer 200 while rendering an error boundary — `src/app/error.tsx` is
// exactly that page, and a sweep that trusted the status line would report a
// screen showing "Something went wrong" as healthy. Each body is checked for the
// boundary's own words.
//
// ── AND IT NEVER SKIPS SILENTLY ───────────────────────────────────────────
//
// A dynamic route needs a real id. An id that cannot be resolved is counted and
// named as UNRESOLVED, and UNRESOLVED makes the verdict NOT OK — because "we did
// not look" and "we looked and it was fine" are the two readings this whole file
// exists to keep apart.
// ---------------------------------------------------------------------------

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { describeReadBack, readBackHyperdrive } from './hyperdrive-config.mjs'
import { checkAccountFor } from './check-credentials.mjs'
import { measureShells, reportShells } from './shell-height.mjs'
import { measureListSearch, reportListSearch } from './list-search-position.mjs'
import { measureTracker, reportTracker } from './tracker-render.mjs'
import { chromium } from 'playwright'
import { neonConfig, Pool } from '@neondatabase/serverless'
import {
  rayKey,
  rayOf,
  isSignInPost,
  READY_WINDOW_MS,
  signInTimingOf,
  startTail,
  timingLinesOf,
  trimEvent,
  workerNameFor,
} from './worker-tail.mjs'

const BASE =
  process.env.VERIFY_BASE ?? 'https://zebra-dev.tajikcargollc.workers.dev'

neonConfig.webSocketConstructor ??= WebSocket
neonConfig.poolQueryViaFetch = false

/**
 * The words `src/app/error.tsx` renders. A 200 carrying these is a failure.
 *
 * READ OFF THAT FILE, not invented: `tests/sweep.test.ts` asserts the string is
 * still in it, because a reworded error page would otherwise turn this check off
 * silently and leave the sweep reporting every broken screen as healthy.
 */
const BOUNDARY_WORDS = ['Something went wrong on our side']

// ── THE ROUTES, FROM THE FILESYSTEM ────────────────────────────────────────

/**
 * The directory names of the CSV export route handlers (`exports/route.ts`,
 * `loads/export/route.ts`, `trucks/export/route.ts`). Owner's report
 * 2026-11-16: every grid's Export CSV linked to `/accounting/export`, a path
 * that had stopped existing on 2026-09-28 when the handler moved to
 * `/exports` — a 404 for seven weeks, because the sweep fetched pages only.
 */
export const EXPORT_DIR = /^exports?$/

/**
 * Every `page.tsx` under `src/app`, as the URL path it serves — and every
 * export route handler (`EXPORT_DIR`), so a CSV endpoint is held to §6.8 like
 * the page it belongs to.
 *
 * Route groups — `(app)`, `(auth)` — are organisational and contribute nothing
 * to the path, which is the one rule a hand-written list gets wrong first.
 */
export function routesUnder(root) {
  const found = []
  const walk = (dir, segments) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const grouped = /^\(.*\)$/.test(entry.name)
        walk(
          join(dir, entry.name),
          grouped ? segments : [...segments, entry.name],
        )
      } else if (
        entry.name === 'page.tsx' ||
        (entry.name === 'route.ts' && EXPORT_DIR.test(segments.at(-1) ?? ''))
      ) {
        found.push(`/${segments.join('/')}`)
      }
    }
  }
  walk(root, [])
  return [...new Set(found)].sort()
}

/**
 * The query a route needs before it answers anything but 400. `/exports`
 * serves every accounting and payroll grid by `grid`; the payments grid is
 * the one the owner's report was about, and its §6.8 row is the payments
 * page's.
 */
export const ROUTE_QUERY = new Map([['/exports', 'grid=payments.payments']])

/**
 * MORE THAN ONE ANSWER FROM ONE ROUTE: query strings fetched as the owner
 * beside the route's plain fetch, each its own row. The /drivers tabs bring
 * their own date column, and Terminated and Vacation answered 500 on dev while
 * the plain list rendered (safety team, 2026-11-17: "A table may show 9
 * columns at most; this one has 10") — a route the sweep fetched once could
 * not see it. The first is the report's own URL.
 */
export const ROUTE_VARIANTS = new Map([
  [
    '/drivers',
    [
      // The report's own URL — an OLD link since v11.38, which must still
      // open (as Inactive) — then the three tabs' replacements and a search.
      'per=500&dispatch=available&tab=terminated',
      'tab=inactive&per=500',
      'only=vacation&per=500',
      'tab=all&only=unassigned&q=a&per=500',
    ],
  ],
])

/**
 * Whether an anonymous answer is a refusal. A page redirects to `/login`; a
 * route handler answers 401 — both refuse, and anything else let a stranger in.
 */
export const anonRefused = (status) =>
  (status >= 300 && status < 400) || status === 401

/**
 * Every link to an export a rendered page carries, as paths: `href`s whose
 * path has an `export`/`exports` segment, `&amp;` undone. The sweep fetches
 * each one, so a link to a route that does not exist is a problem by name —
 * the check that would have caught `/accounting/export` on its first night.
 */
export function exportLinksIn(html) {
  const out = new Set()
  for (const match of String(html).matchAll(/href="(\/[^"]*)"/g)) {
    const href = match[1].replace(/&amp;/g, '&')
    const path = href.split('?')[0]
    if (path.split('/').some((segment) => EXPORT_DIR.test(segment)))
      out.add(href)
  }
  return [...out]
}

/** `[id]` and `[token]`, which need a real value before anything can be fetched. */
const isDynamic = (route) => /\[[^\]]+\]/.test(route)

// ── THE IDS, SCOPED TO THE OWNER'S OWN ORGANIZATION ────────────────────────
//
// THE SCOPE IS THE POINT. This connection is the branch owner, so RLS does not
// apply to it and an unscoped `limit 1` can hand back a row belonging to the
// isolation counterpart — whose page correctly 404s for the signed-in owner. A
// sweep that did that would report a working tenant boundary as a broken screen,
// and the obvious "fix" would be to weaken the boundary.
export const ID_SOURCES = [
  ['/brokers/[id]', 'Customer'],
  ['/companies/[id]', 'Company'],
  ['/drivers/[id]', 'Driver'],
  ['/invoices/[id]', 'Invoice'],
  ['/loads/[id]', 'Load'],
  ['/loads/[id]/edit', 'Load'],
  // Dushanbe office rework (v11.72). Dev's sample is "Sweep sample (dev)",
  // entered 2026-12-17 because dev's office book was empty.
  ['/office/employees/[id]', 'OfficeStaff'],
  ['/payments/[id]', 'Payment'],
  ['/safety/claims/[id]', 'Claim'],
  ['/safety/inspections/[id]', 'RoadsideInspection'],
  ['/settlements/[id]', 'Settlement'],
  ['/settlements/batches/[id]', 'SettlementBatch'],
  ['/trailers/[id]', 'Trailer'],
  ['/trucks/[id]', 'Truck'],
]

/**
 * A deliberately invalid reset token.
 *
 * NOT A REAL ONE, ON PURPOSE: a real token is single-use and spending it here
 * would break the next person's password reset. The page's job with a bad token
 * is to say so in words, which is a 200 — and a 500 here is the bug this sweep
 * is for.
 */
const BAD_TOKEN = 'sweep-not-a-real-token'

async function resolveIds(pool) {
  const resolved = new Map()
  const failed = []

  const { rows: who } = await pool.query(
    `select m."organizationId" from "Membership" m
       join "User" u on u.id = m."userId"
      where u.email = $1 limit 1`,
    [process.env.SEED_CHECK_OWNER_EMAIL],
  )
  const organizationId = who[0]?.organizationId
  if (!organizationId) {
    return {
      resolved,
      failed: ID_SOURCES.map(([route]) => `${route} (no owner org)`),
    }
  }

  for (const [route, model] of ID_SOURCES) {
    try {
      const { rows } = await pool.query(
        `select id from "${model}" where "organizationId" = $1 limit 1`,
        [organizationId],
      )
      if (rows[0]) resolved.set(route, rows[0].id)
      else failed.push(`${route} (no ${model} row in this organization)`)
    } catch (error) {
      failed.push(`${route} (${model}: ${String(error.message).slice(0, 60)})`)
    }
  }
  return { resolved, failed, organizationId }
}

// ── THE FETCHES ────────────────────────────────────────────────────────────

/**
 * What a response means. Four answers, and only two of them are faults.
 *
 * A REDIRECT IS NOT A FAULT AND NOT A PASS. `/loads/import` sends you to its
 * first tab and `/login` sends a signed-in owner to the dashboard; both are
 * correct, and neither is evidence that a page rendered. They are counted
 * separately rather than folded into either column, because the first draft of
 * this printed "55 answered, 2 did not" directly above "0 PROBLEMS" and made the
 * reader choose which line to believe.
 */
/**
 * The label at the start of a row, and it agrees with the verdict.
 *
 * A REDIRECT PRINTED AS "FAIL" until 2026-10-10: the label said FAIL for
 * anything that was not `ok`, while the classifier and the summary counted a
 * redirect as neither a fault nor a pass. The night's sweep printed two FAIL
 * rows directly above "0 PROBLEMS" — the exact contradiction the redirect
 * rule below was written to remove, surviving one line further down.
 */
export const markFor = (verdict, refusedByTable = false) =>
  verdict === 'ok'
    ? 'ok   '
    : verdict === 'redirect'
      ? 'redir'
      : refusedByTable && verdict.startsWith('CLIENT ERROR')
        ? 'refus'
        : 'FAIL '

export const classify = (status, body) => {
  // NO ANSWER AT ALL (status 0, from `fetchTwice` below): the runner could not
  // reach the worker twice. A problem with the link, recorded against the
  // route and role, never a pass — and never an abort of the whole sweep.
  if (status === 0) return 'UNREACHABLE'
  if (status >= 500) return 'SERVER ERROR'
  if (BOUNDARY_WORDS.some((words) => body.includes(words)))
    return 'ERROR BOUNDARY'
  if (status >= 400) return `CLIENT ERROR ${status}`
  if (status >= 300) return 'redirect'
  return 'ok'
}

// ── THE ROUTE MATRIX (TMS-DESIGN-SYSTEM.md §6.8, 2026-10-10) ──────────────

// ── A SERVER ERROR IS EVIDENCE (§6.8, owner's ruling 2026-10-11) ──────────

/** How much of a failing page's body goes into the record. */
export const BODY_BYTES = 2048

// ── A FETCH THAT THROWS IS A FINDING, NOT A CRASH (nightly, 2026-10-27) ─────
//
// The first nightly sweep run by hand after GAPS 27 closed died on its ninth
// page: `TypeError: fetch failed`, cause `read ECONNRESET`, from the runner
// to dev's worker, thrown straight through `sweep()` — 49 pages unswept, no
// verdict file, nothing recorded about the page it died on. One reset on a
// 400-request sweep is the link, not the page. So an attempt that throws is
// made once more after a short wait; if it throws again, the answer is a
// status-0 record that `classify` names UNREACHABLE and the sweep counts as a
// problem against that route and role, and goes on.

/** How long to wait before the second attempt. */
export const FETCH_RETRY_AFTER_MS = 1_500

/**
 * `attempt()` once, and once more after a throw; after two throws, the
 * unreachable answer with the error's code. Never throws itself.
 * @param {() => Promise<{status:number, body:string, to:string|null, ray:string|null}>} attempt
 * @param {(ms:number) => Promise<void>} [wait]
 */
export async function fetchTwice(
  attempt,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
) {
  try {
    return await attempt()
  } catch (first) {
    await wait(FETCH_RETRY_AFTER_MS)
    try {
      return await attempt()
    } catch (second) {
      const code =
        second?.cause?.code ?? second?.code ?? second?.message ?? String(second)
      return {
        status: 0,
        body: '',
        to: null,
        ray: null,
        unreachable: `${String(code)} (twice; first: ${first?.cause?.code ?? first?.message ?? first})`,
      }
    }
  }
}

/** The verdicts that are the server's failure, whatever the status line says. */
export const isServerError = (verdict) =>
  verdict === 'SERVER ERROR' || verdict === 'ERROR BOUNDARY'

// ── THE MEMORY CEILING IS NAMED, NOT COUNTED — UNTIL GAPS 44 READS CLEAN ──
//
// Owner's ruling, 2026-11-13 (§6.8 v10.94). Five deploy sweeps in a row on
// 2026-11-12/13 were NOT OK on `Dynamic import exceeded memory limits` —
// 21–28 of their 30–33 server errors — across four commits, three of them
// doc-only and one the revert of the day's only code change, while
// production's persisted logs held zero such outcomes for the week. A receipt
// red on a fault the commit did not cause vouches for nothing, so a 5xx whose
// WORKER ACCOUNT names the ceiling is printed by name and kept in the detail
// file, and not counted. The condition is the runtime's own word for its own
// ray: a 5xx with no tail event stays the fault it always was — "unreadable
// is not clean" — and so does any other exception.

/** The runtime's two wordings for the same ceiling, matched on the words they share. */
export const CEILING_WORDS = /exceeded memory limit/i

/** Whether a worker account (a trimmed tail event) names the memory ceiling. */
export const namesCeiling = (worker) =>
  Boolean(worker) &&
  [
    ...(worker.exceptions ?? []).map(
      (entry) => `${entry?.name ?? ''}: ${entry?.message ?? ''}`,
    ),
    ...(worker.logs ?? []).map((entry) => entry?.message ?? ''),
  ].some((line) => CEILING_WORDS.test(String(line)))

/**
 * The `role|route` keys of every recorded server error whose worker account
 * names the ceiling — the one condition `tally` exempts on.
 */
export const ceilingKeys = (serverErrors) =>
  new Set(
    serverErrors
      .filter((row) => namesCeiling(row.worker))
      .map((row) => `${row.role}|${row.route}`),
  )

/**
 * One server error as the verdict file keeps it: who asked, for what, the ray
 * that names the request, and the start of what came back. The Worker's log
 * is attached later, once the tail has had time to deliver it.
 */
export const serverErrorRecord = ({
  role,
  route,
  path,
  status,
  verdict,
  ray,
  body,
}) => ({
  role,
  route,
  path,
  status,
  verdict,
  ray: ray ?? null,
  body: String(body ?? '').slice(0, BODY_BYTES),
})

/**
 * Where the records go: the file `scripts/run-status.mjs` hands its command
 * and folds into the verdict, or a fixed one when the sweep runs bare.
 */
export const detailPath = (env) =>
  env.RUN_STATUS_DETAIL ?? join('.run-status', 'sweep-server-errors.json')

/** Tries per role before a stalled sign-in fails the sweep: one retry, no more. */
export const SIGN_IN_ATTEMPTS = 2

/**
 * Rays matched by more than one sign-in attempt, each with the attempts that
 * claimed it. Empty is the only acceptable answer (§6.10, 2026-10-13).
 */
export function duplicateMatches(rows) {
  const claims = new Map()
  for (const row of rows)
    for (const ray of new Set(row.matchedRays ?? []))
      claims.set(ray, [...(claims.get(ray) ?? []), row])
  return new Map([...claims].filter(([, claimants]) => claimants.length > 1))
}

/**
 * ONE RAY, ONE CLAIMANT (§6.8, owner's brief 2026-11-10). `claims` maps a
 * ray key to the `role#attempt` that holds it. The first claimant keeps the
 * ray and gets true; a later one gets false and records it as unmatched, so
 * an invocation can never be measured under two roles — which is what the
 * nightlies of 11-08 and 11-09 reported as `SHARED MATCH`. A claimant may
 * claim its own ray again. No ray is no claim: an event without a cf-ray is
 * nobody's and stays unclaimed.
 */
export function claimRay(claims, ray, claimant) {
  const key = rayKey(ray)
  if (!key) return false
  if (claims.has(key)) return claims.get(key) === claimant
  claims.set(key, claimant)
  return true
}

/**
 * The role an invocation's own `signin.timing` line names, upper-case, or
 * null when it names none (a failed sign-in logs `role: null`; an invocation
 * with no timing line at all names nobody). §6.10, amended 2026-11-12: the
 * matcher refuses, by name, an invocation that names a role other than the
 * sign-in's — the first deploy sweep's artifact showed the dispatcher's
 * window claim carrying `role: ACCOUNTING`.
 */
export function roleNamedBy(event) {
  const role = signInTimingOf(event)?.role
  return typeof role === 'string' && role !== '' ? role.toUpperCase() : null
}

// ── THE WARM-UP (§6.8, owner's ruling 2026-10-12, closing GAPS 24) ─────────
//
// Dev keeps Neon's scale-to-zero by choice, so the first thing to touch the
// database after idle pays the compute's cold start — which is what a
// sign-in stalling past 90 s and a one-row read taking 6.7 s to start a
// transaction both were. The sweep measures the application, so it wakes
// the compute FIRST and records what that cost, separately: one direct
// `SELECT 1` (the wake-up itself) and one `GET /login` answered 200 (the
// Worker, awake and answering). Before `resolveIds`, whose own connection
// would otherwise be the wake-up nobody measured.

/** How long dev is given to answer 200 on /login before the sweep refuses. */
export const WARM_UP_WINDOW_MS = 120_000

export async function warmUp(
  pool,
  base,
  { fetchImpl = fetch, windowMs = WARM_UP_WINDOW_MS, pauseMs = 5_000 } = {},
) {
  const at = new Date().toISOString()
  const directStart = Date.now()
  await pool.query('SELECT 1')
  const directMs = Date.now() - directStart

  const deadline = Date.now() + windowMs
  let loginStatus = null
  let loginMs = null
  for (;;) {
    const loginStart = Date.now()
    const response = await fetchImpl(new URL('/login', base)).catch(() => null)
    await response?.arrayBuffer().catch(() => null)
    loginMs = Date.now() - loginStart
    loginStatus = response?.status ?? null
    if (loginStatus === 200) break
    if (Date.now() >= deadline) {
      console.error(
        `DEV DID NOT ANSWER 200 ON /login WITHIN ${windowMs / 1000} s (last answer ${loginStatus ?? 'none'}). Nothing swept. NOT OK.`,
      )
      process.exit(1)
    }
    await new Promise((resolve) => setTimeout(resolve, pauseMs))
  }
  return { at, directMs, loginMs, loginStatus }
}

/** The roles the sweep signs in as, and the matrix's column for each. */
/**
 * Every role in `enum Role`, each a column of §6.8 (extended 2026-10-10), and
 * the environment variables its CHECK account signs in with (v11.65, owner's
 * ruling 2026-12-02): `SEED_CHECK_<ROLE>_EMAIL` / `_PASSWORD`, an address on
 * the check domain or nothing. Never the owner's account, never a person's.
 */
export const MATRIX_ROLES = [
  'owner',
  'admin',
  'manager',
  'dispatcher',
  'accounting',
  'driver',
]

export const credentialsFor = (role, env) => checkAccountFor(role, env)

/**
 * §6.8's table, read from the design system itself: the rows between the two
 * markers, as `route → { owner, admin, …, note }`.
 *
 * COLUMNS ARE FOUND BY THEIR HEADER, NOT THEIR POSITION. The table grew from
 * two roles to six on 2026-10-10; a parser that read cell 3 as the dispatcher
 * would have read the admin column instead and held the wrong role to it
 * without a word. A role with no column, or a header with no Note, throws.
 *
 * READ FROM THE DOC, NOT COPIED INTO THIS FILE, so the intent has one home and
 * a change to it is a change to the design system. Throws when the markers are
 * missing, because a sweep that silently checked nothing against an empty
 * matrix would read as a sweep that found nothing wrong.
 */
export function readRouteMatrix(markdown) {
  const start = markdown.indexOf('<!-- route-matrix:start -->')
  const end = markdown.indexOf('<!-- route-matrix:end -->')
  if (start < 0 || end < start) {
    throw new Error('TMS-DESIGN-SYSTEM.md has no §6.8 route matrix markers.')
  }
  const lines = markdown.slice(start, end).split('\n')
  const split = (line) => line.split('|').map((cell) => cell.trim())
  const header = lines.map(split).find((cells) => cells[1] === 'Route')
  if (!header) throw new Error('§6.8 route matrix has no header row.')
  const column = (name) => {
    const index = header.findIndex((cell) => cell.toLowerCase() === name)
    if (index < 0) throw new Error(`§6.8 route matrix has no "${name}" column.`)
    return index
  }
  const indices = Object.fromEntries(
    [...MATRIX_ROLES, 'note'].map((name) => [name, column(name)]),
  )
  const matrix = new Map()
  for (const line of lines) {
    const cells = split(line)
    const route = /^`(\/[^`]*)`$/.exec(cells[1] ?? '')?.[1]
    if (!route) continue
    matrix.set(
      route,
      Object.fromEntries(
        Object.entries(indices).map(([name, index]) => [
          name,
          cells[index] ?? '',
        ]),
      ),
    )
  }
  return matrix
}

/** What a verdict amounts to in the matrix's words. */
export const outcomeOf = (verdict) =>
  verdict === 'ok'
    ? 'reach'
    : verdict === 'redirect'
      ? 'redirect'
      : verdict.startsWith('CLIENT ERROR')
        ? 'refuse'
        : 'error'

/** The GAPS row a matrix note names, as `GAPS 12`, or null. */
export const knownGap = (note) => /\bGAPS \d+\b/.exec(note ?? '')?.[0] ?? null

/**
 * Every page whose answer disagrees with its matrix row, per role.
 *
 * A row with no matrix entry is itself a finding: a new page nobody decided
 * the roles for. A disagreement the row's note names as a GAPS row is KNOWN;
 * any other is NEW, and a NEW one makes the sweep NOT OK.
 */
export function matrixFindings(seen, matrix) {
  const findings = []
  for (const row of seen) {
    const expected = matrix.get(row.route)?.[row.role]
    if (expected === undefined) {
      findings.push({
        ...row,
        expected: '(no row)',
        got: outcomeOf(row.verdict),
        known: null,
      })
      continue
    }
    const got = outcomeOf(row.verdict)
    if (got !== expected) {
      findings.push({
        ...row,
        expected,
        got,
        known: knownGap(matrix.get(row.route).note),
      })
    }
  }
  return findings
}

/**
 * The verdict, as arithmetic over what was seen.
 *
 * SEPARATE FROM THE FETCHING so it can be tested without a worker, and so the
 * thing that decides OK from NOT OK is twelve lines somebody can read. A page
 * that was never reached counts as a problem: "we did not look" must never
 * arrive dressed as "we looked and it was fine".
 *
 * THE OWNER'S PASS HONOURS THE TABLE (§6.8, 2026-11-12). Until the driver
 * portal every row said `reach` for the owner, so any 4xx on the owner's pass
 * was a fault by construction. The four portal rows say `refuse` for the
 * owner — the portal is the driver's surface — and the first deploy sweep
 * after them read `CLIENT ERROR 404: /portal` four times and was NOT OK on
 * the table's own answer. So a 4xx on a route whose row refuses the owner is
 * `refusedByTable`: neither rendered nor a problem, listed by name. A 4xx
 * anywhere the table says `reach` is the fault it always was.
 *
 * @param {{ authed: any[], anon: any[], unresolved: string[], findings?: any[], matrix?: Map<string, any>, ceiling?: Set<string> }} input
 */
export const tally = ({
  authed,
  anon,
  unresolved,
  findings = [],
  matrix = new Map(),
  ceiling = new Set(),
}) => {
  // THE CEILING, NAMED AND NOT COUNTED (§6.8 v10.94; GAPS 44). `ceiling` is
  // the set of `role|route` keys whose server error's worker account names
  // the memory ceiling — `ceilingKeys(serverErrors)` — and the owner's pass
  // is the `owner` role. Nothing else is exempt: a 5xx with no worker
  // account is in `errors` as before.
  const atCeiling = (role, route) => ceiling.has(`${role}|${route}`)
  const serverErrors = authed.filter(
    (row) => row.verdict === 'SERVER ERROR' || row.verdict === 'ERROR BOUNDARY',
  )
  const errors = serverErrors.filter((row) => !atCeiling('owner', row.route))
  const ceilingErrors = serverErrors.filter((row) =>
    atCeiling('owner', row.route),
  )
  const ownerRefused = (row) => matrix.get(row.route)?.owner === 'refuse'
  const refusedByTable = authed.filter(
    (row) => row.verdict.startsWith('CLIENT ERROR') && ownerRefused(row),
  )
  const clientErrors = authed.filter(
    (row) => row.verdict.startsWith('CLIENT ERROR') && !ownerRefused(row),
  )
  const redirects = authed.filter((row) => row.verdict === 'redirect')
  // No answer twice (`fetchTwice`): the link's failure, counted against the
  // page like any other problem and never among the pages rendered.
  const unreachable = authed.filter((row) => row.verdict === 'UNREACHABLE')
  const unrefused = anon.filter((row) => !row.refused)
  // THE MATRIX'S NEW DISAGREEMENTS. An owner page that errored or refused is
  // already counted above, so it is not counted twice here.
  //
  // A SERVER ERROR IS NEVER KNOWN (§6.8: "a server error is never an
  // acceptable answer, in any column"). A GAPS reference may park a policy
  // disagreement while the owner rules; it may not park a 500.
  const isKnown = (row) => row.known !== null && row.got !== 'error'
  const known = findings.filter(isKnown)
  // A role's 5xx at the ceiling is the same fault seen from the matrix half:
  // named in `ceilingFindings`, not in `fresh`, on the same condition.
  // The owner's own 5xx is already `ceilingErrors`; here the other roles.
  const ceilingFindings = findings.filter(
    (row) =>
      row.got === 'error' &&
      row.role !== 'owner' &&
      atCeiling(row.role, row.route),
  )
  const fresh = findings.filter(
    (row) =>
      !isKnown(row) &&
      !(
        row.role === 'owner' &&
        (row.got === 'error' || row.got === 'refuse')
      ) &&
      !ceilingFindings.includes(row),
  )
  return {
    rendered:
      authed.length -
      errors.length -
      ceilingErrors.length -
      clientErrors.length -
      refusedByTable.length -
      redirects.length -
      unreachable.length,
    errors,
    ceilingErrors,
    ceilingFindings,
    clientErrors,
    refusedByTable,
    redirects,
    unreachable,
    unrefused,
    unresolved,
    known,
    fresh,
    problems:
      errors.length +
      clientErrors.length +
      unreachable.length +
      unrefused.length +
      unresolved.length +
      fresh.length,
  }
}

async function sweep() {
  const routes = routesUnder(join(process.cwd(), 'src', 'app'))
  const pool = new Pool({
    connectionString: process.env.DIRECT_DATABASE_URL,
    max: 1,
  })
  // FIRST, before anything else reaches the database (see `warmUp`).
  // THE HYPERDRIVE CONFIG, READ BACK BEFORE ANYTHING ELSE (§6.10, corrected
  // 2026-10-23). The binding's string cannot say which role the origin uses
  // or whether query caching is off — only the config Cloudflare holds can —
  // so while wrangler.jsonc binds one, the sweep asks Cloudflare and refuses
  // to start unless the answer is `zebra_app` and `disabled: true`. A cached
  // read under RLS is a cross-tenant read; an owner origin bypasses RLS.
  // (scripts/hyperdrive-config.mjs — the deploy reads its target's config
  // back through the same module before it uploads.)
  const hyperdrive = readBackHyperdrive('dev')
  if (hyperdrive) console.log(describeReadBack('dev', hyperdrive))
  if (hyperdrive && !hyperdrive.ok) {
    console.error('Nothing swept. NOT OK.')
    process.exit(1)
  }
  const coldStart = await warmUp(pool, BASE)
  console.log(
    `cold start: direct SELECT 1 ${coldStart.directMs} ms · GET /login ${coldStart.loginMs} ms (${coldStart.loginStatus})`,
  )
  const { resolved, failed, organizationId } = await resolveIds(pool)
  await pool.end()

  console.log(`sweeping ${routes.length} page(s) at ${BASE}`)
  console.log(
    `ids resolved inside organization ${organizationId ?? '(none)'}\n`,
  )

  // THE MATRIX, READ FROM THE DESIGN SYSTEM BEFORE ANY SIGN-IN (§6.8).
  const matrix = readRouteMatrix(
    readFileSync(join(process.cwd(), 'TMS-DESIGN-SYSTEM.md'), 'utf8'),
  )

  // THE COOKIES COME FROM REAL SIGN-INS, because the login is a server action
  // and its id is Next's business, not ours. `live-check.mjs` learned that the
  // hard way: a hand-built POST reported "credentials not set".
  //
  // EVERY ROLE SINCE 2026-10-10: the owner and one seed account per other
  // role (dev only, `prisma/seed.ts`). A role whose credentials are missing
  // FAILS the sweep rather than skipping it: a clean sweep of five roles says
  // nothing about the sixth, which is the gap this exists to close.
  // THE WORKER'S LOG, FOR THE LENGTH OF THE SWEEP — SIGN-INS INCLUDED. Started
  // before the first sign-in and proven with a canary, so a 500 below has a
  // log line to be matched against, and so does every sign-in, stalled or not
  // (scripts/worker-tail.mjs; GAPS 24 moved it ahead of the sign-ins).
  const worker = workerNameFor(BASE)
  const tail = startTail(worker)
  // On every way out, a throw included: an orphaned tail outlives the sweep.
  process.on('exit', () => tail.stop())
  // NO TAIL, NO SWEEP. Owner's ruling, 2026-10-12: a sweep that cannot see the
  // Worker's log records a stall or a 500 with nothing beside it, which is
  // what happened on the first of three sweeps. 120 s, a canary every 10 s
  // (worker-tail.mjs), then REFUSED. A localhost origin has no worker to tail
  // and sweeps without one, as before.
  const tailReady = worker ? await tail.ready(new URL('/login', BASE)) : false
  if (worker && !tailReady) {
    console.error(
      `WORKER LOG NOT AVAILABLE after ${READY_WINDOW_MS / 1000} s (${tail.failure() ?? 'the canary never came back through the tail'}). Nothing swept. NOT OK.`,
    )
    process.exit(1)
  }
  console.log(
    worker
      ? `worker log: tailing ${worker}`
      : 'worker log: none — not a workers.dev origin',
  )
  /** Every server error, for the verdict file. */
  const serverErrors = []
  /** Every sign-in attempt, stalled or not, for the verdict file (GAPS 24). */
  const signIns = []

  /**
   * Each attempt's Worker invocations: by the ray of its POST when one came
   * back, otherwise every sign-in POST the tail saw inside the attempt's
   * window — a stalled request has no response, so no ray, and its event
   * arrives whenever the Worker finishes with it.
   */
  const attachSignInLogs = async () => {
    if (!tailReady || signIns.length === 0) return
    await tail.waitFor(
      signIns.flatMap((row) => [row.ray, row.renderGet?.ray]).filter(Boolean),
      30_000,
    )
    // A RAY IS CLAIMED ONCE (§6.8, 2026-11-10): the first sign-in to claim
    // an invocation keeps it; a later claimant records `unmatched` and is
    // said by name in the verdict. No invocation is measured under two roles.
    const claims = new Map()
    for (const row of signIns) {
      const claimant = `${row.role}#${row.attempt}`
      row.unmatched = []
      /** True when this attempt may read `event`; false records why not. */
      const claim = (event, what) => {
        const ray = rayOf(event)
        if (!ray) return true
        if (claimRay(claims, ray, claimant)) return true
        row.unmatched.push(
          `${what}: ray ${ray} already claimed by ${claims.get(ray)}`,
        )
        return false
      }
      const byRay = row.ray ? tail.lookup(row.ray) : null
      const from = Date.parse(row.startedAt) - 2_000
      const to = Date.parse(row.endedAt) + 2_000
      // THE WINDOW IS FOR A STALLED SIGN-IN ONLY (§6.10, amended 2026-11-12).
      // A completed sign-in has a ray; when the tail never delivered that
      // ray's event, the answer is "no tail event for this ray" — never the
      // nearest invocation in time. On 11-08, 11-09 and 11-12 that neighbour
      // was another role's POST, and its own timing line said so.
      const seen = byRay
        ? [byRay]
        : row.ray
          ? []
          : tail
              .all()
              .filter(
                (event) =>
                  isSignInPost(event) &&
                  event.eventTimestamp >= from &&
                  event.eventTimestamp <= to,
              )
      // AND AN INVOCATION NAMES ITS ROLE: its `signin.timing` line carries
      // `role`, so one that names another role is nobody's here, by name.
      const what = byRay ? 'sign-in POST' : 'sign-in POST in the window'
      const own = row.role.toUpperCase()
      const candidates = seen.filter((event) => {
        const named = roleNamedBy(event)
        if (named === null || named === own) return true
        row.unmatched.push(
          `${what}: ray ${rayOf(event)} names ${named}, not ${own}`,
        )
        return false
      })
      const events = candidates.filter((event) =>
        claim(event, byRay ? 'sign-in POST' : 'sign-in POST in the window'),
      )
      row.worker = events.map((event) => ({
        ...trimEvent(event),
        timing: signInTimingOf(event),
      }))
      row.matchedRays = events.map(rayOf).filter(Boolean)
      if (events.length === 0)
        row.workerNote =
          candidates.length > 0
            ? 'every candidate invocation was already claimed by another sign-in'
            : seen.length > 0
              ? 'every invocation seen names another role'
              : row.ray
                ? 'no tail event for this ray within 30 s'
                : 'no sign-in POST in the tail inside this attempt'
      // THE DASHBOARD RENDER, ON ITS OWN REQUEST, BY ITS OWN RAY (§6.10,
      // owner's ruling 2026-10-23). The sign-in POST renders the dashboard
      // inside its own response, but nothing written during that render
      // reaches the tail — a known limitation, not chased. So after each
      // sign-in the sweep GETs /dashboard with the new session (`renderGet`
      // below) and reads `shell.timing` and `dashboard.timing` from THAT
      // invocation, matched by its ray and nothing else: no time window.
      const found = row.renderGet?.ray ? tail.lookup(row.renderGet.ray) : null
      const render = found && claim(found, 'dashboard GET') ? found : null
      const lines = render
        ? timingLinesOf(render).filter((line) => line.event !== 'signin.timing')
        : []
      row.render = row.renderGet
        ? {
            ...row.renderGet,
            wallTime: render?.wallTime ?? null,
            cpuTime: render?.cpuTime ?? null,
            outcome: render?.outcome ?? null,
            timings: lines,
            // The GET's own log lines, trimmed by `trimEvent` (no headers):
            // the `pg.connect` acquisitions the render made sit here beside
            // the invocation's cpuTime (GAPS 37, owner's ruling (a)).
            logs: render?.logs ?? [],
          }
        : null
      if (render) row.matchedRays.push(rayOf(render))
      if (row.outcome === 'ok' && lines.length === 0)
        row.renderNote = !row.renderGet
          ? 'no dashboard GET was made after this sign-in'
          : render
            ? 'the dashboard GET carries no shell or dashboard line'
            : found
              ? 'the dashboard GET’s invocation was already claimed by another sign-in'
              : 'no tail event for the dashboard GET’s ray within 30 s'
    }
  }

  const writeDetail = () => {
    const detail = detailPath(process.env)
    mkdirSync(dirname(detail), { recursive: true })
    writeFileSync(
      detail,
      JSON.stringify(
        {
          base: BASE,
          tail: { worker, ready: tailReady, failure: tail.failure() },
          hyperdrive,
          coldStart,
          signIns,
          serverErrors,
        },
        null,
        2,
      ),
    )
    return detail
  }

  /** A GET with a session, timed to the body's end, its ray kept (§6.10). */
  const timedGet = async (path, cookie) => {
    const start = Date.now()
    try {
      const response = await fetch(new URL(path, BASE), {
        headers: { cookie },
        redirect: 'manual',
      })
      await response.arrayBuffer()
      return {
        path,
        status: response.status,
        ray: response.headers.get('cf-ray'),
        browserMs: Date.now() - start,
      }
    } catch (error) {
      return {
        path,
        status: null,
        ray: null,
        browserMs: Date.now() - start,
        error: String(error?.message ?? error).split('\n')[0],
      }
    }
  }

  const browser = await chromium.launch(
    process.env.SHOT_CHROME ? { executablePath: process.env.SHOT_CHROME } : {},
  )
  const signIn = async (credentials, label) => {
    if (!credentials.ok) {
      console.error(
        `NO ${label} CHECK ACCOUNT: ${credentials.reason} Nothing swept. NOT OK.`,
      )
      process.exit(1)
    }
    const { email, password } = credentials
    // ONE RETRY PER ROLE, AND THE ROLE IS NAMED. Owner's brief, 2026-10-11:
    // two deployed sweeps stalled at sign-in with Playwright's bare timeout,
    // which said nothing about WHICH of six accounts stalled, and a re-run
    // was clean. A second stall is a failure, printed as one — a sweep that
    // retried until it got in would sweep a dev that cannot sign anybody in.
    let found = ''
    for (let attempt = 1; ; attempt++) {
      const context = await browser.newContext()
      const page = await context.newPage()
      // THE ATTEMPT, RECORDED WHETHER OR NOT IT STALLS (GAPS 24): when the
      // click went, when it ended, and the ray of the sign-in POST if the
      // Worker ever answered it.
      const row = {
        role: label.toLowerCase(),
        attempt,
        startedAt: null,
        endedAt: null,
        elapsedMs: null,
        outcome: null,
        ray: null,
        status: null,
        /** The POST as the browser timed it, request start to response end. */
        postMs: null,
        /** The GET the browser made after the 303 (GAPS 26). */
        redirect: null,
      }
      // THE RAY AND STATUS AT `response`, SYNCHRONOUSLY — for a 303 the later
      // `requestfinished` is not reliably delivered before the navigation
      // moves on (the production check lost its POST record that way on
      // 2026-10-12). The browser's timings still come from `requestfinished`,
      // which alone has a `responseEnd`.
      page.on('response', (response) => {
        const request = response.request()
        const path = new URL(request.url()).pathname
        if (request.method() === 'POST' && path === '/login') {
          row.ray = response.headers()['cf-ray'] ?? null
          row.status = response.status()
        } else if (
          request.method() === 'GET' &&
          request.isNavigationRequest() &&
          request.frame() === page.mainFrame() &&
          path !== '/login' &&
          row.redirect === null
        ) {
          row.redirect = {
            path,
            ray: response.headers()['cf-ray'] ?? null,
            status: response.status(),
            getMs: null,
            getMsKind: null,
          }
        }
      })
      page.on('requestfinished', (request) => {
        void (async () => {
          const response = await request.response()
          if (!response) return
          const path = new URL(request.url()).pathname
          const timing = request.timing()
          // A 303 carries no body, so Playwright gives it no `responseEnd`:
          // fall back to `responseStart`, the time to its headers, and say
          // which was read. (Found by the first GAPS 26 sweeps: 2 of 21.)
          const ms =
            timing.responseEnd >= 0
              ? Math.round(timing.responseEnd)
              : timing.responseStart >= 0
                ? Math.round(timing.responseStart)
                : null
          const msKind =
            timing.responseEnd >= 0
              ? 'responseEnd'
              : timing.responseStart >= 0
                ? 'responseStart'
                : null
          if (request.method() === 'POST' && path === '/login') {
            row.ray ??= response.headers()['cf-ray'] ?? null
            row.status ??= response.status()
            row.postMs = ms
            row.postMsKind = msKind
          } else if (
            request.method() === 'GET' &&
            request.isNavigationRequest() &&
            request.frame() === page.mainFrame() &&
            path !== '/login' &&
            (row.redirect === null || row.redirect.path === path)
          ) {
            row.redirect = {
              ...(row.redirect ?? {}),
              path,
              ray: row.redirect?.ray ?? response.headers()['cf-ray'] ?? null,
              status: row.redirect?.status ?? response.status(),
              getMs: ms,
              getMsKind: msKind,
            }
          }
        })().catch(() => {})
      })
      try {
        await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' })
        await page.fill('input[name="email"]', email)
        await page.fill('input[name="password"]', password)
        row.startedAt = new Date().toISOString()
        // ANYWHERE BUT THE LOGIN PAGE: where a role lands is its business,
        // and a driver has no dashboard to land on. A sign-in that stays on
        // /login is a refusal, and the timeout says so.
        await Promise.all([
          page.waitForURL((url) => !url.pathname.startsWith('/login'), {
            timeout: 90_000,
          }),
          page.click('button[type="submit"]'),
        ])
        row.endedAt = new Date().toISOString()
        row.elapsedMs = Date.parse(row.endedAt) - Date.parse(row.startedAt)
        row.outcome = 'ok'
        // LET THE REDIRECT TARGET FINISH (GAPS 26). The first three sweeps
        // closed the context here, the moment the URL changed, and the
        // dashboard document never reached `requestfinished`: zero GET
        // records. Its load is the measurement, so it is waited for — bounded,
        // and a page that never finishes loading is recorded without a GET,
        // not a sweep that stalls on it.
        await page.waitForLoadState('load', { timeout: 60_000 }).catch(() => {})
        // The `requestfinished` handler above is asynchronous; one tick for
        // its `request.response()` to resolve before the context goes.
        await new Promise((resolve) => setTimeout(resolve, 500))
        signIns.push(row)
        found = (await context.cookies())
          .filter((entry) => entry.name === 'zebra_session')
          .map((entry) => `${entry.name}=${entry.value}`)
          .join('; ')
        await context.close()
        // THE RENDER'S OWN REQUEST (§6.10, 2026-10-23): /dashboard with the
        // session just issued, timed from here, its ray kept so the tail can
        // be asked for exactly that invocation. A driver is refused the
        // dashboard (404) and still renders the shell, which is measured.
        if (found) row.renderGet = await timedGet('/dashboard', found)
        break
      } catch (error) {
        await context.close()
        const reason = String(error?.message ?? error).split('\n')[0]
        row.endedAt = new Date().toISOString()
        row.startedAt ??= row.endedAt
        row.elapsedMs = Date.parse(row.endedAt) - Date.parse(row.startedAt)
        row.outcome = 'stalled'
        row.reason = reason
        signIns.push(row)
        if (attempt >= SIGN_IN_ATTEMPTS) {
          console.error(
            `${label} SIGN-IN STALLED, ${attempt} of ${SIGN_IN_ATTEMPTS} attempts: ${reason}. NOT OK.`,
          )
          // The stall is the finding: its record goes in the verdict file
          // before the sweep stops.
          await attachSignInLogs()
          console.error(`sign-in record written to ${writeDetail()}`)
          process.exit(1)
        }
        console.error(
          `${label} sign-in stalled (attempt ${attempt} of ${SIGN_IN_ATTEMPTS}): ${reason} — retrying once.`,
        )
      }
    }
    if (!found) {
      console.error(`NO SESSION COOKIE AFTER ${label} SIGN-IN. NOT OK.`)
      process.exit(1)
    }
    return found
  }
  /** One session per role, the owner's first: it is also the classic sweep's. */
  const cookies = {}
  for (const role of MATRIX_ROLES) {
    cookies[role] = await signIn(
      credentialsFor(role, process.env),
      role.toUpperCase(),
    )
  }
  const cookie = cookies.owner
  await browser.close()

  const get = async (path, headers) =>
    fetchTwice(async () => {
      const response = await fetch(new URL(path, BASE), {
        headers,
        redirect: 'manual',
      })
      // A 5xx body is read too: it is half of what a server error is recorded
      // with, and the ray is the other half.
      const body =
        response.status < 300 || response.status >= 500
          ? await response.text()
          : ''
      return {
        status: response.status,
        body,
        to: response.headers.get('location'),
        ray: response.headers.get('cf-ray'),
      }
    })

  const authed = []
  const anon = []
  const unresolved = [...failed]
  /** Every export link a rendered owner page carried → the page it was on. */
  const exportLinks = new Map()
  /** Every protected page's answer per role, for the matrix. */
  const seen = []

  for (const route of routes) {
    let path = route
    if (isDynamic(route)) {
      const id = resolved.get(route)
      if (!id) {
        if (route.includes('[token]'))
          path = route.replace(/\[[^\]]+\]/, BAD_TOKEN)
        else continue // already named in `failed`
      } else {
        path = route.replace(/\[[^\]]+\]/, id)
      }
    }
    if (ROUTE_QUERY.has(route)) path = `${path}?${ROUTE_QUERY.get(route)}`

    const withSession = await get(path, { cookie })
    if (withSession.status < 300)
      for (const href of exportLinksIn(withSession.body))
        if (!exportLinks.has(href)) exportLinks.set(href, route)
    const verdict = classify(withSession.status, withSession.body)
    authed.push({
      route,
      path,
      status: withSession.status,
      verdict,
      ...(withSession.unreachable
        ? { unreachable: withSession.unreachable }
        : {}),
    })
    if (isServerError(verdict))
      serverErrors.push(
        serverErrorRecord({
          role: 'owner',
          route,
          path,
          verdict,
          ...withSession,
        }),
      )
    console.log(
      `${markFor(verdict, matrix.get(route)?.owner === 'refuse')} ${String(withSession.status).padEnd(3)} ${route.padEnd(34)} ${verdict === 'ok' ? '' : verdict}${withSession.to ? ` → ${withSession.to}` : ''}`,
    )

    // THE ROUTE'S OTHER ANSWERS, as the owner — each a row, each a 500 named.
    for (const query of ROUTE_VARIANTS.get(route) ?? []) {
      const variantPath = `${path}?${query}`
      const answer = await get(variantPath, { cookie })
      const variantVerdict = classify(answer.status, answer.body)
      authed.push({
        route,
        path: variantPath,
        status: answer.status,
        verdict: variantVerdict,
        ...(answer.unreachable ? { unreachable: answer.unreachable } : {}),
      })
      if (isServerError(variantVerdict))
        serverErrors.push(
          serverErrorRecord({
            role: 'owner',
            route,
            path: variantPath,
            verdict: variantVerdict,
            ...answer,
          }),
        )
      console.log(
        `${markFor(variantVerdict, false)} ${String(answer.status).padEnd(3)} ${variantPath.padEnd(34)} ${variantVerdict === 'ok' ? '' : variantVerdict}`,
      )
    }

    // THE ANONYMOUS HALF. Auth pages are supposed to render to a stranger; every
    // other page must refuse. A 200 here is the worst finding this script can
    // make, so it is asserted rather than reported.
    if (
      !['/login', '/reset-password'].includes(route) &&
      !route.includes('[token]')
    ) {
      // THE MATRIX HALF (§6.8): the same page as every other role, and each
      // role's answer held to the design system's table.
      seen.push({ route, role: 'owner', status: withSession.status, verdict })
      for (const role of MATRIX_ROLES.filter((name) => name !== 'owner')) {
        const answer = await get(path, { cookie: cookies[role] })
        const verdict = classify(answer.status, answer.body)
        seen.push({ route, role, status: answer.status, verdict })
        if (isServerError(verdict))
          serverErrors.push(
            serverErrorRecord({ role, route, path, verdict, ...answer }),
          )
      }

      const without = await get(path, {})
      const refused = anonRefused(without.status)
      anon.push({ route, status: without.status, refused })
      if (!refused) {
        console.log(
          `FAIL  ${without.status} ${route.padEnd(34)} ANONYMOUS CALLER WAS NOT REFUSED`,
        )
      }
    }
  }

  // ── EVERY SERVER ERROR, WITH THE WORKER'S ACCOUNT OF IT ──────────────────
  //
  // Written whether or not there were any, so a file from an earlier run can
  // never be read as this one's. Tail delivers an event a few seconds after
  // the response, so the rays are waited for — 30 s, then recorded as missing.
  if (serverErrors.length > 0 && tailReady)
    await tail.waitFor(
      serverErrors.map((row) => row.ray).filter(Boolean),
      30_000,
    )
  for (const row of serverErrors) {
    const event = row.ray ? tail.lookup(row.ray) : null
    row.worker = event ? trimEvent(event) : null
    if (!event)
      row.workerNote = !row.ray
        ? 'the response carried no cf-ray'
        : tailReady
          ? 'no tail event for this ray within 30 s'
          : `worker log not available: ${tail.failure() ?? 'the canary never came back through the tail'}`
  }
  // The sign-ins ran twenty minutes ago, so every one of their events has
  // arrived by now, a stalled request's included.
  await attachSignInLogs()
  tail.stop()
  const detail = writeDetail()
  const timed = signIns.filter((row) =>
    row.worker?.some((event) => event.timing),
  ).length
  console.log(
    `SIGN-INS: ${signIns.length} attempt(s), ${signIns.filter((row) => row.outcome === 'stalled').length} stalled, ${timed} with a timing line — recorded in ${detail}`,
  )
  if (serverErrors.length > 0) {
    console.log(`SERVER ERRORS, RECORDED IN ${detail}:`)
    for (const row of serverErrors) {
      console.log(
        `   ${row.role.padEnd(10)} ${row.route.padEnd(30)} ${row.status} ray ${row.ray ?? '(none)'}${namesCeiling(row.worker) ? ' — MEMORY CEILING (named, not counted)' : ''}`,
      )
      const said = [
        ...(row.worker?.exceptions ?? []).map(
          (entry) => `${entry.name}: ${entry.message}`,
        ),
        ...(row.worker?.logs ?? [])
          .filter((entry) => entry.level === 'error')
          .map((entry) => entry.message),
      ]
      for (const line of said.slice(0, 3))
        console.log(`      worker: ${line.slice(0, 300)}`)
      if (row.workerNote) console.log(`      worker: ${row.workerNote}`)
    }
    console.log(
      '   A 500 ON A SWEEP IS A GAPS ROW, NOT A RE-RUN (§6.8, 2026-10-11).',
    )
  }

  // ── THE VERDICT, IN CAPITALS, WITH THE NUMBERS REPEATED ──────────────────
  const findings = matrixFindings(seen, matrix)
  // A matrix row that names no page is a decision about nothing, and hides
  // the page it was meant for.
  const protectedRoutes = new Set(seen.map((row) => row.route))
  for (const route of matrix.keys()) {
    if (!protectedRoutes.has(route))
      unresolved.push(`${route} (matrix row, no page)`)
  }
  // The exemption's one condition: the worker's own word for the ray, read
  // from the tail above. A 5xx the tail never accounted for is not in it.
  const ceiling = ceilingKeys(serverErrors)
  const sums = tally({ authed, anon, unresolved, findings, matrix, ceiling })

  // EVERY EXPORT LINK, FOLLOWED (owner's report 2026-11-16). As the owner,
  // once each; anything but a 200 is a problem by name — the link, the page
  // that carried it, and the status.
  const brokenLinks = []
  for (const [href, from] of exportLinks) {
    const answer = await get(href, { cookie })
    if (answer.status !== 200)
      brokenLinks.push(`${href} (on ${from}): ${answer.status}`)
  }

  console.log('\n' + '='.repeat(70))
  console.log(
    `SWEPT ${authed.length} of ${routes.length} page(s) WITH a session`,
  )
  console.log(
    `      ${sums.rendered} rendered, ${sums.redirects.length} redirected, ` +
      `${sums.refusedByTable.length} refused by the table, ` +
      `${sums.clientErrors.length} refused, ${sums.errors.length} SERVER ERROR`,
  )
  console.log(
    `ANONYMOUS: ${anon.length} checked, ${sums.unrefused.length} NOT REFUSED`,
  )
  for (const row of sums.redirects) console.log(`   redirect: ${row.route}`)
  for (const row of sums.refusedByTable)
    console.log(`   refused by the table (owner: refuse): ${row.route}`)
  for (const row of sums.clientErrors)
    console.log(`   ${row.verdict}: ${row.route}`)
  for (const row of sums.errors) console.log(`   ${row.verdict}: ${row.route}`)
  for (const row of sums.unreachable)
    console.log(
      `   UNREACHABLE: ${row.route} — ${row.unreachable ?? 'no answer twice'}`,
    )
  for (const row of sums.unrefused) console.log(`   NOT REFUSED: ${row.route}`)
  console.log(
    `ROUTE MATRIX (§6.8): ${seen.length / MATRIX_ROLES.length} page(s) x ${MATRIX_ROLES.length} roles; ` +
      `${sums.fresh.length} NEW disagreement(s), ${sums.known.length} known`,
  )
  for (const role of MATRIX_ROLES) {
    const rows = seen.filter((row) => row.role === role)
    const count = (outcome) =>
      rows.filter((row) => outcomeOf(row.verdict) === outcome).length
    console.log(
      `   ${role.padEnd(10)} reached ${count('reach')}, refused ${count('refuse')}, redirected ${count('redirect')}, errored ${count('error')}`,
    )
  }
  for (const row of sums.fresh)
    console.log(
      `   NEW  ${row.role.padEnd(10)} ${row.route.padEnd(30)} matrix ${row.expected}, got ${row.got} (${row.status})`,
    )
  for (const row of sums.known)
    console.log(
      `   KNOWN ${row.known}: ${row.role} ${row.route} — matrix ${row.expected}, got ${row.got}`,
    )
  if (sums.unresolved.length > 0) {
    console.log(`UNRESOLVED (never fetched at all): ${sums.unresolved.length}`)
    for (const line of sums.unresolved) console.log(`   ${line}`)
  }
  console.log(
    `EXPORT LINKS: ${exportLinks.size} followed, ${brokenLinks.length} broken`,
  )
  for (const line of brokenLinks) console.log(`   BROKEN EXPORT LINK ${line}`)
  sums.problems += brokenLinks.length

  // THE SHELL, RENDERED (owner's report 2026-11-16): every chart page at
  // 1886×961 and 1366×768, as the owner — the shell one window tall at the
  // top of a page that does not scroll. A problem per broken render, by page
  // and window. See shell-height.mjs for the 2,743 px document that set it.
  const shellBrowser = await chromium.launch(
    process.env.SHOT_CHROME ? { executablePath: process.env.SHOT_CHROME } : {},
  )
  try {
    sums.problems += reportShells(
      await measureShells(shellBrowser, BASE, cookie),
    )
    // AND THE AMAZON TRACKER'S DIGITS, UPRIGHT AND UNCOVERED (owner's report
    // 2026-11-17). See tracker-render.mjs for the bars that crossed them.
    sums.problems += reportTracker(
      await measureTracker(shellBrowser, BASE, cookie),
    )
    // AND THE SEARCH BAR, IN ONE PLACE ON EVERY LIST PAGE (§7.4 v11.75).
    sums.problems += reportListSearch(
      await measureListSearch(shellBrowser, BASE, cookie),
    )
  } finally {
    await shellBrowser.close()
  }

  // ONE INVOCATION, ONE SIGN-IN (§6.10, 2026-10-13). Two sign-ins matched to
  // the same invocation means a measurement attributed to the wrong role —
  // what the window matcher did — so it counts as a problem, by name.
  const shared = duplicateMatches(signIns)
  for (const [ray, rows] of shared)
    console.log(
      `   SHARED MATCH ${ray}: ${rows.map((row) => `${row.role}#${row.attempt}`).join(', ')}`,
    )
  sums.problems += shared.size

  // A SECOND CLAIMANT IS NAMED, NOT MEASURED (§6.8, 2026-11-10). The claim
  // above makes a shared match impossible; what remains is the sign-in that
  // got nothing, and a sign-in without its measurement is a missing reading
  // — unreadable is not clean — so it is a problem, by name.
  const unmatched = signIns.filter((row) => (row.unmatched ?? []).length > 0)
  for (const row of unmatched)
    for (const line of row.unmatched)
      console.log(`   UNMATCHED ${row.role}#${row.attempt}: ${line}`)
  sums.problems += unmatched.length

  // THE CEILING, BY NAME (§6.8 v10.94; GAPS 44): every 5xx the worker's own
  // account calls the memory ceiling, the owner's pass and the matrix half
  // alike, with the ray that names the request. Not in `problems`; never
  // silent either — a clean read and a named read are different lines.
  const named = sums.ceilingErrors.length + sums.ceilingFindings.length
  if (named > 0) {
    console.log(
      `MEMORY-CEILING 500(S) — NAMED, NOT COUNTED (GAPS 44, until its probe reads clean): ${named}`,
    )
    for (const row of sums.ceilingErrors)
      console.log(`   CEILING owner      ${row.route}`)
    for (const row of sums.ceilingFindings)
      console.log(
        `   CEILING ${row.role.padEnd(10)} ${row.route.padEnd(30)} matrix ${row.expected}, got ${row.got} (${row.status})`,
      )
  }

  if (sums.problems === 0) {
    console.log(
      named > 0
        ? `SWEEP CLEAN EXCEPT THE CEILING — OK. ${authed.length} PAGE(S), 0 PROBLEM(S), ${named} MEMORY-CEILING 500(S) NAMED.`
        : `SWEEP CLEAN — OK. ${authed.length} PAGE(S), 0 PROBLEM(S).`,
    )
    console.log('='.repeat(70))
    return 0
  }
  console.log(
    `SWEEP FOUND ${sums.problems} PROBLEM(S) — NOT OK. NOT OK COUNT: ${sums.problems}.`,
  )
  console.log('='.repeat(70))
  return 1
}

// Importable for the unit test, runnable as a script. `routesUnder` is the half
// worth testing without a network.
if (
  process.argv[1]?.endsWith(`scripts${sep}sweep.mjs`) ||
  process.argv[1]?.endsWith('scripts/sweep.mjs')
) {
  process.exit(await sweep())
}
