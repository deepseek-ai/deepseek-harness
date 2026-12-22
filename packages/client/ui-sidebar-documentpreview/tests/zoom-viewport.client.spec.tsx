// @vitest-environment jsdom
/** Shared zoom fitting follows pane size until the reader selects a fixed scale. */
import { useState, type CSSProperties } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { fitWidthZoom, ZoomViewport, zoomSurfaceClass, type ZoomApplyOptions } from '../src/client/zoom/ZoomViewport.tsx'
import { FIT_WIDTH, type ZoomLabels, type ZoomPreference } from '../src/client/zoom/types.ts'

const LABELS: ZoomLabels = {
  controls: 'Zoom controls',
  menu: 'Choose zoom',
  out: 'Zoom out',
  into: 'Zoom in',
  fitWidth: 'Fit width',
  value: percent => `${String(percent)}%`,
}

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

it('fits without upscaling, follows resize, supports sub-10% ultra-wide fit, and leaves fixed zoom unchanged', () => {
  const applyZoom = vi.fn<(zoom: number, options?: ZoomApplyOptions) => void>()
  function View(props: { intrinsicWidth?: number | undefined }) {
    const intrinsicWidth = 'intrinsicWidth' in props ? props.intrinsicWidth : 1000
    const [preference, setPreference] = useState<ZoomPreference>(FIT_WIDTH)
    return <ZoomViewport preference={preference} intrinsicWidth={intrinsicWidth} horizontalInset={20}
      labels={LABELS} signal={new AbortController().signal} onPreference={setPreference} applyZoom={applyZoom}>
      <div />
    </ZoomViewport>
  }
  const view = render(<View />)
  const scrollport = view.container.querySelector('[data-document-zoom-scrollport]') as HTMLDivElement
  expect(screen.getByRole('button', { name: 'Choose zoom' }).textContent).toContain('48%')
  expect(applyZoom).toHaveBeenCalledExactlyOnceWith(0.48, { autoFit: true })
  expect(view.container.querySelector('[data-document-zoom-mode]')?.getAttribute('data-document-zoom-mode')).toBe('fit-width')
  width = 320
  act(() => { resize?.([], {} as ResizeObserver) })
  expect(screen.getByRole('button', { name: 'Choose zoom' }).textContent).toContain('30%')
  expect(applyZoom).toHaveBeenLastCalledWith(0.3, { autoFit: true })
  fireEvent.click(screen.getByRole('button', { name: 'Choose zoom' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '100%' }))
  width = 220
  act(() => { resize?.([], {} as ResizeObserver) })
  expect(screen.getByRole('button', { name: 'Choose zoom' }).textContent).toContain('100%')
  expect(applyZoom).toHaveBeenLastCalledWith(1, { autoFit: false })
  fireEvent.click(screen.getByRole('button', { name: 'Choose zoom' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Fit width' }))
  expect(screen.getByRole('button', { name: 'Choose zoom' }).textContent).toContain('20%')
  // Pinching out below 25% does not jump back up to 25%.
  applyZoom.mockClear()
  fireEvent.wheel(scrollport, { ctrlKey: true, deltaY: 40 })
  expect(applyZoom).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Choose zoom' }).textContent).toContain('20%')
  // Ultra-wide content below 10% keeps its sub-10% fitted scale and clamps pinch-in to PDF.js updateScale's 10% floor.
  width = 520
  view.rerender(<View intrinsicWidth={7000} />)
  act(() => { resize?.([], {} as ResizeObserver) })
  expect(screen.getByRole('button', { name: 'Choose zoom' }).textContent).toContain('7%')
  expect(applyZoom).toHaveBeenLastCalledWith(500 / 7000, { autoFit: true })
  fireEvent.wheel(scrollport, { ctrlKey: true, deltaY: -10, clientX: 50, clientY: 60 })
  expect(applyZoom).toHaveBeenLastCalledWith(0.1, { origin: { clientX: 50, clientY: 60 } })
  // Controls are omitted when intrinsicWidth is unknown.
  view.rerender(<View intrinsicWidth={undefined} />)
  expect(screen.queryByRole('button', { name: 'Choose zoom' })).toBeNull()
})

it('reports Fit width and shows the preference its owner passes back, which need not be Fit width', () => {
  vi.useFakeTimers()
  const applyZoom = vi.fn<(zoom: number, options?: ZoomApplyOptions) => void>()
  const chosen = vi.fn<(preference: ZoomPreference) => void>()
  const fitted: ZoomPreference = { kind: 'fixed', scale: 1.2 }
  function View() {
    const [preference, setPreference] = useState<ZoomPreference>(FIT_WIDTH)
    return <ZoomViewport preference={preference} intrinsicWidth={1000} horizontalInset={20}
      labels={LABELS} signal={new AbortController().signal} applyZoom={applyZoom}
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
  let row = fitRow()
  expect(row.querySelector('svg')).not.toBeNull()
  fireEvent.click(row)
  expect(chosen).toHaveBeenLastCalledWith(FIT_WIDTH)
  expect(applyZoom.mock.calls).toEqual([[0.48, { autoFit: true }], [1.2, { autoFit: false }]])
  expect(menu.textContent).toContain('120%')
  expect(view.container.querySelector('[data-document-zoom-mode]')?.getAttribute('data-document-zoom-mode')).toBe('fixed')
  row = fitRow()
  expect(row.querySelector('svg')).toBeNull()
  fireEvent.click(menu)
  // An unsettled pinch returns to the committed scale when Fit width is selected.
  fireEvent.wheel(view.container.querySelector('[data-document-zoom-scrollport]') as HTMLDivElement,
    { ctrlKey: true, deltaY: -40 })
  expect(menu.textContent).toContain('179%')
  fireEvent.click(fitRow())
  expect(applyZoom).toHaveBeenLastCalledWith(1.2, { autoFit: false })
  expect(menu.textContent).toContain('120%')
  act(() => { vi.runOnlyPendingTimers() })
  expect(chosen).toHaveBeenLastCalledWith(FIT_WIDTH)
})

it('delegates rounded gestures across wheel delta modes, accumulates small steps at 25%, and honors signal aborts', () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const applyZoom = vi.fn<(zoom: number, options?: ZoomApplyOptions) => void>()
  const onPreference = vi.fn()
  const view = render(<ZoomViewport preference={{ kind: 'fixed', scale: 0.25 }} intrinsicWidth={800}
    labels={LABELS} signal={controller.signal} onPreference={onPreference} applyZoom={applyZoom}>
    <div />
  </ZoomViewport>)
  const node = view.container.querySelector<HTMLElement>('[data-document-zoom-scrollport]')!
  const frame = view.container.querySelector<HTMLElement>('[data-document-zoom-frame]')!
  node.scrollLeft = 75
  node.scrollTop = 40
  applyZoom.mockClear()
  expect(fireEvent.wheel(node, { deltaY: -10 })).toBe(true)
  // Each deltaY = -1.5 step at 25% is +0.38%, accumulating across rounded percentage boundaries.
  for (let index = 0; index < 4; index++) {
    expect(fireEvent.wheel(node, { ctrlKey: true, deltaY: -1.5, clientX: 80, clientY: 40 })).toBe(false)
  }
  expect(applyZoom.mock.calls).toEqual([
    [0.26, { origin: { clientX: 80, clientY: 40 } }],
    [0.27, { origin: { clientX: 80, clientY: 40 } }],
  ])
  expect(frame.style.getPropertyValue('--document-zoom')).toBe('')
  expect([node.scrollLeft, node.scrollTop]).toEqual([75, 40])
  applyZoom.mockClear()
  fireEvent.wheel(node, { ctrlKey: true, deltaY: -0.1, clientX: 80, clientY: 40 })
  expect(applyZoom).not.toHaveBeenCalled()
  fireEvent.pointerLeave(frame)
  act(() => { vi.advanceTimersByTime(120) })
  expect(onPreference).toHaveBeenCalledExactlyOnceWith({ kind: 'fixed', scale: 0.27 })
  // Choosing a preset mid-gesture resets the unrounded pinch target; line-mode wheel scales by 16px.
  fireEvent.wheel(node, { ctrlKey: true, deltaY: -1.5, clientX: 80, clientY: 40 })
  fireEvent.click(screen.getByRole('button', { name: 'Choose zoom' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '150%' }))
  expect(applyZoom).toHaveBeenLastCalledWith(1.5, { autoFit: false })
  fireEvent.wheel(node, { ctrlKey: true, deltaMode: WheelEvent.DOM_DELTA_LINE, deltaY: 1, clientX: 10, clientY: 20 })
  expect(applyZoom).toHaveBeenLastCalledWith(1.28, { origin: { clientX: 10, clientY: 20 } })
  controller.abort()
  expect(fireEvent.wheel(node, { ctrlKey: true, deltaY: 1 })).toBe(true)
  act(() => { vi.advanceTimersByTime(120) })
  expect(onPreference).toHaveBeenCalledTimes(2)
})

it('anchors CSS zoom to the scrollport or surface, handles missing ResizeObserver, and clamps fitWidthZoom', () => {
  expect(fitWidthZoom(200, undefined)).toBe(1)
  expect(fitWidthZoom(200, 0, 24)).toBe(1)
  expect(fitWidthZoom(200, 100, 24)).toBe(1)

  vi.useFakeTimers()
  vi.stubGlobal('ResizeObserver', undefined)
  Reflect.deleteProperty(document, 'elementFromPoint')
  const onPreference = vi.fn()
  const view = render(<ZoomViewport preference={FIT_WIDTH} intrinsicWidth={1000} horizontalInset={20}
    labels={LABELS} signal={new AbortController().signal} onPreference={onPreference}>
    <div className={zoomSurfaceClass} data-document-zoom-surface
      style={{ '--document-zoom-width': '400px' } as CSSProperties} />
  </ZoomViewport>)
  const frame = view.container.querySelector('[data-document-zoom-frame]') as HTMLElement
  const scrollport = view.container.querySelector('[data-document-zoom-scrollport]') as HTMLDivElement
  const surface = view.container.querySelector('[data-document-zoom-surface]') as HTMLDivElement
  expect(screen.getByRole('button', { name: 'Choose zoom' }).textContent).toContain('48%')
  fireEvent.click(screen.getByRole('button', { name: 'Choose zoom' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '50%' }))
  expect(onPreference).toHaveBeenCalledExactlyOnceWith({ kind: 'fixed', scale: 0.5 })

  // Without elementFromPoint (or when the pointer misses the surface), CSS zoom anchors to the scrollport.
  Object.defineProperties(scrollport, {
    clientWidth: { configurable: true, value: 600 },
    clientHeight: { configurable: true, value: 300 },
  })
  scrollport.scrollLeft = 0
  scrollport.scrollTop = 12
  fireEvent.wheel(scrollport, { ctrlKey: true, deltaMode: WheelEvent.DOM_DELTA_PAGE, deltaY: -1, clientX: 20, clientY: 50 })
  expect(scrollport.scrollLeft).toBeCloseTo(20 * Math.exp(0.4) - 20)
  expect(scrollport.scrollTop).toBeCloseTo(62 * Math.exp(0.4) - 50)
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => null })
  fireEvent.wheel(scrollport, { ctrlKey: true, deltaY: 40, clientX: 20, clientY: 50 })

  // When elementFromPoint hits the surface, CSS zoom keeps the pointed surface coordinate stationary.
  scrollport.scrollLeft = 0
  scrollport.scrollTop = 0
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
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => surface })
  for (let index = 0; index < 3; index++) {
    scrollport.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true,
      deltaY: -40, clientX: 300, clientY: 200 }))
  }
  const scale = 0.5 * Math.exp(1.2)
  expect(Number(frame.style.getPropertyValue('--document-zoom'))).toBeCloseTo(scale)
  expect(scrollport.scrollLeft).toBeCloseTo((400 * scale - 600) / 2)
  expect(scrollport.scrollTop).toBeCloseTo(0)
  view.unmount()
  act(() => { vi.advanceTimersByTime(120) })
  expect(onPreference).toHaveBeenCalledOnce()
})

