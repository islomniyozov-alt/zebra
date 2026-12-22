import type {
  LoadBillingStatus,
  LoadOperationalStatus,
  Prisma,
} from '@/generated/prisma/client'
import { readyToInvoiceWhere } from './invoices'
import { loadSearchWhere } from './load-search'
import { tabWhere } from './load-tabs'
import { closedMissingCrewWhere } from './closed-record'
import { dateRange, type DateRange } from './date-range'
import {
  deliveryRangeWhere,
  pickupRangeWhere,
  viewWhere,
  type LoadViewName,
  type ViewContext,
} from './load-views'
import type { CompanyScopeFilter } from './tenancy'

// ---------------------------------------------------------------------------
// THE LOADS LIST'S WHERE, BUILT ONCE (TMS-DESIGN-SYSTEM.md §6.7, 2026-10-08).
//
// The page used to merge its filters with object spread. Two of them carry an
// `OR` — the reference search and the `unassigned` view — so whichever was
// spread last silently replaced the other, and `?view=unassigned&ref=T-1`
// ignored the search. Every part is now one element of an `AND`, and nothing
// can overwrite anything.
//
// The page, its chip counts, the export (§6.7 item 7) and the agreement tests
// all read this, so the list and the numbers describing it come from one place.
// ---------------------------------------------------------------------------

/**
 * The billing chip whose filter is a predicate rather than an enum value.
 *
 * Not a `LoadBillingStatus`: it is the same string the column happens to use,
 * but it selects through `readyToInvoiceWhere()`.
 */
export const READY = 'READY_TO_INVOICE'

/** The list's URL, read once. Absent means "not filtering on this". */
export interface LoadListParams {
  status?: string
  billing?: string
  company?: string
  ref: string
  /** One of the six tabs (§6.7, the second pass); absent is All loads. */
  tab?: string
  view?: string
  /** The Pickup date range (`?pu_from&pu_to`), or null. */
  pickup?: DateRange | null
  /** The Delivery date range (`?del_from&del_to`), or null. */
  delivery?: DateRange | null
  customer?: string
  driver?: string
  /**
   * `?voided=1` (TMS §6.7 v11.80): voided loads IN PLACE OF live ones, under
   * every other filter. The one switch on `deletedAt`, in both spellings.
   */
  voided?: boolean
  /**
   * `?crewClosed=1` (TMS §6.7 v11.83): closed records with no driver or no
   * truck — Filters → "Closed, missing truck/driver". A filter like the
   * others; `closedMissingCrewWhere` and its SQL in both spellings.
   */
  crewClosed?: boolean
}

export function readLoadListParams(
  params: Record<string, string | string[] | undefined>,
): LoadListParams {
  const one = (key: string): string | undefined => {
    const value = params[key]
    return typeof value === 'string' && value !== '' ? value : undefined
  }
  // THE OLD RANGE URL STILL OPENS ITS RANGE. Until v11.64 a range was a named
  // view, `?view=pickup&from&to`, and a saved view or a bookmark may hold one;
  // it reads as the range it named and the view is dropped.
  const view = one('view')
  const legacy =
    view === 'pickup' || view === 'delivery'
      ? { which: view, range: dateRange(one('from'), one('to')) }
      : null
  const voided = one('voided') === '1'
  return {
    status: one('status'),
    billing: one('billing'),
    company: one('company'),
    ref: (one('ref') ?? '').trim(),
    tab: one('tab'),
    view: legacy ? undefined : view,
    pickup:
      dateRange(one('pu_from'), one('pu_to')) ??
      (legacy?.which === 'pickup' ? legacy.range : null),
    delivery:
      dateRange(one('del_from'), one('del_to')) ??
      (legacy?.which === 'delivery' ? legacy.range : null),
    customer: one('customer'),
    driver: one('driver'),
    voided,
    crewClosed: one('crewClosed') === '1',
    // THE VOIDED LIST HAS NO TABS AND NO NAMED VIEW (v11.80): Needs crew and
    // the dated views carry their own `deletedAt: null`, so either would
    // always be empty there.
    ...(voided ? { tab: undefined, view: undefined } : {}),
  }
}

