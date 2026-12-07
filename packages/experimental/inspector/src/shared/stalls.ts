/** Metadata for retained Host stalls, without CPU samples or profile contents. */

import type { InspectorId } from './identity.ts'

/** One retained capture; IDs are canonical positive decimal numbers scoped to the Worker. */
export interface StallProfileSummary {
  readonly id: InspectorId<'StallProfileId'>
  /** Capture time in milliseconds since the Unix epoch. */
  readonly capturedAt: number
  /** Measured heartbeat gap in milliseconds, up to capture time if the stall is ongoing. */
  readonly durationMs: number
}

/** Read-only access to retained Host stall metadata, independent of CDP sessions. */
export interface StallProfileReader {
  /**
   * List captured stalls, oldest first, bounded by `maxStallProfiles`.
   * @returns Detached metadata only; an empty list when profiling is disabled or no captures remain.
   */
  list(): Promise<readonly StallProfileSummary[]>
  /**
   * Observe the latest retained snapshot, oldest first, without opening Inspector or polling.
   * Cached metadata is delivered synchronously (initially empty); acceptance/reconnect refreshes it.
   * Transient disconnects retain the cache. Closing the service removes listeners.
   * @param listener - Receives immutable metadata snapshots; exceptions are isolated from other consumers.
   * @returns An idempotent disposer that stops this listener.
   */
  subscribe(listener: (profiles: readonly StallProfileSummary[]) => void): () => void
}

/** Upper bound and default of retained stall captures; twenty metadata entries fit the smallest source frame. */
export const MAX_STALL_PROFILES = 20

/** Source URL of the profiler's own main-thread rotation scripts, which the Host Sources catalog omits. */
export const STALL_ROTATION_SOURCE_URL = 'dsh-inspector-stall-rotation'
