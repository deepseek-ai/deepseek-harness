// @vitest-environment jsdom
/** Shared zoom fitting follows pane size until the reader selects a fixed scale. */
import { useState, type CSSProperties } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { fitWidthZoom, ZoomViewport, zoomSurfaceClass } from '../src/client/zoom/ZoomViewport.tsx'
import { FIT_WIDTH, type ZoomPreference } from '../src/client/zoom/types.ts'

let width = 500
let resize: ResizeObserverCallback | undefined
let elementFromPointDescriptor: PropertyDescriptor | undefined

beforeEach(() => {
  width = 500
  elementFromPointDescriptor = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => null })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element): void {
      if (target.hasAttribute('data-document-zoom-scrollport')) resize = this.callback
    }
    disconnect(): void {}
  })
})

afterEach(() => {
  cleanup()
  if (elementFromPointDescriptor === undefined) Reflect.deleteProperty(document, 'elementFromPoint')
  else Object.defineProperty(document, 'elementFromPoint', elementFromPointDescriptor)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('fits without upscaling, follows resize, and leaves fixed zoom unchanged', () => {
  const applyZoom = vi.fn()
  function View() {
    const [preference, setPreference] = useState<ZoomPreference>(FIT_WIDTH)
    return <ZoomViewport preference={preference} intrinsicWidth={1000} horizontalInset={20}
      labels={{ controls: 'Zoom controls', menu: 'Choose zoom', out: 'Zoom out', into: 'Zoom in',
        fitWidth: 'Fit width', value: percent => `${String(percent)}%` }} signal={new AbortController().signal}
      onPreference={setPreference} applyZoom={applyZoom}>
      <div />
    </ZoomViewport>
  }
  const view = render(<View />)
  expect(screen.getByRole('button', { name: 'Choose zoom' }).textContent).toContain('48%')
  expect(applyZoom).toHaveBeenCalledExactlyOnceWith(0.48)
  expect(view.container.querySelector('[data-document-zoom-mode]')?.getAttribute('data-document-zoom-mode')).toBe('fit-width')
  width = 320
  act(() => { resize?.([], {} as ResizeObserver) })
  expect(screen.getByRole('button', { name: 'Choose zoom' }).textContent).toContain('30%')
  expect(applyZoom).toHaveBeenLastCalledWith(0.3)
  fireEvent.click(screen.getByRole('button', { name: 'Choose zoom' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '100%' }))
  width = 220
  act(() => { resize?.([], {} as ResizeObserver) })
  expect(screen.getByRole('button', { name: 'Choose zoom' }).textContent).toContain('100%')
  expect(applyZoom).toHaveBeenLastCalledWith(1)
  fireEvent.click(screen.getByRole('button', { name: 'Choose zoom' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Fit width' }))
  expect(screen.getByRole('button', { name: 'Choose zoom' }).textContent).toContain('20%')
  fireEvent.wheel(view.container.querySelector('[data-document-zoom-scrollport]') as HTMLDivElement,
    { ctrlKey: true, deltaY: 40 })
  expect(screen.getByRole('button', { name: 'Choose zoom' }).textContent).toContain('25%')
})

it('reports Fit width and shows the preference its owner passes back, which need not be Fit width', () => {
  vi.useFakeTimers()
  const applyZoom = vi.fn()
  const chosen = vi.fn<(preference: ZoomPreference) => void>()
  // This owner answers with the scale that fits a page other than the one `intrinsicWidth` describes.
  const fitted: ZoomPreference = { kind: 'fixed', scale: 1.2 }
  function View() {
    const [preference, setPreference] = useState<ZoomPreference>(FIT_WIDTH)
    return <ZoomViewport preference={preference} intrinsicWidth={1000} horizontalInset={20}
      labels={{ controls: 'Zoom controls', menu: 'Choose zoom', out: 'Zoom out', into: 'Zoom in',
        fitWidth: 'Fit width', value: percent => `${String(percent)}%` }} signal={new AbortController().signal}
      applyZoom={applyZoom}
      onPreference={(next) => { chosen(next); setPreference(next.kind === 'fit-width' ? fitted : next) }}>
      <div />
    </ZoomViewport>
  }
  const view = render(<View />)
  const menu = screen.getByRole('button', { name: 'Choose zoom' })
  const fitRow = (): HTMLElement => {
    fireEvent.click(menu)
    return screen.getByRole('menuitem', { name: 'Fit width' })
  }
  // The check mark shows the row that is in effect.
  let row = fitRow()
  expect(row.querySelector('svg')).not.toBeNull()
  fireEvent.click(row)
  expect(chosen).toHaveBeenLastCalledWith(FIT_WIDTH)
  expect(applyZoom.mock.calls).toEqual([[0.48], [1.2]])
  expect(menu.textContent).toContain('120%')
  expect(view.container.querySelector('[data-document-zoom-mode]')?.getAttribute('data-document-zoom-mode')).toBe('fixed')
  row = fitRow()
  expect(row.querySelector('svg')).toBeNull()
  fireEvent.click(menu)
  // A pinch that has not settled returns to the committed scale and never reports its own.
  fireEvent.wheel(view.container.querySelector('[data-document-zoom-scrollport]') as HTMLDivElement,
    { ctrlKey: true, deltaY: -40 })
  expect(menu.textContent).toContain('179%')
  fireEvent.click(fitRow())
  expect(applyZoom).toHaveBeenLastCalledWith(1.2)
  expect(menu.textContent).toContain('120%')
  act(() => { vi.runOnlyPendingTimers() })
  expect(chosen).toHaveBeenLastCalledWith(FIT_WIDTH)
})

it('delegates the rounded gesture and its client coordinates without resizing or scrolling a CSS surface', () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const applyZoom = vi.fn()
  const onPreference = vi.fn()
  const view = render(<ZoomViewport preference={{ kind: 'fixed', scale: 1.5 }} intrinsicWidth={800}
    labels={{ controls: 'Zoom controls', menu: 'Choose zoom', out: 'Zoom out', into: 'Zoom in',
      fitWidth: 'Fit width', value: percent => `${String(percent)}%` }} signal={controller.signal}
    onPreference={onPreference} applyZoom={applyZoom}>
    <div />
  </ZoomViewport>)
  const node = view.container.querySelector<HTMLElement>('[data-document-zoom-scrollport]')!
  const frame = view.container.querySelector<HTMLElement>('[data-document-zoom-frame]')!
  node.scrollLeft = 75
  node.scrollTop = 40
  expect(fireEvent.wheel(node, { deltaY: -10 })).toBe(true)
  expect(fireEvent.wheel(node, { ctrlKey: true, deltaY: -10, clientX: 92, clientY: 24 })).toBe(false)
  expect(applyZoom).toHaveBeenLastCalledWith(1.66, { clientX: 92, clientY: 24 })
  expect(screen.getByRole('button', { name: 'Choose zoom' }).textContent).toContain('166%')
  expect(frame.style.getPropertyValue('--document-zoom')).toBe('')
  expect([node.scrollLeft, node.scrollTop]).toEqual([75, 40])
  applyZoom.mockClear()
  fireEvent.wheel(node, { ctrlKey: true, deltaY: -0.1, clientX: 92, clientY: 24 })
  expect(applyZoom).not.toHaveBeenCalled()
  expect(onPreference).not.toHaveBeenCalled()
  fireEvent.pointerLeave(frame)
  act(() => { vi.advanceTimersByTime(120) })
  expect(onPreference).toHaveBeenCalledExactlyOnceWith({ kind: 'fixed', scale: 1.66 })
  fireEvent.wheel(node, { ctrlKey: true, deltaMode: WheelEvent.DOM_DELTA_LINE, deltaY: 1 })
  expect(applyZoom).toHaveBeenLastCalledWith(1.41, { clientX: 0, clientY: 0 })
  controller.abort()
  expect(fireEvent.wheel(node, { ctrlKey: true, deltaY: 1 })).toBe(true)
  act(() => { vi.advanceTimersByTime(120) })
  expect(onPreference).toHaveBeenCalledOnce()
})

it('accumulates small pinch steps across rounded percentages at minimum zoom', () => {
  vi.useFakeTimers()
  const applyZoom = vi.fn()
  const onPreference = vi.fn()
  const view = render(<ZoomViewport preference={{ kind: 'fixed', scale: 0.25 }} intrinsicWidth={800}
    labels={{ controls: 'Zoom controls', menu: 'Choose zoom', out: 'Zoom out', into: 'Zoom in',
      fitWidth: 'Fit width', value: percent => `${String(percent)}%` }} signal={new AbortController().signal}
    onPreference={onPreference} applyZoom={applyZoom}>
    <div />
  </ZoomViewport>)
  const node = view.container.querySelector<HTMLElement>('[data-document-zoom-scrollport]')!
  applyZoom.mockClear()
  // Each deltaY = -1.5 step at 25% is +0.38%, which would round back to 25% if applied to zoomRef alone.
  for (let index = 0; index < 4; index++) {
    fireEvent.wheel(node, { ctrlKey: true, deltaY: -1.5, clientX: 80, clientY: 40 })
  }
  expect(applyZoom.mock.calls).toEqual([
    [0.26, { clientX: 80, clientY: 40 }],
    [0.27, { clientX: 80, clientY: 40 }],
  ])
  expect(screen.getByRole('button', { name: 'Choose zoom' }).textContent).toContain('27%')
  act(() => { vi.advanceTimersByTime(120) })
  expect(onPreference).toHaveBeenCalledExactlyOnceWith({ kind: 'fixed', scale: 0.27 })
  // Choosing a preset mid-gesture resets the unrounded pinch target as well.
  applyZoom.mockClear()
  fireEvent.wheel(node, { ctrlKey: true, deltaY: -1.5, clientX: 80, clientY: 40 })
  fireEvent.click(screen.getByRole('button', { name: 'Choose zoom' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '100%' }))
  expect(applyZoom).toHaveBeenLastCalledWith(1)
  fireEvent.wheel(node, { ctrlKey: true, deltaY: -10, clientX: 80, clientY: 40 })
  expect(applyZoom).toHaveBeenLastCalledWith(1.11, { clientX: 80, clientY: 40 })
})

it('anchors a CSS zoom to the scrollport when the pointer misses the image', () => {
  vi.useFakeTimers()
  const onPreference = vi.fn()
  const view = render(<ZoomViewport preference={FIT_WIDTH} intrinsicWidth={400}
    labels={{ controls: 'Zoom controls', menu: 'Choose zoom', out: 'Zoom out', into: 'Zoom in',
      fitWidth: 'Fit width', value: percent => `${String(percent)}%` }} signal={new AbortController().signal}
    onPreference={onPreference}>
    <div className={zoomSurfaceClass} />
  </ZoomViewport>)
  const node = view.container.querySelector<HTMLElement>('[data-document-zoom-scrollport]')!
  Object.defineProperty(node, 'clientHeight', { value: 300 })
  node.scrollTop = 12
  fireEvent.wheel(node, { ctrlKey: true, deltaMode: WheelEvent.DOM_DELTA_PAGE, deltaY: -1, clientX: 20, clientY: 50 })
  expect(node.scrollLeft).toBeCloseTo(20 * Math.exp(0.4) - 20)
  expect(node.scrollTop).toBeCloseTo(62 * Math.exp(0.4) - 50)
  view.unmount()
  act(() => { vi.advanceTimersByTime(120) })
  expect(onPreference).not.toHaveBeenCalled()
})

it('resolves missing and small content to 100 percent', () => {
  expect(fitWidthZoom(200, undefined, 24)).toBe(1)
  expect(fitWidthZoom(200, 0, 24)).toBe(1)
  expect(fitWidthZoom(200, 100, 24)).toBe(1)
})

it('fits the initial pane and allows fixed zoom without resize observation', () => {
  vi.stubGlobal('ResizeObserver', undefined)
  const onPreference = vi.fn()
  render(<ZoomViewport preference={FIT_WIDTH} intrinsicWidth={1000} horizontalInset={20}
    labels={{ controls: 'Zoom controls', menu: 'Choose zoom', out: 'Zoom out', into: 'Zoom in',
      fitWidth: 'Fit width', value: percent => `${String(percent)}%` }} signal={new AbortController().signal}
    onPreference={onPreference}>
    <div className={zoomSurfaceClass} />
  </ZoomViewport>)
  const menu = screen.getByRole('button', { name: 'Choose zoom' })
  expect(menu.textContent).toContain('48%')
  fireEvent.click(menu)
  fireEvent.click(screen.getByRole('menuitem', { name: '100%' }))
  expect(onPreference).toHaveBeenCalledExactlyOnceWith({ kind: 'fixed', scale: 1 })
  expect(menu.textContent).toContain('100%')
})

it('keeps a centred surface point under the pointer while crossing into overflow', () => {
  const onPreference = vi.fn()
  const view = render(<ZoomViewport preference={{ kind: 'fixed', scale: 0.5 }} intrinsicWidth={400}
    labels={{ controls: 'Zoom controls', menu: 'Choose zoom', out: 'Zoom out', into: 'Zoom in',
      fitWidth: 'Fit width', value: percent => `${String(percent)}%` }} signal={new AbortController().signal}
    onPreference={onPreference}>
    <div className={zoomSurfaceClass} data-document-zoom-surface
      style={{ '--document-zoom-width': '400px' } as CSSProperties} />
  </ZoomViewport>)
  const frame = view.container.querySelector('[data-document-zoom-frame]') as HTMLElement
  const scrollport = view.container.querySelector('[data-document-zoom-scrollport]') as HTMLDivElement
  const surface = view.container.querySelector('[data-document-zoom-surface]') as HTMLDivElement
  Object.defineProperties(scrollport, {
    clientWidth: { configurable: true, value: 600 },
    clientHeight: { configurable: true, value: 400 },
  })
  scrollport.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 600, bottom: 400,
    width: 600, height: 400, toJSON: () => ({}) })
  surface.getBoundingClientRect = () => {
    const scale = Number(frame.style.getPropertyValue('--document-zoom'))
    const surfaceWidth = 400 * scale
    const surfaceHeight = 200 * scale
    const left = (surfaceWidth < 600 ? (600 - surfaceWidth) / 2 : 0) - scrollport.scrollLeft
    const top = (400 - surfaceHeight) / 2 - scrollport.scrollTop
    return { x: left, y: top, left, top, right: left + surfaceWidth, bottom: top + surfaceHeight,
      width: surfaceWidth, height: surfaceHeight, toJSON: () => ({}) }
  }
  const elementFromPoint = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => surface })
  try {
    for (let index = 0; index < 3; index++) {
      scrollport.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true,
        deltaY: -40, clientX: 300, clientY: 200 }))
    }
    const scale = 0.5 * Math.exp(1.2)
    expect(Number(frame.style.getPropertyValue('--document-zoom'))).toBeCloseTo(scale)
    expect(scrollport.scrollLeft).toBeCloseTo((400 * scale - 600) / 2)
    expect(scrollport.scrollTop).toBeCloseTo(0)
    expect(onPreference).not.toHaveBeenCalled()
  } finally {
    if (elementFromPoint === undefined) Reflect.deleteProperty(document, 'elementFromPoint')
    else Object.defineProperty(document, 'elementFromPoint', elementFromPoint)
  }
})

