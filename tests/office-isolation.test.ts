import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  can,
  dashboardRedirectFor,
  landingFor,
  navigationFor,
  OFFICE_HOME,
  permissionsOf,
  type AuthorizedSession,
} from '@/lib/permissions'
import { grantableRoles } from '@/lib/users'
import { activeNavHref } from '@/lib/nav-active'
import type { Role } from '@/generated/prisma/client'

// ---------------------------------------------------------------------------
// THE DUSHANBE OFFICE, KEPT APART (TMS §6.12, §6.8's Office column;
// DUSHANBE-OFFICE-BRIEF.md D7, D13).
//
// OFFICE reaches the office section and nothing else; ACCOUNTING — and every
// role but OWNER and ADMIN — reaches none of it. Until an OFFICE check
// account exists on dev the sweep does not sign in as OFFICE (brief flag 1),
// so THIS FILE holds the column: it walks every `page.tsx` and export route
// from the source and checks the permission each asks for, and checks that
// answer against the Office column §6.8 writes down.
// ---------------------------------------------------------------------------

const session = (role: Role): AuthorizedSession => ({
  userId: 'u',
  organizationId: 'org',
  role,
  companyScopes: [],
})

const OFFICE_PERMISSIONS = [
  'office:read',
  'office:create',
  'office:update',
  'office:delete',
  'office:export',
]

describe('the OFFICE role', () => {
  it('holds the five office permissions and NOTHING else', () => {
    expect(permissionsOf(session('OFFICE')).sort()).toEqual(
      [...OFFICE_PERMISSIONS].sort(),
    )
  })

  it('not even company:read, which the shell no longer needs', () => {
    expect(can(session('OFFICE'), 'read', 'company')).toBe(false)
    expect(can(session('OFFICE'), 'read', 'dashboard')).toBe(false)
  })

  it('is offered the Dushanbe office group and only that', () => {
    const groups = navigationFor(session('OFFICE'))
    expect(groups.map((group) => group.key)).toEqual(['office'])
    // v11.73: the heading is the link, to Overview; Summary is not an entry.
    expect(groups[0]!.href).toBe('/office')
    expect(groups[0]!.items.map((item) => item.href)).toEqual([
      '/office/expenses',
      '/office/employees',
      '/office/advances',
      '/office/pay',
    ])
  })

  it('the heading is lit on Overview and on Funding; an entry lights itself', () => {
    const [office] = navigationFor(session('OWNER')).filter(
      (group) => group.key === 'office',
    )
    const hrefs = [office!.href!, ...office!.items.map((item) => item.href)]
    expect(activeNavHref('/office', hrefs)).toBe('/office')
    expect(activeNavHref('/office/funding', hrefs)).toBe('/office')
    expect(activeNavHref('/office/expenses', hrefs)).toBe('/office/expenses')
    expect(activeNavHref('/office/employees/abc', hrefs)).toBe(
      '/office/employees',
    )
  })

  it('lands on Overview, and the dashboard sends it there', () => {
    expect(landingFor('OFFICE')).toBe(OFFICE_HOME)
    expect(OFFICE_HOME).toBe('/office')
    expect(dashboardRedirectFor('OFFICE')).toBe('/office')
    // Nobody else is sent on: a driver keeps the 404 its column says.
    for (const role of ['OWNER', 'ACCOUNTING', 'DRIVER'] as const) {
      expect(dashboardRedirectFor(role), role).toBeNull()
    }
    expect(landingFor('DRIVER')).toBe('/portal')
    expect(landingFor('ACCOUNTING')).toBe('/dashboard')
  })

  it('is granted from /users by an OWNER or an ADMIN, like any role', () => {
    expect(grantableRoles('OWNER')).toContain('OFFICE')
    expect(grantableRoles('ADMIN')).toContain('OFFICE')
  })
})

describe('the cash fund is OWNER and ADMIN only (v11.73)', () => {
  it('OFFICE holds no office.funding permission; OWNER and ADMIN hold all five', () => {
    const roles: Role[] = [
      'OWNER',
      'ADMIN',
      'MANAGER',
      'DISPATCHER',
      'ACCOUNTING',
      'DRIVER',
      'OFFICE',
    ]
    for (const role of roles) {
      const held = permissionsOf(session(role)).filter((p) =>
        p.startsWith('office.funding:'),
      )
      if (role === 'OWNER' || role === 'ADMIN') {
        expect(held, role).toEqual(
          expect.arrayContaining(
            ['read', 'create', 'update', 'delete', 'export'].map(
              (action) => `office.funding:${action}`,
            ),
          ),
        )
      } else {
        expect(held, role).toEqual([])
      }
    }
    for (const action of [
      'read',
      'create',
      'update',
      'delete',
      'export',
    ] as const) {
      expect(can(session('OFFICE'), action, 'office.funding'), action).toBe(
        false,
      )
    }
  })
})

