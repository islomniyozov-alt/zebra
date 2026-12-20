import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { netPayFrom, statementHistory } from '@/lib/statement-post'
import {
  ADDITION_TYPES,
  BATCH_CHARGE_TYPES,
  adjustmentDescription,
  batchChargeInputRefusal,
} from '@/lib/batch-charges'
import { deriveBatchStatus } from '@/lib/batch-status'
import { translator } from '@/lib/i18n'

// ---------------------------------------------------------------------------
// UNPOST, ADDITIONS & DEDUCTIONS, ADJUSTMENT AFTER PAID — the pure parts and
// the wiring (TMS §6.2.10 part 10, v11.78). The rows are
// tests/integration/statement-unpost.test.ts.
// ---------------------------------------------------------------------------

const read = (...path: string[]) =>
  readFileSync(join(process.cwd(), ...path), 'utf8')

describe('Net pay, in the brief’s terms', () => {
  it('earnings + additions − deductions − advances − fuel − tolls, from the lines', () => {
    expect(
      netPayFrom({
        loadLineAmounts: [30_000, 60_000],
        lines: [
          { type: 'Bonus', totalCents: 10_000 },
          { type: 'Insurance', totalCents: -5_000 },
          { type: 'Advance', totalCents: -20_000 },
          { type: 'Fuel', totalCents: -15_000 },
          { type: 'Tolls', totalCents: -1_000 },
        ],
        advancesPaidCents: 0,
        reimbursementsCents: 2_000,
      }),
    ).toEqual({
      earningsCents: 90_000,
      additionsCents: 12_000,
      deductionsCents: 5_000,
      advancesCents: 20_000,
      fuelCents: 15_000,
      tollsCents: 1_000,
      netCents: 61_000,
    })
  })
})

describe('the history line', () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 20, 9, minute))
  it('posted, unposted, posted again, paid — in time order, whatever order the rows came in', () => {
    expect(
      statementHistory([
        { at: at(3), from: 'APPROVED', to: 'PAID', actor: 'C' },
        { at: at(0), from: 'DRAFT', to: 'APPROVED', actor: 'A' },
        { at: at(2), from: 'DRAFT', to: 'APPROVED', actor: 'B' },
        { at: at(1), from: 'APPROVED', to: 'DRAFT', actor: 'B' },
        // A rebuilt draft's CREATE, and a change with no status: not events.
        { at: at(1), from: null, to: 'DRAFT', actor: null },
      ]).map((event) => [event.kind, event.actor]),
    ).toEqual([
      ['posted', 'A'],
      ['unposted', 'B'],
      ['reposted', 'B'],
      ['paid', 'C'],
    ])
  })
})

describe('Add addition and Add deduction', () => {
  const ask = {
    settlementIds: ['s'],
    description: 'x',
    amountCents: 100,
  }
  it('each direction takes its own labels and refuses the other’s', () => {
    expect(
      batchChargeInputRefusal({ ...ask, type: 'Bonus', direction: 'addition' }),
    ).toBeNull()
    expect(
      batchChargeInputRefusal({
        ...ask,
        type: 'Bonus',
        direction: 'deduction',
      }),
    ).toBe('bad_type')
    expect(
      batchChargeInputRefusal({
        ...ask,
        type: 'Insurance',
        direction: 'addition',
      }),
    ).toBe('bad_type')
    // No direction is a deduction, as every caller before v11.78 meant.
    expect(batchChargeInputRefusal({ ...ask, type: 'Insurance' })).toBeNull()
  })

  it('no addition label the engine hides or branches on', () => {
    for (const hidden of ['Reimbursement', 'Advance', 'Escrow', 'Fuel']) {
      expect(ADDITION_TYPES as readonly string[]).not.toContain(hidden)
    }
    expect(BATCH_CHARGE_TYPES).not.toContain('Escrow')
  })

  it('an adjustment points back at the Paid statement by number', () => {
    expect(adjustmentDescription('ST-005301', '  Missed bonus ')).toBe(
      'Adjustment to ST-005301 — Missed bonus',
    )
  })
})

describe('the batch follows', () => {
  it('one of two unposted is PARTIAL, both is DRAFT', () => {
    expect(deriveBatchStatus(['DRAFT', 'APPROVED'])).toBe('PARTIAL')
    expect(deriveBatchStatus(['DRAFT', 'DRAFT'])).toBe('DRAFT')
  })
})

describe('the wiring', () => {
  const page = read('src', 'app', '(app)', 'settlements', '[id]', 'page.tsx')
  const actions = read('src', 'app', '(app)', 'settlements', 'actions.ts')

  it('Unpost asks settlement:approve and calls the one function', () => {
    const body = actions.slice(
      actions.indexOf('export async function unpostStatementAction('),
    )
    expect(body).toMatch(
      /withCurrentOrg\('approve', 'settlement',[\s\S]*?unpostStatement\(tx,/,
    )
  })

  it('Unpost shows on a Posted statement, for whoever may post, never on imported history', () => {
    expect(page).toMatch(
      /settlement\.status === 'APPROVED' &&\s*mayApprove &&\s*!settlement\.imported \? \(\s*<Unpost/,
    )
  })

  it('the adjustment shows on a Paid statement only, never on imported history', () => {
    expect(page).toMatch(
      /settlement\.status === 'PAID' && mayEdit && !settlement\.imported \? \(\s*<section[^>]*>\s*<AdjustNextStatement/,
    )
  })

  it('the tab offers both forms, and is called Additions & deductions in both locales', () => {
    expect(page).toContain('direction="addition"')
    expect(page).toContain('direction="deduction"')
    expect(translator('en')('statement.tab.oneTime')).toBe(
      'Additions & deductions',
    )
    expect(translator('ru')('statement.tab.oneTime')).toBe(
      'Начисления и удержания',
    )
  })

  it('single Post and Finalise run the same ledger step', () => {
    const settlements = read('src', 'lib', 'settlements.ts')
    const batch = read('src', 'lib', 'settlement-batch.ts')
    expect(settlements).toContain('await applyPostEffects(tx, batch, {')
    expect(batch).toContain('await applyPostEffects(tx, batch, settlement)')
    // And Finalise no longer carries its own copy.
    expect(batch).not.toContain('tx.driverEscrowEntry.create(')
  })
})
