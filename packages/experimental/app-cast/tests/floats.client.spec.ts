// @vitest-environment jsdom
/** Panel records follow the displayed captures: placement, late aspect ratios, arrangement and stacking. */
import { describe, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { AppCastId, AppCastState, AppCastWindow } from '../src/types.ts'
import { CastFloats } from '../src/client/floats.ts'
import { DEFAULT_RATIO, type FloatBounds } from '../src/client/float-geometry.ts'

const wide: FloatBounds = { top: 0, width: 1600, height: 1000 }

/** A capture without a reported window size is still starting. */
function capture(id: string, size?: Pick<AppCastWindow, 'width' | 'height'>): AppCastState {
  return {
    id: brandString<AppCastId>(id), visit: 1, active: true, status: size === undefined ? 'starting' : 'streaming',
    ...size && { window: { appName: 'App', title: id, ...size } },
  }
}

function failed(id: string, size: Pick<AppCastWindow, 'width' | 'height'>): AppCastState {
  return { ...capture(id, size), status: 'failed', failure: { code: 'capture-failed' } }
}

function fixture(initial: FloatBounds = wide) {
  let bounds = initial
  const floats = new CastFloats(() => bounds)
  return {
    floats,
    panels: () => floats.state.getSnapshot().panels,
    rect: (id: string) => floats.state.getSnapshot().panels.find(panel => panel.id === id)?.rect,
    viewport: (next: FloatBounds) => { bounds = next },
  }
}

describe('placement', () => {
  it('opens the first panel at the default origin in 16:9 and the next beside it, each above the last', () => {
    const f = fixture()
    f.floats.sync([capture('a')])
    expect(f.panels()).toEqual([{
      id: 'a', rect: { x: 160, y: 120, width: 360, height: 202.5 }, ratio: 16 / 9, arranged: false, layer: 1,
    }])
    f.floats.sync([capture('a'), capture('b')])
    expect(f.panels()[1]).toEqual({
      id: 'b', rect: { x: 528, y: 120, width: 360, height: 202.5 }, ratio: 16 / 9, arranged: false, layer: 2,
    })
  })

  it('places beside the size a panel draws at, so a tall window does not overlap the panel below it', () => {
    const f = fixture({ top: 0, width: 800, height: 1200 })
    f.floats.sync([capture('a', { width: 900, height: 1600 }), capture('b', { width: 1600, height: 900 })])
    f.floats.sync([capture('a', { width: 900, height: 1600 }), capture('b', { width: 1600, height: 900 }), capture('c')])
    expect(f.rect('a')).toEqual({ x: 160, y: 120, width: 202.5, height: 360 })
    expect(f.rect('b')).toEqual({ x: 370.5, y: 120, width: 360, height: 202.5 })
    expect(f.rect('c')).toEqual({ x: 160, y: 488, width: 360, height: 202.5 })
  })

  it('uses the default ratio until the Host reports a window with area', () => {
    const f = fixture()
    f.floats.sync([capture('a', { width: 0, height: 900 })])
    expect(f.panels()[0]?.ratio).toBe(16 / 9)
  })
})

describe('late aspect ratio', () => {
  it('takes the real size in place while it still fits there', () => {
    const f = fixture()
    f.floats.sync([capture('a'), capture('b')])
    f.floats.sync([capture('a', { width: 1200, height: 900 }), capture('b')])
    expect(f.panels()[0]).toMatchObject({ rect: { x: 160, y: 120, width: 360, height: 270 }, ratio: 4 / 3, layer: 1 })
  })

  it('places an untouched panel again when its real size would overlap another panel', () => {
    const f = fixture({ top: 0, width: 800, height: 1000 })
    f.floats.sync([capture('a'), capture('b')])
    expect(f.rect('b')).toEqual({ x: 160, y: 330.5, width: 360, height: 202.5 })
    f.floats.sync([capture('a', { width: 900, height: 1600 }), capture('b')])
    expect(f.rect('a')).toEqual({ x: 528, y: 330.5, width: 202.5, height: 360 })
  })

  it('reshapes a moved panel around its top-left corner and tucks it into the viewport', () => {
    const f = fixture()
    f.floats.sync([capture('a')])
    f.floats.move(brandString<AppCastId>('a'), 1200, 700)
    expect(f.panels()[0]?.arranged).toBe(true)
    f.floats.sync([capture('a', { width: 900, height: 1600 })])
    expect(f.rect('a')).toEqual({ x: 1200, y: 640, width: 202.5, height: 360 })
  })

  it('keeps a resized panel arranged with its rectangle', () => {
    const f = fixture()
    f.floats.sync([capture('a')])
    const rect = { x: 10, y: 20, width: 480, height: 270 }
    f.floats.resize(brandString<AppCastId>('a'), rect)
    expect(f.panels()[0]).toMatchObject({ rect, arranged: true })
    f.floats.sync([capture('a', { width: 1600, height: 1200 })])
    expect(f.rect('a')).toEqual({ x: 10, y: 20, width: 480, height: 360 })
  })
})

it('shapes a failed panel for its message and buttons instead of the source window ratio', () => {
  const f = fixture()
  const flat = { width: 1800, height: 120 }
  f.floats.sync([capture('a', flat)])
  expect(f.rect('a')).toEqual({ x: 160, y: 120, width: 360, height: 24 })
  f.floats.sync([failed('a', flat)])
  expect(f.panels()[0]).toMatchObject({
    ratio: DEFAULT_RATIO, rect: { x: 160, y: 120, width: 360, height: 202.5 },
  })
  f.floats.sync([capture('a', flat)])
  expect(f.rect('a')).toEqual({ x: 160, y: 120, width: 360, height: 24 })
})

describe('records and stacking', () => {
  it('forgets a panel whose capture left and opens it again on top when it returns', () => {
    const f = fixture()
    f.floats.sync([capture('a'), capture('b')])
    f.floats.sync([capture('b')])
    expect(f.panels().map(panel => panel.id)).toEqual(['b'])
    f.floats.sync([capture('b'), capture('a')])
    expect(f.panels().map(panel => [panel.id, panel.layer])).toEqual([['b', 2], ['a', 3]])
  })

  it('raises a panel once and publishes nothing for an unchanged or unknown panel', () => {
    const f = fixture()
    f.floats.sync([capture('a'), capture('b')])
    f.floats.raise(brandString<AppCastId>('a'))
    expect(f.panels().map(panel => panel.layer)).toEqual([3, 2])
    const listener = vi.fn()
    const unsubscribe = f.floats.state.subscribe(listener)
    const unknown = brandString<AppCastId>('unknown')
    f.floats.raise(brandString<AppCastId>('a'))
    f.floats.raise(unknown)
    f.floats.move(unknown, 1, 1)
    f.floats.resize(unknown, { x: 1, y: 1, width: 240, height: 135 })
    f.floats.sync([capture('a'), capture('b')])
    f.floats.refresh()
    expect(listener).not.toHaveBeenCalled()
    unsubscribe()
  })

  it('publishes a resized viewport without changing the records', () => {
    const f = fixture()
    f.floats.sync([capture('a')])
    const before = f.floats.state.getSnapshot()
    f.viewport({ top: 52, width: 500, height: 400 })
    f.floats.refresh()
    const after = f.floats.state.getSnapshot()
    expect(after.bounds).toEqual({ top: 52, width: 500, height: 400 })
    expect(after.panels).toBe(before.panels)
  })
})
