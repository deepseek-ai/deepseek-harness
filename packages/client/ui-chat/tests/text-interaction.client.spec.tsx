// @vitest-environment jsdom
import { createRef, useCallback, useMemo, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { MarkdownDelegateProvider } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useTextInteraction } from '../src/client/chat/text-interaction.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TextInteractionBinding } from '../src/client/chat/text-interaction.ts'
import type { TextInteractionGesture, TextInteractionRequest } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { brandString } from '@deepseek-ai/dsh-brand'

const rect = (left: number, top: number, width: number, height: number): DOMRect => new DOMRect(left, top, width, height)
let selectionRect = rect(100, 120, 40, 20)
let selectionFragments: DOMRect[] | undefined
let resize: () => void

beforeEach(() => {
  selectionRect = rect(100, 120, 40, 20)
  selectionFragments = undefined
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe() {}
    disconnect() {}
  })
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => selectionRect })
  Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => {
    const fragments = selectionFragments ?? [selectionRect]
    return Object.assign(fragments, { item: (index: number) => fragments[index] ?? null })
  } })
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.dataset.surface !== undefined) return rect(0, 0, 80, 30)
    if (this.dataset.viewport !== undefined) return rect(20, 80, 400, 300)
    return rect(40, 100, 300, 500)
  })
})

