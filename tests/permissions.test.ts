import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Role } from '@/generated/prisma/client'
import {
  ACTIONS,
  NAVIGATION,
  RESOURCES,
  can,
  navigationFor,
  permissionsOf,
  type Action,
  type AuthorizedSession,
  type Permission,
  type Resource,
} from '@/lib/permissions'

const session = (
  role: Role,
  overrides?: AuthorizedSession['permissionOverrides'],
): AuthorizedSession => ({
  userId: 'cms59hb1s0000tgvsyq75inm2',
  organizationId: 'cms59hc0u0002tgvsqcq9ehtx',
  role,
  companyScopes: [],
  ...(overrides ? { permissionOverrides: overrides } : {}),
})

const ROLES: Role[] = [
  'OWNER',
  'ADMIN',
  'MANAGER',
  'DISPATCHER',
  'ACCOUNTING',
  'DRIVER',
]

describe('can', () => {
  it('denies when there is no session', () => {
    expect(can(null, 'read', 'load')).toBe(false)
    expect(can(undefined, 'read', 'dashboard')).toBe(false)
  })

  it('gives OWNER everything in the operator application', () => {
    for (const resource of RESOURCES) {
      if (resource.startsWith('portal.')) continue
      for (const action of ACTIONS) {
        expect(
          can(session('OWNER'), action, resource),
          `${resource}:${action}`,
        ).toBe(true)
      }
    }
  })

  it('stops ADMIN short of dissolving the tenant', () => {
    expect(can(session('ADMIN'), 'update', 'organization')).toBe(true)
    expect(can(session('ADMIN'), 'delete', 'organization')).toBe(false)
    expect(can(session('OWNER'), 'delete', 'organization')).toBe(true)
  })
})

describe('the dispatcher boundary', () => {
  // The rule that shapes the whole product: the 6am user books freight all day
  // and never sees what it earns.
  const dispatcher = session('DISPATCHER')

  it('can run the operation', () => {
    expect(can(dispatcher, 'read', 'load')).toBe(true)
    expect(can(dispatcher, 'create', 'load')).toBe(true)
    expect(can(dispatcher, 'update', 'load')).toBe(true)
    expect(can(dispatcher, 'update', 'dispatch')).toBe(true)
    expect(can(dispatcher, 'read', 'truck')).toBe(true)
    expect(can(dispatcher, 'read', 'driver')).toBe(true)
  })

  it('cannot see money anywhere it might appear', () => {
    for (const resource of [
      'invoice',
      'receivable',
      'payment',
      'settlement',
      'expense',
      'fuel',
      'load.financials',
      'driver.pay',
    ] as const) {
      for (const action of ACTIONS) {
        expect(can(dispatcher, action, resource), `${resource}:${action}`).toBe(
          false,
        )
      }
    }
  })

  it('cannot change the fleet or the users', () => {
    expect(can(dispatcher, 'create', 'truck')).toBe(false)
    expect(can(dispatcher, 'delete', 'driver')).toBe(false)
    expect(can(dispatcher, 'read', 'user')).toBe(false)
    expect(can(dispatcher, 'read', 'auditLog')).toBe(false)
  })

  // OWNER'S RULINGS, 2026-10-10 (GAPS 15, 16): record, never review.
  it('records a cargo claim and a roadside inspection, and edits neither', () => {
    expect(can(dispatcher, 'read', 'claim')).toBe(true)
    expect(can(dispatcher, 'create', 'claim')).toBe(true)
    expect(can(dispatcher, 'update', 'claim')).toBe(false)
    expect(can(dispatcher, 'delete', 'claim')).toBe(false)
    expect(can(dispatcher, 'read', 'inspection')).toBe(true)
    expect(can(dispatcher, 'create', 'inspection')).toBe(true)
    expect(can(dispatcher, 'update', 'inspection')).toBe(false)
    expect(can(dispatcher, 'delete', 'inspection')).toBe(false)
    // DataQs is the challenge safety files; recording a claim does not open it.
    expect(can(dispatcher, 'read', 'dataQs')).toBe(false)
  })

  // GAPS 13, 14: the code was right, the matrix moved.
  it('reads authorities and does not create roster', () => {
    expect(can(dispatcher, 'read', 'company')).toBe(true)
    expect(can(dispatcher, 'update', 'company')).toBe(false)
    for (const resource of ['truck', 'trailer', 'driver'] as const) {
      expect(can(dispatcher, 'create', resource), resource).toBe(false)
    }
  })

  // OWNER'S RULING, 2026-10-10 (GAPS 17): 49 CFR Part 40 confidentiality —
  // the random pool's selection lists are owner/safety only. Not read, not
  // anything: a dispatcher learns nothing about who was selected.
  it('cannot see the drug and alcohol random pool at all', () => {
    for (const action of ACTIONS) {
      expect(can(dispatcher, action, 'randomTesting'), action).toBe(false)
    }
    // The roles that run the programme still can.
    expect(can(session('OWNER'), 'read', 'randomTesting')).toBe(true)
    expect(can(session('MANAGER'), 'read', 'randomTesting')).toBe(true)
  })
})