describe('who holds the office permissions', () => {
  it('OWNER, ADMIN and OFFICE hold all five; nobody else holds any', () => {
    const roles: Role[] = [
      'OWNER',
      'ADMIN',
      'MANAGER',
      'DISPATCHER',
      'ACCOUNTING',
      'DRIVER',
      'OFFICE',
    ]
    for (const role of roles) {
      const held = permissionsOf(session(role)).filter((p) =>
        p.startsWith('office:'),
      )
      if (['OWNER', 'ADMIN', 'OFFICE'].includes(role)) {
        // OWNER and ADMIN hold every action on every resource, `approve`
        // included; the five are what the section asks for.
        expect(held, role).toEqual(expect.arrayContaining(OFFICE_PERMISSIONS))
      } else {
        expect(held, role).toEqual([])
      }
    }
  })

  it('ACCOUNTING is not offered the group, and reads none of it', () => {
    expect(
      navigationFor(session('ACCOUNTING')).map((group) => group.key),
    ).not.toContain('office')
    expect(can(session('ACCOUNTING'), 'read', 'office')).toBe(false)
    expect(can(session('ACCOUNTING'), 'export', 'office')).toBe(false)
  })
})

// ── THE SOURCE WALK ─────────────────────────────────────────────────────────

const APP = join(process.cwd(), 'src', 'app')

interface Route {
  route: string
  file: string
  source: string
}

/** Every page.tsx, and every route.ts under an export/exports folder. */
function walk(dir: string, out: Route[] = []): Route[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      walk(path, out)
      continue
    }
    const parent = dir.split(sep).at(-1) ?? ''
    const isPage = entry.name === 'page.tsx'
    const isExport =
      entry.name === 'route.ts' && ['export', 'exports'].includes(parent)
    if (!isPage && !isExport) continue
    const segments = relative(APP, dir)
      .split(sep)
      .filter((segment) => segment !== '' && !/^\(.*\)$/.test(segment))
    out.push({
      route: `/${segments.join('/')}`,
      file: relative(process.cwd(), path),
      source: readFileSync(path, 'utf8'),
    })
  }
  return out
}