afterEach(() => {
  cleanup()
  window.getSelection()?.removeAllRanges()
  Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
  Reflect.deleteProperty(Range.prototype, 'getClientRects')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function Area({ id = 'action', admit, onBinding, enabled = true, composer = false, withReader = true }: {
  withReader?: boolean
  enabled?: boolean
  composer?: boolean
  id?: string
  admit?: (request: TextInteractionRequest) => void
  onBinding?: (binding: TextInteractionBinding) => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const ids = useMemo(() => enabled ? [id] : [], [enabled, id])
  const dispatch = useCallback((gesture: TextInteractionGesture): string | null => {
    if (!enabled) return null
    let opened = false
    const request: TextInteractionRequest = { ...gesture, sessionId: brandString<SessionId>(id), open: () => { opened = true } }
    if (admit === undefined) { if (request.trigger === 'selection') request.open() }
    else admit(request)
    return opened ? id : null
  }, [id, admit, enabled])
  const interaction = useTextInteraction(root, surface, dispatch, ids)
  onBinding?.(interaction)
  return <div data-viewport="" data-conversation-scroll="" style={{ overflowX: 'auto', overflowY: 'auto' }}>
    <div ref={root} data-area={id} data-chat-turn="1" style={{ position: 'relative' }}>
      <MarkdownDelegateProvider selectionRef={withReader ? interaction.selectionRef : undefined}>
        <p data-text-interaction-source="">Hello {id}</p>
        <p data-text-interaction-source="">Other text</p>
      </MarkdownDelegateProvider>
      <div ref={surface} data-surface="" style={{ position: 'absolute', visibility: 'hidden' }}>
        {interaction.active?.id === id && <button onPointerDown={(event) => { event.preventDefault() }}
          onClick={interaction.dismiss}>{id}</button>}
      </div>
    </div>
    {composer && <div data-composer-seat="">Composer and dock</div>}
  </div>
}

function select(source: Element) {
  const range = document.createRange()
  range.selectNodeContents(source)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  fireEvent(document, new Event('selectionchange'))
  return selection
}

async function layout() {
  await act(async () => { resize(); await new Promise(resolve => requestAnimationFrame(resolve)) })
}

describe('area text interactions', () => {
  it('waits for pointer and keyboard selection to finish', () => {
    const view = render(<Area />)
    const source = view.container.querySelector('[data-text-interaction-source]')!
    fireEvent.pointerDown(source, { button: 0 })
    select(source)
    expect(view.queryByRole('button')).toBeNull()
    fireEvent.pointerUp(document)
    expect(view.getByRole('button', { name: 'action' })).toBeTruthy()
    // Shift + navigation arrow enters keyboard selection until Shift releases
    fireEvent.keyDown(source, { key: 'ArrowRight', metaKey: true, shiftKey: true })
    expect(view.queryByRole('button')).toBeNull()
    fireEvent.keyUp(source, { key: 'Shift' })
    expect(view.getByRole('button', { name: 'action' })).toBeTruthy()

    fireEvent.keyDown(source, { key: 'Shift', shiftKey: true })
    expect(view.queryByRole('button')).toBeNull()
    const range = window.getSelection()!.getRangeAt(0)
    range.setEnd(source.firstChild!, 3)
    fireEvent(document, new Event('selectionchange'))
    fireEvent.keyUp(source, { key: 'Shift' })
    expect(view.getByRole('button')).toBeTruthy()
  })

  it('closes outside without clearing selection or reopening on scroll and resize', async () => {
    const view = render(<><Area /><button>Outside</button></>)
    const selection = select(view.container.querySelector('[data-text-interaction-source]')!)
    const action = view.getByRole('button', { name: 'action' })
    fireEvent.pointerDown(action, { button: 0 })
    expect(view.getByRole('button', { name: 'action' })).toBeTruthy()
    fireEvent.pointerDown(view.getByRole('button', { name: 'Outside' }), { button: 0 })
    expect(view.queryByRole('button', { name: 'action' })).toBeNull()
    expect(selection.toString()).toBe('Hello action')
    fireEvent.pointerUp(document)
    fireEvent(document, new Event('selectionchange'))
    fireEvent.scroll(view.container.querySelector('[data-viewport]')!)
    await layout()
    expect(view.queryByRole('button', { name: 'action' })).toBeNull()
  })

  it('opens for a paragraph selection that ends at the element after the source', () => {
    const admitted: string[] = []
    const view = render(<Area admit={(request) => { admitted.push(request.readText() ?? ''); request.open() }} />)
    const source = view.container.querySelectorAll('[data-text-interaction-source]')[1]!
    const range = document.createRange()
    range.setStart(source.firstChild!, 0)
    range.setEnd(view.container.querySelector('[data-surface]')!, 0)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    fireEvent(document, new Event('selectionchange'))
    expect(admitted).toEqual(['Other text'])
    expect(view.getByRole('button', { name: 'action' })).toBeTruthy()

    fireEvent.pointerDown(source, { button: 0 })
    expect(view.queryByRole('button', { name: 'action' })).toBeNull()
    fireEvent.pointerUp(document)
    fireEvent(document, new Event('selectionchange'))
    expect(view.queryByRole('button', { name: 'action' })).toBeNull()
    expect(admitted).toEqual(['Other text'])
  })

  it('dismisses on Escape, cancellation and blur', () => {
    const view = render(<Area />)
    const sources = view.container.querySelectorAll('[data-text-interaction-source]')
    select(sources[0]!)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(view.queryByRole('button')).toBeNull()
    select(sources[1]!)
    fireEvent.pointerCancel(document)
    expect(view.queryByRole('button')).toBeNull()
    select(sources[0]!)
    fireEvent.blur(window)
    expect(view.queryByRole('button')).toBeNull()
  })

  it('places in content coordinates, flips above at the bottom and restores after scrolling offscreen', async () => {
    const view = render(<Area />)
    select(view.container.querySelector('[data-text-interaction-source]')!)
    const surface = view.container.querySelector<HTMLElement>('[data-surface]')!
    expect(surface.parentElement?.dataset.area).toBe('action')
    expect(surface.style.left).toBe('60px')
    expect(surface.style.top).toBe('48px')
    selectionRect = rect(100, 330, 40, 20)
    await layout()
    expect(surface.style.top).toBe('192px')
    selectionRect = rect(100, 10, 40, 20)
    fireEvent.scroll(view.container.querySelector('[data-viewport]')!)
    await layout()
    expect(view.queryByRole('button')).toBeNull()
    expect(surface.querySelector('button')).not.toBeNull()
    selectionRect = rect(100, 120, 40, 20)
    fireEvent.scroll(view.container.querySelector('[data-viewport]')!)
    await layout()
    expect(view.getByRole('button')).toBeTruthy()
    expect(surface.style.top).toBe('48px')
    selectionFragments = []
    await layout()
    expect(surface.style.left).toBe('60px')
  })

  it('follows the true active end across wrapped and formatted text, hides when the endpoint leaves view, and clamps at column edges', async () => {
    const view = render(<Area />)
    const line = [rect(160, 120, 20, 20), rect(180, 118, 65, 24), rect(245, 121, 75, 18)]
    const nextLine = rect(60, 145, 70, 22)
    const singleLineBlockWrapper = rect(60, 145, 260, 22)
    const multilineBox = rect(60, 91, 260, 78)
    selectionFragments = [rect(340, 100, 0, 20), rect(340, 100, 20, 0), multilineBox, singleLineBlockWrapper, ...line, nextLine]
    const source = view.container.querySelector('[data-text-interaction-source]')!
    select(source)
    const surface = view.getByRole('button').parentElement!
    expect(surface.style.left).toBe('50px')
    expect(surface.style.top).toBe('75px')

    // True forward endpoint scrolled below visible bottom hides the pill instead of floating mid-selection
    selectionFragments = [rect(160, 350, 100, 20), rect(60, 385, 70, 22)]
    await layout()
    expect(view.queryByRole('button')).toBeNull()

    // Single formatted line clamps horizontally against right column edge
    selectionFragments = line
    await layout()
    expect(view.getByRole('button')).toBeTruthy()
    expect(surface.style.left).toBe('220px')
    expect(surface.style.top).toBe('50px')

    // Inline stacked fraction (`Let \frac{a}{b} done`) keeps horizontal prose neighbors instead of dropping them
    selectionFragments = [
      rect(60, 120, 30, 20),
      rect(95, 117, 12, 25),
      rect(95, 118, 12, 10),
      rect(95, 119, 12, 10),
      rect(95, 117, 12, 10),
      rect(95, 132, 12, 10),
      rect(112, 120, 48, 20),
    ]
    await layout()
    expect(surface.style.left).toBe('80px')
    expect(surface.style.top).toBe('48px')

    // Long unwrapped single-line code with 600 highlighted tokens resolves endpoint quickly and clamps within visible.right,
    // while tokens scrolled completely past an inner horizontal scroller's bounds hide the pill
    selectionFragments = Array.from({ length: 600 }, (_, index) => rect(40 + index * 20, 120, 20, 20))
    await layout()
    expect(view.getByRole('button')).toBeTruthy()
    expect(surface.style.left).toBe('220px')

    selectionFragments = [rect(360, 120, 60, 20)]
    await layout()
    expect(view.queryByRole('button')).toBeNull()

    selectionFragments = [rect(-400, 120, 700, 20)]
    await layout()
    expect(view.getByRole('button')).toBeTruthy()

    // Backward selection filters out multiline wrapper boxes and anchors above the first line's left edge
    selectionFragments = [multilineBox, ...line, nextLine]
    window.getSelection()!.setBaseAndExtent(source.firstChild!, 5, source.firstChild!, 0)
    fireEvent(document, new Event('selectionchange'))
    await layout()
    expect(surface.style.left).toBe('80px')
    expect(surface.style.top).toBe('-20px')

    // Backward selection whose active first-line fragment scrolls completely left of visible.left hides the pill
    selectionFragments = [rect(-180, 120, 120, 20)]
    await layout()
    expect(view.queryByRole('button')).toBeNull()

    // Backward selection near top-left flips below and clamps to left column edge
    selectionFragments = [rect(55, 100, 40, 20), nextLine]
    await layout()
    expect(surface.style.left).toBe('0px')
    expect(surface.style.top).toBe('28px')

    // Inner scroll containers (<pre> / QuotePreview) clip visibility without shrinking surface maxHeight or squashing top onto the line
    const innerPre = document.createElement('pre')
    innerPre.style.overflowX = 'auto'
    innerPre.style.overflowY = 'auto'
    const innerSpan = document.createElement('span')
    innerSpan.textContent = 'const x = 1;'
    innerPre.append(innerSpan)
    innerPre.getBoundingClientRect = () => rect(60, 120, 120, 24)
    source.replaceChildren(innerPre)
    selectionFragments = [rect(70, 122, 60, 20)]
    const preRange = document.createRange()
    preRange.selectNodeContents(innerSpan.firstChild!)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(preRange)
    fireEvent(document, new Event('selectionchange'))
    await layout()
    expect(view.getByRole('button')).toBeTruthy()
    expect(surface.style.maxHeight).toBe('300px')
    expect(surface.style.top).toBe('50px')

    selectionFragments = [rect(200, 122, 40, 20)]
    await layout()
    expect(view.queryByRole('button')).toBeNull()

    selectionFragments = [rect(70, 160, 40, 20)]
    await layout()
    expect(view.queryByRole('button')).toBeNull()

    // Zero-dimension-only fragments and null getSelection() hide the surface cleanly
    selectionFragments = [rect(100, 120, 0, 20)]
    await layout()
    expect(view.queryByRole('button')).toBeNull()
    vi.spyOn(document, 'getSelection').mockReturnValueOnce(null)
    fireEvent(document, new Event('selectionchange'))
    expect(view.queryByRole('button')).toBeNull()
  })

  it('hides behind the composer and its dock, restores on resize, and keeps explicit dismissal final', async () => {
    const view = render(<Area composer />)
    const composer = view.container.querySelector<HTMLElement>('[data-composer-seat]')!
    let composerTop = 260
    composer.getBoundingClientRect = () => rect(20, composerTop, 400, 380 - composerTop)
    const source = view.container.querySelector('[data-text-interaction-source]')!
    const selection = select(source)
    const surface = view.container.querySelector<HTMLElement>('[data-surface]')!
    const action = surface.querySelector('button')!
    selectionRect = rect(100, 280, 40, 20)
    await layout()
    expect(surface.style.visibility).toBe('hidden')
    expect(surface.querySelector('button')).toBe(action)
    expect(selection.toString()).toBe('Hello action')
    composerTop = 330
    await layout()
    expect(view.getByRole('button')).toBe(action)
    composerTop = 260
    await layout()
    expect(surface.style.visibility).toBe('hidden')
    fireEvent.pointerDown(composer, { button: 0 })
    composerTop = 330
    await layout()
    expect(surface.querySelector('button')).toBeNull()
  })

  it('invalidates changed, disabled and removed sources, including across multi-source selections', async () => {
    let binding: TextInteractionBinding | undefined
    const view = render(<Area onBinding={(value) => { binding = value }} />)
    const sources = view.container.querySelectorAll<HTMLElement>('[data-text-interaction-source]')

    // Multi-source forward and backward selections anchor on the active endpoint source and join both sources
    act(() => {
      window.getSelection()!.setBaseAndExtent(sources[0]!.firstChild!, 0, sources[1]!.firstChild!, 5)
      document.dispatchEvent(new Event('selectionchange'))
    })
    expect(view.getByRole('button')).toBeTruthy()
    expect(binding!.readText()).toBe('Hello action\n\nOther')

    act(() => {
      window.getSelection()!.setBaseAndExtent(sources[1]!.firstChild!, 5, sources[0]!.firstChild!, 0)
      document.dispatchEvent(new Event('selectionchange'))
    })
    await layout()
    expect(view.getByRole('button')).toBeTruthy()
    expect(binding!.readText()).toBe('Hello action\n\nOther')

    // Hiding a participating source after selection settles invalidates the multi-source interaction
    sources[1]!.hidden = true
    await layout()
    expect(view.queryByRole('button')).toBeNull()
    sources[1]!.hidden = false

    // Unhiding an interleaved user steering row between two selected sources dismisses the pill without pointerdown,
    // while unrelated mutations before `sources[0]` or after `sources[1]` keep the pill alive without re-serializing
    const beforeSibling = document.createElement('div')
    beforeSibling.textContent = 'earlier turn'
    const foldedGap = document.createElement('div')
    foldedGap.hidden = true
    foldedGap.setAttribute('data-chat-flow-kind', 'steering')
    foldedGap.innerHTML = '<div data-message-bubble="" data-text-interaction-source="">interleaved user</div>'
    const secondWrap = document.createElement('div')
    const afterSibling = document.createElement('div')
    afterSibling.textContent = 'streaming tail'
    const area = view.container.querySelector('[data-area]')!
    area.insertBefore(beforeSibling, sources[0]!)
    area.insertBefore(foldedGap, sources[1]!)
    area.insertBefore(secondWrap, sources[1]!)
    secondWrap.append(sources[1]!)
    area.insertBefore(afterSibling, secondWrap.nextSibling)

    act(() => {
      window.getSelection()!.setBaseAndExtent(sources[0]!.firstChild!, 0, sources[1]!.firstChild!, 5)
      document.dispatchEvent(new Event('selectionchange'))
    })
    expect(view.getByRole('button')).toBeTruthy()
    // Unrelated mutations before `sources[0]`, after `sources[1]`, on `secondWrap`, and inside `sources[1]`
    beforeSibling.setAttribute('data-tick', '1')
    afterSibling.firstChild!.textContent = 'streaming token 2'
    secondWrap.setAttribute('data-wrap', '1')
    await layout()
    expect(view.getByRole('button')).toBeTruthy()
    // Mutating text inside `sources[1]` invalidates the active multi-source selection
    sources[1]!.firstChild!.textContent = 'Other mutated'
    await layout()
    expect(view.queryByRole('button')).toBeNull()
    sources[1]!.firstChild!.textContent = 'Other text'

    // Re-select across `sources[0]..sources[1]` and unhide `foldedGap` (interleaved user boundary)
    act(() => {
      window.getSelection()!.setBaseAndExtent(sources[0]!.firstChild!, 0, sources[1]!.firstChild!, 5)
      document.dispatchEvent(new Event('selectionchange'))
    })
    expect(view.getByRole('button')).toBeTruthy()
    foldedGap.hidden = false
    expect(binding!.readText()).toBeNull()
    await layout()
    expect(view.queryByRole('button', { name: 'action' })).toBeNull()
    foldedGap.remove()

    // Detail-mode selection (`data-chat-flow-kind="tool-call"`) opens and revalidates `toString()` on mutation
    const toolRow = document.createElement('div')
    toolRow.setAttribute('data-chat-flow-kind', 'tool-call')
    toolRow.innerHTML = '<div>tool output line</div>'
    area.append(toolRow)
    select(toolRow.firstElementChild!)
    expect(view.getByRole('button')).toBeTruthy()
    expect(binding!.readText()).toBe('tool output line')
    toolRow.firstElementChild!.firstChild!.textContent = 'tool output mutated'
    await layout()
    expect(view.queryByRole('button')).toBeNull()
    toolRow.remove()
    beforeSibling.remove()
    afterSibling.remove()

    select(sources[0]!)
    // Unrelated mutation in `sources[1]` while only `sources[0]` is selected keeps the single-source pill without recheck
    sources[1]!.setAttribute('data-unrelated', '1')
    await layout()
    expect(view.getByRole('button')).toBeTruthy()

    select(sources[0]!)
    const partialPre = document.createElement('pre')
    partialPre.textContent = '   \nkeep'
    sources[0]!.setAttribute('data-message-bubble', '')
    sources[0]!.replaceChildren(partialPre)
    act(() => {
      window.getSelection()!.setBaseAndExtent(partialPre.firstChild!, 0, partialPre.firstChild!, 3)
      document.dispatchEvent(new Event('selectionchange'))
    })
    expect(view.queryByRole('button')).toBeNull()
    sources[0]!.removeAttribute('data-message-bubble')
    sources[0]!.textContent = 'Changed text'
    select(sources[0]!)
    sources[0]!.firstChild!.textContent = 'Updated text'
    await layout()
    expect(view.queryByRole('button')).toBeNull()
    select(sources[1]!)
    sources[1]!.removeAttribute('data-text-interaction-source')
    await layout()
    expect(view.queryByRole('button')).toBeNull()
    select(sources[0]!)
    sources[0]!.remove()
    await layout()
    expect(view.queryByRole('button')).toBeNull()
  })

  it('isolates areas and removes listeners on unmount', () => {
    const view = render(<><Area id="first" /><Area id="second" /></>)
    const areas = view.container.querySelectorAll('[data-area]')
    select(areas[0]!.querySelector('[data-text-interaction-source]')!)
    expect(view.getByRole('button', { name: 'first' })).toBeTruthy()
    expect(view.queryByRole('button', { name: 'second' })).toBeNull()
    select(areas[1]!.querySelector('[data-text-interaction-source]')!)
    expect(view.queryByRole('button', { name: 'first' })).toBeNull()
    expect(view.getByRole('button', { name: 'second' })).toBeTruthy()
    view.unmount()
    fireEvent(document, new Event('selectionchange'))
    expect(document.querySelector('[data-surface]')).toBeNull()
  })

  it('leaves contextmenu defaults to the registrant and never reuses an unrelated selection', () => {
    const admit = vi.fn((request: TextInteractionRequest) => {
      if (request.trigger === 'contextmenu') { request.preventDefault(); request.open() }
    })
    const view = render(<Area admit={admit} />)
    const sources = view.container.querySelectorAll('[data-text-interaction-source]')
    select(sources[0]!)
    const same = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 110, clientY: 130 })
    fireEvent(sources[0]!, same)
    expect(same.defaultPrevented).toBe(true)
    expect(admit.mock.lastCall![0].readText()).toBe('Hello action')
    const other = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 110, clientY: 130 })
    fireEvent(sources[1]!, other)
    expect(admit.mock.lastCall![0].hasSelection).toBe(false)
    expect(admit.mock.lastCall![0].readText()).toBeNull()
    view.rerender(<Area />)
    expect(view.queryByRole('button')).toBeNull()
    const native = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 110, clientY: 130 })
    fireEvent(sources[0]!, native)
    expect(native.defaultPrevented).toBe(false)
    expect(view.queryByRole('button')).toBeNull()
  })
})