// OWNER'S RULING ON GAPS 18, 2026-10-11 (§6.9): the pool is owner/safety
// only; its numbers are a resource of their own.
describe('the random pool and its summary', () => {
  it('owner and safety only for the pool — accounting refused too', () => {
    const pool = ROLES.filter((role) =>
      can(session(role), 'read', 'randomTesting'),
    )
    expect(pool.sort()).toEqual(['ADMIN', 'MANAGER', 'OWNER'])
  })

  it('the counts-only summary for owner, admin, manager and accounting', () => {
    const summary = ROLES.filter((role) =>
      can(session(role), 'read', 'randomTesting.summary'),
    )
    expect(summary.sort()).toEqual(['ACCOUNTING', 'ADMIN', 'MANAGER', 'OWNER'])
  })
})

// OWNER'S RULINGS ON GAPS 19–22, 2026-10-11 (§6.8).
describe('the six-role sweep’s four rulings', () => {
  // 19: the file is safety's. Accounting reads the certificates it is built
  // from, which is exactly why the file needs a permission of its own.
  it('the DQF for the fleet and safety roles, never accounting or a driver', () => {
    const dqf = ROLES.filter((role) => can(session(role), 'read', 'dqf'))
    expect(dqf.sort()).toEqual(['ADMIN', 'DISPATCHER', 'MANAGER', 'OWNER'])
    expect(can(session('ACCOUNTING'), 'read', 'compliance')).toBe(true)
  })

  // 21: accounting opens trailers the way it opens trucks — read only.
  it('accounting reads trailers and writes none', () => {
    const accounting = session('ACCOUNTING')
    expect(can(accounting, 'read', 'trailer')).toBe(true)
    for (const action of ['create', 'update', 'delete'] as const) {
      expect(can(accounting, action, 'trailer'), action).toBe(false)
    }
  })

  // 20 and 22 moved the matrix, so these pin the code it moved to.
  // The two pages' own guards: `/brokers/new` asks `customer:create`,
  // `/receivables/factoring` asks `receivable:update`.
  it('accounting creates a broker; a manager does not factor', () => {
    expect(can(session('ACCOUNTING'), 'create', 'customer')).toBe(true)
    expect(can(session('MANAGER'), 'update', 'receivable')).toBe(false)
    expect(can(session('ACCOUNTING'), 'update', 'receivable')).toBe(true)
  })
})

describe('the accounting boundary', () => {
  const accounting = session('ACCOUNTING')

  it('can do the money work', () => {
    expect(can(accounting, 'create', 'invoice')).toBe(true)
    expect(can(accounting, 'approve', 'settlement')).toBe(true)
    expect(can(accounting, 'read', 'load.financials')).toBe(true)
    expect(can(accounting, 'read', 'driver.pay')).toBe(true)
    // An invoice is built from a load, so reading loads is necessary.
    expect(can(accounting, 'read', 'load')).toBe(true)
  })

  it('does not dispatch or change the fleet', () => {
    expect(can(accounting, 'create', 'load')).toBe(false)
    expect(can(accounting, 'update', 'dispatch')).toBe(false)
    expect(can(accounting, 'create', 'truck')).toBe(false)
  })
})

describe('the manager boundary', () => {
  const manager = session('MANAGER')

  it('watches the numbers without moving them', () => {
    expect(can(manager, 'read', 'invoice')).toBe(true)
    expect(can(manager, 'read', 'load.financials')).toBe(true)
    expect(can(manager, 'create', 'invoice')).toBe(false)
    expect(can(manager, 'approve', 'settlement')).toBe(false)
    expect(can(manager, 'delete', 'payment')).toBe(false)
  })

  it('runs operations and fleet', () => {
    expect(can(manager, 'create', 'load')).toBe(true)
    expect(can(manager, 'create', 'truck')).toBe(true)
  })
})

describe('DRIVER', () => {
  const driver = session('DRIVER')

  it('has nothing at all in the operator application', () => {
    for (const resource of RESOURCES) {
      if (resource.startsWith('portal.')) continue
      for (const action of ACTIONS) {
        expect(can(driver, action, resource), `${resource}:${action}`).toBe(
          false,
        )
      }
    }
  })

  it('has only its own portal surfaces', () => {
    expect(can(driver, 'read', 'portal.load')).toBe(true)
    expect(can(driver, 'create', 'portal.document')).toBe(true)
    expect(can(driver, 'read', 'portal.settlement')).toBe(true)
    expect(can(driver, 'delete', 'portal.settlement')).toBe(false)
  })

  it('is the only role holding portal permissions', () => {
    for (const role of ROLES) {
      if (role === 'DRIVER') continue
      expect(can(session(role), 'read', 'portal.load'), role).toBe(false)
    }
  })
})

