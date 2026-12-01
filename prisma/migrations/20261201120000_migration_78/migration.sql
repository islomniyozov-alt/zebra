-- Migration 78 — payroll history imported from Datatruck (TMS §6.2.10 part 9
-- v11.62, owner's ruling 2026-12-01; PAYROLL-IMPORT-BRIEF.md §8).
--
-- ADDITIVE. One enum, four nullable columns, two trigger functions. Nothing
-- is dropped, narrowed or defaulted, so no writer grep is owed (AGENTS.md).
-- NULL is every existing row's state and means "made in Zebra". No new table:
-- SettlementBatch's and Settlement's row-level policies cover the columns, and
-- no isolation fixture is owed.
--
-- THE TRIGGERS ARE THE RULE "imported rows are history, not editable". The
-- brief put it in each writer as `assertNotImported`. There are 28 write sites
-- across settlements.ts, settlement-batch.ts, batch-status.ts,
-- settlement-number.ts, batch-charges.ts, batch-exclusions.ts and
-- statement-workbench.ts, and a 29th written next year would have to
-- remember. One rule here covers all of them, and a structure test cannot
-- be argued with by a new file.
--
-- INVOKER, NOT SECURITY DEFINER. The functions read only the parent row of
-- the row being written, and that parent is always in the writer's own
-- organization, so row-level security shows it. They stay off
-- structure.test.ts's SECURITY DEFINER list because they need no owner rights.
--
-- EVERY DELETE OF AN IMPORTED ROW IS REFUSED, an organization's cascade
-- included. That adds no new limit: Settlement → Driver is ON DELETE
-- RESTRICT, so an organization that has statements could not be deleted
-- before this migration either.

-- CreateEnum
CREATE TYPE "ImportSource" AS ENUM ('DATATRUCK');

-- AlterTable
ALTER TABLE "SettlementBatch" ADD COLUMN     "importedFrom" "ImportSource";

-- AlterTable
ALTER TABLE "Settlement" ADD COLUMN     "importedFrom" "ImportSource",
ADD COLUMN     "importedTotalPayCents" INTEGER,
ADD COLUMN     "importedTripCount" INTEGER;

-- ----------------------------------------------------------------------------
-- An imported batch or statement: no update, no delete, and no live row
-- becoming imported. A live statement may not be put into an imported batch,
-- which is what refreshDraft on an imported batch would try first.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION zebra_refuse_imported_change() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."importedFrom" IS NOT NULL THEN
      RAISE EXCEPTION 'zebra: Imported from Datatruck — history, not editable (% %)',
        TG_TABLE_NAME, OLD."id" USING ERRCODE = 'raise_exception';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND (OLD."importedFrom" IS NOT NULL OR NEW."importedFrom" IS NOT NULL) THEN
    RAISE EXCEPTION 'zebra: Imported from Datatruck — history, not editable (% %)',
      TG_TABLE_NAME, OLD."id" USING ERRCODE = 'raise_exception';
  END IF;

  -- Nested, not one AND: plpgsql does not promise to short-circuit, and
  -- SettlementBatch has no "batchId" field to read.
  IF TG_TABLE_NAME = 'Settlement' THEN
    IF NEW."importedFrom" IS NULL AND NEW."batchId" IS NOT NULL
       AND EXISTS (SELECT 1 FROM "SettlementBatch" b
                    WHERE b."id" = NEW."batchId" AND b."importedFrom" IS NOT NULL) THEN
      RAISE EXCEPTION 'zebra: Imported from Datatruck — history, not editable (batch %)',
        NEW."batchId" USING ERRCODE = 'raise_exception';
    END IF;
  END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER refuse_imported_change
  BEFORE INSERT OR UPDATE OR DELETE ON "Settlement"
  FOR EACH ROW EXECUTE FUNCTION zebra_refuse_imported_change();

CREATE TRIGGER refuse_imported_change
  BEFORE UPDATE OR DELETE ON "SettlementBatch"
  FOR EACH ROW EXECUTE FUNCTION zebra_refuse_imported_change();

-- ----------------------------------------------------------------------------
-- Nothing is added to an imported row: no line, trip or deduction on an
-- imported statement, and no charge or exclusion on an imported batch.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION zebra_refuse_child_of_imported() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME IN ('SettlementCharge', 'SettlementBatchExclusion') THEN
    IF NEW."batchId" IS NOT NULL
       AND EXISTS (SELECT 1 FROM "SettlementBatch" b
                    WHERE b."id" = NEW."batchId" AND b."importedFrom" IS NOT NULL) THEN
      RAISE EXCEPTION 'zebra: Imported from Datatruck — history, not editable (% on batch %)',
        TG_TABLE_NAME, NEW."batchId" USING ERRCODE = 'raise_exception';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM "Settlement" s
                 WHERE s."id" = NEW."settlementId" AND s."importedFrom" IS NOT NULL) THEN
    RAISE EXCEPTION 'zebra: Imported from Datatruck — history, not editable (% on statement %)',
      TG_TABLE_NAME, NEW."settlementId" USING ERRCODE = 'raise_exception';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER refuse_child_of_imported
  BEFORE INSERT OR UPDATE ON "SettlementLine"
  FOR EACH ROW EXECUTE FUNCTION zebra_refuse_child_of_imported();

CREATE TRIGGER refuse_child_of_imported
  BEFORE INSERT OR UPDATE ON "SettlementLoadLine"
  FOR EACH ROW EXECUTE FUNCTION zebra_refuse_child_of_imported();

CREATE TRIGGER refuse_child_of_imported
  BEFORE INSERT OR UPDATE ON "SettlementDeductionLine"
  FOR EACH ROW EXECUTE FUNCTION zebra_refuse_child_of_imported();

CREATE TRIGGER refuse_child_of_imported
  BEFORE INSERT OR UPDATE ON "SettlementCharge"
  FOR EACH ROW EXECUTE FUNCTION zebra_refuse_child_of_imported();

CREATE TRIGGER refuse_child_of_imported
  BEFORE INSERT OR UPDATE ON "SettlementBatchExclusion"
  FOR EACH ROW EXECUTE FUNCTION zebra_refuse_child_of_imported();
