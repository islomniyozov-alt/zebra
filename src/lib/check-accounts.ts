import { normalizeEmail } from './auth'

// ---------------------------------------------------------------------------
// THE CHECK ACCOUNTS (TMS §6.8, v11.65; owner's ruling 2026-12-02).
//
// The sweep, CI and the shell and tracker checks sign in to dev as dedicated
// accounts, one per role, never as the owner or any account a person uses. On
// 2026-12-02 the dev owner reset a forgotten password, `SEED_OWNER_PASSWORD`
// still held the old one, and every CI sweep failed at the owner's sign-in.
//
// THE DOMAIN IS THE MARK. An address on it is a check account; nothing else
// is. `.test` is reserved (RFC 2606), so no mail is ever delivered to one —
// and Forgot password refuses it outright (`password-reset.ts`), because a
// check's password is the seed's to set, not a person's to reset.
//
// The same domain is written in `scripts/check-credentials.mjs`, which the
// node scripts import; `tests/check-accounts.test.ts` holds the two equal.
// ---------------------------------------------------------------------------

export const CHECK_ACCOUNT_DOMAIN = 'checks.zebra.test'

/** True when the address is a check account's — decided by its domain. */
export function isCheckAccount(email: string): boolean {
  return normalizeEmail(email).endsWith(`@${CHECK_ACCOUNT_DOMAIN}`)
}

/** The address a role's check account signs in with. */
export function checkAccountEmail(role: string): string {
  return `check-${role.toLowerCase()}@${CHECK_ACCOUNT_DOMAIN}`
}
