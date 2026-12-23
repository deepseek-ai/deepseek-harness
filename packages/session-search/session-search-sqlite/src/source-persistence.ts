/**
 * Index source over `ctx.sessionPersistence`, which works with any persistence
 * provider, including the default JSONL one. Live Sessions of this process are
 * indexed from their events as they are appended; other Sessions are read
 * through read handles when their persistence revision changes. Processes on one
 * host may share the index: live progress names the instance that wrote it, and
 * another process keeps that progress while the instance runs.
 * @module @deepseek-ai/dsh-session-search-sqlite/source-persistence
 */

import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { setImmediate as yieldToLoop } from 'node:timers/promises'
import { errorMessage } from '@deepseek-ai/dsh-error'
import type { Session, SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionPersistence, SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence'
import { SessionSearchError, type SessionSearchStreamFrame } from '@deepseek-ai/dsh-session-search'
import { processRuns, runStatement, transaction } from './database.ts'
import { extractEventFields, indexedEventTypes, type ExtractionConfig } from './extract.ts'
import { readRow, readRows, type RowOf } from './rows.ts'
import type { SearchSqlFiles } from './sql.ts'
import type { IndexWriter, IndexPath } from './writer.ts'

/** Exclusive end of a Session's own history. */
const OPEN_END = Number.MAX_SAFE_INTEGER

const STATE_ROW = {
  session_key: 'int', revision: 'text', stored_count: 'int', prefix_hash: 'text',
  header_hash: 'text', indexed_count: 'int', inherited: 'int', live_writer: 'text?',
} as const

/** What an update of the index left outstanding. */
export interface IndexProgress {
  /** Whether nothing more can be indexed now; background indexing stops until a later query updates again. */
  readonly idle: boolean
  /**
   * Whether the index covers the whole stored history of every stored Session. History the source cannot read yet,
   * such as an unreadable revision or live events persistence has not written, leaves it `false` even when idle.
   */
  readonly complete: boolean
  /** Settled updates may still have unavailable history. */
  readonly progress?: Extract<SessionSearchStreamFrame, { type: 'done' }>['progress']
}

/** Events of one live Session received since the last flush. */
interface LiveBuffer {
  /**
   * First sequence the buffer covers, or `undefined` when nothing waits to be indexed.
   * Events from the indexed count up to it are read from persistence before the buffer applies.
   */
  first: number | undefined
  /** Last flush found a gap only persistence can fill. */
  waiting: boolean
  /** Sequence of the last event received. */
  through: number
  /** Received events that carry searchable text. */
  events: SessionEvent[]
}

/** Collaborators the persistence source needs from its provider. */
export interface PersistenceSourceOptions {
  /** The persistence service this source indexes. */
  readonly persistence: SessionPersistence
  /** Packaged SQL reader the provider shares with its index writer and searcher. */
  readonly sql: SearchSqlFiles
  /** Minimum time between full listings of stored Sessions after the first. */
  readonly refreshIntervalMs: number
  /** Shorter minimum interval between stoppable background listings triggered while a caller actively searches (`0` disables). */
  readonly activeSearchRefreshMs: number
  /** Sessions one build slice reads before the next query may run. */
  readonly buildSessions: number
  /** Searchable live events one Session buffers in memory before falling back to persistence. */
  readonly maxLiveBufferEvents: number
  /** Notified when a listing that ran behind a query found Sessions left to index. */
  readonly onPending: () => void
  /** Receives warnings about Sessions that could not be read. */
  readonly logger: { warn(message: string): void }
  readonly now: () => number
}

/**
 * Indexes Sessions read through `ctx.sessionPersistence` and live Session events. The provider runs one
 * `update` at a time; `ensure` may run while an update waits between its writes, so each write commits whole.
 */
export class PersistenceSource {
  private readonly sql: SearchSqlFiles
  private readonly live = new Map<SessionId, LiveBuffer>()
  /** Only buffers with unflushed events participate in update work. */
  private readonly dirty = new Map<SessionId, LiveBuffer>()
  /** Seeded creations, direct persistence writes, and disposed live Sessions reconciled by point `stat` on the next update. */
  private readonly dropped = new Set<SessionId>()
  /** Sessions the persistence service does not store; their live events are ignored. */
  private readonly unstored = new Set<SessionId>()
  /** Unreadable revisions wait for a revision change or a targeted read. */
  private readonly failed = new Map<SessionId, string>()
  /** Membership and outstanding revisions from discovery, maintained by point reads between listings. */
  private known = new Set<SessionId>()
  private outstanding = new Set<SessionId>()
  /** Point reads made while a listing runs, and whether each found the Session stored; they are newer than its snapshot. */
  private readonly readDuringListing = new Map<SessionId, boolean>()
  /** Event types whose fields the index keeps; live events of other types are not buffered. */
  private readonly indexedTypes: ReadonlySet<string>
  /** Identity recorded on the live progress this instance writes and in the `writers` table while it runs. */
  readonly instance = randomUUID()
  private index: { db: DatabaseSync; writer: IndexWriter } | undefined
  private listingFailed = false
  private listedAt: number | undefined
  private listing: { promise: Promise<void>; abort: AbortController } | undefined
  private readonly activeSearchRefreshMs: number
  private readonly maxLiveBufferEvents: number
  /** Sessions a listing found, newest first, that the build has not read yet. */
  private pending: SessionPersistenceSnapshot[] = []
  /** Settles after the last queued Session read or flush; they run one at a time. */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly extraction: ExtractionConfig, private readonly options: PersistenceSourceOptions) {
    this.indexedTypes = new Set(indexedEventTypes(extraction))
    this.sql = options.sql
    this.activeSearchRefreshMs = options.activeSearchRefreshMs
    this.maxLiveBufferEvents = options.maxLiveBufferEvents
  }

  /**
   * Bind the open index; until then live events only buffer.
   * @param db - open index.
   * @param writer - its writer.
   */
  attach(db: DatabaseSync, writer: IndexWriter): void {
    this.cancelListing()
    this.index = { db, writer }
    this.listedAt = undefined
    this.listingFailed = false
    this.pending = []
    this.known.clear()
    this.outstanding.clear()
    this.failed.clear()
    this.unstored.clear()
  }

  /**
   * Record a newly announced Session that already carries seed or fork history (such as a fork or chat import)
   * so the next update indexes it by point `stat` without listing the whole store. Blank Sessions wait for their
   * first `session/event`.
   * @param session - the announced Session.
   */
  created(session: Session): void {
    if (this.unstored.has(session.id) || session.seq === 0) return
    this.dropped.add(session.id)
  }

  /**
   * Record one or more durable persistence writes, restorations, or removals so non-live Sessions
   * (such as background migrations, direct handle writes, or deletions) reconcile by point `stat`.
   * @param sessionIds - coalesced stored Session identities.
   */
  flushed(sessionIds: readonly SessionId[]): void {
    for (const sessionId of sessionIds) {
      this.unstored.delete(sessionId)
      if (!this.live.has(sessionId)) this.dropped.add(sessionId)
    }
  }

  /**
   * Buffer one appended live event.
   * @param session - the live Session.
   * @param event - the appended event.
   */
  observe(session: Session, event: SessionEvent): void {
    if (this.unstored.has(session.id)) return
    this.dropped.delete(session.id)
    const buffer = this.buffer(session.id)
    if (buffer.first === undefined || event.seq !== buffer.through + 1) {
      buffer.first = event.seq
      buffer.events = []
    }
    this.dirty.set(session.id, buffer)
    buffer.waiting = false
    buffer.through = event.seq
    if (this.indexedTypes.has(event.type)) buffer.events.push(event)
    if (buffer.events.length > this.maxLiveBufferEvents) {
      // Too far behind to replay from memory: the events up to this one are read from persistence.
      buffer.events = []
      buffer.first = event.seq + 1
    }
  }

  /**
   * Drop a disposed live Session's buffer and queue a point `stat` reconciliation on the next update,
   * so unpersisted tails and final revisions settle without a full listing.
   * @param session - the disposed Session.
   */
  disposed(session: Session): void {
    this.dirty.delete(session.id)
    if (this.live.delete(session.id)) this.dropped.add(session.id)
  }

  /**
   * Index one bounded slice of the outstanding work, newest Sessions first, so a
   * query that runs before the build finishes still finds recent text.
   * @param stopped - reports that the provider closed or replaced the index, so work ends before its next write.
   * @param activeSearch - whether a caller is actively searching right now, allowing opportunistic out-of-band discovery.
   * @returns what remains outstanding; a stopped update reports neither idle nor complete.
   */
  async update(stopped: () => boolean, activeSearch = false): Promise<IndexProgress> {
    this.options.persistence.drainFlushed()
    await this.flush(stopped)
    await this.readDropped(stopped)
    const interval = activeSearch && this.activeSearchRefreshMs > 0 && !this.hasPendingWork()
      ? Math.min(this.options.refreshIntervalMs, this.activeSearchRefreshMs)
      : this.options.refreshIntervalMs
    if (this.listedAt === undefined) await this.list(stopped)
    else if (this.options.now() - this.listedAt >= interval) {
      // Later listings run behind the query; the index already holds what this process wrote.
      this.list(stopped).catch((error: unknown) => {
        this.listingFailed = true
        this.options.logger.warn(`session search could not list stored Sessions: ${errorMessage(error)}`)
      })
    }
    // One slice per call keeps a query's wait proportional to the slice, not to the whole store.
    await this.buildSlice(stopped)
    const buffers = [...this.dirty.values()]
    const idle = !stopped() && !this.hasPendingWork() && this.dropped.size === 0 && buffers.every(buffer => buffer.waiting)
    const complete = idle && this.listing === undefined && !this.listingFailed && this.failed.size === 0 && buffers.length === 0
    if (complete) return { idle, complete }
    if (this.listingFailed) return { idle, complete, progress: { state: 'failed' } }
    if (this.listing || this.dropped.size || buffers.length) return { idle, complete, progress: { state: 'indexing' } }
    const total = this.known.size
    const counts = { indexed: total - this.outstanding.size, total }
    return { idle, complete, progress: { state: idle ? 'failed' : 'indexing', counts } }
  }

  /**
   * Index the events of one Session that a single-Session query names and the index lacks, such as
   * events the background build has not reached yet, so the query can read its whole history.
   * @param sessionId - the Session to index.
   * @returns whether the index now holds the Session's whole stored history; `false`
   *   while some of its events cannot be read yet.
   */
  ensure(sessionId: string): Promise<boolean> {
    const id = sessionId as SessionId
    return this.exclusive(async () => {
      this.options.persistence.drainFlushed()
      this.dropped.delete(id)
      const buffer = this.live.get(id)
      if (buffer?.first !== undefined) return this.flushBuffer(id, buffer)
      // Live progress this process wrote is current; stored progress is current only at the stored revision.
      const state = this.state(id)
      if (buffer !== undefined && state?.live_writer === this.instance) return true
      const snapshot = await this.fromStore(persistence => persistence.stat(id))
      if (snapshot === undefined) {
        this.forget(id, state)
      } else if (this.storedChanged(snapshot, state)) {
        await this.read(snapshot.header, snapshot.revision)
      }
      return true
    })
  }

  /** Interrupt discovery without releasing the connection used by an in-flight write. */
  cancelListing(): void {
    this.listing?.abort.abort()
  }

  /** Release the bound index and stop a running listing. */
  close(): void {
    this.cancelListing()
    this.index = undefined
  }

  /**
   * Wait for a running listing to finish.
   * @returns resolves when no listing runs.
   */
  async settled(): Promise<void> {
    try {
      await this.listing?.promise
    } catch (_listingFailed) {
      // The listing reported its own failure.
    }
  }

  private buffer(id: SessionId): LiveBuffer {
    let buffer = this.live.get(id)
    if (buffer === undefined) {
      buffer = { first: undefined, waiting: false, through: -1, events: [] }
      this.live.set(id, buffer)
    }
    return buffer
  }

  /** The open index; the provider closes it only after every update and listing settled. */
  private bound(): { db: DatabaseSync; writer: IndexWriter } {
    return this.index as { db: DatabaseSync; writer: IndexWriter }
  }

  /**
   * Run one read of the Session store, reporting its failure as `SESSION_SEARCH_SOURCE_UNAVAILABLE`.
   * @param read - reads through the bound persistence service.
   * @returns what the read returned.
   */
  private async fromStore<T>(read: (persistence: SessionPersistence) => Promise<T>): Promise<T> {
    try {
      return await read(this.options.persistence)
    } catch (error: unknown) {
      throw new SessionSearchError(`the Session store could not be read: ${errorMessage(error)}`, 'SESSION_SEARCH_SOURCE_UNAVAILABLE', { cause: error })
    }
  }

  /** Run one Session read or flush after those queued before it, so none applies progress another already replaced. */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work)
    this.queue = Promise.allSettled([run])
    return run
  }

  private state(sessionId: SessionId): RowOf<typeof STATE_ROW> | undefined {
    return readRow(this.sql.prepare(this.bound().db, 'persistence/session-state').get(sessionId), STATE_ROW)
  }

  private forget(id: SessionId, state = this.state(id)): void {
    if (state !== undefined) {
      const { db, writer } = this.bound()
      transaction(db, () => { writer.removeSession(state.session_key) })
    }
    this.pointRead(id, false)
    this.known.delete(id)
    this.outstanding.delete(id)
    this.failed.delete(id)
  }

  /** Record a point read that a running listing's older snapshot must not override. */
  private pointRead(id: SessionId, stored: boolean): void {
    if (this.listing !== undefined) this.readDuringListing.set(id, stored)
  }

  /**
   * Report whether live progress belongs to another instance that still runs, so its events may be ahead of
   * the stored log only because that process has not persisted them yet. Its process is checked on this host.
   */
  private writerRuns(instance: string | null): boolean {
    if (instance === null || instance === this.instance) return false
    const writer = readRow(this.sql.prepare(this.bound().db, 'db/writer-pid').get(instance), { pid: 'int' })
    return writer !== undefined && processRuns(writer.pid)
  }

  /** Index buffered live events, reading a Session from persistence first when the index lacks its earlier events. */
  private async flush(stopped: () => boolean): Promise<void> {
    for (const [id, buffer] of [...this.dirty]) {
      if (stopped()) return
      await this.exclusive(async () => {
        if (this.dirty.get(id) === buffer) await this.flushBuffer(id, buffer)
      })
    }
  }

  /** Reconcile seeded, directly stored, or disposed Sessions by point `stat`. */
  private async readDropped(stopped: () => boolean): Promise<void> {
    // Copy only the slice so writes arriving during stat wait until the next update.
    const ids: SessionId[] = []
    for (const id of this.dropped) {
      ids.push(id)
      if (ids.length >= this.options.buildSessions) break
    }
    for (const id of ids) {
      if (stopped()) return
      await this.exclusive(async () => {
        // Consume before awaiting: a second write during stat must queue a new check.
        if (!this.dropped.delete(id)) return
        try {
          const snapshot = await this.fromStore(persistence => persistence.stat(id))
          if (snapshot !== undefined) await this.readListed(snapshot)
          else this.forget(id)
        } catch (error: unknown) {
          this.dropped.add(id)
          throw error
        }
      })
    }
  }

  /**
   * Index one live buffer, first reading the events the index lacks from persistence. Progress another
   * process left is checked against the stored log before applying new live events.
   * @returns whether the buffer applied; it stays until persistence holds the events before it.
   */
  private async flushBuffer(id: SessionId, buffer: LiveBuffer): Promise<boolean> {
    const current = this.state(id)
    const state = current?.live_writer === this.instance && (buffer.first as number) <= current.indexed_count
      ? current : await this.readMissing(id)
    if (state === undefined || (buffer.first as number) > state.indexed_count) {
      buffer.waiting = true
      return false
    }
    const { db, writer } = this.bound()
    transaction(db, () => {
      for (const event of buffer.events) {
        if (event.seq < state.indexed_count) continue
        writer.addEvent(state.session_key, event.seq, event.time, extractEventFields(event.type, event.data, this.extraction))
      }
      runStatement(this.sql.prepare(db, 'persistence/record-live'),
        buffer.through + 1, this.instance, state.session_key)
    })
    if (this.dirty.get(id) === buffer) this.dirty.delete(id)
    buffer.first = undefined
    buffer.events = []
    return true
  }

  /**
   * Read a live Session's stored history. While persistence has not yet written the
   * events between the index and the buffer, the buffer waits for a later flush.
   * @returns the confirmed progress, or `undefined` for a Session the store does not hold.
   */
  private async readMissing(id: SessionId): Promise<RowOf<typeof STATE_ROW> | undefined> {
    const snapshot = await this.fromStore(persistence => persistence.stat(id))
    if (snapshot === undefined) {
      // A Session the persistence service does not store is not searchable.
      this.forget(id)
      this.unstored.add(id)
      this.dirty.delete(id)
      this.live.delete(id)
      return undefined
    }
    const state = this.state(id)
    if (!this.storedChanged(snapshot, state)) return state
    await this.read(snapshot.header, snapshot.revision)
    return this.state(id)
  }

  /** List stored Sessions once at a time and read those whose revision changed. */
  private list(stopped: () => boolean): Promise<void> {
    if (this.listing === undefined) {
      const abort = new AbortController()
      const promise = this.runList(stopped, abort.signal).finally(() => {
        this.listing = undefined
        this.readDuringListing.clear()
      })
      this.listing = { promise, abort }
    }
    return this.listing.promise
  }

  private async runList(stopped: () => boolean, signal: AbortSignal): Promise<void> {
    const started = this.options.now()
    let listed: readonly SessionPersistenceSnapshot[]
    try {
      listed = await this.fromStore(persistence => persistence.list({ signal }))
    } catch (error: unknown) {
      if (stopped() || signal.aborted) return
      throw error
    }
    if (stopped()) return
    this.options.persistence.drainFlushed()
    // Notified ids and point reads since the listing started are newer than its snapshot.
    const touched = new Set([...this.dropped, ...this.readDuringListing.keys()])
    this.known = new Set(listed.map(snapshot => snapshot.header.id))
    for (const id of this.dropped) this.known.add(id)
    for (const [id, stored] of this.readDuringListing) {
      if (stored) this.known.add(id)
      else this.known.delete(id)
    }
    this.forgetAbsent(this.known, touched)
    this.listingFailed = false
    // Sort only changed revisions. Pop newest first without shifting the remaining queue.
    this.pending = listed.filter(snapshot => !touched.has(snapshot.header.id) && this.needsRead(snapshot))
      .sort((a, b) => a.header.createdAt - b.header.createdAt || a.header.id.localeCompare(b.header.id))
    this.outstanding = new Set(this.failed.keys())
    for (const snapshot of this.pending) this.outstanding.add(snapshot.header.id)
    this.listedAt = started
    // A listing that ran behind a query leaves work the background build resumes.
    if (this.hasPendingWork()) this.options.onPending()
  }

  private hasPendingWork(): boolean {
    return this.pending.length > 0
  }

  /** Report whether a listed Session differs from what the index holds. */
  private needsRead(snapshot: SessionPersistenceSnapshot): boolean {
    const id = snapshot.header.id
    if (this.live.has(id) || this.failed.get(id) === snapshot.revision) return false
    return this.storedChanged(snapshot, this.state(id))
  }

  private storedChanged(snapshot: SessionPersistenceSnapshot, state: RowOf<typeof STATE_ROW> | undefined): boolean {
    const changed = state?.revision !== snapshot.revision || (state.live_writer !== null
      && !(state.live_writer === this.instance && this.live.has(snapshot.header.id)) && !this.writerRuns(state.live_writer))
    if (!changed) {
      this.failed.delete(snapshot.header.id)
      this.outstanding.delete(snapshot.header.id)
    }
    return changed
  }

  /** Read the next slice of the newest-first build, leaving the rest for the next update. */
  private async buildSlice(stopped: () => boolean): Promise<void> {
    let remaining = this.options.buildSessions
    while (remaining > 0 && this.pending.length > 0) {
      if (stopped()) return
      const snapshot = this.pending.pop() as SessionPersistenceSnapshot
      // Point reads and removals invalidate a queued revision without scanning the queue.
      if (!this.outstanding.has(snapshot.header.id)) continue
      remaining -= 1
      try {
        await this.exclusive(() => this.readListed(snapshot))
      } catch (error: unknown) {
        this.pending.push(snapshot)
        throw error
      }
      await yieldToLoop()
    }
  }

  /** Read one listed Session unless it went live or was read since the listing. */
  private async readListed(snapshot: SessionPersistenceSnapshot): Promise<void> {
    // A live Session's index holds events persistence may not have written yet; its own flushes keep it current.
    if (!this.needsRead(snapshot)) return
    const id = snapshot.header.id
    try {
      await this.read(snapshot.header, snapshot.revision)
    } catch (error: unknown) {
      if (!(error instanceof SessionSearchError) || error.code !== 'SESSION_SEARCH_SOURCE_UNAVAILABLE') throw error
      this.options.logger.warn(`session search skipped Session ${id}, which could not be read: ${errorMessage(error)}`)
      this.pointRead(id, true)
      this.known.add(id)
      this.outstanding.add(id)
      this.failed.set(id, snapshot.revision)
    }
  }

  /** Drop Sessions the store no longer lists, such as after the profile moved its Session root. */
  private forgetAbsent(present: ReadonlySet<string>, touched: ReadonlySet<SessionId>): void {
    const { db, writer } = this.bound()
    const indexed = readRows(this.sql.prepare(db, 'persistence/indexed-sessions').all(), { session_key: 'int', session_id: 'text' })
    for (const id of this.failed.keys()) if (!present.has(id)) this.failed.delete(id)
    const absent = indexed.filter(row => !present.has(row.session_id)
      && !this.live.has(row.session_id as SessionId) && !touched.has(row.session_id as SessionId))
    if (absent.length > 0) transaction(db, () => { for (const row of absent) writer.removeSession(row.session_key) })
  }

  /**
   * Read one Session's stored history and index what the index lacks.
   * @param header - its stored header.
   * @param revision - the persistence revision read.
   */
  private async read(header: SessionHeader, revision: string): Promise<void> {
    const { inherited, events } = await this.fromStore(async (persistence) => {
      const handle = await persistence.open(header.id, 'read')
      try {
        return { inherited: handle.inheritedEventCount, events: (await handle.read()).events }
      } finally {
        await handle.close()
      }
    })
    const { db, writer } = this.bound()
    transaction(db, () => {
      let state = this.state(header.id)
      let indexed = state?.stored_count ?? 0
      const hashed = Math.min(indexed, events.length)
      const hash = this.hashEvents(events, 0, hashed)
      const headerHash = createHash('sha256').update(JSON.stringify([header, inherited])).digest('hex')
      const matches = state !== undefined && indexed <= events.length && state.header_hash === headerHash && hash.copy().digest('hex') === state.prefix_hash
      if (state !== undefined && !matches) {
        // A replaced log owns new docs. Forks still sharing its old docs keep their copies.
        writer.removeSession(state.session_key)
        state = undefined
        indexed = 0
      }
      const key = writer.addSession({
        sessionId: header.id,
        cwd: header.cwd ?? null,
        createdAt: header.createdAt,
        origin: header.origin ?? null,
        parentSession: header.parentSession ?? null,
      })
      const start = state?.inherited ?? this.registerPaths(key, header, inherited, events)
      // Replace the newly persisted overlap; only a running peer still owns the live suffix beyond it.
      const live = state !== undefined && state.indexed_count > events.length && this.writerRuns(state.live_writer) ? state : undefined
      if (state !== undefined && state.indexed_count > indexed) {
        writer.removeDocs(key, indexed, live === undefined ? undefined : events.length)
      }
      for (let seq = Math.max(indexed, start); seq < events.length; seq += 1) {
        const event = events[seq] as SessionEvent
        writer.addEvent(key, seq, event.time, extractEventFields(event.type, event.data, this.extraction))
      }
      const digest = this.hashEvents(events, hashed, events.length, hash).digest('hex')
      runStatement(this.sql.prepare(db, 'persistence/record-revision'),
        key, revision, events.length, digest, headerHash, live?.indexed_count ?? events.length, start, live?.live_writer ?? null)
    })
    this.pointRead(header.id, true)
    this.known.add(header.id)
    this.outstanding.delete(header.id)
    this.failed.delete(header.id)
  }

  /**
   * Share a fork prefix only when its events match the confirmed parent log at the fork point.
   * @returns the first sequence the Session owns.
   */
  private registerPaths(key: number, header: SessionHeader, inherited: number, events: readonly SessionEvent[]): number {
    const { writer } = this.bound()
    const paths: IndexPath[] = [{ owner: key, endSeq: OPEN_END }]
    let start = 0
    const parentId = header.parentSession
    const parent = parentId === undefined || inherited === 0 ? undefined : this.state(parentId)
    // Share only a prefix verified against both logs, never just matching sequence numbers.
    if (parent !== undefined && parent.stored_count === inherited && this.hashEvents(events, 0, inherited).digest('hex') === parent.prefix_hash) {
      for (const path of writer.paths(parent.session_key)) paths.push({ owner: path.owner, endSeq: Math.min(path.endSeq, inherited) })
      start = inherited
    }
    writer.setPaths(key, paths)
    return start
  }

  /** Only searchable events affect the postings. The sequence binds their position in the journal. */
  private hashEvents(events: readonly SessionEvent[], from: number, end: number, hash = createHash('sha256')): ReturnType<typeof createHash> {
    for (let seq = from; seq < end; seq += 1) {
      const event = events[seq] as SessionEvent
      if (this.indexedTypes.has(event.type)) hash.update(JSON.stringify(event)).update('\n')
    }
    return hash
  }
}
