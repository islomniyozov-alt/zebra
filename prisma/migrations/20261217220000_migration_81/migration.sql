-- Migration 81 — the Dushanbe office reworked (DUSHANBE-OFFICE-BRIEF.md §6;
-- TMS-DESIGN-SYSTEM.md v11.72 §6.12; owner's brief 2026-12-17).
--
-- Employees with a salary history, cash advances, payments FOR a month, one
-- TJS-per-USD rate with its history, and a currency on every money entry.
-- ADDITIVE but for ONE column: `OfficeStaff.team` and its enum become
-- `teamKey` (section 3b, with the grep that proves nothing else reads it). No
-- default, constraint or index is removed. The new NOT NULL columns on the three
-- old tables are filled below BEFORE the constraint goes on, and every writer
-- (src/lib/office.ts) sets them.
--
-- THE OLD ROWS ARE MOVED HERE, not by a script (brief §6.2): on dev all three
-- old tables were EMPTY when this was written (read 2026-12-17); production
-- received migration 79 the same evening, and whatever it holds is moved the
-- same way.

-- ── 1. THE CURRENCY ───────────────────────────────────────────────────────
CREATE TYPE "OfficeCurrency" AS ENUM ('TJS', 'USD');

-- ── 2. THE NEW TABLES ─────────────────────────────────────────────────────
CREATE TABLE "OfficeRate" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "rateTjsPerUsd4" INTEGER NOT NULL,
    "setByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OfficeRate_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OfficeRate_rate_positive" CHECK ("rateTjsPerUsd4" > 0)
);

CREATE TABLE "OfficeSalary" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "fromMonth" DATE NOT NULL,
    "amountTjsDirams" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OfficeSalary_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OfficeSalary_first_of_month" CHECK (EXTRACT(DAY FROM "fromMonth") = 1),
    CONSTRAINT "OfficeSalary_amount_not_negative" CHECK ("amountTjsDirams" >= 0)
);

CREATE TABLE "OfficeAdvance" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "currency" "OfficeCurrency" NOT NULL DEFAULT 'TJS',
    "amountMinor" INTEGER NOT NULL,
    "rateTjsPerUsd4" INTEGER NOT NULL,
    "amountTjsDirams" INTEGER NOT NULL,
    "amountUsdCents" INTEGER NOT NULL,
    "note" TEXT,
    "enteredByUserId" TEXT,
    "deletedAt" TIMESTAMP(3),
    "deletedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OfficeAdvance_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OfficeAdvance_rate_positive" CHECK ("rateTjsPerUsd4" > 0),
    CONSTRAINT "OfficeAdvance_amounts_positive" CHECK ("amountMinor" > 0 AND "amountTjsDirams" >= 0 AND "amountUsdCents" >= 0)
);

CREATE UNIQUE INDEX "OfficeSalary_staffId_fromMonth_key" ON "OfficeSalary"("staffId", "fromMonth");
CREATE INDEX "OfficeSalary_organizationId_idx" ON "OfficeSalary"("organizationId");
CREATE INDEX "OfficeRate_organizationId_effectiveFrom_idx" ON "OfficeRate"("organizationId", "effectiveFrom");
CREATE INDEX "OfficeAdvance_organizationId_date_idx" ON "OfficeAdvance"("organizationId", "date");
CREATE INDEX "OfficeAdvance_staffId_idx" ON "OfficeAdvance"("staffId");