/** Every filter on the list, one `where` per group. */
export interface LoadListWhere {
  /**
   * Scope, company, search, broker, driver and the two date ranges. Every
   * count — tabs, chips, footer — and the export honours these.
   */
  base: Prisma.LoadWhereInput
  status: Prisma.LoadWhereInput
  billing: Prisma.LoadWhereInput
  view: Prisma.LoadWhereInput
  tab: Prisma.LoadWhereInput
}

export function loadListWhere(
  params: LoadListParams,
  scope: CompanyScopeFilter,
  ctx: ViewContext,
): LoadListWhere {
  const base: Prisma.LoadWhereInput = {
    AND: [
      params.voided ? { deletedAt: { not: null } } : { deletedAt: null },
      params.crewClosed ? closedMissingCrewWhere() : {},
      scope,
      params.company ? { companyId: params.company } : {},
      loadSearchWhere(params.ref, ctx),
      params.customer ? { customerId: params.customer } : {},
      // EITHER SEAT. A team load is the second driver's load too (§6.4 part 3).
      params.driver
        ? {
            OR: [{ driverId: params.driver }, { coDriverId: params.driver }],
          }
        : {},
      // THE TWO DATE RANGES ARE FILTERS, NOT VIEWS (v11.64): both can be set
      // at once, beside any view or tab, and each is its one predicate.
      pickupRangeWhere(ctx.zones, params.pickup ?? null),
      deliveryRangeWhere(ctx.zones, params.delivery ?? null),
    ],
  }
  return {
    base,
    status: params.status
      ? { operationalStatus: params.status as LoadOperationalStatus }
      : {},
    // READY TO INVOICE IS A PREDICATE, NOT A COLUMN VALUE. `billingStatus`
    // says READY_TO_INVOICE for direct-settled freight too, which the invoice
    // queue refuses to show; filtering on the column would list loads the
    // queue does not.
    billing:
      params.billing === READY
        ? readyToInvoiceWhere()
        : params.billing
          ? { billingStatus: params.billing as LoadBillingStatus }
          : {},
    view: viewWhere(params.view, ctx),
    tab: tabWhere(params.tab, ctx),
  }
}

const and = (...parts: Prisma.LoadWhereInput[]): Prisma.LoadWhereInput => ({
  AND: parts,
})

/** The rows on screen, and the footer's total. */
export function listWhere(where: LoadListWhere): Prisma.LoadWhereInput {
  return and(where.base, where.status, where.billing, where.view, where.tab)
}

/**
 * A chip's count honours every OTHER active filter and ignores its own group
 * (§7.4), so clicking it lands on exactly the number it promised. The view is a
 * filter like any other, and the status and billing counts honour it.
 */
export function statusCountWhere(where: LoadListWhere): Prisma.LoadWhereInput {
  return and(where.base, where.billing, where.view, where.tab)
}

export function billingCountWhere(where: LoadListWhere): Prisma.LoadWhereInput {
  return and(where.base, where.status, where.view, where.tab)
}

/** The Ready to invoice chip, whose predicate is not a column `groupBy` sees. */
export function readyCountWhere(where: LoadListWhere): Prisma.LoadWhereInput {
  return and(
    where.base,
    where.status,
    where.view,
    where.tab,
    readyToInvoiceWhere(),
  )
}

/**
 * A tab's count (§6.7, the second pass): every other filter — the view
 * included — and this tab in place of the active one. `undefined` is All
 * loads.
 */
export function tabCountWhere(
  where: LoadListWhere,
  tab: string | undefined,
  ctx: ViewContext,
): Prisma.LoadWhereInput {
  return and(
    where.base,
    where.status,
    where.billing,
    where.view,
    tabWhere(tab, ctx),
  )
}

/**
 * A view chip's count: every other filter, and this view in place of the
 * active one. The same `viewWhere` the list resolves `?view=` through.
 */
export function viewCountWhere(
  where: LoadListWhere,
  name: LoadViewName,
  ctx: ViewContext,
): Prisma.LoadWhereInput {
  return and(
    where.base,
    where.status,
    where.billing,
    where.tab,
    viewWhere(name, ctx),
  )
}
