/**
 * @vitest-environment jsdom
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import { translator } from '@/lib/i18n'

// ---------------------------------------------------------------------------
// ACCOUNTING → RECURRING DEDUCTIONS (TMS §6.4 part 2 v11.66; owner's bug
// report 2026-12-09, §0 rule 15).
//
// Islom saved Insurance, every week, $450, and the panel still said "Nothing
// comes off this driver yet", with the description and notes nowhere. The
// row now carries everything that was saved and who added it, with Edit and
// End; a Save says so and names the Unposted batches it recalculated; and the
// action revalidates the page, so the row is in the list with no reload.
//
// The server actions are stubs: what is under test is what the SCREEN does
// with their answer. That the answer is real — the row written, the drafts
// recalculated — is `tests/integration/deduction-change.test.ts`.
// ---------------------------------------------------------------------------

const saveDeductionAction = vi.fn()
const editDeductionAction = vi.fn()
const closeDeductionAction = vi.fn()
vi.mock('@/app/(app)/drivers/deduction-actions', () => ({
  saveDeductionAction: (...a: unknown[]) => saveDeductionAction(...a),
  editDeductionAction: (...a: unknown[]) => editDeductionAction(...a),
  closeDeductionAction: (...a: unknown[]) => closeDeductionAction(...a),
}))

const { Deductions } = await import('@/app/(app)/drivers/[id]/Deductions')
type Row = Parameters<typeof Deductions>[0]['rows'][number]

const t = translator('en')
const labels = {
  title: t('deduction.title'),
  hint: t('deduction.hint'),
  add: t('deduction.add'),
  type: t('deduction.type'),
  description: t('deduction.description'),
  descriptionHint: t('deduction.descriptionHint'),
  amount: t('deduction.amount'),
  cadence: t('deduction.cadence'),
  monthlyTotal: t('deduction.monthlyTotal'),
  monthlyTotalHint: t('deduction.monthlyTotalHint'),
  target: t('deduction.target'),
  targetHint: t('deduction.targetHint'),
  from: t('deduction.from'),
  to: t('deduction.to'),
  toHint: t('deduction.toHint'),
  open: t('deduction.open'),
  notes: t('deduction.notes'),
  save: t('deduction.save'),
  close: t('deduction.close'),
  closeHint: t('deduction.closeHint'),
  none: t('deduction.none'),
  edit: t('deduction.edit'),
  saveEdit: t('deduction.saveEdit'),
  cancel: t('deduction.cancel'),
  addedBy: t('deduction.addedBy'),
  addedOn: t('deduction.addedOn'),
  saved: t('deduction.saved'),
  recalculated: t('deduction.recalculated'),
  noBatch: t('deduction.noBatch'),
}

const INSURANCE: Row = {
  id: 'd1',
  type: 'Insurance',
  description: 'Insurance (GL, AL, Cargo)',
  figure: '$450.00 / wk',
  target: null,
  from: '2026-12-09',
  to: null,
  isRunning: true,
  cadence: t('deduction.cadence.weekly'),
  notes: 'Agreed with the driver on the 8th',
  addedBy: 'Islom',
  addedOn: '2026-12-09',
  isSplit: false,
  amountInput: '450.00',
  monthlyTotalInput: '',
  targetInput: '',
}

function panel(rows: readonly Row[]) {
  return (
    <Deductions
      driverId="drv1"
      rows={rows}
      types={[
        { value: 'Insurance', label: 'Insurance' },
        { value: 'Escrow', label: 'Escrow' },
      ]}
      cadences={[
        { value: 'WEEKLY', label: t('deduction.cadence.weekly') },
        {
          value: 'MONTHLY_SPLIT_WEEKLY',
          label: t('deduction.cadence.monthly'),
        },
      ]}
      today="2026-12-09"
      readOnly={false}
      translate={{}}
      labels={labels}
    />
  )
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('the list', () => {
  it('says "Nothing comes off" only when there is no row at all', () => {
    const view = render(panel([]))
    expect(screen.getByText(labels.none)).toBeTruthy()
    view.rerender(panel([{ ...INSURANCE, isRunning: false, to: '2026-12-31' }]))
    // AN ENDED ROW IS STILL A ROW.
    expect(screen.queryByText(labels.none)).toBeNull()
  })

  it('shows everything that was saved, who added it, and Edit and End', () => {
    render(panel([INSURANCE]))
    const row = within(
      screen.getByRole('list', { name: labels.title }),
    ).getByRole('listitem')
    const text = row.textContent ?? ''
    expect(text).toContain('Insurance')
    expect(text).toContain('Every week')
    expect(text).toContain('$450.00 / wk')
    expect(text).toContain('2026-12-09 –')
    expect(text).toContain('Insurance (GL, AL, Cargo)')
    expect(text).toContain('Agreed with the driver on the 8th')
    expect(text).toContain('Added by Islom on 2026-12-09')
    expect(within(row).getByRole('button', { name: 'Edit' })).toBeTruthy()
    expect(within(row).getByRole('button', { name: 'End' })).toBeTruthy()
  })

  it('prints from – until on an ended row, and offers no End', () => {
    render(panel([{ ...INSURANCE, isRunning: false, to: '2026-12-31' }]))
    const row = screen.getByRole('listitem')
    expect(row.textContent).toContain('2026-12-09 – 2026-12-31')
    expect(within(row).queryByRole('button', { name: 'End' })).toBeNull()
  })
})

describe('a save shows its result by itself (§0 rule 15)', () => {
  it('says it saved, names the batches recalculated, resets, and the row arrives', async () => {
    saveDeductionAction.mockResolvedValue({
      error: null,
      savedId: 'd1',
      refreshed: ['PB-0042'],
    })
    const view = render(panel([]))
    const amount = screen.getByLabelText(/Weekly amount/) as HTMLInputElement
    fireEvent.change(amount, { target: { value: '450' } })
    await act(async () => {
      fireEvent.submit(amount.closest('form')!)
    })

    expect(saveDeductionAction).toHaveBeenCalledTimes(1)
    const posted = saveDeductionAction.mock.calls[0]![2] as FormData
    expect(posted.get('amount')).toBe('450')
    expect(posted.get('type')).toBe('Insurance')
    expect(posted.get('cadence')).toBe('WEEKLY')

    expect(screen.getByRole('status').textContent).toBe(
      'Saved. Recalculated on the Unposted statements in PB-0042.',
    )

    // THE ROW, AS `revalidatePath` DELIVERS IT — the page re-renders with
    // the read that now holds it. No reload: the same mounted panel.
    view.rerender(panel([INSURANCE]))
    expect(screen.queryByText(labels.none)).toBeNull()
    expect(screen.getByRole('listitem').textContent).toContain('$450.00 / wk')
  })

  it('says so when no Unposted batch covers the days yet', async () => {
    saveDeductionAction.mockResolvedValue({
      error: null,
      savedId: 'd1',
      refreshed: [],
    })
    render(panel([]))
    const amount = screen.getByLabelText(/Weekly amount/)
    fireEvent.change(amount, { target: { value: '450' } })
    await act(async () => {
      fireEvent.submit(amount.closest('form')!)
    })
    expect(screen.getByRole('status').textContent).toBe(
      `Saved. ${labels.noBatch}`,
    )
  })

  it('a refusal is said in words and nothing claims a save', async () => {
    saveDeductionAction.mockResolvedValue({
      error: 'deduction.error.overlaps',
      savedId: null,
      refreshed: [],
    })
    render(
      <Deductions
        {...panel([]).props}
        translate={{ 'deduction.error.overlaps': 'Overlaps an Insurance row.' }}
      />,
    )
    const amount = screen.getByLabelText(/Weekly amount/)
    fireEvent.change(amount, { target: { value: '450' } })
    await act(async () => {
      fireEvent.submit(amount.closest('form')!)
    })
    expect(screen.getByRole('alert').textContent).toBe(
      'Overlaps an Insurance row.',
    )
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('Edit opens the figures, saves, and closes on success', async () => {
    editDeductionAction.mockResolvedValue({
      error: null,
      savedId: 'd1',
      refreshed: ['PB-0042'],
    })
    render(panel([INSURANCE]))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const amount = document.getElementById(
      'deduction-d1-amount',
    ) as HTMLInputElement | null
    expect(amount?.value).toBe('450.00')
    fireEvent.change(amount!, { target: { value: '500' } })
    await act(async () => {
      fireEvent.submit(amount!.closest('form')!)
    })
    expect(editDeductionAction).toHaveBeenCalledTimes(1)
    const [driverId, deductionId, , posted] = editDeductionAction.mock
      .calls[0]! as [string, string, unknown, FormData]
    expect([driverId, deductionId, posted.get('amount')]).toEqual([
      'drv1',
      'd1',
      '500',
    ])
    expect(document.getElementById('deduction-d1-amount')).toBeNull()
    expect(screen.getByRole('status').textContent).toContain('PB-0042')
  })
})

describe('every field has an id of its own', () => {
  it('no label on the panel focuses another form’s field', () => {
    render(panel([INSURANCE]))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const ids = [...document.querySelectorAll('input, select')].map(
      (node) => node.id,
    )
    expect(ids.every((id) => id.startsWith('deduction-'))).toBe(true)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('the actions revalidate the driver page (the row arrives unreloaded)', () => {
  const source = readFileSync(
    'src/app/(app)/drivers/deduction-actions.ts',
    'utf8',
  )
  for (const name of [
    'saveDeductionAction',
    'editDeductionAction',
    'closeDeductionAction',
  ]) {
    it(name, () => {
      const start = source.indexOf(`export async function ${name}(`)
      expect(start).toBeGreaterThanOrEqual(0)
      const next = source.indexOf('\nexport ', start + 1)
      const body = source.slice(start, next < 0 ? undefined : next)
      expect(body).toContain('revalidatePath(`/drivers/${driverId}`)')
      // AND THROUGH THE WRITER THAT RECALCULATES THE UNPOSTED DRAFTS.
      expect(body).toMatch(/\b(saveDeduction|editDeduction|endDeduction)\(tx,/)
    })
  }
})
