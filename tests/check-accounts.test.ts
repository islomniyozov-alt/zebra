import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  CHECK_ACCOUNT_DOMAIN,
  checkAccountEmail,
  isCheckAccount,
} from '@/lib/check-accounts'
import {
  requestPasswordReset,
  resetPassword,
  type ResetDb,
} from '@/lib/password-reset'
import {
  CHECK_ACCOUNT_DOMAIN as SCRIPT_DOMAIN,
  checkAccountFor,
  credentialsFor,
} from '../scripts/check-credentials.mjs'

// ---------------------------------------------------------------------------
// THE CHECK ACCOUNTS (TMS §6.8, v11.65; owner's ruling 2026-12-02).
//
// On 2026-12-02 the dev owner reset a forgotten password; SEED_OWNER_PASSWORD
// still held the old one and every CI sweep failed at the owner's sign-in.
// The checks sign in as dedicated accounts on one domain now, the scripts
// refuse any other address, and Forgot password refuses that domain.
// ---------------------------------------------------------------------------

const read = (path: string) => readFileSync(path, 'utf8')

/** A database that fails the test if anything at all is asked of it. */
const untouchable = new Proxy(
  {},
  {
    get(_target, property) {
      throw new Error(`the database was touched: ${String(property)}`)
    },
  },
) as ResetDb

describe('the check domain', () => {
  it('is one string in the app and in the scripts', () => {
    expect(SCRIPT_DOMAIN).toBe(CHECK_ACCOUNT_DOMAIN)
  })

  it('marks an address by its domain, case and spaces aside', () => {
    expect(isCheckAccount(checkAccountEmail('OWNER'))).toBe(true)
    expect(isCheckAccount('  Check-Admin@CHECKS.zebra.test ')).toBe(true)
    expect(isCheckAccount('islom@gmail.com')).toBe(false)
    expect(isCheckAccount('sweep-admin@zebra.test')).toBe(false)
    // A look-alike that only ends in the right letters is not on the domain.
    expect(isCheckAccount('x@evilchecks.zebra.test')).toBe(false)
  })
})

describe('the scripts sign in as a check account or not at all', () => {
  it('dev credentials are the owner CHECK account, never SEED_OWNER_*', () => {
    const before = { ...process.env }
    try {
      process.env.SEED_OWNER_EMAIL = 'owner@example.com'
      process.env.SEED_OWNER_PASSWORD = 'owner-password'
      delete process.env.SEED_CHECK_OWNER_EMAIL
      delete process.env.SEED_CHECK_OWNER_PASSWORD
      const missing = credentialsFor(
        'https://zebra-dev.tajikcargollc.workers.dev',
      )
      expect(missing.ok).toBe(false)
      expect(missing.reason).toContain('SEED_CHECK_OWNER_EMAIL')

      process.env.SEED_CHECK_OWNER_EMAIL = checkAccountEmail('owner')
      process.env.SEED_CHECK_OWNER_PASSWORD = 'check-password'
      const resolved = credentialsFor('http://localhost:3000')
      expect(resolved).toMatchObject({
        ok: true,
        email: checkAccountEmail('owner'),
        source: 'SEED_CHECK_OWNER_*',
      })
    } finally {
      process.env = before
    }
  })

  it("refuses a person's address under a check name", () => {
    const resolved = checkAccountFor('admin', {
      SEED_CHECK_ADMIN_EMAIL: 'islom@gmail.com',
      SEED_CHECK_ADMIN_PASSWORD: 'p',
    })
    expect(resolved.ok).toBe(false)
    expect(resolved.reason).toMatch(/not a check account/)
  })
})

describe('Forgot password refuses a check account', () => {
  it('before anything is read or written, and says so', async () => {
    const outcome = await requestPasswordReset(
      untouchable,
      checkAccountEmail('owner'),
      { ip: '203.0.113.9' },
    )
    expect(outcome).toEqual({
      token: null,
      rateLimited: false,
      checkAccount: true,
    })
  })

  it('and a link for one is not redeemed', async () => {
    let writes = 0
    const db = {
      passwordResetToken: {
        findUnique: async () => ({
          id: 't1',
          userId: 'u1',
          expiresAt: new Date(Date.now() + 60_000),
          usedAt: null,
          user: { email: checkAccountEmail('admin') },
        }),
        updateMany: async () => {
          writes++
          return { count: 1 }
        },
      },
      user: {
        update: async () => {
          writes++
          return {}
        },
      },
    } as unknown as ResetDb
    const outcome = await resetPassword(db, 'token', 'a-long-new-password')
    expect(outcome).toEqual({ ok: false, reason: 'check_account' })
    expect(writes).toBe(0)
  })

  it('the action answers check_account, and both forms show the sentence', () => {
    const action = read('src/app/(auth)/reset-actions.ts')
    expect(action).toContain(
      "if (outcome.checkAccount) return { status: 'check_account' }",
    )
    expect(action).toContain("? 'auth.reset.checkAccount'")
    const form = read('src/app/(auth)/reset-password/ResetRequestForm.tsx')
    expect(form).toContain("state.status === 'check_account'")
    expect(form).toContain('{labels.checkAccount}')
    expect(read('src/app/(auth)/reset-password/page.tsx')).toContain(
      "checkAccount: t('auth.reset.checkAccount')",
    )
    expect(read('src/app/(auth)/reset-password/[token]/page.tsx')).toContain(
      "'auth.reset.checkAccount': t('auth.reset.checkAccount')",
    )
  })
})

describe('the seed', () => {
  const seed = read('prisma/seed.ts')

  it('seeds a check account for every role, the owner included', () => {
    expect(seed).toMatch(/const SWEEP_ROLES = \[\s*'OWNER',/)
    expect(seed).toContain('process.env[`SEED_CHECK_${role}_EMAIL`]')
  })

  it("refuses an address off the check domain rather than reset a person's password", () => {
    expect(seed).toContain('if (!isCheckAccount(email)) {')
  })
})
