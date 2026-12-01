import { parsePercentToBps } from './money'
import {
  ACTIVE_ROSTER,
  assertRosterStatus,
  type RosterStatus,
} from './driver-roster'
import { readFleetStatus, readFuelType } from './fleet-codes'
import type { TxClient } from './tenancy'
import { assertSeatFree } from './team'
import { isTruckOverride } from './truck-list'

/**
 * What the stored status column may hold (§6.5 part 1 round two): a manual
 * override — In maintenance, Out of service, Sold — or AVAILABLE, which means
 * "derive from the open loads". DISPATCHED and IN_TRANSIT are derived values
 * now; a caller that still sends one is stored as AVAILABLE, so the column
 * never again carries a word that was true for a day.
 */
const storedTruckStatus = (status: TruckStatus | undefined): TruckStatus =>
  status !== undefined && isTruckOverride(status) ? status : 'AVAILABLE'
import { assertDriverKind, DEFAULT_DRIVER_KIND } from './driver-kind'
import { isDispatcherRole } from './driver-main'
import { parseTags } from './tags'
import {
  closeOpenPeriod,
  openFirstPeriod,
  openPeriodOnReactivation,
  type FleetKind,
} from './asset-transfer'
import { deactivateLinkedSignIn } from './driver-link'
import type {
  DriverStatus,
  DriverType,
  OwnershipType,
  TruckStatus,
} from '@/generated/prisma/client'
import {
  ReferenceError,
  dateOnly,
  isUniqueViolation,
  modelYear,
  optionalText,
  requiredText,
  stateCode,
} from './reference'

// ---------------------------------------------------------------------------
// FLEET — trucks, trailers and drivers.
//
// Three entities, one shape: each belongs to a Company (an operating
// authority), each carries a soft delete, and each can move between
// authorities. Grouped rather than split into three files because every rule
// below has to be identical for all three, and two copies of a rule are one
// copy of a rule and one bug waiting.
//
// THE AUTHORITY IS NOT SETTABLE HERE. Moving an asset between authorities is
// `transferAsset` in ./asset-transfer, the one file ESLint permits to write
// `companyId` on an asset — because doing it without also writing the period
// rows leaves two representations of one fact disagreeing, silently.
//
// UNIQUENESS IS PARTIAL AND LIVES IN POSTGRES. `truck_unit_per_company` and
// `trailer_unit_per_company` carry `WHERE "deletedAt" IS NULL`, so a removed
// truck 101 does not hold the number against a new one. `assertUnitAvailable`
// matches that predicate exactly; the index is the guarantee and the check is
// only the message.
// ---------------------------------------------------------------------------

export interface TruckInput {
  companyId: string
  unitNumber: string
  vin?: unknown
  make?: unknown
  model?: unknown
  year?: unknown
  plate?: unknown
  plateState?: unknown
  status?: TruckStatus
  ownershipType?: OwnershipType
  currentOdometer?: unknown
  notes?: unknown
  // ── ITEM 12, ALL OPTIONAL ───────────────────────────────────────────
  //
  // A yard acquires these over time. A required field here would mean a
  // truck cannot be entered until somebody has gone and counted its axles.
  /** In service / Out of service / In shop. See fleet-codes.ts. */
  fleetStatus?: unknown
  /** Blank means the carrier owns it. */
  ownerName?: unknown
  /** The lessor the registration names (§6.5 part 5). Blank means none. */
  lessorName?: unknown
  axles?: unknown
  fuelType?: unknown
  grossWeightLbs?: unknown
}

export interface TrailerInput {
  companyId: string
  unitNumber: string
  vin?: unknown
  type?: unknown
  year?: unknown
  plate?: unknown
  plateState?: unknown
  status?: TruckStatus
  ownershipType?: OwnershipType
  notes?: unknown
}

export interface DriverInput {
  companyId: string
  firstName: string
  lastName: string
  phone?: unknown
  email?: unknown
  /**
   * The address, usually transcribed from field 8 of the licence.
   *
   * STALE MORE OFTEN THAN NOT — a driver who moves has no reason to reissue
   * the card. A starting point somebody confirms, never a payroll or tax
   * address. `addressState` is the STORED state and is unrelated to
   * `ExtractedCdl.addressStateCode`, which exists only to cross-check the
   * issuing state and is discarded.
   */
  addressLine1?: unknown
  addressCity?: unknown
  addressState?: unknown
  addressPostalCode?: unknown
  /** Set by the confirm step when a licence was read. See assertCodesConfirmed. */
  codesPresented?: unknown
  codesConfirmed?: unknown
  cdlNumber?: unknown
  cdlState?: unknown
  cdlClass?: unknown
  hireDate?: unknown
  status?: DriverStatus
  driverType?: DriverType
  notes?: unknown
  /**
   * A person, or a referral payee (queue item 17). Refused outside
   * `DRIVER_KINDS` by name; omitted means "leave as is" on an edit and
   * PERSON on create.
   */
  kind?: unknown
  /** Free text, split on commas by `parseTags`. Omitted means "leave as is". */
  tags?: unknown
  /**
   * §6.4 part 2 v11.22 (migration 73) — the four facts Main gained. Each is
   * written by `updateDriver` ONLY WHEN SENT: `undefined` leaves the column as
   * it is, so the import and the seeds, which call this without them, clear
   * nothing. An empty string from the form clears the field, as everywhere.
   */
  middleName?: unknown
  birthDate?: unknown
  telegram?: unknown
  /** A member whose role is in `DISPATCHER_ROLES`, or empty for none. */
  dispatcherUserId?: unknown
  /** The truck this driver runs. Must be under the same authority. */
  assignedTruckId?: unknown
  /**
   * The trailer this driver pulls. Same authority, and AT MOST ONE DRIVER.
   *
   * `driver_trailer_once` is the guarantee; `pairedTrailer` is the
   * sentence. Same division of labour as the unit-number index and
   * `assertUnitAvailable` above it.
   */
  assignedTrailerId?: unknown
  /**
   * When the licence lapses. Becomes a `ComplianceItem`, never a Driver column.
   *
   * ONE HOME FOR A DATE THAT RAISES AN ALARM. `ComplianceItem` is what the
   * Phase 4 alerting reads, and it already carries `type: CDL`, `identifier`
   * (its own comment says "policy number, permit number, CDL number"),
   * `issuer` and `expiresAt`. A `Driver.cdlExpiresAt` beside it would be a
   * second copy of the same date, free to drift from the one that warns.
   */
  cdlExpiresAt?: unknown
  /**
   * What the driver is paid, as a percentage string — "28", "28.5".
   *
   * CREATE ONLY, and it is the field whose absence was the loudest complaint
   * about this form: a driver with no `DriverPayRule` produces an empty
   * settlement, so the person exists and cannot be paid. After creation the
   * driver screen owns pay, because rules are dated, supersede one another and
   * are frozen onto settlements — a plain field on an edit form would rewrite
   * history silently.
   */
  payPercent?: unknown
}

