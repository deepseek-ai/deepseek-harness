// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { AutoReviewView } from '../src/types.ts'
import { en, zh } from '../src/client/locales.ts'
import { ReviewBadge, badgeText, markText, markTone, reviewFailed, type ReviewBadgeProps } from '../src/client/ReviewBadge.tsx'
import { reviewedCalls } from '../src/client/review-model.ts'
import { VIEW } from './review-fixtures.client.ts'

const t = makeTranslate(en) as ReviewBadgeProps['t']

/** A `useProjection` seat over a fixed `autoReview` value. */
function projection(view: AutoReviewView | undefined) {
  return ((key: string, select?: (value: AutoReviewView | undefined) => unknown) => {
    expect(key).toBe('autoReview')
    return select === undefined ? view : select(view)
  }) as ReviewBadgeProps['useProjection']
}

afterEach(cleanup)

describe('Tool-card badge', () => {
  it('names risk and user approval for reviewer decisions and the decider otherwise', () => {
    const rows = reviewedCalls(VIEW)
    expect(rows.map(row => badgeText(row, t))).toEqual([
      'High risk · Forbidden',
      'Low risk · Requested',
      'Medium risk · Not mentioned',
      'Safe call · Not reviewed',
      'You · Not reviewed',
      'You · Not reviewed',
      'You · Not reviewed',
      'Not reviewed',
      'Waiting for you · Not reviewed',
      'Not reviewed',
    ])
    expect(badgeText(rows[0]!, makeTranslate(zh) as typeof t)).toBe('高风险 · 已禁止')
  })

  it('shows a word on the Tool row only for a call that was rejected, stopped, or not reviewed with nobody to ask', () => {
    const rows = reviewedCalls(VIEW)
    // Rejected, stopped, medium risk, safe call, allowed by the user, rejected by the user,
    // cancelled, nobody to ask, waiting, unattended.
    expect(rows.map(row => markText(row, t))).toEqual([
      'Rejected', 'Stopped', undefined, undefined, undefined, 'Rejected', undefined, 'Review failed', undefined, 'Review failed',
    ])
    expect(rows.map(markTone)).toEqual([
      'danger', 'warning', 'neutral', 'neutral', 'neutral', 'danger', 'neutral', 'danger', 'neutral', 'danger',
    ])
    expect(rows.map(reviewFailed)).toEqual([false, false, false, false, true, true, true, true, true, true])
    const allowedHigh = { ...rows[2]!, risk: 'high' } as typeof rows[number]
    expect([markText(allowedHigh, t), markTone(allowedHigh)]).toEqual([undefined, 'warning'])
  })

  /** The mark of one call: its capsule palette, icon, visible word, and spoken name. */
  function markOf(callId: string) {
    const view = render(<ReviewBadge useProjection={projection(VIEW)} t={t} callId={callId} />)
    const mark = view.container.querySelector<HTMLElement>('[data-auto-review-badge]')!
    const facts = {
      tone: mark.querySelector('[data-tone]')?.getAttribute('data-tone'),
      slashed: mark.querySelector('clipPath') !== null,
      word: mark.querySelector('[data-auto-review-text]')?.textContent,
      spoken: mark.textContent,
    }
    view.unmount()
    return facts
  }

  it('renders the shield alone on a capsule for a call that ran', () => {
    expect(markOf('c3')).toEqual({ tone: 'neutral', slashed: false, word: undefined, spoken: 'Auto review: Medium risk · Not mentioned' })
    expect(markOf('c4')).toEqual({ tone: 'neutral', slashed: false, word: undefined, spoken: 'Auto review: Safe call · Not reviewed' })
    expect(markOf('c5')).toEqual({ tone: 'neutral', slashed: true, word: undefined, spoken: 'Auto review: You · Not reviewed' })
  })

  it('names the outcome of a call that did not run and slashes the shield of a failed review', () => {
    expect(markOf('c1')).toEqual({ tone: 'danger', slashed: false, word: 'Rejected', spoken: 'RejectedAuto review: High risk · Forbidden' })
    expect(markOf('c2')).toEqual({ tone: 'warning', slashed: false, word: 'Stopped', spoken: 'StoppedAuto review: Low risk · Requested' })
    expect(markOf('c6')).toEqual({ tone: 'danger', slashed: true, word: 'Rejected', spoken: 'RejectedAuto review: You · Not reviewed' })
    expect(markOf('c8')).toEqual({ tone: 'danger', slashed: true, word: 'Review failed', spoken: 'Review failedAuto review: Not reviewed' })
  })

  it('renders nothing for a call Auto review has no fact for', () => {
    const view = render(<ReviewBadge useProjection={projection(VIEW)} t={t} callId="other" />)
    expect(view.container.textContent).toBe('')
  })

  it('shows the full text while the pointer is over the mark', () => {
    const view = render(<ReviewBadge useProjection={projection(VIEW)} t={t} callId="c4" />)
    const mark = view.container.querySelector<HTMLElement>('[data-auto-review-badge="safe-call"]')!
    expect(view.queryByRole('tooltip')).toBeNull()
    vi.useFakeTimers()
    try {
      fireEvent.pointerEnter(mark)
      act(() => { vi.advanceTimersByTime(200) })
      expect(view.getByRole('tooltip').textContent).toBe('Auto review: Safe call · Not reviewed')
    } finally { vi.useRealTimers() }
  })
})
