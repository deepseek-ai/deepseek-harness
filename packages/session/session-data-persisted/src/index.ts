/**
 * Persisted SessionData service (`ctx.sessionData`): Session events stay in
 * memory and are stored through the session persistence backend resolved in
 * the service's domain at each call.
 * @module @deepseek-ai/dsh-session-data-persisted
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { checkSessionLog, interruptedTurnClosers, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { CheckSessionLogResult, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import { appendInheritedSeedMarker, SESSION_DATA_CORRUPT, SessionDataService } from '@deepseek-ai/dsh-session-data'
import type {
  ReadonlySessionData, SessionData, SessionDataCreateOptions, SessionDataReadOptions, SessionDataWriteOptions,
} from '@deepseek-ai/dsh-session-data'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import type { SessionAccess, SessionHandle, SessionHandleReadResult } from '@deepseek-ai/dsh-session-persistence'
import { validateSessionLog } from '@deepseek-ai/dsh-session-store'
import { ReadonlyPersistedSessionData, PersistedSessionData } from './data.ts'

/** {@link SessionDataService} whose data stores events through `ctx.sessionPersistence` when it is mounted. */
export class PersistedSessionDataService extends SessionDataService {
  protected override async createData(
    header: SessionHeader,
    options: SessionDataCreateOptions,
    service: SessionDataService,
  ): Promise<SessionData> {
    const { seed, inheritedEventCount, parentSource, signal } = options
    const log = checkSessionLog(header.id, header, seed, inheritedEventCount, 'snapshot')
    if (parentSource !== undefined) {
      appendInheritedSeedMarker(log)
      // Storage receives the complete fork log at creation, so it must pass
      // surface replay before any byte is stored.
      validateSessionLog(log.header, log.events, log.inheritedEventCount, 'shared-frozen', this.ctx.get('sessions')?.messageProjections)
    }
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined) return new PersistedSessionData(log, service)
    const handle = await persistence.create(log.header, {
      inheritedEventCount: log.inheritedEventCount,
      ...parentSource === undefined ? {} : { parentSource: { ...parentSource, events: log.events } },
      ...signal === undefined ? {} : { signal },
    })
    return new PersistedSessionData(log, service, { handle, storedCount: parentSource === undefined ? 0 : log.events.length })
  }

  open(id: SessionId, options: SessionDataWriteOptions): Promise<SessionData>
  open(id: SessionId, options: SessionDataReadOptions): Promise<ReadonlySessionData>
  async open(id: SessionId, options: SessionDataWriteOptions | SessionDataReadOptions): Promise<ReadonlySessionData> {
    // Resolved before the handle opens so that the refusal precedes every storage access.
    const service = this.resolveService(id)
    return options.mode === 'write' ? await this.openWrite(id, service, options.signal) : await this.openRead(id, service, options.signal)
  }

  /** Open a stored Session through the persistence backend mounted in this service's domain; the caller owns the handle. */
  private openHandle(id: SessionId, access: SessionAccess, signal: AbortSignal | undefined): Promise<SessionHandle> {
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined) return Promise.reject(new SessionPersistenceNotFoundError(id))
    return persistence.open(id, access, signal === undefined ? {} : { signal })
  }

  private async openWrite(id: SessionId, service: SessionDataService, signal: AbortSignal | undefined): Promise<SessionData> {
    const handle = await this.openHandle(id, 'write', signal)
    try {
      // The read, crash repair, and closer write of the agent loop's resume
      // path. Semantic crash repair belongs above storage: persistence returns
      // the physically valid log; an interrupted final turn receives synthetic
      // closers that are validated with the log and stored before the Session exists.
      const read = await handle.read(0, undefined, signal === undefined ? {} : { signal })
      signal?.throwIfAborted()
      const closers = interruptedTurnClosers(read.events)
      const log = checkSessionLog(
        id, structuredClone(handle.header), [...read.events, ...closers], handle.inheritedEventCount, read.eventState,
      )
      if (closers.length > 0) await handle.append(closers)
      return new PersistedSessionData(log, service, { handle, storedCount: log.events.length })
    } catch (error: unknown) {
      await handle.close().catch((_closeError: unknown) => {
        // The open failure remains primary when releasing the write handle fails.
      })
      throw error
    }
  }

  private async openRead(id: SessionId, service: SessionDataService, signal: AbortSignal | undefined): Promise<ReadonlySessionData> {
    const handle = await this.openHandle(id, 'read', signal)
    let read: SessionHandleReadResult
    try {
      read = await handle.read(0, undefined, signal === undefined ? undefined : { signal })
    } catch (error: unknown) {
      try {
        await handle.close()
      } catch (_closeAfterReadFailed) {
        // The read failure is the actionable cause; a close failure on the same broken handle adds nothing.
      }
      throw error
    }
    await handle.close()
    const stored = read.events
    // Closers stay in memory: a reader must not write to the stored log.
    const events = [...stored, ...interruptedTurnClosers(stored)]
    let log: CheckSessionLogResult
    try {
      log = checkSessionLog(id, structuredClone(handle.header), events, handle.inheritedEventCount, read.eventState)
      validateSessionLog(log.header, log.events, log.inheritedEventCount, read.eventState, this.ctx.get('sessions')?.messageProjections)
    } catch (error: unknown) {
      throw new HarnessError(error instanceof Error ? error.message : 'unknown error', SESSION_DATA_CORRUPT, { cause: error })
    }
    return new ReadonlyPersistedSessionData(log, service, { persistedEventCount: SessionLogOffset(stored.length) })
  }
}

export default PersistedSessionDataService
