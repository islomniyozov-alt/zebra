// ---------------------------------------------------------------------------
// ONE VIN, ONE LIVE UNIT — THE COUNT (TMS §6.5 part 6, v11.61).
//
//   node -r dotenv/config scripts/duplicate-vins-read.mjs --target=dev
//   node -r dotenv/config scripts/duplicate-vins-read.mjs --target=production
//
// Every VIN carried by two or more live trucks, or by two or more live
// trailers, listed by unit and authority, with the totals. Truck 1024 on dev
// was one: a copy under Dolphins and RAM's restored original, and Transfer
// could not move either into the other's authority. The repair is
// `scripts/repair-duplicate-vins.ts`.
//
// REFUSES TO GUESS THE TARGET, like `uat-production-read.mjs`: a production
// reading is only worth something if it came from production. `--target=dev`
// is how the SQL was proven, because this machine's session is not permitted
// to read production.
//
// READ ONLY BY MECHANISM: everything runs inside `BEGIN TRANSACTION READ
// ONLY`. The credential is the branch owner, so row-level security does not
// apply; it prints unit numbers, VINs and authority names, nothing else.
// ---------------------------------------------------------------------------

import { neonConfig, Pool } from '@neondatabase/serverless'

neonConfig.webSocketConstructor ??= WebSocket
neonConfig.poolQueryViaFetch = false

const argv = process.argv.slice(2)
const target = argv
  .find((argument) => argument.startsWith('--target='))
  ?.slice('--target='.length)
const unknown = argv.filter((argument) => !argument.startsWith('--target='))

if (unknown.length > 0 || (target !== 'production' && target !== 'dev')) {
  console.error('Pass --target=production or --target=dev. Nothing read.')
  process.exit(2)
}

const variable =
  target === 'production' ? 'PROD_DIRECT_DATABASE_URL' : 'DIRECT_DATABASE_URL'
const url = process.env[variable]
if (!url) {
  console.error(`MISSING: ${variable}. Nothing read.`)
  process.exit(2)
}
console.log(`reading ${new URL(url).hostname}\n`)

const pool = new Pool({ connectionString: url, max: 1 })

try {
  await pool.query('BEGIN TRANSACTION READ ONLY')
  let total = 0
  let units = 0
  for (const table of ['Truck', 'Trailer']) {
    const { rows } = await pool.query(`
      select upper(trim(t.vin)) as vin,
             string_agg(t."unitNumber" || ' · ' || c.name, '  |  '
                        order by t."createdAt") as units,
             count(*)::int as n
        from "${table}" t
        join "Company" c on c.id = t."companyId"
       where t."deletedAt" is null
         and t.vin is not null and trim(t.vin) <> ''
       group by upper(trim(t.vin))
      having count(*) > 1
       order by 1
    `)
    console.log(
      `── ${table.toUpperCase()}S: ${rows.length} VIN(s) on two or more live rows`,
    )
    for (const row of rows) {
      console.log(`  ${row.vin}  ${row.units}`)
      units += row.n
    }
    total += rows.length
  }
  await pool.query('ROLLBACK')
  console.log(
    `\nDUPLICATE VINS ON ${target.toUpperCase()}: ${total} VIN(s), ${units} live unit(s).`,
  )
} finally {
  await pool.end()
}
