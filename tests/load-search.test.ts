import { describe, expect, it } from 'vitest'
import { loadSearchWhere, parseLoadSearch } from '@/lib/load-search'
import {
  MAX_SEARCH_WORDS,
  rowMatches,
  searchCents,
  searchDate,
} from '@/lib/search-words'

// ---------------------------------------------------------------------------
// HOW A SEARCH IS READ (TMS §7.4 v11.74). What the words then match is held
// against Postgres in tests/integration/load-search.test.ts, both spellings.
// ---------------------------------------------------------------------------

const TODAY = '2026-12-19'

describe('a word written as money', () => {
  it.each([
    ['1791.42', 179_142, 179_142],
    ['$1791.42', 179_142, 179_142],
    ['1,791.42', 179_142, 179_142],
    ['1791.4', 179_140, 179_140],
    ['1,791', 179_100, 179_199],
    ['$1791', 179_100, 179_199],
    ['12,345,678', 1_234_567_800, 1_234_567_899],
    ['$.50', 50, 50],
  ])('%s is %i to %i cents', (word, min, max) => {
    expect(searchCents(word)).toEqual({ min, max })
  })

  it.each([
    ['1791', 'a bare number is a number, not an amount'],
    ['1791.423', 'three decimals'],
    ['17,91', 'a comma in the wrong place'],
    ['1,7910', 'four digits after a comma'],
    ['T-1791.42', 'letters'],
    ['99,999,999', 'more than an Int of cents can hold'],
    ['11/21', 'a date'],
  ])('%s is not money (%s)', (word) => {
    expect(searchCents(word)).toBeNull()
  })
})

describe('a word written as a date', () => {
  it.each([
    ['11/21', '2026-11-21'],
    ['11/21/2026', '2026-11-21'],
    ['11/21/26', '2026-11-21'],
    ['1/5/2027', '2027-01-05'],
    ['2026-11-21', '2026-11-21'],
  ])('%s is %s', (word, day) => {
    expect(searchDate(word, TODAY)).toBe(day)
  })

  it.each([
    ['11.21', 'dots are money'],
    ['1121', 'bare digits are a number'],
    ['13/45', 'no such day'],
    ['2/30/2026', 'no such day'],
    ['11/21/2026/1', 'too many parts'],
  ])('%s is not a date (%s)', (word) => {
    expect(searchDate(word, TODAY)).toBeNull()
  })
})

describe('the box, read into words', () => {
  it('splits on any space, and every word is kept as typed', () => {
    expect(
      parseLoadSearch('  Nazarov   Dilshod\t1,791  11/21 ', TODAY),
    ).toEqual([
      { text: 'Nazarov', cents: null, date: null },
      { text: 'Dilshod', cents: null, date: null },
      { text: '1,791', cents: { min: 179_100, max: 179_199 }, date: null },
      { text: '11/21', cents: null, date: '2026-11-21' },
    ])
  })

  it('is no search at all when empty', () => {
    expect(parseLoadSearch('   ', TODAY)).toEqual([])
    expect(loadSearchWhere('  ', { zones: [], today: TODAY })).toEqual({})
  })

  it(`reads at most ${MAX_SEARCH_WORDS} words`, () => {
    const many = Array.from({ length: 20 }, (_, i) => `w${i}`).join(' ')
    expect(parseLoadSearch(many, TODAY)).toHaveLength(MAX_SEARCH_WORDS)
  })

  it('every word must match: one AND element per word', () => {
    const where = loadSearchWhere('Kestrel Memphis 1,791', {
      zones: [],
      today: TODAY,
    })
    expect((where.AND as unknown[]).length).toBe(3)
  })
})

describe('an in-memory list row (applyList, every grid)', () => {
  const words = (term: string) => term.split(' ')
  it('every word must be in the text, case aside', () => {
    expect(rowMatches(words('inv-7 kestrel'), 'INV-7731 Kestrel Freight')).toBe(
      true,
    )
    expect(rowMatches(words('inv-7 osprey'), 'INV-7731 Kestrel Freight')).toBe(
      false,
    )
  })
  it('a money word also matches an amount, to the cent or the dollar', () => {
    expect(rowMatches(['1791.42'], 'INV-1', [179_142])).toBe(true)
    expect(rowMatches(['1,791'], 'INV-1', [null, 179_199])).toBe(true)
    expect(rowMatches(['1791.43'], 'INV-1', [179_142])).toBe(false)
    expect(rowMatches(['1,792'], 'INV-1', [179_199])).toBe(false)
  })
  it('a bare number is text only', () => {
    expect(rowMatches(['1791'], 'INV-1', [179_100])).toBe(false)
    expect(rowMatches(['1791'], 'INV-1791', [])).toBe(true)
  })
})
