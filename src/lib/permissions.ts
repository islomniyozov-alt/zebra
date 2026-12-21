import type { Role } from '@/generated/prisma/client'

// ---------------------------------------------------------------------------
// ONE PLACE WHERE PERMISSION IS DECIDED
//
// §7: every route and every server action calls `can`. No route decides its
// own permissions inline. The value of that rule is not tidiness — it is that
// when someone asks "can a dispatcher see driver pay", there is exactly one
// file that answers, and changing the answer changes it everywhere at once.
//
// A permission is `resource:action`. Resources are deliberately finer than
// tables where money is involved: `load` and `load.financials` are separate,
// because a dispatcher books loads all day and must never see the margin on
// them, and `driver` and `driver.pay` are separate for the same reason.
//
// Note what this file does NOT do. It answers "may this role do this kind of
// thing", not "may this user touch this row". Row scoping is two other
// mechanisms: the organization is enforced by Postgres (see tenancy.ts), and
// the operating authority is a filter (see companyScopeFilter). Conflating the
// three is how a check ends up looking sufficient while protecting nothing.
// ---------------------------------------------------------------------------

export const RESOURCES = [
  // Operations
  'dashboard',
  'dispatch',
  'load',
  'calendar',
  // Money visible on an operational surface. Separate on purpose.
  //
  // ── IT GOVERNS AMOUNTS, NOT THE EXISTENCE OF A RATE ──────────────────────
  //
  // A role without `load.financials` must never learn what a load pays: the
  // rate, the fuel surcharge, an accessorial figure, a margin, a total. Those
  // are left out of the payload entirely, never rendered and hidden.
  //
  // It does NOT hide the fact that a load HAS a rate. A dispatcher can already
  // see that freight is invoiced, that a statement paid it, and that a load
  // with no revenue is a data problem somebody must fix — and needs to.
  //
  // THE CASE THAT FORCED THE DISTINCTION, so this is not read as an abstract
  // principle: the Load Tracker (item 9, `src/lib/load-pipeline.ts`). On
  // direct-settled freight at POD_RECEIVED it says "Invoiced" when
  // `totalRevenueCents > 0` and "Delivered" when it is zero, so the word
  // itself carries one bit about whether a rate exists. No figure crosses to
  // the client — the strip receives one of five words.
  //
  // The alternative was gating the last two stages, which would have given the
  // same load two vocabularies: "Delivered" to a dispatcher and "Invoiced" to
  // a manager, on one screen, at one moment. The owner's ruling on item 9 was
  // ONE story, identical on every load, and a tracker whose story depends on
  // who is looking is not a tracker. So the line is drawn here instead, and it
  // is drawn at the amount.
  //
  // WHAT THIS DOES NOT LICENSE. "It's only a boolean" is not a general excuse.
  // A derived value is fine when it is something the role may act on anyway;
  // it is NOT fine when the boolean reconstructs the amount — a badge that
  // appears above $5,000, a sort order by margin, a "high value" flag. Each of
  // those leaks the figure through a side channel, and the figure is the thing
  // being protected. See PHASE-5-BRIEF flag 9.
  // ─────────────────────────────────────────────────────────────────────────
  'load.financials',
  // VOID, ONE LOAD OR MANY (TMS §6.7 v11.80, owner's brief 2026-12-21): any
  // number of loads, and Undo. OWNER and ADMIN by EVERYTHING, ACCOUNTING by
  // name. A role with `load:delete` and not this voids one uncrewed load at a
  // time (`voidScopeOf`, load-void.ts).
  'load.void',
  'driver.pay',
  // The other two money-on-a-non-money-screen fields, added in Phase 3's
  // sweep. Both existed as COLUMNS with no resource covering them, so they
  // were omitted from every payload rather than gated — see flag 5, and the
  // verify-dispatcher check that asserts the absence for an owner too.
  'truck.financials',
  'customer.financials',
  // Fleet
  'truck',
  'trailer',
  'driver',
  'maintenance',
  'compliance',
  // THE DRIVER QUALIFICATION FILE (49 CFR 391.51), owner's ruling on GAPS 19,
  // 2026-10-11: it is safety's, and accounting may not open it. It is BUILT
  // from compliance records, which accounting reads for insurance
  // certificates — so it needs a name of its own, or granting the
  // certificates grants the file. Read-only by nature: nothing about the
  // checklist is stored, so there is nothing to create or update.
  'dqf',
  // A roadside inspection is its own kind of record, not a compliance date: it
  // is an EVENT with violations hanging off it, it is what a DataQs challenge
  // is written against (§2.5, step 5), and an out-of-service order on it is a
  // dispatch fact. Naming it separately means the answer to "who may record an
  // inspection" is not welded to "who may renew a registration".
  'inspection',
  // The 49 CFR 390.15 accident register (item 14, owner's ruling
  // 2026-09-22). Named separately for the reason `inspection` is: who may
  // file an accident on the register is not the same question as who may
  // renew a registration, and welding them together answers the second
  // question by accident.
  //
  // IT IS NOT `claim` EITHER. An accident is linked to a claim when one
  // exists and is independent of it — most accidents on a register never
  // produce a claim, and a cargo claim never had an accident.
  'accident',
  // The 49 CFR 382.305 random testing programme (item 15). Named for the
  // same reason `accident` was on 2026-09-22 and `inspection` was before
  // it: running a random draw is not renewing a registration, and welding
  // them together answers the second question by accident.
  //
  // THE DRAW IS THE REASON IT MATTERS MORE HERE THAN ELSEWHERE. A person
  // who can re-run a draw until they like the names has defeated the
  // programme, and §382.305's whole subject is that nobody can. That is a
  // narrower permission than "may edit safety records".
  'randomTesting',
  // THE PROGRAMME'S NUMBERS, WITHOUT ITS PEOPLE (§6.9, owner's ruling on GAPS
  // 18, 2026-10-11). Pool size, selections and tests completed per quarter —
  // counts only. Its own resource so that granting the summary can never
  // grant the pool, whose selection lists are owner/safety only (Part 40).
  'randomTesting.summary',
  // Claims and DataQs challenges. §2.5 gives them their own role line —
  // OWNER/ADMIN/MANAGER write, ACCOUNTING reads — which is neither FLEET_* nor
  // MONEY_*, so they are named here and granted explicitly below.
  'claim',
  'dataQs',
  // Money
  'invoice',
  'receivable',
  'payment',
  'settlement',
  'expense',
  'fuel',
  // THE DUSHANBE OFFICE'S CASH BOOK (TMS §6.12, owner's brief 2026-12-17).
  // NOT `expense`: that is the US side's money, Accounting's, and the brief
  // keeps the two apart — a role that may read one must not thereby read the
  // other. One resource for the whole section: expenses, staff pay, summary.
  'office',
  // THE CASH FUND (TMS §6.12 v11.73, owner's brief 2026-12-19): cash
  // brought into the office, and the Cash block on Overview. OWNER and ADMIN
  // hold it through EVERYTHING; OFFICE does not — the one part of the section
  // the office's own role is refused. Its own name so that `office` can
  // never grant it.
  'office.funding',
  // Records
  'customer',
  'document',
  'report',
  // Places. A dispatcher creates them by typing a stop (create-on-miss) and
  // corrects a timezone from the load screen; that is management of reference
  // data and it deserves naming rather than riding on `load:update`.
  'location.manage',
  // Admin
  'user',
  'company',
  // Removing a RETIRED authority (TMS §6.3 v11.40; owner's ruling
  // 2026-11-21): the OWNER's alone, so ADMIN is filtered from its `delete`
  // below. Its own name so that `company:delete` — an ADMIN removing a
  // working authority entered by mistake — is not narrowed by it.
  'company.retired',
  'organization',
  'integration',
  'auditLog',
  // Driver portal. A separate vocabulary so that granting a driver anything
  // in the operator application takes a deliberate act, not an oversight.
  'portal.load',
  'portal.document',
  'portal.settlement',
] as const

