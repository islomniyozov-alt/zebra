import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  payRuleRowsFrom,
  planChange,
  ruleInForce,
  ruleStatus,
  type RuleSpan,
} from '@/lib/driver-pay'
import { payHistory, paySummary } from '@/lib/pay-rule-view'
import { can, type AuthorizedSession } from '@/lib/permissions'
import { translator } from '@/lib/i18n'

// ---------------------------------------------------------------------------
// ACCOUNTING → PAY, THE TIMELINE (TMS §6.4 part 2 v11.63). Pure: where a
// Change goes, what is Current, and the three bugs the rebuild kills —
//
//   1. a rule closed on its own start day still showing Current;
//   2. Close not closing (a rule ended today stayed Current today);
//   3. "already set" refused on a backdate.
// ---------------------------------------------------------------------------

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`)
const end = (iso: string) => new Date(`${iso}T23:59:59.999Z`)
const span = (id: string, from: string, to: string | null): RuleSpan => ({
  id,
  effectiveFrom: day(from),
  effectiveTo: to === null ? null : end(to),
})

const raw = (
  id: string,
  from: Date,
  to: Date | null,
  percentBps = 9000,
): Record<string, unknown> => ({
  id,
  type: 'PERCENT_GROSS',
  percentBps,
  perMileCents: null,
  flatCents: null,
  effectiveFrom: from.toISOString(),
  effectiveTo: to?.toISOString() ?? null,
  notes: null,
  createdAt: '2026-08-01T10:00:00.000Z',
  createdBy: 'Uktam',
  changedAt: null,
  changedBy: null,
  used: false,
})

describe('planChange — where "from this date, pay this" goes', () => {
  it('trims the rule running into the date to the end of the day before', () => {
    const plan = planChange(
      [span('ninety', '2026-08-01', null)],
      day('2026-10-01'),
    )
    expect(plan).toEqual({
      from: day('2026-10-01'),
      trim: ['ninety'],
      replace: [],
      nextId: null,
      effectiveTo: null,
    })
  })

  it('BUG 3: a backdate before every rule is inserted, never refused', () => {
    const plan = planChange(
      [span('ninety', '2026-08-01', null)],
      day('2026-07-01'),
    )
    expect(plan.trim).toEqual([])
    expect(plan.replace).toEqual([])
    expect(plan.nextId).toBe('ninety')
    expect(plan.effectiveTo).toEqual(end('2026-07-31'))
  })

  it('a backdate into the middle trims the earlier rule and stops before the later one', () => {
    const plan = planChange(
      [span('a', '2026-01-01', '2026-07-31'), span('b', '2026-08-01', null)],
      day('2026-05-15'),
    )
    expect(plan.trim).toEqual(['a'])
    expect(plan.nextId).toBe('b')
    expect(plan.effectiveTo).toEqual(end('2026-07-31'))
  })

  it('a rule starting the same day is replaced, by day even when stored at 05:00', () => {
    const plan = planChange(
      [
        {
          id: 'imported',
          effectiveFrom: new Date('2026-08-01T05:00:00.000Z'),
          effectiveTo: null,
        },
      ],
      new Date('2026-08-01T00:00:00.000Z'),
    )
    expect(plan.replace).toEqual(['imported'])
    expect(plan.trim).toEqual([])
  })

  it('leaves alone a rule that ended before the date, or one replaced before it began', () => {
    const plan = planChange(
      [
        span('old', '2025-01-01', '2025-12-31'),
        {
          id: 'never',
          effectiveFrom: day('2026-03-01'),
          effectiveTo: new Date(day('2026-03-01').getTime() - 1),
        },
      ],
      day('2026-06-01'),
    )
    expect(plan.trim).toEqual([])
  })

  it('the result never puts two rules on one day', () => {
    const rules = [
      span('a', '2025-01-01', '2025-12-31'),
      span('b', '2026-01-01', '2026-06-30'),
      span('c', '2026-07-01', null),
    ]
    for (const from of [
      '2024-06-01',
      '2025-06-15',
      '2026-01-01',
      '2026-07-01',
      '2027-02-01',
    ]) {
      const plan = planChange(rules, day(from))
      const after: RuleSpan[] = rules
        .filter((rule) => !plan.replace.includes(rule.id))
        .map((rule) =>
          plan.trim.includes(rule.id)
            ? { ...rule, effectiveTo: new Date(plan.from.getTime() - 1) }
            : rule,
        )
      after.push({
        id: 'new',
        effectiveFrom: plan.from,
        effectiveTo: plan.effectiveTo,
      })
      for (
        let t = day('2024-01-01').getTime();
        t < day('2028-01-01').getTime();
        t += 86_400_000 * 3
      ) {
        const inForce = after.filter(
          (rule) =>
            rule.effectiveFrom.getTime() <= t &&
            (rule.effectiveTo?.getTime() ?? Infinity) >= t,
        )
        expect(
          inForce.length,
          `${from}: ${new Date(t).toISOString()}`,
        ).toBeLessThanOrEqual(1)
      }
    }
  })
})

describe('Current is computed from today, never stored', () => {
  const now = new Date('2026-12-02T15:00:00.000Z')

  it('BUG 1: a rule replaced on its own start day is never Current', () => {
    const replaced: RuleSpan = {
      id: 'r',
      effectiveFrom: day('2026-12-02'),
      effectiveTo: new Date(day('2026-12-02').getTime() - 1),
    }
    expect(ruleInForce([{ ...replaced, ...figures }], now)).toBeNull()
    expect(ruleStatus(replaced, null, now)).toBe('replaced')
  })

  it('BUG 1: a rule ended on its own start day is not Current on any later day', () => {
    const rows = payRuleRowsFrom(
      [raw('oneday', day('2026-11-20'), end('2026-11-20'))],
      now,
    )
    expect(rows[0]!.isCurrent).toBe(false)
    expect(rows[0]!.status).toBe('ended')
  })

  it('BUG 2: a change effective today leaves the old rule not Current today', () => {
    // The change trims it to the end of YESTERDAY; v11.51's Close ended it at
    // the end of TODAY, so it stayed Current all day.
    const rows = payRuleRowsFrom(
      [
        raw('old', day('2026-08-01'), end('2026-12-01'), 9000),
        raw('new', day('2026-12-02'), null, 8800),
      ],
      now,
    )
    expect(rows.map((row) => [row.id, row.isCurrent, row.status])).toEqual([
      ['new', true, 'current'],
      ['old', false, 'ended'],
    ])
  })

  it('a scheduled rule is "Starts later", and the line names it when none is in force', () => {
    const rows = payRuleRowsFrom([raw('later', day('2027-01-01'), null)], now)
    expect(rows[0]!.status).toBe('upcoming')
    const t = translator('en')
    expect(paySummary(rows, t, 'en')).toBe(
      'No pay rule in force today. 90% of gross from 2027-01-01.',
    )
  })
})

describe('the line and History in words', () => {
  const t = translator('en')
  const now = new Date('2026-12-02T15:00:00.000Z')

  it('reads "Pays 90% of gross since 2026-08-01"', () => {
    const rows = payRuleRowsFrom([raw('ninety', day('2026-08-01'), null)], now)
    expect(paySummary(rows, t, 'en')).toBe('Pays 90% of gross since 2026-08-01')
  })

  it('reads a zone-less timestamp (json_agg’s shape) as UTC, not local time', () => {
    // `new Date('2026-08-01T00:00:00')` is local time: on a UTC-5 machine it
    // is 05:00Z, and a rule ending '2026-12-01T23:59:59.999' would still be
    // Current at 02:00Z on the 2nd. The head sends exactly this shape.
    const rows = payRuleRowsFrom(
      [
        {
          ...raw('ninety', day('2026-08-01'), null),
          effectiveFrom: '2026-08-01T00:00:00',
          effectiveTo: '2026-12-01T23:59:59.999',
        },
      ],
      new Date('2026-12-02T02:00:00.000Z'),
    )
    expect(rows[0]!.effectiveFrom.toISOString()).toBe(
      '2026-08-01T00:00:00.000Z',
    )
    expect(rows[0]!.isCurrent).toBe(false)
  })

  it('History names who set and changed each rule, and offers Delete only when unused', () => {
    const rows = payRuleRowsFrom(
      [
        {
          ...raw('ninety', day('2026-08-01'), end('2026-11-30')),
          changedAt: '2026-12-01T09:00:00.000Z',
          changedBy: 'Islom',
          used: true,
        },
        raw('eighty-eight', day('2026-12-01'), null, 8800),
      ],
      now,
    )
    const history = payHistory(rows, t, 'en')
    expect(
      history.map((row) => [
        row.figure,
        row.from,
        row.to,
        row.status,
        row.set,
        row.changed,
        row.deletable,
      ]),
    ).toEqual([
      [
        '88% of gross',
        '2026-12-01',
        'open',
        'Current',
        'Set by Uktam on 2026-08-01',
        null,
        true,
      ],
      [
        '90% of gross',
        '2026-08-01',
        '2026-11-30',
        'Ended',
        'Set by Uktam on 2026-08-01',
        'Changed by Islom on 2026-12-01',
        false,
      ],
    ])
  })
})

describe('who may do it', () => {
  const accounting: AuthorizedSession = {
    userId: 'u',
    organizationId: 'o',
    role: 'ACCOUNTING',
    companyScopes: [],
  }

  it('ACCOUNTING may change and delete — both ask for driver.pay:update and nothing else', () => {
    expect(can(accounting, 'update', 'driver.pay')).toBe(true)
    const actions = readFileSync('src/app/(app)/drivers/pay-actions.ts', 'utf8')
    const gates = [
      ...actions.matchAll(/withCurrentOrg\(\s*'(\w+)',\s*'([\w.]+)'/g),
    ].map((m) => `${m[1]}:${m[2]}`)
    expect(gates.length).toBe(3) // change, delete, pay-to
    expect(new Set(gates)).toEqual(new Set(['update:driver.pay']))
  })
})

const figures = {
  type: 'PERCENT_GROSS' as const,
  percentBps: 9000,
  perMileCents: null,
  flatCents: null,
}
