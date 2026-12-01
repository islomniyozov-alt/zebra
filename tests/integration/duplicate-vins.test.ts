import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { retryingClient } from '../retrying-client'
import { withOrg, type TxClient } from '@/lib/tenancy'
import { createBroker } from '@/lib/brokers'
import {
  createTruck,
  findDuplicateVins,
  restoreAsset,
  retireAsset,
  transferAsset,
  TransferError,
  updateTruck,
} from '@/lib/fleet'
import { ReferenceError } from '@/lib/reference'
import { createLoad, LOAD_WRITE_TIMEOUT_MS } from '@/lib/loads'
import { repairDuplicateVins } from '@/lib/vin-repair'
import type { PrismaClient } from '@/generated/prisma/client'

// ---------------------------------------------------------------------------
// ONE VIN, ONE LIVE UNIT, AGAINST REAL POSTGRES (TMS §6.5 part 6, v11.61).
//
// Truck 1024 on dev, rebuilt: unit 1024 under Alpha (the original) and a copy
// with the same VIN and number under Beta. Transfer of Alpha's into Beta threw
// on `truck_unit_per_company`; it now refuses in words and writes nothing.
// Add, Edit and Restore refuse a VIN another live unit carries. The repair
// keeps the unit with history and removes the rest through the ordinary
// removal, audited, leaving a duplicate an open load names.
// ---------------------------------------------------------------------------

let owner: PrismaClient
let organizationId = ''
let alpha = ''
let beta = ''
let userId = ''
let brokerId = ''
const nonce = Math.random().toString(36).slice(2, 8)
const vin = (tag: string) =>
  `1XKYD49X0${tag}${nonce}`.toUpperCase().slice(0, 17)

const inOrg = <T>(fn: (tx: TxClient) => Promise<T>): Promise<T> =>
  withOrg(organizationId, fn, {
    attribution: { userId, ip: null, userAgent: 'duplicate-vins.test' },
    maxWaitMs: 20_000,
    timeoutMs: LOAD_WRITE_TIMEOUT_MS,
  })

/** A row as a hand-written import would leave it: around the writers. */
async function rawTruck(
  companyId: string,
  unitNumber: string,
  vinValue: string,
  createdAt: Date,
) {
  const row = await owner.truck.create({
    data: { organizationId, companyId, unitNumber, vin: vinValue, createdAt },
    select: { id: true },
  })
  await owner.assetAssignment.create({
    data: {
      organizationId,
      companyId,
      truckId: row.id,
      effectiveFrom: createdAt,
    },
  })
  return row.id
}

async function openLoadOn(truckId: string, key: string) {
  const created = await inOrg((tx) =>
    createLoad(
      tx,
      organizationId,
      {
        companyId: alpha,
        customerId: brokerId,
        referenceNumber: `V-${key}-${nonce}`,
        stops: [
          {
            type: 'PICKUP',
            city: 'Whiteland',
            state: 'IN',
            scheduledAt: new Date('2026-12-02T15:00:00Z'),
          },
          {
            type: 'DELIVERY',
            city: 'Gastonia',
            state: 'NC',
            scheduledAt: new Date('2026-12-03T15:00:00Z'),
          },
        ],
        linehaulCents: 100_000,
      },
      { byUserId: userId },
    ),
  )
  await owner.load.update({
    where: { id: created.id },
    data: { truckId, operationalStatus: 'DISPATCHED' },
  })
  return created
}

