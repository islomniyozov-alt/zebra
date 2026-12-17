import { describe, expect, it } from 'vitest'
import { minorAtRateToCents } from '@/lib/money'
import {
  csvMinor,
  formatRate,
  officeUsdCents,
  parseRate,
  parseTjs,
  rateToInput,
  tjsToInput,
} from '@/lib/office-money'

// ---------------------------------------------------------------------------
// THE DUSHANBE OFFICE'S MONEY (TMS §6.12; DUSHANBE-OFFICE-BRIEF.md D1, D2).
// TJS in dirams, USD in cents, the rate in ten-thousandths; USD = TJS ÷ rate,
// half-up, computed once.
// ---------------------------------------------------------------------------

describe('the stored USD figure', () => {
  it('is TJS divided by the rate, to the cent', () => {
    // 10,940.00 TJS at 10.94 is exactly $1,000.00.
    expect(officeUsdCents(1_094_000, 109_400)).toBe(100_000)
    // 100.00 TJS at 10.94 = $9.1407… → 914 cents.
    expect(officeUsdCents(10_000, 109_400)).toBe(914)
  })

  it('rounds half up, not down and not to even', () => {
    // 1.00 TJS at 2.0000 is 50.000… cents: exact.
    expect(officeUsdCents(100, 20_000)).toBe(50)
    // 0.05 TJS at 10.0000 = 0.5 cent → 1 (half up).
    expect(officeUsdCents(5, 100_000)).toBe(1)
    // 0.04 TJS at 10.0000 = 0.4 cent → 0.
    expect(officeUsdCents(4, 100_000)).toBe(0)
    // 0.15 TJS at 10.0000 = 1.5 cents → 2, not 1 or banker's 2-by-chance.
    expect(officeUsdCents(15, 100_000)).toBe(2)
    expect(officeUsdCents(25, 100_000)).toBe(3)
  })

  it('is money.ts’s rounding, mirrored for a negative', () => {
    expect(minorAtRateToCents(-5, 100_000)).toBe(-1)
    expect(minorAtRateToCents(5, 100_000)).toBe(1)
  })

  it('refuses a rate of zero or below rather than dividing by it', () => {
    expect(() => minorAtRateToCents(100, 0)).toThrow(/Not a rate/)
    expect(() => minorAtRateToCents(100, -1)).toThrow(/Not a rate/)
  })
})

describe('a typed somoni amount', () => {
  it('accepts what a person types, as dirams', () => {
    expect(parseTjs('1,234.56')).toEqual({ ok: true, value: 123_456 })
    expect(parseTjs(' 500 ')).toEqual({ ok: true, value: 50_000 })
    expect(parseTjs('0.5')).toEqual({ ok: true, value: 50 })
    expect(parseTjs('.75')).toEqual({ ok: true, value: 75 })
  })

  it('refuses nothing, zero, a negative and a third decimal — by name', () => {
    expect(parseTjs('')).toEqual({ ok: false, error: 'amountRequired' })
    expect(parseTjs('0')).toEqual({ ok: false, error: 'amountNotPositive' })
    expect(parseTjs('-5')).toEqual({ ok: false, error: 'amountNotPositive' })
    expect(parseTjs('1.234')).toEqual({ ok: false, error: 'amountInvalid' })
    expect(parseTjs('abc')).toEqual({ ok: false, error: 'amountInvalid' })
    expect(parseTjs('.')).toEqual({ ok: false, error: 'amountInvalid' })
  })
})

describe('a typed rate', () => {
  it('takes up to four decimals, in ten-thousandths', () => {
    expect(parseRate('10.94')).toEqual({ ok: true, value: 109_400 })
    expect(parseRate('10.9425')).toEqual({ ok: true, value: 109_425 })
    expect(parseRate('11')).toEqual({ ok: true, value: 110_000 })
  })

  it('must be above zero (the owner’s rule), and not a fifth decimal', () => {
    expect(parseRate('')).toEqual({ ok: false, error: 'rateRequired' })
    expect(parseRate('0')).toEqual({ ok: false, error: 'rateNotPositive' })
    expect(parseRate('0.0000')).toEqual({
      ok: false,
      error: 'rateNotPositive',
    })
    expect(parseRate('-10.94')).toEqual({
      ok: false,
      error: 'rateNotPositive',
    })
    expect(parseRate('10.94251')).toEqual({ ok: false, error: 'rateInvalid' })
  })
})

describe('back to the form and out to a file', () => {
  it('round-trips a rate and an amount', () => {
    expect(rateToInput(109_400)).toBe('10.94')
    expect(rateToInput(109_425)).toBe('10.9425')
    expect(rateToInput(110_000)).toBe('11')
    expect(tjsToInput(123_456)).toBe('1234.56')
    expect(tjsToInput(5)).toBe('0.05')
    expect(parseRate(rateToInput(109_425))).toEqual({
      ok: true,
      value: 109_425,
    })
  })

  it('writes plain numbers into a CSV', () => {
    expect(csvMinor(123_456)).toBe('1234.56')
    expect(csvMinor(-5)).toBe('-0.05')
  })

  it('shows a rate with two to four decimals', () => {
    expect(formatRate(109_400, 'en-US')).toBe('10.94')
    expect(formatRate(109_425, 'en-US')).toBe('10.9425')
  })
})