export type Resource = (typeof RESOURCES)[number]

export const ACTIONS = [
  'read',
  'create',
  'update',
  'delete',
  'approve',
  'export',
] as const

export type Action = (typeof ACTIONS)[number]

export type Permission = `${Resource}:${Action}`

export interface PermissionOverrides {
  /** Added on top of the role. */
  grant?: Permission[]
  /** Removed from the role. Wins over `grant`. */
  revoke?: Permission[]
}

/**
 * What `can` needs to know. A real session satisfies this, and so does a
 * literal in a test — which is the point, since the alternative is a
 * permission suite that can only run against a database.
 */
export interface AuthorizedSession {
  userId: string
  organizationId: string
  role: Role
  companyScopes: readonly string[]
  permissionOverrides?: PermissionOverrides | null
}

const read = (resource: Resource): Permission[] => [`${resource}:read`]

const crud = (resource: Resource): Permission[] => [
  `${resource}:read`,
  `${resource}:create`,
  `${resource}:update`,
  `${resource}:delete`,
]

// ---------------------------------------------------------------------------
// THE SHELL'S OWN PRECONDITION.
//
// §6.3 gives every operator screen a company filter, and the app shell reads
// the authority names to build it. So every role that can open the application
// at all needs `company:read` — without it the shell's own query throws
// ForbiddenError on EVERY page, which is what a DISPATCHER got until the
// Phase 2 acceptance run went looking. It reads the NAME of an authority, not
// its settings; `company:update` stays where it was.
//
// The DRIVER role is deliberately not given it: the portal is a separate shell
// with a separate vocabulary and no company filter.
const SHELL_READ: Permission[] = [...read('company')]

