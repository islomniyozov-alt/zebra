import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// ---------------------------------------------------------------------------
// THE CASH BOOK IS FIVE THINGS (TMS §6.12 v11.79; DUSHANBE-OFFICE-BRIEF.md §9
// H1, H2, H4, H5), read from the source that renders it: the tabs, the search
// bar, the totals, "Add record" and the ledger — with Date, Type, Employee and
// Category behind ONE Filters button, and no control that manages an
// employee or a category.
// ---------------------------------------------------------------------------

const OFFICE = join(process.cwd(), 'src', 'app', '(app)', 'office')
const tab = readFileSync(join(OFFICE, 'CashBookTab.tsx'), 'utf8')
const filters = readFileSync(join(OFFICE, 'CashBookFilters.tsx'), 'utf8')

/** The JSX the tab returns, without its imports and comments. */
const rendered = tab.slice(tab.indexOf('  return (\n    <>'))

describe('the Cash book page (§9 H1)', () => {
  it('renders no chip row and no date-range row of its own', () => {
    expect(tab).not.toMatch(/<FilterBar\b/)
    expect(tab).not.toMatch(/<DateRangeFilter\b/)
  })

  it('renders the five things and the one Filters button, in order', () => {
    const order = [
      '<PageHeader',
      '<OfficeTabs',
      '<ListSearch',
      'data-cash-total',
      '<CashBookFilters',
      '<Table',
    ].map((mark) => rendered.indexOf(mark))
    for (const at of order) expect(at).toBeGreaterThan(-1)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(rendered.match(/<CashBookFilters\b/g)).toHaveLength(1)
    expect(rendered).toContain("t('office.add.record')")
  })

  it('keeps every filter in the popover, on the parameters cashBookList reads', () => {
    expect(filters).toMatch(/<Popover\b/)
    for (const param of ['type', 'staff', 'category'])
      expect(filters).toContain(`'${param}'`)
    expect(filters).toContain("params.get('from')")
    expect(filters).toContain("params.get('to')")
  })
})

describe('no employee or category control on the Cash book (§9 H4, H5)', () => {
  const managing = [
    'EmployeeForm',
    'saveEmployeeAction',
    'setEmployeeActiveAction',
    'office.add.employee',
    'CategoryRow',
    'CategoryAddForm',
    'addCategoryAction',
    'renameCategoryAction',
    'setCategoryHiddenAction',
  ]
  for (const name of managing)
    it(`never names ${name}`, () => {
      expect(tab).not.toContain(name)
      expect(filters).not.toContain(name)
    })
})
