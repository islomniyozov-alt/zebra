import { centsAtRateToMinor, minorAtRateToCents } from './money'

// ---------------------------------------------------------------------------
// THE DUSHANBE OFFICE'S MONEY (TMS §6.12; DUSHANBE-OFFICE-BRIEF.md D1, D2).
//
// Somoni are stored in DIRAMS (1 TJS = 100 dirams), dollars in CENTS, and the
// rate in TEN-THOUSANDTHS of a somoni per dollar: 10.94 is 109400. Integers
// all the way, like every other amount in Zebra.
//
// THE USD FIGURE IS COMPUTED HERE, ONCE, AT SAVING — `officeUsdCents` — and
// stored on the row. Nothing reads a rate to re-derive a dollar figure later:
// the lists, the totals, the Summary and the CSVs read `amountUsdCents`. The
// rounding itself is money.ts's (`minorAtRateToCents`), the one module that
// rounds.
//
// PURE. No database, no request: the form's refusals are testable as values.
// ---------------------------------------------------------------------------

/** Why a typed amount or rate was refused, as an i18n key's last part. */
export type OfficeMoneyError =
  | 'amountRequired'
  | 'amountInvalid'
  | 'amountNotPositive'
  | 'rateRequired'
  | 'rateInvalid'
  | 'rateNotPositive'

export type Parsed<T> =
  | { ok: true; value: T }
  | { ok: false; error: OfficeMoneyError }

/** The largest amount one row may carry: 10,000,000.00 in either currency. */
export const MAX_TJS_DIRAMS = 1_000_000_000
/** The largest rate: 100,000 somoni per dollar. Rates are around 11. */
export const MAX_RATE4 = 1_000_000_000

/**
 * A typed somoni amount — "1,234.56", "1234.5", "  500 " — as dirams.
 *
 * ABOVE ZERO: an expense or a payment of nothing is not a row. AT MOST TWO
 * DECIMALS: a third is refused, not truncated — a typed amount that saves as
 * something else is this module deciding what the person meant.
 */
export function parseTjs(input: string): Parsed<number> {
  return parseAmount(input)
}

/**
 * A typed amount in either currency, as its minor unit (dirams or cents): the
 * same two-decimal, above-zero rule for both (brief §6 R2).
 */
export function parseAmount(input: string): Parsed<number> {
  const cleaned = input.trim().replace(/[\s,]/g, '')
  if (cleaned === '') return { ok: false, error: 'amountRequired' }
  if (/^-/.test(cleaned)) return { ok: false, error: 'amountNotPositive' }
  const match = /^(\d*)(?:\.(\d{0,2}))?$/.exec(cleaned)
  if (!match || (match[1] === '' && (match[2] ?? '') === '')) {
    return { ok: false, error: 'amountInvalid' }
  }
  const dirams = Number.parseInt(
    `${match[1] || '0'}${`${match[2] ?? ''}00`.slice(0, 2)}`,
    10,
  )
  if (dirams === 0) return { ok: false, error: 'amountNotPositive' }
  if (dirams > MAX_TJS_DIRAMS) return { ok: false, error: 'amountInvalid' }
  return { ok: true, value: dirams }
}

/**
 * A typed rate — somoni per dollar, "10.94", "10.9425" — in ten-thousandths.
 *
 * ABOVE ZERO, owner's brief: a rate of nothing would make every dollar
 * infinite, and the database's CHECK refuses it too (migration 79). AT MOST
 * FOUR DECIMALS, refused beyond that rather than rounded.
 */
export function parseRate(input: string): Parsed<number> {
  const cleaned = input.trim().replace(/[\s,]/g, '')
  if (cleaned === '') return { ok: false, error: 'rateRequired' }
  if (/^-/.test(cleaned)) return { ok: false, error: 'rateNotPositive' }
  const match = /^(\d*)(?:\.(\d{0,4}))?$/.exec(cleaned)
  if (!match || (match[1] === '' && (match[2] ?? '') === '')) {
    return { ok: false, error: 'rateInvalid' }
  }
  const rate4 = Number.parseInt(
    `${match[1] || '0'}${`${match[2] ?? ''}0000`.slice(0, 4)}`,
    10,
  )
  if (rate4 === 0) return { ok: false, error: 'rateNotPositive' }
  if (rate4 > MAX_RATE4) return { ok: false, error: 'rateInvalid' }
  return { ok: true, value: rate4 }
}