const OPERATIONS_READ: Permission[] = [
  ...read('dashboard'),
  ...read('dispatch'),
  ...read('load'),
  ...read('calendar'),
]

const OPERATIONS_WRITE: Permission[] = [
  ...crud('load'),
  'dispatch:update',
  ...crud('calendar'),
]

const FLEET_READ: Permission[] = [
  ...read('truck'),
  ...read('trailer'),
  ...read('driver'),
  ...read('maintenance'),
  ...read('compliance'),
  // The file a driver is qualified on, which a dispatcher checks before
  // handing them a load. In FLEET_READ and not in ACCOUNTING (GAPS 19).
  ...read('dqf'),
  // A DISPATCHER reads inspections for the same reason they read compliance
  // dates (§2.5): a driver placed out of service at a scale house is the fact
  // that decides what happens to the load they are under.
  ...read('inspection'),
  // A DISPATCHER reads the register for the same reason they read an
  // out-of-service order: a driver who put a truck in a ditch last month
  // is context for what they are handed today.
  ...read('accident'),
  // NOT the random pool. Owner's ruling, 2026-10-10 (GAPS 17): under 49 CFR
  // Part 40 confidentiality, selection lists are owner/safety only. It used to
  // be read here "so a dispatcher can see a driver sitting on an unresolved
  // selection", which is exactly the disclosure the rule forbids. The roles
  // that test (FLEET_WRITE's `crud('randomTesting')`) keep it.
]

const FLEET_WRITE: Permission[] = [
  ...crud('truck'),
  ...crud('trailer'),
  ...crud('driver'),
  ...crud('maintenance'),
  ...crud('compliance'),
  ...crud('inspection'),
  // Filing and voiding a register entry is the safety desk's act, and it
  // sits with the same people who record an inspection.
  ...crud('accident'),
  ...crud('randomTesting'),
]

/**
 * Money that appears on a FLEET or RECORDS screen rather than a money screen.
 *
 * Held apart from MONEY_READ because the roles differ: accounting needs a
 * customer's credit limit to decide whether to haul for them, and a manager
 * needs a truck's purchase price to talk about the fleet — while neither
 * implies the invoice ledger.
 */
const EMBEDDED_MONEY_READ: Permission[] = [
  ...read('truck.financials'),
  ...read('customer.financials'),
]

const MONEY_READ: Permission[] = [
  ...read('invoice'),
  ...read('receivable'),
  ...read('payment'),
  ...read('settlement'),
  ...read('expense'),
  ...read('fuel'),
  ...read('load.financials'),
  ...read('driver.pay'),
]

/**
 * Entering what a load is worth.
 *
 * §1: "Rates are entered by OWNER/ACCOUNTING." A MANAGER reads the number and
 * does not set it; a DISPATCHER never sees it at all.
 */
const RATE_ENTRY: Permission[] = [
  'load.financials:update',
  'load.financials:create',
]

const MONEY_WRITE: Permission[] = [
  ...crud('invoice'),
  ...crud('payment'),
  ...crud('settlement'),
  ...crud('expense'),
  ...crud('fuel'),
  // Factoring terms. Who each authority sells its invoices to, and at what
  // advance and fee — configuration that lives under receivables because that
  // is the number it changes. A MANAGER reads the aging through MONEY_READ and
  // does not renegotiate the terms behind it.
  //
  // Create and update only: nothing deletes a factor, and granting an action
  // no screen performs is a claim nobody ever checks.
  'receivable:create',
  'receivable:update',
  'invoice:export',
  'receivable:export',
  'settlement:approve',
  'invoice:approve',
]

