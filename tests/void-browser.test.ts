import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash, randomBytes } from 'node:crypto'
import { chromium, type Browser, type Page } from 'playwright'
import { retryingClient } from './retrying-client'
import type { PrismaClient } from '@/generated/prisma/client'

// ---------------------------------------------------------------------------
// BULK VOID, CLICKED THROUGH IN A BROWSER (TMS §6.7 v11.80; owner's bug
// report 2026-12-21 on dev 8896e6d).
//
// TWO BUGS NO SERVER TEST COULD SEE, because both lived in what the browser
// posted. (a) React reset the form after the preview, unticking every box
// while the bar still said "100 selected", so Confirm posted no ids: "Nothing
// is selected." (b) The Confirm button's `name=voidStep value=confirm` never
// reached the FormData, so every Confirm was read as another preview — 200 in
// two seconds, the dialog redrawn, nothing voided. So this clicks the real
// page in a real browser and asserts the NUMBER ON THE TAB drops.
//
// RUNS AGAINST A SERVER YOU NAME: `ZEBRA_BROWSER_BASE` (a local `next dev`
// or the dev worker) and `DIRECT_DATABASE_URL` for that server's database.
// Skipped without the base. It seeds an organization of its own — 105
// uncrewed loads and one invoiced — mints an Owner session for it, and drops
// the organization at the end, so nobody's freight is touched.
// ---------------------------------------------------------------------------

const BASE = process.env.ZEBRA_BROWSER_BASE ?? ''
const LIVE = 105