it('reveals controls from the bottom zone, delays hiding while active, ignores touch enter, and clears Fit width on pinch', async () => {
  vi.useFakeTimers()
  const onPreference = vi.fn()
  const view = render(<ZoomViewport preference={FIT_WIDTH} intrinsicWidth={1000} horizontalInset={20}
    labels={LABELS} signal={new AbortController().signal} onPreference={onPreference} applyZoom={() => {}}>
    <div />
  </ZoomViewport>)
  const frame = view.container.querySelector('[data-document-zoom-frame]') as HTMLElement
  const scrollport = view.container.querySelector('[data-document-zoom-scrollport]') as HTMLDivElement
  const controls = view.container.querySelector('[data-document-zoom-controls]') as HTMLElement
  frame.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 500, bottom: 400,
    width: 500, height: 400, toJSON: () => ({}) })
  expect(controls.hasAttribute('data-document-zoom-visible')).toBe(false)

  // Touch entering revealed controls does not latch them active.
  fireEvent.pointerMove(frame, { pointerType: 'mouse', clientY: 350 })
  expect(controls.getAttribute('data-document-zoom-visible')).toBe('true')
  fireEvent.pointerEnter(controls, { pointerType: 'touch' })
  fireEvent.pointerMove(frame, { pointerType: 'mouse', clientY: 100 })
  await act(async () => { await vi.advanceTimersByTimeAsync(419) })
  expect(controls.getAttribute('data-document-zoom-visible')).toBe('true')
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  expect(controls.hasAttribute('data-document-zoom-visible')).toBe(false)

  // Mouse hover, keyboard focus, and open menu each keep controls visible until dismissed.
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
  fireEvent.pointerLeave(frame)
  await act(async () => { await vi.advanceTimersByTimeAsync(500) })
  expect(controls.getAttribute('data-document-zoom-visible')).toBe('true')
  fireEvent.blur(menuButton)
  await act(async () => { await vi.advanceTimersByTimeAsync(420) })
  expect(controls.hasAttribute('data-document-zoom-visible')).toBe(false)

  // Pinching while the menu is already open clears the Fit width check mark immediately.
  fireEvent.pointerMove(frame, { pointerType: 'mouse', clientY: 350 })
  fireEvent.click(menuButton)
  expect(screen.getByRole('menuitem', { name: 'Fit width' }).querySelector('svg')).not.toBeNull()
  fireEvent.wheel(scrollport, { ctrlKey: true, deltaY: -10 })
  expect(screen.getByRole('menuitem', { name: 'Fit width' }).querySelector('svg')).toBeNull()
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
  fireEvent.pointerLeave(frame)
  act(() => { vi.advanceTimersByTime(150) })
  expect(onPreference).toHaveBeenCalledExactlyOnceWith({ kind: 'fixed', scale: 0.53 })
  await act(async () => { await vi.advanceTimersByTimeAsync(420) })
  expect(controls.hasAttribute('data-document-zoom-visible')).toBe(false)
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})
