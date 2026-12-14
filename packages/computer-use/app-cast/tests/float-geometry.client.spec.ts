// @vitest-environment jsdom
/** Panel geometry: sizes in the window aspect, drawing inside the viewport, placement, moves and corner resizes. */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_RATIO, drawnRect, initialShape, movedFrame, placedRect, reshapedRect, resizedRect, sameRect, type FloatBounds,
} from '../src/client/float-geometry.ts'

const wide: FloatBounds = { top: 0, width: 1600, height: 1000 }
const shape = { width: 360, height: 202.5 }
const first = { x: 160, y: 120, ...shape }

describe('panel size', () => {
  it('starts at a 360px long edge in the window aspect, held to 60% of the available viewport', () => {
    expect(initialShape(DEFAULT_RATIO, wide)).toEqual(shape)
    expect(initialShape(0.5, wide)).toEqual({ width: 180, height: 360 })
    expect(initialShape(DEFAULT_RATIO, { top: 0, width: 500, height: 400 })).toEqual({ width: 300, height: 168.75 })
    // The viewport share wins over the 240px minimum, and the height available starts below the caption floor.
    expect(initialShape(DEFAULT_RATIO, { top: 0, width: 300, height: 300 })).toEqual({ width: 180, height: 101.25 })
    expect(initialShape(1, { top: 600, width: 1600, height: 1000 })).toEqual({ width: 240, height: 240 })
    expect(initialShape(1, { top: 52, width: 800, height: 40 })).toEqual({ width: 0, height: 0 })
  })

  it('draws a record fitted inside the viewport and below the caption floor', () => {
    expect(drawnRect({ x: 1500, y: 950, ...shape }, DEFAULT_RATIO, wide)).toEqual({ x: 1240, y: 797.5, ...shape })
    expect(drawnRect({ x: 100, y: 10, width: 700, height: 393.75 }, DEFAULT_RATIO, { top: 0, width: 500, height: 400 }))
      .toEqual({ x: 100, y: 10, width: 300, height: 168.75 })
    expect(drawnRect({ x: 10, y: 0, ...shape }, DEFAULT_RATIO, { top: 52, width: 1600, height: 1000 }))
      .toEqual({ x: 10, y: 52, ...shape })
  })

  it('reshapes a record around its corner and long edge, moving only as far as drawing inside requires', () => {
    expect(reshapedRect({ x: 1200, y: 700, ...shape }, 9 / 16, wide)).toEqual({ x: 1200, y: 640, width: 202.5, height: 360 })
    expect(reshapedRect({ x: 0, y: 0, width: 700, height: 393.75 }, 4 / 3, { top: 0, width: 500, height: 400 }))
      .toEqual({ x: 0, y: 0, width: 700, height: 525 })
  })
})

describe('placement', () => {
  it('puts the first panel at the default origin, inside the viewport', () => {
    expect(placedRect(shape, [], wide)).toEqual(first)
    expect(placedRect(shape, [], { top: 0, width: 400, height: 300 })).toEqual({ x: 40, y: 97.5, ...shape })
  })

  it('tries the right, left, bottom and top of a shown panel, 8px apart and inside the viewport', () => {
    expect(placedRect(shape, [first], wide)).toEqual({ x: 528, y: 120, ...shape })
    expect(placedRect(shape, [{ x: 500, y: 120, ...shape }], { top: 0, width: 900, height: 700 }))
      .toEqual({ x: 132, y: 120, ...shape })
    expect(placedRect(shape, [first], { top: 0, width: 800, height: 700 })).toEqual({ x: 160, y: 330.5, ...shape })
    expect(placedRect(shape, [{ x: 160, y: 400, ...shape }], { top: 0, width: 800, height: 650 }))
      .toEqual({ x: 160, y: 189.5, ...shape })
  })

  it('skips positions over any shown panel and steps diagonally when nothing beside them fits', () => {
    expect(placedRect(shape, [first, { x: 528, y: 120, ...shape }], wide)).toEqual({ x: 160, y: 330.5, ...shape })
    const small = { top: 0, width: 600, height: 400 }
    expect(placedRect(shape, [first], small)).toEqual({ x: 184, y: 144, ...shape })
    expect(placedRect(shape, [first, first, first, first, first], small)).toEqual({ x: 240, y: 197.5, ...shape })
  })

  it('keeps the position of a panel placed again while its new size still fits there', () => {
    const portrait = { width: 202.5, height: 360 }
    expect(placedRect(portrait, [{ x: 528, y: 120, ...shape }], wide, first)).toEqual({ ...first, ...portrait })
    expect(placedRect(portrait, [{ x: 160, y: 330.5, ...shape }], { top: 0, width: 800, height: 1000 }, first))
      .toEqual({ x: 528, y: 330.5, ...portrait })
  })
})

