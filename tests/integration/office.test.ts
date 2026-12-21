import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { retryingClient } from '../retrying-client'
import { withOrg } from '@/lib/tenancy'
import { LOAD_WRITE_TIMEOUT_MS } from '@/lib/loads'
import { changeUserRole } from '@/lib/users'
import {
  addOfficeCategory,
  addOfficeTeam,
  OFFICE_CATEGORIES,
  readOfficeCategories,
  renameOfficeCategory,
  setOfficeCategoryHidden,
  deleteOfficeAdvance,
  deleteOfficeExpense,
  deleteOfficeFunding,
  parseFundingForm,
  readOfficeFunding,
  saveOfficeFunding,
  parseAdvanceForm,
  parseEmployeeForm,
  parseExpenseForm,
  parsePaymentForm,
  parseRateForm,
  readOfficeEmployees,
  readOfficeExpenses,
  readOfficeRates,
  readOfficeTeams,
  saveOfficeAdvance,
  saveOfficeEmployee,
  saveOfficeExpense,
  saveOfficePayment,
  setOfficeEmployeeActive,
  setOfficeRate,
} from '@/lib/office'
import { payMonthLine } from '@/lib/office-pay'
import { cashBookList, cashBookRows, cashBookTotals } from '@/lib/office-cash'
import { dropOrganization, seedOrganization, type OrgFixture } from './fixtures'
import type { PrismaClient } from '@/generated/prisma/client'

// ---------------------------------------------------------------------------
// THE DUSHANBE OFFICE AGAINST THE DATABASE (TMS §6.12, migrations 79 and 81).
//
// Through the zebra_app role and row-level security, two organizations each
// carrying the fixture's office rows. The money is checked against Postgres's
// own SUM, an instrument that shares nothing with the Cash book (v11.77).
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

