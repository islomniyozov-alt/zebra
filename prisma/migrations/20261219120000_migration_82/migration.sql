-- Migration 82: the Dushanbe office's cash fund (DUSHANBE-OFFICE-BRIEF.md §7,
-- TMS §6.12 v11.73; owner's brief 2026-12-19). One new table; nothing existing
-- changes, so no writer grep is owed (AGENTS.md: that rule is for a removed
-- default, constraint or index).
--
-- Row-level security as every office table: ENABLE + FORCE and the
-- org_isolation policy. A fixture row in tests/integration/fixtures.ts.

CREATE TABLE "OfficeFunding" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "currency" "OfficeCurrency" NOT NULL DEFAULT 'TJS',
    "amountMinor" INTEGER NOT NULL,
    "rateTjsPerUsd4" INTEGER NOT NULL,
    "amountTjsDirams" INTEGER NOT NULL,
    "amountUsdCents" INTEGER NOT NULL,
    "broughtBy" TEXT,
    "note" TEXT,
    "enteredByUserId" TEXT,
    "deletedAt" TIMESTAMP(3),
    "deletedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OfficeFunding_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OfficeFunding_rate_positive" CHECK ("rateTjsPerUsd4" > 0),
    CONSTRAINT "OfficeFunding_amounts_positive" CHECK ("amountMinor" > 0 AND "amountTjsDirams" >= 0 AND "amountUsdCents" >= 0)
);

CREATE INDEX "OfficeFunding_organizationId_date_idx" ON "OfficeFunding"("organizationId", "date");

ALTER TABLE "OfficeFunding" ADD CONSTRAINT "OfficeFunding_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OfficeFunding" ADD CONSTRAINT "OfficeFunding_enteredByUserId_fkey" FOREIGN KEY ("enteredByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "OfficeFunding" ADD CONSTRAINT "OfficeFunding_deletedByUserId_fkey" FOREIGN KEY ("deletedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "OfficeFunding" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OfficeFunding" FORCE ROW LEVEL SECURITY;
CREATE POLICY "org_isolation" ON "OfficeFunding"
  USING ("organizationId" = current_setting('app.current_org_id', true));
