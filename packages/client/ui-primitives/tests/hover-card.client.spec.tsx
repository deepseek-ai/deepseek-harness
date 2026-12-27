// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HoverCard, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { POINTER_GRACE_MS } from '../src/client/pointer-grace.ts'

afterEach(cleanup)
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(any-hover: hover)' }))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

/** Anchor wrapper rect: the card positions from this (jsdom rects are all-zero by default). */
function stubAnchorRect(anchor: HTMLElement, rect: { top: number; right: number }): void {
  const wrapper = anchor.parentElement as HTMLElement
  wrapper.getBoundingClientRect = () => ({
    top: rect.top, right: rect.right, left: rect.right - 100, bottom: rect.top + 34,
    width: 100, height: 34, x: rect.right - 100, y: rect.top, toJSON: () => ({}),
  })
}

function mount(props: {
  widthAnchorRef?: { current: HTMLElement | null }
  variant?: 'compact' | 'preview'
  openDelayMs?: number
  disabled?: boolean
  copyText?: string
  copyLabel?: string
  copiedLabel?: string
} = {}) {
  const view = render(
    <HoverCard
      anchor={<span>row</span>}
      content={<div>card body</div>}
      copyLabel={props.copyLabel ?? 'Copy'}
      copiedLabel={props.copiedLabel ?? 'Copied'}
      {...props}
    />,
  )
  const anchor = screen.getByText('row')
  stubAnchorRect(anchor, { top: 40, right: 200 })
  return { view, anchor, wrapper: anchor.parentElement as HTMLElement }
}

/** Install the async browser clipboard and restore its prior host shape. */
function installClipboard(writeText: (text: string) => Promise<void>): () => void {
  const prior = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  })
  return () => {
    if (prior === undefined) Reflect.deleteProperty(navigator, 'clipboard')
    else Object.defineProperty(navigator, 'clipboard', prior)
  }
}

