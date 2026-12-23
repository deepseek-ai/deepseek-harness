// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { createBubbleLineFitter, UserMessageBubble, type BubbleLineFitter } from '../src/client/UserMessageBubble.tsx'

afterEach(cleanup)

describe('UserMessageBubble', () => {
  it('preserves caller content, attributes, and layout class', () => {
    render(<UserMessageBubble className="owner-layout" role="group" aria-label="answer">
      <dl><dt>Which color?</dt><dd>Blue</dd></dl>
    </UserMessageBubble>)
    const surface = screen.getByRole('group', { name: 'answer' })
    expect(surface.classList.contains('owner-layout')).toBe(true)
    expect(screen.getByText('Which color?').tagName).toBe('DT')
    expect(screen.getByText('Blue').tagName).toBe('DD')
  })

  it('renders a plain surface without additional interaction', () => {
    render(<UserMessageBubble>Plain user text</UserMessageBubble>)
    expect(screen.getByText('Plain user text').tagName).toBe('DIV')
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('wraps fitted content in one observed line block and releases it on unmount', () => {
    const released: HTMLElement[] = []
    const observed: HTMLElement[] = []
    const fitter: BubbleLineFitter = {
      observe: (block) => { observed.push(block); return () => { released.push(block) } },
      dispose: () => {},
    }
    const view = render(<UserMessageBubble lineFitter={fitter} role="group" aria-label="fitted">Wrapped text</UserMessageBubble>)
    const surface = screen.getByRole('group', { name: 'fitted' })
    expect(observed).toEqual([surface.firstElementChild])
    expect(screen.getByText('Wrapped text').parentElement).toBe(surface)
    view.unmount()
    expect(released).toEqual(observed)
  })

  it('creates no observer until a bubble is observed', () => {
    const fitter = createBubbleLineFitter()
    expect(() => { fitter.dispose() }).not.toThrow()
  })
})