/**
 * Resolve the truck a driver is paired with, refusing a cross-authority one.
 *
 * WHY THIS IS A REFUSAL AND NOT A CORRECTION. `Driver.companyId` and
 * `Truck.companyId` are each an authority of record — the MC number the asset
 * runs under, the insurance that covers it, the settlement it is paid from. A
 * driver in one authority sitting in a truck from another is not a data-entry
 * detail; it is a load running under paperwork that does not describe it. So
 * the pairing is refused in words rather than silently moving either row, and
 * the words say what to do about it: transfer the truck, which is what
 * `transferAsset` is for, and which closes one period and opens the next.
 *
 * Blank clears the pairing, and clearing is always allowed.
 */
/**
 * Resolve the trailer a driver pulls — same authority, and NOT ALREADY TAKEN.
 *
 * ── THE ONE WAY THIS DIFFERS FROM `pairedTruck` ──────────────────────────
 *
 * A truck carries a team, so several drivers may point at one and nothing
 * above objects. A trailer is pulled by one: a trailer sitting against two
 * drivers sends two people to the same box, and the one who gets there
 * second has no way to tell whether the board or the yard is wrong.
 *
 * `driver_trailer_once` — a partial unique index, live rows only — is the
 * guarantee. This is the SENTENCE, and it names the driver already holding
 * it, because "that trailer is taken" without saying by whom is a message
 * that sends somebody to ask around.
 *
 * A REMOVED driver does not hold a trailer, which is why the search
 * carries `deletedAt: null` — the same predicate as the index, so the
 * check and the guarantee cannot disagree about what counts.
 */
async function pairedTrailer(
  tx: TxClient,
  companyId: string,
  value: unknown,
  /** The driver being edited, who does not collide with themselves. */
  driverId: string | null,
): Promise<string | null> {
  const trailerId = optionalText(value)
  if (trailerId === null) return null

  const trailer = await tx.trailer.findFirst({
    where: { id: trailerId, deletedAt: null },
    select: { id: true, companyId: true },
  })
  if (!trailer) {
    throw new ReferenceError('not_found', { field: 'assignedTrailerId' })
  }
  if (trailer.companyId !== companyId) {
    throw new ReferenceError('truck_other_authority', {
      field: 'assignedTrailerId',
    })
  }

  const holder = await tx.driver.findFirst({
    where: {
      assignedTrailerId: trailer.id,
      deletedAt: null,
      ...(driverId ? { id: { not: driverId } } : {}),
    },
    select: { id: true, firstName: true, lastName: true },
  })
  if (holder) {
    throw new ReferenceError('trailer_already_paired', {
      field: 'assignedTrailerId',
      message: `${holder.lastName}, ${holder.firstName}`,
    })
  }

  return trailer.id
}

async function pairedTruck(
  tx: TxClient,
  companyId: string,
  value: unknown,
  // THE DRIVER BEING SAVED, so a driver keeping the truck they already hold
  // is not counted against themselves. `null` on create.
  exceptDriverId: string | null,
): Promise<string | null> {
  const truckId = optionalText(value)
  if (truckId === null) return null

  const truck = await tx.truck.findFirst({
    where: { id: truckId, deletedAt: null },
    select: { id: true, companyId: true },
  })
  if (!truck) {
    throw new ReferenceError('not_found', { field: 'assignedTruckId' })
  }
  if (truck.companyId !== companyId) {
    throw new ReferenceError('truck_other_authority', {
      field: 'assignedTruckId',
    })
  }
  // A TRUCK SEATS TWO (§6.4 part 3). Refused here and not on the form, for
  // the same reason the authority is: every writer reaches this line.
  await assertSeatFree(tx, truck.id, exceptDriverId)
  return truck.id
}