describe('HoverCard', () => {
  it.each([false, true])('opens mouse previews only when a pointer can hover: %s', (canHover) => {
    vi.stubGlobal('matchMedia', () => ({ matches: canHover }))
    const { wrapper } = mount()
    const event = new Event('pointerover', { bubbles: true })
    Object.defineProperty(event, 'pointerType', { value: 'mouse' })
    fireEvent(wrapper, event)
    act(() => { vi.advanceTimersByTime(1000) })
    expect(screen.queryByText('card body') !== null).toBe(canHover)
  })

  it.each(['compact', 'preview'] as const)('does not open a %s card when a touch enters the anchor', (variant) => {
    const { wrapper } = mount({ variant })
    const event = new Event('pointerover', { bubbles: true })
    Object.defineProperty(event, 'pointerType', { value: 'touch' })
    fireEvent(wrapper, event)
    act(() => { vi.advanceTimersByTime(1000) })
    expect(screen.queryByText('card body')).toBeNull()
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.getByText('card body')).toBeTruthy()
  })

  it.each(['disabled', 'unmounted'] as const)('keeps its preview mounted while a nested tooltip shows and is then %s', (released) => {
    const markup = (state: 'active' | 'disabled' | 'unmounted') => (
      <HoverCard
        anchor={<div>row{state !== 'unmounted' && (
          <Tooltip label="Create" disabled={state === 'disabled'}><button type="button">action</button></Tooltip>
        )}</div>}
        content={<div>card body</div>}
        copyLabel="Copy"
        copiedLabel="Copied"
      />
    )
    const view = render(markup('active'))
    fireEvent.pointerEnter(screen.getByText('row').parentElement as HTMLElement)
    act(() => { vi.advanceTimersByTime(500) })
    fireEvent.pointerEnter(screen.getByRole('button', { name: 'action' }))
    expect(screen.getByRole('tooltip').textContent).toBe('Create')
    const card = screen.getByText('card body')
    expect(card.isConnected).toBe(true)

    view.rerender(markup(released))
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(screen.getByText('card body')).toBe(card)
  })

  it('keeps card content mounted while its own tooltip is visible', () => {
    render(<HoverCard
      anchor={<span>row</span>}
      content={<div>card body<Tooltip label="Details"><button type="button">card action</button></Tooltip></div>}
      copyLabel="Copy"
      copiedLabel="Copied"
    />)
    fireEvent.pointerEnter(screen.getByText('row').parentElement as HTMLElement)
    act(() => { vi.advanceTimersByTime(500) })
    const card = screen.getByText('card body')
    fireEvent.pointerEnter(screen.getByRole('button', { name: 'card action' }))
    expect(card.isConnected).toBe(true)
    expect(screen.getByRole('tooltip').textContent).toBe('Details')
    act(() => { vi.advanceTimersByTime(1000) })
    expect(card.isConnected).toBe(true)
    expect(screen.getByRole('tooltip').textContent).toBe('Details')
  })

  it.each(['inert', 'hidden'])('dismisses a portal when its retained anchor ancestor becomes %s', async (attribute) => {
    const view = render(<section><HoverCard anchor={<span>row</span>} content={<div>card body</div>} /></section>)
    const row = screen.getByText('row')
    const wrapper = row.parentElement!
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.getByText('card body')).toBeTruthy()
    await act(async () => { view.container.firstElementChild!.setAttribute(attribute, '') })
    expect(screen.queryByText('card body')).toBeNull()
    expect(screen.getByText('row')).toBe(row)
    view.container.firstElementChild!.removeAttribute(attribute)
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.getByText('card body')).toBeTruthy()
  })

  it('opens after the dwell delay, anchored to its wrapper by name for the stylesheet to place', () => {
    const { wrapper } = mount()
    expect(wrapper.style.anchorName).toBe('')
    fireEvent.pointerEnter(wrapper)
    expect(screen.queryByText('card body')).toBeNull()
    act(() => { vi.advanceTimersByTime(499) })
    expect(screen.queryByText('card body')).toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    const card = screen.getByText('card body').parentElement as HTMLElement
    expect(card.parentElement?.parentElement).toBe(document.body)
    // The stylesheet places a compact card against the named anchor, so the script gives it no coordinates.
    expect(wrapper.style.anchorName).toMatch(/^--dsh-hover-card-/)
    expect(card.style.positionAnchor).toBe(wrapper.style.anchorName)
    expect([card.style.left, card.style.top]).toEqual(['', ''])
    // The name lasts as long as the card.
    fireEvent.pointerLeave(wrapper)
    act(() => { vi.advanceTimersByTime(POINTER_GRACE_MS) })
    expect(wrapper.style.anchorName).toBe('')
  })

  it('gives each compact card its own anchor name', () => {
    render(
      <>
        <HoverCard anchor={<span>first</span>} content={<div>first body</div>} />
        <HoverCard anchor={<span>second</span>} content={<div>second body</div>} />
      </>,
    )
    const wrappers = ['first', 'second'].map(text => screen.getByText(text).parentElement as HTMLElement)
    for (const wrapper of wrappers) fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })
    const names = wrappers.map(wrapper => wrapper.style.anchorName)
    expect(new Set(names).size).toBe(2)
    expect(['first body', 'second body'].map(text => (screen.getByText(text).parentElement as HTMLElement).style.positionAnchor)).toEqual(names)
  })

  it('insets a preview by 24px on each side and follows anchor resizing', () => {
    const { wrapper } = mount({ variant: 'preview' })
    wrapper.getBoundingClientRect = () => DOMRect.fromRect({ x: 100, y: 600, width: 600, height: 32 })
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })
    const card = screen.getByText('card body').parentElement as HTMLElement
    expect(card.style.width).toBe('552px')
    expect(card.style.left).toBe('124px')
    expect(card.style.maxHeight).toBe('420px')
    wrapper.getBoundingClientRect = () => DOMRect.fromRect({ x: 100, y: 600, width: 400, height: 32 })
    fireEvent(window, new Event('resize'))
    expect(card.style.width).toBe('352px')
    fireEvent.keyDown(wrapper, { key: 'Escape' })
    act(() => { vi.advanceTimersByTime(100) })
    expect(screen.queryByText('card body')).toBeNull()
  })

  it('places previews below rows near the top and dismisses without anchor focus', () => {
    const { wrapper } = mount({ variant: 'preview' })
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })
    const card = screen.getByText('card body').parentElement as HTMLElement
    expect(card.style.top).toBe('82px')
    expect(card.style.maxHeight).toBe('420px')
    fireEvent.keyDown(document.body, { key: 'a' })
    expect(screen.queryByText('card body')).not.toBeNull()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    act(() => { vi.advanceTimersByTime(100) })
    expect(screen.queryByText('card body')).toBeNull()
  })

  it('observes preview and container sizes until dismissal', () => {
    let resize = () => {}
    const observe = vi.fn()
    const disconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resize = callback }
      observe = observe
      disconnect = disconnect
    })
    const container = document.createElement('div')
    container.getBoundingClientRect = () => DOMRect.fromRect({ x: 10, width: 700 })
    const { wrapper, view } = mount({ variant: 'preview', widthAnchorRef: { current: container } })
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })
    const card = screen.getByText('card body').parentElement as HTMLElement
    expect(observe).toHaveBeenCalledWith(card)
    expect(observe).toHaveBeenCalledWith(container)
    expect(card.style.width).toBe('652px')
    expect(card.style.left).toBe('34px')
    container.getBoundingClientRect = () => DOMRect.fromRect({ x: 10, width: 500 })
    act(() => { resize() })
    expect(card.style.width).toBe('452px')
    const previousDisconnects = disconnect.mock.calls.length
    view.unmount()
    expect(disconnect.mock.calls.length).toBe(previousDisconnects + 1)
  })

  it('retains a dismissing preview for 100ms and cancels dismissal on re-entry', () => {
    const { wrapper, view } = mount({ variant: 'preview' })
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })
    const card = screen.getByText('card body').parentElement as HTMLElement
    fireEvent.pointerLeave(wrapper)
    act(() => { vi.advanceTimersByTime(POINTER_GRACE_MS) })
    expect(card.hasAttribute('data-closing')).toBe(true)
    act(() => { vi.advanceTimersByTime(99) })
    expect(screen.queryByText('card body')).not.toBeNull()
    fireEvent.pointerEnter(wrapper)
    expect(card.hasAttribute('data-closing')).toBe(false)
    act(() => { vi.advanceTimersByTime(100) })
    expect(screen.queryByText('card body')).not.toBeNull()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    act(() => { vi.advanceTimersByTime(100) })
    expect(screen.queryByText('card body')).toBeNull()
    fireEvent.pointerDown(wrapper)
    expect(vi.getTimerCount()).toBe(0)
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    view.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('honors a custom openDelayMs', () => {
    const { wrapper } = mount({ openDelayMs: 50 })
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(50) })
    expect(screen.getByText('card body')).toBeTruthy()
  })

  it('dismisses on keyboard clicks and cancels a pending hover', () => {
    const { anchor, wrapper } = mount({ variant: 'preview' })
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(499) })
    fireEvent.click(anchor, { detail: 0 })
    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.queryByText('card body')).toBeNull()
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })
    fireEvent.click(screen.getByText('card body'))
    expect(screen.getByText('card body').parentElement?.hasAttribute('data-closing')).toBe(false)
    fireEvent.click(anchor, { detail: 0 })
    expect(screen.getByText('card body').parentElement?.hasAttribute('data-closing')).toBe(true)
    act(() => { vi.advanceTimersByTime(100) })
    expect(screen.queryByText('card body')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps previews clear of the frame top strip except below an anchor inside it', () => {
    const prior = document.documentElement.style.getPropertyValue('--dsh-frame-top-clearance')
    const priority = document.documentElement.style.getPropertyPriority('--dsh-frame-top-clearance')
    document.documentElement.style.setProperty('--dsh-frame-top-clearance', '100px')
    try {
      const { wrapper } = mount({ variant: 'preview' })
      wrapper.getBoundingClientRect = () => DOMRect.fromRect({ x: 100, y: 600, width: 600, height: 32 })
      fireEvent.pointerEnter(wrapper)
      act(() => { vi.advanceTimersByTime(500) })
      const card = screen.getByText('card body').parentElement as HTMLElement
      Object.defineProperty(card, 'offsetHeight', { configurable: true, value: 420 })
      wrapper.getBoundingClientRect = () => DOMRect.fromRect({ x: 100, y: 450, width: 600, height: 32 })
      fireEvent(window, new Event('resize'))
      expect(card.style.top).toBe('120px')
      expect(card.style.maxHeight).toBe('322px')
      // An anchor inside the top strip keeps its preview directly below it.
      wrapper.getBoundingClientRect = () => DOMRect.fromRect({ x: 100, y: 10, width: 600, height: 32 })
      fireEvent(window, new Event('resize'))
      expect(card.style.top).toBe('50px')
    } finally {
      if (prior === '') document.documentElement.style.removeProperty('--dsh-frame-top-clearance')
      else document.documentElement.style.setProperty('--dsh-frame-top-clearance', prior, priority)
    }
  })

  it('pointerleave before the delay cancels the pending open', () => {
    const { wrapper } = mount()
    fireEvent.pointerEnter(wrapper)
    fireEvent.pointerLeave(wrapper)
    act(() => { vi.advanceTimersByTime(1000) })
    expect(screen.queryByText('card body')).toBeNull()
  })

  it('pointerleave closes an open card a grace later; re-enter after that restarts the dwell', () => {
    const { wrapper } = mount()
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.getByText('card body')).toBeTruthy()
    fireEvent.pointerLeave(wrapper)
    act(() => { vi.advanceTimersByTime(POINTER_GRACE_MS - 1) })
    expect(screen.getByText('card body')).toBeTruthy()
    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.queryByText('card body')).toBeNull()
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.getByText('card body')).toBeTruthy()
  })

  it('reaching the card inside the grace keeps it open without restarting the dwell', () => {
    // The portaled card is a React child of the wrapper, so the pointer
    // arriving on it re-enters the wrapper — the gesture an anchor gap
    // would make impossible.
    const { wrapper } = mount()
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })
    fireEvent.pointerLeave(wrapper)
    act(() => { vi.advanceTimersByTime(POINTER_GRACE_MS - 50) })
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(POINTER_GRACE_MS * 10) })
    expect(screen.getByText('card body')).toBeTruthy()
  })

  it('re-entering while open does not queue a second dwell', () => {
    const { wrapper } = mount()
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })
    fireEvent.pointerEnter(wrapper)
    fireEvent.pointerLeave(wrapper)
    act(() => { vi.advanceTimersByTime(POINTER_GRACE_MS) })
    // A dwell restarted by the redundant enter would reopen the card here.
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.queryByText('card body')).toBeNull()
  })

  it('a press inside the anchor dismisses the card without waiting for disabled', () => {
    const { wrapper } = mount()
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.getByText('card body')).toBeTruthy()
    fireEvent.pointerDown(screen.getByText('row'))
    expect(screen.queryByText('card body')).toBeNull()
    // The pending timer is also cleared: no reopen after the dwell.
    act(() => { vi.advanceTimersByTime(1000) })
    expect(screen.queryByText('card body')).toBeNull()
  })

  it('a press on the card starts a selection instead of dismissing it', () => {
    // The card is a React child of the wrapper, so capture-phase presses on
    // it reach the wrapper's dismissal handler too; they must not close it,
    // or the first pointerdown of a text-selection drag would kill the card.
    const { wrapper } = mount()
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })
    fireEvent.pointerDown(screen.getByText('card body'))
    // Still mounted after a grace's worth of time: no close was armed either.
    act(() => { vi.advanceTimersByTime(POINTER_GRACE_MS) })
    expect(screen.getByText('card body')).toBeTruthy()
  })

  it('keeps a completed card selection instead of treating its click as copy', async () => {
    const writeText = vi.fn(async () => {})
    const restoreClipboard = installClipboard(writeText)
    const selection = window.getSelection()
    if (selection === null) throw new Error('jsdom selection API unavailable')
    try {
      const { wrapper } = mount({ copyText: 'card body', copyLabel: 'Copy' })
      fireEvent.pointerEnter(wrapper)
      act(() => { vi.advanceTimersByTime(500) })
      const card = screen.getByRole('button', { name: 'Copy: card body' })
      const selectedText = screen.getByText('card body')
      const cardRange = document.createRange()
      cardRange.selectNodeContents(selectedText)
      selection.addRange(cardRange)
      await act(async () => { fireEvent.click(card) })
      expect(writeText).not.toHaveBeenCalled()
      expect(selection.toString()).toBe('card body')
      expect(screen.getByText('card body')).toBeTruthy()

      // Firefox supports multiple selection ranges: any range intersecting
      // this card wins, not only the first.
      selection.removeAllRanges()
      const getSelection = vi.spyOn(window, 'getSelection').mockReturnValue({
        isCollapsed: false,
        rangeCount: 2,
        getRangeAt: vi.fn((index: number) => ({
          intersectsNode: () => index === 1,
        })),
      } as unknown as Selection)
      await act(async () => { fireEvent.click(card) })
      expect(writeText).not.toHaveBeenCalled()
      getSelection.mockRestore()

      // A non-collapsed selection elsewhere does not block this card.
      const anchorRange = document.createRange()
      anchorRange.selectNodeContents(screen.getByText('row'))
      selection.addRange(anchorRange)
      await act(async () => { fireEvent.click(card) })
      expect(writeText).toHaveBeenCalledWith('card body')
    } finally {
      selection.removeAllRanges()
      restoreClipboard()
    }
  })

  it('a press while closed leaves the card closed', () => {
    mount()
    fireEvent.pointerDown(screen.getByText('row'))
    act(() => { vi.advanceTimersByTime(1000) })
    expect(screen.queryByText('card body')).toBeNull()
  })

  it('copies its configured value and shows success only for the feedback window', async () => {
    const writeText = vi.fn(async () => {})
    const restoreClipboard = installClipboard(writeText)
    try {
      const { wrapper } = mount({
        copyText: '/full/path',
        copyLabel: 'Copy path',
        copiedLabel: 'Copied',
      })
      fireEvent.pointerEnter(wrapper)
      act(() => { vi.advanceTimersByTime(500) })
      const card = screen.getByRole('button', { name: 'Copy path: /full/path' })
      const status = screen.getByRole('status')
      expect(status.textContent).toBe('')
      expect(card.contains(status)).toBe(false)
      Object.defineProperty(card, 'offsetHeight', { configurable: true, value: 96 })
      await act(async () => { fireEvent.click(card) })
      expect(writeText).toHaveBeenCalledWith('/full/path')
      expect(status.textContent).toBe('Copied')
      expect(screen.getByRole('button', { name: 'Copy path: /full/path' })).toBe(card)
      expect(card.style.minHeight).toBe('96px')
      // Repeated activation while feedback is visible neither rewrites nor
      // extends the one-second success window.
      await act(async () => { fireEvent.click(card) })
      expect(writeText).toHaveBeenCalledOnce()
      act(() => { vi.advanceTimersByTime(999) })
      expect(status.textContent).toBe('Copied')
      act(() => { vi.advanceTimersByTime(1) })
      expect(screen.getByRole('button', { name: 'Copy path: /full/path' })).toBe(card)
      expect(card.style.minHeight).toBe('')
      expect(status.textContent).toBe('')
      expect(screen.getByText('card body')).toBeTruthy()
    } finally {
      restoreClipboard()
    }
  })

  it('supports button keys and ignores unrelated keys', async () => {
    const writeText = vi.fn(async () => {})
    const restoreClipboard = installClipboard(writeText)
    try {
      const { wrapper } = mount({ copyText: 'value', copiedLabel: 'Copied' })
      fireEvent.pointerEnter(wrapper)
      act(() => { vi.advanceTimersByTime(500) })
      const card = screen.getByRole('button')
      fireEvent.keyDown(card, { key: 'Escape' })
      expect(writeText).not.toHaveBeenCalled()
      await act(async () => { fireEvent.keyDown(card, { key: 'Enter' }) })
      expect(writeText).toHaveBeenCalledOnce()
      act(() => { vi.advanceTimersByTime(1000) })
      await act(async () => { fireEvent.keyDown(card, { key: ' ' }) })
      expect(writeText).toHaveBeenCalledTimes(2)
    } finally {
      restoreClipboard()
    }
  })

  it('keeps its content when the clipboard rejects the write', async () => {
    const writeText = vi.fn(async () => { throw new Error('denied') })
    const restoreClipboard = installClipboard(writeText)
    try {
      const { wrapper } = mount({ copyText: 'value', copiedLabel: 'Copied' })
      fireEvent.pointerEnter(wrapper)
      act(() => { vi.advanceTimersByTime(500) })
      await act(async () => { fireEvent.click(screen.getByRole('button')) })
      expect(screen.queryByText('Copied')).toBeNull()
      expect(screen.getByText('card body')).toBeTruthy()
    } finally {
      restoreClipboard()
    }
  })

  it('unmount clears copied feedback', async () => {
    const writeText = vi.fn(async () => {})
    const restoreClipboard = installClipboard(writeText)
    try {
      const { view, wrapper } = mount({ copyText: 'value' })
      fireEvent.pointerEnter(wrapper)
      act(() => { vi.advanceTimersByTime(500) })
      await act(async () => { fireEvent.click(screen.getByRole('button')) })
      expect(vi.getTimerCount()).toBe(1)
      view.unmount()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      restoreClipboard()
    }
  })

  it('clears copied feedback when the card closes', async () => {
    const writeText = vi.fn(async () => {})
    const restoreClipboard = installClipboard(writeText)
    try {
      const { wrapper } = mount({ copyText: 'value', copiedLabel: 'Copied' })
      fireEvent.pointerEnter(wrapper)
      act(() => { vi.advanceTimersByTime(500) })
      await act(async () => { fireEvent.click(screen.getByRole('button')) })
      expect(screen.getByRole('status').textContent).toBe('Copied')
      fireEvent.pointerLeave(wrapper)
      act(() => { vi.advanceTimersByTime(POINTER_GRACE_MS) })
      expect(screen.queryByText('Copied')).toBeNull()
      fireEvent.pointerEnter(wrapper)
      act(() => { vi.advanceTimersByTime(500) })
      expect(screen.getByText('card body')).toBeTruthy()
    } finally {
      restoreClipboard()
    }
  })

  it('does not create copied feedback after an in-flight write unmounts', async () => {
    let acceptWrite: (() => void) | undefined
    const writeText = vi.fn(() => new Promise<void>((resolve) => { acceptWrite = resolve }))
    const restoreClipboard = installClipboard(writeText)
    try {
      const { view, wrapper } = mount({ copyText: 'value' })
      fireEvent.pointerEnter(wrapper)
      act(() => { vi.advanceTimersByTime(500) })
      fireEvent.click(screen.getByRole('button'))
      expect(writeText).toHaveBeenCalledOnce()
      view.unmount()
      await act(async () => { acceptWrite?.() })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      restoreClipboard()
    }
  })

  it('does not restore copied feedback after an in-flight card closes', async () => {
    let acceptWrite: (() => void) | undefined
    const writeText = vi.fn(() => new Promise<void>((resolve) => { acceptWrite = resolve }))
    const restoreClipboard = installClipboard(writeText)
    try {
      const { wrapper } = mount({ copyText: 'value', copiedLabel: 'Copied' })
      fireEvent.pointerEnter(wrapper)
      act(() => { vi.advanceTimersByTime(500) })
      fireEvent.click(screen.getByRole('button'))
      fireEvent.pointerLeave(wrapper)
      act(() => { vi.advanceTimersByTime(POINTER_GRACE_MS) })
      fireEvent.pointerEnter(wrapper)
      act(() => { vi.advanceTimersByTime(500) })
      await act(async () => { acceptWrite?.() })
      expect(vi.getTimerCount()).toBe(0)
      expect(screen.getByText('card body')).toBeTruthy()
    } finally {
      restoreClipboard()
    }
  })

  it('coalesces activations while the clipboard write is in flight', async () => {
    let acceptWrite: (() => void) | undefined
    const writeText = vi.fn(() => new Promise<void>((resolve) => { acceptWrite = resolve }))
    const restoreClipboard = installClipboard(writeText)
    try {
      const { wrapper } = mount({ copyText: 'value', copiedLabel: 'Copied' })
      fireEvent.pointerEnter(wrapper)
      act(() => { vi.advanceTimersByTime(500) })
      const card = screen.getByRole('button')
      fireEvent.click(card)
      fireEvent.click(card)
      expect(writeText).toHaveBeenCalledOnce()
      await act(async () => { acceptWrite?.() })
      expect(screen.getByRole('status').textContent).toBe('Copied')
    } finally {
      restoreClipboard()
    }
  })

  it('disabled suppresses opening entirely', () => {
    const { wrapper } = mount({ disabled: true })
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(1000) })
    expect(screen.queryByText('card body')).toBeNull()
  })

  it('flipping disabled true closes an open card', () => {
    const { view, wrapper } = mount()
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.getByText('card body')).toBeTruthy()
    view.rerender(
      <HoverCard
        anchor={<span>row</span>}
        content={<div>card body</div>}
        copyLabel="Copy"
        copiedLabel="Copied"
        disabled
      />,
    )
    expect(screen.queryByText('card body')).toBeNull()
  })

  it('restarts the dwell delay when disabled turns false while a hover-capable pointer remains inside the anchor', () => {
    const { view, wrapper } = mount({ disabled: true })
    // Touch entry while disabled does not mark the anchor as hovered.
    const touch = new Event('pointerover', { bubbles: true })
    Object.defineProperty(touch, 'pointerType', { value: 'touch' })
    fireEvent(wrapper, touch)
    view.rerender(<HoverCard anchor={<span>row</span>} content={<div>card body</div>} copyLabel="Copy" copiedLabel="Copied" disabled={false} />)
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.queryByText('card body')).toBeNull()

    // A hover-capable pointer entering while disabled restarts the full dwell once re-enabled.
    view.rerender(<HoverCard anchor={<span>row</span>} content={<div>card body</div>} copyLabel="Copy" copiedLabel="Copied" disabled />)
    fireEvent.pointerEnter(wrapper, { pointerType: 'mouse' })
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.queryByText('card body')).toBeNull()
    view.rerender(<HoverCard anchor={<span>row</span>} content={<div>card body</div>} copyLabel="Copy" copiedLabel="Copied" disabled={false} />)
    act(() => { vi.advanceTimersByTime(499) })
    expect(screen.queryByText('card body')).toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.getByText('card body')).toBeTruthy()

    // Leaving before re-enabling does not open the card.
    view.rerender(<HoverCard anchor={<span>row</span>} content={<div>card body</div>} copyLabel="Copy" copiedLabel="Copied" disabled />)
    expect(screen.queryByText('card body')).toBeNull()
    fireEvent.pointerLeave(wrapper, { pointerType: 'mouse' })
    view.rerender(<HoverCard anchor={<span>row</span>} content={<div>card body</div>} copyLabel="Copy" copiedLabel="Copied" disabled={false} />)
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.queryByText('card body')).toBeNull()

    // A press inside the anchor (such as opening a row menu) keeps the card dismissed when disabled turns false
    // until the pointer leaves and re-enters the anchor.
    fireEvent.pointerEnter(wrapper, { pointerType: 'mouse' })
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.getByText('card body')).toBeTruthy()
    fireEvent.pointerDown(screen.getByText('row'))
    view.rerender(<HoverCard anchor={<span>row</span>} content={<div>card body</div>} copyLabel="Copy" copiedLabel="Copied" disabled />)
    view.rerender(<HoverCard anchor={<span>row</span>} content={<div>card body</div>} copyLabel="Copy" copiedLabel="Copied" disabled={false} />)
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.queryByText('card body')).toBeNull()
  })

  it('measures nothing for a compact card: not at open, on scroll, or on resize', () => {
    const { wrapper } = mount()
    const rect = vi.spyOn(wrapper, 'getBoundingClientRect')
    const listen = vi.spyOn(window, 'addEventListener')
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })
    const card = screen.getByText('card body').parentElement as HTMLElement
    act(() => { fireEvent.scroll(document) })
    act(() => { fireEvent.resize(window) })
    expect(rect).not.toHaveBeenCalled()
    expect(listen.mock.calls.map(([type]) => type).filter(type => type === 'scroll' || type === 'resize')).toEqual([])
    expect([card.style.left, card.style.top]).toEqual(['', ''])
    fireEvent.pointerLeave(wrapper)
    act(() => { vi.advanceTimersByTime(POINTER_GRACE_MS) })
    expect(screen.queryByText('card body')).toBeNull()
  })

  it('unmount clears a pending open timer', () => {
    const { view, wrapper } = mount()
    fireEvent.pointerEnter(wrapper)
    view.unmount()
    act(() => { vi.advanceTimersByTime(1000) })
    expect(screen.queryByText('card body')).toBeNull()
  })
})