ALTER TABLE "OfficeRate" ADD CONSTRAINT "OfficeRate_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OfficeRate" ADD CONSTRAINT "OfficeRate_setByUserId_fkey" FOREIGN KEY ("setByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "OfficeSalary" ADD CONSTRAINT "OfficeSalary_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- NO ACTION, as OfficeStaffPayment.staffId (brief D6): checked at the end of
-- the statement, so the organization's own cascade passes.
ALTER TABLE "OfficeSalary" ADD CONSTRAINT "OfficeSalary_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "OfficeStaff"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "OfficeAdvance" ADD CONSTRAINT "OfficeAdvance_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OfficeAdvance" ADD CONSTRAINT "OfficeAdvance_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "OfficeStaff"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "OfficeAdvance" ADD CONSTRAINT "OfficeAdvance_enteredByUserId_fkey" FOREIGN KEY ("enteredByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "OfficeAdvance" ADD CONSTRAINT "OfficeAdvance_deletedByUserId_fkey" FOREIGN KEY ("deletedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ── 3. THE OLD TABLES' NEW COLUMNS, FILLED, THEN CONSTRAINED ──────────────
ALTER TABLE "OfficeExpense" ADD COLUMN "currency" "OfficeCurrency" NOT NULL DEFAULT 'TJS';
ALTER TABLE "OfficeExpense" ADD COLUMN "amountMinor" INTEGER;
UPDATE "OfficeExpense" SET "amountMinor" = "amountTjsDirams";
ALTER TABLE "OfficeExpense" ALTER COLUMN "amountMinor" SET NOT NULL;

ALTER TABLE "OfficeStaffPayment" ADD COLUMN "currency" "OfficeCurrency" NOT NULL DEFAULT 'TJS';
ALTER TABLE "OfficeStaffPayment" ADD COLUMN "amountMinor" INTEGER;
ALTER TABLE "OfficeStaffPayment" ADD COLUMN "payMonth" DATE;
UPDATE "OfficeStaffPayment"
   SET "amountMinor" = "amountTjsDirams",
       "payMonth" = date_trunc('month', "date")::date;
ALTER TABLE "OfficeStaffPayment" ALTER COLUMN "amountMinor" SET NOT NULL;
ALTER TABLE "OfficeStaffPayment" ALTER COLUMN "payMonth" SET NOT NULL;
ALTER TABLE "OfficeStaffPayment" ADD CONSTRAINT "OfficeStaffPayment_payMonth_first" CHECK (EXTRACT(DAY FROM "payMonth") = 1);

-- The employee's start: the earliest payment, or the day the row was made.
ALTER TABLE "OfficeStaff" ADD COLUMN "startDate" DATE;
UPDATE "OfficeStaff" s
   SET "startDate" = COALESCE(
         (SELECT min(p."date") FROM "OfficeStaffPayment" p WHERE p."staffId" = s."id"),
         s."createdAt"::date);
ALTER TABLE "OfficeStaff" ALTER COLUMN "startDate" SET NOT NULL;

-- ONE salary row of 0 from the start month for every employee that existed:
-- the salary was never recorded, and the migration does not invent one
-- (brief §6.2, flag 5).
INSERT INTO "OfficeSalary" ("id", "organizationId", "staffId", "fromMonth", "amountTjsDirams", "updatedAt")
SELECT gen_random_uuid()::text, s."organizationId", s."id", date_trunc('month', s."startDate")::date, 0, CURRENT_TIMESTAMP
  FROM "OfficeStaff" s;

-- ONE rate per organization with office rows: the rate on its most recently
-- entered row, effective from its earliest row's date (brief §6.2).
WITH entered AS (
  SELECT "organizationId", "date", "rateTjsPerUsd4", "createdAt" FROM "OfficeExpense"
  UNION ALL
  SELECT "organizationId", "date", "rateTjsPerUsd4", "createdAt" FROM "OfficeStaffPayment"
), latest AS (
  SELECT DISTINCT ON ("organizationId") "organizationId", "rateTjsPerUsd4"
    FROM entered ORDER BY "organizationId", "createdAt" DESC
), earliest AS (
  SELECT "organizationId", min("date") AS "from" FROM entered GROUP BY "organizationId"
)
INSERT INTO "OfficeRate" ("id", "organizationId", "effectiveFrom", "rateTjsPerUsd4")
SELECT gen_random_uuid()::text, l."organizationId", e."from", l."rateTjsPerUsd4"
  FROM latest l JOIN earliest e USING ("organizationId");

-- ── 3b. TEAMS: SEVEN BUILT IN, MORE ADDED IN SETTINGS (addendum 2) ─────────
--
-- The owner's list is Dispatch, Updater, Fleet, Accounting, Safety, Cleaning,
-- Other, and OWNER/ADMIN add a team in Settings without a code change (brief
-- §6, R10). The seven are code (`OFFICE_TEAMS`, translated); an added team is
-- a row here. An employee's `teamKey` is a built-in code or an added team's
-- id — `officeTeamKey` (src/lib/office.ts) refuses anything else.
CREATE TABLE "OfficeCustomTeam" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OfficeCustomTeam_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OfficeCustomTeam_organizationId_name_key" ON "OfficeCustomTeam"("organizationId", "name");
ALTER TABLE "OfficeCustomTeam" ADD CONSTRAINT "OfficeCustomTeam_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OfficeCustomTeam" ADD CONSTRAINT "OfficeCustomTeam_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The enum column becomes a key. Every old value is a built-in code under
-- the same name, so the copy is the value as text. THE ENUM IS DROPPED with
-- its column: its one reader and writer is src/lib/office.ts, rewritten in
-- this chain to `teamKey` —
--
--   $ grep -rnw "OfficeTeam" src tests --include=*.ts --include=*.tsx | grep -v src/generated
--   [exit 1, no output]
--
-- run on the rework's tree before this was applied (whole word: the first
-- draft of this comment quoted a grep without -w that also matched
-- `addOfficeTeam`, and its "(no output)" was never true). The COLUMN's
-- writers are the client's to refuse: with `team` gone from the schema,
-- `npx tsc --noEmit` fails any `officeStaff` write that still names it, and
-- passed on this tree. The `team:` strings that remain are form field names
-- read by `parseEmployeeForm`, not columns.
ALTER TABLE "OfficeStaff" ADD COLUMN "teamKey" TEXT;
UPDATE "OfficeStaff" SET "teamKey" = "team"::text;
ALTER TABLE "OfficeStaff" ALTER COLUMN "teamKey" SET NOT NULL;
ALTER TABLE "OfficeStaff" DROP COLUMN "team";
DROP TYPE "OfficeTeam";

-- ── 4. ROW-LEVEL SECURITY ON THE FOUR NEW TENANT TABLES ───────────────────
ALTER TABLE "OfficeRate" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OfficeRate" FORCE ROW LEVEL SECURITY;
CREATE POLICY "org_isolation" ON "OfficeRate"
  USING ("organizationId" = current_setting('app.current_org_id', true));

ALTER TABLE "OfficeSalary" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OfficeSalary" FORCE ROW LEVEL SECURITY;
CREATE POLICY "org_isolation" ON "OfficeSalary"
  USING ("organizationId" = current_setting('app.current_org_id', true));

ALTER TABLE "OfficeAdvance" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OfficeAdvance" FORCE ROW LEVEL SECURITY;
CREATE POLICY "org_isolation" ON "OfficeAdvance"
  USING ("organizationId" = current_setting('app.current_org_id', true));

ALTER TABLE "OfficeCustomTeam" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OfficeCustomTeam" FORCE ROW LEVEL SECURITY;
CREATE POLICY "org_isolation" ON "OfficeCustomTeam"
  USING ("organizationId" = current_setting('app.current_org_id', true));