/**
 * A small count or weight off a form.
 *
 * COMMAS ARE STRIPPED, because the fleet board this data arrives from
 * writes `17,000` and a person typing a weight writes it the same way.
 * Anything else that is not a whole number in range is a refusal rather
 * than a silent `NaN` becoming null — the difference between "nobody said"
 * and "somebody said something I could not read" is the whole point of the
 * optional column.
 */
function wholeNumber(
  value: unknown,
  field: string,
  max: number,
): number | null {
  const text = optionalText(value)
  if (text === null) return null
  const n = Number(text.replace(/[,\s]/g, ''))
  if (!Number.isInteger(n) || n < 0 || n > max) {
    throw new ReferenceError('invalid_year', { field })
  }
  return n
}

function odometer(value: unknown): number | null {
  const text = optionalText(value)
  if (text === null) return null
  const miles = Number(text.replace(/[,\s]/g, ''))
  if (!Number.isInteger(miles) || miles < 0 || miles > 5_000_000) {
    throw new ReferenceError('invalid_year', { field: 'currentOdometer' })
  }
  return miles
}

/**
 * Refuse a colliding unit number BEFORE inserting it.
 *
 * The obvious shape — insert, catch `P2002`, then look up what collided — does
 * not work, and the reason is the same one that put a SAVEPOINT in the audit
 * extension in Phase 1: **a failed statement poisons a Postgres transaction.**
 * Every query after it, including the one that would explain the failure,
 * fails with `25P02` instead. The explanation query has to happen first.
 *
 * LIVE ROWS ONLY, matching `truck_unit_per_company` — the partial unique index
 * added in 20260731003653. A removed truck no longer holds its number against
 * a new one, so looking at removed rows here would refuse writes the database
 * is perfectly willing to accept.
 *
 * `excludeId` is for updates, where the row already holding the number is the
 * row being edited.
 */
async function assertUnitAvailable(
  tx: TxClient,
  kind: 'truck' | 'trailer',
  companyId: string,
  unitNumber: string,
  excludeId?: string,
  failure: 'duplicate' | 'number_taken_since' = 'duplicate',
): Promise<void> {
  const where = {
    companyId,
    unitNumber,
    deletedAt: null,
    ...(excludeId ? { id: { not: excludeId } } : {}),
  }
  const existing =
    kind === 'truck'
      ? await tx.truck.findFirst({ where, select: { id: true } })
      : await tx.trailer.findFirst({ where, select: { id: true } })

  if (!existing) return

  throw new ReferenceError(failure, {
    field: 'unitNumber',
    conflictId: existing.id,
  })
}

/**
 * The race the check above cannot close.
 *
 * Two concurrent creates both pass `assertUnitAvailable` and one loses at the
 * index. There is nothing useful to say beyond "taken", and — critically —
 * nothing may be QUERIED to find out, because by now the transaction is
 * already poisoned. Fail with what is known and let the rollback happen.
 */
function duplicateFromRace(error: unknown): never {
  if (isUniqueViolation(error)) {
    throw new ReferenceError('duplicate', { field: 'unitNumber' })
  }
  throw error
}

/**
 * A VIN names one live unit of its kind (TMS §6.5 part 6, v11.61).
 *
 * Truck 1024 on dev was two live rows with one VIN: a copy added under
 * Dolphins while RAM's original still lived, then the original restored. Two
 * rows for one vehicle is two authorities for one truck, and Transfer had no
 * way out of it. So every writer that can put a VIN on a live unit asks here
 * first — Add, Edit and Restore — and the refusal names the holder, because
 * the answer is to transfer that one rather than keep a second.
 *
 * LIVE ROWS ONLY, like the number: a removed unit does not hold its VIN. A
 * blank VIN is not checked. Compared case-insensitively; every writer stores
 * it trimmed (`optionalText`). Asked BEFORE the write, for the reason in
 * `assertUnitAvailable`'s header. No index stands behind it, and
 * `findDuplicateVins` in `npm run check` is the backstop.
 */
async function assertVinAvailable(
  tx: TxClient,
  kind: 'truck' | 'trailer',
  vin: string | null | undefined,
  excludeId?: string,
): Promise<void> {
  if (!vin) return
  const where = {
    vin: { equals: vin, mode: 'insensitive' as const },
    deletedAt: null,
    ...(excludeId ? { id: { not: excludeId } } : {}),
  }
  const select = {
    id: true,
    unitNumber: true,
    company: { select: { name: true } },
  }
  const holder =
    kind === 'truck'
      ? await tx.truck.findFirst({ where, select })
      : await tx.trailer.findFirst({ where, select })
  if (!holder) return
  throw new ReferenceError('vin_taken', {
    field: 'vin',
    conflictId: holder.id,
    detail: `${holder.unitNumber} · ${holder.company.name}`,
  })
}

export interface DuplicateVin {
  kind: 'truck' | 'trailer'
  vin: string
  units: Array<{
    id: string
    unitNumber: string
    companyName: string
    createdAt: Date
  }>
}

/**
 * Every VIN carried by two or more live units of one kind. The backstop
 * under `assertVinAvailable`: it must return an empty array
 * (tests/integrity.test.ts), and it is the repair script's list of work.
 */
