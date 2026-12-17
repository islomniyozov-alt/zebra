-- Migration 80 — the Relay trips crew aliases (TMS §7.15 part 2 v11.71,
-- owner's brief 2026-12-17).
--
-- ADDITIVE. One enum and one new tenant table. Nothing on an existing table is
-- dropped, narrowed or defaulted, so no writer grep is owed (AGENTS.md). The
-- table is behind row-level security (ENABLE + FORCE, the org_isolation
-- policy) and gets a row in tests/integration/fixtures.ts in the same commit.
--
-- A row is written only by a person on the trips preview: Use this names a
-- driver or a truck for a value the file wrote; Leave unseated names neither.
-- The CHECK is the database's half of "a DRIVER row never carries a truck, and
-- the other way round"; src/lib/trips-crew-alias.ts refuses the same by name.

-- ── 1. ENUM ───────────────────────────────────────────────────────────────
CREATE TYPE "TripCrewColumn" AS ENUM ('DRIVER', 'TRUCK');

-- ── 2. TABLE ──────────────────────────────────────────────────────────────
CREATE TABLE "TripCrewAlias" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "column" "TripCrewColumn" NOT NULL,
    "value" TEXT NOT NULL,
    "valueKey" TEXT NOT NULL,
    "driverId" TEXT,
    "truckId" TEXT,
    "chosenByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TripCrewAlias_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TripCrewAlias_target_matches_column" CHECK (
      ("column" = 'DRIVER' AND "truckId" IS NULL) OR
      ("column" = 'TRUCK' AND "driverId" IS NULL)
    )
);

CREATE UNIQUE INDEX "TripCrewAlias_organizationId_column_valueKey_key" ON "TripCrewAlias"("organizationId", "column", "valueKey");

-- ── 3. FOREIGN KEYS ───────────────────────────────────────────────────────
ALTER TABLE "TripCrewAlias" ADD CONSTRAINT "TripCrewAlias_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- CASCADE: an alias to a driver or truck that is gone has nothing to seat.
ALTER TABLE "TripCrewAlias" ADD CONSTRAINT "TripCrewAlias_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TripCrewAlias" ADD CONSTRAINT "TripCrewAlias_truckId_fkey" FOREIGN KEY ("truckId") REFERENCES "Truck"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TripCrewAlias" ADD CONSTRAINT "TripCrewAlias_chosenByUserId_fkey" FOREIGN KEY ("chosenByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ── 4. ROW-LEVEL SECURITY ─────────────────────────────────────────────────
--
-- FORCE as well as ENABLE, because the table owner bypasses RLS otherwise.
ALTER TABLE "TripCrewAlias" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TripCrewAlias" FORCE ROW LEVEL SECURITY;
CREATE POLICY "org_isolation" ON "TripCrewAlias"
  USING ("organizationId" = current_setting('app.current_org_id', true));
