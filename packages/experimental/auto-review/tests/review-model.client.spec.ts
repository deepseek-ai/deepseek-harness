import { describe, expect, it } from 'vitest'
import type { AutoReviewView } from '../src/types.ts'
import { VIEW, response } from './review-fixtures.client.ts'
import {
  reviewedCall, reviewedCalls, sameReviewedCall,
} from '../src/client/review-model.ts'

describe('reviewed call rows', () => {
  it('derive decider and outcome for every decision path in log order', () => {
    const rows = reviewedCalls(VIEW)
    expect(rows.map(row => [row.callId, row.decider, row.outcome])).toEqual([
      ['c1', 'reviewer', 'rejected'],
      ['c2', 'reviewer', 'stopped'],
      ['c3', 'reviewer', 'allowed'],
      ['c4', 'safe-call', 'allowed'],
      ['c5', 'user', 'allowed'],
      ['c6', 'user', 'rejected'],
      ['c7', 'user', 'not-run'],
      ['c8', 'nobody', 'not-run'],
      ['c9', 'user', 'waiting'],
      ['c10', 'nobody', 'not-run'],
    ])
    expect(rows[0]).toEqual({ key: 'm1:c1', callId: 'c1', decider: 'reviewer', outcome: 'rejected', risk: 'high', approval: 'forbidden' })
    expect(rows[1]).toMatchObject({ approval: 'direct' })
    expect(rows[2]).toMatchObject({ approval: 'not-mentioned' })
  })

  it('return nothing without a projection and skip a reviewed call that carries no verdict', () => {
    expect(reviewedCalls(undefined)).toEqual([])
    const malformed: AutoReviewView = {
      responses: [response('m', { kind: 'reviewed', calls: [{ callId: 'x', name: 'bash' }] })],
    }
    expect(reviewedCalls(malformed)).toEqual([])
  })

  it('find the latest row of one call and compare rows by their shown facts', () => {
    const again: AutoReviewView = {
      responses: [...VIEW.responses, response('m10', { kind: 'exempt', calls: [{ callId: 'c1', name: 'read' }] }, 10)],
    }
    expect(reviewedCall(again, 'c1')).toMatchObject({ key: 'm10:c1', decider: 'safe-call' })
    expect(reviewedCall(VIEW, 'missing')).toBeUndefined()
    const first = reviewedCall(VIEW, 'c1')
    expect(sameReviewedCall(first, reviewedCall({ responses: [...VIEW.responses] }, 'c1'))).toBe(true)
    expect(sameReviewedCall(first, reviewedCall(VIEW, 'c2'))).toBe(false)
    expect(sameReviewedCall(undefined, undefined)).toBe(true)
    expect(sameReviewedCall(first, undefined)).toBe(false)
  })

  it('find the same row as the flattened list for every call', () => {
    const shadowed: AutoReviewView = {
      responses: [...VIEW.responses, response('m11', { kind: 'reviewed', calls: [{ callId: 'c3', name: 'bash' }] }, 11)],
    }
    for (const view of [VIEW, shadowed]) {
      const rows = reviewedCalls(view)
      for (const row of rows) expect(reviewedCall(view, row.callId)).toEqual(rows.findLast(other => other.callId === row.callId))
    }
    // A later reviewed call without a verdict leaves the earlier row in place.
    expect(reviewedCall(shadowed, 'c3')).toMatchObject({ key: 'm2:c3', decider: 'reviewer', outcome: 'allowed' })
    expect(reviewedCall(undefined, 'c1')).toBeUndefined()
  })
})
