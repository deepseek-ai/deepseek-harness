// @vitest-environment jsdom
/** Slot DOM lookup, geometry, overlays, and picker behavior. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SlotHighlightController, SlotOverlayController, SlotPickerSession, describeTarget,
  findTargetElements, isInspectorUiNode, pickTargetAtPoint, resolveSlotTarget, revealOccurrence, selectorOf,
} from '../src/client/slot-dom.ts'

let cleanups: (() => void)[] = []

beforeEach(() => {
  document.body.replaceChildren()
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 })
  vi.stubGlobal('matchMedia', () => ({ matches: false }) as MediaQueryList)
})

afterEach(() => {
  for (const cleanup of cleanups) cleanup()
  cleanups = []
  document.body.replaceChildren()
  document.documentElement.removeAttribute('data-slot-inspector-picking')
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: undefined })
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function appSlot(name = 't.slot'): { anchor: HTMLElement; content: HTMLElement } {
  const anchor = document.createElement('div')
  anchor.setAttribute('data-slot', name)
  anchor.setAttribute('data-plugin', '@deepseek-ai/dsh-t.slot')
  const content = document.createElement('div')
  anchor.append(content)
  document.body.append(anchor)
  return { anchor, content }
}

describe('slot DOM lookup', () => {
  it('resolves the nearest target outside the inspector UI', () => {
    const { anchor, content } = appSlot()
    const inner = document.createElement('span')
    content.append(inner)
    expect(resolveSlotTarget(inner)?.target).toEqual({ type: 'slot', name: 't.slot' })
    expect(findTargetElements({ type: 'slot', name: 't.slot' })).toEqual([anchor])
    const factory = document.createElement('div')
    factory.setAttribute('data-slot-factory', 't.factory')
    factory.append(inner)
    document.body.append(factory)
    expect(resolveSlotTarget(inner)?.target).toEqual({ type: 'factory', name: 't.factory' })
    expect(selectorOf({ type: 'factory', name: 't.factory' })).toBe('[data-slot-factory="t.factory"]')
  })

  it('excludes both inspector surfaces and describes occurrences', () => {
    const panel = document.createElement('section')
    panel.setAttribute('data-inspector-panel', '')
    const slotPanel = document.createElement('section')
    slotPanel.setAttribute('data-slot-inspector-panel', '')
    const hidden = document.createElement('div')
    hidden.setAttribute('data-slot', 'panel.slot')
    panel.append(hidden)
    const hiddenSlot = document.createElement('div')
    hiddenSlot.setAttribute('data-slot', 'panel.slot')
    slotPanel.append(hiddenSlot)
    document.body.append(panel, slotPanel)
    expect(resolveSlotTarget(hidden)).toBeUndefined()
    expect(findTargetElements({ type: 'slot', name: 'panel.slot' })).toEqual([])
    expect(isInspectorUiNode(hidden)).toBe(true)
    expect(isInspectorUiNode(document.body)).toBe(false)

    const { anchor } = appSlot()
    const description = describeTarget({ type: 'slot', name: 't.slot' })
    expect(description).toHaveLength(1)
    expect(description[0]?.element).toBe(anchor)
    expect(description[0]?.plugin).toBe('@deepseek-ai/dsh-t.slot')
    anchor.removeAttribute('data-plugin')
    expect(describeTarget({ type: 'slot', name: 't.slot' })[0]?.plugin).toBeUndefined()
  })

  it('picks the declaration under a viewport point', () => {
    const { content } = appSlot()
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => content })
    expect(pickTargetAtPoint(15, 25)?.target).toEqual({ type: 'slot', name: 't.slot' })
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => null })
    expect(pickTargetAtPoint(0, 0)).toBeUndefined()
  })

  it('reveals an occurrence and reports a missing one', () => {
    const { anchor, content } = appSlot()
    const target = { type: 'slot', name: 't.slot' } as const
    anchor.style.display = 'contents'
    const scroll = vi.fn()
    Object.defineProperty(content, 'scrollIntoView', { configurable: true, value: scroll })
    expect(revealOccurrence(target, anchor)).toBe(true)
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ block: 'center' }))
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'instant' }))
    expect(revealOccurrence(target, document.createElement('div'))).toBe(false)
    expect(revealOccurrence({ type: 'slot', name: 'missing' }, anchor)).toBe(false)
  })

  it('signals reader intent before forcing an occurrence into view', () => {
    const scroller = document.createElement('div')
    scroller.style.overflowY = 'auto'
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 100 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 40 })
    const anchor = document.createElement('div')
    anchor.setAttribute('data-slot', 't.slot')
    const content = document.createElement('div')
    anchor.append(content)
    scroller.append(anchor)
    document.body.append(scroller)
    const scroll = vi.fn()
    Object.defineProperty(content, 'scrollIntoView', { configurable: true, value: scroll })
    const wheel = vi.fn()
    scroller.addEventListener('wheel', wheel)
    expect(revealOccurrence({ type: 'slot', name: 't.slot' }, anchor)).toBe(true)
    expect(wheel).toHaveBeenCalledTimes(1)
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'instant' }))
  })
})

describe('overlay resources', () => {
  it('flashes every or one occurrence and removes markers on dispose', () => {
    const { anchor, content } = appSlot()
    const second = appSlot()
    const controller = new SlotHighlightController()
    cleanups.push(() => { controller.dispose() })
    expect(controller.flash({ type: 'slot', name: 't.slot' })).toBe(true)
    expect(document.querySelectorAll('[data-slot-inspector-flash]')).toHaveLength(2)
    expect(content.getAttribute('data-slot-inspector-flash')).toBe('t.slot')
    expect(anchor.hasAttribute('data-slot-inspector-flash')).toBe(false)
    expect(controller.flash({ type: 'slot', name: 't.slot' }, second.anchor)).toBe(true)
    expect(second.content.getAttribute('data-slot-inspector-flash')).toBe('t.slot')
    expect(second.anchor.hasAttribute('data-slot-inspector-flash')).toBe(false)
    expect(controller.flash({ type: 'slot', name: 't.slot' }, document.createElement('div'))).toBe(false)
    expect(controller.flash({ type: 'slot', name: 'missing.slot' })).toBe(false)
    controller.dispose()
    expect(document.querySelector('[data-slot-inspector-flash]')).toBeNull()
  })

  it('uses the shorter flash with reduced motion', () => {
    vi.useFakeTimers()
    vi.stubGlobal('matchMedia', () => ({ matches: true }) as MediaQueryList)
    appSlot()
    const controller = new SlotHighlightController()
    cleanups.push(() => { controller.dispose() })
    expect(controller.flash({ type: 'slot', name: 't.slot' })).toBe(true)
    expect(document.querySelector('[data-slot-inspector-flash]')).not.toBeNull()
    vi.advanceTimersByTime(349)
    expect(document.querySelector('[data-slot-inspector-flash]')).not.toBeNull()
    vi.advanceTimersByTime(1)
    expect(document.querySelector('[data-slot-inspector-flash]')).toBeNull()
  })

  it('draws bounds, hover, and selection and removes the scene layer', () => {
    const { anchor, content } = appSlot()
    const factory = document.createElement('div')
    factory.setAttribute('data-slot-factory', 't.factory')
    const factoryContent = document.createElement('div')
    factory.append(factoryContent)
    document.body.append(factory)

    const overlay = new SlotOverlayController()
    cleanups.push(() => { overlay.dispose() })
    overlay.setScene({ boxes: true })
    overlay.start()
    overlay.start()
    overlay.setScene({ boxes: true })
    expect(document.querySelectorAll('[data-slot-inspector-box]')).toHaveLength(2)
    expect(content.getAttribute('data-slot-inspector-box')).toBe('t.slot')
    expect(anchor.hasAttribute('data-slot-inspector-box')).toBe(false)
    expect(content.getAttribute('data-slot-inspector-kind')).toBe('slot')
    expect(content.getAttribute('data-slot-inspector-tone')).toBe('0')
    expect(factoryContent.getAttribute('data-slot-inspector-box')).toBe('t.factory')
    expect(factoryContent.getAttribute('data-slot-inspector-kind')).toBe('factory')
    expect(content.getAttribute('data-slot-inspector-label')).toBe('dsh-t.slot · t.slot')
    expect(factoryContent.getAttribute('data-slot-inspector-label')).toBe('Factory · t.factory')
    expect(content.style.getPropertyValue('--slot-inspector-anchor-name')).toMatch(/^--slot-inspector-box-/)
    const children = document.body.children.length

    overlay.setScene({ boxes: false, selected: { type: 'slot', name: 't.slot' }, hover: { type: 'slot', name: 't.slot' } })
    expect(content.getAttribute('data-slot-inspector-selected')).toBe('t.slot')
    expect(content.hasAttribute('data-slot-inspector-box')).toBe(false)
    expect(content.hasAttribute('data-slot-inspector-hover')).toBe(false)
    expect(content.getAttribute('data-slot-inspector-label')).toBe('dsh-t.slot · t.slot')
    expect(factoryContent.hasAttribute('data-slot-inspector-selected')).toBe(false)
    expect(factoryContent.hasAttribute('data-slot-inspector-label')).toBe(false)
    expect(document.body.children.length).toBe(children)

    overlay.setScene({ boxes: false, hover: { type: 'slot', name: 't.slot' } })
    expect(content.getAttribute('data-slot-inspector-hover')).toBe('t.slot')
    expect(content.hasAttribute('data-slot-inspector-selected')).toBe(false)

    overlay.dispose()
    expect(content.hasAttribute('data-slot-inspector-hover')).toBe(false)
    expect(content.hasAttribute('data-slot-inspector-label')).toBe(false)
    expect(content.style.getPropertyValue('--slot-inspector-anchor-name')).toBe('')
    expect(factoryContent.hasAttribute('data-slot-inspector-box')).toBe(false)
    overlay.setScene({ boxes: true })
    expect(content.hasAttribute('data-slot-inspector-box')).toBe(false)
  })

  it('refreshes all-bounds markers on the interval and after clicked idle work', () => {
    vi.useFakeTimers()
    const original = appSlot()
    const overlay = new SlotOverlayController()
    cleanups.push(() => { overlay.dispose() })
    overlay.start()
    overlay.setScene({ boxes: true })
    expect(original.content.getAttribute('data-slot-inspector-box')).toBe('t.slot')
    const intervalAdded = appSlot()
    expect(intervalAdded.content.hasAttribute('data-slot-inspector-box')).toBe(false)
    vi.advanceTimersByTime(999)
    expect(intervalAdded.content.hasAttribute('data-slot-inspector-box')).toBe(false)
    vi.advanceTimersByTime(1)
    expect(intervalAdded.content.getAttribute('data-slot-inspector-box')).toBe('t.slot')

    const callbacks: IdleRequestCallback[] = []
    vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
      callbacks.push(callback)
      return callbacks.length
    })
    vi.stubGlobal('cancelIdleCallback', () => {})
    const clickAdded = appSlot()
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(clickAdded.content.hasAttribute('data-slot-inspector-box')).toBe(false)
    expect(callbacks).toHaveLength(1)
    const refresh = callbacks[0]
    refresh?.({ didTimeout: false, timeRemaining: () => 10 })
    expect(clickAdded.content.getAttribute('data-slot-inspector-box')).toBe('t.slot')

    overlay.setScene({ boxes: false })
    const offAdded = appSlot()
    vi.advanceTimersByTime(2000)
    expect(offAdded.content.hasAttribute('data-slot-inspector-box')).toBe(false)
    expect(intervalAdded.content.hasAttribute('data-slot-inspector-box')).toBe(false)
  })

  it('narrows hover markers to the exact occurrence when provided', () => {
    const first = appSlot()
    const second = appSlot()
    const overlay = new SlotOverlayController()
    cleanups.push(() => { overlay.dispose() })
    overlay.start()
    overlay.setScene({
      boxes: false,
      hover: { type: 'slot', name: 't.slot' },
      hoverAnchor: second.anchor,
    })
    expect(first.content.hasAttribute('data-slot-inspector-hover')).toBe(false)
    expect(second.content.getAttribute('data-slot-inspector-hover')).toBe('t.slot')
    overlay.setScene({ boxes: false, hover: { type: 'slot', name: 't.slot' } })
    expect(first.content.getAttribute('data-slot-inspector-hover')).toBe('t.slot')
    expect(second.content.getAttribute('data-slot-inspector-hover')).toBe('t.slot')
  })

  it('narrows the selected marker to one occurrence index', () => {
    const first = appSlot()
    const second = appSlot()
    const overlay = new SlotOverlayController()
    cleanups.push(() => { overlay.dispose() })
    overlay.start()
    overlay.setScene({
      boxes: false,
      selected: { type: 'slot', name: 't.slot' },
      selectedAnchor: second.anchor,
    })
    expect(first.content.hasAttribute('data-slot-inspector-selected')).toBe(false)
    expect(second.content.getAttribute('data-slot-inspector-selected')).toBe('t.slot')
    expect(first.content.hasAttribute('data-slot-inspector-label')).toBe(false)
    expect(second.content.getAttribute('data-slot-inspector-label')).toBe('dsh-t.slot · t.slot')
    overlay.setScene({
      boxes: false,
      selected: { type: 'slot', name: 't.slot' },
      selectedAnchor: document.createElement('div'),
    })
    expect(document.querySelector('[data-slot-inspector-selected]')).toBeNull()
    expect(second.content.hasAttribute('data-slot-inspector-label')).toBe(false)
    overlay.setScene({
      boxes: false,
      selected: { type: 'slot', name: 't.slot' },
      selectedAnchor: second.anchor,
      hover: { type: 'slot', name: 't.slot' },
    })
    expect(first.content.getAttribute('data-slot-inspector-hover')).toBe('t.slot')
    expect(second.content.getAttribute('data-slot-inspector-selected')).toBe('t.slot')
  })

  it('marks rendered boxes through inline display contents without filtering hidden boxes', () => {
    const anchor = document.createElement('div')
    anchor.setAttribute('data-slot', 'hidden.slot')
    const hidden = document.createElement('div')
    hidden.style.display = 'none'
    const invisible = document.createElement('div')
    invisible.style.visibility = 'hidden'
    const contents = document.createElement('div')
    contents.style.display = 'contents'
    const leaf = document.createElement('div')
    contents.append(leaf)
    anchor.append(hidden, invisible, contents)
    document.body.append(anchor)
    const overlay = new SlotOverlayController()
    cleanups.push(() => { overlay.dispose() })
    overlay.start()
    overlay.setScene({ boxes: true })
    expect(document.querySelectorAll('[data-slot-inspector-box]')).toHaveLength(3)
    expect(leaf.getAttribute('data-slot-inspector-box')).toBe('hidden.slot')
    expect(hidden.getAttribute('data-slot-inspector-box')).toBe('hidden.slot')
    expect(invisible.getAttribute('data-slot-inspector-box')).toBe('hidden.slot')
    expect(contents.hasAttribute('data-slot-inspector-box')).toBe(false)
    expect(hidden.getAttribute('data-slot-inspector-label')).toBe('hidden.slot')
  })

  it('discovers boxes without reading computed styles', () => {
    const { anchor } = appSlot()
    const first = document.createElement('div')
    const contents = document.createElement('div')
    contents.style.display = 'contents'
    const second = document.createElement('div')
    contents.append(second)
    anchor.append(first, contents)
    const computed = vi.spyOn(window, 'getComputedStyle')
    const overlay = new SlotOverlayController()
    cleanups.push(() => { overlay.dispose() })
    overlay.start()
    overlay.setScene({ boxes: true })
    expect(first.getAttribute('data-slot-inspector-box')).toBe('t.slot')
    expect(second.getAttribute('data-slot-inspector-box')).toBe('t.slot')
    expect(computed).not.toHaveBeenCalled()
  })

  it('labels the rendered HTML host of SVG boxes', () => {
    const host = document.createElement('span')
    const anchor = document.createElement('div')
    anchor.setAttribute('data-slot-factory', 'icon.factory')
    anchor.style.display = 'contents'
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    anchor.append(svg)
    host.append(anchor)
    document.body.append(host)
    const overlay = new SlotOverlayController()
    cleanups.push(() => { overlay.dispose() })
    overlay.start()
    overlay.setScene({ boxes: false, hover: { type: 'factory', name: 'icon.factory' } })
    expect(host.getAttribute('data-slot-inspector-hover')).toBe('icon.factory')
    expect(host.getAttribute('data-slot-inspector-label')).toBe('Factory · icon.factory')
    expect(anchor.hasAttribute('data-slot-inspector-hover')).toBe(false)
    expect(svg.hasAttribute('data-slot-inspector-hover')).toBe(false)
  })

  it('does not observe Slot DOM changes after marking a scene', async () => {
    vi.useFakeTimers()
    const { content } = appSlot()
    const overlay = new SlotOverlayController()
    cleanups.push(() => { overlay.dispose() })
    overlay.start()
    overlay.setScene({ boxes: false, hover: { type: 'slot', name: 't.slot' } })
    expect(content.hasAttribute('data-slot-inspector-hover')).toBe(true)
    const added = appSlot()
    content.classList.add('changed')
    await Promise.resolve()
    vi.advanceTimersByTime(200)
    expect(added.content.hasAttribute('data-slot-inspector-hover')).toBe(false)
    expect(content.getAttribute('data-slot-inspector-hover')).toBe('t.slot')
  })

  it('picks a target, exits, suppresses the underlying click, and cancels with Escape', () => {
    const { anchor, content } = appSlot()
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => content })
    const picked = vi.fn()
    const cancelled = vi.fn()
    const hovered = vi.fn()
    const session = new SlotPickerSession({ onPick: picked, onCancel: cancelled, onHover: hovered })
    cleanups.push(() => { session.dispose() })
    session.start()
    expect(document.documentElement.hasAttribute('data-slot-inspector-picking')).toBe(true)
    content.dispatchEvent(new MouseEvent('pointermove', { clientX: 15, clientY: 25, bubbles: true }))
    expect(hovered).toHaveBeenLastCalledWith({ target: { type: 'slot', name: 't.slot' }, anchor })
    const underlying = vi.fn()
    content.addEventListener('click', underlying)
    window.dispatchEvent(new MouseEvent('click', { clientX: 15, clientY: 25, button: 0, cancelable: true }))
    expect(picked).toHaveBeenCalledWith({ type: 'slot', name: 't.slot' })
    expect(underlying).not.toHaveBeenCalled()
    expect(document.documentElement.hasAttribute('data-slot-inspector-picking')).toBe(false)

    const second = new SlotPickerSession({ onPick: picked, onCancel: cancelled })
    cleanups.push(() => { second.dispose() })
    second.start()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(cancelled).toHaveBeenCalledTimes(1)
    expect(document.documentElement.hasAttribute('data-slot-inspector-picking')).toBe(false)

    const third = new SlotPickerSession({ onPick: picked, onCancel: cancelled })
    cleanups.push(() => { third.dispose() })
    third.start()
    window.dispatchEvent(new Event('blur'))
    expect(cancelled).toHaveBeenCalledTimes(2)
  })

  it('keeps the inspector panel interactive while picking', () => {
    const panel = document.createElement('section')
    panel.setAttribute('data-slot-inspector-panel', '')
    const inner = document.createElement('div')
    panel.append(inner)
    document.body.append(panel)
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => {
        throw new Error('panel pointer coordinates must not resolve to the page')
      },
    })
    const picked = vi.fn()
    const cancelled = vi.fn()
    const session = new SlotPickerSession({ onPick: picked, onCancel: cancelled })
    cleanups.push(() => { session.dispose() })
    session.start()
    inner.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 2, clientY: 2 }))
    expect(picked).not.toHaveBeenCalled()
    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    inner.dispatchEvent(click)
    expect(click.defaultPrevented).toBe(false)
    expect(picked).not.toHaveBeenCalled()
    const key = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true })
    inner.dispatchEvent(key)
    expect(key.defaultPrevented).toBe(false)
    expect(cancelled).not.toHaveBeenCalled()
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    inner.dispatchEvent(escape)
    expect(escape.defaultPrevented).toBe(true)
    expect(cancelled).toHaveBeenCalledTimes(1)
    expect(document.documentElement.hasAttribute('data-slot-inspector-picking')).toBe(false)
  })
})
