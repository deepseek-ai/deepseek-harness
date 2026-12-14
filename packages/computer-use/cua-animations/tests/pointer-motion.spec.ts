/** Reference vectors from the two native implementations, expressed in logical window units. */
import { expect, it } from 'vitest'
import { ease } from '../src/cue.ts'
import { planPointer } from '../src/pointer-motion.ts'

const pose = { event: 'sample' as const, id: 1, x: 100, y: 100, angle: 0, spin: 0, axial: 1,
  pressScale: 1, scale: 1, placed: true }
const move = { kind: 'move' as const }
const click = { kind: 'click' as const, count: 1, holdMs: 0 }

it.each([[0.49, 0], [0.5, 188.696], [20, 235], [320, 400], [1000, 568.909], [5000, 660]])(
  'dispatches a move of %s logical pixels at arrival', (distance, expected) => {
    const plan = planPointer({ x: (100 + distance) * 2, y: 200, gesture: move }, { ...pose, scale: 2 })
    expect(plan.travelMs).toBeCloseTo(expected, 2)
    expect(plan.dispatchMs).toBe(plan.travelMs)
    expect(plan.restMs).toBe(0)
    expect(plan.press).toBeNull()
  })

it.each([
  [0, 0, 0, 16.666666667], [0.1, 0.096127278, 1.935801285, 16.464708777],
  [0.25, 0.447997064, 2.159942757, -6.325268753], [0.5, 0.814074335, 0.917652624, -3.276312296],
  [0.9, 0.994481159, 0.113710393, -1.242048152], [1, 1, 0, -1.041666667],
])('solves the easing curve and its derivatives at %s', (u, p, v, a) => {
  const { position, velocity, acceleration } = ease(u)
  expect(position).toBeCloseTo(p, 8)
  expect(velocity).toBeCloseTo(v, 8)
  expect(acceleration).toBeCloseTo(a, 8)
})

it('continues a turn from the pose actually reached, including tilt, spin and compression', () => {
  const { approach } = planPointer({ x: 500, y: 100, gesture: move }, pose)
  expect(approach).toHaveLength(120)
  expect(approach[10]!.x).toBeCloseTo(136.7760547, 6)
  expect(approach[10]!.angle).toBeCloseTo(0.062458381, 6)
  expect(approach[10]!.spin).toBeCloseTo(2.915682825, 6)
  expect(approach[10]!.axial).toBeCloseTo(0.768995467, 6)
  expect(approach.at(-1)).toMatchObject({ x: 500, y: 100, angle: 0, spin: 0, axial: 1 })
  const sample = { ...pose, ...approach[24]! }
  const next = planPointer({ x: sample.x, y: 400, gesture: move }, sample)
  expect(next.approach).toHaveLength(112)
  expect(next.approach[10]!.angle).toBeCloseTo(0.395887843, 6)
  expect(next.approach[10]!.axial).toBeCloseTo(0.718244785, 6)
})

it('caps stretch in each direction and does not tilt along the mirror axis', () => {
  const tip = planPointer({ x: 100, y: 100, gesture: move }, { ...pose, x: 900, y: 900 }).approach
  const tail = planPointer({ x: 900, y: 900, gesture: move }, pose).approach
  expect(Math.max(...tip.map(f => f.axial))).toBeCloseTo(1.499903821, 6)
  expect(Math.min(...tail.map(f => f.axial))).toBeCloseTo(0.666730786, 6)
  expect(tip.every(f => Math.abs(f.angle) < 1e-12)).toBe(true)
})

it('places immediately, presses at 75 ms and releases without waiting for the rebound', () => {
  const plan = planPointer({ x: 500, y: 700, gesture: click }, { ...pose, placed: false })
  expect(plan).toMatchObject({ approach: [], contactMs: 75, dispatchMs: 75, releaseMs: 75, restMs: 200 })
  const track = plan.press!
  expect(track.times).toHaveLength(31)
  expect(track.times.at(-1)).toBe(0.245)
  expect(track.scale[3]).toBeCloseTo(0.905572118, 6)
  expect(track.dip[3]).toBeCloseTo(0.708209114, 6)
  expect(track.scale[19]).toBeCloseTo(1.034462576, 6)
  expect(track.glow[19]).toBeCloseTo(0.367711372, 6)
  const resumed = planPointer({ x: 100, y: 100, gesture: click }, { ...pose, pressScale: 0.9 })
  expect(resumed.press!.scale[3]).toBeCloseTo(0.864589544, 6)
})

it('dispatches on the last contact of a double click', () => {
  const plan = planPointer({ x: 100, y: 100, gesture: { ...click, count: 2 } }, pose)
  expect(plan).toMatchObject({ contactMs: 75, dispatchMs: 193.5, releaseMs: 193.5, restMs: 200 })
  expect(plan.press!.times).toHaveLength(47)
  expect(plan.press!.scale[17]).toBe(0.952)
  expect(plan.press!.times[25]).toBe(0.1935)
  expect(plan.press!.times.at(-1)).toBe(0.3635)
})

it('includes the hold in release and cooldown, bounding sample count independently of duration', () => {
  const held = (holdMs: number) => planPointer({ x: 100, y: 100, gesture: { ...click, holdMs } }, pose)
  const track = held(1000).press!
  expect(track.times).toHaveLength(61)
  expect(track.glow[16]).toBeCloseTo(0.258027771, 6)
  expect(track.halo[16]).toBeCloseTo(11.483626909, 6)
  const long = held(2 ** 31 - 1)
  expect(long.press!.times).toHaveLength(331)
  expect(long.restMs).toBe(2 ** 31 - 1 + 200)
})

it.each([[500, 500, 500], [1, 500, 60], [500, 100.1, 0]])(
  'aligns dispatch and slide start for a %s ms drag to %s', (durationMs, toY, slide) => {
    const plan = planPointer({ x: 420, y: 100, gesture: { kind: 'drag', toX: 420, toY, durationMs } }, pose)
    expect(plan).toMatchObject({ travelMs: 400, contactMs: 475, dispatchMs: 675, releaseMs: 675 + slide, restMs: slide + 200 })
    expect(plan.press!.times.at(-1)).toBeCloseTo((275 + slide + 170) / 1000)
    expect(plan.slide.length > 0).toBe(slide > 0)
  })
