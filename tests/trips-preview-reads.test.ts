import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// ---------------------------------------------------------------------------
// "READ THE FILE" COSTS A FIXED NUMBER OF STATEMENTS (TMS §7.15, v11.68).
//
// The preview used to await `planTripWrite` once per trip inside one read
// transaction; a 307-trip export expired it after 25 trips on 2026-12-17 and
// the screen answered a bare 500. The action is a 'use server' file nothing
// can call, so its shape is pinned here by source: the preview reads through
// `planTripWrites` (one statement, held equal to `planTripWrite` in
// tests/integration/trips-import.test.ts), and a failure comes back as the
// sentence, not a throw.
// ---------------------------------------------------------------------------
const source = readFileSync(
  join(process.cwd(), 'src/app/(app)/loads/import/trips/actions.ts'),
  'utf8',
)
const preview = source.slice(
  source.indexOf('// --- what it would do'),
  source.indexOf('// --- preview'),
)

describe('the trips preview', () => {
  it('decides the whole file through planTripWrites, never per trip', () => {
    expect(preview).toContain('await planTripWrites(tx, plan.trips)')
    expect(preview).not.toMatch(/await planTripWrite\(/)
  })

  it('answers a failure in words', () => {
    expect(preview).toMatch(/catch \(error\)/)
    expect(preview).toContain("t('trips.error.previewFailed')")
  })
})
