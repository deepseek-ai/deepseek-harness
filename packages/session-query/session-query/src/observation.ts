/** Shared live/prepared observations for Session page and lifecycle consumers. */

import type { Context } from '@deepseek-ai/cordis'
import { SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, SessionHeader, SessionId , SessionLogOffset as SessionLogOffsetType , SessionSeqCursor } from '@deepseek-ai/dsh-session'
import { SESSION_DATA_CORRUPT } from '@deepseek-ai/dsh-session-data'
import type { ReadonlySessionData } from '@deepseek-ai/dsh-session-data'
import type SessionPersistence from '@deepseek-ai/dsh-session-persistence'
import type {
  SessionPersistenceRevision,
  SessionPersistenceSnapshot,
} from '@deepseek-ai/dsh-session-persistence'
import type { ProjectionSnapshot } from '@deepseek-ai/dsh-session-projection'
import { SESSION_QUERY_DEFAULT_PREPARED_SESSION_CACHE_SIZE, SessionQueryError } from './config.ts'

/** One exact immutable Session cut retained for the caller's read lifetime. */
export interface SessionObservation extends Disposable {
  /** Whether the cut came from an attached Session or a retained preparation. */
  readonly source: 'live' | 'prepared'
  /** Immutable Session identity metadata. */
  readonly header: SessionHeader
  /** Exact fork-inherited event count paired with {@link header}. */
  readonly inheritedEventCount: SessionLogOffsetType
  /**
   * Cold observations only: how many of {@link events} are stored, before the
   * interrupted-turn repairs the read appended in memory. A live observation
   * omits it; every live event is stored or drained before a sharing fork.
   */
  readonly persistedEventCount?: SessionLogOffsetType
  /**
   * Immutable contiguous events at {@link cursor}. A live observation
   * materializes this array on first read, so a consumer that reads only the
   * header, cursor, or projections never copies the log.
   * @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
   * Compute Session-derived data through its owning Projection state or read event payloads explicitly with `readEvents()`.
   * See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
   */
  readonly events: readonly SessionEvent[]
  /** Last observed event seq, or -1 for an empty log. */
  readonly cursor: SessionSeqCursor
  /** Durable source revision for a cold prepared observation. */
  readonly revision?: SessionPersistenceRevision
  /** Exact projection baseline at {@link cursor}, when the registry is mounted. */
  readonly projections?: ProjectionSnapshot
  /** Read-only data under this observation: a live Session's view, or the data a cold read opened. */
  readonly data: ReadonlySessionData
  /**
   * Retain the same immutable cut for another Host owner.
   * @returns an independently disposable lease over this observation.
   */
  retain(): SessionObservation
}

/** Projection work and cancellation requested for one exact observation. */
export interface SessionObservationOptions {
  /** Optional cancellation while resolving a cold source. */
  readonly signal?: AbortSignal
  /** Whether to compute every projection or leave projection state untouched. */
  readonly projectionMode?: 'all' | 'none'
}

/**
 * One reusable cold observation: read-only data opened over the exact
 * balanced log, valid while the producing persistence instance still reports
 * the same revision.
 */
interface PreparedEntry {
  readonly persistedEventCount: SessionLogOffsetType
  /** Stable service identity whose `stat` produced this revision; proxy references are not instance identities. */
  readonly persistenceIdentity: symbol
  /** Durable revision observed by `stat` immediately before the log read. */
  readonly revision: SessionPersistenceRevision
  /** Read-only data opened from the stored log; projection state for this entry is keyed by it. */
  readonly data: ReadonlySessionData
  /** Immutable balanced log (stored events plus in-memory interrupted-turn closers). */
  readonly events: readonly SessionEvent[]
  /** Active observation leases; a pinned entry (`refs > 0`) is never evicted. */
  refs: number
}

/**
 * Builds point observations without a corpus listing preflight.
 *
 * Cold reads are cached per session id, keyed by the persistence instance and
 * the `stat` revision observed before the log read: an unchanged revision
 * reuses the opened data without re-reading the log. The cache is bounded
 * (least-recently-used unpinned entries are evicted past the capacity), and
 * entries pinned by active leases survive eviction and replacement — a lease's
 * cut stays valid for the lease lifetime even after a newer revision lands.
 */
export class SessionObservationReader {
  private readonly cache = new Map<SessionId, PreparedEntry>()

  /**
   * @param ctx - context carrying Session and optional persistence/projection services.
   * @param cacheCapacity - maximum unpinned cold observations retained for reuse.
   * @param projections - the registry injected into SessionQuery, if the reader belongs to it.
   */
  constructor(
    private readonly ctx: Context,
    private readonly cacheCapacity: number = SESSION_QUERY_DEFAULT_PREPARED_SESSION_CACHE_SIZE,
    private readonly projections?: Context['sessionProjections'],
  ) {}

  // SessionQuery injects this registry, but a standalone reader can operate without it.
  private get registry(): Context['sessionProjections'] | undefined {
    return this.projections ?? this.ctx.get('sessionProjections')
  }