const ok = <T>(
  result: { ok: true; value: T } | { ok: false; error: string },
): T => {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const expenseInput = (fields: Record<string, string>) =>
  ok(
    parseExpenseForm(
      {
        date: '12/17/2026',
        category: 'UTILITIES',
        description: `Electricity ${nonce}`,
        paidTo: 'Barqi Tojik',
        amount: '1,094.00',
        currency: 'TJS',
        ...fields,
      },
      today,
    ),
  )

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

describe('one amount, its currency, the rate in force (R1, R2)', () => {
  it('a TJS expense stores the dirams, the rate on its date and the USD', async () => {
    const saved = ok(
      await inOrg(orgA, (tx) =>
        saveOfficeExpense(tx, actorOf(orgA), null, expenseInput({})),
      ),
    )
    const row = await owner.officeExpense.findUniqueOrThrow({
      where: { id: saved.id },
    })
    expect(row.date.toISOString().slice(0, 10)).toBe('2026-12-17')
    expect(row.currency).toBe('TJS')
    expect(row.amountMinor).toBe(109_400)
    expect(row.rateTjsPerUsd4).toBe(109_400)
    expect(row.amountTjsDirams).toBe(109_400)
    expect(row.amountUsdCents).toBe(10_000)
    expect(row.enteredByUserId).toBe(orgA.userId)
  })

  it('a USD expense stores the cents and the dirams they make', async () => {
    const saved = ok(
      await inOrg(orgA, (tx) =>
        saveOfficeExpense(
          tx,
          actorOf(orgA),
          null,
          expenseInput({ amount: '100', currency: 'USD' }),
        ),
      ),
    )
    const row = await owner.officeExpense.findUniqueOrThrow({
      where: { id: saved.id },
    })
    expect(row.currency).toBe('USD')
    expect(row.amountMinor).toBe(10_000)
    expect(row.amountUsdCents).toBe(10_000)
    expect(row.amountTjsDirams).toBe(109_400)
  })

  it('an entry dated before any rate is refused by name, and nothing is written', async () => {
    const before = await owner.officeExpense.count({
      where: { organizationId: orgA.organizationId },
    })
    const refused = await inOrg(orgA, (tx) =>
      saveOfficeExpense(
        tx,
        actorOf(orgA),
        null,
        expenseInput({ date: '12/31/2025' }),
      ),
    )
    expect(refused).toEqual({ ok: false, error: 'noRate' })
    expect(
      await owner.officeExpense.count({
        where: { organizationId: orgA.organizationId },
      }),
    ).toBe(before)
  })

  it('a new rate applies from its date on, and rows already saved keep theirs', async () => {
    const first = (
      await owner.officeExpense.findMany({
        where: { organizationId: orgA.organizationId, currency: 'TJS' },
        orderBy: { createdAt: 'asc' },
      })
    ).map((row) => [row.id, row.rateTjsPerUsd4, row.amountUsdCents])

    ok(
      await inOrg(orgA, (tx) =>
        setOfficeRate(
          tx,
          actorOf(orgA),
          ok(parseRateForm({ effectiveFrom: '01/01/2027', rate: '11' }, today)),
        ),
      ),
    )
    const rates = await inOrg(orgA, (tx) => readOfficeRates(tx))
    expect(rates.map((rate) => rate.rateTjsPerUsd4).sort()).toEqual([
      109_400, 110_000,
    ])

    const january = ok(
      await inOrg(orgA, (tx) =>
        saveOfficeExpense(
          tx,
          actorOf(orgA),
          null,
          expenseInput({ date: '01/05/2027' }),
        ),
      ),
    )
    const row = await owner.officeExpense.findUniqueOrThrow({
      where: { id: january.id },
    })
    expect(row.rateTjsPerUsd4).toBe(110_000)
    expect(row.amountUsdCents).toBe(9_945)

    const after = (
      await owner.officeExpense.findMany({
        where: { id: { in: first.map(([id]) => id as string) } },
        orderBy: { createdAt: 'asc' },
      })
    ).map((r) => [r.id, r.rateTjsPerUsd4, r.amountUsdCents])
    expect(after).toEqual(first)
  })

  it('and the database refuses a rate of zero on its own', async () => {
    await expect(
      owner.officeRate.create({
        data: {
          organizationId: orgA.organizationId,
          effectiveFrom: new Date('2026-12-17T00:00:00.000Z'),
          rateTjsPerUsd4: 0,
        },
      }),
    ).rejects.toThrow(/OfficeRate_rate_positive|check constraint/i)
  })
})

describe('an employee, an advance above the salary, and the month after (R3–R5)', () => {
  it('carries the excess into the next month, and a payment settles it', async () => {
    const employee = ok(
      await inOrg(orgA, (tx) =>
        saveOfficeEmployee(
          tx,
          actorOf(orgA),
          null,
          ok(
            parseEmployeeForm(
              {
                name: `Dispatcher ${nonce}`,
                team: 'DISPATCH',
                salary: '5000',
                startDate: '11/01/2026',
              },
              today,
            ),
          ),
          '2026-12-17',
        ),
      ),
    )
    ok(
      await inOrg(orgA, (tx) =>
        saveOfficeAdvance(
          tx,
          actorOf(orgA),
          null,
          ok(
            parseAdvanceForm(
              {
                staffId: employee.id,
                date: '11/10/2026',
                amount: '6000',
                currency: 'TJS',
              },
              today,
            ),
          ),
        ),
      ),
    )
    const book = async () =>
      (await inOrg(orgA, (tx) => readOfficeEmployees(tx))).find(
        (row) => row.id === employee.id,
      )!

    const november = payMonthLine(await book(), '2026-11')
    expect(november).toMatchObject({
      salary: 500_000,
      advances: 600_000,
      net: 0,
      remaining: 0,
      carryOut: 100_000,
    })
    const december = payMonthLine(await book(), '2026-12')
    expect(december).toMatchObject({
      salary: 500_000,
      carryIn: 100_000,
      net: 400_000,
      remaining: 400_000,
      settled: false,
    })

    ok(
      await inOrg(orgA, (tx) =>
        saveOfficePayment(
          tx,
          actorOf(orgA),
          null,
          ok(
            parsePaymentForm(
              {
                staffId: employee.id,
                payMonth: '2026-12',
                date: '12/17/2026',
                amount: '4000',
                currency: 'TJS',
              },
              today,
            ),
          ),
        ),
      ),
    )
    expect(payMonthLine(await book(), '2026-12')).toMatchObject({
      paid: 400_000,
      remaining: 0,
      carryOut: 0,
      settled: true,
      balance: 0,
    })

    // Inactive: no new advance, the salary stops NEXT month, nobody deleted.
    ok(
      await inOrg(orgA, (tx) =>
        setOfficeEmployeeActive(
          tx,
          actorOf(orgA),
          employee.id,
          false,
          '2026-12-17',
        ),
      ),
    )
    const refused = await inOrg(orgA, (tx) =>
      saveOfficeAdvance(tx, actorOf(orgA), null, {
        staffId: employee.id,
        date: '2026-12-18',
        currency: 'TJS',
        amountMinor: 100,
        note: null,
      }),
    )
    expect(refused).toEqual({ ok: false, error: 'staffInactive' })
    expect(payMonthLine(await book(), '2026-12').salary).toBe(500_000)
    expect(payMonthLine(await book(), '2027-01').salary).toBe(0)
    await expect(
      owner.officeStaff.delete({ where: { id: employee.id } }),
    ).rejects.toThrow()
  })
})

describe('a deleted advance', () => {
  it('leaves the books, stays in the database, and the audit trail says DELETE', async () => {
    const staffId = orgA.ids.officeStaff![0]!
    const saved = ok(
      await inOrg(orgA, (tx) =>
        saveOfficeAdvance(tx, actorOf(orgA), null, {
          staffId,
          date: '2026-12-16',
          currency: 'TJS',
          amountMinor: 12_300,
          note: `To delete ${nonce}`,
        }),
      ),
    )
    const advancesOn = async () =>
      (await inOrg(orgA, (tx) => readOfficeEmployees(tx)))
        .find((row) => row.id === staffId)!
        .advances.map((row) => row.id)
    expect(await advancesOn()).toContain(saved.id)

    ok(
      await inOrg(orgA, (tx) =>
        deleteOfficeAdvance(tx, actorOf(orgA), saved.id),
      ),
    )
    expect(await advancesOn()).not.toContain(saved.id)
    const kept = await owner.officeAdvance.findUniqueOrThrow({
      where: { id: saved.id },
    })
    expect(kept.deletedByUserId).toBe(orgA.userId)
    const audit = await owner.auditLog.findMany({
      where: {
        organizationId: orgA.organizationId,
        entityType: 'OfficeAdvance',
        entityId: saved.id,
        action: 'DELETE',
      },
      select: { userId: true },
    })
    expect(audit).toEqual([{ userId: orgA.userId }])
    expect(
      await inOrg(orgA, (tx) =>
        deleteOfficeAdvance(tx, actorOf(orgA), saved.id),
      ),
    ).toEqual({ ok: false, error: 'notFound' })
  })

  it('and a deleted expense leaves the list the same way', async () => {
    const saved = ok(
      await inOrg(orgA, (tx) =>
        saveOfficeExpense(
          tx,
          actorOf(orgA),
          null,
          expenseInput({ description: `Gone ${nonce}` }),
        ),
      ),
    )
    ok(
      await inOrg(orgA, (tx) =>
        deleteOfficeExpense(tx, actorOf(orgA), saved.id),
      ),
    )
    const rows = await inOrg(orgA, (tx) => readOfficeExpenses(tx))
    expect(rows.map((row) => row.id)).not.toContain(saved.id)
  })
})

describe('the Cash book agrees with Postgres (v11.77, brief §8.4)', () => {
  it('over December, spent each on its own date, both sides above zero', async () => {
    const range = { from: '2026-12-01', to: '2026-12-31' }
    const { expenses, employees } = await inOrg(orgA, async (tx) => ({
      expenses: await readOfficeExpenses(tx),
      employees: await readOfficeEmployees(tx),
    }))
    // OFFICE's view: the funding not read.
    const rows = cashBookRows({ funding: null, expenses, employees })
    const totals = cashBookTotals(rows, range, false)
    expect(totals.cashIn).toBeNull()
    expect(totals.cashLeft).toBeNull()

    // Postgres's own SUM, which shares nothing with the Cash book. A salary
    // payment is spent on the day PAID (`date`), not the month it is for.
    const sum = async (table: string) => {
      const found = await owner.$queryRawUnsafe<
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
      return {
        tjs: Number(found[0]!.tjs ?? 0),
        usd: Number(found[0]!.usd ?? 0),
      }
    }
    const parts = await Promise.all(
      ['OfficeExpense', 'OfficeAdvance', 'OfficeStaffPayment'].map(sum),
    )
    expect(parts[0]!.tjs).toBeGreaterThan(0)
    expect(parts[1]!.tjs).toBeGreaterThan(0)
    expect(totals.spent).toEqual({
      tjs: parts.reduce((a, b) => a + b.tjs, 0),
      usd: parts.reduce((a, b) => a + b.usd, 0),
    })
    // The list over the same range is the rows those sums counted.
    const listed = cashBookList(rows, range)
    expect(listed.length).toBeGreaterThan(0)
    expect(listed.reduce((a, r) => a + r.amountTjsDirams, 0)).toBe(
      totals.spent.tjs,
    )
  })
})

describe('an advance and a salary payment are edited, not only deleted (G8)', () => {
  it('re-reads the rate on the new date; keeps the active rule for a new or moved advance', async () => {
    const hire = async (name: string) =>
      ok(
        await inOrg(orgA, (tx) =>
          saveOfficeEmployee(
            tx,
            actorOf(orgA),
            null,
            ok(
              parseEmployeeForm(
                {
                  name: `${name} ${nonce}`,
                  team: 'DISPATCH',
                  salary: '5000',
                  startDate: '12/1/2026',
                },
                today,
              ),
            ),
            '2026-12-17',
          ),
        ),
      )
    const kept = await hire('Edited')
    const other = await hire('Leaver')
    const advanceOf = (staffId: string, amount: string, date = '12/10/2026') =>
      ok(parseAdvanceForm({ staffId, date, amount, currency: 'TJS' }, today))
    const saved = ok(
      await inOrg(orgA, (tx) =>
        saveOfficeAdvance(tx, actorOf(orgA), null, advanceOf(kept.id, '100')),
      ),
    )
    // The employee leaves; the old advance is still corrected.
    ok(
      await inOrg(orgA, (tx) =>
        setOfficeEmployeeActive(
          tx,
          actorOf(orgA),
          kept.id,
          false,
          '2026-12-17',
        ),
      ),
    )
    ok(
      await inOrg(orgA, (tx) =>
        saveOfficeAdvance(
          tx,
          actorOf(orgA),
          saved.id,
          advanceOf(kept.id, '250'),
        ),
      ),
    )
    const row = await owner.officeAdvance.findUniqueOrThrow({
      where: { id: saved.id },
      select: { amountMinor: true, amountTjsDirams: true, staffId: true },
    })
    expect(row).toEqual({
      amountMinor: 25_000,
      amountTjsDirams: 25_000,
      staffId: kept.id,
    })
    // A new advance to the leaver, or one moved to another leaver: refused.
    expect(
      await inOrg(orgA, (tx) =>
        saveOfficeAdvance(tx, actorOf(orgA), null, advanceOf(kept.id, '1')),
      ),
    ).toEqual({ ok: false, error: 'staffInactive' })
    ok(
      await inOrg(orgA, (tx) =>
        setOfficeEmployeeActive(
          tx,
          actorOf(orgA),
          other.id,
          false,
          '2026-12-17',
        ),
      ),
    )
    expect(
      await inOrg(orgA, (tx) =>
        saveOfficeAdvance(
          tx,
          actorOf(orgA),
          saved.id,
          advanceOf(other.id, '250'),
        ),
      ),
    ).toEqual({ ok: false, error: 'staffInactive' })

    // A payment: its month and amount change in place.
    const paid = ok(
      await inOrg(orgA, (tx) =>
        saveOfficePayment(
          tx,
          actorOf(orgA),
          null,
          ok(
            parsePaymentForm(
              {
                staffId: kept.id,
                payMonth: '2026-11',
                date: '12/12/2026',
                amount: '400',
              },
              today,
            ),
          ),
        ),
      ),
    )
    ok(
      await inOrg(orgA, (tx) =>
        saveOfficePayment(
          tx,
          actorOf(orgA),
          paid.id,
          ok(
            parsePaymentForm(
              {
                staffId: kept.id,
                payMonth: '2026-12',
                date: '12/12/2026',
                amount: '450',
              },
              today,
            ),
          ),
        ),
      ),
    )
    const payRow = await owner.officeStaffPayment.findUniqueOrThrow({
      where: { id: paid.id },
      select: { amountMinor: true, payMonth: true },
    })
    expect(payRow.amountMinor).toBe(45_000)
    expect(payRow.payMonth.toISOString().slice(0, 10)).toBe('2026-12-01')

    // A deleted one is not edited.
    ok(
      await inOrg(orgA, (tx) =>
        deleteOfficeAdvance(tx, actorOf(orgA), saved.id),
      ),
    )
    expect(
      await inOrg(orgA, (tx) =>
        saveOfficeAdvance(tx, actorOf(orgA), saved.id, advanceOf(kept.id, '9')),
      ),
    ).toEqual({ ok: false, error: 'notFound' })
  })
})

describe('teams (R10)', () => {
  it('an added team is offered to an employee; a name already used is refused', async () => {
    const added = ok(
      await inOrg(orgA, (tx) =>
        addOfficeTeam(tx, actorOf(orgA), { name: `Night desk ${nonce}` }),
      ),
    )
    expect(
      await inOrg(orgA, (tx) =>
        addOfficeTeam(tx, actorOf(orgA), {
          name: `NIGHT DESK ${nonce}`.toUpperCase(),
        }),
      ),
    ).toEqual({ ok: false, error: 'teamExists' })
    expect(
      await inOrg(orgA, (tx) =>
        addOfficeTeam(tx, actorOf(orgA), { name: 'cleaning' }),
      ),
    ).toEqual({ ok: false, error: 'teamExists' })

    const hired = await inOrg(orgA, (tx) =>
      saveOfficeEmployee(
        tx,
        actorOf(orgA),
        null,
        {
          name: `Night ${nonce}`,
          teamKey: added.id,
          title: null,
          salaryTjsDirams: 300_000,
          startDate: '2026-12-01',
        },
        '2026-12-17',
      ),
    )
    expect(hired.ok).toBe(true)

    // Another organization's team is not a team here.
    const foreign = await inOrg(orgB, (tx) =>
      saveOfficeEmployee(
        tx,
        actorOf(orgB),
        null,
        {
          name: `Borrowed ${nonce}`,
          teamKey: added.id,
          title: null,
          salaryTjsDirams: 300_000,
          startDate: '2026-12-01',
        },
        '2026-12-17',
      ),
    )
    expect(foreign).toEqual({ ok: false, error: 'teamInvalid' })
    const teamsB = await inOrg(orgB, (tx) => readOfficeTeams(tx))
    expect(teamsB.map((team) => team.id)).toEqual(orgB.ids.officeCustomTeam)
  })
})

describe('row-level security', () => {
  it('each organization reads its own office rows and none of the other’s', async () => {
    const a = await inOrg(orgA, (tx) => readOfficeEmployees(tx))
    const b = await inOrg(orgB, (tx) => readOfficeEmployees(tx))
    expect(a.length).toBeGreaterThan(0)
    expect(b.map((row) => row.id)).toEqual(orgB.ids.officeStaff)
    const bIds = new Set(b.map((row) => row.id))
    expect(a.filter((row) => bIds.has(row.id))).toEqual([])
    const ratesB = await inOrg(orgB, (tx) => readOfficeRates(tx))
    expect(ratesB.map((rate) => rate.rateTjsPerUsd4)).toEqual([109_400])
    // The cash fund too (migration 82): B's funding is B's fixture row only.
    const fundingB = await inOrg(orgB, (tx) => readOfficeFunding(tx))
    expect(fundingB.map((row) => row.id)).toEqual(orgB.ids.officeFunding)
    const fundingA = await inOrg(orgA, (tx) => readOfficeFunding(tx))
    const fundingBIds = new Set(fundingB.map((row) => row.id))
    expect(fundingA.filter((row) => fundingBIds.has(row.id))).toEqual([])
  })
})

describe('the cash fund (v11.73, migration 82)', () => {
  const fundingInput = (fields: Record<string, string>) =>
    ok(
      parseFundingForm(
        {
          date: '12/10/2026',
          amount: '5,470.00',
          currency: 'TJS',
          broughtBy: `Islom ${nonce}`,
          note: '',
          ...fields,
        },
        today,
      ),
    )

  it('a funding row stores both figures at the rate in force, edits, and soft-deletes', async () => {
    const saved = ok(
      await inOrg(orgA, (tx) =>
        saveOfficeFunding(tx, actorOf(orgA), null, fundingInput({})),
      ),
    )
    const row = await owner.officeFunding.findUniqueOrThrow({
      where: { id: saved.id },
    })
    expect(row.amountTjsDirams).toBe(547_000)
    expect(row.amountUsdCents).toBe(50_000)
    expect(row.broughtBy).toBe(`Islom ${nonce}`)
    expect(row.note).toBeNull()

    ok(
      await inOrg(orgA, (tx) =>
        saveOfficeFunding(
          tx,
          actorOf(orgA),
          saved.id,
          fundingInput({ amount: '200', currency: 'USD', note: 'second' }),
        ),
      ),
    )
    const edited = await owner.officeFunding.findUniqueOrThrow({
      where: { id: saved.id },
    })
    expect([
      edited.currency,
      edited.amountUsdCents,
      edited.amountTjsDirams,
    ]).toEqual(['USD', 20_000, 218_800])
    expect(edited.note).toBe('second')

    ok(
      await inOrg(orgA, (tx) =>
        deleteOfficeFunding(tx, actorOf(orgA), saved.id),
      ),
    )
    const listed = await inOrg(orgA, (tx) => readOfficeFunding(tx))
    expect(listed.map((r) => r.id)).not.toContain(saved.id)
    const kept = await owner.officeFunding.findUniqueOrThrow({
      where: { id: saved.id },
    })
    expect(kept.deletedAt).not.toBeNull()
    expect(kept.deletedByUserId).toBe(orgA.userId)
    // A deleted row is not edited back to life.
    const again = await inOrg(orgA, (tx) =>
      saveOfficeFunding(tx, actorOf(orgA), saved.id, fundingInput({})),
    )
    expect(again).toEqual({ ok: false, error: 'notFound' })
  })

  it('funded, spent and reserve agree with Postgres, live rows only', async () => {
    ok(
      await inOrg(orgA, (tx) =>
        saveOfficeFunding(
          tx,
          actorOf(orgA),
          null,
          fundingInput({ amount: '10,000' }),
        ),
      ),
    )
    const books = await inOrg(orgA, async (tx) => ({
      funding: await readOfficeFunding(tx),
      expenses: await readOfficeExpenses(tx),
      employees: await readOfficeEmployees(tx),
    }))
    const rows = cashBookRows(books)
    const totals = cashBookTotals(rows, {}, true)

    // Postgres's own SUM over the live rows — shares nothing with the Cash book.
    const sum = async (table: string) => {
      const rows = await owner.$queryRawUnsafe<
        { tjs: bigint | null; usd: bigint | null }[]
      >(
        `SELECT SUM("amountTjsDirams") AS tjs, SUM("amountUsdCents") AS usd
           FROM "${table}" WHERE "organizationId" = $1 AND "deletedAt" IS NULL`,
        orgA.organizationId,
      )
      return { tjs: Number(rows[0]?.tjs ?? 0), usd: Number(rows[0]?.usd ?? 0) }
    }
    const funded = await sum('OfficeFunding')
    const out = await Promise.all(
      ['OfficeExpense', 'OfficeAdvance', 'OfficeStaffPayment'].map(sum),
    )
    const spent = {
      tjs: out.reduce((a, b) => a + b.tjs, 0),
      usd: out.reduce((a, b) => a + b.usd, 0),
    }
    expect(funded.tjs).toBeGreaterThan(0)
    expect(spent.tjs).toBeGreaterThan(0)
    expect(totals.cashIn).toEqual(funded)
    expect(totals.spent).toEqual(spent)
    expect(totals.cashLeft).toEqual({
      tjs: funded.tjs - spent.tjs,
      usd: funded.usd - spent.usd,
    })
    // The newest row's running Cash left over all time is the same figure.
    expect(rows[0]!.cashLeft).toEqual(totals.cashLeft)
    // The Cash in chip over everything is every live funding row.
    expect(cashBookList(rows, { type: 'in' }).length).toBe(books.funding.length)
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

// ── CATEGORIES IN SETTINGS (§9 H5, H6; migration 86) ─────────────────────────

describe('expense categories are renamed, added and hidden in Settings', () => {
  it('an added category carries expenses, and its name is refused twice', async () => {
    const added = ok(
      await inOrg(orgA, (tx) =>
        addOfficeCategory(tx, actorOf(orgA), { name: `Printer ink ${nonce}` }),
      ),
    )
    expect(
      await inOrg(orgA, (tx) =>
        addOfficeCategory(tx, actorOf(orgA), {
          name: `PRINTER INK ${nonce}`,
        }),
      ),
    ).toEqual({ ok: false, error: 'categoryExists' })
    expect(
      await inOrg(orgA, (tx) =>
        addOfficeCategory(tx, actorOf(orgA), { name: 'rent' }),
      ),
    ).toEqual({ ok: false, error: 'categoryExists' })
    const saved = ok(
      await inOrg(orgA, (tx) =>
        saveOfficeExpense(
          tx,
          actorOf(orgA),
          null,
          expenseInput({ category: added.id }),
        ),
      ),
    )
    const row = await owner.officeExpense.findUniqueOrThrow({
      where: { id: saved.id },
      select: { categoryKey: true },
    })
    expect(row.categoryKey).toBe(added.id)
    // Another organization's category is not a key there (RLS + H6).
    expect(
      await inOrg(orgB, (tx) =>
        saveOfficeExpense(
          tx,
          actorOf(orgB),
          null,
          expenseInput({ category: added.id }),
        ),
      ),
    ).toEqual({ ok: false, error: 'categoryInvalid' })
  })

  it('a rename of a built-in is one override row, and clearing it restores the label', async () => {
    ok(
      await inOrg(orgA, (tx) =>
        renameOfficeCategory(tx, actorOf(orgA), {
          key: 'COFFEE_KITCHEN',
          name: `Tea ${nonce}`,
        }),
      ),
    )
    ok(
      await inOrg(orgA, (tx) =>
        renameOfficeCategory(tx, actorOf(orgA), {
          key: 'COFFEE_KITCHEN',
          name: `Tea and coffee ${nonce}`,
        }),
      ),
    )
    const rows = await inOrg(orgA, (tx) => readOfficeCategories(tx))
    const overrides = rows.filter((row) => row.builtIn === 'COFFEE_KITCHEN')
    expect(overrides).toHaveLength(1)
    expect(overrides[0]?.name).toBe(`Tea and coffee ${nonce}`)
    ok(
      await inOrg(orgA, (tx) =>
        renameOfficeCategory(tx, actorOf(orgA), {
          key: 'COFFEE_KITCHEN',
          name: '',
        }),
      ),
    )
    const after = await inOrg(orgA, (tx) => readOfficeCategories(tx))
    expect(after.find((row) => row.builtIn === 'COFFEE_KITCHEN')?.name).toBe(
      null,
    )
  })

  it('a hidden category is refused on a new expense and kept on its own', async () => {
    const kept = ok(
      await inOrg(orgA, (tx) =>
        saveOfficeExpense(
          tx,
          actorOf(orgA),
          null,
          expenseInput({ category: 'TRANSPORT' }),
        ),
      ),
    )
    ok(
      await inOrg(orgA, (tx) =>
        setOfficeCategoryHidden(tx, actorOf(orgA), {
          key: 'TRANSPORT',
          hidden: true,
        }),
      ),
    )
    expect(
      await inOrg(orgA, (tx) =>
        saveOfficeExpense(
          tx,
          actorOf(orgA),
          null,
          expenseInput({ category: 'TRANSPORT' }),
        ),
      ),
    ).toEqual({ ok: false, error: 'categoryHidden' })
    // Editing the expense that already carries it keeps it.
    expect(
      await inOrg(orgA, (tx) =>
        saveOfficeExpense(
          tx,
          actorOf(orgA),
          kept.id,
          expenseInput({ category: 'TRANSPORT', description: 'Taxi' }),
        ),
      ),
    ).toEqual({ ok: true, value: { id: kept.id } })
    // And it is still listed and filtered by.
    const expenses = await inOrg(orgA, (tx) => readOfficeExpenses(tx))
    expect(
      expenses.filter((row) => row.category === 'TRANSPORT').length,
    ).toBeGreaterThan(0)
    ok(
      await inOrg(orgA, (tx) =>
        setOfficeCategoryHidden(tx, actorOf(orgA), {
          key: 'TRANSPORT',
          hidden: false,
        }),
      ),
    )
  })

  it('the last shown category cannot be hidden', async () => {
    const added = await inOrg(orgB, (tx) => readOfficeCategories(tx))
    const keys = [
      ...OFFICE_CATEGORIES,
      ...added.filter((row) => row.builtIn === null).map((row) => row.id),
    ]
    const [last, ...rest] = keys
    for (const key of rest)
      ok(
        await inOrg(orgB, (tx) =>
          setOfficeCategoryHidden(tx, actorOf(orgB), { key, hidden: true }),
        ),
      )
    expect(
      await inOrg(orgB, (tx) =>
        setOfficeCategoryHidden(tx, actorOf(orgB), {
          key: last!,
          hidden: true,
        }),
      ),
    ).toEqual({ ok: false, error: 'lastCategory' })
    for (const key of rest)
      ok(
        await inOrg(orgB, (tx) =>
          setOfficeCategoryHidden(tx, actorOf(orgB), { key, hidden: false }),
        ),
      )
  })
})
