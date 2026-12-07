// @vitest-environment jsdom
/**
 * The status control of a change request's changes view: its button, the panel it opens with the status blocks, and
 * what closes the panel.
 */
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ChangeRequestSnapshot } from '@deepseek-ai/dsh-experimental-forge/types'
import { ChangeStatus } from '../src/client/ChangeStatus.tsx'
import { en } from '../src/client/locales.ts'
import { check, entry, snapshot } from './client-fixtures.client.ts'

const t = makeTranslate(en)

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

/** Render the control of #7 beside a button that stands for the rest of the page. */
function renderControl(value: ChangeRequestSnapshot = snapshot(7)) {
  const openLink = vi.fn<(url: string) => void>()
  const view = render(
    <>
      <button type="button">elsewhere</button>
      <ChangeStatus entry={entry(7, value)} snapshot={value} locale="en" coarsePointer={false} actions={{ openLink }} t={t} />
    </>,
  )
  const button = view.getByRole('button', { name: en['change.status'] })
  const panel = (): HTMLElement | null => view.queryByRole('group', { name: en['change.status'] })
  return { view, button, panel, openLink, elsewhere: view.getByRole('button', { name: 'elsewhere' }) }
}

describe('ChangeStatus', () => {
  it('draws its button as a 16px mark alone, named Status for assistive technology and in a tooltip while the panel is closed', () => {
    vi.useFakeTimers()
    const c = renderControl(snapshot(7, { checksRollup: 'failure', checks: [check('lint', { state: 'failure' })] }))
    const glyph = c.button.querySelector('svg')
    expect([c.button.textContent, c.button.getAttribute('aria-label')]).toEqual(['', 'Status'])
    expect([glyph?.getAttribute('width'), glyph?.getAttribute('height')]).toEqual(['16', '16'])
    const tooltip = (): string | null => within(document.body).queryByRole('tooltip')?.textContent ?? null
    fireEvent.pointerEnter(c.button)
    act(() => { vi.advanceTimersByTime(499) })
    expect(tooltip()).toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    expect(tooltip()).toBe('Status')
    // The open panel carries the name, so the tooltip leaves.
    fireEvent.click(c.button)
    expect(tooltip()).toBeNull()
  })

  it('shows the worst of the merge state, the checks, and the review on its button', () => {
    const mark = (value: ChangeRequestSnapshot): string | null | undefined => {
      const outcome = renderControl(value).button.querySelector('[data-forge-check]')?.getAttribute('data-forge-check')
      cleanup()
      return outcome
    }
    expect(mark(snapshot(7, { checksRollup: 'failure', checks: [check('lint', { state: 'failure' })] }))).toBe('failure')
    // Passed checks do not hide a conflict or a review that is still awaited.
    expect(mark(snapshot(7, { checksRollup: 'success', checks: [check('lint')], mergeability: 'conflicting' }))).toBe('failure')
    expect(mark(snapshot(7, { checksRollup: 'success', checks: [check('lint')], reviewDecision: 'review-required' }))).toBe('pending')
    expect(mark(snapshot(7, { checksRollup: 'success', checks: [check('lint')], reviewDecision: 'approved' }))).toBe('success')
  })

  it('opens the status blocks, without the changed lines, with the keyboard', () => {
    const c = renderControl(snapshot(7, { checksRollup: 'failure', checks: [check('lint', { state: 'failure' })] }))
    expect(c.button.getAttribute('aria-expanded')).toBe('false')
    expect(c.button.hasAttribute('aria-controls')).toBe(false)
    expect(c.panel()).toBeNull()

    fireEvent.click(c.button)
    const panel = c.panel()!
    expect(c.button.getAttribute('aria-expanded')).toBe('true')
    expect(c.button.getAttribute('aria-controls')).toBe(panel.id)
    expect(document.activeElement).toBe(panel)
    expect([...panel.children].map(child => Object.keys((child as HTMLElement).dataset)[0])).toEqual([
      'forgeReviewMerge', 'forgeReviewChecks', 'forgeReviewReviewers',
    ])

    fireEvent.click(c.button)
    expect(c.panel()).toBeNull()
  })

  it('shows how a finished change request ended, with the neutral mark on its button', () => {
    const c = renderControl(snapshot(7, { state: 'merged', closedAt: '2026-10-09T00:00:00Z' }))
    expect(c.button.querySelector('[data-forge-check]')?.getAttribute('data-forge-check')).toBe('neutral')
    fireEvent.click(c.button)
    expect(c.panel()!.querySelector('[data-forge-review-finished]')?.textContent).toContain('Merged into')
  })

  it('counts how long ago a finished change request ended from the minute, while the panel shows', () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2026-10-09T00:10:00Z'))
    const c = renderControl(snapshot(7, { state: 'merged', closedAt: '2026-10-09T00:00:00Z' }))
    fireEvent.click(c.button)
    const ended = (): string | null | undefined => c.panel()?.querySelector('[data-forge-review-finished]')?.textContent
    expect(ended()).toBe('Merged into main · 10 min ago')
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(ended()).toBe('Merged into main · 11 min ago')
    // A closed panel reads no clock; the next opening starts from the time it opens at.
    fireEvent.click(c.button)
    expect(vi.getTimerCount()).toBe(0)
    act(() => { vi.advanceTimersByTime(180_000) })
    fireEvent.click(c.button)
    expect(ended()).toBe('Merged into main · 14 min ago')
  })

  it('closes on the first press elsewhere after a pointer opened it', () => {
    const c = renderControl()
    // A mouse or a finger presses the button before it clicks it.
    fireEvent.pointerDown(c.button)
    fireEvent.click(c.button)
    expect(c.panel()).not.toBeNull()
    fireEvent.pointerDown(c.elsewhere)
    expect(c.panel()).toBeNull()

    // The same press and click on the open control close it.
    fireEvent.pointerDown(c.button)
    fireEvent.click(c.button)
    fireEvent.pointerDown(c.button)
    fireEvent.click(c.button)
    expect(c.panel()).toBeNull()
  })

  it('closes on a press elsewhere and stays open for a press in the panel', () => {
    const c = renderControl()
    fireEvent.click(c.button)
    fireEvent.pointerDown(c.panel()!)
    expect(c.panel()).not.toBeNull()
    // The next press elsewhere still closes it: the first press left nothing behind.
    fireEvent.pointerDown(c.elsewhere)
    expect(c.panel()).toBeNull()

    // A closed control ignores presses elsewhere.
    fireEvent.pointerDown(c.elsewhere)
    fireEvent.click(c.button)
    expect(c.panel()).not.toBeNull()
  })

  it('closes on Escape and hands the keyboard back to its button, leaving Escape to a menu that a block opened', () => {
    const c = renderControl()
    // Escape on the closed control is another listener's key.
    fireEvent.keyDown(c.button, { key: 'Escape' })
    expect(c.panel()).toBeNull()

    fireEvent.click(c.button)
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    c.panel()!.append(menu)
    fireEvent.keyDown(menu, { key: 'Escape' })
    expect(c.panel()).not.toBeNull()
    fireEvent.keyDown(c.panel()!, { key: 'Enter' })
    expect(c.panel()).not.toBeNull()

    fireEvent.keyDown(c.panel()!, { key: 'Escape' })
    expect(c.panel()).toBeNull()
    expect(document.activeElement).toBe(c.button)
  })
})