  /**
   * Observe one live-preferred Session and retain a cold preparation until disposal.
   * @param sessionId - logical Session identity.
   * @param options - cancellation and all-or-none projection computation for this read.
   * @returns one exact immutable observation.
   * @throws {@link SessionQueryError} with code `SESSION_QUERY_CORRUPT_SESSION` when live or prepared projection computation fails.
   */
  async read(
    sessionId: SessionId,
    options: SessionObservationOptions = {},
  ): Promise<SessionObservation> {
    const { signal, projectionMode = 'all' } = options
    for (;;) {
      throwIfObservationAborted(signal)
      const live = this.ctx.sessions.get(sessionId)
      if (live !== undefined) return this.live(live, projectionMode)
      const persistence = this.ctx.get('sessionPersistence')
      if (persistence === undefined) throw notFound(sessionId)

      const snapshot = await this.statSource(persistence, sessionId, signal)
      const attachedDuringStat = this.ctx.sessions.get(sessionId)
      if (attachedDuringStat !== undefined) {
        return this.live(attachedDuringStat, projectionMode)
      }
      let entry = this.cachedEntry(persistence.identity, sessionId, snapshot.revision)
      if (entry === undefined) {
        let data: ReadonlySessionData
        try {
          data = await this.loadSource(sessionId, signal)
        } catch (error: unknown) {
          if (!hasCode(error, SESSION_DATA_CORRUPT)) throw error
          // A live owner that attached meanwhile is the fresher source, so
          // retry the live path. Otherwise the stored log failed restore validation.
          if (this.ctx.sessions.get(sessionId) !== undefined) continue
          throw new SessionQueryError(
            `stored session "${sessionId}" is corrupt: ${error.message}`,
            'SESSION_QUERY_CORRUPT_SESSION',
            { cause: error.cause },
          )
        }
        throwIfObservationAborted(signal)
        const attached = this.ctx.sessions.get(sessionId)
        if (attached !== undefined) return this.live(attached, projectionMode)
        entry = {
          persistedEventCount: data.persistedEventCount ?? data.seq,
          persistenceIdentity: persistence.identity,
          revision: snapshot.revision,
          data,
          // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
          events: data.snapshotEvents(),
          refs: 0,
        }
        this.store(sessionId, entry)
      }

      let projections: ProjectionSnapshot | undefined
      try {
        projections = projectionMode === 'none' ? undefined : this.preparedProjections(entry)
        // A unit stopped by a failed transition fails the read as its own fold did.
        if (projections !== undefined && 'error' in projections) throw projections.error
      } catch (error: unknown) {
        throw new SessionQueryError(
          `failed to project session "${sessionId}": ${errorMessage(error)}`,
          'SESSION_QUERY_CORRUPT_SESSION',
          { cause: error },
        )
      }
      return this.preparedLease(sessionId, entry, projections)
    }
  }

  /** Observe the stored snapshot, mapping absence and backend failures to the query taxonomy. */
  private async statSource(
    persistence: SessionPersistence,
    sessionId: SessionId,
    signal: AbortSignal | undefined,
  ): Promise<SessionPersistenceSnapshot> {
    let snapshot: SessionPersistenceSnapshot | undefined
    try {
      snapshot = await persistence.stat(sessionId, signal === undefined ? undefined : { signal })
    } catch (error: unknown) {
      throwIfObservationAborted(signal)
      throw mapPersistenceFailure(sessionId, error)
    }
    throwIfObservationAborted(signal)
    if (snapshot === undefined) throw notFound(sessionId)
    if (snapshot.header.id !== sessionId) {
      throw new SessionQueryError(
        `session persistence returned "${snapshot.header.id}" for "${sessionId}"`,
        'SESSION_QUERY_SOURCE_CONFLICT',
      )
    }
    return snapshot
  }

  /** Open the complete balanced cold log for reading, mapping backend failures to the query taxonomy; validation failures pass through. */
  private async loadSource(
    sessionId: SessionId,
    signal: AbortSignal | undefined,
  ): Promise<ReadonlySessionData> {
    const service = this.ctx.get('sessionData')
    if (service === undefined) {
      throw new SessionQueryError(
        `failed to observe session "${sessionId}": no SessionData provider is mounted`,
        'SESSION_QUERY_PERSISTENCE_FAILED',
      )
    }
    try {
      return await service.open(sessionId, { mode: 'read', ...signal === undefined ? {} : { signal } })
    } catch (error: unknown) {
      throwIfObservationAborted(signal)
      throw hasCode(error, SESSION_DATA_CORRUPT) ? error : mapPersistenceFailure(sessionId, error)
    }
  }

  /** Return a still-valid cached entry and mark it most recently used. */
  private cachedEntry(
    persistenceIdentity: symbol,
    sessionId: SessionId,
    revision: SessionPersistenceRevision,
  ): PreparedEntry | undefined {
    const cached = this.cache.get(sessionId)
    if (cached === undefined || cached.persistenceIdentity !== persistenceIdentity || cached.revision !== revision) {
      return undefined
    }
    this.cache.delete(sessionId)
    this.cache.set(sessionId, cached)
    return cached
  }

