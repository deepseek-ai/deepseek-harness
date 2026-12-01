/**
 * Complete session log validation without constructing a Session.
 * @module @deepseek-ai/dsh-session-store/validation
 */

import { checkSessionLog, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader, SessionMessageProjection, SessionSeedEventState } from '@deepseek-ai/dsh-session'
import { SurfaceManager } from './surface.ts'

/**
 * Validate a header and event log with every check that constructing a Session
 * performs, in the same order and with the same errors, without constructing one.
 * Without `eventState` the checks match `Session.create`: events and header are
 * copied before validation. With it they match `Session.fromRestore`, which
 * validates and deeply freezes `header` in place and leaves events uncopied.
 * Embedded Assistant streams are not replayed.
 * @param header - header whose `id` is the Session identity.
 * @param events - seed events; omitted means no seed.
 * @param inheritedEventCount - exact fork-inherited prefix length; required when `header.isSeeded`.
 * @param eventState - aliasing state of adopted events; omitted for borrowed events.
 * @param projections - message interpreters for plugin-owned events.
 * @throws on the first invalid header field, event envelope, sequence, surface transition, or inherited cut.
 */
export function validateSessionLog(
  header: SessionHeader,
  events?: readonly SessionEvent[],
  inheritedEventCount?: SessionLogOffset,
  eventState?: SessionSeedEventState,
  projections: readonly SessionMessageProjection[] = [],
): void {
  const log: SessionEvent[] = []
  checkSessionLog(header.id, header, events, inheritedEventCount, eventState ?? 'snapshot', log, new SurfaceManager(log, SessionLogOffset(0), projections))
}
