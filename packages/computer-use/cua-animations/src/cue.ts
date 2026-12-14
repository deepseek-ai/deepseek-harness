/** One action in native target coordinates. Geometry can change independently of its sequence. */
import { z } from 'zod'

/** Shared validation for the animator's output and the Client's post-effect input. */
export const PointerCue = z.strictObject({
  sequence: z.number().int().positive(),
  startedAt: z.number().nonnegative(),
  reducedMotion: z.boolean(),
  fromX: z.number(), fromY: z.number(),
  x: z.number(), y: z.number(),
  toX: z.number(), toY: z.number(),
  travelMs: z.number().nonnegative(),
  dragMs: z.number().nonnegative(),
  clicks: z.number().int().nonnegative(),
  holdMs: z.number().nonnegative(),
})