describe('move', () => {
  const start = { x: 100, y: 100, ...shape }

  it('follows the pointer inside the viewport', () => {
    const moved = { ...start, x: 150, y: 120 }
    expect(movedFrame(start, 50, 20, wide, true)).toEqual({ drawn: moved, kept: moved })
  })

  it('draws travel past an edge resisted and keeps the nearest rectangle inside', () => {
    const { drawn, kept } = movedFrame(start, 1400, -500, wide, true)
    expect(kept).toEqual({ ...start, x: 1240, y: 0 })
    expect(drawn.x - kept.x).toBeCloseTo(120 * (1 - Math.exp(-260 / 120)))
    expect(drawn.y - kept.y).toBeCloseTo(-120 * (1 - Math.exp(-400 / 120)))
    expect(movedFrame(start, 1141, 0, wide, true).drawn.x - 1240).toBeCloseTo(1, 1)
    expect(movedFrame(start, 1e6, 0, wide, true).drawn.x).toBeLessThanOrEqual(1240 + 120)
  })

  it('stops at the edge when travel is not resisted', () => {
    const frame = movedFrame(start, 1400, 0, wide, false)
    expect(frame.kept.x).toBe(1240)
    expect(frame.drawn).toEqual(frame.kept)
  })
})

describe('corner resize', () => {
  const start = { x: 100, y: 100, ...shape }

  it('scales along the diagonal while the opposite corner stays fixed', () => {
    const se = resizedRect(start, 'se', 100, 0, DEFAULT_RATIO, wide)
    expect([se.x, se.y]).toEqual([100, 100])
    expect(se.width).toBeCloseTo(360 + 100 / (1 + (9 / 16) ** 2))
    expect(se.width / se.height).toBeCloseTo(DEFAULT_RATIO)
    const grown = { width: 460, height: 258.75 }
    expect(resizedRect(start, 'nw', -100, -56.25, DEFAULT_RATIO, wide)).toEqual({ x: 0, y: 43.75, ...grown })
    expect(resizedRect(start, 'ne', 100, -56.25, DEFAULT_RATIO, wide)).toEqual({ x: 100, y: 43.75, ...grown })
    expect(resizedRect(start, 'sw', -100, 56.25, DEFAULT_RATIO, wide)).toEqual({ x: 0, y: 100, ...grown })
  })

  it('keeps the long edge from 240 to 720 and the dragged corner inside the viewport', () => {
    expect(resizedRect(start, 'se', -500, 0, DEFAULT_RATIO, wide)).toEqual({ x: 100, y: 100, width: 240, height: 135 })
    expect(resizedRect({ x: 0, y: 0, ...shape }, 'se', 2000, 2000, DEFAULT_RATIO, { top: 0, width: 4000, height: 4000 }).width)
      .toBe(720)
    expect(resizedRect({ x: 1200, y: 100, ...shape }, 'se', 500, 0, DEFAULT_RATIO, wide).width).toBe(400)
    expect(resizedRect(start, 'nw', -1000, -1000, DEFAULT_RATIO, { top: 52, width: 1600, height: 1000 }).y).toBeCloseTo(52)
  })
})

it('compares rectangles coordinate by coordinate', () => {
  expect(sameRect(first, { ...first })).toBe(true)
  expect(sameRect(first, { ...first, height: 1 })).toBe(false)
})