describe('permission overrides', () => {
  it('grants a named extra to one person', () => {
    // The schema's stated example: a dispatcher trusted with load margin.
    const trusted = session('DISPATCHER', { grant: ['load.financials:read'] })
    expect(can(trusted, 'read', 'load.financials')).toBe(true)
    // ...and nothing else came with it.
    expect(can(trusted, 'read', 'invoice')).toBe(false)
    expect(can(trusted, 'read', 'driver.pay')).toBe(false)
  })

  it('revokes from a role that otherwise has it', () => {
    const limited = session('ACCOUNTING', { revoke: ['settlement:approve'] })
    expect(can(limited, 'approve', 'settlement')).toBe(false)
    expect(can(limited, 'create', 'invoice')).toBe(true)
  })

  it('lets revoke win over grant', () => {
    const contradictory = session('DISPATCHER', {
      grant: ['invoice:read'],
      revoke: ['invoice:read'],
    })
    expect(can(contradictory, 'read', 'invoice')).toBe(false)
  })

  it('ignores a malformed override rather than failing open', () => {
    const nonsense = session('DISPATCHER', {
      grant: ['not-a-permission' as Permission],
    })
    expect(can(nonsense, 'read', 'invoice')).toBe(false)
  })
})

describe('permissionsOf', () => {
  it('is empty for nobody and non-empty for everybody', () => {
    for (const role of ROLES) {
      expect(permissionsOf(session(role)).length, role).toBeGreaterThan(0)
    }
  })

  it('never returns a permission can() would deny', () => {
    for (const role of ROLES) {
      for (const permission of permissionsOf(session(role))) {
        const separator = permission.lastIndexOf(':')
        const resource = permission.slice(0, separator) as Resource
        const action = permission.slice(separator + 1) as Action
        expect(
          can(session(role), action, resource),
          `${role} ${permission}`,
        ).toBe(true)
      }
    }
  })

  it('gives a dispatcher strictly fewer permissions than a manager', () => {
    expect(permissionsOf(session('DISPATCHER')).length).toBeLessThan(
      permissionsOf(session('MANAGER')).length,
    )
  })
})

