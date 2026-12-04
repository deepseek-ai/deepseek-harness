/**
 * Non-durable SessionData service for AgentLoop tests.
 * @module @deepseek-ai/dsh-agent-loop-testkit/session-data
 */

import { checkSessionLog } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader, SessionId, SessionLogOffset, SessionSeedEventState } from '@deepseek-ai/dsh-session'
import { appendInheritedSeedMarker, ArraySessionData, SessionDataService } from '@deepseek-ai/dsh-session-data'
import type {
  ReadonlySessionData, SessionData, SessionDataCreateOptions, SessionDataReadOptions, SessionDataWriteOptions,
} from '@deepseek-ai/dsh-session-data'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'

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

/** {@link SessionDataService} whose data stays in memory; no stored Session exists to open. */
export class MemorySessionDataService extends SessionDataService {
  protected override createData(header: SessionHeader, options: SessionDataCreateOptions): Promise<SessionData> {
    return Promise.resolve().then(() => {
      const log = checkSessionLog(header.id, header, options.seed, options.inheritedEventCount, 'snapshot')
      if (options.parentSource !== undefined) appendInheritedSeedMarker(log)
      return new ArraySessionData(log)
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
   * @returns new writable data over the validated log.
   * @throws when the header, envelopes, sequence, inherited cut, or surface log fails validation.
   */
  replayDecodedLog(log: DecodedSessionLog): SessionData {
    return new ArraySessionData(checkSessionLog(
      log.header.id, log.header, log.events, log.inheritedEventCount, log.eventState,
    ))
  }

  open(id: SessionId, options: SessionDataWriteOptions): Promise<SessionData>
  open(id: SessionId, options: SessionDataReadOptions): Promise<ReadonlySessionData>
  open(id: SessionId, _options: SessionDataWriteOptions | SessionDataReadOptions): Promise<ReadonlySessionData> {
    return Promise.reject(new SessionPersistenceNotFoundError(id))
  }
}
