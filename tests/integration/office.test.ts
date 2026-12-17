import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { retryingClient } from '../retrying-client'
import { withOrg } from '@/lib/tenancy'
import { LOAD_WRITE_TIMEOUT_MS } from '@/lib/loads'
import { changeUserRole } from '@/lib/users'
import {
  deleteOfficeExpense,
  expenseList,
  lastOfficeRate,
  officeSummary,
  parseExpenseForm,
  parsePaymentForm,
  paymentList,
  readOfficeExpenses,
  readOfficePayments,
  readOfficeStaff,
  saveOfficeExpense,
  saveOfficePayment,
  saveOfficeStaff,
  setOfficeStaffActive,
  totalsOf,
} from '@/lib/office'
import { dropOrganization, seedOrganization, type OrgFixture } from './fixtures'
import type { PrismaClient } from '@/generated/prisma/client'

// ---------------------------------------------------------------------------
// THE DUSHANBE OFFICE AGAINST THE DATABASE (TMS §6.12, migration 79).
//
// Through the zebra_app role and row-level security, two organizations each
// carrying the fixture's office rows. The money is checked against Postgres's
// own SUM, an instrument that shares nothing with `officeSummary`.
// ---------------------------------------------------------------------------

let owner: PrismaClient
let orgA: OrgFixture
let orgB: OrgFixture
const nonce = Math.random().toString(36).slice(2, 8)
const today = new Date('2026-12-17T12:00:00.000Z')

const inOrg = <T>(
  fixture: OrgFixture,
  fn: Parameters<typeof withOrg<T>>[1],
): Promise<T> =>
  withOrg(fixture.organizationId, fn, {
    attribution: {
      userId: fixture.userId,
      ip: null,
      userAgent: 'office.test',
    },
    maxWaitMs: 15_000,
    timeoutMs: LOAD_WRITE_TIMEOUT_MS,
  })

const actorOf = (fixture: OrgFixture) => ({
  organizationId: fixture.organizationId,
  userId: fixture.userId,
})

const parsedExpense = (fields: Record<string, string>) => {
  const parsed = parseExpenseForm(
    {
      date: '12/17/2026',
      category: 'UTILITIES',
      description: `Electricity ${nonce}`,
      paidTo: 'Barqi Tojik',
      tjs: '1,094.00',
      rate: '10.94',
      ...fields,
    },
    today,
  )
  if (!parsed.ok) throw new Error(parsed.error)
  return parsed.value
}

beforeAll(async () => {
  owner = retryingClient(process.env.DIRECT_DATABASE_URL!)
  orgA = await seedOrganization(owner, `officeA`, nonce)
  orgB = await seedOrganization(owner, `officeB`, nonce)
}, 180_000)

afterAll(async () => {
  await dropOrganization(owner, orgA)
  await dropOrganization(owner, orgB)
  await owner.user.deleteMany({
    where: { email: { contains: `+o${nonce}@` } },
  })
  await owner.$disconnect()
})

describe('an expense, saved', () => {
  it('stores TJS, the rate and the USD they make, on a typed date', async () => {
    const saved = await inOrg(orgA, (tx) =>
      saveOfficeExpense(tx, actorOf(orgA), null, parsedExpense({})),
    )
    expect(saved.ok).toBe(true)
    const row = await owner.officeExpense.findUniqueOrThrow({
      where: { id: saved.ok ? saved.value.id : '' },
    })
    expect(row.date.toISOString().slice(0, 10)).toBe('2026-12-17')
    expect(row.amountTjsDirams).toBe(109_400)
    expect(row.rateTjsPerUsd4).toBe(109_400)
    expect(row.amountUsdCents).toBe(10_000)
    expect(row.enteredByUserId).toBe(orgA.userId)
    expect(row.organizationId).toBe(orgA.organizationId)
  })

  it('and the database refuses a rate of zero on its own', async () => {
    await expect(
      owner.officeExpense.create({
        data: {
          organizationId: orgA.organizationId,
          date: new Date('2026-12-17T00:00:00.000Z'),
          category: 'OTHER',
          description: 'no rate',
          amountTjsDirams: 100,
          rateTjsPerUsd4: 0,
          amountUsdCents: 0,
        },
      }),
    ).rejects.toThrow(/OfficeExpense_rate_positive|check constraint/i)
  })
})

