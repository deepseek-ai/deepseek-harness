/**
 * Complete session log validation without constructing a Session.
 * @module @deepseek-ai/dsh-session-store/validation
 */

import { checkSessionLog, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader, SessionMessageProjection, SessionSeedEventState, SurfaceTransitionValidator } from '@deepseek-ai/dsh-session'
import { SurfaceManager } from './surface.ts'

/**
 * Admit one validated event through the surface transition.
 * @param event - validated event at `index`, not yet in the log `surface` reads.
 * @param index - position in the log being replayed.
 * @param surface - incremental surface validator carrying the message interpreters.
 * @throws `invalid seed event at index <index>: …` when the surface rejects the event.
 */
function replaySurfaceEvent(event: SessionEvent, index: number, surface: SurfaceTransitionValidator): void {
  // Replay accepts events incrementally through the same transition as a live
  // append and a full-log fold. The candidate is planned before it enters
  // `log`, so a failure cannot partially mutate the surface.
  try {
    surface.validateNext(event)
  } catch (error: unknown) {
    throw new Error(`invalid seed event at index ${index}: ${error instanceof Error ? error.message : 'invalid surface metadata'}`)
  }
}

/**
 * Replay validated events through the surface in order and push each accepted event into `log`, which `surface` reads.
 * Each event passes the surface transition before it enters `log`.
 * @param events - events accepted by `checkSessionLog`.
 * @param log - empty log that `surface` was constructed over.
 * @param surface - incremental surface validator carrying the message interpreters.
 * @throws on the first invalid surface transition; `log` then holds the accepted prefix.
 */
export function replaySurfaceEvents(
  events: readonly SessionEvent[],
  log: SessionEvent[],
  surface: SurfaceManager,
): void {
  for (const [index, event] of events.entries()) {
    replaySurfaceEvent(event, index, surface)
    log.push(event)
  }
}

/**
 * Validate a header and event log without constructing a Session. It runs the
 * two stages Session construction runs: first the structural checks on the
 * header, event envelopes, sequences, and inherited cut, then surface replay
 * in event order. Because the stages do not interleave, a log with several
 * invalid points can report a different first error than an interleaved
 * per-event check.
 * Without `eventState` the checks match `Session.create`: events and header are
 * copied before validation. With it they match `Session.fromRestore`, which
 * validates and deeply freezes `header` in place and leaves events uncopied.
 * Embedded Assistant streams are not replayed.
 * @param header - header whose `id` is the Session identity.
 * @param events - seed events; omitted means no seed.
 * @param inheritedEventCount - exact fork-inherited prefix length; required when `header.isSeeded`.
 * @param eventState - aliasing state of adopted events; omitted for borrowed events.
 * @param projections - message interpreters for plugin-owned events.
 * @throws on the first invalid header field, event envelope, sequence, or inherited cut, then on the first invalid surface transition.
 */
export function validateSessionLog(
  header: SessionHeader,
  events?: readonly SessionEvent[],
  inheritedEventCount?: SessionLogOffset,
  eventState?: SessionSeedEventState,
  projections: readonly SessionMessageProjection[] = [],
): void {
  const checked = checkSessionLog(header.id, header, events, inheritedEventCount, eventState ?? 'snapshot')
  const log: SessionEvent[] = []
  replaySurfaceEvents(checked.events, log, new SurfaceManager(log, SessionLogOffset(0), projections))
}
