// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UserMessageBubble } from '../src/client/UserMessageBubble.tsx'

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

  describe('fit', () => {
    /** Client rects per text, standing in for browser line layout. */
    let textRects: Map<string, { right: number; width: number }[]>
    let deliver: (width: number, inset?: number) => void
    const calls: string[] = []

    beforeEach(() => {
      textRects = new Map()
      calls.length = 0
      vi.stubGlobal('ResizeObserver', class {
        constructor(callback: ResizeObserverCallback) {
          deliver = (width, inset = 0) => {
            const contentRect = { x: inset, width } as DOMRectReadOnly
            callback([{ contentRect } as ResizeObserverEntry], this)
          }
        }
        observe() { calls.push('observe') }
        unobserve() { calls.push('unobserve') }
        disconnect() { calls.push('disconnect') }
      })
      let selected: Node | null = null
      vi.spyOn(Range.prototype, 'selectNodeContents').mockImplementation((node) => { selected = node })
      // jsdom implements no Range geometry; each text's rects stand in for its laid-out line fragments.
      Object.defineProperty(Range.prototype, 'getClientRects', {
        configurable: true,
        value: (): Iterable<{ right: number; width: number }> => textRects.get(selected?.textContent ?? '') ?? [],
      })
    })

    afterEach(() => {
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
      Reflect.deleteProperty(Range.prototype, 'getClientRects')
    })

    function renderFitted(content: ReactNode) {
      const view = render(<UserMessageBubble fit role="group" aria-label="fitted">{content}</UserMessageBubble>)
      const block = screen.getByRole('group', { name: 'fitted' }).firstElementChild as HTMLElement
      vi.spyOn(block, 'getBoundingClientRect').mockReturnValue({ left: 100 } as DOMRect)
      return { view, block }
    }

    function boxAt(element: Element, right: number): void {
      vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({ right } as DOMRect)
    }

    it('translates the line block by the unused width of its widest text line', () => {
      textRects.set('Wrapped text', [{ right: 250, width: 150 }, { right: 180, width: 80 }, { right: 400, width: 0 }])
      const { block } = renderFitted('Wrapped text')
      expect(calls).toEqual(['observe'])
      deliver(200)
      expect(block.style.transform).toBe('translateX(50px)')
    })

    it('measures from the content box inside the line block padding', () => {
      textRects.set('Padded', [{ right: 266, width: 150 }])
      const { block } = renderFitted('Padded')
      deliver(200, 16)
      expect(block.style.transform).toBe('translateX(50px)')
    })

    it('counts atomic inline boxes and images by their own box, and skips block boxes', () => {
      textRects.set('before', [{ right: 160, width: 60 }])
      textRects.set('inside block', [{ right: 290, width: 190 }])
      const { block } = renderFitted(<>
        before<span data-testid="chip" style={{ display: 'inline-flex' }}>chip label</span>
        <img alt="" data-testid="image" />
        <svg data-testid="icon" />
        <span><span data-testid="nested" style={{ display: 'inline-block' }} /></span>
      </>)
      boxAt(screen.getByTestId('chip'), 210)
      boxAt(screen.getByTestId('image'), 190)
      boxAt(screen.getByTestId('icon'), 170)
      boxAt(screen.getByTestId('nested'), 230)
      deliver(200)
      expect(block.style.transform).toBe('translateX(70px)')
    })

    it('keeps the full width for content without line boxes, and clears an earlier fit', () => {
      textRects.set('text', [{ right: 200, width: 100 }])
      const { block } = renderFitted('text')
      deliver(200)
      expect(block.style.transform).toBe('translateX(100px)')
      textRects.set('text', [])
      deliver(200)
      expect(block.style.transform).toBe('')
    })

    it('ignores a hidden bubble and leaves an unchanged fit unwritten', () => {
      textRects.set('text', [{ right: 250, width: 150 }])
      const { block } = renderFitted('text')
      deliver(0)
      expect(block.style.transform).toBe('')
      deliver(200)
      block.style.transform = 'translateX(1px)'
      deliver(200)
      expect(block.style.transform).toBe('translateX(1px)')
    })

    it('ignores comment nodes when measuring', () => {
      textRects.set('text', [{ right: 250, width: 150 }])
      const { block } = renderFitted('text')
      block.append(document.createComment('marker'))
      deliver(200)
      expect(block.style.transform).toBe('translateX(50px)')
    })

    it('re-observes after a content change so the next layout refits it', async () => {
      const { block } = renderFitted('text')
      calls.length = 0
      block.append('more')
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(calls).toEqual(['unobserve', 'observe'])
    })

    it('disconnects and removes the fit on unmount', () => {
      textRects.set('text', [{ right: 250, width: 150 }])
      const { view, block } = renderFitted('text')
      deliver(200)
      view.unmount()
      expect(calls.at(-1)).toBe('disconnect')
      expect(block.style.transform).toBe('')
    })
  })
})