describe('"the last rate used"', () => {
  it('is the rate on the row entered last, whichever book it is in', async () => {
    await inOrg(orgA, (tx) =>
      saveOfficeExpense(
        tx,
        actorOf(orgA),
        null,
        parsedExpense({ rate: '10.95' }),
      ),
    )
    expect(await inOrg(orgA, (tx) => lastOfficeRate(tx))).toBe(109_500)
  })
})

describe('a deleted expense', () => {
  it('leaves every list and total, and stays in the database and the audit trail', async () => {
    const saved = await inOrg(orgA, (tx) =>
      saveOfficeExpense(
        tx,
        actorOf(orgA),
        null,
        parsedExpense({ description: `To delete ${nonce}` }),
      ),
    )
    if (!saved.ok) throw new Error(saved.error)
    const id = saved.value.id
    const before = await inOrg(orgA, (tx) => readOfficeExpenses(tx))
    expect(before.map((row) => row.id)).toContain(id)

    const deleted = await inOrg(orgA, (tx) =>
      deleteOfficeExpense(tx, actorOf(orgA), id),
    )
    expect(deleted.ok).toBe(true)

    const after = await inOrg(orgA, (tx) => readOfficeExpenses(tx))
    expect(after.map((row) => row.id)).not.toContain(id)
    expect(after.length).toBe(before.length - 1)

    const kept = await owner.officeExpense.findUniqueOrThrow({ where: { id } })
    expect(kept.deletedAt).not.toBeNull()
    expect(kept.deletedByUserId).toBe(orgA.userId)

    const audit = await owner.auditLog.findMany({
      where: {
        organizationId: orgA.organizationId,
        entityType: 'OfficeExpense',
        entityId: id,
        // The extension names a soft delete for what it is (`actionFor`).
        action: 'DELETE',
      },
      select: { userId: true, changes: true },
    })
    expect(audit).toHaveLength(1)
    expect(audit[0]!.userId).toBe(orgA.userId)
    expect(Object.keys(audit[0]!.changes as object)).toContain('deletedAt')

    // A second delete finds nothing live, and says so.
    const again = await inOrg(orgA, (tx) =>
      deleteOfficeExpense(tx, actorOf(orgA), id),
    )
    expect(again).toEqual({ ok: false, error: 'notFound' })
  })
})

describe('staff pay', () => {
  it('pays an active person, refuses an inactive one on a new payment', async () => {
    const person = await inOrg(orgA, (tx) =>
      saveOfficeStaff(tx, actorOf(orgA), null, {
        name: `Dispatcher ${nonce}`,
        team: 'DISPATCH',
      }),
    )
    if (!person.ok) throw new Error(person.error)
    const staffId = person.value.id
    const input = parsePaymentForm(
      { staffId, date: '12/15/2026', tjs: '5470', rate: '10.94', note: '' },
      today,
    )
    if (!input.ok) throw new Error(input.error)

    const paid = await inOrg(orgA, (tx) =>
      saveOfficePayment(tx, actorOf(orgA), null, input.value),
    )
    expect(paid.ok).toBe(true)

    await inOrg(orgA, (tx) => setOfficeStaffActive(tx, staffId, false))
    const refused = await inOrg(orgA, (tx) =>
      saveOfficePayment(tx, actorOf(orgA), null, input.value),
    )
    expect(refused).toEqual({ ok: false, error: 'staffInactive' })

    // The payment already made stays, under an inactive person.
    const payments = await inOrg(orgA, (tx) => readOfficePayments(tx))
    expect(payments.filter((row) => row.staffId === staffId)).toHaveLength(1)
    const staff = await inOrg(orgA, (tx) => readOfficeStaff(tx))
    expect(staff.find((row) => row.id === staffId)?.active).toBe(false)

    // And a person with payments cannot be deleted at all (NO ACTION).
    await expect(
      owner.officeStaff.delete({ where: { id: staffId } }),
    ).rejects.toThrow()
  })
})

