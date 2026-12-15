// @vitest-environment jsdom
/** The preview layer draws each displayed capture in a floating panel the user can move, resize, raise and close. */
import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createSnapshotStore, type ObservableSnapshot, type SnapshotSelectorHook } from '@deepseek-ai/dsh-client-store'
import type { FrameRxId } from '@deepseek-ai/dsh-frame-forwarding/types'
import type { AppCastId, AppCastMedia, AppCastState } from '../src/types.ts'
import { CastFloats } from '../src/client/floats.ts'
import { FloatLayer, type FloatLayerProps } from '../src/client/FloatLayer.tsx'
import type { FloatRect } from '../src/client/float-geometry.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const dictionary: Record<string, string> = en

function translate(key: string, params?: Record<string, unknown>): string {
  const name = params?.name
  return (dictionary[key] ?? key).replace('{name}', typeof name === 'string' ? name : '')
}

function bind<T>(source: ObservableSnapshot<T>): SnapshotSelectorHook<T> {
  return <S,>(select: (value: T) => S): S =>
    select(useSyncExternalStore(listener => source.subscribe(listener), () => source.getSnapshot()))
}

const Portal: ReturnType<FloatLayerProps['useDocumentPortal']> = ({ children }) => <>{children}</>

function streaming(id: string, rx = `rx-${id}`): AppCastState {
  return {
    id: brandString<AppCastId>(id), active: false, status: 'streaming',
    window: { appName: 'App', title: id, width: 1600, height: 900 }, media: { rx: brandString<FrameRxId>(rx) },
  }
}

function setup(initial: readonly AppCastState[], reduce = false) {
  const windows = createSnapshotStore(initial)
  const floats = new CastFloats(() => ({ top: 0, width: 1600, height: 1000 }))
  floats.sync(initial)
  windows.subscribe(() => { floats.sync(windows.getSnapshot()) })
  const detach = vi.fn()
  const renderSlot = vi.fn((_name: string, _owner: object, options: { entryKey: string }) => <i data-effect={options.entryKey} />)
  const actions = {
    raise: vi.fn((id: AppCastId) => { floats.raise(id) }),
    move: vi.fn((id: AppCastId, x: number, y: number) => { floats.move(id, x, y) }),
    resize: vi.fn((id: AppCastId, rect: FloatRect) => { floats.resize(id, rect) }),
    dismiss: vi.fn(),
    retry: vi.fn(),
    openPermissions: vi.fn(),
    attach: vi.fn((_element: HTMLElement, _media: AppCastMedia, _failed: (message: string) => void) => detach),
    reducedMotion: () => reduce,
  }
  const props = {
    renderSlot, useWindows: bind(windows), useFloats: bind(floats.state), useDocumentPortal: () => Portal, t: translate, ...actions,
  } as Partial<FloatLayerProps> as FloatLayerProps
  const view = render(<FloatLayer {...props} />)
  const picture = (call = 0): HTMLElement => {
    const element = actions.attach.mock.calls[call]?.[0]
    if (element === undefined) throw new Error('no attached picture')
    return element
  }
  const show = (next: readonly AppCastState[]): void => { act(() => { windows.set(next) }) }
  return { ...view, ...actions, renderSlot, windows, floats, detach, picture, show }
}

const panel = (name: string): HTMLElement => screen.getByRole('region', { name })
const placement = (element: HTMLElement): string[] =>
  [element.style.left, element.style.top, element.style.width, element.style.height]

/** Press, travel and optionally release one pointer on `target`. */
function drag(target: Element, from: readonly [number, number], to: readonly [number, number], release = true): void {
  fireEvent.pointerDown(target, { pointerId: 1, button: 0, clientX: from[0], clientY: from[1] })
  fireEvent.pointerMove(target, { pointerId: 1, clientX: to[0], clientY: to[1] })
  if (release) fireEvent.pointerUp(target, { pointerId: 1, clientX: to[0], clientY: to[1] })
}

