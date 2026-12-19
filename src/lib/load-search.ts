import type { Prisma } from '@/generated/prisma/client'
import { normalizeTypedDate } from './typed-date'
import { finalDeliveryBetween, firstPickupBetween } from './load-views'

// ---------------------------------------------------------------------------
// THE ALL LOADS SEARCH (TMS §7.4 v11.74, owner's brief 2026-12-19).
//
// One box. What a dispatcher or an accountant types is split on spaces, and
// EVERY word must match the load (AND). A word matches when any of these
// contains it, case aside: the load number, the reference (trip / PRO), PO,
// BOL, the customer, the authority, either driver's first or last name — so a
// name matches in either order — the truck's and trailer's unit, any stop's
// name, city or PU/DEL number, its saved location's name or facility code,
// and the number of a live invoice the load is on.
//
// A word WRITTEN AS MONEY — a comma, a decimal point or a leading `$` — also
// matches the amounts: the rate (linehaul), the total, and the total or open
// balance of a live invoice the load is on. With cents it is that amount;
// without, the whole dollar (`1,791` is $1,791.00 to $1,791.99). A bare
// number is a number like a load number, not an amount: `1791` would
// otherwise put every $1,791 load under a search for load 1791.
//
// A word WRITTEN AS A DATE WITH SLASHES — `11/21`, `11/21/2026` — or as ISO
// also matches the pickup date (first pickup) or the delivery date (final
// delivery), the days the columns print. No year is this year. Dots and bare
// digits are not dates here: `11.21` is money and `1121` is a number.
//
// CONTAINS, NOT EQUALS, AND THE DISTINCTION IS DELIBERATE. Exact matching is
// the rule for JOINING a trip to a load — `planTripWrite` refuses to guess
// that "T-115HXB4HH" and "115HXB4HH" are one reference, because guessing there
// attaches freight to the wrong load. Searching is the opposite problem: a
// dispatcher types what is printed in front of them, and a human reads the
// answer.
//
// THIS FILE OWNS THE RULES. `parseLoadSearch` reads the words once;
// `loadSearchWhere` spells them for Prisma (the export, Accounting's billing
// tabs) and `loadSearchSql` in `load-list-counts.ts` spells them in SQL (the
// page's rows and every count). `tests/integration/load-search.test.ts`
// holds the two spellings to the same loads, field by field.
// ---------------------------------------------------------------------------

/** Words beyond this are ignored: a pasted paragraph is not a search. */
export const MAX_SEARCH_WORDS = 8

/** The largest dollar figure an `Int` cents column can hold. */
const MAX_DOLLARS = 21_474_835

export interface SearchWord {
  /** The word as typed, matched as a substring. */
  text: string
  /** The amount range in cents, when the word is written as money. */
  cents: { min: number; max: number } | null
  /** The day (`YYYY-MM-DD`), when the word is written as a date. */
  date: string | null
}

const MONEY = /^\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$|^\$?\.(\d{1,2})$/
const SLASHED = /^\d{1,2}\/\d{1,2}(?:\/(?:\d{2}|\d{4}))?$/
const ISO = /^\d{4}-\d{2}-\d{2}$/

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

/** The search box's text, read once into words. Empty means no search. */
export function parseLoadSearch(term: string, today: string): SearchWord[] {
  return term
    .trim()
    .split(/\s+/)
    .filter((word) => word !== '')
    .slice(0, MAX_SEARCH_WORDS)
    .map((text) => ({
      text,
      cents: searchCents(text),
      date: searchDate(text, today),
    }))
}

/** The day context a date word needs: the authorities' zones and today. */
export interface SearchContext {
  zones: readonly string[]
  today: string
}

/** One word, for Prisma. */
function wordWhere(
  word: SearchWord,
  ctx: SearchContext,
): Prisma.LoadWhereInput {
  const text = { contains: word.text, mode: 'insensitive' } as const
  const person = { OR: [{ firstName: text }, { lastName: text }] }
  const either: Prisma.LoadWhereInput[] = [
    { loadNumber: text },
    { referenceNumber: text },
    { poNumber: text },
    { bolNumber: text },
    { customer: { name: text } },
    { company: { name: text } },
    { driver: person },
    { coDriver: person },
    { truck: { unitNumber: text } },
    { trailer: { unitNumber: text } },
    {
      stops: {
        some: {
          OR: [
            { name: text },
            { city: text },
            { referenceNumber: text },
            { location: { OR: [{ name: text }, { facilityCode: text }] } },
          ],
        },
      },
    },
    {
      invoiceLines: {
        some: { invoice: { deletedAt: null, invoiceNumber: text } },
      },
    },
  ]
  if (word.cents) {
    const range = { gte: word.cents.min, lte: word.cents.max }
    either.push(
      { linehaulCents: range },
      { totalRevenueCents: range },
      {
        invoiceLines: {
          some: {
            invoice: {
              deletedAt: null,
              OR: [{ totalCents: range }, { balanceCents: range }],
            },
          },
        },
      },
    )
  }
  if (word.date) {
    either.push(
      firstPickupBetween(ctx.zones, word.date, word.date),
      finalDeliveryBetween(ctx.zones, word.date, word.date),
    )
  }
  return { OR: either }
}

/**
 * The search as a Prisma `where`. `{}` when there is nothing to search, which
 * is what "not filtering" has to look like where the caller spreads it.
 */
export function loadSearchWhere(
  term: string,
  ctx: SearchContext,
): Prisma.LoadWhereInput {
  const words = parseLoadSearch(term, ctx.today)
  if (words.length === 0) return {}
  return { AND: words.map((word) => wordWhere(word, ctx)) }
}
