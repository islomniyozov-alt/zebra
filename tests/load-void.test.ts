import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { voidRefusal, voidScopeOf, type VoidFacts } from '@/lib/load-void'
import { draftNumberAvoiding, draftNumberFor } from '@/lib/settlement-number'
import type { Role } from '@/generated/prisma/client'

// VOID, ONE LOAD OR MANY (TMS §6.7 v11.80): the refusal predicate, who may,
// and the two places the voided switch must reach.

const clean: VoidFacts = {
  billingStatus: 'UNINVOICED',
  filedAt: null,
  onLiveInvoice: false,
  paymentApplied: false,
  onPostedStatement: false,
}

describe('voidRefusal', () => {
  it('voids a load that carries no money', () => {
    expect(voidRefusal(clean)).toBeNull()
    expect(voidRefusal({ ...clean, billingStatus: 'READY_TO_INVOICE' })).toBe(
      null,
    )
  })

  it('names each reason, the most specific first', () => {
    expect(voidRefusal({ ...clean, onLiveInvoice: true })).toBe('invoiced')
    expect(voidRefusal({ ...clean, billingStatus: 'INVOICED' })).toBe(
      'invoiced',
    )
    expect(voidRefusal({ ...clean, billingStatus: 'DISPUTED' })).toBe(
      'invoiced',
    )
    expect(
      voidRefusal({ ...clean, onLiveInvoice: true, paymentApplied: true }),
    ).toBe('paymentApplied')
    expect(voidRefusal({ ...clean, billingStatus: 'PAID' })).toBe(
      'paymentApplied',
    )
    expect(voidRefusal({ ...clean, filedAt: new Date() })).toBe('factored')
    expect(voidRefusal({ ...clean, billingStatus: 'FILED_WITH_FACTOR' })).toBe(
      'factored',
    )
    expect(voidRefusal({ ...clean, onPostedStatement: true })).toBe(
      'statementPosted',
    )
    expect(
      voidRefusal({ ...clean, billingStatus: 'CLOSED_IN_DATATRUCK' }),
    ).toBe('closedHistory')
  })
})

describe('voidScopeOf', () => {
  const scope = (role: Role) =>
    voidScopeOf({ userId: 'u', organizationId: 'o', role, companyScopes: [] })

  it('Owner, Admin and Accounting void any number; Dispatcher and Manager one uncrewed load; the rest none', () => {
    expect(scope('OWNER')).toBe('full')
    expect(scope('ADMIN')).toBe('full')
    expect(scope('ACCOUNTING')).toBe('full')
    expect(scope('DISPATCHER')).toBe('single')
    expect(scope('MANAGER')).toBe('single')
    expect(scope('DRIVER')).toBe('none')
    expect(scope('OFFICE')).toBe('none')
  })

  it('a revoked grant is revoked', () => {
    expect(
      voidScopeOf({
        userId: 'u',
        organizationId: 'o',
        role: 'ACCOUNTING',
        companyScopes: [],
        permissionOverrides: { revoke: ['load.void:update'] },
      }),
    ).toBe('none')
  })
})

describe('the voided switch', () => {
  // ONE SWITCH, TWO SPELLINGS: the Prisma `where` and the grouped count's SQL
  // must both read `voided`, or the list and its numbers disagree.
  it('reaches both spellings of the list’s base filter', () => {
    const prisma = readFileSync('src/lib/load-list.ts', 'utf8')
    expect(prisma).toContain(
      'params.voided ? { deletedAt: { not: null } } : { deletedAt: null }',
    )
    const sql = readFileSync('src/lib/load-list-counts.ts', 'utf8')
    expect(sql).toMatch(
      /params\.voided\s*\?\s*Prisma\.sql`l\."deletedAt" IS NOT NULL`/,
    )
  })
})

// BULK VOID AT ANY COUNT (TMS §6.7 v11.82; owner's report 2026-12-22: 166
// loads answered 500 — a rebuilt draft took a Void statement's placeholder).

describe('draftNumberAvoiding', () => {
  const base = draftNumberFor('batch-0000aaaa', 'driver-0000bbbb')

  it('is the plain placeholder when the batch holds no such number', () => {
    expect(
      draftNumberAvoiding('batch-0000aaaa', 'driver-0000bbbb', new Set()),
    ).toBe(base)
    expect(
      draftNumberAvoiding(
        'batch-0000aaaa',
        'driver-0000bbbb',
        new Set(['ST-000001']),
      ),
    ).toBe(base)
  })

  it('steps past a number a Void statement holds, and past the next too', () => {
    expect(
      draftNumberAvoiding('batch-0000aaaa', 'driver-0000bbbb', new Set([base])),
    ).toBe(`${base}-2`)
    expect(
      draftNumberAvoiding(
        'batch-0000aaaa',
        'driver-0000bbbb',
        new Set([base, `${base}-2`]),
      ),
    ).toBe(`${base}-3`)
  })
})

describe('the rebuild leaves the void’s transaction', () => {
  const lib = readFileSync('src/lib/load-void.ts', 'utf8')
  const action = readFileSync('src/app/(app)/loads/void-actions.ts', 'utf8')
  const bodyOf = (source: string, name: string) => {
    const start = source.indexOf(`export async function ${name}(`)
    expect(start).toBeGreaterThan(-1)
    const next = source.indexOf('\nexport ', start + 1)
    return source.slice(start, next === -1 ? undefined : next)
  }

  it('voidLoads writes and does not rebuild; rebuildDrafts rebuilds one batch per transaction', () => {
    expect(bodyOf(lib, 'voidLoads')).not.toMatch(/refreshDraft\(/)
    expect(bodyOf(lib, 'rebuildDrafts')).toMatch(
      /inTransaction\(\(tx\) => refreshDraft\(tx, batch\.id\)\)/,
    )
  })

  it('the action rebuilds after the void’s withCurrentOrg returns, not inside it', () => {
    const voidTx = action.indexOf('runVoid(tx')
    const rebuild = action.indexOf('rebuildDrafts(inTransaction')
    expect(voidTx).toBeGreaterThan(-1)
    expect(rebuild).toBeGreaterThan(voidTx)
    // The void's transaction closes before the rebuild is called.
    const between = action.slice(voidTx, rebuild)
    expect(between).toMatch(
      /\{ timeoutMs: SETTLEMENT_BATCH_TIMEOUT_MS \},?\s*\)/,
    )
  })

  it('the dialog says it is working, and the result line carries one Undo for the action', () => {
    const controls = readFileSync(
      'src/app/(app)/loads/VoidControls.tsx',
      'utf8',
    )
    expect(controls).toMatch(/pending && sent === 'confirm'/)
    expect(controls).toMatch(/data-void-working/)
    expect(controls).toMatch(
      /for \(const id of state\.undoIds\) data\.append\('load', id\)/,
    )
    expect(action).toMatch(
      /undoIds: outcome\.mode === 'void' \? outcome\.ids : \[\]/,
    )
  })
})
