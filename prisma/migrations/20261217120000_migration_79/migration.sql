-- Migration 79 — the Dushanbe office (TMS §6.12 v11.68, owner's brief
-- 2026-12-17; DUSHANBE-OFFICE-BRIEF.md §2).
--
-- ADDITIVE. One Role value, two enums, three new tenant tables. Nothing on an
-- existing table is dropped, narrowed or defaulted, so no writer grep is owed
-- (AGENTS.md). Each new table is behind row-level security (ENABLE + FORCE,
-- the org_isolation policy) and gets a row in tests/integration/fixtures.ts in
-- the same commit, because a policy is not proof.
--
-- Money is integers: TJS in dirams, USD in cents, the rate in ten-thousandths
-- of a somoni per dollar. The CHECKs below are the database's half of "the
-- rate is above zero" and "an amount is not negative"; the form refuses the
-- same values by name first (src/lib/office-money.ts).

-- ── 1. ENUMS ──────────────────────────────────────────────────────────────
CREATE TYPE "OfficeExpenseCategory" AS ENUM ('RENT', 'UTILITIES', 'INTERNET_PHONE', 'OFFICE_SUPPLIES', 'COFFEE_KITCHEN', 'EQUIPMENT', 'TRANSPORT', 'OTHER');

CREATE TYPE "OfficeTeam" AS ENUM ('DISPATCH', 'ACCOUNTING', 'SAFETY', 'FLEET', 'UPDATER', 'OTHER');

-- ── 2. TABLES ─────────────────────────────────────────────────────────────
CREATE TABLE "OfficeExpense" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "category" "OfficeExpenseCategory" NOT NULL,
    "description" TEXT NOT NULL,
    "paidTo" TEXT,
    "amountTjsDirams" INTEGER NOT NULL,
    "rateTjsPerUsd4" INTEGER NOT NULL,
    "amountUsdCents" INTEGER NOT NULL,
    "enteredByUserId" TEXT,
    "deletedAt" TIMESTAMP(3),
    "deletedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OfficeExpense_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OfficeExpense_rate_positive" CHECK ("rateTjsPerUsd4" > 0),
    CONSTRAINT "OfficeExpense_amounts_not_negative" CHECK ("amountTjsDirams" >= 0 AND "amountUsdCents" >= 0)
);

CREATE TABLE "OfficeStaff" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "team" "OfficeTeam" NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OfficeStaff_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "OfficeStaffPayment" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "amountTjsDirams" INTEGER NOT NULL,
    "rateTjsPerUsd4" INTEGER NOT NULL,
    "amountUsdCents" INTEGER NOT NULL,
    "note" TEXT,
    "enteredByUserId" TEXT,
    "deletedAt" TIMESTAMP(3),
    "deletedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OfficeStaffPayment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OfficeStaffPayment_rate_positive" CHECK ("rateTjsPerUsd4" > 0),
    CONSTRAINT "OfficeStaffPayment_amounts_not_negative" CHECK ("amountTjsDirams" >= 0 AND "amountUsdCents" >= 0)
);

CREATE INDEX "OfficeExpense_organizationId_date_idx" ON "OfficeExpense"("organizationId", "date");
CREATE INDEX "OfficeStaff_organizationId_active_idx" ON "OfficeStaff"("organizationId", "active");
CREATE INDEX "OfficeStaffPayment_organizationId_date_idx" ON "OfficeStaffPayment"("organizationId", "date");
CREATE INDEX "OfficeStaffPayment_staffId_idx" ON "OfficeStaffPayment"("staffId");

-- ── 3. FOREIGN KEYS ───────────────────────────────────────────────────────
ALTER TABLE "OfficeExpense" ADD CONSTRAINT "OfficeExpense_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OfficeExpense" ADD CONSTRAINT "OfficeExpense_enteredByUserId_fkey" FOREIGN KEY ("enteredByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "OfficeExpense" ADD CONSTRAINT "OfficeExpense_deletedByUserId_fkey" FOREIGN KEY ("deletedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "OfficeStaff" ADD CONSTRAINT "OfficeStaff_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "OfficeStaffPayment" ADD CONSTRAINT "OfficeStaffPayment_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- NO ACTION, not CASCADE: a person's payments are history (brief D6), so
-- deleting a person who has any fails. And not RESTRICT either: RESTRICT is
-- checked at once, mid-cascade, so deleting the ORGANIZATION — which cascades
-- to both tables in one statement — could fail on it; NO ACTION is checked at
-- the end of the statement, when both are gone.
ALTER TABLE "OfficeStaffPayment" ADD CONSTRAINT "OfficeStaffPayment_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "OfficeStaff"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "OfficeStaffPayment" ADD CONSTRAINT "OfficeStaffPayment_enteredByUserId_fkey" FOREIGN KEY ("enteredByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "OfficeStaffPayment" ADD CONSTRAINT "OfficeStaffPayment_deletedByUserId_fkey" FOREIGN KEY ("deletedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ── 4. ROW-LEVEL SECURITY ON THE THREE NEW TENANT TABLES ──────────────────
--
-- FORCE as well as ENABLE, because the table owner bypasses RLS otherwise.
ALTER TABLE "OfficeExpense" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OfficeExpense" FORCE ROW LEVEL SECURITY;
CREATE POLICY "org_isolation" ON "OfficeExpense"
  USING ("organizationId" = current_setting('app.current_org_id', true));

ALTER TABLE "OfficeStaff" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OfficeStaff" FORCE ROW LEVEL SECURITY;
CREATE POLICY "org_isolation" ON "OfficeStaff"
  USING ("organizationId" = current_setting('app.current_org_id', true));

ALTER TABLE "OfficeStaffPayment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OfficeStaffPayment" FORCE ROW LEVEL SECURITY;
CREATE POLICY "org_isolation" ON "OfficeStaffPayment"
  USING ("organizationId" = current_setting('app.current_org_id', true));

-- ── 5. THE ROLE, LAST ─────────────────────────────────────────────────────
--
-- Postgres will not let a new enum value be USED in the transaction that adds
-- it. Nothing above uses it, and nothing assigns OFFICE until this migration
-- has committed — migrations 61 and 62 ordered their enum values the same way.
ALTER TYPE "Role" ADD VALUE 'OFFICE';
