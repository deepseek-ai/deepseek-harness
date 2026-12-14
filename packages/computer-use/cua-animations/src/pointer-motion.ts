/** Host calculation of native pointer keyframes and the corresponding preview and dispatch times. */
import type { CuaOperationInput } from '@deepseek-ai/dsh-cua'
import { z } from 'zod'
import { ease, reboundMs } from './cue.ts'

/** A native renderer samples its last track after the previous action's cooldown. Coordinates use points or DIPs. */
export const PointerSample = z.strictObject({
  event: z.literal('sample'), id: z.number().int().positive(), scale: z.number().positive(),
  placed: z.boolean(), x: z.number(), y: z.number(), angle: z.number(), spin: z.number(),
  axial: z.number().positive(), pressScale: z.number().positive(),
})
type Sample = z.infer<typeof PointerSample>
type Pointer = Omit<Extract<CuaOperationInput, { type: 'pointer' }>, 'type'>
type Pose = Pick<Sample, 'x' | 'y' | 'angle' | 'spin' | 'axial'>
type Frame = Pose & { time: number }

const pressMs = 75
const gripMs = 200
const liftMs = 60
const secondPressMs = 58.5
const cooldownMs = 200

function duration(distance: number, dragMs?: number): number {
  if (distance < 0.5) return 0
  if (dragMs !== undefined) return Math.max(60, dragMs)
  return 400 * Math.min(1.65, Math.max(0.4, 0.45 + 0.55 * Math.sqrt(distance / 320)))
}

// Integrate at 240 Hz. Native layers draw every second sample and retain the rest for interruptions.
// The tip arrives on time even when the body takes longer to return upright.
function trajectory(from: Pose, x: number, y: number, ms: number): Frame[] {
  if (!ms) return []
  const seconds = ms / 1000
  const h = 1 / 240
  const dx = x - from.x
  const dy = y - from.y
  let { angle, spin, axial } = from
  const frames = [{ time: 0, x: from.x, y: from.y, angle, spin, axial }]
  for (;;) {
    const time = frames.length * h
    const moving = time - h < seconds
    const u = Math.min(1, time / seconds)
    const eased = ease(u)
    const speed = moving ? eased.velocity / seconds : 0
    const acceleration = moving ? eased.acceleration / (seconds * seconds) : 0
    const axis = angle + Math.PI / 4
    const drive = (-dx * Math.sin(axis) + dy * Math.cos(axis)) * (-0.065 * speed - 0.0015 * acceleration)
    const restore = 20 + 380 * u ** 1.5
    spin += h * (drive - restore * Math.tanh(angle / 0.06) - 12 * spin)
    if (moving && angle * spin < 0) {
      const cap = 2 * Math.abs(angle) / Math.max(h, seconds - time)
      spin = Math.min(cap, Math.max(-cap, spin))
    }
    const turned = angle + h * spin
    const crossed = angle !== 0 && angle * turned <= 0 && Math.abs(drive) <= restore
    const settled = !moving && Math.abs(turned) < 0.0005 && Math.abs(spin) < 0.005
    angle = turned
    if (crossed || settled) { angle = 0; spin = 0 }
    const forward = -speed * (dx * Math.cos(axis) + dy * Math.sin(axis))
    const stretch = 1 + Math.tanh(forward * 0.00072 / 0.5) * (forward >= 0 ? 0.5 : 1 / 3)
    axial += (stretch - axial) * (1 - Math.exp(-h / 0.020))
    if (!moving && Math.abs(axial - 1) < 0.0005) axial = 1
    if ((!moving && angle === 0 && spin === 0 && axial === 1) || time > seconds + 0.5) {
      frames.push({ time, x, y, angle: 0, spin: 0, axial: 1 })
      return frames
    }
    frames.push({ time, x: from.x + dx * eased.position, y: from.y + dy * eased.position, angle, spin, axial })
  }
}

type Light = (t: number, time: number) => [opacity: number, center: number]

