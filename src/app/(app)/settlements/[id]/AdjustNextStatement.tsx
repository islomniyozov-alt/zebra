'use client'

import { useActionState } from 'react'
import { Button } from '@/components/ui/Button'
import { addAdjustmentAction } from '../actions'
import { SETTLEMENT_INITIAL, type SettlementState } from '../settlement-state'

interface Props {
  settlementId: string
  additionTypes: readonly string[]
  deductionTypes: readonly string[]
  labels: {
    heading: string
    hint: string
    direction: string
    addition: string
    deduction: string
    type: string
    description: string
    amount: string
    add: string
    waiting: string
  }
  /** Refusal sentences, already translated — a client cannot call `t`. */
  translate: Record<string, string>
}

/**
 * ADD ADJUSTMENT TO NEXT STATEMENT (TMS §6.2.10 part 10), on a Paid statement.
 *
 * Paid is money that left, so the statement itself never changes: the
 * correction is a one-time charge on the driver's next Unposted statement,
 * pointing back at this one. The action lands there when it exists; when it
 * does not, this form says the next batch will take it.
 */
export function AdjustNextStatement({
  settlementId,
  additionTypes,
  deductionTypes,
  labels,
  translate,
}: Props) {
  const [state, act, pending] = useActionState<SettlementState, FormData>(
    addAdjustmentAction.bind(null, settlementId),
    SETTLEMENT_INITIAL,
  )
  const control =
    'h-control rounded-control border border-border-strong bg-surface px-z2 text-sm text-ink'
  return (
    <form action={act} className="flex flex-col gap-z2">
      <div className="flex flex-wrap items-baseline gap-z3">
        <h3 className="text-sm font-medium text-ink">{labels.heading}</h3>
        <p className="text-xs text-ink-3">{labels.hint}</p>
      </div>
      <div className="flex flex-wrap items-center gap-z2">
        <label className="flex items-center gap-z2 text-xs text-ink-2">
          {labels.direction}
          <select name="direction" defaultValue="deduction" className={control}>
            <option value="deduction">{labels.deduction}</option>
            <option value="addition">{labels.addition}</option>
          </select>
        </label>
        <label className="flex items-center gap-z2 text-xs text-ink-2">
          {labels.type}
          {/* ONE LIST, GROUPED: the server checks the type against the
           * direction chosen, so a deduction type sent as an addition is
           * refused by name rather than stored the wrong way round. */}
          <select
            name="type"
            defaultValue={deductionTypes[0]}
            className={control}
          >
            <optgroup label={labels.deduction}>
              {deductionTypes.map((type) => (
                <option key={`d-${type}`} value={type}>
                  {type}
                </option>
              ))}
            </optgroup>
            <optgroup label={labels.addition}>
              {additionTypes.map((type) => (
                <option key={`a-${type}`} value={type}>
                  {type}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        <label className="flex items-center gap-z2 text-xs text-ink-2">
          {labels.description}
          <input
            name="description"
            required
            className={`${control} w-[220px]`}
          />
        </label>
        <label className="flex items-center gap-z2 text-xs text-ink-2">
          {labels.amount}
          <input
            name="amount"
            required
            inputMode="decimal"
            dir="ltr"
            className={`${control} w-[110px] text-end font-mono`}
          />
        </label>
        <Button
          type="submit"
          variant="secondary"
          size="compact"
          disabled={pending}
        >
          {labels.add}
        </Button>
      </div>
      {state.error ? (
        <p className="text-xs text-danger" role="alert">
          {translate[state.error] ?? state.error}
        </p>
      ) : state.createdId === 'waiting' ? (
        <p className="text-xs text-ink-2" role="status">
          {labels.waiting}
        </p>
      ) : null}
    </form>
  )
}
