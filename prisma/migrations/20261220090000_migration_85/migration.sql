-- Migration 85: an office employee's title (TMS §6.12 v11.77;
-- DUSHANBE-OFFICE-BRIEF.md §8.2, owner's brief 2026-12-20). One column ADDED,
-- nullable, no default; nothing is removed, so no writer grep is owed
-- (AGENTS.md: that rule is for a removed default, constraint or index). A
-- writer that omits it leaves the title empty, which is what "optional" means.

ALTER TABLE "OfficeStaff" ADD COLUMN "title" TEXT;