/**
 * Claims and DataQs challenges (§2.5).
 *
 * Deliberately NOT in FLEET_READ: a claim carries an amount and a dispute, and
 * a dispatcher who books the next load has no part in either. §2.5 names the
 * roles exactly — OWNER/ADMIN/MANAGER write, ACCOUNTING reads — and that is a
 * shorter list than any existing bundle, so it gets its own.
 */
const CLAIMS_READ: Permission[] = [...read('claim'), ...read('dataQs')]

const CLAIMS_WRITE: Permission[] = [...crud('claim'), ...crud('dataQs')]

const RECORDS_READ: Permission[] = [
  ...read('customer'),
  ...read('document'),
  ...read('report'),
]

const RECORDS_WRITE: Permission[] = [...crud('customer'), ...crud('document')]

const ALL_PERMISSIONS: Permission[] = RESOURCES.flatMap((resource) =>
  ACTIONS.map((action): Permission => `${resource}:${action}`),
)

/** Every non-portal permission. What OWNER holds. */
const EVERYTHING: Permission[] = ALL_PERMISSIONS.filter(
  (permission) => !permission.startsWith('portal.'),
)

const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  OWNER: new Set(EVERYTHING),

  // Everything an owner can do except dissolving the tenant itself.
  // And except removing a retired authority, the owner's ruling of
  // 2026-11-21 (TMS §6.3 v11.40).
  ADMIN: new Set(
    EVERYTHING.filter(
      (p) => p !== 'organization:delete' && p !== 'company.retired:delete',
    ),
  ),

  // Runs the operation and watches the numbers, but does not move money.
  MANAGER: new Set<Permission>([
    ...SHELL_READ,
    ...EMBEDDED_MONEY_READ,
    'location.manage:read',
    'location.manage:create',
    'location.manage:update',
    ...OPERATIONS_READ,
    ...OPERATIONS_WRITE,
    ...FLEET_READ,
    ...FLEET_WRITE,
    // The safety desk runs the pool (FLEET_WRITE), so it reads its summary.
    ...read('randomTesting.summary'),
    ...CLAIMS_READ,
    ...CLAIMS_WRITE,
    ...MONEY_READ,
    // ── A MANAGER SETS WHAT A DRIVER IS PAID ───────────────────────────────
    //
    // Owner's ruling 2026-11-23 (Uktam item 1, TMS v11.51), reversing §1's
    // "a manager reads what a driver is paid and does not set it": pay rules
    // are changed from the driver's Accounting tab by OWNER, ADMIN, MANAGER
    // and ACCOUNTING. Pay-to, standing deductions and charges share the
    // permission and come with it.
    'driver.pay:update',
    ...RECORDS_READ,
    ...RECORDS_WRITE,
    'report:export',
    // ── `auditLog:read` REMOVED FROM MANAGER, 2026-10-04 ─────────────────
    //
    // The grant existed and NOTHING read it: there was no audit screen, so it
    // granted access to a resource with no surface. Giving it one made the
    // question real, and the answer is OWNER and ADMIN — an audit trail is where
    // you look to find out what an operator did, and a manager is an operator.
    //
    // RESTORING IT IS ONE LINE here if the owner wants managers to have it.
    // Nothing else in the application reads this resource, so this narrowing
    // cannot break a screen; what it changes is who may open /audit.
  ]),

  // The 6am user. Books loads, assigns trucks, chases PODs. Sees no margin,
  // no driver pay, and nothing under Money — which is why the Money nav group
  // does not render for them at all.
  DISPATCHER: new Set<Permission>([
    ...SHELL_READ,
    // Places, and deliberately NOT the two financial resources above. A
    // dispatcher types "Chicago, IL" into a stop and the place is created; a
    // dispatcher corrects a dock's timezone. Neither is money.
    'location.manage:read',
    'location.manage:create',
    'location.manage:update',
    ...OPERATIONS_READ,
    ...OPERATIONS_WRITE,
    ...FLEET_READ,
    // RECORDING, NOT REVIEWING. Owner's rulings, 2026-10-10 (GAPS 15, 16): the
    // dispatcher is the first to hear of a cargo claim and of a roadside
    // inspection, so they may open the list and record a new one. Amounts,
    // status and settling stay with safety: no `update`, no `delete`, and
    // nothing on DataQs, which is the challenge safety files.
    ...read('claim'),
    'claim:create',
    'inspection:create',
    ...read('customer'),
    'customer:create',
    ...read('document'),
    'document:create',
    'document:update',
  ]),

  // Invoices, applies payments, runs settlements. Reads operations because an
  // invoice is built from a load; does not dispatch.
  ACCOUNTING: new Set<Permission>([
    ...SHELL_READ,
    ...EMBEDDED_MONEY_READ,
    ...RATE_ENTRY,
    // ── SETTING WHAT COMES OFF A DRIVER'S CHEQUE ──────────────────────────
    //
    // Owner's ruling, 2026-09-28. `driver.pay:update` was OWNER and ADMIN only,
    // which the Accounting → Charges screen made visible: the page whose whole
    // purpose is the accountant's Monday question — "who is not paying
    // insurance" — was readable by ACCOUNTING and editable by neither of the
    // two roles that sit in that section all day.
    //
    // THE READ SIDE WAS ALREADY THEIRS. `driver.pay:read` is in MONEY_READ, so
    // this does not widen what ACCOUNTING can SEE by one field; it lets them
    // write the rows they were already looking at. Insurance, escrow and a loan
    // are the accountant's to set, and were reaching the database by hand or not
    // at all — the four replayed weeks on dev showed every statement's
    // deductions against Zebra's $0.00, which was this gap and not an engine one.
    //
    // MANAGER holds it too since 2026-11-23 (owner's ruling, TMS v11.51) —
    // see the MANAGER set above.
    'driver.pay:update',
    ...read('dashboard'),
    ...read('load'),
    ...read('calendar'),
    ...read('driver'),
    ...read('truck'),
    // Trailers the way trucks are: OPENED, never created or edited. Owner's
    // ruling on GAPS 21, 2026-10-11 — before it, both trailer pages refused
    // accounting while the truck pages beside them did not.
    ...read('trailer'),
    // READ-ONLY, deliberately. Accounting handles insurance certificates at
    // billing and factoring time, so it needs to see an expiry date — but
    // renewing one is a safety act, and `compliance:create/update/delete` stay
    // with the roles that hold FLEET_WRITE. Resolves PHASE-4-BRIEF.md §6
    // flag 5, which §2.5 left open.
    //
    // AND NOT THE DQF BUILT FROM THESE RECORDS: `dqf:read` is deliberately
    // absent (owner's ruling on GAPS 19, 2026-10-11).
    ...read('compliance'),
    // The same shape one step later, and the same ruling. Accounting already
    // holds `truck.financials`, so it could see a work order's cost and could
    // not open the screen the cost is on — it reconciles the shop's invoice
    // against what was recorded. Recording the work order stays with
    // FLEET_WRITE. Resolves §6 flag 7.
    ...read('maintenance'),
    // Read, from the brief itself rather than from a new ruling: §2.5 gives
    // ACCOUNTING read on claims and DataQs, and a DataQs challenge is "tied to
    // a roadside inspection/violation" (§1). Read on the challenge without read
    // on the thing it is written against would be a screen with a hole in it.
    ...read('inspection'),
    // And the register, read-only, for the reason the claim line below
    // gives: accounting reserves against an open claim, and the accident
    // is the occurrence the claim is about. Filing one is the safety
    // desk's act.
    ...read('accident'),
    // NOT THE POOL — ITS NUMBERS. Owner's ruling on GAPS 18, 2026-10-11:
    // accounting is asked for the year-end summary at insurance renewal, and
    // that is a count, not a list. The pool's selection lists are
    // owner/safety only under 49 CFR Part 40, so accounting reads the
    // counts-only summary (§6.9) and never `randomTesting` itself.
    ...read('randomTesting.summary'),
    // Read and not write, straight from §2.5. Accounting reserves against an
    // open claim and reconciles what was paid on a settled one; filing and
    // moving one is the safety desk's act.
    ...CLAIMS_READ,
    ...MONEY_READ,
    ...MONEY_WRITE,
    // Void any number of loads, and Undo (TMS §6.7 v11.80).
    'load.void:update',
    ...RECORDS_READ,
    ...RECORDS_WRITE,
    'report:export',
  ]),

  // THE DUSHANBE OFFICE AND NOTHING ELSE (TMS §6.12, brief D7). Not even
  // SHELL_READ: the shell stopped reading `company` in v10.93, so leaving it
  // out costs nothing and makes every other page — /companies included —
  // answer 404. /account needs no permission and stays reachable, as for
  // every role. tests/office-isolation.test.ts walks the pages to hold it.
  OFFICE: new Set<Permission>([...crud('office'), 'office:export']),

  // Nothing in the operator application. The portal is a separate shell and a
  // driver sees their own load, their own documents, their own settlement.
  DRIVER: new Set<Permission>([
    'portal.load:read',
    'portal.load:update',
    'portal.document:read',
    'portal.document:create',
    'portal.settlement:read',
  ]),
}