/**
 * THE dollar figure stored on a row: dirams at the row's own rate, half-up to
 * the cent. Called at saving and nowhere a stored figure is read.
 */
export function officeUsdCents(dirams: number, rate4: number): number {
  return minorAtRateToCents(dirams, rate4)
}

/** The two currencies an entry is made in, TJS first — the form's default. */
export const OFFICE_CURRENCIES = ['TJS', 'USD'] as const
export type OfficeCurrencyCode = (typeof OFFICE_CURRENCIES)[number]

export const isOfficeCurrency = (value: unknown): value is OfficeCurrencyCode =>
  (OFFICE_CURRENCIES as readonly unknown[]).includes(value)

/** What a money row stores: the amount as entered, the rate, both figures. */
export interface OfficeAmounts {
  currency: OfficeCurrencyCode
  amountMinor: number
  rateTjsPerUsd4: number
  amountTjsDirams: number
  amountUsdCents: number
}

/**
 * THE figures a money entry stores (brief §6 R2), computed ONCE at saving: the
 * amount in its own currency is kept as entered, and the other currency's
 * figure is converted at the rate in force — money.ts rounds, half-up.
 */
export function officeAmounts(
  currency: OfficeCurrencyCode,
  amountMinor: number,
  rate4: number,
): OfficeAmounts {
  return currency === 'TJS'
    ? {
        currency,
        amountMinor,
        rateTjsPerUsd4: rate4,
        amountTjsDirams: amountMinor,
        amountUsdCents: officeUsdCents(amountMinor, rate4),
      }
    : {
        currency,
        amountMinor,
        rateTjsPerUsd4: rate4,
        amountTjsDirams: centsAtRateToMinor(amountMinor, rate4),
        amountUsdCents: amountMinor,
      }
}

/** A stored rate as the form shows it: 109400 -> "10.94", 109425 -> "10.9425". */
export function rateToInput(rate4: number): string {
  const whole = Math.trunc(rate4 / 10_000)
  const fraction = String(rate4 % 10_000)
    .padStart(4, '0')
    .replace(/0+$/, '')
  return fraction === '' ? String(whole) : `${whole}.${fraction}`
}

/** Dirams as the form shows them: 123456 -> "1234.56". No separators. */
export function tjsToInput(dirams: number): string {
  return `${Math.trunc(dirams / 100)}.${String(dirams % 100).padStart(2, '0')}`
}

/**
 * A minor-unit amount as the grid shows it, two decimals with the locale's
 * separators and NO currency sign — the column header names the currency.
 */
export function formatMinor(minor: number, locale?: string): string {
  return (minor / 100).toLocaleString(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

/** A rate as the grid shows it: four decimals at most, trailing zeros cut. */
export function formatRate(rate4: number, locale?: string): string {
  return (rate4 / 10_000).toLocaleString(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  })
}

/** Minor units as a CSV cell: plain, a dot, two places. */
export function csvMinor(minor: number): string {
  const sign = minor < 0 ? '-' : ''
  return `${sign}${tjsToInput(Math.abs(minor))}`
}

// ── THE RATE IN FORCE (brief §6 R1) ────────────────────────────────────────

/** One row of the rate history, as the forms and the writes need it. */
export interface RateStep {
  /** `YYYY-MM-DD`. */
  effectiveFrom: string
  rateTjsPerUsd4: number
  createdAt: Date
}

/**
 * THE rate in force on a date: the step with the latest `effectiveFrom` on or
 * before it, the newest entered when two share the day. Null when every step
 * starts after the date — the entry is then refused, never saved at another
 * rate. The save calls this; the form calls it too, so the rate shown is the
 * rate saved.
 */
export function rateInForce(
  steps: readonly RateStep[],
  isoDate: string,
): number | null {
  let best: RateStep | null = null
  for (const step of steps) {
    if (step.effectiveFrom > isoDate) continue
    if (
      best === null ||
      step.effectiveFrom > best.effectiveFrom ||
      (step.effectiveFrom === best.effectiveFrom &&
        step.createdAt > best.createdAt)
    ) {
      best = step
    }
  }
  return best?.rateTjsPerUsd4 ?? null
}