describe('navigationFor', () => {
  it('shows an owner all twelve groups', () => {
    // DATATRUCK'S GROUPS SINCE 2026-11-16 (§6.2): Dashboard under no heading,
    // then ten. Six before that (2026-09-28), when `money` had become
    // Accounting and Payroll. The order is the order the sidebar renders, and
    // asserting the whole list is what makes a group added in the middle a
    // failure rather than a surprise.
    expect(navigationFor(session('OWNER')).map((group) => group.key)).toEqual([
      'home',
      'loads',
      'planning',
      'billing',
      'payroll',
      'customers',
      'safety',
      'fleet',
      'maintenance',
      'hr',
      // The Dushanbe office, after HR and before Admin (§6.12, v11.68).
      'office',
      'admin',
    ])
  })

  it('never shows a dispatcher an empty Billing heading', () => {
    // §7, stated as a UI rule but enforced here: a group with no permitted
    // child does not render at all. Rendering the heading and hiding the items
    // tells someone exactly what they are missing.
    const groups = navigationFor(session('DISPATCHER'))
    expect(groups.map((group) => group.key)).toEqual([
      'home',
      'loads',
      'planning',
      'customers',
      'safety',
      'fleet',
      'maintenance',
      'hr',
    ])
    expect(groups.find((group) => group.key === 'billing')).toBeUndefined()
  })

  it('drops individual items too, not just whole groups', () => {
    // A MANAGER reads invoices, payments and reports but does not hold
    // `receivable:update`, so Billing keeps three entries and loses Factoring
    // (ruled 22). And an ADMIN-only entry leaves HR Management with Drivers
    // alone for a dispatcher, who holds `document:read` and not `report:read`.
    const billing = navigationFor(session('MANAGER')).find(
      (g) => g.key === 'billing',
    )
    expect(billing?.items.map((item) => item.key)).toEqual([
      'invoices',
      'payments',
      'reports',
    ])
    const hr = navigationFor(session('DISPATCHER')).find((g) => g.key === 'hr')
    expect(hr?.items.map((item) => item.key)).toEqual(['drivers'])

    // The permission half of that is still true and still worth asserting,
    // separately from the built half — the two filters must not be confused
    // for each other.
    expect(can(session('DISPATCHER'), 'read', 'document')).toBe(true)
    expect(can(session('DISPATCHER'), 'read', 'report')).toBe(false)
  })

  it('shows accounting the Billing group but not Admin', () => {
    const keys = navigationFor(session('ACCOUNTING')).map((group) => group.key)
    expect(keys).toContain('billing')
    expect(keys).not.toContain('admin')
  })

  // ── THE FIVE PAGES, AND CHARGES IS THE ONE WITH ITS OWN PERMISSION ──────
  //
  // §6.2's table is five destinations. Charges is `driver.pay` + update rather
  // than `settlement` + read, because it is what comes off one driver's cheque —
  // the same resource the driver page guards its deduction editor with. A role
  // that may read a batch total does not thereby get to see somebody's insurance
  // instalment, and asserting the LIST here is what stops the next entry being
  // added under whatever permission was nearest.
  it('offers accounting the four money-in pages', () => {
    // Factoring joined Billing on 2026-11-16 — ruled 22, Accounting's.
    const group = navigationFor(session('ACCOUNTING')).find(
      (candidate) => candidate.key === 'billing',
    )
    expect(group?.items.map((item) => item.key)).toEqual([
      'invoices',
      'payments',
      'reports',
      'factoring',
    ])
  })

  it('offers payroll the three money-out pages', () => {
    // CHARGES IS `driver.pay` AND THE OTHER TWO SPLIT: batches is `settlement`
    // (a run's totals), statements is `driver.pay` (one person's money). A role
    // holding only `settlement` therefore sees Batches and neither of the rest,
    // which is the item filter working inside a group that survives.
    const group = navigationFor(session('ACCOUNTING')).find(
      (candidate) => candidate.key === 'payroll',
    )
    expect(group?.items.map((item) => item.key)).toEqual([
      'batches',
      'statements',
      'charges',
    ])
  })

  it('shows a dispatcher neither money group', () => {
    const keys = navigationFor(session('DISPATCHER')).map((group) => group.key)
    expect(keys).not.toContain('billing')
    expect(keys).not.toContain('payroll')
  })

  // ── WHO MAY CHANGE A CHARGE IS NOT WHO MAY SEE ONE ──────────────────────
  //
  // THREE POSITIONS IN ONE DAY, and the sequence is the point. The Charges nav
  // entry was first gated on `driver.pay:update`, and this suite caught what
  // that meant: OWNER and ADMIN only, so the page whose whole purpose is the
  // accountant's Monday question was invisible to ACCOUNTING. The entry moved to
  // `driver.pay:read` with the editors on `update`, and the remaining oddity —
  // an accountant who could see every charge and change none — was flagged as a
  // question about the ROLE rather than answered by a screen.
  //
  // The owner answered it: ACCOUNTING holds `driver.pay:update` as of
  // 2026-09-28, and MANAGER as of 2026-11-23 (Uktam item 1, TMS v11.51),
  // reversing §1's "a manager reads what a driver is paid and does not set it".
  it('lets a manager see and set what a driver is paid', () => {
    expect(can(session('MANAGER'), 'read', 'driver.pay')).toBe(true)
    expect(can(session('MANAGER'), 'update', 'driver.pay')).toBe(true)
  })

  it('lets accounting set them, which is the whole of the ruling', () => {
    expect(can(session('ACCOUNTING'), 'read', 'driver.pay')).toBe(true)
    expect(can(session('ACCOUNTING'), 'update', 'driver.pay')).toBe(true)
  })

  it('gives OWNER, ADMIN, MANAGER and ACCOUNTING the write side, and nobody else', () => {
    for (const role of ['OWNER', 'ADMIN', 'MANAGER', 'ACCOUNTING'] as const) {
      expect(can(session(role), 'update', 'driver.pay'), role).toBe(true)
    }
    for (const role of ['DISPATCHER', 'DRIVER'] as const) {
      expect(can(session(role), 'update', 'driver.pay'), role).toBe(false)
    }
    // A DISPATCHER SEES NO DRIVER PAY AT ALL, which is the older rule and is not
    // touched by widening the write side.
    expect(can(session('DISPATCHER'), 'read', 'driver.pay')).toBe(false)
  })

  it('shows a driver nothing', () => {
    expect(navigationFor(session('DRIVER'))).toEqual([])
    expect(navigationFor(null)).toEqual([])
  })

  it('labels everything with an i18n key, never literal text', () => {
    // EN, RU and FA from the first component. Retrofitting this cost a
    // session on the portal.
    for (const group of navigationFor(session('OWNER'))) {
      // Dashboard's and the Dushanbe office's (v11.77) are the groups drawn
      // under no heading — and no other.
      if (group.key === 'home' || group.key === 'office')
        expect(group.labelKey).toBeNull()
      else expect(group.labelKey).toMatch(/^nav\./)
      for (const item of group.items) {
        expect(item.labelKey).toMatch(/^nav\./)
        expect(item.href).toMatch(/^\//)
      }
    }
  })
})

describe('the shell’s own precondition', () => {
  // §6.3 puts a company filter on every operator screen and the app shell
  // reads the authority names to build it. A role that can sign in and cannot
  // read a company name gets ForbiddenError from the LAYOUT, on every page —
  // which is what a DISPATCHER got until the Phase 2 acceptance run typed
  // /trucks/new into the URL bar and got a 500 where it expected a 404.

  const OPERATOR_ROLES: Role[] = ROLES.filter((role) => role !== 'DRIVER')

  it.each(OPERATOR_ROLES)('%s can read a company name', (role) => {
    expect(can(session(role), 'read', 'company')).toBe(true)
  })

  it('and still cannot change one unless the role says so', () => {
    // The pair, per standing rule 11: the grant above is `read` and nothing
    // more, so this assertion is what proves it was not widened by accident.
    expect(can(session('DISPATCHER'), 'update', 'company')).toBe(false)
    expect(can(session('ACCOUNTING'), 'update', 'company')).toBe(false)
    expect(can(session('OWNER'), 'update', 'company')).toBe(true)
  })

  it('does not reach the driver portal', () => {
    // A separate shell with a separate vocabulary and no company filter.
    expect(can(session('DRIVER'), 'read', 'company')).toBe(false)
  })
})

describe('Phase 3 sweep: money on a non-money screen', () => {
  // `Truck.purchasePriceCents` and `Customer.creditLimitCents` existed as
  // columns with NO resource covering them, so every screen omitted them
  // rather than gating them — flag 5, and the reason verify-dispatcher asserts
  // their absence for an OWNER too. Now they are nameable.

  it('a dispatcher sees neither', () => {
    expect(can(session('DISPATCHER'), 'read', 'truck.financials')).toBe(false)
    expect(can(session('DISPATCHER'), 'read', 'customer.financials')).toBe(
      false,
    )
  })

  it.each<Role>(['OWNER', 'ADMIN', 'MANAGER', 'ACCOUNTING'])(
    '%s does',
    (role) => {
      expect(can(session(role), 'read', 'truck.financials')).toBe(true)
      expect(can(session(role), 'read', 'customer.financials')).toBe(true)
    },
  )

  it('and reading them is not writing them', () => {
    // The pair. MANAGER "watches the numbers but does not move money", so a
    // grant that quietly included update would contradict the role's own
    // description.
    expect(can(session('MANAGER'), 'update', 'truck.financials')).toBe(false)
    expect(can(session('ACCOUNTING'), 'update', 'customer.financials')).toBe(
      false,
    )
    expect(can(session('OWNER'), 'update', 'truck.financials')).toBe(true)
  })
})

describe('Phase 4 step 3: a work order and what it cost', () => {
  // §2.5, and the reason maintenance needed two resources rather than one: the
  // SERVICE is operational and the COST is money. A dispatcher planning around
  // a truck in the shop needs the first and has no use for the second.

  it('a dispatcher reads the work order', () => {
    expect(can(session('DISPATCHER'), 'read', 'maintenance')).toBe(true)
  })

  it('and cannot read what it cost', () => {
    // THE PAIR. Either assertion alone is satisfied by a mistake: granting
    // both would hide nothing, granting neither would hide the screen.
    expect(can(session('DISPATCHER'), 'read', 'truck.financials')).toBe(false)
  })

  it.each<Role>(['OWNER', 'ADMIN', 'MANAGER'])('%s reads both', (role) => {
    expect(can(session(role), 'read', 'maintenance')).toBe(true)
    expect(can(session(role), 'read', 'truck.financials')).toBe(true)
  })

  it('and a dispatcher cannot open one either', () => {
    // Reading is FLEET_READ; recording is FLEET_WRITE. A dispatcher who could
    // file a work order would be entering a cost they cannot see.
    expect(can(session('DISPATCHER'), 'create', 'maintenance')).toBe(false)
    expect(can(session('MANAGER'), 'create', 'maintenance')).toBe(true)
  })

  it('accounting reads the work order and the cost on it', () => {
    // §6 flag 7, resolved by the owner: accounting already held
    // `truck.financials`, so it could see a cost and could not open the screen
    // the cost was on. It reconciles the shop's invoice against what was
    // recorded, so it reads both halves.
    expect(can(session('ACCOUNTING'), 'read', 'maintenance')).toBe(true)
    expect(can(session('ACCOUNTING'), 'read', 'truck.financials')).toBe(true)
  })

  it('and records none of it', () => {
    // THE PAIR for that grant. Read-only: opening a work order is a shop act
    // and stays with FLEET_WRITE. Without this, a later `crud('maintenance')`
    // in the ACCOUNTING list would go unnoticed.
    expect(can(session('ACCOUNTING'), 'create', 'maintenance')).toBe(false)
    expect(can(session('ACCOUNTING'), 'update', 'maintenance')).toBe(false)
    expect(can(session('ACCOUNTING'), 'delete', 'maintenance')).toBe(false)
  })
})

describe('Phase 4 step 5: claims and DataQs', () => {
  // §2.5, verbatim: "Claims and DataQs: OWNER/ADMIN/MANAGER write, ACCOUNTING
  // reads." The role line is shorter than any existing bundle, so the grant is
  // its own — and that is exactly the kind of hand-written list that drifts.

  it.each<Role>(['OWNER', 'ADMIN', 'MANAGER'])('%s writes both', (role) => {
    expect(can(session(role), 'create', 'claim')).toBe(true)
    expect(can(session(role), 'update', 'claim')).toBe(true)
    expect(can(session(role), 'create', 'dataQs')).toBe(true)
    expect(can(session(role), 'update', 'dataQs')).toBe(true)
  })

  it('accounting reads them', () => {
    // It reserves against an open claim and reconciles what was paid on a
    // settled one.
    expect(can(session('ACCOUNTING'), 'read', 'claim')).toBe(true)
    expect(can(session('ACCOUNTING'), 'read', 'dataQs')).toBe(true)
  })

  it('and writes neither', () => {
    // THE PAIR. Filing a claim and moving a challenge are the safety desk's
    // acts; without this, a later `crud` in the ACCOUNTING list goes unnoticed.
    expect(can(session('ACCOUNTING'), 'create', 'claim')).toBe(false)
    expect(can(session('ACCOUNTING'), 'update', 'claim')).toBe(false)
    expect(can(session('ACCOUNTING'), 'create', 'dataQs')).toBe(false)
    expect(can(session('ACCOUNTING'), 'update', 'dataQs')).toBe(false)
  })

  it('a dispatcher records a claim but never moves one, and never sees a challenge', () => {
    // SUPERSEDED 2026-10-10 by the owner's ruling on GAPS 15. This read "a
    // dispatcher cannot even read one" — a claim carries an amount and a
    // dispute. The ruling keeps the dispute out of their hands and lets them in
    // at the start: they are the first to hear of a claim, so they open the
    // list and record it; amounts, status and settling stay with safety.
    expect(can(session('DISPATCHER'), 'read', 'claim')).toBe(true)
    expect(can(session('DISPATCHER'), 'create', 'claim')).toBe(true)
    expect(can(session('DISPATCHER'), 'update', 'claim')).toBe(false)
    expect(can(session('DISPATCHER'), 'read', 'dataQs')).toBe(false)
  })

  it('while still reading the inspection a challenge is written against', () => {
    // The pair's far side: gating the challenge must not gate the inspection.
    // An out-of-service order is a dispatch fact whatever is being disputed
    // about it.
    expect(can(session('DISPATCHER'), 'read', 'inspection')).toBe(true)
  })
})

describe('Phase 3 sweep: managing places', () => {
  // A dispatcher creates a Location by typing a stop, and corrects a dock's
  // timezone from the load screen. Both rode on `load:update` until now.

  it.each<Role>(['OWNER', 'ADMIN', 'MANAGER', 'DISPATCHER'])(
    '%s may manage places',
    (role) => {
      expect(can(session(role), 'create', 'location.manage')).toBe(true)
      expect(can(session(role), 'update', 'location.manage')).toBe(true)
    },
  )

  it('accounting does not', () => {
    // Not a slight: accounting never opens a load to fix a dock's timezone,
    // and a permission nobody uses is a permission nobody audits.
    expect(can(session('ACCOUNTING'), 'update', 'location.manage')).toBe(false)
  })

  it('and a driver may not touch any of the three', () => {
    for (const resource of [
      'truck.financials',
      'customer.financials',
      'location.manage',
    ] as const) {
      expect(can(session('DRIVER'), 'read', resource)).toBe(false)
    }
  })
})

describe('Phase 3 sweep: who sets a rate', () => {
  // §1: "Rates are entered by OWNER/ACCOUNTING — Step 1 makes that possible
  // on a booked load."

  it.each<Role>(['OWNER', 'ADMIN', 'ACCOUNTING'])('%s may set one', (role) => {
    expect(can(session(role), 'update', 'load.financials')).toBe(true)
  })

  it('a manager reads the number without setting it', () => {
    // "Runs the operation and watches the numbers, but does not move money."
    expect(can(session('MANAGER'), 'read', 'load.financials')).toBe(true)
    expect(can(session('MANAGER'), 'update', 'load.financials')).toBe(false)
  })

  it('a dispatcher cannot even read it', () => {
    expect(can(session('DISPATCHER'), 'read', 'load.financials')).toBe(false)
    expect(can(session('DISPATCHER'), 'update', 'load.financials')).toBe(false)
  })
})

describe('the sidebar only offers screens that exist', () => {
  // THE BUG THIS PREVENTS, reported from the parallel run: the sidebar listed
  // Dashboard, Calendar, Maintenance, Expenses, Fuel, Documents, Reports and
  // Settings, and not one of them had a page. Seven were 404s. Dashboard was
  // worse — `/` redirects to `/loads`, so clicking it looked like the sidebar
  // had lost track of where you were.
  //
  // The guard reads the FILESYSTEM rather than a list kept here, because a
  // list kept here is the same promise the nav was already making.

  const appDir = join(process.cwd(), 'src', 'app', '(app)')

  /** Does a route segment have a page? `/` is special — it has no page at all. */
  const hasPage = (href: string): boolean => {
    if (href === '/') return existsSync(join(appDir, 'page.tsx'))
    const segments = href.replace(/^\//, '').split('/')
    return existsSync(join(appDir, ...segments, 'page.tsx'))
  }

  const owner: AuthorizedSession = {
    userId: 'u',
    organizationId: 'o',
    role: 'OWNER',
    companyScopes: [],
  }

  it('every entry an OWNER is offered resolves to a real page', () => {
    // The OWNER sees the most, so this is the widest the sidebar ever gets.
    const missing = navigationFor(owner)
      .flatMap((group) => group.items)
      .filter((entry) => !hasPage(entry.href))
      .map((entry) => `${entry.key} -> ${entry.href}`)

    expect(missing, missing.join(', ')).toEqual([])
  })

  it('and every entry that does NOT resolve is marked with its phase', () => {
    // The other direction: an unbuilt screen must be hidden BY THE MARKER, not
    // by accident. Anything without a page and without `returnsIn` would be
    // offered the moment somebody granted its permission.
    const unmarked = NAVIGATION.flatMap((group) => group.items)
      .filter((entry) => !hasPage(entry.href) && entry.returnsIn === undefined)
      .map((entry) => entry.key)

    expect(unmarked, unmarked.join(', ')).toEqual([])
  })

  it('does not mark a screen that has in fact been built', () => {
    // The reverse mistake: a screen ships and nobody removes the marker, so it
    // stays invisible and the work is wasted.
    const stale = NAVIGATION.flatMap((group) => group.items)
      .filter((entry) => hasPage(entry.href) && entry.returnsIn !== undefined)
      .map((entry) => entry.key)

    expect(stale, stale.join(', ')).toEqual([])
  })

  it('keeps every group, because each still has a real screen in it', () => {
    // The ruling was "hide unbuilt entries, keep the group structure". If
    // hiding ever empties a group, the sidebar rearranges and this says so.
    expect(navigationFor(owner).map((group) => group.key)).toEqual([
      'home',
      'loads',
      'planning',
      'billing',
      'payroll',
      'customers',
      'safety',
      'fleet',
      'maintenance',
      'hr',
      'office',
      'admin',
    ])
  })

  it('offers Settings to the two roles that hold it, and no others', () => {
    // It stopped being an unbuilt marker at Phase 4 step 6 and became an
    // ordinary permission question. `organization:read` is OWNER and ADMIN —
    // invoice terms and the settlement week boundary are the owner's call, and
    // a MANAGER who could move the boundary could move every driver's pay
    // period without touching a pay rule.
    const offers = (role: Role) =>
      navigationFor({ ...owner, role })
        .flatMap((group) => group.items.map((entry) => entry.href))
        .includes('/settings')

    expect(offers('OWNER')).toBe(true)
    expect(offers('ADMIN')).toBe(true)
    expect(offers('MANAGER')).toBe(false)
    expect(offers('DISPATCHER')).toBe(false)
    expect(offers('ACCOUNTING')).toBe(false)
  })

  it('hides the unbuilt from every role, not just from the ones without rights', () => {
    // A screen nobody can open is not a permission question. If it were, an
    // OWNER would see it and a DISPATCHER would not, for two different reasons
    // that would eventually disagree.
    const roles: Role[] = [
      'OWNER',
      'ADMIN',
      'MANAGER',
      'DISPATCHER',
      'ACCOUNTING',
    ]
    for (const role of roles) {
      const offered = navigationFor({ ...owner, role }).flatMap((group) =>
        group.items.map((entry) => entry.href),
      )
      expect(offered.includes('/calendar'), role).toBe(false)
      expect(offered.includes('/'), role).toBe(false)
    }
  })
})

describe('adding an authority is the owner’s act', () => {
  // Phase 6 §7 flag 11. `Company.id` IS the authority every scoped query
  // filters by, and `maxCompanies` is what the plan sells — so creating one is
  // both a tenancy act and a billing one.
  const roles = [
    'OWNER',
    'ADMIN',
    'MANAGER',
    'DISPATCHER',
    'ACCOUNTING',
  ] as const

  it('OWNER and ADMIN may, and NOBODY ELSE', () => {
    const may = roles.filter((role) =>
      can(
        {
          role,
          organizationId: 'org',
          userId: 'u',
          companyScopes: [],
        } as never,
        'create',
        'company',
      ),
    )
    expect(may).toEqual(['OWNER', 'ADMIN'])
  })

  it('while every operator role may READ them, because the switcher does', () => {
    // The pair. `company:read` is deliberately broad — the topbar's authority
    // switcher is built from these rows for a dispatcher too — which is
    // exactly why the NAV entry is gated on `create` instead. A read-gated
    // entry put the whole Administration group in a dispatcher's sidebar.
    for (const role of roles) {
      expect(
        can(
          {
            role,
            organizationId: 'org',
            userId: 'u',
            companyScopes: [],
          } as never,
          'read',
          'company',
        ),
      ).toBe(true)
    }
  })

  it('and the Authorities entry is absent from a MANAGER’s sidebar', () => {
    const sidebar = (role: (typeof roles)[number]) =>
      navigationFor({
        role,
        organizationId: 'org',
        userId: 'u',
        companyScopes: [],
      } as never)
        .flatMap((group) => group.items)
        .map((item) => item.href)

    expect(sidebar('OWNER')).toContain('/companies')
    expect(sidebar('ADMIN')).toContain('/companies')
    expect(sidebar('MANAGER')).not.toContain('/companies')
    expect(sidebar('DISPATCHER')).not.toContain('/companies')
    expect(sidebar('ACCOUNTING')).not.toContain('/companies')
  })
})

describe('the Relay bulk import (Phase 6 §3a)', () => {
  const roles = [
    'OWNER',
    'ADMIN',
    'MANAGER',
    'DISPATCHER',
    'ACCOUNTING',
  ] as const

  const session = (role: (typeof roles)[number]) =>
    ({
      role,
      organizationId: 'org',
      userId: 'u',
      companyScopes: [],
    }) as never

  // THE SCREEN IS `load:create` AND NOTHING NEW. Importing forty-five loads is
  // booking forty-five loads; inventing an `import:create` permission would be
  // a second wall around the same act, and a role that held one and not the
  // other would be a role nobody could explain.
  it('is reachable by exactly the roles that may book a load', () => {
    const may = roles.filter((role) => can(session(role), 'create', 'load'))
    expect(may).toEqual(['OWNER', 'ADMIN', 'MANAGER', 'DISPATCHER'])
  })

  // The pair, and the one that matters: ACCOUNTING reads every load in the
  // system and may not create one, so the import screen 404s for them.
  it('is closed to ACCOUNTING, which reads loads and books none', () => {
    expect(can(session('ACCOUNTING'), 'read', 'load')).toBe(true)
    expect(can(session('ACCOUNTING'), 'create', 'load')).toBe(false)
  })

  // §1.3 — a DISPATCHER may run the import and must not see a rate in it. The
  // preview's money column and the linehaul the write sets are both decided by
  // this one answer.
  it('shows no money to a DISPATCHER who may run it', () => {
    expect(can(session('DISPATCHER'), 'create', 'load')).toBe(true)
    expect(can(session('DISPATCHER'), 'update', 'load.financials')).toBe(false)
    expect(can(session('OWNER'), 'update', 'load.financials')).toBe(true)
  })

  // The customer write the import makes on its way through. Every role that
  // may book a load already holds this for the create-on-miss broker field —
  // if that ever stopped being true, the import would fail at the first file.
  it('can create the Amazon Relay customer under its own permission', () => {
    for (const role of roles.filter((entry) =>
      can(session(entry), 'create', 'load'),
    )) {
      expect(can(session(role), 'create', 'customer')).toBe(true)
    }
  })
})

describe('the FMCSA lookup, per role', () => {
  const roles = [
    'OWNER',
    'ADMIN',
    'MANAGER',
    'DISPATCHER',
    'ACCOUNTING',
  ] as const

  const session = (role: (typeof roles)[number]) =>
    ({
      role,
      organizationId: 'org',
      userId: 'u',
      companyScopes: [],
    }) as never

  // TWO DOORS, TWO PERMISSIONS, and they are deliberately different widths.
  // The authority lookup fills in a carrier WE will book freight under and is
  // owner-gated; the broker lookup fills in somebody who will tender freight
  // and owe money, and a dispatcher adds those mid-booking.
  it('is owner-gated on the authority form', () => {
    const may = roles.filter((role) => can(session(role), 'create', 'company'))
    expect(may).toEqual(['OWNER', 'ADMIN'])
  })

  // THIS IS THE "WIDER HANDS" FLAG 24 PARKED THE RATE LIMIT AGAINST, and the
  // assertion that says the day arrived — wider than the flag guessed.
  //
  // `customer:create` is held by DISPATCHER because §9's create-on-miss needs
  // it, AND by ACCOUNTING, which holds RECORDS_WRITE because maintaining a
  // broker's billing email, payment terms and block is accounting's job. So
  // EVERY role reaches the broker lookup, where the authority lookup reaches
  // two. The budget in fmcsa-gate.ts is sized for this list, not for that one.
  it('is reachable by EVERY role on the broker form', () => {
    const may = roles.filter((role) => can(session(role), 'create', 'customer'))
    expect(may).toEqual([...roles])
  })

  // The pair that keeps the two doors honestly different widths: the role that
  // may add a broker from any screen still may not add an AUTHORITY.
  it('and none of that widens the authority door', () => {
    for (const role of ['MANAGER', 'DISPATCHER', 'ACCOUNTING'] as const) {
      expect(can(session(role), 'create', 'customer')).toBe(true)
      expect(can(session(role), 'create', 'company')).toBe(false)
    }
  })

  // A DISPATCHER may add a broker and may not edit one afterwards — the
  // asymmetry §9 chose. The lookup rides on create, so it follows the same
  // shape rather than quietly widening it.
  it('does not let the broker lookup imply broker EDITING', () => {
    expect(can(session('DISPATCHER'), 'create', 'customer')).toBe(true)
    expect(can(session('DISPATCHER'), 'update', 'customer')).toBe(false)
  })
})

describe('editing and retiring records, per role', () => {
  const roles = [
    'OWNER',
    'ADMIN',
    'MANAGER',
    'DISPATCHER',
    'ACCOUNTING',
  ] as const

  const session = (role: (typeof roles)[number]) =>
    ({
      role,
      organizationId: 'org',
      userId: 'u',
      companyScopes: [],
    }) as never

  // THE EDIT SCREEN IS THE SAME DOOR AS THE ADD SCREEN. Flag 11 gated adding
  // an authority on `company:create`; correcting one that already prints on
  // invoices, and deactivating one, are the same kind of act.
  it('gates the authority edit screen to OWNER and ADMIN', () => {
    const may = roles.filter((role) => can(session(role), 'update', 'company'))
    expect(may).toEqual(['OWNER', 'ADMIN'])
  })

  // The pair that makes the row link correct: every role READS companies for
  // the topbar switcher, so a row that linked on read would offer a MANAGER a
  // page that 404s.
  it('while every role still reads them for the switcher', () => {
    for (const role of roles) {
      expect(can(session(role), 'read', 'company')).toBe(true)
    }
  })

  it('and removing one is gated the same way', () => {
    const may = roles.filter((role) => can(session(role), 'delete', 'company'))
    expect(may).toEqual(['OWNER', 'ADMIN'])
  })

  // A DISPATCHER adds a broker mid-booking and cannot edit one afterwards —
  // the asymmetry §9 chose. The broker row still links for them, because the
  // detail page renders read-only rather than 404ing.
  it('lets a DISPATCHER read a broker they may not edit', () => {
    expect(can(session('DISPATCHER'), 'read', 'customer')).toBe(true)
    expect(can(session('DISPATCHER'), 'update', 'customer')).toBe(false)
    expect(can(session('DISPATCHER'), 'delete', 'customer')).toBe(false)
  })

  it('and reserves retiring a broker for the roles that maintain them', () => {
    const may = roles.filter((role) => can(session(role), 'delete', 'customer'))
    expect(may).toEqual(['OWNER', 'ADMIN', 'MANAGER', 'ACCOUNTING'])
  })
})
