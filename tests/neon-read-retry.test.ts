import { describe, expect, it } from 'vitest'
import {
  describeError,
  isDroppedNeonSocket,
  readChunked,
  readRetrying,
} from '../scripts/neon-read-retry'

/** The shape the importer died on: an ErrorEvent whose `.error` is an empty TypeError. */
class ErrorEvent extends Event {
  error: unknown
  message = ''
  constructor(error: unknown) {
    super('error')
    this.error = error
  }
}
const bareDrop = () => new ErrorEvent(new TypeError(''))

describe('describeError', () => {
  it('says what a bare ErrorEvent is, instead of [object ErrorEvent]', () => {
    expect(describeError(bareDrop())).toBe('ErrorEvent type=error ← TypeError')
  })

  it('walks Prisma-style causes and keeps codes and messages', () => {
    const inner = Object.assign(new Error('read ECONNRESET'), {
      code: 'ECONNRESET',
    })
    expect(describeError(new Error('query failed', { cause: inner }))).toBe(
      'Error query failed ← Error code=ECONNRESET read ECONNRESET',
    )
  })

  it('survives a cycle', () => {
    const e = new Error('loop') as Error & { cause?: unknown }
    e.cause = e
    expect(describeError(e)).toBe('Error loop')
  })
})

describe('isDroppedNeonSocket', () => {
  it('claims the bare ErrorEvent and refuses an ordinary failure', () => {
    expect(isDroppedNeonSocket(bareDrop())).toBe(true)
    expect(
      isDroppedNeonSocket(new Error('Unique constraint failed on the fields')),
    ).toBe(false)
  })
})

describe('readRetrying', () => {
  it('retries a dropped socket and prints the real error each time', async () => {
    const warned: string[] = []
    let calls = 0
    const value = await readRetrying(
      'existing batches',
      async () => {
        calls += 1
        if (calls < 3) throw bareDrop()
        return 'rows'
      },
      { warn: (line: string) => warned.push(line) },
    )
    expect(value).toBe('rows')
    expect(calls).toBe(3)
    expect(warned).toEqual([
      '  [retry] existing batches: socket dropped on attempt 1 of 3 (ErrorEvent type=error ← TypeError); reconnecting',
      '  [retry] existing batches: socket dropped on attempt 2 of 3 (ErrorEvent type=error ← TypeError); reconnecting',
    ])
  })

  it('stops at three attempts and names the label and the cause', async () => {
    let calls = 0
    await expect(
      readRetrying(
        'live batches',
        async () => {
          calls += 1
          throw bareDrop()
        },
        { warn: () => {} },
      ),
    ).rejects.toThrow(
      'live batches: the Neon socket dropped 3 times; last: ErrorEvent type=error ← TypeError',
    )
    expect(calls).toBe(3)
  })

  it('never retries what is not a dropped socket', async () => {
    let calls = 0
    await expect(
      readRetrying('drivers', async () => {
        calls += 1
        throw new Error('permission denied for table Driver')
      }),
    ).rejects.toThrow('permission denied for table Driver')
    expect(calls).toBe(1)
  })
})

describe('readChunked', () => {
  it('reads every key in slices of the size given, one after another', async () => {
    const keys = Array.from({ length: 60 }, (_, i) => `PS-${i}`)
    const slices: string[][] = []
    let inFlight = 0
    let most = 0
    const rows = await readChunked(
      'existing statements',
      keys,
      25,
      async (slice) => {
        inFlight += 1
        most = Math.max(most, inFlight)
        await new Promise((r) => setTimeout(r, 1))
        slices.push(slice)
        inFlight -= 1
        return slice.map((k) => ({ k }))
      },
    )
    expect(slices.map((s) => s.length)).toEqual([25, 25, 10])
    expect(rows.map((r) => r.k)).toEqual(keys)
    expect(most).toBe(1)
  })
})
