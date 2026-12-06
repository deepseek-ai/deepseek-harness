/**
 * Non-durable SessionData service for AgentLoop tests.
 * @module @deepseek-ai/dsh-agent-loop-testkit/session-data
 */

import { checkSessionLog, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader, SessionId, SessionSeedEventState } from '@deepseek-ai/dsh-session'
import { appendInheritedSeedMarker, ArraySessionData, SessionDataService } from '@deepseek-ai/dsh-session-data'
import type {
  ReadonlySessionData, SessionData, SessionDataCreateOptions, SessionDataReadOptions, SessionDataWriteOptions,
} from '@deepseek-ai/dsh-session-data'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import type { ProjectionCheckpoint } from '@deepseek-ai/dsh-session-projection'

/** Already-decoded stored log handed to {@link MemorySessionDataService.replayDecodedLog}. */
export interface DecodedSessionLog {
  /** Decoded storage metadata; its id identifies the restored Session. */
  readonly header: SessionHeader
  /** Events retained from the decoding operation, contiguous from seq 0. */
  readonly events: readonly SessionEvent[]
  /** Exact fork-inherited prefix length decoded from storage. */
  readonly inheritedEventCount: SessionLogOffset
  /** Aliasing state guaranteed by the operation that produced the events. */
  readonly eventState: SessionSeedEventState
}

/** Options of {@link MemorySessionDataService.replayDecodedLog}. */
export interface ReplayDecodedLogOptions {
  /**
   * Stored checkpoint rows that seed the replayed data's unit cells, as the
   * persisted provider seeds a read open from the projection cache: a row is
   * used when its key is registered at the row's `stateVersion`, its seq does
   * not pass the log end, and the unit accepts and folds through its state;
   * any other unit folds from `init` over the whole log.
   */
  readonly checkpoint?: ProjectionCheckpoint
}

/** {@link SessionDataService} whose data stays in memory; no stored Session exists to open. */
export class MemorySessionDataService extends SessionDataService {
  protected override createData(
    header: SessionHeader,
    options: SessionDataCreateOptions,
  ): Promise<SessionData> {
    return Promise.resolve().then(() => {
      const log = checkSessionLog(header.id, header, options.seed, options.inheritedEventCount, 'snapshot')
      if (options.parentSource !== undefined) appendInheritedSeedMarker(log)
      return new ArraySessionData(log, this)
    })
  }

  /**
   * Wrap an already-decoded stored log as independent writable memory data.
   * This is the provider's restore counterpart to {@link create}: validation
   * follows the supplied aliasing state, so independently owned events are
   * adopted and deeply frozen shared events keep their identity without
   * copying. No bytes are read or written. The caller constructs the Session
   * from the returned data with `Session.fromData(data, { mode: 'restore' })`.
   * @param log - decoded header and events owned by the caller.
   * @param options - optional checkpoint rows that seed the unit cells.
   * @returns new writable data over the validated log.
   * @throws when the header, envelopes, sequence, inherited cut, or surface log fails validation,
   *   when this service instance has expired (`SESSION_DATA_SERVICE_UNAVAILABLE`),
   *   or when `options.checkpoint` is supplied without a mounted projection registry.
   */
  replayDecodedLog(log: DecodedSessionLog, options?: ReplayDecodedLogOptions): SessionData {
    this.assertLive(log.header.id)
    const data = new ArraySessionData(checkSessionLog(
      log.header.id, log.header, log.events, log.inheritedEventCount, log.eventState,
    ), this)
    if (options?.checkpoint !== undefined) {
      const registry = this.ctx.get('sessionProjections')
      if (registry === undefined) {
        throw new Error('replayDecodedLog with a checkpoint needs the projection registry mounted as ctx.sessionProjections')
      }
      registry.hydrate(data.readonlyView(), options.checkpoint, data.snapshotEvents(), SessionLogOffset(0))
    }
    return data
  }

  open(id: SessionId, options: SessionDataWriteOptions): Promise<SessionData>
  open(id: SessionId, options: SessionDataReadOptions): Promise<ReadonlySessionData>
  open(id: SessionId, _options: SessionDataWriteOptions | SessionDataReadOptions): Promise<ReadonlySessionData> {
    return Promise.resolve().then(() => {
      this.assertLive(id)
      throw new SessionPersistenceNotFoundError(id)
    })
  }
}