it('opens inline previews only for keyboard focus and closes when focus leaves the anchor', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  const anchor = <><button>first</button><button>second</button></>
  const view = render(<HoverCard inline anchor={anchor} content={<span>thumbnail</span>} />)
  const first = screen.getByRole('button', { name: 'first' })
  const second = screen.getByRole('button', { name: 'second' })
  const matches = vi.spyOn(first, 'matches').mockReturnValue(false)
  fireEvent.focus(first)
  expect(screen.queryByText('thumbnail')).toBeNull()
  matches.mockReturnValue(true)
  fireEvent.focus(first)
  expect(screen.getByText('thumbnail')).toBeTruthy()
  fireEvent.blur(first, { relatedTarget: second })
  expect(screen.getByText('thumbnail')).toBeTruthy()
  fireEvent.blur(second, { relatedTarget: document.body })
  expect(screen.queryByText('thumbnail')).toBeNull()
  view.rerender(<HoverCard inline disabled anchor={anchor} content={<span>thumbnail</span>} />)
  fireEvent.focus(first)
  expect(screen.queryByText('thumbnail')).toBeNull()
  matches.mockRestore()
})

it('dismisses an inline hover without anchor focus and lets the next Escape reach the owner', () => {
  const ownerKey = vi.fn()
  render(<div onKeyDown={ownerKey}>
    <button>outside</button>
    <HoverCard inline anchor={<button>image link</button>} content={<span>thumbnail</span>} />
  </div>)
  const outside = screen.getByRole('button', { name: 'outside' })
  outside.focus()
  const wrapper = screen.getByRole('button', { name: 'image link' }).parentElement!
  // jsdom lacks PointerEvent; preserve its pointerType through a regular DOM event.
  const touch = new Event('pointerover', { bubbles: true })
  Object.defineProperty(touch, 'pointerType', { value: 'touch' })
  fireEvent(wrapper, touch)
  act(() => { vi.advanceTimersByTime(500) })
  expect(screen.queryByText('thumbnail')).toBeNull()
  fireEvent.pointerEnter(wrapper)
  act(() => { vi.advanceTimersByTime(500) })
  expect(document.activeElement).toBe(outside)
  fireEvent.keyDown(outside, { key: 'a' })
  expect(screen.getByText('thumbnail')).toBeTruthy()
  ownerKey.mockClear()
  fireEvent.keyDown(outside, { key: 'Escape' })
  expect(screen.queryByText('thumbnail')).toBeNull()
  expect(ownerKey).not.toHaveBeenCalled()
  fireEvent.keyDown(outside, { key: 'Escape' })
  expect(ownerKey).toHaveBeenCalledOnce()
})