beforeAll(async () => {
  owner = retryingClient(process.env.DIRECT_DATABASE_URL!)
  const organization = await owner.organization.create({
    data: {
      name: `Vins ${nonce}`,
      slug: `vins-${nonce}`,
      maxCompanies: 3,
      companies: {
        create: [{ name: `Alpha ${nonce}` }, { name: `Beta ${nonce}` }],
      },
    },
    include: { companies: { orderBy: { name: 'asc' } } },
  })
  organizationId = organization.id
  alpha = organization.companies[0]!.id
  beta = organization.companies[1]!.id
  const user = await owner.user.create({
    data: { email: `vins-${nonce}@example.test`, name: 'Vin Tester' },
  })
  userId = user.id
  await owner.membership.create({
    data: { userId, organizationId, role: 'OWNER' },
  })
  brokerId = (
    await inOrg((tx) =>
      createBroker(tx, organizationId, { name: `Broker ${nonce}` }),
    )
  ).id
}, 120_000)

afterAll(async () => {
  await owner.organization
    .delete({ where: { id: organizationId } })
    .catch(() => {})
  await owner.user.delete({ where: { id: userId } }).catch(() => {})
  await owner.$disconnect()
})

describe('Transfer into an authority that already holds the number', () => {
  it('refuses in words and writes nothing — truck 1024', async () => {
    const original = await rawTruck(
      alpha,
      '1024',
      vin('A'),
      new Date('2026-08-01'),
    )
    await rawTruck(beta, '1024', vin('B'), new Date('2026-11-20'))

    const refused = await inOrg((tx) =>
      transferAsset(tx, organizationId, 'truck', original, beta, {
        byUserId: userId,
      }),
    ).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(TransferError)
    expect((refused as TransferError).code).toBe('number_taken')

    const truck = await owner.truck.findUnique({ where: { id: original } })
    expect(truck?.companyId).toBe(alpha)
    const open = await owner.assetAssignment.findMany({
      where: { truckId: original, effectiveTo: null },
    })
    expect(open.map((period) => period.companyId)).toEqual([alpha])
  }, 120_000)

  it('and the same transfer goes through once the number is free', async () => {
    const mover = await rawTruck(
      alpha,
      `free-${nonce}`,
      vin('C'),
      new Date('2026-08-01'),
    )
    const result = await inOrg((tx) =>
      transferAsset(tx, organizationId, 'truck', mover, beta, {
        byUserId: userId,
      }),
    )
    expect(result.toCompanyId).toBe(beta)
  }, 120_000)
})

describe('a VIN names one live unit of its kind', () => {
  it('Add refuses a VIN a live truck carries, and names it', async () => {
    const taken = vin('D')
    await rawTruck(alpha, `held-${nonce}`, taken, new Date('2026-08-01'))
    const refused = await inOrg((tx) =>
      createTruck(tx, organizationId, {
        companyId: beta,
        unitNumber: `copy-${nonce}`,
        vin: taken.toLowerCase(),
      }),
    ).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(ReferenceError)
    expect((refused as ReferenceError).code).toBe('vin_taken')
    expect((refused as ReferenceError).field).toBe('vin')
    expect((refused as ReferenceError).detail).toBe(
      `held-${nonce} · Alpha ${nonce}`,
    )
  }, 120_000)

  it('Edit refuses it too', async () => {
    const taken = vin('E')
    await rawTruck(alpha, `edit-held-${nonce}`, taken, new Date('2026-08-01'))
    const other = await rawTruck(
      beta,
      `edit-${nonce}`,
      vin('F'),
      new Date('2026-08-01'),
    )
    const refused = await inOrg((tx) =>
      updateTruck(tx, other, { vin: taken }),
    ).catch((error: unknown) => error)
    expect((refused as ReferenceError).code).toBe('vin_taken')
  }, 120_000)

  it('a removed truck does not hold its VIN, and Restore then refuses', async () => {
    const shared = vin('G')
    const old = await rawTruck(
      alpha,
      `old-${nonce}`,
      shared,
      new Date('2026-08-01'),
    )
    await inOrg((tx) => retireAsset(tx, 'truck', old))
    // The copy is accepted: the original is removed.
    await inOrg((tx) =>
      createTruck(tx, organizationId, {
        companyId: beta,
        unitNumber: `new-${nonce}`,
        vin: shared,
      }),
    )
    // Restoring the original would make two: refused, nothing written.
    const refused = await inOrg((tx) =>
      restoreAsset(tx, 'truck', old, organizationId),
    ).catch((error: unknown) => error)
    expect((refused as ReferenceError).code).toBe('vin_taken')
    const row = await owner.truck.findUnique({ where: { id: old } })
    expect(row?.deletedAt).not.toBeNull()
  }, 120_000)
})

