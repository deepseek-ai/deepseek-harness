/**
 * Persisted SessionData service (`ctx.sessionData`): Session events stay in
 * memory and are stored through the session persistence backend resolved in
 * the service's domain at each call. Persisted states are read back from the
 * projection cache resolved the same way: a read open seeds the data's state
 * cells from the rows the cache accepts for it, folding each seeded key to the
 * log end to validate its row (a row its key cannot fold through the log is
 * dropped, and that key folds from `init` on its first read like a key without
 * a row); nothing folds otherwise and the open never throws for a row.
 * `getStatesFromCache` decodes the rows the cache accepts for a header without
 * opening the log.
 * @module @deepseek-ai/dsh-session-data-persisted
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { checkSessionLog, interruptedTurnClosers, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { CheckSessionLogResult, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import { appendInheritedSeedMarker, SESSION_DATA_CORRUPT, SessionDataService } from '@deepseek-ai/dsh-session-data'
import type {
  ReadonlySessionData, SessionData, SessionDataCreateOptions, SessionDataReadOptions, SessionDataWriteOptions,
  SessionStateKeySelection, SessionStateSnapshot,
} from '@deepseek-ai/dsh-session-data'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import type { SessionAccess, SessionHandle, SessionHandleReadResult } from '@deepseek-ai/dsh-session-persistence'
import type { CachedSnapshotOptions } from '@deepseek-ai/dsh-session-projection-cache'
import { validateSessionLog } from '@deepseek-ai/dsh-session-store'
import { ReadonlyPersistedSessionData, PersistedSessionData } from './data.ts'

/**
 * {@link SessionDataService} whose data stores events through
 * `ctx.sessionPersistence` when it is mounted, and whose persisted states are
 * read from `ctx.sessionProjectionCache` when it is mounted; neither service is
 * a declared injection.
 */
export class PersistedSessionDataService extends SessionDataService {
  protected override async createData(
    header: SessionHeader,
    options: SessionDataCreateOptions,
  ): Promise<SessionData> {
    const { seed, inheritedEventCount, parentSource, signal } = options
    const log = checkSessionLog(header.id, header, seed, inheritedEventCount, 'snapshot')
    if (parentSource !== undefined) {
      appendInheritedSeedMarker(log)
      // Storage commits the complete fork log at creation, so it must pass
      // surface replay before any byte is stored.
      validateSessionLog(log.header, log.events, log.inheritedEventCount, 'shared-frozen', this.ctx.get('sessions')?.messageProjections)
    }
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined) return new PersistedSessionData(log, this)
    const handle = await persistence.create(log.header, {
      inheritedEventCount: log.inheritedEventCount,
      ...parentSource === undefined ? {} : { parentSource: { ...parentSource, continuation: log.events.slice(parentSource.endSeq) } },
      ...signal === undefined ? {} : { signal },
    })
    return new PersistedSessionData(log, this, { handle, storedCount: parentSource === undefined ? 0 : log.events.length })
  }

  open(id: SessionId, options: SessionDataWriteOptions): Promise<SessionData>
  open(id: SessionId, options: SessionDataReadOptions): Promise<ReadonlySessionData>
  async open(id: SessionId, options: SessionDataWriteOptions | SessionDataReadOptions): Promise<ReadonlySessionData> {
    // Checked before the handle opens so that an expired service touches no storage.
    this.assertLive(id)
    return options.mode === 'write' ? await this.openWrite(id, options.signal) : await this.openRead(id, options.signal)
  }

  /** Open a stored Session through the persistence backend mounted in this service's domain; the caller owns the handle. */
  private openHandle(id: SessionId, access: SessionAccess, signal: AbortSignal | undefined): Promise<SessionHandle> {
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined) return Promise.reject(new SessionPersistenceNotFoundError(id))
    return persistence.open(id, access, signal === undefined ? {} : { signal })
  }

  private async openWrite(id: SessionId, signal: AbortSignal | undefined): Promise<SessionData> {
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
      return new PersistedSessionData(log, this, { handle, storedCount: log.events.length })
    } catch (error: unknown) {
      await handle.close().catch((_closeError: unknown) => {
        // The open failure remains primary when releasing the write handle fails.
      })
      throw error
    }
  }

  private async openRead(id: SessionId, signal: AbortSignal | undefined): Promise<ReadonlySessionData> {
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
    const data = new ReadonlyPersistedSessionData(log, this, { persistedEventCount: SessionLogOffset(stored.length) })
    // Seed the cells from the cache rows that match this data, validating each row through the log;
    // every key folds on its first read.
    this.states.restoreFromCheckpoint(data, this.ctx.get('sessionProjectionCache')?.checkpointRowsFor(data) ?? {})
    return data
  }

  /**
   * Decode the stored rows `ctx.sessionProjectionCache` accepts for `header`;
   * runs no transition and opens no log. The record must belong to the
   * header's lifecycle at the header's Session format version, or at a lower
   * one with `acceptLowerFormatVersion: true`. The State Map serves each selected row whose
   * key is live at the row's `stateVersion` and whose state passes the
   * `stateSchema`; `asOfSeq` is the lowest served row's seq.
   */
  override getStatesFromCache(
    header: SessionHeader,
    keys?: SessionStateKeySelection,
    options?: CachedSnapshotOptions,
  ): SessionStateSnapshot | undefined {
    const rows = this.ctx.get('sessionProjectionCache')?.checkpointRowsForHeader(header, options)
    return rows === undefined ? undefined : this.states.decodeCheckpoint(rows, keys)
  }
}

export default PersistedSessionDataService