export async function findDuplicateVins(tx: TxClient): Promise<DuplicateVin[]> {
  const select = {
    id: true,
    vin: true,
    unitNumber: true,
    createdAt: true,
    company: { select: { name: true } },
  }
  const where = { deletedAt: null, vin: { not: null } }
  const kinds = [
    {
      kind: 'truck' as const,
      rows: await tx.truck.findMany({
        where,
        select,
        orderBy: { createdAt: 'asc' },
      }),
    },
    {
      kind: 'trailer' as const,
      rows: await tx.trailer.findMany({
        where,
        select,
        orderBy: { createdAt: 'asc' },
      }),
    },
  ]
  const found: DuplicateVin[] = []
  for (const { kind, rows } of kinds) {
    const byVin = new Map<string, DuplicateVin['units']>()
    for (const row of rows) {
      const vin = row.vin?.trim().toUpperCase()
      if (!vin) continue
      const units = byVin.get(vin) ?? []
      units.push({
        id: row.id,
        unitNumber: row.unitNumber,
        companyName: row.company.name,
        createdAt: row.createdAt,
      })
      byVin.set(vin, units)
    }
    for (const [vin, units] of byVin) {
      if (units.length > 1) found.push({ kind, vin, units })
    }
  }
  return found
}

async function assertCompanyInScope(
  tx: TxClient,
  companyId: string,
): Promise<void> {
  // Row-level security already makes another tenant's company invisible, so
  // this is not the tenant wall — it is the difference between a written
  // error and a foreign-key exception.
  const company = await tx.company.findFirst({
    where: { id: companyId, isActive: true },
    select: { id: true },
  })
  if (!company) {
    throw new ReferenceError('invalid_authority', { field: 'companyId' })
  }
}

// --- trucks -----------------------------------------------------------------

export async function createTruck(
  tx: TxClient,
  organizationId: string,
  input: TruckInput,
  options: { byUserId?: string | null } = {},
) {
  const companyId = requiredText(input.companyId, 'companyId')
  await assertCompanyInScope(tx, companyId)
  const unitNumber = requiredText(input.unitNumber, 'unitNumber')
  await assertUnitAvailable(tx, 'truck', companyId, unitNumber)
  await assertVinAvailable(tx, 'truck', optionalText(input.vin))

  let created
  try {
    created = await tx.truck.create({
      data: {
        organizationId,
        companyId,
        unitNumber,
        vin: optionalText(input.vin),
        make: optionalText(input.make),
        model: optionalText(input.model),
        year: modelYear(input.year),
        plate: optionalText(input.plate),
        plateState: stateCode(input.plateState),
        currentOdometer: odometer(input.currentOdometer),
        status: storedTruckStatus(input.status),
        ownershipType: input.ownershipType ?? 'OWNED',
        notes: optionalText(input.notes),
        ...itemTwelveFields(input),
      },
    })
  } catch (error) {
    duplicateFromRace(error)
  }

  await openFirstPeriod(
    tx,
    organizationId,
    companyId,
    { truckId: created.id },
    options.byUserId,
  )
  return created
}

/**
 * Item 12's fields, read once for both writers.
 *
 * ONE PLACE, because two would be two chances for the code list to be
 * enforced on create and not on edit — which is the shape of every
 * validation hole in this codebase that has ever mattered.
 *
 * The code lists REFUSE rather than coerce. A `fleetStatus` of "in shop"
 * arriving where "In shop" is expected means something upstream is not
 * using `fleet-codes.ts`, and title-casing it hides exactly that.
 */
function itemTwelveFields(input: Omit<TruckInput, 'companyId'>) {
  return {
    fleetStatus: readFleetStatus(input.fleetStatus),
    fuelType: readFuelType(input.fuelType),
    ownerName: optionalText(input.ownerName),
    lessorName: optionalText(input.lessorName),
    axles: wholeNumber(input.axles, 'axles', 20),
    // 200,000 lb is past any legal gross in the United States by a wide
    // margin — a bound on a typo, not a rule about trucks.
    grossWeightLbs: wholeNumber(
      input.grossWeightLbs,
      'grossWeightLbs',
      200_000,
    ),
  }
}

/**
 * A truck edit. EVERY FIELD OPTIONAL, AND OMITTED MEANS UNCHANGED (TMS v11.36
 * §6.5 part 2), as `updateDriver` already reads its newer fields: the record
 * has two tabs, each posting its own fields, and a Save on one must not clear
 * the other's. A field that IS sent and empty is cleared, as before.
 */
export type TruckEdit = Partial<Omit<TruckInput, 'companyId'>>

