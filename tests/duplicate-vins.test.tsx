/**
 * @vitest-environment jsdom
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { chooseKeeper } from '@/lib/vin-repair'

// ---------------------------------------------------------------------------
// ONE VIN, ONE LIVE UNIT (TMS §6.5 part 6, v11.61) — the parts that need no
// database. The writers against Postgres are
// tests/integration/duplicate-vins.test.ts; the dev invariant is
// tests/integrity.test.ts.
// ---------------------------------------------------------------------------

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}))

const { AssetActions } = await import('@/app/(app)/_reference/AssetActions')

afterEach(() => cleanup())

const read = (path: string) => readFileSync(path, 'utf8')

describe('the repair keeps the unit with history', () => {
  const unit = (id: string, history: number, day: string) => ({
    id,
    history,
    createdAt: new Date(`${day}T00:00:00Z`),
  })

  it('the most rows naming it wins, whatever its age', () => {
    expect(
      chooseKeeper([unit('old', 0, '2026-08-01'), unit('new', 3, '2026-11-20')])
        .id,
    ).toBe('new')
  })

  it('on a tie, the oldest — truck 1024, neither with a load', () => {
    expect(
      chooseKeeper([
        unit('copy', 0, '2026-11-20'),
        unit('ram', 0, '2026-08-01'),
      ]).id,
    ).toBe('ram')
  })
})

describe('Restore says its refusal under the button', () => {
  const labels = {
    transfer: 'Transfer authority',
    transferTitle: 'Transfer',
    transferBody: 'Move it',
    transferTo: 'Move to',
    transferReason: 'Reason',
    transferConfirm: 'Transfer',
    retire: 'Remove',
    retireConfirm: 'Remove?',
    retireBody: 'Sure?',
    restore: 'Restore',
    cancel: 'Cancel',
    currentAuthority: 'Working under',
    noOpenPeriod: 'No open period recorded.',
  }

  it('a refused restore shows the sentence, not the error page', async () => {
    const restoreAction = vi.fn(async () => ({
      error: 'This VIN is already on another live unit. 1024 · DOLPHINS',
      field: 'vin',
    }))
    render(
      <AssetActions
        kind="truck"
        id="t1"
        isRetired
        authorities={[]}
        currentAuthorityName={null}
        transferAction={vi.fn(async () => ({ error: null, field: null }))}
        restoreAction={restoreAction}
        labels={labels}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    expect((await screen.findByRole('alert')).textContent).toContain(
      '1024 · DOLPHINS',
    )
    expect(restoreAction).toHaveBeenCalledOnce()
  })
})

describe('the wiring', () => {
  it('Transfer asks for the number before any write, and a unique violation is a refusal', () => {
    const lib = read('src/lib/asset-transfer.ts')
    const body = lib.slice(lib.indexOf('export async function transferAsset('))
    const check = body.indexOf("throw new TransferError('number_taken')")
    expect(check).toBeGreaterThan(0)
    expect(check).toBeLessThan(body.indexOf('.assetAssignment.update('))
    expect(body).toMatch(
      /if \(isUniqueViolation\(error\)\) throw new TransferError\('number_taken'\)/,
    )
  })

  it('the message for number_taken is mapped, not "not found"', () => {
    expect(read('src/app/(app)/_reference/shared.ts')).toMatch(
      /error\.code === 'number_taken'\s*\?\s*'ref\.error\.numberTaken'/,
    )
  })

  it('Add, Edit and Restore of a truck and a trailer all ask assertVinAvailable', () => {
    const fleet = read('src/lib/fleet.ts')
    for (const fn of [
      'export async function createTruck(',
      'export async function updateTruck(',
      'export async function createTrailer(',
      'export async function updateTrailer(',
    ]) {
      const body = fleet.slice(fleet.indexOf(fn))
      expect(body.slice(0, body.indexOf('\n}\n')), fn).toContain(
        'assertVinAvailable(',
      )
    }
    const restore = fleet.slice(
      fleet.indexOf('export async function restoreAsset('),
    )
    const restoreBody = restore.slice(0, restore.indexOf('\n}\n'))
    expect(restoreBody.match(/assertVinAvailable\(/g)).toHaveLength(2)
  })

  it('the restore action returns its refusal as state', () => {
    const actions = read('src/app/(app)/_reference/asset-actions.ts')
    const body = actions.slice(
      actions.indexOf('export async function restoreAssetAction('),
    )
    expect(body.slice(0, body.indexOf('\n}\n'))).toMatch(
      /catch \(error\) \{\s*return toFormState\(error, t\)/,
    )
  })
})
