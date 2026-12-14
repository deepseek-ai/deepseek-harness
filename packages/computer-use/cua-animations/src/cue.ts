/** One action in native target coordinates. Geometry can change independently of its sequence. */
import { z } from 'zod'

/** Shared validation for the animator's output and the Client's overlay input. */
export const PointerCue = z.strictObject({
  sequence: z.number().int().positive(),
  startedAt: z.number().nonnegative(),
  reducedMotion: z.boolean(),
  fromX: z.number(), fromY: z.number(),
  x: z.number(), y: z.number(),
  toX: z.number(), toY: z.number(),
  travelMs: z.number().nonnegative(),
  contactMs: z.number().nonnegative(),
  dispatchMs: z.number().nonnegative(),
  releaseMs: z.number().nonnegative(),
  clicks: z.number().int().nonnegative(),
  drag: z.boolean(),
}).refine(cue => cue.travelMs <= cue.contactMs && cue.contactMs <= cue.dispatchMs && cue.dispatchMs <= cue.releaseMs)

/** Time from the start of release until the pointer is at rest. */
export const reboundMs = 170

/**
 * Solve cubic-bezier(0.2, 0, 0.2, 1) for the native track and the preview's CSS easing stops.
 * @param u Fraction of the move elapsed.
 * @returns Position and its first two derivatives with respect to progress.
 */
export function ease(u: number) {
  let s = u
  for (let i = 0; i < 8; ++i) {
    const slope = Math.max(0.08, 0.6 - 1.2 * s + 3 * s * s)
    s = Math.min(1, Math.max(0, s - (s * (0.6 + s * (s - 0.6)) - u) / slope))
  }
  const dx = Math.max(0.08, 0.6 - 1.2 * s + 3 * s * s)
  const dy = 6 * s * (1 - s)
  return { position: s * s * (3 - 2 * s), velocity: dy / dx,
    acceleration: ((6 - 12 * s) * dx - dy * (6 * s - 1.2)) / (dx * dx * dx) }
}