export async function updateTruck(tx: TxClient, id: string, input: TruckEdit) {
  const current = await tx.truck.findUnique({
    where: { id },
    select: { companyId: true },
  })
  if (!current) throw new ReferenceError('not_found')
  const unitNumber =
    input.unitNumber === undefined
      ? undefined
      : requiredText(input.unitNumber, 'unitNumber')
  if (unitNumber !== undefined) {
    await assertUnitAvailable(tx, 'truck', current.companyId, unitNumber, id)
  }
  if (input.vin !== undefined) {
    await assertVinAvailable(tx, 'truck', optionalText(input.vin), id)
  }
  /** Only what the form sent, each read by its own parser. */
  const when = <T>(value: unknown, read: () => T) =>
    value === undefined ? undefined : read()

  const data = {
    unitNumber,
    vin: when(input.vin, () => optionalText(input.vin)),
    make: when(input.make, () => optionalText(input.make)),
    model: when(input.model, () => optionalText(input.model)),
    year: when(input.year, () => modelYear(input.year)),
    plate: when(input.plate, () => optionalText(input.plate)),
    plateState: when(input.plateState, () => stateCode(input.plateState)),
    currentOdometer: when(input.currentOdometer, () =>
      odometer(input.currentOdometer),
    ),
    status: input.status ? storedTruckStatus(input.status) : undefined,
    ownershipType: input.ownershipType || undefined,
    notes: when(input.notes, () => optionalText(input.notes)),
    fleetStatus: when(input.fleetStatus, () =>
      readFleetStatus(input.fleetStatus),
    ),
    fuelType: when(input.fuelType, () => readFuelType(input.fuelType)),
    ownerName: when(input.ownerName, () => optionalText(input.ownerName)),
    lessorName: when(input.lessorName, () => optionalText(input.lessorName)),
    axles: when(input.axles, () => wholeNumber(input.axles, 'axles', 20)),
    // 200,000 lb is past any legal gross in the United States by a wide
    // margin — a bound on a typo, not a rule about trucks.
    grossWeightLbs: when(input.grossWeightLbs, () =>
      wholeNumber(input.grossWeightLbs, 'grossWeightLbs', 200_000),
    ),
  }

  try {
    // The authority is NOT settable here. Moving an asset between authorities
    // is `transferAsset`, which writes the history; a bare companyId update
    // would move it with no record that it moved.
    return await tx.truck.update({
      where: { id },
      // An undefined key is Prisma's "leave as is"; dropping them keeps the
      // statement to the columns that were sent.
      data: Object.fromEntries(
        Object.entries(data).filter(([, value]) => value !== undefined),
      ),
    })
  } catch (error) {
    duplicateFromRace(error)
  }
}

// --- trailers ---------------------------------------------------------------

export async function createTrailer(
  tx: TxClient,
  organizationId: string,
  input: TrailerInput,
  options: { byUserId?: string | null } = {},
) {
  const companyId = requiredText(input.companyId, 'companyId')
  await assertCompanyInScope(tx, companyId)
  const unitNumber = requiredText(input.unitNumber, 'unitNumber')
  await assertUnitAvailable(tx, 'trailer', companyId, unitNumber)
  await assertVinAvailable(tx, 'trailer', optionalText(input.vin))

  let created
  try {
    created = await tx.trailer.create({
      data: {
        organizationId,
        companyId,
        unitNumber,
        vin: optionalText(input.vin),
        type: optionalText(input.type),
        year: modelYear(input.year),
        plate: optionalText(input.plate),
        plateState: stateCode(input.plateState),
        status: input.status ?? 'AVAILABLE',
        ownershipType: input.ownershipType ?? 'OWNED',
        notes: optionalText(input.notes),
      },
    })
  } catch (error) {
    duplicateFromRace(error)
  }

  await openFirstPeriod(
    tx,
    organizationId,
    companyId,
    { trailerId: created.id },
    options.byUserId,
  )
  return created
}

export async function updateTrailer(
  tx: TxClient,
  id: string,
  input: Omit<TrailerInput, 'companyId'>,
) {
  const current = await tx.trailer.findUnique({
    where: { id },
    select: { companyId: true },
  })
  if (!current) throw new ReferenceError('not_found')
  const unitNumber = requiredText(input.unitNumber, 'unitNumber')
  await assertUnitAvailable(tx, 'trailer', current.companyId, unitNumber, id)
  await assertVinAvailable(tx, 'trailer', optionalText(input.vin), id)

  try {
    return await tx.trailer.update({
      where: { id },
      data: {
        unitNumber,
        vin: optionalText(input.vin),
        type: optionalText(input.type),
        year: modelYear(input.year),
        plate: optionalText(input.plate),
        plateState: stateCode(input.plateState),
        ...(input.status ? { status: input.status } : {}),
        ...(input.ownershipType ? { ownershipType: input.ownershipType } : {}),
        notes: optionalText(input.notes),
      },
    })
  } catch (error) {
    duplicateFromRace(error)
  }
}

/**
 * A licence's codes are never accepted without a person saying they match.
 *
 * ── WHY THIS IS A HARD GATE AND NOT A WARNING ─────────────────────────────
 *
 * Twenty reads of one Georgia card produced SEVEN different letters for one
 * printed restriction glyph: A, B, C, E, O, S and 5. Seventeen of those reads
 * returned a letter at `high` confidence; one admitted it could not read the
 * character. Endorsements were stable on that card, which is not a reason to
 * trust them on the next one.
 *
 * AND RECOGNITION CANNOT BE THE GATE. `E` and `O` are both real restriction
 * codes and both were wrong, so a recognition check passes them. It flagged
 * nine of ten in one batch purely by which letters the model guessed — a check
 * whose success depends on the shape of the error is not a check. Recognition
 * stays as SIGNAL beside the values; the gate is a person.
 *
 * `codesPresented` IS WHY A HIDDEN FIELD EXISTS. Without it the server cannot
 * tell a manual entry, which has no codes to confirm, from a read whose
 * confirmation was never ticked — an absent checkbox looks identical either
 * way, and defaulting to "fine" would make the gate decorative.
 */
export function assertCodesConfirmed(input: {
  codesPresented?: unknown
  codesConfirmed?: unknown
}): void {
  const presented = String(input.codesPresented ?? '') === 'yes'
  if (!presented) return
  if (String(input.codesConfirmed ?? '') !== 'yes') {
    throw new ReferenceError('codes_unconfirmed', { field: 'codesConfirmed' })
  }
}

