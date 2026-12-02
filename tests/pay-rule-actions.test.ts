import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { changePayRuleAction } from '@/app/(app)/drivers/pay-actions'
import { PAY_CHANGE_INITIAL } from '@/app/(app)/drivers/pay-state'

// ---------------------------------------------------------------------------
// WHAT ACCOUNTING SEES WHEN THEY MISTYPE A PAY RATE.
//
// The timeline itself — trim, replace, recalculate, delete — is covered by
// `tests/driver-pay-plan.test.ts` and `tests/integration/pay-rule-change.test.ts`.
// The ACTION is what a person touches: the form parsing and the error mapping
// between a typed box and a message on the screen.
//
// ── THESE RUN WITHOUT AUTH, AND THAT IS THE POINT ─────────────────────────
//
// Every branch below returns BEFORE `withCurrentOrg` is reached, because the
// parsing happens first. So the surface a person hits by typing is testable
// without standing up an auth context — which is the argument AGENTS.md makes
// for keeping actions thin, read from the other direction.
// ---------------------------------------------------------------------------

const form = (fields: Record<string, string>): FormData => {
  const data = new FormData()
  for (const [key, value] of Object.entries(fields)) data.append(key, value)
  return data
}

const change = (fields: Record<string, string>) =>
  changePayRuleAction('drv_1', PAY_CHANGE_INITIAL, form(fields))

describe('a mistyped figure never reaches the database', () => {
  it('names a bad PERCENTAGE as a percentage problem', async () => {
    const out = await change({
      type: 'PERCENT_GROSS',
      percent: 'thirty-ish',
      effectiveFrom: '2026-09-04',
    })
    expect(out.error).toBe('payRule.error.badPercent')
    expect(out.review).toBeNull()
    expect(out.done).toBeNull()
  })

  it('names a bad PER-MILE rate as a per-mile problem', async () => {
    // NOT the percent message. Somebody fixing the wrong field is somebody
    // who thinks the software is broken.
    const out = await change({
      type: 'PER_MILE',
      perMile: 'sixty cents',
      effectiveFrom: '2026-09-04',
    })
    expect(out.error).toBe('payRule.error.badPerMile')
  })

  it('names a bad FLAT amount as a flat problem', async () => {
    const out = await change({
      type: 'FLAT_PER_LOAD',
      flat: 'a lot',
      effectiveFrom: '2026-09-04',
    })
    expect(out.error).toBe('payRule.error.badFlat')
  })

  it('reads ONLY the figure its type needs', async () => {
    // A PER_MILE change whose per-mile box is VALID and whose percent box is
    // rubbish must get past the money parsing and fail on the date — the
    // next thing it reads. Parsing all three would fail on the percent.
    const out = await change({
      type: 'PER_MILE',
      percent: 'nonsense',
      perMile: '0.60',
    })
    expect(out.error).toBe('payRule.error.badDates')
  })
})

describe('the effective date', () => {
  it('refuses a missing one', async () => {
    const out = await change({ type: 'PERCENT_GROSS', percent: '30' })
    expect(out.error).toBe('payRule.error.badDates')
  })

  it('refuses an unreadable one', async () => {
    const out = await change({
      type: 'PERCENT_GROSS',
      percent: '30',
      effectiveFrom: 'next Tuesday',
    })
    expect(out.error).toBe('payRule.error.badDates')
  })

  it('takes no end date at all: a rule ends only where the next begins', () => {
    // v11.51's "Until" box and its Close are gone (v11.63). The action reads
    // no `effectiveTo`, so no typed date can end a rule early.
    const actions = readFileSync('src/app/(app)/drivers/pay-actions.ts', 'utf8')
    expect(actions).not.toContain("'effectiveTo'")
    expect(actions).not.toContain('closePayRule')
  })
})

describe('every refusal the domain function can return has a message', () => {
  it('maps all of them, so none falls through to "driver not found"', () => {
    // `ERRORS[outcome.reason] ?? 'payRule.error.driverNotFound'` — a reason
    // with no entry would tell somebody their DRIVER is missing. The union is
    // the source of truth, so this reads it from the source.
    const source = readFileSync('src/lib/driver-pay.ts', 'utf8')
    const union = /export type SaveRuleFailure =([\s\S]*?)\n\n/.exec(source)
    expect(union).not.toBeNull()
    const reasons = [...(union![1] ?? '').matchAll(/'([a-z_]+)'/g)].map(
      (m) => m[1]!,
    )
    expect(reasons.length).toBeGreaterThan(3)
    // And there is no overlap refusal left to map (v11.63).
    expect(reasons).not.toContain('overlaps')

    const actions = readFileSync('src/app/(app)/drivers/pay-actions.ts', 'utf8')
    for (const reason of reasons) {
      expect(
        actions,
        `${reason} has no message and would read as "driver not found"`,
      ).toContain(`${reason}:`)
    }
  })
})
