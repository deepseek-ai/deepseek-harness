// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { AutoReviewView } from '../src/types.ts'
import { en, zh } from '../src/client/locales.ts'
import { ReviewBadge, badgeText, badgeTone, markText, markTone, reviewFailed, type ReviewBadgeProps } from '../src/client/ReviewBadge.tsx'
import { ReviewHeaderButton, type ReviewHeaderButtonProps } from '../src/client/ReviewHeaderButton.tsx'
import { ReviewPanel, filterLabel, type ReviewPanelProps } from '../src/client/ReviewPanel.tsx'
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
    expect(rows.map(badgeTone)).toEqual([
      'danger', 'neutral', 'neutral', 'outline', 'outline', 'outline', 'outline', 'outline', 'outline', 'outline',
    ])
    const high = { ...rows[2]!, risk: 'high' } as typeof rows[number]
    expect(badgeTone(high)).toBe('warning')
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

describe('header entry', () => {
  it('appears once the Session has Auto review facts and opens the panel', () => {
    const open = vi.fn()
    const props: Omit<ReviewHeaderButtonProps, 'useProjection'> = { open, t }
    const view = render(<ReviewHeaderButton {...props} useProjection={projection(undefined)} />)
    expect(view.container.textContent).toBe('')
    view.rerender(<ReviewHeaderButton {...props} useProjection={projection({ responses: [] })} />)
    expect(view.queryByRole('button')).toBeNull()
    view.rerender(<ReviewHeaderButton {...props} useProjection={projection(VIEW)} />)
    fireEvent.click(view.getByRole('button', { name: 'Open Auto review' }))
    expect(open).toHaveBeenCalledOnce()
  })
})

describe('Session panel', () => {
  const props: ReviewPanelProps = { t, useProjection: projection(VIEW) }

  function rowsOf(container: HTMLElement): string[] {
    return [...container.querySelectorAll('[data-auto-review-row]')].map(row => row.getAttribute('data-auto-review-row')!)
  }

  function pick(view: ReturnType<typeof render>, dimension: string, option: string): void {
    fireEvent.click(view.container.querySelector(`[data-auto-review-filter="${dimension}"]`)!)
    fireEvent.click(view.getByRole('menuitem', { name: option }))
  }

  it('lists every call newest first with its details', () => {
    const view = render(<ReviewPanel {...props} />)
    expect(rowsOf(view.container)).toEqual(['c10', 'c9', 'c8', 'c7', 'c6', 'c5', 'c4', 'c3', 'c1', 'c2'])
    expect(view.getByText('10 of 10 calls')).toBeTruthy()
    const denied = within(view.container.querySelector<HTMLElement>('[data-auto-review-row="c1"]')!)
    expect(denied.getByText('Call 1 of 2')).toBeTruthy()
    expect(denied.getByText('Rejected')).toBeTruthy()
    expect(denied.getByText('deletes data')).toBeTruthy()
    expect(denied.getByText('Reviewed with deepseek/reviewer')).toBeTruthy()
    const stopped = within(view.container.querySelector<HTMLElement>('[data-auto-review-row="c2"]')!)
    expect(stopped.getByText('Not run because Auto review rejected call 1 of the same response')).toBeTruthy()
    const failed = within(view.container.querySelector<HTMLElement>('[data-auto-review-row="c5"]')!)
    expect(failed.getByText('Auto review couldn’t run: rate limited')).toBeTruthy()
    expect(failed.queryByText(/Call \d of/u)).toBeNull()
    expect(view.container.querySelector('[data-auto-review-row="c6"] p')).toBeNull()
    expect(view.container.querySelector('[data-auto-review-row="c4"] p')).toBeNull()
  })

  it('filters by risk, approval, outcome, and decider, then clears the filters', () => {
    const view = render(<ReviewPanel {...props} />)
    pick(view, 'risk', 'High')
    expect(rowsOf(view.container)).toEqual(['c1'])
    expect(view.getByText('Risk: High')).toBeTruthy()
    // The menu stays open for further choices.
    fireEvent.click(view.getByRole('menuitem', { name: 'Medium' }))
    expect(view.getByText('Risk: 2 selected')).toBeTruthy()
    expect(rowsOf(view.container)).toEqual(['c3', 'c1'])
    pick(view, 'outcome', 'Allowed')
    expect(rowsOf(view.container)).toEqual(['c3'])
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    pick(view, 'approval', 'Requested by the user')
    expect(rowsOf(view.container)).toEqual([])
    expect(view.getByText('No calls match these filters')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Clear filters' }))
    expect(rowsOf(view.container)).toHaveLength(10)
    expect(view.queryByRole('button', { name: 'Clear filters' })).toBeNull()
    pick(view, 'decider', 'Safe call')
    expect(rowsOf(view.container)).toEqual(['c4'])
  })

  it('names the filter state in each trigger', () => {
    expect(filterLabel('decider', [], t)).toBe('Decided by: any')
    expect(filterLabel('approval', ['not-mentioned'], t)).toBe('User approval: Not mentioned')
    expect(filterLabel('outcome', ['allowed', 'waiting'], t)).toBe('Outcome: 2 selected')
  })

  it('explains an empty Session', () => {
    const view = render(<ReviewPanel {...props} useProjection={projection(undefined)} />)
    expect(view.getByText('No tool calls in this session have gone through Auto review yet')).toBeTruthy()
    expect(view.container.querySelector('[data-auto-review-filter]')).toBeNull()
  })
})
