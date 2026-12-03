// ---------------------------------------------------------------------------
// WHICH ACCOUNT A VERIFICATION SCRIPT SIGNS IN AS.
//
// The scripts used to read SEED_OWNER_EMAIL / SEED_OWNER_PASSWORD whatever
// they were pointed at, which was wrong in two directions at once.
//
//   It broke. The owner changed their production password through /account —
//   which is exactly what they were told to do — and the live check started
//   reporting a failure that was its own stale credential.
//
//   It was worse when it worked. A script that signs into PRODUCTION as the
//   owner is a script holding the account that can do everything, on a machine
//   where the password sits in a dotfile beside the dev one.
//
// So production runs use a dedicated Live Check account: an ADMIN created
// through the Users screen, deactivatable from the same screen the moment it
// looks wrong, and holding nothing that is not needed to answer "does this
// deployment work". There is NO fallback to the seed owner. A missing
// PROD_CHECK_PASSWORD stops the run with an explanation rather than quietly
// trying the wrong key in the more important lock.
//
// AND DEV RUNS USE A CHECK ACCOUNT, NEVER THE OWNER (TMS §6.8, v11.65; owner's
// ruling 2026-12-02). The dev branch read SEED_OWNER_* until the owner reset
// a forgotten password on dev and every CI sweep failed at the owner's
// sign-in. It reads SEED_CHECK_OWNER_* now, and refuses any address outside
// the check domain, so a check pointed at a person's account fails before it
// signs in rather than after it has locked them out.
//
// UNKNOWN HOSTS COUNT AS PRODUCTION. A custom domain that nobody added to the
// list below should demand the careful credential, not the convenient one.
// ---------------------------------------------------------------------------

/**
 * The check accounts' domain. The same string as `CHECK_ACCOUNT_DOMAIN` in
 * src/lib/check-accounts.ts — tests/check-accounts.test.ts holds them equal.
 */
export const CHECK_ACCOUNT_DOMAIN = 'checks.zebra.test'

export function isCheckAccount(email) {
  return String(email ?? '')
    .trim()
    .toLowerCase()
    .endsWith(`@${CHECK_ACCOUNT_DOMAIN}`)
}

/**
 * A role's dev check account, from `SEED_CHECK_<ROLE>_EMAIL` /
 * `SEED_CHECK_<ROLE>_PASSWORD`, or an explanation of what is wrong — missing,
 * or an address that is not a check account's. Never throws.
 *
 * @param {string} role
 * @param {Record<string, string | undefined>} [env]
 */
export function checkAccountFor(role, env = process.env) {
  const name = `SEED_CHECK_${String(role).toUpperCase()}`
  const email = env[`${name}_EMAIL`]
  const password = env[`${name}_PASSWORD`]
  if (!email || !password) {
    return {
      ok: false,
      target: 'dev',
      reason: `${name}_EMAIL / ${name}_PASSWORD are not set. They are the dev check account's, from .env or the repository's secrets.`,
    }
  }
  if (!isCheckAccount(email)) {
    return {
      ok: false,
      target: 'dev',
      reason: `${name}_EMAIL is not a check account (@${CHECK_ACCOUNT_DOMAIN}). A check never signs in as a person (TMS §6.8).`,
    }
  }
  return { ok: true, target: 'dev', email, password, source: `${name}_*` }
}

/** Hosts known to be the development worker. Everything else is production. */
const DEV_HOSTS = new Set([
  'zebra-dev.tajikcargollc.workers.dev',
  'localhost',
  '127.0.0.1',
])

export function isProduction(baseUrl) {
  try {
    return !DEV_HOSTS.has(new URL(baseUrl).hostname)
  } catch {
    // An unparseable base is not a reason to reach for the owner's password.
    return true
  }
}

/**
 * The credentials to use against `baseUrl`, or an explanation of what is
 * missing. Never throws — the caller decides how to report it.
 */
export function credentialsFor(baseUrl) {
  if (!isProduction(baseUrl)) return checkAccountFor('owner')

  const email = process.env.PROD_CHECK_EMAIL
  const password = process.env.PROD_CHECK_PASSWORD
  if (!email || !password) {
    return {
      ok: false,
      target: 'production',
      reason:
        'PROD_CHECK_EMAIL / PROD_CHECK_PASSWORD are not set.\n' +
        '  Production runs use a dedicated Live Check account — an ADMIN created\n' +
        '  through Admin -> Users, deactivatable from the same screen.\n' +
        '  SEED_OWNER_* is deliberately NOT used here: it is the owner account,\n' +
        '  and on production its password is not the one in .env anyway.',
    }
  }
  return {
    ok: true,
    target: 'production',
    email,
    password,
    source: 'PROD_CHECK_*',
  }
}

/** Resolve or exit, for scripts that cannot do anything useful without a session. */
export function requireCredentials(baseUrl) {
  const resolved = credentialsFor(baseUrl)
  if (!resolved.ok) {
    console.error(`Cannot sign in against ${baseUrl}:\n  ${resolved.reason}`)
    process.exit(1)
  }
  return resolved
}
