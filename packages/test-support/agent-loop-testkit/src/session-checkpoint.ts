/**
 * Checkpoint-row helpers for projection tests: read a Session's persisted unit
 * states as stored rows, and replay a complete log that resumes from such
 * rows, so a test can check that a checkpoint plus the remaining events equals
 * a full replay.
 * @module @deepseek-ai/dsh-agent-loop-testkit/session-checkpoint
 */

import type { Context } from '@deepseek-ai/cordis'
import { SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { Session, SessionSeqCursor } from '@deepseek-ai/dsh-session'
import type { ProjectionSnapshot } from '@deepseek-ai/dsh-session-projection'
import { MemorySessionDataService } from './session-data.ts'
import type { DecodedSessionLog } from './session-data.ts'

/** Mutable checkpoint rows, the stored form of a Session's persisted unit states. */
export type CheckpointRows = Record<string, { ver: number; seq: SessionSeqCursor; val: unknown }>

/**
 * Read the persisted unit states of a Session as stored rows, as the
 * projection cache writes them: one row per registered unit, at the seq the
 * unit's cell reflects, with the state cloned. A released unit that still
 * holds a cell for the Session keeps its last row. The rows are
 * `ctx.sessionProjections.checkpoint(subject)`.
 * @param ctx - test context with the projection registry mounted.
 * @param subject - Session whose unit states are read.
 * @returns the rows keyed by projection key.
 */
export function checkpointRowsOf(ctx: Context, subject: Session): CheckpointRows {
  return ctx.sessionProjections.checkpoint(subject)
}

/** What a checkpoint replay yields: the projection values at the log end and the refreshed rows. */
export interface RestoredCheckpoint {
  /** Client-visible projection values at the replayed log's end. */
  readonly snapshot: ProjectionSnapshot
  /** The rows a checkpoint write would produce at the replayed log's end. */
  readonly checkpoint: CheckpointRows
}

/**
 * Replay a complete decoded log through the test's Memory Session data
 * provider, resuming every registered unit from its row in `rows` as a cold
 * read resumes it from the projection cache, then read every unit at the log
 * end. A row the registry rejects (absent, another `stateVersion`, a seq
 * past the log end, a state the unit's `stateSchema` refuses, or one the
 * unit's transition cannot fold through) leaves its unit to fold from `init`
 * over the whole log; a unit whose transition throws while folding from
 * `init` stops at the prefix it accepted, reported through the snapshot's
 * `meta` and `error`, its refreshed row at that seq.
 * @param ctx - test context with `MemorySessionDataService` and the projection registry mounted.
 * @param rows - stored rows the replay resumes from.
 * @param log - the complete log, contiguous from seq 0.
 * @returns the projection snapshot and the refreshed rows at the log end.
 * @throws when `ctx.sessionData` is not the Memory provider, or when the log fails validation.
 */
export function restoreCheckpoint(ctx: Context, rows: Readonly<CheckpointRows>, log: DecodedSessionLog): RestoredCheckpoint {
  const provider = ctx.get('sessionData')
  if (!(provider instanceof MemorySessionDataService)) {
    throw new Error('restoreCheckpoint needs MemorySessionDataService mounted as ctx.sessionData')
  }
  const data = provider.replayDecodedLog(log)
  return ctx.sessionProjections.restore(rows, data.snapshotEvents(), SessionLogOffset(0), data.header, data.inheritedEventCount)
}