// --- drivers ----------------------------------------------------------------
//
// No unique index on a driver: two people genuinely can share a name, and a
// CDL number is not always known at hire. The uniqueness that matters is the
// open AssetAssignment, which the database enforces.

export async function createDriver(
  tx: TxClient,
  organizationId: string,
  input: DriverInput,
  options: { byUserId?: string | null } = {},
) {
  const companyId = requiredText(input.companyId, 'companyId')
  await assertCompanyInScope(tx, companyId)
  assertCodesConfirmed(input)

  const created = await tx.driver.create({
    data: {
      organizationId,
      companyId,
      firstName: requiredText(input.firstName, 'firstName'),
      lastName: requiredText(input.lastName, 'lastName'),
      phone: optionalText(input.phone),
      email: optionalText(input.email),
      addressLine1: optionalText(input.addressLine1),
      addressCity: optionalText(input.addressCity),
      // `stateCode` TRUNCATES TO TWO CHARACTERS, which is right here and wrong
      // in the Datatruck seeds — see `datatruck/states.ts`. The difference is
      // the source: this value came off a card that prints a two-letter code,
      // or from a person typing into a field labelled with one. The seeds read
      // spelled-out names, where truncating "TEXAS" gives "TE".
      addressState: stateCode(input.addressState),
      addressPostalCode: optionalText(input.addressPostalCode),
      cdlNumber: optionalText(input.cdlNumber),
      cdlState: stateCode(input.cdlState),
      cdlClass: optionalText(input.cdlClass),
      hireDate: dateOnly(input.hireDate, 'hireDate'),
      // THE GATE, not the select on the form. An import, a script or a
      // second screen can all reach this function, and only one of them has
      // a dropdown. See src/lib/driver-roster.ts.
      status: assertRosterStatus(input.status) ?? ACTIVE_ROSTER,
      driverType: input.driverType ?? 'COMPANY_DRIVER',
      notes: optionalText(input.notes),
      // THE GATE AGAIN (queue item 17): a kind outside the list is refused by
      // name, and the tags go through the one splitter the import uses.
      kind:
        input.kind === undefined
          ? DEFAULT_DRIVER_KIND
          : assertDriverKind(input.kind),
      tags: parseTags(input.tags),
      assignedTruckId: await pairedTruck(
        tx,
        companyId,
        input.assignedTruckId,
        null,
      ),
      assignedTrailerId: await pairedTrailer(
        tx,
        companyId,
        input.assignedTrailerId,
        null,
      ),
    },
  })

  // THE LICENCE'S EXPIRY, AS A COMPLIANCE ITEM. Written only when the form
  // supplied one — an absent date is a licence nobody has recorded yet, not a
  // reason to refuse the driver, and inventing an expiry would raise or
  // suppress an alarm about a fact nobody stated.
  const cdlExpiresAt = dateOnly(input.cdlExpiresAt, 'cdlExpiresAt')
  if (cdlExpiresAt) {
    await tx.complianceItem.create({
      data: {
        organizationId,
        companyId,
        type: 'CDL',
        driverId: created.id,
        // The same number the driver row carries. `identifier` exists for this.
        identifier: optionalText(input.cdlNumber),
        issuer: stateCode(input.cdlState),
        expiresAt: cdlExpiresAt,
      },
    })
  }

  // AND THE PAY RULE, WITHOUT WHICH THE DRIVER CANNOT BE PAID.
  //
  // `parsePercentToBps` rather than arithmetic here: rule 9-money says basis
  // points are computed in one place, and "28.5" becoming 2850 is exactly the
  // conversion that goes wrong when two files do it.
  const percent = optionalText(input.payPercent)
  if (percent) {
    await tx.driverPayRule.create({
      data: {
        organizationId,
        driverId: created.id,
        type: 'PERCENT_LINEHAUL',
        percentBps: parsePercentToBps(percent),
        effectiveFrom: dateOnly(input.hireDate, 'hireDate') ?? new Date(),
      },
    })
  }

  await openFirstPeriod(
    tx,
    organizationId,
    companyId,
    { driverId: created.id },
    options.byUserId,
  )
  return created
}

