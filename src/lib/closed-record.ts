import { Prisma, type LoadBillingStatus } from '@/generated/prisma/client'

// ---------------------------------------------------------------------------
// A CLOSED RECORD (TMS-DESIGN-SYSTEM.md §6.7 v11.83; owner's brief 2026-12-22).
//
// A load whose money has moved past the point where it is anybody's work:
// on a Posted or Paid statement, on a live invoice, filed with the factor,
// paid against, invoiced in any later state, or closed in Datatruck. Needs
// crew leaves it out, the dashboard's "Finished with no driver" too, and
// Filters → "Closed, missing truck/driver" lists the ones with an empty seat.
//
// THE SAME FACTS VOID REFUSES ON (`voidRefusal`, `load-void.ts`), read the
// same way: `CLOSED_BILLING` is its billing states, `POSTED_STATEMENTS` its
// statement states, a live invoice its `invoiceLines` filter. The agreement
// test in `tests/integration/closed-record.test.ts` holds this predicate, its
// SQL, and `voidRefusal` to one answer per load.
//
// TWO SPELLINGS, ONE LIST EACH: the Prisma `where` for the list and the SQL
// for the grouped counts and the dashboard, both built from the constants
// below.
// ---------------------------------------------------------------------------

/** Billing states that make a load a closed record on their own. */
export const CLOSED_BILLING = [
  'INVOICED',
  'PARTIALLY_PAID',
  'PAID',
  'DISPUTED',
  'WRITTEN_OFF',
  'FILED_WITH_FACTOR',
  'CLOSED_IN_DATATRUCK',
] as const satisfies readonly LoadBillingStatus[]

/** Statement states that close a load: Posted (APPROVED) and Paid. */
export const POSTED_STATEMENTS = ['APPROVED', 'PAID'] as const

const ON_POSTED_STATEMENT = {
  some: {
    settlement: {
      deletedAt: null,
      status: { in: [...POSTED_STATEMENTS] },
    },
  },
} satisfies Prisma.SettlementLineListRelationFilter

/** A closed record, in Prisma. */
export function closedRecordWhere(): Prisma.LoadWhereInput {
  return {
    OR: [
      { billingStatus: { in: [...CLOSED_BILLING] } },
      { filedAt: { not: null } },
      {
        invoiceLines: {
          some: { invoice: { deletedAt: null, status: { not: 'VOID' } } },
        },
      },
      { settlementLoadLines: ON_POSTED_STATEMENT },
      { settlementLines: ON_POSTED_STATEMENT },
    ],
  }
}

/** A seat empty: no driver or no truck. */
const NO_SEAT_WHERE: Prisma.LoadWhereInput = {
  OR: [{ driverId: null }, { truckId: null }],
}

/** Filters → "Closed, missing truck/driver" (`?crewClosed=1`), in Prisma. */
export function closedMissingCrewWhere(): Prisma.LoadWhereInput {
  return {
    isCancelled: false,
    AND: [closedRecordWhere(), NO_SEAT_WHERE],
  }
}

/** A closed record, in SQL, over `"Load" l`. */
export const CLOSED_RECORD_SQL = Prisma.sql`(
  l."billingStatus"::text = ANY(${[...CLOSED_BILLING]}::text[])
  OR l."filedAt" IS NOT NULL
  OR EXISTS (
    SELECT 1 FROM "InvoiceLine" il
    JOIN "Invoice" i ON i."id" = il."invoiceId"
    WHERE il."loadId" = l."id" AND i."deletedAt" IS NULL AND i."status" <> 'VOID'
  )
  OR EXISTS (
    SELECT 1 FROM "SettlementLoadLine" sl
    JOIN "Settlement" s ON s."id" = sl."settlementId"
    WHERE sl."loadId" = l."id" AND s."deletedAt" IS NULL
      AND s."status"::text = ANY(${[...POSTED_STATEMENTS]}::text[])
  )
  OR EXISTS (
    SELECT 1 FROM "SettlementLine" sl
    JOIN "Settlement" s ON s."id" = sl."settlementId"
    WHERE sl."loadId" = l."id" AND s."deletedAt" IS NULL
      AND s."status"::text = ANY(${[...POSTED_STATEMENTS]}::text[])
  )
)`

/** `closedMissingCrewWhere` in SQL. */
export const CLOSED_MISSING_CREW_SQL = Prisma.sql`(
  l."isCancelled" = false
  AND ${CLOSED_RECORD_SQL}
  AND (l."driverId" IS NULL OR l."truckId" IS NULL)
)`
