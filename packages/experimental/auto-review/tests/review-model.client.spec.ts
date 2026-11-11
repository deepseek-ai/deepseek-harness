import { describe, expect, it } from 'vitest'
import type { AutoReviewView } from '../src/types.ts'
import { VIEW, response } from './review-fixtures.client.ts'
import {
  NO_FILTER, filterActive, filterReviewedCalls, reviewedCall, reviewedCalls, rowValue, sameReviewedCall, toggleFilter,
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
    expect(rows[0]).toMatchObject({
      key: 'm1:c1', index: 1, count: 2, toolName: 'bash', time: 1000,
      risk: 'high', approval: 'forbidden', rationale: 'deletes data', route: { provider: 'deepseek', model: 'reviewer' },
    })
    expect(rows[0]).not.toHaveProperty('rejectedSiblings')
    // A call's position in its response is its place in the record's call list.
    expect(rows[1]).toMatchObject({ index: 2, count: 2, approval: 'direct', rejectedSiblings: [1] })
    expect(rows[1]).not.toHaveProperty('rationale')
    expect(rows[2]).toMatchObject({ approval: 'not-mentioned' })
    expect(rows[2]).not.toHaveProperty('route')
    expect(rows[4]).toMatchObject({ failure: { code: 'RATE_LIMIT', message: 'rate limited' } })
    expect(rows[5]).not.toHaveProperty('failure')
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
})

describe('panel filter', () => {
  const rows = reviewedCalls(VIEW)

  it('reads unreviewed rows as `none` for risk and approval', () => {
    expect(rowValue(rows[0]!, 'risk')).toBe('high')
    expect(rowValue(rows[3]!, 'risk')).toBe('none')
    expect(rowValue(rows[3]!, 'approval')).toBe('none')
    expect(rowValue(rows[3]!, 'decider')).toBe('safe-call')
    expect(rowValue(rows[3]!, 'outcome')).toBe('allowed')
  })

  it('keeps rows matching every non-empty dimension, such as high risk and rejected', () => {
    expect(filterReviewedCalls(rows, NO_FILTER)).toHaveLength(rows.length)
    let filter = toggleFilter(NO_FILTER, 'risk', 'high')
    filter = toggleFilter(filter, 'outcome', 'rejected')
    expect(filterReviewedCalls(rows, filter).map(row => row.callId)).toEqual(['c1'])
    filter = toggleFilter(filter, 'outcome', 'allowed')
    expect(filter.outcome).toEqual(['allowed', 'rejected'])
    expect(filterReviewedCalls(rows, toggleFilter(NO_FILTER, 'decider', 'user')).map(row => row.callId)).toEqual(['c5', 'c6', 'c7', 'c9'])
    expect(filterReviewedCalls(rows, toggleFilter(NO_FILTER, 'approval', 'none'))).toHaveLength(7)
  })

  it('toggles values off, ignores values outside a dimension, and reports activity', () => {
    const on = toggleFilter(NO_FILTER, 'risk', 'low')
    expect(filterActive(on)).toBe(true)
    expect(toggleFilter(on, 'risk', 'low')).toEqual(NO_FILTER)
    expect(toggleFilter(NO_FILTER, 'risk', 'allowed')).toEqual(NO_FILTER)
    expect(filterActive(NO_FILTER)).toBe(false)
  })
})