/**
 * The one authorization question in the application.
 *
 * Deny by default: an unknown role, a malformed permission or a missing
 * session all return false rather than throwing, because a route that forgets
 * to handle the error should still fail closed.
 */
export function can(
  session: AuthorizedSession | null | undefined,
  action: Action,
  resource: Resource,
): boolean {
  if (!session) return false

  const permission: Permission = `${resource}:${action}`
  const overrides = session.permissionOverrides

  // Revocation wins. A permission taken away from one person must not be
  // restorable by a role change nobody reviewed.
  if (overrides?.revoke?.includes(permission)) return false
  if (overrides?.grant?.includes(permission)) return true

  return ROLE_PERMISSIONS[session.role]?.has(permission) ?? false
}

/** Every permission a session actually holds. For debugging and for tests. */
export function permissionsOf(session: AuthorizedSession): Permission[] {
  return ALL_PERMISSIONS.filter((permission) => {
    // Resources contain dots but never colons, so this split is unambiguous.
    const separator = permission.lastIndexOf(':')
    const resource = permission.slice(0, separator) as Resource
    const action = permission.slice(separator + 1) as Action
    return can(session, action, resource)
  })
}

// ---------------------------------------------------------------------------
// NAVIGATION (§6.2)
//
// Nav is a permission question, so it is answered here rather than in a
// component. §7: a dispatcher without financial permission never sees an empty
// "Money" heading — groups render only where the user has at least one visible
// child. Doing that in CSS, or by rendering the group and hiding the items,
// leaks the shape of the application to someone who cannot use it.
//
// Labels are i18n keys, not text. EN, RU and FA from the first component.
// ---------------------------------------------------------------------------