it('draws one named panel per capture at its record and raises a pressed panel without reordering the page', () => {
  const f = setup([streaming('a'), streaming('b')])
  const a = panel('App · a')
  const b = panel('App · b')
  expect(placement(a)).toEqual(['160px', '120px', '360px', '202.5px'])
  expect(placement(b)).toEqual(['528px', '120px', '360px', '202.5px'])
  expect([a.style.zIndex, b.style.zIndex]).toEqual(['1', '2'])
  fireEvent.pointerDown(a)
  expect(f.raise).toHaveBeenCalledWith('a')
  expect([a.style.zIndex, b.style.zIndex]).toEqual(['2', '1'])
  expect(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it('names the close button after the window and dismisses it', () => {
  const f = setup([{ ...streaming('a'), active: true }])
  expect(screen.getByText('App · a · Operating')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Close App · a' }))
  expect(f.dismiss).toHaveBeenCalledWith(f.windows.getSnapshot()[0])
})

it('shows a starting capture as loading and a failed capture with its reason and remedies', () => {
  const failed = (title: string, code: AppCastState['failure'] extends infer F | undefined ? F extends { code: infer C } ? C : never : never): AppCastState => ({
    id: brandString<AppCastId>(title), active: false, status: 'failed', failure: { code },
    window: { appName: 'App', title, width: 1800, height: 120 } })
  const states = [failed('c', 'screen-recording-required'), failed('d', 'capture-unavailable'), failed('e', 'capture-failed')]
  const f = setup([{ id: brandString<AppCastId>('a'), active: true, status: 'starting' }, ...states])
  expect(panel('Application cast').getAttribute('aria-busy')).toBe('true')
  expect(screen.getByRole('button', { name: 'Close Application cast' })).toBeTruthy()
  for (const title of ['c', 'd', 'e']) expect(placement(panel(`App · ${title}`)).slice(2)).toEqual(['360px', '202.5px'])
  const alert = (title: string) => within(panel(`App · ${title}`)).getByRole('alert')
  expect(alert('c').textContent).toContain('Allow Screen Recording for DSH Computer Use')
  const surface = alert('c').parentElement!
  const capture = vi.fn()
  surface.setPointerCapture = capture
  for (const button of within(alert('c')).getAllByRole('button')) {
    fireEvent.pointerDown(button, { pointerId: 1, button: 0 })
    fireEvent.pointerUp(button, { pointerId: 1 })
    fireEvent.click(button)
  }
  expect(capture).not.toHaveBeenCalled()
  expect(f.raise).toHaveBeenCalledWith('c')
  expect(f.openPermissions).toHaveBeenCalledOnce()
  expect(f.retry).toHaveBeenCalledWith(states[0])
  expect(alert('d').textContent).toContain('Live previews are unavailable in this Desktop')
  expect(alert('e').textContent).toContain('The preview could not start')
  for (const title of ['d', 'e']) expect(within(alert(title)).getAllByRole('button').map(button => button.textContent)).toEqual(['Retry'])
})

it('moves a panel with its picture and records where the release leaves it', () => {
  const f = setup([streaming('a')])
  const target = panel('App · a')
  drag(f.picture(), [200, 200], [300, 250], false)
  expect(placement(target).slice(0, 2)).toEqual(['260px', '170px'])
  expect(f.move).not.toHaveBeenCalled()
  fireEvent.pointerUp(f.picture(), { pointerId: 1, clientX: 300, clientY: 250 })
  expect(f.move).toHaveBeenCalledWith('a', 260, 170)
  expect(placement(target)).toEqual(['260px', '170px', '360px', '202.5px'])
  expect(target.hasAttribute('data-returning')).toBe(false)
})

it('keeps the drop when capture ends just before pointerup on the picture', () => {
  const f = setup([streaming('a')])
  const target = panel('App · a')
  drag(f.picture(), [200, 200], [300, 250], false)
  fireEvent.lostPointerCapture(f.picture(), { pointerId: 1, buttons: 0 })
  expect(placement(target).slice(0, 2)).toEqual(['260px', '170px'])
  expect(f.move).not.toHaveBeenCalled()
  fireEvent.pointerUp(f.picture(), { pointerId: 1, clientX: 320, clientY: 270 })
  expect(f.move).toHaveBeenCalledExactlyOnceWith('a', 280, 190)
  expect(placement(target).slice(0, 2)).toEqual(['280px', '190px'])
})

it('follows the same pointer outside the panel after capture loss until release', () => {
  const f = setup([streaming('a')])
  const target = panel('App · a')
  drag(f.picture(), [200, 200], [300, 250], false)
  fireEvent.lostPointerCapture(f.picture(), { pointerId: 1, buttons: 1 })
  expect(f.picture().closest('[data-dragging]')).not.toBeNull()
  fireEvent.pointerMove(document.body, { pointerId: 1, clientX: 800, clientY: 500, buttons: 1 })
  expect(placement(target).slice(0, 2)).toEqual(['760px', '420px'])
  fireEvent.pointerUp(window, { pointerId: 2, clientX: 950, clientY: 550 })
  expect(f.picture().closest('[data-dragging]')).not.toBeNull()
  expect(f.move).not.toHaveBeenCalled()
  fireEvent.pointerUp(window, { pointerId: 1, clientX: 810, clientY: 510 })
  expect(target.querySelector('[data-dragging]')).toBeNull()
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 10, clientY: 10 })
  fireEvent.pointerUp(window, { pointerId: 1, clientX: 10, clientY: 10 })
  expect(f.move).toHaveBeenCalledExactlyOnceWith('a', 770, 430)
  expect(placement(target).slice(0, 2)).toEqual(['770px', '430px'])
})

it('keeps only the current handle shielding the page and clears it on cancellation', () => {
  const f = setup([streaming('a')])
  const target = panel('App · a')
  const corner = target.querySelector('[data-corner="nw"]')!
  drag(f.picture(), [200, 200], [300, 250], false)
  const surface = f.picture().closest('[data-dragging]')!
  expect(surface).not.toBeNull()
  fireEvent.pointerDown(corner, { pointerId: 2, button: 0, clientX: 160, clientY: 120 })
  fireEvent.lostPointerCapture(corner, { pointerId: 2, buttons: 0 })
  expect(surface.hasAttribute('data-dragging')).toBe(false)
  expect(corner.hasAttribute('data-dragging')).toBe(true)
  fireEvent.pointerCancel(window, { pointerId: 2 })
  expect(corner.hasAttribute('data-dragging')).toBe(false)
  expect(f.resize).not.toHaveBeenCalled()
})

it('discards the drag on window blur or when the preview disappears', () => {
  const f = setup([streaming('a')])
  drag(f.picture(), [200, 200], [300, 250], false)
  const surface = f.picture().closest('[data-dragging]')!
  fireEvent.blur(window)
  expect(surface.hasAttribute('data-dragging')).toBe(false)
  fireEvent.pointerUp(window, { pointerId: 1, clientX: 300, clientY: 250 })
  expect(placement(panel('App · a')).slice(0, 2)).toEqual(['160px', '120px'])
  drag(f.picture(), [200, 200], [300, 250], false)
  expect(surface.hasAttribute('data-dragging')).toBe(true)
  f.show([])
  expect(surface.hasAttribute('data-dragging')).toBe(false)
  fireEvent.pointerUp(window, { pointerId: 1, clientX: 300, clientY: 250 })
  expect(f.move).not.toHaveBeenCalled()
})

it('resists a drag past the viewport edge and eases back to the kept position', () => {
  const f = setup([streaming('a')])
  const target = panel('App · a')
  drag(f.picture(), [200, 200], [1700, 200], false)
  const drawn = Number.parseFloat(target.style.left)
  expect(drawn).toBeGreaterThan(1240)
  expect(drawn).toBeLessThan(1360)
  fireEvent.pointerUp(f.picture(), { pointerId: 1, clientX: 1700, clientY: 200 })
  expect(f.move).toHaveBeenCalledWith('a', 1240, 120)
  expect(target.style.left).toBe('1240px')
  expect(target.hasAttribute('data-returning')).toBe(true)
  fireEvent.transitionEnd(within(target).getByRole('button'))
  expect(target.hasAttribute('data-returning')).toBe(true)
  fireEvent.transitionEnd(target)
  expect(target.hasAttribute('data-returning')).toBe(false)
  // A panel already at the edge returns without recording another move.
  drag(f.picture(), [200, 200], [400, 200])
  expect(f.move).toHaveBeenCalledOnce()
  expect(target.hasAttribute('data-returning')).toBe(true)
})

it('stops at the viewport edge without resistance when reduced motion is requested', () => {
  const f = setup([streaming('a')], true)
  const target = panel('App · a')
  drag(f.picture(), [200, 200], [1700, 200], false)
  expect(target.style.left).toBe('1240px')
  fireEvent.pointerUp(f.picture(), { pointerId: 1, clientX: 1700, clientY: 200 })
  expect(f.move).toHaveBeenCalledWith('a', 1240, 120)
  expect(target.hasAttribute('data-returning')).toBe(false)
})

it('resizes proportionally from a corner, capturing the pointer where the platform supports it', () => {
  const f = setup([streaming('a')])
  const target = panel('App · a')
  const corner = target.querySelector('[data-corner="se"]')
  if (!(corner instanceof HTMLElement)) throw new Error('missing corner')
  const capture = vi.fn()
  corner.setPointerCapture = capture
  drag(corner, [520, 322], [570, 322], false)
  fireEvent.lostPointerCapture(corner, { pointerId: 1 })
  fireEvent.pointerUp(window, { pointerId: 1, clientX: 620, clientY: 322 })
  expect(corner.hasAttribute('data-dragging')).toBe(false)
  expect(capture).toHaveBeenCalledWith(1)
  const [id, rect] = f.resize.mock.calls[0] ?? []
  expect(id).toBe('a')
  expect([rect?.x, rect?.y]).toEqual([160, 120])
  expect(rect?.width).toBeCloseTo(360 + 100 / (1 + (9 / 16) ** 2))
  expect(Number.parseFloat(target.style.width)).toBeCloseTo(rect?.width ?? 0)
  expect(f.move).not.toHaveBeenCalled()
})

it('records nothing for a press released in place, another pointer, a secondary button or a cancelled drag', () => {
  const f = setup([streaming('a')])
  const target = panel('App · a')
  fireEvent.pointerDown(f.picture(), { pointerId: 1, button: 0, clientX: 200, clientY: 200 })
  fireEvent.pointerMove(f.picture(), { pointerId: 2, clientX: 400, clientY: 400 })
  fireEvent.pointerUp(f.picture(), { pointerId: 2, clientX: 400, clientY: 400 })
  fireEvent.pointerCancel(f.picture(), { pointerId: 2 })
  expect(target.style.left).toBe('160px')
  fireEvent.pointerUp(f.picture(), { pointerId: 1, clientX: 200, clientY: 200 })
  fireEvent.pointerDown(f.picture(), { pointerId: 3, button: 2, clientX: 200, clientY: 200 })
  fireEvent.pointerMove(f.picture(), { pointerId: 3, clientX: 400, clientY: 400 })
  expect(target.style.left).toBe('160px')
  drag(f.picture(), [200, 200], [300, 300], false)
  fireEvent.lostPointerCapture(f.picture(), { pointerId: 1 })
  fireEvent.pointerCancel(window, { pointerId: 1 })
  fireEvent.pointerUp(f.picture(), { pointerId: 1, clientX: 300, clientY: 300 })
  expect(target.style.left).toBe('160px')
  expect(f.move).not.toHaveBeenCalled()
  expect(f.resize).not.toHaveBeenCalled()
  expect(f.raise).toHaveBeenCalled()
})

it('attaches the frames once per receive channel and shows a failure that ends the display', () => {
  const f = setup([streaming('a')])
  const [element, media, failed] = f.attach.mock.calls[0] ?? []
  expect(media).toEqual({ rx: 'rx-a' })
  expect(element !== undefined && panel('App · a').contains(element)).toBe(true)
  f.show([{ ...streaming('a'), active: true }])
  expect(f.attach).toHaveBeenCalledOnce()
  act(() => { failed?.('GPU lost') })
  expect(screen.getByRole('alert').textContent).toBe('The preview picture could not be shown GPU lost')
  f.show([streaming('a', 'rx-b')])
  expect(f.detach).toHaveBeenCalledOnce()
  expect(f.attach).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('alert')).toBeNull()
  f.show([{ ...streaming('a', 'rx-b'), status: 'failed', failure: { code: 'capture-failed' } }])
  expect(f.detach).toHaveBeenCalledTimes(2)
  expect(screen.getAllByRole('alert')).toHaveLength(1)
  f.show([])
  expect(screen.queryByRole('region')).toBeNull()
})

it('renders nothing without a displayed capture, including a record whose capture already left', () => {
  const f = setup([])
  expect(f.container.innerHTML).toBe('')
  act(() => { f.floats.sync([streaming('a')]) })
  expect(f.container.innerHTML).toBe('')
})

it('positions independent keyed overlays without remounting the document or replaying a moved layer', () => {
  const window = streaming('a')
  const cursor = { key: 'pointer', frameRate: 15, data: { x: 56 } }
  const highlight = { key: 'highlight', frameRate: 15, data: { active: true } }
  const f = setup([{ ...window, overlays: [highlight, cursor] }])
  const effect = () => panel('App · a').querySelector('[data-effect="pointer"]')!
  const first = effect()
  expect(f.renderSlot).toHaveBeenCalledWith('app-cast.overlay',
    { data: cursor.data, frameRate: 15, width: 1600, height: 900 }, { entryKey: 'pointer' })
  expect(first.parentElement!.getAttribute('aria-hidden')).toBe('true')
  const moved = { ...cursor, rect: { x: 400, y: 90, width: 320, height: 450 } }
  f.show([{ ...window, overlays: [moved] }])
  expect(effect()).toBe(first)
  expect(placement(first.parentElement!)).toEqual(['25%', '10%', '20%', '50%'])
  expect(f.renderSlot).toHaveBeenLastCalledWith('app-cast.overlay',
    { data: cursor.data, frameRate: 15, width: 320, height: 450 }, { entryKey: 'pointer' })
  f.show([window])
  expect(effect()).toBeNull()
  expect(f.attach).toHaveBeenCalledOnce()
  expect(f.detach).not.toHaveBeenCalled()
})
