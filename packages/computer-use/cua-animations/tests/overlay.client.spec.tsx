// @vitest-environment jsdom
/** The optional preview consumer mounts through the slot declaration and owns no capture. */
import { Context } from '@deepseek-ai/cordis'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import * as client from '../src/client/index.ts'
import { Pointer } from '../src/client/Pointer.tsx'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('waits for the preview slot and follows its withdrawal, redeclaration and plugin disposal', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SlotRegistry)
    const plugin = ctx.plugin(client)
    await plugin
    const declare = () => ctx.slots.register({ name: 'root', children: {
      'app-cast.overlay': { kind: 'keyed', scope: 'root' },
    } } as never, () => null)
    const remove = declare()
    const entries = () => ctx.slots.entries('app-cast.overlay')
    expect(entries()[0]?.component).toBe(Pointer)
    expect(entries()[0]?.options.key).toBe('cua-pointer')
    remove()
    declare()
    expect(entries()).toHaveLength(1)
    await plugin.dispose()
    expect(entries()).toHaveLength(0)
  } finally { await ctx.fiber.dispose() }
})

function props(update = {}): PropsRuntime<'app-cast.overlay'> {
  return {
    data: { sequence: 1, startedAt: Date.now(), x: 50, y: 10, fromX: 10, fromY: 5, toX: 50, toY: 10,
      travelMs: 300, clicks: 0, dragMs: 0, holdMs: 0, reducedMotion: false, ...update },
    width: 200, height: 100, frameRate: 15,
  } as PropsRuntime<'app-cast.overlay'>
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

it('joins the active interval once and leaves the CSS clock running across geometry changes', () => {
  vi.useFakeTimers()
  vi.setSystemTime(500)
  const data = props({ startedAt: 450, toX: 120, toY: 50, clicks: 1, dragMs: 500 })
  const view = render(<Pointer {...data} />)
  const style = (view.container.firstElementChild as HTMLElement).style
  expect(style.getPropertyValue('--begin')).toBe('-50ms')
  expect(style.getPropertyValue('--approach-curve')).toMatch(/^linear\(/u)
  expect(style.getPropertyValue('--contact')).toBe('325ms')
  expect(style.getPropertyValue('--start')).toBe('525ms')
  expect(style.getPropertyValue('--slide')).toBe('500ms')
  expect(style.getPropertyValue('--release')).toBe('1025ms')
  vi.advanceTimersByTime(100)
  view.rerender(<Pointer {...data} width={100} />)
  expect(style.getPropertyValue('--begin')).toBe('-50ms')
  expect(vi.getTimerCount()).toBe(0)
})

it.each([
  { clicks: 1, holdMs: 0, lastContact: 375, release: 375 },
  { clicks: 1, holdMs: 5000, lastContact: 375, release: 5375 },
  { clicks: 2, holdMs: 0, lastContact: 493.5, release: 493.5 },
  { clicks: 2, holdMs: 800, lastContact: 1293.5, release: 2093.5 },
])('times $clicks press(es) with a $holdMs ms hold without building a drag curve', ({ clicks, holdMs, lastContact, release }) => {
  vi.useFakeTimers()
  const view = render(<Pointer {...props({ clicks, holdMs })} frameRate={120} />)
  const style = (view.container.firstElementChild as HTMLElement).style
  expect(style.getPropertyValue('--contact')).toBe('375ms')
  expect(view.container.querySelector('[data-double]') !== null).toBe(clicks === 2)
  if (clicks === 2) {
    expect(style.getPropertyValue('--lift')).toBe(`${375 + holdMs}ms`)
    expect(style.getPropertyValue('--press-again')).toBe(`${435 + holdMs}ms`)
  }
  expect(style.getPropertyValue('--second')).toBe(`${lastContact}ms`)
  expect(style.getPropertyValue('--release')).toBe(`${release}ms`)
  expect(style.getPropertyValue('--slide')).toBe('0ms')
  expect(style.getPropertyValue('--slide-curve')).toBe('step-end')
})

it('keeps the sample at 66.7 ms when a 120 ms slide ends before the next frame at 15 fps', () => {
  const view = render(<Pointer {...props({ clicks: 1, toX: 150, dragMs: 120 })} />)
  const style = (view.container.firstElementChild as HTMLElement).style
  const curve = style.getPropertyValue('--slide-curve')
  const stopsMs = Array.from(curve.matchAll(/([\d.]+)%/gu), match => Number(match[1]) / 100 * 120)
  expect(stopsMs).toHaveLength(5)
  expect(stopsMs[1]).toBeCloseTo(1000 / 15)
  expect(stopsMs[2]).toBeCloseTo(1000 / 15)
  expect(stopsMs.slice(3)).toEqual([120, 120])
  expect(style.getPropertyValue('--slide')).toBe('120ms')
})
