/** Shared live/prepared observations for Session page and lifecycle consumers. */
import { SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session';
import { SESSION_DATA_CORRUPT } from '@deepseek-ai/dsh-session-data';
import { SESSION_QUERY_DEFAULT_PREPARED_SESSION_CACHE_SIZE, SessionQueryError } from "./config.js";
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
    ctx;
    cacheCapacity;
    cache = new Map();
    /**
     * @param ctx - context carrying Session and optional persistence/projection services.
     * @param cacheCapacity - maximum unpinned cold observations retained for reuse.
     */
    constructor(ctx, cacheCapacity = SESSION_QUERY_DEFAULT_PREPARED_SESSION_CACHE_SIZE) {
        this.ctx = ctx;
        this.cacheCapacity = cacheCapacity;
    }
    /**
     * Observe one live-preferred Session and retain a cold preparation until disposal.
     * @param sessionId - logical Session identity.
     * @param options - cancellation and all-or-none projection computation for this read.
     * @returns one exact immutable observation.
     * @throws {@link SessionQueryError} with code `SESSION_QUERY_CORRUPT_SESSION` when live or prepared projection computation fails.
     */
    async read(sessionId, options = {}) {
        const { signal, projectionMode = 'all' } = options;
        for (;;) {
            throwIfObservationAborted(signal);
            const live = this.ctx.sessions.get(sessionId);
            if (live !== undefined)
                return this.live(live, projectionMode);
            const persistence = this.ctx.get('sessionPersistence');
            if (persistence === undefined)
                throw notFound(sessionId);
            const snapshot = await this.statSource(persistence, sessionId, signal);
            const attachedDuringStat = this.ctx.sessions.get(sessionId);
            if (attachedDuringStat !== undefined) {
                return this.live(attachedDuringStat, projectionMode);
            }
            let entry = this.cachedEntry(persistence.identity, sessionId, snapshot.revision);
            if (entry === undefined) {
                let data;
                try {
                    data = await this.loadSource(sessionId, signal);
                }
                catch (error) {
                    if (!hasCode(error, SESSION_DATA_CORRUPT))
                        throw error;
                    // A live owner that attached meanwhile is the fresher source, so
                    // retry the live path. Otherwise the stored log failed restore validation.
                    if (this.ctx.sessions.get(sessionId) !== undefined)
                        continue;
                    throw new SessionQueryError(`stored session "${sessionId}" is corrupt: ${error.message}`, 'SESSION_QUERY_CORRUPT_SESSION', { cause: error.cause });
                }
                throwIfObservationAborted(signal);
                const attached = this.ctx.sessions.get(sessionId);
                if (attached !== undefined)
                    return this.live(attached, projectionMode);
                entry = {
                    persistedEventCount: data.persistedEventCount ?? data.seq,
                    persistenceIdentity: persistence.identity,
                    revision: snapshot.revision,
                    data,
                    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
                    events: data.snapshotEvents(),
                    refs: 0,
                };
                this.store(sessionId, entry);
            }
            let projections;
            try {
                projections = projectionMode === 'none' ? undefined : this.preparedProjections(entry);
                // A unit stopped by a failed transition fails the read as its own fold did.
                if (projections !== undefined && 'error' in projections)
                    throw projections.error;
            }
            catch (error) {
                throw new SessionQueryError(`failed to project session "${sessionId}": ${errorMessage(error)}`, 'SESSION_QUERY_CORRUPT_SESSION', { cause: error });
            }
            return this.preparedLease(sessionId, entry, projections);
        }
    }
    /** Observe the stored snapshot, mapping absence and backend failures to the query taxonomy. */
    async statSource(persistence, sessionId, signal) {
        let snapshot;
        try {
            snapshot = await persistence.stat(sessionId, signal === undefined ? undefined : { signal });
        }
        catch (error) {
            throwIfObservationAborted(signal);
            throw mapPersistenceFailure(sessionId, error);
        }
        throwIfObservationAborted(signal);
        if (snapshot === undefined)
            throw notFound(sessionId);
        if (snapshot.header.id !== sessionId) {
            throw new SessionQueryError(`session persistence returned "${snapshot.header.id}" for "${sessionId}"`, 'SESSION_QUERY_SOURCE_CONFLICT');
        }
        return snapshot;
    }
    /** Open the complete balanced cold log for reading, mapping backend failures to the query taxonomy; validation failures pass through. */
    async loadSource(sessionId, signal) {
        const service = this.ctx.get('sessionData');
        if (service === undefined) {
            throw new SessionQueryError(`failed to observe session "${sessionId}": no SessionData provider is mounted`, 'SESSION_QUERY_PERSISTENCE_FAILED');
        }
        try {
            return await service.open(sessionId, { mode: 'read', ...signal === undefined ? {} : { signal } });
        }
        catch (error) {
            throwIfObservationAborted(signal);
            throw hasCode(error, SESSION_DATA_CORRUPT) ? error : mapPersistenceFailure(sessionId, error);
        }
    }
    /** Return a still-valid cached entry and mark it most recently used. */
    cachedEntry(persistenceIdentity, sessionId, revision) {
        const cached = this.cache.get(sessionId);
        if (cached === undefined || cached.persistenceIdentity !== persistenceIdentity || cached.revision !== revision) {
            return undefined;
        }
        this.cache.delete(sessionId);
        this.cache.set(sessionId, cached);
        return cached;
    }
    /** Insert or replace the entry for one id, then evict past the capacity. */
    store(sessionId, entry) {
        // Replacing a stale revision only drops the map's reference; live leases
        // keep the old entry alive through their own references.
        this.cache.delete(sessionId);
        this.cache.set(sessionId, entry);
        this.evictPastCapacity(entry);
    }
    /**
     * Evict oldest unpinned entries until the cache fits its capacity again.
     * Runs on store and whenever a lease release unpins an entry, so leases
     * that pinned every candidate cannot leave the cache over budget for good.
     * @param keep - the entry being stored, about to be leased; never evicted.
     */
    evictPastCapacity(keep) {
        if (this.cache.size <= this.cacheCapacity)
            return;
        for (const [id, candidate] of this.cache) {
            if (candidate === keep || candidate.refs > 0)
                continue;
            this.cache.delete(id);
            if (this.cache.size <= this.cacheCapacity)
                return;
        }
    }
    /** Build one disposable lease over a cached entry, pinning it until every lease releases. */
    preparedLease(sessionId, entry, projections) {
        entry.refs += 1;
        const lease = () => {
            let disposed = false;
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
                    if (disposed)
                        throw new Error(`session observation "${sessionId}" is disposed`);
                    entry.refs += 1;
                    return lease();
                },
                [Symbol.dispose]: () => {
                    if (disposed)
                        return;
                    disposed = true;
                    entry.refs -= 1;
                    if (entry.refs === 0)
                        this.evictPastCapacity();
                },
            };
        };
        return lease();
    }
    live(session, projectionMode) {
        // The cut is the log length now. The log only appends, so the prefix
        // below `seq` is the same array whenever a consumer first reads `events`.
        const seq = session.seq;
        let materialized;
        let projections;
        try {
            projections = projectionMode === 'none'
                ? undefined
                : this.ctx.get('sessionProjections')?.getProjections(session);
            // A unit stopped by a failed transition fails the read as its own fold did.
            if (projections !== undefined && 'error' in projections)
                throw projections.error;
        }
        catch (error) {
            throw new SessionQueryError(`failed to project session "${session.id}": ${errorMessage(error)}`, 'SESSION_QUERY_CORRUPT_SESSION', { cause: error });
        }
        const lease = () => {
            let disposed = false;
            return {
                source: 'live',
                header: session.header,
                inheritedEventCount: session.inheritedEventCount,
                // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
                get events() {
                    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
                    materialized ??= session.snapshotEvents(SessionLogOffset(0), seq);
                    return materialized;
                },
                cursor: seq === 0 ? -1 : SessionSeq(seq - 1),
                ...projections === undefined ? {} : { projections },
                data: session.readonlyView(),
                retain: () => {
                    if (disposed)
                        throw new Error(`session observation "${session.id}" is disposed`);
                    return lease();
                },
                [Symbol.dispose]: () => { disposed = true; },
            };
        };
        return lease();
    }
    preparedProjections(entry) {
        return this.ctx.get('sessionProjections')?.getProjections(entry.data);
    }
}
function throwIfObservationAborted(signal) {
    if (signal?.aborted !== true)
        return;
    throw new SessionQueryError('session observation was aborted', 'SESSION_QUERY_ABORTED', { cause: signal.reason });
}
function mapPersistenceFailure(sessionId, error) {
    if (hasErrorName(error, 'SessionPersistenceNotFoundError'))
        return notFound(sessionId, error);
    if (hasErrorName(error, 'SessionPersistenceCorruptionError')) {
        return new SessionQueryError(`stored session "${sessionId}" is corrupt: ${error.message}`, 'SESSION_QUERY_CORRUPT_SESSION', { cause: error });
    }
    return new SessionQueryError(`failed to observe session "${sessionId}": ${errorMessage(error)}`, 'SESSION_QUERY_PERSISTENCE_FAILED', { cause: error });
}
function notFound(sessionId, cause) {
    return new SessionQueryError(`session "${sessionId}" not found`, 'SESSION_QUERY_SESSION_NOT_FOUND', cause === undefined ? undefined : { cause });
}
function errorMessage(error) {
    return error instanceof Error ? error.message : 'unknown error';
}
function hasCode(error, code) {
    return error instanceof Error && 'code' in error && error.code === code;
}
function hasErrorName(error, name) {
    return error instanceof Error && error.name === name;
}
//# sourceMappingURL=observation.js.map