import type { Locale, MessageKey, Translate } from './i18n'
import { bpsToInput, formatCents } from './money'
import type { PayRule, PayRuleRow } from './driver-pay'
import type { ChangePreview } from './pay-rule-change'

// ---------------------------------------------------------------------------
// ACCOUNTING → PAY IN WORDS (TMS §6.4 part 2 v11.63).
//
// "90% of gross", "$0.58 per mile" — rendered from the rule's own integer
// column, bps or cents, never from a float. The page's line and History, the
// Change confirmation and the "Saved" sentence all read this, so the figure
// cannot be spelled two ways on one screen.
// ---------------------------------------------------------------------------

type Figure = Pick<
  PayRule,
  'type' | 'percentBps' | 'perMileCents' | 'flatCents'
>

const fill = (text: string, values: Record<string, string>) =>
  Object.entries(values).reduce(
    (out, [key, value]) => out.replaceAll(`{${key}}`, value),
    text,
  )

/** A UTC day as the screen prints rule dates: `2026-08-01`. */
export const ruleDay = (value: Date) => value.toISOString().slice(0, 10)

export function payFigure(rule: Figure, t: Translate, locale: Locale): string {
  switch (rule.type) {
    case 'PERCENT_GROSS':
    case 'PERCENT_LINEHAUL':
      return fill(t(`payRule.figure.${rule.type}`), {
        percent:
          rule.percentBps === null ? '—' : `${bpsToInput(rule.percentBps)}%`,
      })
    case 'PER_MILE':
      return fill(t('payRule.figure.PER_MILE'), {
        amount:
          rule.perMileCents === null
            ? '—'
            : formatCents(rule.perMileCents, locale),
      })
    case 'FLAT_PER_LOAD':
      return fill(t('payRule.figure.FLAT_PER_LOAD'), {
        amount:
          rule.flatCents === null ? '—' : formatCents(rule.flatCents, locale),
      })
    default:
      return '—'
  }
}

/**
 * The section's one line: the rule in force today, else "none today" and the
 * next scheduled one, else null (the page prints "no pay rule on file").
 */
export function paySummary(
  rules: readonly PayRuleRow[],
  t: Translate,
  locale: Locale,
): string | null {
  const current = rules.find((rule) => rule.isCurrent)
  if (current) {
    return fill(t('payRule.summary.current'), {
      figure: payFigure(current, t, locale),
      date: ruleDay(current.effectiveFrom),
    })
  }
  const next = rules
    .filter((rule) => rule.status === 'upcoming')
    .sort((a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime())[0]
  if (next) {
    return `${t('payRule.summary.noneToday')} ${fill(
      t('payRule.summary.next'),
      {
        figure: payFigure(next, t, locale),
        date: ruleDay(next.effectiveFrom),
      },
    )}`
  }
  return rules.length > 0 ? t('payRule.summary.noneToday') : null
}

export interface PayHistoryRowView {
  id: string
  figure: string
  from: string
  to: string
  status: string
  isCurrent: boolean
  set: string
  changed: string | null
  notes: string | null
  /** No statement used it, so Delete is offered (to a role that may write). */
  deletable: boolean
}

export function payHistory(
  rules: readonly PayRuleRow[],
  t: Translate,
  locale: Locale,
): PayHistoryRowView[] {
  return rules.map((rule) => ({
    id: rule.id,
    figure: payFigure(rule, t, locale),
    from: ruleDay(rule.effectiveFrom),
    to: rule.effectiveTo
      ? ruleDay(rule.effectiveTo)
      : t('payRule.history.open'),
    status: t(`payRule.status.${rule.status}` as MessageKey),
    isCurrent: rule.isCurrent,
    set: rule.createdBy
      ? fill(t('payRule.history.set'), {
          name: rule.createdBy,
          date: ruleDay(rule.createdAt),
        })
      : fill(t('payRule.history.setNoName'), { date: ruleDay(rule.createdAt) }),
    changed: rule.changedAt
      ? rule.changedBy
        ? fill(t('payRule.history.changed'), {
            name: rule.changedBy,
            date: ruleDay(rule.changedAt),
          })
        : fill(t('payRule.history.changedNoName'), {
            date: ruleDay(rule.changedAt),
          })
      : null,
    notes: rule.notes,
    deletable: !rule.used,
  }))
}

export interface PayReviewView {
  lines: string[]
  batches: string[]
  noBatches: string | null
  posted: string
}

/** The confirmation, sentence by sentence. */
export function payReview(
  input: Figure,
  preview: ChangePreview,
  t: Translate,
  locale: Locale,
): PayReviewView {
  const figure = payFigure(input, t, locale)
  const lines: string[] = []
  for (const rule of preview.trimmed) {
    lines.push(
      fill(t('payRule.review.trim'), {
        figure: payFigure(rule, t, locale),
        from: ruleDay(rule.effectiveFrom),
        to: ruleDay(new Date(preview.from.getTime() - 1)),
      }),
    )
  }
  for (const rule of preview.replaced) {
    lines.push(
      fill(t('payRule.review.replace'), { figure: payFigure(rule, t, locale) }),
    )
  }
  lines.push(
    preview.until && preview.next
      ? fill(t('payRule.review.newUntil'), {
          figure,
          from: ruleDay(preview.from),
          to: ruleDay(preview.until),
          next: payFigure(preview.next, t, locale),
        })
      : fill(t('payRule.review.new'), { figure, from: ruleDay(preview.from) }),
  )
  return {
    lines,
    batches: preview.batches.map((batch) =>
      fill(t('payRule.review.batch'), {
        batch: batch.batchNumber ?? '—',
        start: ruleDay(batch.periodStart),
        end: ruleDay(batch.periodEnd),
      }),
    ),
    noBatches:
      preview.batches.length === 0 ? t('payRule.review.noBatches') : null,
    posted: fill(t('payRule.review.posted'), {
      count: String(preview.postedKept),
    }),
  }
}

/** The "Saved" sentence, with the batches it recalculated. */
export function payDone(
  input: Figure,
  preview: ChangePreview,
  t: Translate,
  locale: Locale,
): string {
  const saved = fill(t('payRule.done'), {
    figure: payFigure(input, t, locale),
    from: ruleDay(preview.from),
  })
  if (preview.batches.length === 0) return saved
  return `${saved} ${fill(t('payRule.done.recalculated'), {
    batches: preview.batches
      .map((batch) => batch.batchNumber ?? '—')
      .join(', '),
  })}`
}