  /** Insert or replace the entry for one id, then evict past the capacity. */
  private store(sessionId: SessionId, entry: PreparedEntry): void {
    // Replacing a stale revision only drops the map's reference; live leases
    // keep the old entry alive through their own references.
    this.cache.delete(sessionId)
    this.cache.set(sessionId, entry)
    this.evictPastCapacity(entry)
  }

  /**
   * Evict oldest unpinned entries until the cache fits its capacity again.
   * Runs on store and whenever a lease release unpins an entry, so leases
   * that pinned every candidate cannot leave the cache over budget for good.
   * @param keep - the entry being stored, about to be leased; never evicted.
   */
  private evictPastCapacity(keep?: PreparedEntry): void {
    if (this.cache.size <= this.cacheCapacity) return
    for (const [id, candidate] of this.cache) {
      if (candidate === keep || candidate.refs > 0) continue
      this.cache.delete(id)
      if (this.cache.size <= this.cacheCapacity) return
    }
  }

  /** Build one disposable lease over a cached entry, pinning it until every lease releases. */
  private preparedLease(
    sessionId: SessionId,
    entry: PreparedEntry,
    projections: ProjectionSnapshot | undefined,
  ): SessionObservation {
    entry.refs += 1
    const lease = (): SessionObservation => {
      let disposed = false
      return {
        source: 'prepared',
        header: entry.data.header,
        inheritedEventCount: entry.data.inheritedEventCount,
        persistedEventCount: entry.persistedEventCount,
        // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
        events: entry.events,
        cursor: entry.events.at(-1)?.seq ?? -1,
        revision: entry.revision,
        ...projections === undefined ? {} : { projections },
        data: entry.data,
        retain: () => {
          if (disposed) throw new Error(`session observation "${sessionId}" is disposed`)
          entry.refs += 1
          return lease()
        },
        [Symbol.dispose]: () => {
          if (disposed) return
          disposed = true
          entry.refs -= 1
          if (entry.refs === 0) this.evictPastCapacity()
        },
      }
    }
    return lease()
  }

  private live(
    session: Session,
    projectionMode: NonNullable<SessionObservationOptions['projectionMode']>,
  ): SessionObservation {
    // The cut is the log length now. The log only appends, so the prefix
    // below `seq` is the same array whenever a consumer first reads `events`.
    const seq = session.seq
    let materialized: readonly SessionEvent[] | undefined
    let projections: ProjectionSnapshot | undefined
    try {
      projections = projectionMode === 'none'
        ? undefined
        : this.registry?.getProjections(session)
      // A unit stopped by a failed transition fails the read as its own fold did.
      if (projections !== undefined && 'error' in projections) throw projections.error
    } catch (error: unknown) {
      throw new SessionQueryError(
        `failed to project session "${session.id}": ${errorMessage(error)}`,
        'SESSION_QUERY_CORRUPT_SESSION',
        { cause: error },
      )
    }
    const lease = (): SessionObservation => {
      let disposed = false
      return {
        source: 'live',
        header: session.header,
        inheritedEventCount: session.inheritedEventCount,
        // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
        get events() {
          // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
          materialized ??= session.snapshotEvents(SessionLogOffset(0), seq)
          return materialized
        },
        cursor: seq === 0 ? -1 : SessionSeq(seq - 1),
        ...projections === undefined ? {} : { projections },
        data: session.readonlyView(),
        retain: () => {
          if (disposed) throw new Error(`session observation "${session.id}" is disposed`)
          return lease()
        },
        [Symbol.dispose]: () => { disposed = true },
      }
    }
    return lease()
  }

  private preparedProjections(entry: PreparedEntry): ProjectionSnapshot | undefined {
    return this.registry?.getProjections(entry.data)
  }
}

function throwIfObservationAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted !== true) return
  throw new SessionQueryError(
    'session observation was aborted',
    'SESSION_QUERY_ABORTED',
    { cause: signal.reason },
  )
}

function mapPersistenceFailure(sessionId: SessionId, error: unknown): SessionQueryError {
  if (hasErrorName(error, 'SessionPersistenceNotFoundError')) return notFound(sessionId, error)
  if (hasErrorName(error, 'SessionPersistenceCorruptionError')) {
    return new SessionQueryError(
      `stored session "${sessionId}" is corrupt: ${error.message}`,
      'SESSION_QUERY_CORRUPT_SESSION',
      { cause: error },
    )
  }
  return new SessionQueryError(
    `failed to observe session "${sessionId}": ${errorMessage(error)}`,
    'SESSION_QUERY_PERSISTENCE_FAILED',
    { cause: error },
  )
}

function notFound(sessionId: SessionId, cause?: unknown): SessionQueryError {
  return new SessionQueryError(
    `session "${sessionId}" not found`,
    'SESSION_QUERY_SESSION_NOT_FOUND',
    cause === undefined ? undefined : { cause },
  )
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error'
}

function hasCode(error: unknown, code: string): error is Error & { readonly code: string } {
  return error instanceof Error && 'code' in error && error.code === code
}

function hasErrorName(error: unknown, name: string): error is Error {
  return error instanceof Error && error.name === name
}