it('flips inline media above a bottom link and constrains it without covering the anchor', () => {
  render(<HoverCard inline anchor={<button>image link</button>} content={<span>thumbnail</span>} />)
  const wrapper = screen.getByRole('button').parentElement!
  wrapper.getBoundingClientRect = () => DOMRect.fromRect({ x: window.innerWidth - 100, y: window.innerHeight - 60, width: 80, height: 24 })
  fireEvent.pointerEnter(wrapper)
  act(() => { vi.advanceTimersByTime(500) })
  const card = screen.getByText('thumbnail').parentElement!
  Object.defineProperty(card, 'offsetHeight', { configurable: true, value: 28 })
  Object.defineProperty(card, 'scrollHeight', { configurable: true, value: 220 })
  fireEvent.resize(window)
  expect(Number.parseFloat(card.style.top) + 220).toBe(window.innerHeight - 68)
  expect(Number.parseFloat(card.style.left) + Number.parseFloat(card.style.width)).toBe(window.innerWidth - 8)
  // Neither side fits: constrain the larger side and keep the link unobstructed.
  Object.defineProperty(card, 'offsetHeight', { configurable: true, value: 1000 })
  fireEvent.resize(window)
  expect(card.style.top).toBe('8px')
  expect(Number.parseFloat(card.style.maxHeight)).toBe(window.innerHeight - 76)
  wrapper.getBoundingClientRect = () => DOMRect.fromRect({ x: 30, y: 10, width: 80, height: 24 })
  fireEvent.resize(window)
  expect(card.style.top).toBe('42px')
  expect(Number.parseFloat(card.style.maxHeight)).toBe(window.innerHeight - 50)
})

