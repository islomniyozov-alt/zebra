import { normalizeTypedDate } from './typed-date'

// ---------------------------------------------------------------------------
// HOW A SEARCH BOX IS READ, ON EVERY LIST (TMS §7.4 v11.75).
//
// What is typed is split on spaces and EVERY word must match the row (AND).
// A word written as money — a comma, a decimal point or a leading `$` — is
// also an amount: with cents that amount exactly (`1791.42`), without it the
// whole dollar (`1,791` is $1,791.00 to $1,791.99). A bare number (`1791`) is
// a number, like a load or invoice number, and not an amount. A word written
// with slashes (`11/21`, `11/21/2026`) or as ISO is also a day; dots and bare
// digits are not dates (`11.21` is money, `1121` a number).
//
// The All Loads search spells these words against the database
// (`load-search.ts`); every in-memory list reads them through `rowMatches`,
// which `applyList` calls. One reading of a word, wherever the box is.
// ---------------------------------------------------------------------------

/** Words beyond this are ignored: a pasted paragraph is not a search. */
export const MAX_SEARCH_WORDS = 8

/** The largest dollar figure an `Int` cents column can hold. */
const MAX_DOLLARS = 21_474_835

const MONEY = /^\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$|^\$?\.(\d{1,2})$/
const SLASHED = /^\d{1,2}\/\d{1,2}(?:\/(?:\d{2}|\d{4}))?$/
const ISO = /^\d{4}-\d{2}-\d{2}$/

/** The box's text as words. Empty means no search. */
export function searchWords(term: string | null | undefined): string[] {
  return (term ?? '')
    .trim()
    .split(/\s+/)
    .filter((word) => word !== '')
    .slice(0, MAX_SEARCH_WORDS)
}

/** A word as money, or null. Exact digits; nothing is rounded. */
export function searchCents(word: string): { min: number; max: number } | null {
  const match = MONEY.exec(word)
  if (!match) return null
  const written =
    word.startsWith('$') || word.includes(',') || word.includes('.')
  if (!written) return null
  const dollarsText = (match[1] ?? '0').replace(/,/g, '')
  if (dollarsText.length > 8) return null
  const dollars = Number(dollarsText)
  if (dollars > MAX_DOLLARS) return null
  const fraction = match[2] ?? match[3]
  if (fraction === undefined) {
    return { min: dollars * 100, max: dollars * 100 + 99 }
  }
  const cents = dollars * 100 + Number(fraction.padEnd(2, '0'))
  return { min: cents, max: cents }
}

/** A word as a day, or null. `today` is `YYYY-MM-DD`, for the missing year. */
export function searchDate(word: string, today: string): string | null {
  if (!SLASHED.test(word) && !ISO.test(word)) return null
  return normalizeTypedDate(word, new Date(`${today}T12:00:00.000Z`))
}

/**
 * THE in-memory search predicate: every word is in `text` (case aside) or, as
 * money, within one of `amounts` (cents).
 */
export function rowMatches(
  words: readonly string[],
  text: string,
  amounts: readonly (number | null)[] = [],
): boolean {
  const haystack = text.toLowerCase()
  return words.every((word) => {
    if (haystack.includes(word.toLowerCase())) return true
    const cents = searchCents(word)
    return (
      cents !== null &&
      amounts.some(
        (amount) =>
          amount !== null && amount >= cents.min && amount <= cents.max,
      )
    )
  })
}