export interface NavItem {
  key: string
  labelKey: string
  href: string
  resource: Resource
  action: Action
  /** Set only on screens that do not exist. Hidden until they do. */
  returnsIn?: string
}

export interface NavGroup {
  key: string
  /**
   * `null` for a group drawn under no heading: Dashboard's (§6.2) and the
   * Dushanbe office's one item (§6.12 v11.77).
   */
  labelKey: string | null
  /**
   * The heading's own destination, when the heading is a link (the Dushanbe
   * office's, v11.73). Shown only while the group has an entry the session
   * may open, and every such group's entries ask what its page asks.
   */
  href?: string
  items: NavItem[]
}

const item = (
  key: string,
  href: string,
  resource: Resource,
  action: Action = 'read',
): NavItem => ({ key, labelKey: `nav.${key}`, href, resource, action })

/**
 * A nav entry for a screen that DOES NOT EXIST YET.
 *
 * Kept in the list, hidden from the sidebar, and carrying the phase it returns
 * in as DATA rather than as a comment — so the label and the behaviour cannot
 * drift apart, and building the screen is a one-word edit back to `item`.
 *
 * The same ruling as the search box: a control that looks finished and does
 * nothing teaches a dispatcher the application is flaky, which costs more than
 * the missing feature. Worse here — `/` and `/calendar` are not even 404s.
 * Dashboard REDIRECTS TO LOADS, so clicking it looked like the sidebar had
 * lost track of where you were.
 *
 * `returnsIn` is free text because three of these are in no brief at all, and
 * "unassigned" is the honest answer rather than a phase invented to fill the
 * field.
 */
const unbuilt = (
  key: string,
  href: string,
  resource: Resource,
  returnsIn: string,
  action: Action = 'read',
): NavItem => ({
  key,
  labelKey: `nav.${key}`,
  href,
  resource,
  action,
  returnsIn,
})