it('prefers the side above for inline media that asks for it, and falls back to the roomier side', () => {
  render(<HoverCard inline above anchor={<button>image link</button>} content={<span>thumbnail</span>} />)
  const wrapper = screen.getByRole('button').parentElement!
  const placeAt = (y: number) => {
    wrapper.getBoundingClientRect = () => DOMRect.fromRect({ x: 30, y, width: 80, height: 24 })
    fireEvent.resize(window)
  }
  placeAt(300)
  fireEvent.pointerEnter(wrapper)
  act(() => { vi.advanceTimersByTime(500) })
  const card = screen.getByText('thumbnail').parentElement!
  Object.defineProperty(card, 'offsetHeight', { configurable: true, value: 220 })
  // Both sides fit: the card ends 8px above the anchor.
  placeAt(300)
  expect(Number.parseFloat(card.style.top) + 220).toBe(292)
  // Only the side below fits.
  placeAt(100)
  expect(card.style.top).toBe('132px')
})

it('supports start-side placement, custom gap, and app theme surface on compact cards', () => {
  render(<HoverCard side="start" gap={16} surface="theme" anchor={<button>row</button>} content={<span>details</span>} />)
  const wrapper = screen.getByRole('button').parentElement!
  fireEvent.pointerEnter(wrapper)
  act(() => { vi.advanceTimersByTime(500) })
  const card = screen.getByText('details').parentElement as HTMLElement
  expect(card.style.getPropertyValue('--dsh-hover-card-gap')).toBe('16px')
  expect(card.className).toContain('compactStart')
  expect(card.className).toContain('surfaceTheme')
})
