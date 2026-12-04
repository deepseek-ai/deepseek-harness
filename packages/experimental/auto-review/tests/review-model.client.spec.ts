import { describe, expect, it } from 'vitest'
import type { AutoReviewView } from '../src/types.ts'
import { CALL_IDS, VIEW, response } from './review-fixtures.client.ts'
import { createReviewedCallLookup, sameReviewedCall } from '../src/client/review-model.ts'

const reviewedCall = createReviewedCallLookup()

describe('reviewed call rows', () => {
  it('derive decider and outcome for every decision path', () => {
    const rows = CALL_IDS.map(callId => reviewedCall(VIEW, callId))
    expect(rows.map(row => [row?.decider, row?.outcome])).toEqual([
      ['reviewer', 'rejected'],
      ['reviewer', 'stopped'],
      ['reviewer', 'allowed'],
      ['safe-call', 'allowed'],
      ['user', 'allowed'],
      ['user', 'rejected'],
      ['user', 'not-run'],
      ['nobody', 'not-run'],
      ['user', 'waiting'],
      ['nobody', 'not-run'],
    ])
    expect(rows[0]).toEqual({ decider: 'reviewer', outcome: 'rejected', risk: 'high', approval: 'forbidden' })
    expect(rows[1]).toMatchObject({ approval: 'direct' })
    expect(rows[2]).toMatchObject({ approval: null })
  })

  it('find nothing without a projection, for an unknown call, or for a reviewed call that carries no verdict', () => {
    expect(reviewedCall(undefined, 'c1')).toBeUndefined()
    expect(reviewedCall(VIEW, 'missing')).toBeUndefined()
    const malformed: AutoReviewView = {
      responses: [response('m', { kind: 'reviewed', calls: [{ callId: 'x', name: 'bash' }] })],
    }
    expect(reviewedCall(malformed, 'x')).toBeUndefined()
  })

  it('find the latest row of one call', () => {
    const again: AutoReviewView = {
      responses: [...VIEW.responses, response('m10', { kind: 'exempt', calls: [{ callId: 'c1', name: 'read' }] }, 10)],
    }
    expect(reviewedCall(again, 'c1')).toEqual({ decider: 'safe-call', outcome: 'allowed' })
    // A later reviewed call without a verdict leaves the earlier row in place.
    const shadowed: AutoReviewView = {
      responses: [...VIEW.responses, response('m11', { kind: 'reviewed', calls: [{ callId: 'c3', name: 'bash' }] }, 11)],
    }
    expect(reviewedCall(shadowed, 'c3')).toMatchObject({ decider: 'reviewer', outcome: 'allowed' })
  })

  it('compare rows by their shown facts', () => {
    const first = reviewedCall(VIEW, 'c1')
    expect(sameReviewedCall(first, reviewedCall({ responses: [...VIEW.responses] }, 'c1'))).toBe(true)
    expect(sameReviewedCall(first, reviewedCall(VIEW, 'c2'))).toBe(false)
    expect(sameReviewedCall(undefined, undefined)).toBe(true)
    expect(sameReviewedCall(first, undefined)).toBe(false)
  })
})
