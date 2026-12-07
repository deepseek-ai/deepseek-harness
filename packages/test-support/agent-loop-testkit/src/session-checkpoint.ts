/**
 * Checkpoint-row helpers for state tests: encode a Session's persisted states
 * as stored rows, and replay a complete log that resumes from such rows, so a
 * test can check that a checkpoint plus the remaining events equals a full
 * replay.
 * @module @deepseek-ai/dsh-agent-loop-testkit/session-checkpoint
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionSeqCursor } from '@deepseek-ai/dsh-session'
import type { ReadonlySessionData } from '@deepseek-ai/dsh-session-data'
import type { ProjectionSnapshot } from '@deepseek-ai/dsh-session-projection'
import { MemorySessionDataService } from './session-data.ts'
import type { DecodedSessionLog } from './session-data.ts'

/** Mutable checkpoint rows, the stored form of a Session's persisted states. */
export type CheckpointRows = Record<string, { ver: number; seq: SessionSeqCursor; val: unknown }>

/**
 * Encode the persisted states of a Session or its data as stored rows, as the
 * projection cache writes them: one row per key registered with a
 * `stateVersion`, at the seq the key's state reflects, with the state cloned.
 * A released key that still holds a cell for the Session keeps its last row;
 * a key stopped by a failed transition keeps its row at the seq it stopped
 * at, which the zero-I/O read serves and a seeding read open drops on the
 * same failure. The rows are encoded from the subject's `getStates()`.
 * @param _ctx - test context; unused, kept so callers keep one calling form with {@link restoreCheckpoint}.
 * @param subject - Session or data whose registered states are read.
 * @returns the rows keyed by state key.
 */
export function checkpointRowsOf(_ctx: Context, subject: Session | ReadonlySessionData): CheckpointRows {
  const data = 'readonlyView' in subject ? subject.readonlyView() : subject
  /* jscpd:ignore-start -- the row encoding mirrors `sessionProjectionCache.write` line for line, so the
     equivalence tests read the rows the cache would store without the testkit depending on the cache. */
  const snapshot = data.getStates()
  const rows: CheckpointRows = {}
  for (const [key, meta] of Object.entries(snapshot.meta)) {
    // A state registered without a persisted form has no row.
    if (meta.stateVersion === undefined) continue
    rows[key] = { ver: meta.stateVersion, seq: meta.seq, val: structuredClone(snapshot.states[key]) }
  }
  /* jscpd:ignore-end */
  return rows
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
 * provider, seeding every registered state from its row in `rows` as a read
 * open seeds it from the projection cache, then read every registered unit at
 * the log end. The State Map checks a row twice, by `stateSchema` and by
 * `apply`: a row it rejects (absent, another `stateVersion`, a seq past the
 * log end, a state the key's `stateSchema` refuses, or one the transition
 * cannot fold through) leaves its key to fold from `init` over the whole log;
 * a key whose transition throws while folding from `init` stops at the prefix
 * it accepted, reported through the snapshot's `meta` and `error`, its
 * refreshed row at that seq. A restored state the unit's `viewSchema` rejects
 * is not rejected here: the snapshot read throws.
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
  const data = provider.replayDecodedLog(log, { checkpoint: rows })
  return {
    snapshot: ctx.sessionProjections.getProjections(data),
    checkpoint: checkpointRowsOf(ctx, data),
  }
}
