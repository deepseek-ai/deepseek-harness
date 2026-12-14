// @vitest-environment jsdom
/** The optional preview consumer mounts through the slot declaration and owns no capture. */
import { Context } from '@deepseek-ai/cordis'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as client from '../src/client/index.ts'
import { Pointer } from '../src/client/Pointer.tsx'

const getAnimations = vi.fn<() => object[]>()
const original = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations')

beforeEach(() => {
  getAnimations.mockReset().mockReturnValue([])
  Object.defineProperty(Element.prototype, 'getAnimations', { value: getAnimations, configurable: true })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  if (original) Object.defineProperty(Element.prototype, 'getAnimations', original)
  else Reflect.deleteProperty(Element.prototype, 'getAnimations')
})

it('waits for the preview slot and follows its withdrawal, redeclaration and plugin disposal', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SlotRegistry)
    const plugin = ctx.plugin(client)
    await plugin
    const declare = () => ctx.slots.register({ name: 'root', children: {
      'app-cast.post-effect': { kind: 'keyed', scope: 'root' },
    } } as never, () => null)
    const remove = declare()
    const entries = () => ctx.slots.entries('app-cast.post-effect')
    expect(entries()[0]?.component).toBe(Pointer)
    expect(entries()[0]?.options.key).toBe('cua-pointer')
    remove()
    declare()
    expect(entries()).toHaveLength(1)
    await plugin.dispose()
    expect(entries()).toHaveLength(0)
  } finally { await ctx.fiber.dispose() }
})

function props(update = {}): PropsRuntime<'app-cast.post-effect'> {
  return {
    data: { sequence: 1, startedAt: Date.now(), x: 50, y: 10, fromX: 10, fromY: 5, toX: 50, toY: 10,
      travelMs: 300, clicks: 0, dragMs: 0, holdMs: 0, reducedMotion: false, ...update },
    width: 200, height: 100, frameRate: 15,
  } as PropsRuntime<'app-cast.post-effect'>
}

it('keeps an action mounted across resizes, restarts identical clicks and rejects malformed data', () => {
  const view = render(<Pointer {...props()} />)
  const element = () => view.container.firstElementChild as HTMLElement
  const first = element()
  expect(first.style.getPropertyValue('--at')).toBe('translate(25%, 10%)')
  expect(first.style.getPropertyValue('--from')).toBe('translate(5%, 5%)')
  expect(first.style.getPropertyValue('--travel')).toBe('300ms')
  const click = props({ clicks: 2, sequence: 2 })
  view.rerender(<Pointer {...click} />)
  const tapped = element()
  expect(tapped.querySelectorAll('span')).toHaveLength(3)
  view.rerender(<Pointer {...click} width={100} />)
  expect(element()).toBe(tapped)
  expect(tapped.style.getPropertyValue('--at')).toBe('translate(50%, 10%)')
  view.rerender(<Pointer {...props({ clicks: 2, sequence: 3 })} />)
  expect(element()).not.toBe(tapped)
  view.rerender(<Pointer {...props({ travelMs: -1 })} />)
  expect(element()).toBeNull()
})

it('places a drag at its destination with a static trace when motion is reduced', () => {
  const view = render(<Pointer {...props({ toX: 100, toY: 60, clicks: 1, dragMs: 500, reducedMotion: true })} />)
  const root = view.container.firstElementChild as HTMLElement
  expect(root.style.getPropertyValue('--delta')).toBe('translate(25%, 50%)')
  expect(root.style.getPropertyValue('--travel')).toBe('0ms')
  expect(root.style.getPropertyValue('--slide')).toBe('0ms')
  expect(root.querySelector('line')?.getAttribute('y2')).toBe('60')
  expect(root.dataset.static).toBe('true')
})

it('joins late, samples only at the configured cadence and stops at completion or unmount', () => {
  vi.useFakeTimers()
  vi.setSystemTime(500)
  const track = { effect: { getComputedTiming: () => ({ endTime: 300 }) }, pause: vi.fn(), currentTime: 0 }
  getAnimations.mockReturnValue([track, { effect: null, pause: vi.fn() }])
  const data = props({ startedAt: 450 })
  const view = render(<Pointer {...data} frameRate={10} />)
  expect(track.pause).toHaveBeenCalledOnce()
  expect(track.currentTime).toBe(50)
  vi.advanceTimersByTime(99)
  expect(track.currentTime).toBe(50)
  view.rerender(<Pointer {...data} width={100} frameRate={10} />)
  vi.advanceTimersByTime(1)
  expect(track.currentTime).toBe(150)
  vi.advanceTimersByTime(150)
  expect(track.currentTime).toBe(300)
  expect(vi.getTimerCount()).toBe(0)
  view.rerender(<Pointer {...props({ sequence: 2 })} />)
  expect(vi.getTimerCount()).toBe(1)
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})