// Press and rebound run at 120 Hz. A held gesture pulses at 30 Hz between them.
function press(start: number, twice: boolean, holdMs: number) {
  const times: number[] = [], scale: number[] = [], dip: number[] = [], glow: number[] = [], center: number[] = [], halo: number[] = []
  const band = holdMs ? 0.58 : 0.38
  const sweep = (begin: number, length: number): Light => (_, time) => {
    const u = Math.min(1, Math.max(0, (time - begin) / length))
    return [0.42 * Math.max(0, Math.sin(Math.PI * u)) ** 1.4, -0.7 * band + u * (1 + 1.4 * band)]
  }
  const first = sweep(0, pressMs + (twice ? liftMs : reboundMs))
  const second = sweep(pressMs + liftMs, secondPressMs + reboundMs)
  let at = 0
  let currentScale = start
  let currentDip = Math.max(0, 1.2 * (1 - start) / 0.16)
  function add(ms: number, s: number, d: number, [opacity, mid]: [number, number], radius = 0) {
    times.push(ms / 1000)
    currentScale = s
    currentDip = d
    scale.push(s)
    dip.push(d)
    glow.push(opacity)
    center.push(mid)
    halo.push(radius)
  }
  function phase(ms: number, rest: number, rebound: number, light: Light) {
    const from = currentScale
    const depth = currentDip
    const steps = Math.ceil(ms * 120 / 1000)
    for (let i = 1; i <= steps; ++i) {
      const t = i / steps
      const rising = rest > 0.84
      const e = 1 - (1 - t) ** (rising ? 3 : 2.2)
      const value = from + (rest - from) * e + rebound * Math.sin(Math.PI * t) * (1 - t) * 2.2
      const d = rising ? depth + (1.2 * (1 - rest) / 0.16 - depth) * e : Math.max(0, 1.2 * (1 - value) / 0.16)
      add(at + ms * t, value, d, light(t, at + ms * t))
    }
    at += ms
  }
  add(0, currentScale, currentDip, holdMs ? [0, 0.18] : first(0, 0))
  phase(pressMs, 0.84, 0, holdMs ? t => [0.26 * t, 0.18] : first)
  if (holdMs) {
    // Keep memory bounded even if maxClickHoldMs permits a multi-hour press.
    const steps = Math.min(300, Math.ceil(holdMs * 30 / 1000))
    for (let i = 1; i <= steps; ++i) {
      const ms = holdMs * i / steps
      const pulse = Math.sin(5.2 * ms / 1000)
      add(at + ms, 0.84, 1.2, [0.26 * (0.88 + 0.12 * pulse), 0.18], 10.5 * (1 + 0.1 * pulse))
    }
    at += holdMs
    phase(reboundMs, 1, 0.05, t => [0.315 * (1 - t) ** 1.35, 0.18 + 1.12 * t])
  } else {
    if (twice) {
      phase(liftMs, 0.952, 0, first)
      phase(secondPressMs, 0.84, 0, second)
    }
    phase(reboundMs, 1, 0.05, twice ? second : first)
  }
  return { times, scale, dip, glow, center, halo, band }
}

/**
 * Plan one gesture. Milestones are milliseconds from playback start, keyframe times are seconds within each track.
 * @param pointer Validated operation in native window coordinates.
 * @param sample Current native pose and monitor scale just before playback.
 * @returns Tracks for the renderer, dispatch and release offsets, and the delay before the next move.
 */
export function planPointer(pointer: Pointer, sample: Sample) {
  const { gesture } = pointer
  const x = pointer.x / sample.scale
  const y = pointer.y / sample.scale
  const travelMs = sample.placed ? duration(Math.hypot(x - sample.x, y - sample.y)) : 0
  const approach = trajectory(sample, x, y, travelMs)
  const drag = gesture.kind === 'drag'
  const twice = gesture.kind === 'click' && gesture.count > 1
  const contactMs = travelMs + (gesture.kind === 'move' ? 0 : pressMs)
  let dispatchMs = contactMs
  let holdMs = 0
  let slide: Frame[] = []
  if (drag) {
    const endX = gesture.toX / sample.scale
    const endY = gesture.toY / sample.scale
    const slideMs = duration(Math.hypot(endX - x, endY - y), Math.min(5000, gesture.durationMs))
    dispatchMs += gripMs
    holdMs = gripMs + slideMs
    slide = trajectory({ x, y, angle: 0, spin: 0, axial: 1 }, endX, endY, slideMs)
  } else if (twice) dispatchMs += liftMs + secondPressMs
  else if (gesture.kind === 'click') holdMs = gesture.holdMs
  const releaseMs = twice ? dispatchMs : contactMs + holdMs
  const restMs = gesture.kind === 'move' ? 0 : releaseMs - dispatchMs + cooldownMs
  const track = gesture.kind === 'move' ? null : press(travelMs ? 1 : sample.pressScale, twice, holdMs)
  return { travelMs, contactMs, dispatchMs, releaseMs, restMs, approach, slide, press: track }
}
