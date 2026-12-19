-- Migration 84: the Relay trips file's crew on the load (TMS §6.7 v11.76,
-- §7.15 part 3; owner's brief 2026-12-19). Two columns ADDED with an
-- empty-array default; nothing is removed, so no writer grep is owed
-- (AGENTS.md: that rule is for a removed default, constraint or index).
-- The default is load-bearing: every load writer but the trips import omits
-- these columns, and Prisma sends nothing for an omitted scalar list.

ALTER TABLE "Load" ADD COLUMN "relayDriverNames" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Load" ADD COLUMN "relayTractors" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