describe('the Summary agrees with the lists and with Postgres', () => {
  it('over December, in TJS and USD, both above zero', async () => {
    const range = { from: '2026-12-01', to: '2026-12-31' }
    const { expenses, payments } = await inOrg(orgA, async (tx) => ({
      expenses: await readOfficeExpenses(tx),
      payments: await readOfficePayments(tx),
    }))
    const summary = officeSummary(expenses, payments, range)
    const listed = {
      expenses: totalsOf(expenseList(expenses, range)),
      staff: totalsOf(paymentList(payments, range)),
    }
    expect(summary.total.expenses).toEqual(listed.expenses)
    expect(summary.total.staff).toEqual(listed.staff)

    const sql = async (table: 'OfficeExpense' | 'OfficeStaffPayment') => {
      const rows = await owner.$queryRawUnsafe<
        { tjs: bigint | null; usd: bigint | null }[]
      >(
        `SELECT SUM("amountTjsDirams") AS tjs, SUM("amountUsdCents") AS usd
           FROM "${table}"
          WHERE "organizationId" = $1 AND "deletedAt" IS NULL
            AND "date" BETWEEN $2::date AND $3::date`,
        orgA.organizationId,
        range.from,
        range.to,
      )
      return { tjs: Number(rows[0]!.tjs ?? 0), usd: Number(rows[0]!.usd ?? 0) }
    }
    const fromSql = {
      expenses: await sql('OfficeExpense'),
      staff: await sql('OfficeStaffPayment'),
    }
    expect(fromSql.expenses.tjs).toBeGreaterThan(0)
    expect(fromSql.staff.usd).toBeGreaterThan(0)
    expect(summary.total.expenses).toEqual(fromSql.expenses)
    expect(summary.total.staff).toEqual(fromSql.staff)
  })
})

describe('row-level security', () => {
  it('each organization reads its own office rows and none of the other’s', async () => {
    const a = await inOrg(orgA, (tx) => readOfficeExpenses(tx))
    const b = await inOrg(orgB, (tx) => readOfficeExpenses(tx))
    expect(a.length).toBeGreaterThan(0)
    expect(b.length).toBeGreaterThan(0)
    const bIds = new Set(b.map((row) => row.id))
    expect(a.filter((row) => bIds.has(row.id))).toEqual([])
    expect(b.map((row) => row.id)).toEqual(orgB.ids.officeExpense)
  })
})

describe('the OFFICE role, from /users', () => {
  it('an owner changes a member to OFFICE and back', async () => {
    const user = await owner.user.create({
      data: {
        email: `member+o${nonce}@example.test`,
        name: `Member ${nonce}`,
        passwordHash: 'x',
        isActive: true,
      },
      select: { id: true },
    })
    await owner.membership.create({
      data: {
        userId: user.id,
        organizationId: orgA.organizationId,
        role: 'MANAGER',
      },
    })
    const actor = { userId: orgA.userId, role: 'OWNER' as const }
    const toOffice = await inOrg(orgA, (tx) =>
      changeUserRole(tx, orgA.organizationId, actor, user.id, 'OFFICE'),
    )
    expect(toOffice).toMatchObject({ ok: true, from: 'MANAGER', to: 'OFFICE' })
    const back = await inOrg(orgA, (tx) =>
      changeUserRole(tx, orgA.organizationId, actor, user.id, 'MANAGER'),
    )
    expect(back).toMatchObject({ ok: true, from: 'OFFICE', to: 'MANAGER' })
  })
})