// ── THE GROUPS ARE DATATRUCK'S (§6.2, amended 2026-11-16) ─────────────────
//
// Owner's ruling: the sidebar speaks the vocabulary RAM's and Dolphins' people
// read every day before Zebra. LABELS AND GROUPS ONLY — every href, resource
// and action below is the one it was, so no role reaches a page it did not
// reach before (§6.8 holds that, by route). The item KEYS are unchanged too:
// they name the destination, and the label is the i18n value under them.
//
// Where the products differ, Zebra's word stayed: Authorities (Datatruck has
// no twin), Payments (never "Bill"), and Charges under Payroll — Datatruck's
// Transactions are fuel, tolls and advances, and ours are driver deductions
// with free-text labels. Before this: Operations, Fleet, Accounting, Payroll,
// Records, Admin (2026-09-28), and Money before that.
export const NAVIGATION: readonly NavGroup[] = [
  // Dashboard stands alone at the top, under no heading.
  {
    key: 'home',
    labelKey: null,
    items: [item('dashboard', '/dashboard', 'dashboard')],
  },
  {
    key: 'loads',
    labelKey: 'nav.group.loads',
    items: [
      item('loads', '/loads', 'load'),
      // Mail waiting to become freight (Phase 6 §4 step 4). Gated on `create`
      // rather than `read`, because opening a row leads to the create form —
      // a queue a role cannot act on is a queue that should not be offered.
      item('incoming', '/loads/incoming', 'load', 'create'),
      // Phase 4 step 6 — the reading room over the pipeline, here because most
      // of its files are a load's. `document:read` is held by everyone who
      // uploads one, and the screen is permission-aware per ENTITY rather than
      // per role: a dispatcher sees the PODs they filed and not the settlement
      // PDFs beside them. See document-browser.ts.
      item('documents', '/documents', 'document'),
    ],
  },
  {
    key: 'planning',
    labelKey: 'nav.group.planning',
    items: [
      // Its own key so the label can say "Dispatch Board" while the page's
      // heading keeps `nav.dispatch`.
      item('dispatchBoard', '/dispatch', 'dispatch'),
      unbuilt('calendar', '/calendar', 'calendar', 'Phase 5'),
    ],
  },
  // ── BILLING AND PAYROLL: MONEY IN AND MONEY OUT (§6.2, split 2026-09-28) ──
  //
  // Two jobs and often two people. THE ORDER IS THE WEEK'S ORDER, not an
  // alphabet: money is invoiced, then it arrives, then it is paid out.
  {
    key: 'billing',
    labelKey: 'nav.group.billing',
    items: [
      item('invoices', '/accounting/invoices', 'invoice'),
      item('payments', '/accounting/payments', 'payment'),
      item('reports', '/accounting/reports', 'settlement'),
      // Ruled 22: Accounting's, not a manager's — `receivable:update`, the
      // check the page itself makes, so the entry and the page cannot disagree.
      item('factoring', '/receivables/factoring', 'receivable', 'update'),
      // §2.6: Expenses and Fuel move to Phase 5. Kept unbuilt rather than
      // dropped — the marker is data, so building one is a one-word edit.
      unbuilt('expenses', '/expenses', 'expense', 'Phase 5'),
      unbuilt('fuel', '/fuel', 'fuel', 'Phase 5'),
    ],
  },
  {
    key: 'payroll',
    labelKey: 'nav.group.payroll',
    items: [
      // DRIVER PAY IS THE BATCHES SCREEN, and carries Balances as a tab: both
      // are a run's totals. The week selector and the Tuesday strip live here,
      // because this is where somebody opens, refreshes and finalises a run.
      item('batches', '/payroll/batches', 'settlement'),
      // STATEMENTS EARNS ITS OWN DESTINATION rather than a tab under Batches.
      // It is the document a driver is handed, and it is what people arrive
      // looking for — `driver.pay`, because it is one person's money and not a
      // run's total.
      item('statements', '/payroll/statements', 'driver.pay'),
      // CHARGES IS `driver.pay`, NOT `settlement`: what comes off one driver's
      // cheque is the resource the driver page guards its deduction editor with,
      // and a role that may read a batch total does not thereby see somebody's
      // insurance instalment.
      //
      // READ HERE, UPDATE ON THE CONTROLS — the driver page's own split. As of
      // 2026-09-28 ACCOUNTING holds `driver.pay:update` too, so the editors are
      // reachable by the people who use them; the entry stays on `read` because
      // a MANAGER may still look.
      item('charges', '/payroll/charges', 'driver.pay'),
    ],
  },
  {
    key: 'customers',
    labelKey: 'nav.group.customers',
    // No Locations page exists, so Customers stands alone.
    items: [item('brokers', '/brokers', 'customer')],
  },
  {
    key: 'safety',
    labelKey: 'nav.group.safety',
    items: [
      // Compliance dates are OPERATIONAL, not financial: a dispatcher reads
      // them because they gate a real dispatch decision (§2.5). `compliance`
      // has been in FLEET_READ since Phase 1, so no permission changes.
      item('safety', '/safety', 'compliance'),
      // A tab of Safety until 2026-11-16; the same `dqf:read` its page checks.
      item('dqf', '/safety/dqf', 'dqf'),
    ],
  },
  {
    key: 'fleet',
    labelKey: 'nav.group.fleet',
    items: [
      item('trucks', '/trucks', 'truck'),
      item('trailers', '/trailers', 'trailer'),
      // A tab of Safety until 2026-11-16; the same `inspection:read` its page
      // checks. The route stays under /safety — labels and groups only.
      item('inspections', '/safety/inspections', 'inspection'),
    ],
  },
  {
    key: 'maintenance',
    labelKey: 'nav.group.maintenance',
    items: [
      // Phase 4 step 3. `maintenance` is in FLEET_READ, so a dispatcher gets
      // the screen — and not the cost column on it, which is
      // `truck.financials` and is decided by the page rather than by the nav.
      item('maintenance', '/maintenance', 'maintenance'),
    ],
  },
  {
    key: 'hr',
    labelKey: 'nav.group.hr',
    items: [
      item('drivers', '/drivers', 'driver'),
      // Moved from Admin on 2026-11-16; still `user:read`, OWNER and ADMIN.
      item('users', '/users', 'user'),
    ],
  },
  // THE DUSHANBE OFFICE (TMS §6.12). After HR and before Admin. OWNER, ADMIN
  // and OFFICE hold `office:read`; for OFFICE this is the whole sidebar.
  // ONE ITEM (v11.77, owner's brief 2026-12-20): no heading, no sub-items —
  // the page's two tabs, Cash book and Employees, are the rest. Lit on the
  // page and on an employee (the longest href the path sits under).
  {
    key: 'office',
    labelKey: null,
    items: [item('office', '/office', 'office')],
  },
  {
    key: 'admin',
    labelKey: 'nav.group.admin',
    items: [
      // Phase 6 §7 flag 11. GATED ON `create`, NOT `read`.
      //
      // Every operator role holds `company:read` — the authority switcher in
      // the topbar is built from those rows — so a read-gated entry here put
      // the whole Administration group in a dispatcher's sidebar, which the
      // permissions test caught on the first run. Managing authorities is
      // create work and OWNER/ADMIN hold it alone.
      item('companies', '/companies', 'company', 'create'),
      // Phase 4 step 6. `organization:update` is what the screen asks to save;
      // reading is `organization:read`, which OWNER and ADMIN hold and nobody
      // else does — settings decide invoice terms and the settlement week, and
      // both are the owner's call.
      item('settings', '/settings', 'organization'),
      // Admin → Audit. UAT: there was no Owner-facing way to see "who did what"
      // without a production connection string. `auditLog:read` already
      // existed as a resource and nothing read it; this is the screen it was
      // reserved for.
      item('audit', '/audit', 'auditLog'),
    ],
  },
]