export async function updateDriver(
  tx: TxClient,
  id: string,
  input: Omit<DriverInput, 'companyId'>,
) {
  // companyId comes from the ROW, not the form: an edit does not move an
  // asset between authorities, and the constraint is about where this driver
  // actually is.
  const current = await tx.driver.findUnique({
    where: { id },
    select: {
      id: true,
      companyId: true,
      organizationId: true,
      dispatcherUserId: true,
      status: true,
    },
  })
  if (!current) throw new ReferenceError('not_found')

  const dispatcherUserId =
    input.dispatcherUserId === undefined
      ? undefined
      : await assignedDispatcher(
          tx,
          current.organizationId,
          input.dispatcherUserId,
          current.dispatcherUserId,
        )

  const assignedTruckId = await pairedTruck(
    tx,
    current.companyId,
    input.assignedTruckId,
    id,
  )
  // `id` is passed so a driver keeping the trailer they already hold is not
  // refused for colliding with themselves.
  const assignedTrailerId = await pairedTrailer(
    tx,
    current.companyId,
    input.assignedTrailerId,
    id,
  )

  const status = input.status ? assertRosterStatus(input.status) : undefined
  const updated = await tx.driver.update({
    where: { id },
    data: {
      firstName: requiredText(input.firstName, 'firstName'),
      lastName: requiredText(input.lastName, 'lastName'),
      phone: optionalText(input.phone),
      email: optionalText(input.email),
      addressLine1: optionalText(input.addressLine1),
      addressCity: optionalText(input.addressCity),
      // `stateCode` TRUNCATES TO TWO CHARACTERS, which is right here and wrong
      // in the Datatruck seeds — see `datatruck/states.ts`. The difference is
      // the source: this value came off a card that prints a two-letter code,
      // or from a person typing into a field labelled with one. The seeds read
      // spelled-out names, where truncating "TEXAS" gives "TE".
      addressState: stateCode(input.addressState),
      addressPostalCode: optionalText(input.addressPostalCode),
      cdlNumber: optionalText(input.cdlNumber),
      cdlState: stateCode(input.cdlState),
      cdlClass: optionalText(input.cdlClass),
      hireDate: dateOnly(input.hireDate, 'hireDate'),
      ...(status ? { status } : {}),
      ...(input.driverType ? { driverType: input.driverType } : {}),
      notes: optionalText(input.notes),
      // OMITTED MEANS UNCHANGED, like status and type above: a caller that
      // does not send the field is not clearing it (queue item 17).
      ...(input.kind !== undefined
        ? { kind: assertDriverKind(input.kind) }
        : {}),
      ...(input.tags !== undefined ? { tags: parseTags(input.tags) } : {}),
      // §6.4 part 2 v11.22 — the same rule: written only when sent.
      ...(input.middleName !== undefined
        ? { middleName: optionalText(input.middleName) }
        : {}),
      ...(input.birthDate !== undefined
        ? { birthDate: dateOnly(input.birthDate, 'birthDate') }
        : {}),
      ...(input.telegram !== undefined
        ? { telegram: optionalText(input.telegram) }
        : {}),
      ...(dispatcherUserId !== undefined ? { dispatcherUserId } : {}),
      assignedTruckId,
      assignedTrailerId,
    },
  })
  // LEAVING TERMINATED OPENS THE PERIOD, IN THIS WRITE (TMS §6.4 part 1
  // v11.39, GAPS 48).
  await openPeriodOnReactivation(tx, current, current.status, status)
  return updated
}

/**
 * The driver's assigned dispatcher, or null for none (§6.4 part 2, v11.22).
 *
 * A MEMBER OF THIS ORGANIZATION WHOSE ROLE DISPATCHES — `DISPATCHER_ROLES`,
 * the list the picker offers — or refused in words under the field. The
 * picker cannot be the gate: an import, a script and a stale tab reach this
 * writer, and only one of them has a select.
 *
 * WHOEVER IS ALREADY THERE MAY STAY. A dispatcher whose role later changed is
 * still in the record's list, so saving the form without touching the field
 * must not refuse the name it already holds — the same rule the load's
 * assignment pickers keep for an off-duty driver.
 */
async function assignedDispatcher(
  tx: TxClient,
  organizationId: string,
  value: unknown,
  currentId: string | null,
): Promise<string | null> {
  const userId = optionalText(value)
  if (userId === null) return null
  if (userId === currentId) return userId
  const membership = await tx.membership.findUnique({
    where: { userId_organizationId: { userId, organizationId } },
    select: { role: true },
  })
  if (!membership || !isDispatcherRole(membership.role)) {
    throw new ReferenceError('dispatcher_not_member', {
      field: 'dispatcherUserId',
    })
  }
  return userId
}

/**
 * Who a statement is made out to (§6.4 part 2, queue item 17).
 *
 * ITS OWN WRITER AND NOT TWO MORE FIELDS ON `updateDriver`, because the gate
 * differs: the form is `driver:update` and this is `driver.pay:update`, the
 * permission the pay rules beside it carry. The action asks; this writes.
 * The statement reads these at generation and freezes them onto the row
 * (`Settlement.payToName`), so a change here reaches the next statement and
 * restates nothing already issued.
 */
export async function setPayTo(
  tx: TxClient,
  id: string,
  input: { payToName?: unknown; payToAddress?: unknown },
) {
  const current = await tx.driver.findUnique({
    where: { id },
    select: { id: true, deletedAt: true },
  })
  if (!current || current.deletedAt) throw new ReferenceError('not_found')
  return tx.driver.update({
    where: { id },
    data: {
      payToName: optionalText(input.payToName),
      payToAddress: optionalText(input.payToAddress),
    },
    select: { id: true, payToName: true, payToAddress: true },
  })
}

// --- soft delete and restore ------------------------------------------------

/**
 * Retire an asset without erasing it.
 *
 * Never a hard delete. A truck that ran forty loads is referenced by forty
 * rows of history, and a settlement that cannot name the truck it paid for is
 * a settlement nobody can audit. The row stays; the lists stop showing it.
 *
 * The open AssetAssignment is closed at the same time, because an asset that
 * is gone is not still assigned to an authority — and leaving the period open
 * would block the number being reused by a genuinely new asset.
 */
export async function retireAsset(
  tx: TxClient,
  kind: FleetKind,
  id: string,
): Promise<void> {
  const deletedAt = new Date()

  if (kind === 'truck') {
    await tx.truck.update({ where: { id }, data: { deletedAt } })
  } else if (kind === 'trailer') {
    await tx.trailer.update({ where: { id }, data: { deletedAt } })
  } else {
    await tx.driver.update({ where: { id }, data: { deletedAt } })
  }

  // An asset that is gone is not still assigned to an authority, and leaving
  // the period open would block a genuinely new asset from taking its place.
  await closeOpenPeriod(tx, kind, id, deletedAt)
}

