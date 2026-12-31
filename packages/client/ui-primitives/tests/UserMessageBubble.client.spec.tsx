// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UserMessageBubble } from '../src/client/UserMessageBubble.tsx'
import { ReferenceChip, UserTextRun } from '../src/client/user-text.tsx'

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
    const edges = new Map<string, number>()
    let targets: Set<Element>
    const observe = vi.fn<(target: Element) => void>()
    let deliver: (width: number, inset?: number) => void

    beforeEach(() => {
      edges.clear()
      observe.mockClear()
      vi.stubGlobal('ResizeObserver', class {
        private readonly observed = new Set<Element>()
        constructor(callback: ResizeObserverCallback) {
          targets = this.observed
          deliver = (width, inset = 0) => {
            const contentRect = new DOMRectReadOnly(inset, 0, width, 20)
            callback(Array.from(this.observed, target => ({ target, contentRect } as ResizeObserverEntry)), this)
          }
        }
        observe(target: Element) { this.observed.add(target); observe(target) }
        unobserve(target: Element) { this.observed.delete(target) }
        disconnect() { this.observed.clear() }
      })
      // jsdom has no text layout.
      Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
        configurable: true,
        value(this: Range) {
          const right = edges.get(this.toString()) ?? 0
          return new DOMRect(0, 0, right, 20)
        },
      })
    })

    afterEach(() => {
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
      Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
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

    it('fits the furthest text edge across nested blocks and skips empty ranges', () => {
      edges.set('longer', 250)
      edges.set('short', 180)
      const { block } = renderFitted(<dl><dt>longer</dt><dd>short</dd><dd>{'\n'}</dd></dl>)
      deliver(200)
      expect(block.style.transform).toBe('translateX(50px)')
    })

    it('keeps indentation, tabs and repeated spaces while fitting the last visible character', () => {
      const text = '  first    second\tlast   \n next line '
      edges.set('first', 235)
      edges.set('second', 260)
      edges.set('last', 275.625)
      edges.set('   ', 310)
      const { block } = renderFitted(<UserTextRun text={text} />)
      deliver(200)
      expect(block.textContent).toBe(text)
      expect(block.style.transform).toBe('translateX(24.375px)')
    })

    it('fits visible text up to 12,000 characters and measures longer runs in one range', () => {
      const text = '  code\tline\n'.padEnd(12_000, 'x')
      edges.set('code', 250)
      const { view, block } = renderFitted(<UserTextRun text={text} />)
      deliver(200)
      expect(block.style.transform).toBe('translateX(50px)')

      const longer = text + 'x'
      const measure = vi.spyOn(Range.prototype, 'getBoundingClientRect')
      edges.set(longer, 280)
      view.rerender(<UserMessageBubble fit><UserTextRun text={longer} /></UserMessageBubble>)
      deliver(200)
      expect(block.textContent).toBe(longer)
      expect(measure).toHaveBeenCalledTimes(1)
      expect(block.style.transform).toBe('translateX(20px)')
    })

    it('fits a direct string with a hanging space and keeps interior words together', () => {
      edges.set('two words', 255)
      edges.set(' ', 260)
      const { block } = renderFitted('two words ')
      deliver(200)
      expect(block.textContent).toBe('two words ')
      expect(block.style.transform).toBe('translateX(45px)')
    })

    it('preserves repeated spaces in an inline reference label', () => {
      edges.set('report', 210)
      edges.set('draft', 250)
      const { block } = renderFitted(<ReferenceChip appearance="skill" label="report  draft" title="report  draft" />)
      deliver(200)
      expect(block.textContent).toBe('report  draft')
      expect(block.style.transform).toBe('translateX(50px)')
    })

    it('measures from the content box inside the line block padding', () => {
      edges.set('Padded', 266)
      const { block } = renderFitted('Padded')
      deliver(200, 16)
      expect(block.style.transform).toBe('translateX(50px)')
    })

    it('counts atomic inline boxes and images by their own box, and skips block boxes', () => {
      edges.set('before', 160)
      edges.set('chip label', 290)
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
      edges.set('text', 200)
      const { block } = renderFitted('text')
      deliver(200)
      expect(block.style.transform).toBe('translateX(100px)')
      edges.clear()
      deliver(200)
      expect(block.style.transform).toBe('')
    })

    it('clears an earlier translation when the content shrinks to zero width', () => {
      edges.set('text', 250)
      const { block } = renderFitted('text')
      deliver(200)
      expect(block.style.transform).toBe('translateX(50px)')
      deliver(0)
      expect(block.style.transform).toBe('')
    })

    it('leaves an unchanged fit unwritten', () => {
      edges.set('text', 250)
      const { block } = renderFitted('text')
      deliver(200)
      block.style.transform = 'translateX(1px)'
      deliver(200)
      expect(block.style.transform).toBe('translateX(1px)')
    })

    it('ignores comment nodes when measuring', () => {
      edges.set('text', 250)
      const { block } = renderFitted('text')
      block.append(document.createComment('marker'))
      deliver(200)
      expect(block.style.transform).toBe('translateX(50px)')
    })

    it('re-observes after a content change so the next layout refits it', async () => {
      const { block } = renderFitted('text')
      observe.mockClear()
      block.append('more')
      await Promise.resolve()
      expect(observe).toHaveBeenCalledExactlyOnceWith(block)
    })

    it('measures the whole group before writing any translation', () => {
      edges.set('first', 250)
      edges.set('second', 220)
      render(<UserMessageBubble.Group>
        <UserMessageBubble fit>first</UserMessageBubble>
        <UserMessageBubble fit>second</UserMessageBubble>
      </UserMessageBubble.Group>)
      const first = screen.getByText('first')
      const second = screen.getByText('second')
      vi.spyOn(first, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 0))
      vi.spyOn(second, 'getBoundingClientRect').mockImplementation(() => {
        expect(first.style.transform).toBe('')
        return new DOMRect(100, 0)
      })
      deliver(200)
      expect(first.style.transform).toBe('translateX(50px)')
      expect(second.style.transform).toBe('translateX(80px)')
    })

    it('refits mounted lines on font changes and ignores unrelated body styles', async () => {
      const fonts = new EventTarget()
      Object.defineProperty(document, 'fonts', { configurable: true, value: fonts })
      const style = document.body.style
      try {
        const { view, block } = renderFitted('text')
        observe.mockClear()
        style.setProperty('--test-color', 'blue')
        await Promise.resolve()
        expect(observe).not.toHaveBeenCalled()
        style.setProperty('--dsh-font-family-code', 'monospace')
        await Promise.resolve()
        expect(observe).toHaveBeenCalledExactlyOnceWith(block)
        fonts.dispatchEvent(new Event('loadingdone'))
        expect(observe).toHaveBeenCalledTimes(2)
        view.unmount()
        fonts.dispatchEvent(new Event('loadingdone'))
        expect(targets.size).toBe(0)
      } finally {
        style.removeProperty('--test-color')
        style.removeProperty('--dsh-font-family-code')
        Reflect.deleteProperty(document, 'fonts')
      }
    })

    it('disconnects and removes the fit on unmount', () => {
      edges.set('text', 250)
      const { view, block } = renderFitted('text')
      deliver(200)
      view.unmount()
      expect(targets.size).toBe(0)
      expect(block.style.transform).toBe('')
    })
  })
})
