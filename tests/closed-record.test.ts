import { describe, expect, it } from 'vitest'
import {
  CLOSED_BILLING,
  POSTED_STATEMENTS,
  closedMissingCrewWhere,
  closedRecordWhere,
} from '@/lib/closed-record'
import { needsCrewWhere } from '@/lib/load-tabs'
import { unassignedFinishedWhere } from '@/lib/load-views'
import { readLoadListParams } from '@/lib/load-list'
import { voidRefusal, type VoidFacts } from '@/lib/load-void'

// ---------------------------------------------------------------------------
// CLOSED RECORDS (TMS §6.7 v11.83). The database half is in
// `tests/integration/closed-record.test.ts`; this holds the shapes.
// ---------------------------------------------------------------------------

describe('a closed record', () => {
  it('Needs crew and "Finished with no driver" both leave it out', () => {
    expect(needsCrewWhere().NOT).toEqual(closedRecordWhere())
    expect(unassignedFinishedWhere().NOT).toEqual(closedRecordWhere())
  })

  it('the filter is a closed record with an empty seat, not cancelled', () => {
    expect(closedMissingCrewWhere()).toEqual({
      isCancelled: false,
      AND: [
        closedRecordWhere(),
        { OR: [{ driverId: null }, { truckId: null }] },
      ],
    })
  })

  it('every billing state Void refuses on is a closed billing state', () => {
    const facts = (over: Partial<VoidFacts>): VoidFacts => ({
      billingStatus: 'UNINVOICED',
      filedAt: null,
      onLiveInvoice: false,
      paymentApplied: false,
      onPostedStatement: false,
      ...over,
    })
    for (const state of [
      'UNINVOICED',
      'READY_TO_INVOICE',
      ...CLOSED_BILLING,
    ] as const) {
      const refused = voidRefusal(facts({ billingStatus: state })) !== null
      expect([state, refused]).toEqual([
        state,
        (CLOSED_BILLING as readonly string[]).includes(state),
      ])
    }
    expect(POSTED_STATEMENTS).toEqual(['APPROVED', 'PAID'])
  })

  it('?crewClosed=1 is read, and nothing else turns it on', () => {
    expect(readLoadListParams({ crewClosed: '1' }).crewClosed).toBe(true)
    expect(readLoadListParams({ crewClosed: '0' }).crewClosed).toBe(false)
    expect(readLoadListParams({}).crewClosed).toBe(false)
  })
})