export async function restoreAsset(
  tx: TxClient,
  kind: FleetKind,
  id: string,
  organizationId: string,
): Promise<void> {
  // Restoring REOPENS the period, under the authority the asset still names.
  //
  // Step 3 shipped this the other way for about an hour, on the reasoning that
  // "where it works now is a decision someone has to make". `findAuthorityDrift`
  // immediately disagreed, and it was right: a live asset with a `companyId`
  // and no open period is precisely the disagreement the drift check exists to
  // catch, and §8 would find it un-dispatchable because it has no authority of
  // record. Two rules, one of which had to give — and the one that produced an
  // inconsistent row is the one that gave.
  //
  // It CAN fail, though, and only since the partial unique index landed: a
  // removed truck no longer holds its number, so a new truck may have taken it
  // in the meantime. Refuse in words rather than surface a P2002 — and refuse
  // BEFORE the update, because a failed statement poisons the transaction and
  // there would be nothing left to explain it with.
  if (kind === 'truck') {
    const truck = await tx.truck.findUnique({
      where: { id },
      select: { companyId: true, unitNumber: true, vin: true },
    })
    if (!truck) throw new ReferenceError('not_found')
    await assertUnitAvailable(
      tx,
      'truck',
      truck.companyId,
      truck.unitNumber,
      id,
      'number_taken_since',
    )
    // §6.5 part 6: truck 1024 came back beside its own copy.
    await assertVinAvailable(tx, 'truck', truck.vin, id)
    await tx.truck.update({ where: { id }, data: { deletedAt: null } })
    await openFirstPeriod(tx, organizationId, truck.companyId, { truckId: id })
    return
  }
  if (kind === 'trailer') {
    const trailer = await tx.trailer.findUnique({
      where: { id },
      select: { companyId: true, unitNumber: true, vin: true },
    })
    if (!trailer) throw new ReferenceError('not_found')
    await assertUnitAvailable(
      tx,
      'trailer',
      trailer.companyId,
      trailer.unitNumber,
      id,
      'number_taken_since',
    )
    await assertVinAvailable(tx, 'trailer', trailer.vin, id)
    await tx.trailer.update({ where: { id }, data: { deletedAt: null } })
    await openFirstPeriod(tx, organizationId, trailer.companyId, {
      trailerId: id,
    })
    return
  }
  // Drivers carry no unique number; two people may share a name.
  const driver = await tx.driver.findUnique({
    where: { id },
    select: { companyId: true },
  })
  if (!driver) throw new ReferenceError('not_found')
  await tx.driver.update({ where: { id }, data: { deletedAt: null } })
  await openFirstPeriod(tx, organizationId, driver.companyId, { driverId: id })
}

// The transfer, the period helpers and the drift check live in
// ./asset-transfer — the single file ESLint permits to write `companyId` on an
// asset. Re-exported here so callers still have one fleet import.
export {
  transferAsset,
  currentAuthority,
  findAuthorityDrift,
  TransferError,
  type TransferResult,
  type TransferFailure,
  type FleetKind,
} from './asset-transfer'

// ── THE ROSTER STATUS, ON ITS OWN (§6.4 part 1) ──────────────────────────────

export type RosterChangeFailure = 'not_found' | 'removed'

export type RosterChangeResult =
  | { ok: true; name: string }
  | { ok: false; reason: RosterChangeFailure; name: string | null }

/**
 * Set a driver's ROSTER status — the one fact about a person the freight
 * cannot know — and nothing else.
 *
 * The bulk bar loops this; the record form goes through `updateDriver`. Both
 * accept roster values only (owner's ruling, 2026-09-21): the type says so and
 * `assertRosterStatus` refuses anything derived. A removed row is refused by
 * name rather than quietly resurrected, and a termination gets its date if it
 * has none — the Terminated tab sorts and prints by it.
 */
export async function setRosterStatus(
  tx: TxClient,
  id: string,
  status: RosterStatus,
): Promise<RosterChangeResult> {
  const current = await tx.driver.findUnique({
    where: { id },
    select: {
      id: true,
      organizationId: true,
      companyId: true,
      status: true,
      firstName: true,
      lastName: true,
      deletedAt: true,
      terminationDate: true,
    },
  })
  if (!current) return { ok: false, reason: 'not_found', name: null }
  const name = `${current.firstName} ${current.lastName}`.trim()
  if (current.deletedAt !== null) return { ok: false, reason: 'removed', name }

  const terminating = status === 'INACTIVE' && current.terminationDate === null
  const next = assertRosterStatus(status) ?? ACTIVE_ROSTER
  await tx.driver.update({
    where: { id },
    data: {
      status: next,
      ...(terminating ? { terminationDate: new Date() } : {}),
    },
  })
  // LEAVING TERMINATED OPENS THE PERIOD, IN THIS WRITE (TMS §6.4 part 1
  // v11.39, GAPS 48) — the bulk bar is the second door back from Terminated.
  await openPeriodOnReactivation(tx, current, current.status, next)
  // THE SIGN-IN DIES WITH THE TERMINATION DATE, IN THE SAME WRITE (Phase 7
  // §4.7, owner's ruling 2026-11-12): deactivated, sessions revoked, link
  // dropped. Coming back is a new link by OWNER or ADMIN on the record.
  if (terminating) await deactivateLinkedSignIn(tx, id)
  return { ok: true, name }
}
