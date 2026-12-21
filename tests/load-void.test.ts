import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { voidRefusal, voidScopeOf, type VoidFacts } from '@/lib/load-void'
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
