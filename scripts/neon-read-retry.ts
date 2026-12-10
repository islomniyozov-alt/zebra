// ---------------------------------------------------------------------------
// A DROPPED NEON WEBSOCKET, SAID IN WORDS AND RETRIED — for the one-shot
// scripts that read a lot from a laptop (owner's instruction 2026-12-10).
//
// From Islom's PC the production preview of the payroll importer got through
// AUTHORITIES, PAYEES and SKIPPED and then died at ~25 s on a bare
// `ErrorEvent { type: 'error' }` — no message, no code, nothing to act on.
// Reproduced on dev from the same machine: the read that died was the first
// one carrying ~3,000 settlement numbers in one `IN (…)`. MEASURED, one fresh
// connection per size, `select length($1)` on dev: a 1,200-byte parameter
// answered in ~0.8 s, and 1,300, 1,400, 1,500, 2,000 and 4,000 bytes each
// died at ~15.6 s on the same bare ErrorEvent, while small queries on four
// connections in a row all answered. Pings to 1.1.1.1 carry 1,472 bytes with
// DF set, so the black hole is past the local link, on the way to us-east-2:
// a full-size TCP segment never arrives. That is also why the post-quantum
// ClientHello (also over one segment) never got an answer.
//
// So scripts read in SMALL CHUNKS, one after another — a retry cannot carry a
// frame the path drops, only a smaller frame can — and a read whose socket
// still drops is retried on a fresh connection up to `attempts` times in all,
// each retry printed with the real error. Reads only: a write that dies
// mid-transaction is rolled back by Postgres and is the caller's to re-run,
// never a loop's. A WRITE CARRYING HUNDREDS OF ROWS CANNOT FIT UNDER THAT
// PATH AT ALL; on such a network it is run from elsewhere or after the
// interface MTU is lowered, not retried.
//
// The application keeps `withSocketRetry` (src/lib/socket-retry.ts): one
// retry, inside a request. This is the script-side rule, not a second home
// for that one — it is never imported by src/.
// ---------------------------------------------------------------------------
import { isDroppedSocket } from '@/lib/socket-retry'

/**
 * Whatever an error says, walked through `cause` and `error` — an
 * `ErrorEvent` carries its real failure in `.error` and `.message`, and
 * Prisma wraps the driver's error in `cause`. Never `[object ErrorEvent]`.
 */
export function describeError(error: unknown): string {
  const parts: string[] = []
  const seen = new Set<unknown>()
  let current: unknown = error
  while (current !== null && current !== undefined && !seen.has(current)) {
    seen.add(current)
    if (typeof current !== 'object') {
      parts.push(String(current))
      break
    }
    const o = current as Record<string, unknown>
    const name =
      (typeof o.name === 'string' && o.name) ||
      current.constructor?.name ||
      'Object'
    const bits = [name]
    if (typeof o.type === 'string' && name.endsWith('Event'))
      bits.push(`type=${o.type}`)
    if (typeof o.code === 'string' || typeof o.code === 'number')
      bits.push(`code=${o.code}`)
    if (typeof o.message === 'string' && o.message) bits.push(o.message)
    parts.push(bits.join(' '))
    current = o.error ?? o.cause
  }
  return parts.join(' ← ') || 'unknown error'
}

/** A dropped Neon socket in any of the shapes it arrives in. */
export function isDroppedNeonSocket(error: unknown): boolean {
  if (isDroppedSocket(error)) return true
  const text = describeError(error)
  return /\bErrorEvent\b|\bCloseEvent\b|WebSocket|ECONNRESET|socket hang up|Connection terminated/i.test(
    text,
  )
}

/**
 * Run a READ; on a dropped socket run it again, up to `attempts` in all,
 * printing each drop. Anything else rethrows at once. The last drop leaves
 * as an Error that names the label, the attempts and the real cause.
 */
export async function readRetrying<T>(
  label: string,
  read: () => Promise<T>,
  { attempts = 3, warn = console.warn } = {},
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await read()
    } catch (error) {
      if (!isDroppedNeonSocket(error)) throw error
      if (attempt >= attempts) {
        throw new Error(
          `${label}: the Neon socket dropped ${attempts} times; last: ${describeError(error)}`,
          { cause: error },
        )
      }
      warn(
        `  [retry] ${label}: socket dropped on attempt ${attempt} of ${attempts} (${describeError(error)}); reconnecting`,
      )
    }
  }
}

/** `keys` in slices of `size`, read one slice after another — never in parallel. */
export async function readChunked<K, T>(
  label: string,
  keys: readonly K[],
  size: number,
  read: (slice: K[]) => Promise<T[]>,
  options?: Parameters<typeof readRetrying>[2],
): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < keys.length; i += size) {
    const slice = keys.slice(i, i + size)
    out.push(
      ...(await readRetrying(
        `${label} ${i + 1}–${i + slice.length} of ${keys.length}`,
        () => read(slice),
        options,
      )),
    )
  }
  return out
}