/** Where an OFFICE member's day starts (TMS §6.12, brief D8). */
export const OFFICE_HOME = '/office'

/**
 * THE FIRST SCREEN AFTER SIGN-IN, by role — the one place that decides it.
 * A DRIVER goes to the portal (Phase 7 §9), an OFFICE member to the Dushanbe
 * office, everyone else to the dashboard. The sign-in action, the login page
 * and the dashboard all ask this, so the three cannot disagree.
 */
export function landingFor(role: Role): string {
  if (role === 'DRIVER') return '/portal'
  if (role === 'OFFICE') return OFFICE_HOME
  return '/dashboard'
}

/**
 * Where `/dashboard` (and `/`, which redirects to it) sends a role that may
 * not read it, or null for a 404. Only OFFICE is sent on — §6.8's Office
 * column says `redirect` — because the operator shell IS its home; a DRIVER
 * keeps the 404 its column says, and reaches the portal from sign-in.
 */
export function dashboardRedirectFor(role: Role): string | null {
  return role === 'OFFICE' ? landingFor(role) : null
}

/**
 * The navigation this session may see: entries that EXIST, filtered by
 * permission, then groups with nothing left in them dropped entirely.
 *
 * Unbuilt first, because a screen nobody can open is not a permission
 * question — hiding it from an OWNER and from a DISPATCHER for two different
 * reasons would be two bugs waiting to disagree.
 *
 * The GROUP STRUCTURE SURVIVES this: every group still has at least one real
 * screen in it, so the sidebar keeps its shape and nothing
 * rearranges when the missing screens land.
 */
export function navigationFor(
  session: AuthorizedSession | null | undefined,
): NavGroup[] {
  return NAVIGATION.map((group) => ({
    ...group,
    items: group.items.filter(
      (entry) =>
        entry.returnsIn === undefined &&
        can(session, entry.action, entry.resource),
    ),
  })).filter((group) => group.items.length > 0)
}