describe('the repair keeps the unit with history and removes the rest', () => {
  let keepId = ''
  let copyId = ''
  let busyId = ''

  beforeAll(async () => {
    // Clear what the earlier blocks left duplicated in this organization.
    for (const group of await inOrg((tx) => findDuplicateVins(tx))) {
      for (const unit of group.units) {
        await inOrg((tx) => retireAsset(tx, group.kind, unit.id))
      }
    }
    const repaired = vin('H')
    // The older row has no history; the newer one carries a load — it stays.
    copyId = await rawTruck(
      alpha,
      `r-old-${nonce}`,
      repaired,
      new Date('2026-08-01'),
    )
    keepId = await rawTruck(
      beta,
      `r-new-${nonce}`,
      repaired,
      new Date('2026-11-20'),
    )
    // Two delivered loads: more history than the busy row's one open load.
    for (const key of ['kept-1', 'kept-2']) {
      const delivered = await openLoadOn(keepId, key)
      await owner.load.update({
        where: { id: delivered.id },
        data: { operationalStatus: 'DELIVERED' },
      })
    }
    // A third row of that VIN that an OPEN load names: left, by name.
    busyId = await rawTruck(
      alpha,
      `r-busy-${nonce}`,
      repaired.toLowerCase(),
      new Date('2026-09-01'),
    )
    await openLoadOn(busyId, 'busy')
  }, 180_000)

  it('a preview names keep, remove and left, and writes nothing', async () => {
    const plan = await inOrg((tx) =>
      repairDuplicateVins(tx, { write: false, now: new Date() }),
    )
    expect(plan.groups).toHaveLength(1)
    const group = plan.groups[0]!
    expect(group.keep.id).toBe(keepId)
    expect(group.remove.map((unit) => unit.id)).toEqual([copyId])
    expect(group.left.map((unit) => unit.id)).toEqual([busyId])
    expect(plan.written).toBe(0)
    expect(plan.after).toBeNull()
    const copy = await owner.truck.findUnique({ where: { id: copyId } })
    expect(copy?.deletedAt).toBeNull()
  }, 120_000)

  it('the write removes the copy, closes its period, and is audited', async () => {
    const plan = await inOrg((tx) =>
      repairDuplicateVins(tx, { write: true, now: new Date() }),
    )
    expect(plan.written).toBe(1)
    // The busy row still pairs with the keeper: one VIN left, by name.
    expect(plan.after).toBe(1)

    const copy = await owner.truck.findUnique({ where: { id: copyId } })
    expect(copy?.deletedAt).not.toBeNull()
    expect(copy?.notes).toContain('duplicate VIN of unit r-new-')
    const open = await owner.assetAssignment.count({
      where: { truckId: copyId, effectiveTo: null },
    })
    expect(open).toBe(0)
    const keeper = await owner.truck.findUnique({ where: { id: keepId } })
    expect(keeper?.deletedAt).toBeNull()
    const busy = await owner.truck.findUnique({ where: { id: busyId } })
    expect(busy?.deletedAt).toBeNull()

    const audit = await owner.auditLog.findMany({
      where: { entityType: 'Truck', entityId: copyId, action: 'DELETE' },
    })
    expect(audit).toHaveLength(1)
  }, 120_000)

  it('a second run removes nothing more', async () => {
    const plan = await inOrg((tx) =>
      repairDuplicateVins(tx, { write: true, now: new Date() }),
    )
    expect(plan.written).toBe(0)
  }, 120_000)
})