describe.skipIf(BASE === '')('bulk Void in a browser, as an Owner', () => {
  let owner: PrismaClient
  let browser: Browser
  let page: Page
  let organizationId = ''
  let userId = ''
  let invoicedNumber = ''
  const nonce = Math.random().toString(36).slice(2, 8)

  /** The current tab's count, as the page prints it. */
  const tabCount = async () =>
    Number(
      await page
        .locator('[data-page-tabs] a[aria-current="page"] span')
        .innerText(),
    )

  const open = async (path: string) => {
    await page.goto(`${BASE}${path}`)
    await page.waitForSelector('table')
  }

  /** Tick every offered box on the page, through the browser. */
  const tickAll = async () => {
    const boxes = page.locator('input[name="load"]')
    const n = await boxes.count()
    for (let i = 0; i < n; i++) await boxes.nth(i).check()
    return n
  }

  /** Void (or Undo) → the dialog → Confirm, and wait for the result line. */
  const confirmThrough = async (expectBody: RegExp) => {
    await page.click('[data-void-button]')
    const dialog = page.locator('dialog[open]')
    await dialog.waitFor()
    await expect.poll(() => dialog.innerText()).toMatch(expectBody)
    await page.click('[data-void-confirm]')
    await page.locator('[data-void-result]').waitFor()
    return page.locator('[data-void-result]').innerText()
  }

  beforeAll(async () => {
    owner = retryingClient(process.env.DIRECT_DATABASE_URL!)
    organizationId = (
      await owner.organization.create({
        data: { name: `Void browser ${nonce}`, slug: `void-browser-${nonce}` },
      })
    ).id
    const companyId = (
      await owner.company.create({
        data: {
          organizationId,
          name: `VB ${nonce}`,
          addressLine1: '1 Dock St',
          city: 'Dayton',
          state: 'OH',
          postalCode: '45426',
        },
      })
    ).id
    const customerId = (
      await owner.customer.create({
        data: { organizationId, name: `VB broker ${nonce}` },
      })
    ).id
    userId = (
      await owner.user.create({
        data: { email: `void-browser-${nonce}@example.test`, name: 'VB Owner' },
      })
    ).id
    await owner.membership.create({
      data: { userId, organizationId, role: 'OWNER' },
    })
    const now = Date.now()
    await owner.load.createMany({
      data: Array.from({ length: LIVE }, (_, i) => ({
        organizationId,
        companyId,
        customerId,
        loadNumber: `VB${nonce}-${String(i).padStart(3, '0')}`,
        operationalStatus: 'BOOKED' as const,
        linehaulCents: 100_000,
        totalRevenueCents: 100_000,
        bookedAt: new Date(now - i * 60_000),
      })),
    })
    // THE ONE THAT STAYS: invoiced, and the oldest, so it is never among the
    // first page's ticks in the three-row case.
    invoicedNumber = `VB${nonce}-INV`
    const invoiced = await owner.load.create({
      data: {
        organizationId,
        companyId,
        customerId,
        loadNumber: invoicedNumber,
        operationalStatus: 'BOOKED',
        linehaulCents: 100_000,
        totalRevenueCents: 100_000,
        bookedAt: new Date(now - 365 * 86_400_000),
      },
    })
    const invoice = await owner.invoice.create({
      data: {
        organizationId,
        companyId,
        customerId,
        invoiceNumber: `VB-INV-${nonce}`,
        totalCents: 100_000,
        balanceCents: 100_000,
      },
    })
    await owner.invoiceLine.create({
      data: {
        invoiceId: invoice.id,
        organizationId,
        loadId: invoiced.id,
        description: 'Linehaul',
        unitCents: 100_000,
        amountCents: 100_000,
      },
    })

    const token = randomBytes(32).toString('hex')
    await owner.session.create({
      data: {
        userId,
        tokenHash: createHash('sha256').update(token).digest('hex'),
        activeOrganizationId: organizationId,
        role: 'OWNER',
        companyScopes: [],
        expiresAt: new Date(Date.now() + 3_600_000),
        userAgent: 'void-browser.test',
      },
    })

    browser = await chromium.launch(
      process.env.SHOT_CHROME
        ? { executablePath: process.env.SHOT_CHROME }
        : {},
    )
    const context = await browser.newContext()
    await context.addCookies([
      { name: 'zebra_session', value: token, url: BASE },
    ])
    page = await context.newPage()
    page.setDefaultTimeout(90_000)
  }, 240_000)

  afterAll(async () => {
    await browser?.close().catch(() => undefined)
    await owner?.organization
      .delete({ where: { id: organizationId } })
      .catch(() => undefined)
    await owner?.user.delete({ where: { id: userId } }).catch(() => undefined)
    await owner?.$disconnect().catch(() => undefined)
  })

  it('three ticked rows: the dialog confirms, the tab drops by three, and the bar clears', async () => {
    await open('/loads?tab=needsCrew')
    expect(await tabCount()).toBe(LIVE + 1)

    const boxes = page.locator('input[name="load"]')
    for (let i = 0; i < 3; i++) await boxes.nth(i).check()
    await expect
      .poll(() => page.locator('[data-needs-crew-bar]').innerText())
      .toContain('3 selected')

    const result = await confirmThrough(/Void 3 loads/)
    expect(result).toContain('3 loads voided')
    await expect.poll(tabCount).toBe(LIVE + 1 - 3)
    // THE BAR DOES NOT KEEP A COUNT OVER UNTICKED BOXES (bug a).
    expect(await page.locator('input[name="load"]:checked').count()).toBe(0)
    expect(await page.locator('[data-needs-crew-bar]').innerText()).not.toMatch(
      /\d+ selected/,
    )
  }, 240_000)

  it('select all in the view: the invoiced load stays, by name, and every other one is voided', async () => {
    await open('/loads?tab=needsCrew')
    const left = LIVE + 1 - 3
    expect(await tabCount()).toBe(left)

    expect(await tickAll()).toBe(100)
    await page.click('[data-void-select-all]')
    const result = await confirmThrough(
      new RegExp(`Void ${left - 1} loads[\\s\\S]*${invoicedNumber}: invoiced`),
    )
    expect(result).toContain(`${left - 1} loads voided`)
    await expect.poll(tabCount).toBe(1)
  }, 240_000)

  it('the voided list takes them all back with Undo, and the tab returns to its count', async () => {
    await open('/loads?voided=1')
    expect(await tickAll()).toBe(100)
    await page.click('[data-void-select-all]')
    const result = await confirmThrough(new RegExp(`Restore ${LIVE} loads`))
    expect(result).toContain(`${LIVE} loads restored`)

    await open('/loads?tab=needsCrew')
    expect(await tabCount()).toBe(LIVE + 1)
  }, 240_000)
})
