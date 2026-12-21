-- MIGRATION 86 — expense categories become editable (TMS §6.12 v11.79;
-- DUSHANBE-OFFICE-BRIEF.md §9.2). Settings → Dushanbe office renames, adds and
-- hides categories, so a category is no longer a closed enum.
--
-- ── 1. THE CATEGORY TABLE ─────────────────────────────────────────────────
-- A row either renames / hides a built-in (`builtIn` = its code) or is a
-- category added in Settings (`builtIn` null, `name` set). A built-in nobody
-- touched has no row at all; its label comes from the locale.
CREATE TABLE "OfficeCategory" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "builtIn" TEXT,
    "name" TEXT,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OfficeCategory_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OfficeCategory_names_something" CHECK ("builtIn" IS NOT NULL OR "name" IS NOT NULL)
);
CREATE UNIQUE INDEX "OfficeCategory_organizationId_builtIn_key" ON "OfficeCategory"("organizationId", "builtIn");
ALTER TABLE "OfficeCategory" ADD CONSTRAINT "OfficeCategory_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OfficeCategory" ADD CONSTRAINT "OfficeCategory_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ── 2. THE ENUM COLUMN BECOMES A KEY ──────────────────────────────────────
-- Migration 81's move for `OfficeStaff.teamKey`, made again. Every stored
-- value is a built-in code under the same name, so the copy is the value as
-- text. THIS REMOVES A CONSTRAINT — the enum's membership — so the writers
-- are quoted (AGENTS.md, owner's ruling 2026-10-06). Run on this chain's tree
-- before the apply:
--
--   $ grep -rn "officeExpense\.\(create\|update\|upsert\|createMany\)" src tests scripts prisma --include=*.ts --include=*.mjs | grep -v generated
--   src/lib/office.ts      saveOfficeExpense, create   names categoryKey, checked by categoryAllowed
--   src/lib/office.ts      saveOfficeExpense, update   names categoryKey, checked by categoryAllowed
--   src/lib/office.ts      deleteOfficeExpense, update sets deletedAt only
--   tests/integration/fixtures.ts                      categoryKey: 'RENT'
--
-- So the membership the enum enforced is now `officeCategoryKey` (a built-in
-- code, or an added category of THIS organization), asked by
-- `categoryAllowed` on both writes in `saveOfficeExpense`. The enum is
-- dropped with its column; with `category` gone from the schema,
-- `npx tsc --noEmit` fails any write that still names it, and passed on this
-- tree.
ALTER TABLE "OfficeExpense" ADD COLUMN "categoryKey" TEXT;
UPDATE "OfficeExpense" SET "categoryKey" = "category"::text;
ALTER TABLE "OfficeExpense" ALTER COLUMN "categoryKey" SET NOT NULL;
ALTER TABLE "OfficeExpense" DROP COLUMN "category";
DROP TYPE "OfficeExpenseCategory";

-- ── 3. ROW-LEVEL SECURITY ON THE NEW TENANT TABLE ─────────────────────────
ALTER TABLE "OfficeCategory" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OfficeCategory" FORCE ROW LEVEL SECURITY;
CREATE POLICY "org_isolation" ON "OfficeCategory"
  USING ("organizationId" = current_setting('app.current_org_id', true));