it('does not keep revealed controls visible after a touch enters', async () => {
  vi.useFakeTimers()
  const view = render(<ZoomViewport preference={FIT_WIDTH} intrinsicWidth={400}
    labels={{ controls: 'Zoom controls', menu: 'Choose zoom', out: 'Zoom out', into: 'Zoom in',
      fitWidth: 'Fit width', value: percent => `${String(percent)}%` }} signal={new AbortController().signal}
    onPreference={() => {}}>
    <div className={zoomSurfaceClass} />
  </ZoomViewport>)
  const frame = view.container.querySelector('[data-document-zoom-frame]') as HTMLElement
  const controls = view.container.querySelector('[data-document-zoom-controls]') as HTMLElement
  frame.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 500, bottom: 400,
    width: 500, height: 400, toJSON: () => ({}) })

  fireEvent.pointerMove(frame, { pointerType: 'mouse', clientY: 350 })
  expect(controls.getAttribute('data-document-zoom-visible')).toBe('true')
  fireEvent.pointerEnter(controls, { pointerType: 'touch' })
  fireEvent.pointerMove(frame, { pointerType: 'mouse', clientY: 100 })
  await act(async () => { await vi.advanceTimersByTimeAsync(420) })
  expect(controls.hasAttribute('data-document-zoom-visible')).toBe(false)
})