const ROUTES = walk(APP)
const OPERATOR = ROUTES.filter((route) =>
  route.file.includes(`${sep}(app)${sep}`),
)
const GUARD = /requirePermission\(|withCurrentOrg\(|currentUserCan\(|\bcan\(/

/** What the source says OFFICE gets at this route. */
function officeAnswerFromSource(route: Route): string {
  // The cash fund asks `office.funding`, which OFFICE does not hold (v11.73).
  if (route.route.startsWith('/office/funding')) {
    return /'office\.funding'/.test(route.source) ? 'refuse' : 'reach'
  }
  if (route.route === '/office' || route.route.startsWith('/office/'))
    return 'reach'
  if (route.route === '/account') return 'reach'
  // The dashboard sends OFFICE on only if its source asks where to.
  if (route.route === '/dashboard') {
    return /dashboardRedirectFor\(/.test(route.source) ? 'redirect' : 'refuse'
  }
  // A page with no permission call of its own that only redirects onward.
  if (!GUARD.test(route.source) && /redirect\(/.test(route.source)) {
    return 'redirect'
  }
  return 'refuse'
}

describe('every page and export route, read from the source', () => {
  it('finds the nine office routes', () => {
    expect(
      ROUTES.filter((route) => route.route.startsWith('/office'))
        .map((route) => route.route)
        .sort(),
    ).toEqual([
      '/office',
      '/office/advances',
      '/office/employees',
      '/office/employees/[id]',
      '/office/expenses',
      '/office/expenses/export',
      '/office/export',
      '/office/funding',
      '/office/funding/export',
      '/office/pay',
    ])
  })

  it('each funding route asks for `office.funding`, and its CSV says so', () => {
    const funding = ROUTES.filter((r) => r.route.startsWith('/office/funding'))
    expect(funding.length).toBe(2)
    for (const route of funding) {
      expect(
        /currentUserCan\('read', 'office\.funding'\)/.test(route.source) ||
          /officeCsv\([\s\S]*'office\.funding',?\s*\)/.test(route.source),
        route.file,
      ).toBe(true)
    }
    // Overview reads the funding only behind the same permission.
    const overview = ROUTES.find((r) => r.route === '/office')!
    expect(overview.source).toMatch(
      /withCurrentOrg\('read', 'office\.funding'[\s\S]*readOfficeFunding/,
    )
    // And the writes ask it too.
    const actions = readFileSync(
      join(APP, '(app)', 'office', 'actions.ts'),
      'utf8',
    )
    for (const name of ['saveFundingAction', 'deleteFundingAction']) {
      const body = actions.slice(actions.indexOf(`function ${name}`))
      expect(body.slice(0, body.indexOf('\n}\n')), name).toMatch(
        /'office\.funding'/,
      )
    }
  })

  it('each office route asks for `office`', () => {
    for (const route of ROUTES.filter(
      (r) =>
        r.route.startsWith('/office') && !r.route.startsWith('/office/funding'),
    )) {
      expect(
        /currentUserCan\('read', 'office'\)/.test(route.source) ||
          /officeCsv\(/.test(route.source),
        route.file,
      ).toBe(true)
    }
    // And the CSV helper asks `office:export` itself.
    const helper = readFileSync(
      join(APP, '(app)', 'office', 'csv-response.ts'),
      'utf8',
    )
    // v11.73: the resource is the caller's, `office` unless it says
    // `office.funding` — and nothing else may be passed.
    expect(helper).toMatch(/withCurrentOrg\(\s*'export',\s*resource,/)
    expect(helper).toMatch(/resource: 'office' \| 'office\.funding' = 'office'/)
  })

  it('every OTHER operator route asks for a permission, and never `office`', () => {
    const open = OPERATOR.filter(
      (route) =>
        !route.route.startsWith('/office') &&
        officeAnswerFromSource(route) === 'refuse' &&
        !GUARD.test(route.source),
    )
    expect(open.map((route) => route.file)).toEqual([])
    const naming = OPERATOR.filter(
      (route) =>
        !route.route.startsWith('/office') && /'office'/.test(route.source),
    )
    expect(naming.map((route) => route.file)).toEqual([])
  })

  it('agrees with §6.8’s Office column, route by route', () => {
    const doc = readFileSync('TMS-DESIGN-SYSTEM.md', 'utf8')
    const table = doc.slice(
      doc.indexOf('<!-- route-matrix:start -->'),
      doc.indexOf('<!-- route-matrix:end -->'),
    )
    const rows = table
      .split('\n')
      .map((line) => line.split('|').map((cell) => cell.trim()))
    const header = rows.find((cells) => cells[1] === 'Route')!
    const column = header.indexOf('Office')
    expect(column, 'the matrix has an Office column').toBeGreaterThan(0)
    const matrix = new Map<string, string>()
    for (const cells of rows) {
      const route = /^`(\/[^`]*)`$/.exec(cells[1] ?? '')?.[1]
      if (route) matrix.set(route, cells[column] ?? '')
    }
    const disagree: string[] = []
    for (const route of OPERATOR) {
      const written = matrix.get(route.route)
      const read = officeAnswerFromSource(route)
      if (written !== read) {
        disagree.push(`${route.route}: matrix ${written}, source ${read}`)
      }
    }
    expect(disagree).toEqual([])
    // The portal is a driver's: OFFICE is refused it.
    for (const [route, cell] of matrix) {
      if (route.startsWith('/portal')) expect(cell, route).toBe('refuse')
    }
  })
})

// ── KEPT APART IN THE CODE (D13) ────────────────────────────────────────────

const SRC = join(process.cwd(), 'src')

function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== 'generated') sources(path, out)
    } else if (/\.(ts|tsx)$/.test(entry.name)) out.push(path)
  }
  return out
}

const FILES = sources(SRC).map((path) => ({
  file: relative(process.cwd(), path).split(sep).join('/'),
  source: readFileSync(path, 'utf8'),
}))

// Settings → Dushanbe office (brief §6 R1, R10) is the one door in from
// outside: the rate history and the added teams. Named, not a pattern, so a
// second importer fails this file by name.
const isOfficeFile = (file: string) =>
  file.startsWith('src/app/(app)/office/') ||
  /^src\/lib\/office/.test(file) ||
  file === 'src/app/(app)/settings/OfficeSettings.tsx'

describe('the two books do not meet', () => {
  it('only the office’s own files import the office modules', () => {
    const importers = FILES.filter(
      ({ file, source }) =>
        !isOfficeFile(file) &&
        // `from '…'`, a bare `import '…'` and `import('…')` alike.
        /(?:from|import)\s*\(?\s*['"](@\/lib\/office|\.\/office)[^'"]*['"]/.test(
          source,
        ),
    )
    expect(importers.map(({ file }) => file)).toEqual([])
  })

  it('only the office’s own files read the three tables', () => {
    const readers = FILES.filter(
      ({ file, source }) =>
        !isOfficeFile(file) &&
        /\.(officeExpense|officeStaff|officeStaffPayment|officeAdvance|officeSalary|officeRate|officeCustomTeam|officeFunding)\./.test(
          source,
        ),
    )
    expect(readers.map(({ file }) => file)).toEqual([])
  })

  it('the office modules import nothing from the US side’s money or freight', () => {
    const forbidden =
      /from ['"][^'"]*(settlement|invoice|payment|payroll|load|driver|accounting|statement|factoring|expense-|fuel|exports)[^'"]*['"]/i
    const offenders = FILES.filter(
      ({ file, source }) =>
        /^src\/lib\/office/.test(file) && forbidden.test(source),
    )
    expect(offenders.map(({ file }) => file)).toEqual([])
  })
})
