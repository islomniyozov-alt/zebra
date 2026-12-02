'use server'

import { revalidatePath } from 'next/cache'
import { withCurrentOrg } from '@/lib/auth-context'
import { deletePayRule } from '@/lib/driver-pay'
import { changePayRule } from '@/lib/pay-rule-change'
import { payDone, payReview } from '@/lib/pay-rule-view'
import {
  MoneyFormatError,
  parseMoneyToCents,
  parsePercentToBps,
} from '@/lib/money'
import { normalizeTypedDate, utcMidnight } from '@/lib/typed-date'
import { setPayTo } from '@/lib/fleet'
import { getLocaleContext } from '@/lib/locale'
import { toFormState } from '../_reference/shared'
import {
  PAY_CHANGE_INITIAL,
  type PayChangeState,
  type PayDeleteState,
  type PayToState,
} from './pay-state'
import type { PayRuleType } from '@/generated/prisma/client'
import type { MessageKey } from '@/lib/i18n'

// Pay rules are `driver.pay` writes, which OWNER, ADMIN, MANAGER and
// ACCOUNTING hold (MANAGER since 2026-11-23, TMS v11.51) — a DISPATCHER
// never sees the number at all. permissions.ts decides that; this asks.
// Each action reads the form, calls one function, and revalidates.

const ERRORS: Record<string, MessageKey> = {
  driver_not_found: 'payRule.error.driverNotFound',
  custom_unsupported: 'payRule.error.customUnsupported',
  bad_percent: 'payRule.error.badPercent',
  bad_per_mile: 'payRule.error.badPerMile',
  bad_flat: 'payRule.error.badFlat',
  bad_dates: 'payRule.error.badDates',
}

const text = (formData: FormData, key: string) =>
  String(formData.get(key) ?? '').trim()

const refused = (error: MessageKey): PayChangeState => ({
  ...PAY_CHANGE_INITIAL,
  error,
})

/**
 * Change (TMS §6.4 part 2 v11.63). Without `confirm` it returns the
 * confirmation and writes nothing; with it, it writes and recalculates.
 */
export async function changePayRuleAction(
  driverId: string,
  _previous: PayChangeState,
  formData: FormData,
): Promise<PayChangeState> {
  const type = text(formData, 'type') as PayRuleType

  let percentBps: number | null = null
  let perMileCents: number | null = null
  let flatCents: number | null = null

  try {
    // Only the figure this type needs is read. Parsing all three would turn a
    // leftover value in a hidden field into a number on the saved rule.
    if (type === 'PERCENT_GROSS' || type === 'PERCENT_LINEHAUL') {
      percentBps = parsePercentToBps(text(formData, 'percent'))
    } else if (type === 'PER_MILE') {
      perMileCents = parseMoneyToCents(text(formData, 'perMile'))
    } else if (type === 'FLAT_PER_LOAD') {
      flatCents = parseMoneyToCents(text(formData, 'flat'))
    }
  } catch (error) {
    if (!(error instanceof MoneyFormatError)) throw error
    return refused(
      type === 'PER_MILE'
        ? 'payRule.error.badPerMile'
        : type === 'FLAT_PER_LOAD'
          ? 'payRule.error.badFlat'
          : 'payRule.error.badPercent',
    )
  }

  const from = normalizeTypedDate(text(formData, 'effectiveFrom'))
  if (!from) return refused('payRule.error.badDates')

  const input = {
    type,
    percentBps,
    perMileCents,
    flatCents,
    effectiveFrom: utcMidnight(from),
    notes: text(formData, 'notes'),
  }
  const confirm = text(formData, 'confirm') === '1'
  const outcome = await withCurrentOrg('update', 'driver.pay', (tx) =>
    changePayRule(tx, driverId, input, { confirm }),
  )
  if (!outcome.ok) {
    return refused(ERRORS[outcome.reason] ?? 'payRule.error.driverNotFound')
  }

  const { t, locale } = await getLocaleContext()
  if (!outcome.applied) {
    return {
      ...PAY_CHANGE_INITIAL,
      review: payReview(input, outcome.preview, t, locale),
    }
  }
  revalidatePath(`/drivers/${driverId}`)
  for (const batch of outcome.preview.batches) {
    revalidatePath(`/settlements/batches/${batch.batchId}`)
  }
  return {
    ...PAY_CHANGE_INITIAL,
    done: payDone(input, outcome.preview, t, locale),
  }
}

/** Delete a rule no statement used (v11.63); any other is refused in words. */
export async function deletePayRuleAction(
  driverId: string,
  ruleId: string,
  _previous: PayDeleteState,
): Promise<PayDeleteState> {
  const outcome = await withCurrentOrg('update', 'driver.pay', (tx) =>
    deletePayRule(tx, driverId, ruleId),
  )
  if (!outcome.ok) {
    return {
      error:
        outcome.reason === 'used'
          ? 'payRule.error.used'
          : 'payRule.error.notFound',
    }
  }
  revalidatePath(`/drivers/${driverId}`)
  return { error: null }
}

/**
 * Who the statement is made out to (§6.4 part 2, queue item 17). The same
 * gate as the pay rules: `driver.pay:update`. Reads the form, calls one
 * function, revalidates.
 */
export async function savePayToAction(
  driverId: string,
  _previous: PayToState,
  formData: FormData,
): Promise<PayToState> {
  const { t } = await getLocaleContext()
  try {
    await withCurrentOrg('update', 'driver.pay', (tx) =>
      setPayTo(tx, driverId, {
        payToName: formData.get('payToName'),
        payToAddress: formData.get('payToAddress'),
      }),
    )
  } catch (error) {
    return { error: toFormState(error, t).error, saved: false }
  }
  revalidatePath(`/drivers/${driverId}`)
  return { error: null, saved: true }
}