it('reveals from the bottom zone and delays hiding while controls stay active', async () => {
  vi.useFakeTimers()
  const view = render(<ZoomViewport preference={FIT_WIDTH} intrinsicWidth={400}
    labels={{ controls: 'Zoom controls', menu: 'Choose zoom', out: 'Zoom out', into: 'Zoom in',
      fitWidth: 'Fit width', value: percent => `${String(percent)}%` }} signal={new AbortController().signal}
    onPreference={() => {}}>
    <div className={zoomSurfaceClass} style={{ '--document-zoom-width': '400px' } as CSSProperties} />
  </ZoomViewport>)
  const frame = view.container.querySelector('[data-document-zoom-frame]') as HTMLElement
  const controls = view.container.querySelector('[data-document-zoom-controls]') as HTMLElement
  frame.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 500, bottom: 400,
    width: 500, height: 400, toJSON: () => ({}) })
  expect(controls.hasAttribute('data-document-zoom-visible')).toBe(false)
  fireEvent.pointerMove(frame, { pointerType: 'mouse', clientY: 350 })
  expect(controls.getAttribute('data-document-zoom-visible')).toBe('true')
  fireEvent.pointerMove(frame, { pointerType: 'mouse', clientY: 100 })
  await act(async () => { await vi.advanceTimersByTimeAsync(419) })
  expect(controls.getAttribute('data-document-zoom-visible')).toBe('true')
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  expect(controls.hasAttribute('data-document-zoom-visible')).toBe(false)

  fireEvent.pointerMove(frame, { pointerType: 'mouse', clientY: 350 })
  fireEvent.pointerEnter(controls)
  fireEvent.pointerMove(frame, { pointerType: 'mouse', clientY: 100 })
  await act(async () => { await vi.advanceTimersByTimeAsync(500) })
  expect(controls.getAttribute('data-document-zoom-visible')).toBe('true')
  fireEvent.pointerLeave(controls)
  await act(async () => { await vi.advanceTimersByTimeAsync(420) })
  expect(controls.hasAttribute('data-document-zoom-visible')).toBe(false)

  const menuButton = screen.getByRole('button', { name: 'Choose zoom' })
  fireEvent.focus(menuButton)
  expect(controls.getAttribute('data-document-zoom-visible')).toBe('true')
  fireEvent.pointerLeave(frame)
  await act(async () => { await vi.advanceTimersByTimeAsync(500) })
  expect(controls.getAttribute('data-document-zoom-visible')).toBe('true')
  fireEvent.blur(menuButton)
  await act(async () => { await vi.advanceTimersByTimeAsync(420) })
  expect(controls.hasAttribute('data-document-zoom-visible')).toBe(false)

  fireEvent.pointerMove(frame, { pointerType: 'mouse', clientY: 350 })
  fireEvent.click(menuButton)
  fireEvent.pointerLeave(frame)
  await act(async () => { await vi.advanceTimersByTimeAsync(500) })
  expect(controls.getAttribute('data-document-zoom-visible')).toBe('true')
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
  await act(async () => { await vi.advanceTimersByTimeAsync(420) })
  expect(controls.hasAttribute('data-document-zoom-visible')).toBe(false)
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('clears the Fit width check mark immediately when pinching starts while controls are already visible', () => {
  vi.useFakeTimers()
  const onPreference = vi.fn()
  const view = render(<ZoomViewport preference={FIT_WIDTH} intrinsicWidth={1000} horizontalInset={20}
    labels={{ controls: 'Zoom controls', menu: 'Choose zoom', out: 'Zoom out', into: 'Zoom in',
      fitWidth: 'Fit width', value: percent => `${String(percent)}%` }} signal={new AbortController().signal}
    onPreference={onPreference} applyZoom={() => {}}>
    <div />
  </ZoomViewport>)
  const frame = view.container.querySelector('[data-document-zoom-frame]') as HTMLElement
  const scrollport = view.container.querySelector('[data-document-zoom-scrollport]') as HTMLDivElement
  frame.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 500, bottom: 400,
    width: 500, height: 400, toJSON: () => ({}) })
  fireEvent.pointerMove(frame, { pointerType: 'mouse', clientY: 350 })
  fireEvent.click(screen.getByRole('button', { name: 'Choose zoom' }))
  expect(screen.getByRole('menuitem', { name: 'Fit width' }).querySelector('svg')).not.toBeNull()
  fireEvent.wheel(scrollport, { ctrlKey: true, deltaY: -10 })
  expect(screen.getByRole('menuitem', { name: 'Fit width' }).querySelector('svg')).toBeNull()
  expect(onPreference).not.toHaveBeenCalled()
  act(() => { vi.advanceTimersByTime(150) })
  expect(onPreference).toHaveBeenCalledExactlyOnceWith({ kind: 'fixed', scale: 0.53 })
})
