import { neonConfig } from '@neondatabase/serverless'
import { createPrismaClient } from '@/lib/db'
import { runInOrg } from '@/lib/tenancy'
import { unattributed } from '@/lib/audit'
import {
  repairDuplicateVins,
  VIN_REPAIR_RULING,
  type VinRepairUnit,
} from '@/lib/vin-repair'
import { CHECK_ACCOUNT_DOMAIN } from '@/lib/check-accounts'
import { assertTenancy } from './datatruck-tenancy'

// ---------------------------------------------------------------------------
// ONE VIN, ONE LIVE UNIT — THE REPAIR (TMS §6.5 part 6, v11.61).
//
//   npx tsx -r dotenv/config scripts/repair-duplicate-vins.ts
//   npx tsx -r dotenv/config scripts/repair-duplicate-vins.ts --write
//   npx tsx -r dotenv/config scripts/repair-duplicate-vins.ts --production
//   npx tsx -r dotenv/config scripts/repair-duplicate-vins.ts --production --write
//
// Built like `remove-datatruck-inactive-trucks.ts`: preview by default,
// `--write` to act, `--production` guarded and naming the organization
// through `assertTenancy`, on the allowlist of tests/prod-url-guard.test.ts.
// Dev first, then production.
//
// Every VIN on two or more live units of one kind keeps the unit with
// history (most rows naming it, then the oldest) and removes the rest through
// the record's own Remove, which closes the open period at the same instant.
// Each removal is audited under this script's name, and its notes say why. A
// duplicate an open load names is left, and printed. The rule is
// `src/lib/vin-repair.ts`.
// ---------------------------------------------------------------------------

neonConfig.webSocketConstructor ??= WebSocket
neonConfig.poolQueryViaFetch = false

const WRITE = process.argv.includes('--write')
const PRODUCTION = process.argv.includes('--production')
const unknown = process.argv
  .slice(2)
  .filter((argument) => !['--write', '--production'].includes(argument))
if (unknown.length > 0) {
  console.error(`Unknown argument(s): ${unknown.join(' ')}. Nothing read.`)
  process.exit(2)
}

const ORGANIZATION_SLUG = 'zebra'
const PRODUCTION_ORGANIZATION_ID = 'cmsbsc82y0000nsvsa6yffuyh'

function target() {
  const url = PRODUCTION
    ? process.env.PROD_DIRECT_DATABASE_URL
    : process.env.DIRECT_DATABASE_URL
  if (!url) {
    throw new Error(
      PRODUCTION
        ? 'PROD_DIRECT_DATABASE_URL is not set.'
        : 'DIRECT_DATABASE_URL is not set.',
    )
  }
  return {
    url,
    label: PRODUCTION ? 'PRODUCTION' : 'DEV',
    host: new URL(url).hostname,
    expectOrganizationId: PRODUCTION ? PRODUCTION_ORGANIZATION_ID : null,
  }
}

function line(unit: VinRepairUnit): string {
  const loads =
    unit.openLoads.length > 0
      ? `  open load(s) ${unit.openLoads.join(', ')}`
      : ''
  return `unit ${unit.unitNumber.padEnd(10)} ${unit.companyName.padEnd(30)} history ${String(unit.history).padStart(3)}  added ${unit.createdAt.toISOString().slice(0, 10)}${loads}`
}

async function main(): Promise<void> {
  const where = target()
  const db = createPrismaClient(where.url)
  try {
    const tenancy = await assertTenancy(db, {
      label: where.label,
      host: where.host,
      slug: ORGANIZATION_SLUG,
      expectOrganizationId: where.expectOrganizationId,
    })

    // ── AUDITED, SO IT ACTS AS SOMEBODY ─────────────────────────────────
    //
    // `unattributed(reason)` writes NO audit row: the extension counts a gap
    // and logs the reason to the console. The dev run on 2026-12-01 went out
    // that way, which is how this was found. The ruling says "audited", so
    // the writes are attributed to the organization's one OWNER, whose ruling
    // this is, and the user agent names the script. With no OWNER, or more
    // than one, it refuses rather than pick. A preview writes nothing, so it
    // needs nobody.
    // The owner's CHECK account (dev only, TMS §6.8 v11.65) is an OWNER
    // membership too, and is nobody: it is not counted, and never attributed.
    const owners = await db.membership.findMany({
      where: {
        organizationId: tenancy.organizationId,
        role: 'OWNER',
        user: { email: { not: { endsWith: `@${CHECK_ACCOUNT_DOMAIN}` } } },
      },
      select: { userId: true, user: { select: { name: true } } },
    })
    if (WRITE && owners.length !== 1) {
      throw new Error(
        `Expected exactly one OWNER in ${where.label} to attribute the audit to; found ${owners.length}. Nothing written.`,
      )
    }
    const reason = `scripts/repair-duplicate-vins.ts — one VIN, one live unit, TMS §6.5 part 6, ${VIN_REPAIR_RULING}`
    const actor = owners[0]
    if (WRITE && actor) {
      console.log(`  audited as   ${actor.user.name ?? actor.userId} (OWNER)`)
    }

    const plan = await runInOrg(
      db,
      tenancy.organizationId,
      (tx) => repairDuplicateVins(tx, { write: WRITE, now: new Date() }),
      {
        timeoutMs: 120_000,
        attribution:
          WRITE && actor
            ? { userId: actor.userId, ip: null, userAgent: reason }
            : unattributed(`${reason} (preview)`),
      },
    )

    console.log(
      `\n${where.label}: ${plan.groups.length} VIN(s) on two or more live units`,
    )
    console.log('─'.repeat(62))
    for (const group of plan.groups) {
      console.log(`\n${group.kind} VIN ${group.vin}`)
      console.log(`  KEEP     ${line(group.keep)}`)
      for (const unit of group.remove) {
        console.log(`  ${WRITE ? 'REMOVED ' : 'REMOVE  '} ${line(unit)}`)
      }
      for (const unit of group.left) {
        console.log(`  LEFT     ${line(unit)}  (an open load names it)`)
      }
    }

    const removable = plan.groups.reduce((n, g) => n + g.remove.length, 0)
    const left = plan.groups.reduce((n, g) => n + g.left.length, 0)
    if (WRITE) {
      console.log(
        `\nWROTE ${plan.written} removal(s) on ${where.label}; ${plan.after} duplicate VIN(s) remain${left > 0 ? `, ${left} unit(s) left for an open load` : ''}. OK.`,
      )
    } else {
      console.log(
        `\nPREVIEW — nothing written on ${where.label}. Pass --write to remove the ${removable} above.`,
      )
    }
  } finally {
    await db.$disconnect()
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
