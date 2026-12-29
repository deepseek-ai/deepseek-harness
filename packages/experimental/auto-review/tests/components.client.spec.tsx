// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { AutoReviewView } from '../src/types.ts'
import { en, zh } from '../src/client/locales.ts'
import {
  ReviewBadge, hasCapsule, hoverText, markText, markTone, reviewFailed,
  type ReviewBadgeProps,
} from '../src/client/ReviewBadge.tsx'
import { createReviewedCallLookup } from '../src/client/review-model.ts'
import { CALL_IDS, VIEW } from './review-fixtures.client.ts'

const t = makeTranslate(en) as ReviewBadgeProps['t']

/** The row of every call of the fixture Session, in log order. */
const reviewedCall = createReviewedCallLookup()
const rows = CALL_IDS.map(callId => reviewedCall(VIEW, callId)!)

/** A `useProjection` seat over a fixed `autoReview` value. */
function projection(view: AutoReviewView | undefined) {
  return ((key: string, select?: (value: AutoReviewView | undefined) => unknown) => {
    expect(key).toBe('autoReview')
    return select === undefined ? view : select(view)
  }) as ReviewBadgeProps['useProjection']
}

afterEach(cleanup)

describe('Tool-card badge', () => {
  it('names the outcome with the reviewer\'s risk, or who decided when the reviewer did not', () => {
    expect(rows.map(row => hoverText(row, t))).toEqual([
      'Rejected: conflicts with instructions',
      'Stopped: another call was rejected',
      'Allowed: medium risk',
      'Allowed: safe action',
      'Allowed by user',
      'Rejected by user',
      'Auto authorization failed',
      'Auto authorization failed',
      'Auto authorization failed',
      'Auto authorization failed',
    ])
    const rejectedHigh = { ...rows[0]!, approval: 'direct' } as typeof rows[number]
    expect(hoverText(rejectedHigh, t)).toBe('Rejected: high risk')
    expect(hoverText(rows[0]!, makeTranslate(zh) as typeof t)).toBe('已拒绝：与指令冲突')
  })

  it('shows a word on the Tool row only for a call that was rejected, stopped, or not reviewed with nobody to ask', () => {
    // Rejected, stopped, medium risk, safe call, allowed by the user, rejected by the user,
    // cancelled, nobody to ask, waiting, unattended.
    expect(rows.map(row => markText(row, t))).toEqual([
      'Rejected', 'Stopped', undefined, undefined, undefined, 'Rejected', undefined, 'Failed', undefined, 'Failed',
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
    const view = render(<ReviewBadge reviewedCall={reviewedCall} useProjection={projection(VIEW)} t={t} callId={callId} />)
    const mark = view.container.querySelector<HTMLElement>('[data-auto-review-badge]')!
    const facts = {
      tone: mark.querySelector('[data-tone]')?.getAttribute('data-tone'),
      slashed: mark.querySelector('clipPath') !== null,
      word: mark.querySelector('[data-auto-review-text]')?.textContent,
      spoken: [...mark.querySelectorAll('[aria-hidden="true"]')].reduce(
        (text, hidden) => text.replace(hidden.textContent ?? '', ''), mark.textContent ?? ''),
    }
    view.unmount()
    return facts
  }

  it('renders the shield alone, on a capsule only when reviewed, for a call that ran', () => {
    expect(rows.map(hasCapsule)).toEqual([true, true, true, false, false, true, false, true, false, true])
    expect(markOf('c3')).toEqual({ tone: 'neutral', slashed: false, word: undefined, spoken: 'Allowed: medium risk' })
    expect(markOf('c5')).toEqual({ tone: undefined, slashed: true, word: undefined, spoken: 'Allowed by user' })

    const badgeCss = readFileSync(resolve(import.meta.dirname, '../src/client/ReviewBadge.module.css'), 'utf8')
    const neutralPillBackground = new RegExp(
      String.raw`\.mark \.shieldOnly\[data-tone='neutral'\]\s*\{[^}]*background:\s*light-dark\(`
      + String.raw`\s*var\(--dsw-alias-bg-module-platform\),\s*`
      + String.raw`color-mix\(in srgb,\s*var\(--dsw-alias-label-tertiary\)\s*10%,\s*transparent\)\s*\)`,
      'u',
    )
    expect(badgeCss).toMatch(/\.mark \.shieldOnly\[data-tone='neutral'\]\s*\{[^}]*color:\s*var\(--dsw-alias-label-tertiary\)/u)
    expect(badgeCss).toMatch(neutralPillBackground)
    expect(badgeCss).toMatch(/\.bare\s*\{[^}]*color:\s*var\(--dsw-alias-label-tertiary\)/u)
  })

  it('renders the read-only check shield without a capsule for a safe call', () => {
    const view = render(<ReviewBadge reviewedCall={reviewedCall} useProjection={projection(VIEW)} t={t} callId="c4" />)
    const mark = view.container.querySelector<HTMLElement>('[data-auto-review-badge="safe-call"]')!
    expect(mark.querySelector('[data-tone]')).toBeNull()
    expect(mark.querySelector('svg')!.innerHTML).toContain('M5.08545 8.13775')
    expect(mark.textContent).toBe('Allowed: safe action')
  })

  it('names the outcome of a call that did not run and slashes the shield of a failed review', () => {
    expect(markOf('c1')).toEqual({ tone: 'danger', slashed: false, word: 'Rejected', spoken: 'Rejected: conflicts with instructions' })
    expect(markOf('c2')).toEqual({ tone: 'warning', slashed: false, word: 'Stopped', spoken: 'Stopped: another call was rejected' })
    expect(markOf('c6')).toEqual({ tone: 'danger', slashed: true, word: 'Rejected', spoken: 'Rejected by user' })
    expect(markOf('c8')).toEqual({ tone: 'danger', slashed: true, word: 'Failed', spoken: 'Auto authorization failed' })
  })

  it('renders nothing for a call Auto mode has no fact for', () => {
    const view = render(<ReviewBadge reviewedCall={reviewedCall} useProjection={projection(VIEW)} t={t} callId="other" />)
    expect(view.container.textContent).toBe('')
  })

  it('shows the full text while the pointer is over the mark', () => {
    const view = render(<ReviewBadge reviewedCall={reviewedCall} useProjection={projection(VIEW)} t={t} callId="c4" />)
    const mark = view.container.querySelector<HTMLElement>('[data-auto-review-badge="safe-call"]')!
    expect(view.queryByRole('tooltip')).toBeNull()
    vi.useFakeTimers()
    try {
      fireEvent.pointerEnter(mark)
      act(() => { vi.advanceTimersByTime(200) })
      expect(view.getByRole('tooltip').textContent).toBe('Allowed: safe action')
    } finally { vi.useRealTimers() }
  })
})