describe('text interaction lifecycle', () => {
  it('exposes DOM text only while the captured source remains usable', () => {
    let binding: TextInteractionBinding | undefined
    const view = render(<Area onBinding={(value) => { binding = value }} />)
    expect(binding!.readText()).toBeNull()
    const source = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    const selection = select(source)
    expect(binding!.readText()).toBe('Hello action')
    source.hidden = true
    expect(binding!.readText()).toBeNull()
    source.hidden = false
    source.removeAttribute('data-text-interaction-source')
    expect(binding!.readText()).toBeNull()
    source.setAttribute('data-text-interaction-source', '')
    const area = view.container.querySelector<HTMLElement>('[data-area]')!
    const areaParent = area.parentElement!
    area.remove()
    expect(binding!.readText()).toBeNull()
    areaParent.append(area)
    act(() => { binding!.clearSelection(); binding!.dismiss() })
    expect(selection.isCollapsed).toBe(true)
    expect(view.queryByRole('button')).toBeNull()
    expect(binding!.readText()).toBeNull()
    view.unmount()
    expect(binding!.readText()).toBeNull()
    binding!.clearSelection()
  })

  it('rejects captured text while the Markdown reader is detached and releases it on unmount', () => {
    let binding: TextInteractionBinding | undefined
    const view = render(<Area onBinding={(value) => { binding = value }} />)
    select(view.container.querySelector('[data-text-interaction-source]')!)
    const captured = binding!
    expect(captured.readText()).toBe('Hello action')
    expect(captured.selectionRef.current).not.toBeNull()
    view.rerender(<Area withReader={false} />)
    expect(captured.selectionRef.current).toBeNull()
    expect(captured.readText()).toBeNull()
    view.rerender(<Area />)
    expect(captured.readText()).toBe('Hello action')
    view.unmount()
    expect(captured.selectionRef.current).toBeNull()
    expect(captured.readText()).toBeNull()
  })

  it('supports an unmounted area', () => {
    const root = createRef<HTMLDivElement>()
    const surface = createRef<HTMLDivElement>()
    const hook = renderHook(() => useTextInteraction(root, surface, () => null, []))
    expect(hook.result.current.readText()).toBeNull()
    act(() => { hook.result.current.dismiss(); hook.result.current.clearSelection() })
  })

  it('dismisses a surface when its plugin unregisters', () => {
    const view = render(<Area />)
    select(view.container.querySelector('[data-text-interaction-source]')!)
    expect(view.getByRole('button')).toBeTruthy()
    view.rerender(<Area enabled={false} />)
    expect(view.queryByRole('button')).toBeNull()
  })

  it('opens context menus without cancelling defaults unless the consumer requests it', () => {
    let binding: TextInteractionBinding | undefined
    const view = render(<Area onBinding={(value) => { binding = value }} admit={(request) => { request.open() }} />)
    const source = view.container.querySelector('[data-text-interaction-source]')!
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    fireEvent(source, event)
    expect(event.defaultPrevented).toBe(false)
    expect(view.getByRole('button')).toBeTruthy()
    expect(binding!.readText()).toBeNull()
    // Menu focus may collapse browser selection without closing the captured interaction.
    view.getByRole('button').focus()
    fireEvent(document, new Event('selectionchange'))
    expect(view.getByRole('button')).toBeTruthy()
    fireEvent.contextMenu(view.getByRole('button'))
    expect(view.getByRole('button')).toBeTruthy()
  })

  it('keeps a focused selection action open and ignores unrelated keys', () => {
    const view = render(<Area />)
    const source = view.container.querySelector('[data-text-interaction-source]')!
    select(source)
    const button = view.getByRole('button')
    button.focus()
    fireEvent(document, new Event('selectionchange'))
    fireEvent.keyDown(button, { key: 'ArrowDown' })
    fireEvent.keyDown(document, { key: 'Shift' })
    fireEvent.keyUp(document, { key: 'a' })
    expect(view.getByRole('button')).toBeTruthy()
    button.blur()
    fireEvent.keyDown(source, { key: 'ArrowLeft' })
    fireEvent.keyDown(source, { key: 'Shift', shiftKey: true })
    fireEvent.keyUp(source, { key: 'ArrowLeft', shiftKey: true })
    expect(view.queryByRole('button')).toBeNull()
    fireEvent.keyUp(source, { key: 'Shift' })
  })

  it('does not admit blank or hidden selections, controls, or unmarked right-click targets', () => {
    const admit = vi.fn((request: TextInteractionRequest) => { request.open() })
    const view = render(<Area admit={admit} />)
    const source = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    source.textContent = '   '
    select(source)
    expect(admit).not.toHaveBeenCalled()
    source.textContent = 'visible words'
    source.style.display = 'none'
    select(source)
    expect(admit).not.toHaveBeenCalled()
    fireEvent.contextMenu(source)
    expect(admit).not.toHaveBeenCalled()
    source.style.display = ''
    source.innerHTML = '<button>control</button>'
    fireEvent.contextMenu(source.firstElementChild!)
    fireEvent.contextMenu(source.firstElementChild!.firstChild!)
    fireEvent.contextMenu(view.container.querySelector('[data-area]')!)
    expect(admit).not.toHaveBeenCalled()
  })

  it('invalidates folded ancestors and handles scaled positioning containers', async () => {
    const view = render(<Area />)
    const area = view.container.querySelector<HTMLElement>('[data-area]')!
    const source = area.querySelector('[data-text-interaction-source]')!
    Object.defineProperties(area, { offsetWidth: { value: 150 }, offsetHeight: { value: 250 } })
    select(source)
    const surface = area.querySelector<HTMLElement>('[data-surface]')!
    expect(surface.style.left).toBe('30px')
    expect(surface.style.top).toBe('24px')
    area.style.visibility = 'hidden'
    await layout()
    expect(view.queryByRole('button')).toBeNull()
  })

  it('keeps a context-menu point attached to its source through scrolling and reflow', async () => {
    const view = render(<Area admit={(request) => { if (request.trigger === 'contextmenu') request.open() }} />)
    const source = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!
    let sourceTop = 100
    source.getBoundingClientRect = () => rect(40, sourceTop, 300, 500)
    fireEvent.contextMenu(source, { clientX: 110, clientY: 130 })
    const surface = view.container.querySelector<HTMLElement>('[data-surface]')!
    expect(surface.style.top).toBe('39px')
    sourceTop = 80
    await layout()
    expect(surface.style.top).toBe('19px')
    source.scrollTop = 5
    fireEvent.scroll(source)
    await layout()
    expect(surface.style.top).toBe('14px')
  })

  it('cancels scheduled placement when an active area unmounts', () => {
    const view = render(<Area />)
    select(view.container.querySelector('[data-text-interaction-source]')!)
    fireEvent.scroll(view.container.querySelector('[data-viewport]')!)
    resize()
    view.unmount()
    expect(document.querySelector('[data-surface]')).toBeNull()
  })
})
