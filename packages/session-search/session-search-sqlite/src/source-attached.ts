/**
 * Index source over a SQLite Session store attached read-only as `persist`.
 * The build walks the store newest first from a frontier that only moves down, so a
 * query that runs before it finishes finds recent events; a second cursor carries
 * everything appended above the frontier. The store is never written.
 * @module @deepseek-ai/dsh-session-search-sqlite/source-attached
 */

import type { DatabaseSync } from 'node:sqlite'
import { runStatement, transaction } from './database.ts'
import { decodeStoredEventData, extractEventFields, indexedEventTypes, type ExtractionConfig } from './extract.ts'
import { EVENT_ROW, readOne, readRow, readRows, type RowOf } from './rows.ts'
import { readCursor, writeCursor, type IndexProgress, type IndexSource } from './source.ts'
import type { SearchSqlFiles } from './sql.ts'
import type { IndexWriter } from './writer.ts'

/** Payload codec of an event whose data moved to the cold tier. */
const ARCHIVED_CODEC = 254

const SESSION_HEAD_ROW = {
  session_key: 'int', session_id: 'text', cwd: 'text?', created_at: 'int?', origin: 'text?', parent_session: 'text?', head_segment_id: 'int',
} as const

type EventRow = RowOf<typeof EVENT_ROW>

/** Tunable batching and reconciliation intervals for an attached SQLite store. */
export interface AttachedStoreSourceOptions {
  readonly batchEvents: number
  readonly sessionHeaderBatch: number
  readonly refreshIntervalMs: number
  readonly activeSearchRefreshMs: number
  readonly now?: () => number
}

/** Indexes a SQLite Session store through a read-only attach. */
export class AttachedStoreSource implements IndexSource {
  private readonly eventTypes: string
  private readonly batchEvents: number
  private readonly sessionHeaderBatch: number
  private readonly refreshIntervalMs: number
  private readonly activeSearchRefreshMs: number
  private readonly now: () => number
  private sweptAt: number | undefined

  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: SearchSqlFiles,
    private readonly writer: IndexWriter,
    private readonly extraction: ExtractionConfig,
    options: AttachedStoreSourceOptions,
  ) {
    this.eventTypes = JSON.stringify(indexedEventTypes(extraction))
    this.batchEvents = options.batchEvents
    this.sessionHeaderBatch = options.sessionHeaderBatch
    this.refreshIntervalMs = options.refreshIntervalMs
    this.activeSearchRefreshMs = options.activeSearchRefreshMs
    this.now = options.now ?? (() => Date.now())
  }

  tag(): string {
    const version = readOne(this.db.prepare('PRAGMA persist.user_version').get(), { user_version: 'int' }).user_version
    return `sqlite-store:v${version}`
  }

  outdated(eventCursor: number): boolean {
    return eventCursor > readOne(this.sql.prepare(this.db, 'attached/latest-event').get(), { n: 'int' }).n
  }

  update(stopped: () => boolean, activeSearch = false): Promise<IndexProgress> {
    if (stopped()) return Promise.resolve({ idle: false, complete: false })
    if (this.sessionsBatch()) return Promise.resolve({ idle: false, complete: false })
    if (this.frontier() > 0 && this.backfillBatch()) return Promise.resolve({ idle: false, complete: false })
    if (this.restoredBatch() && this.restoredRemaining()) return Promise.resolve({ idle: false, complete: false })
    // Archived Segments are read once restored; until then the index lacks part of the stored history.
    if (this.forwardBatch()) return Promise.resolve({ idle: false, complete: false })
    const now = this.now()
    const sweepInterval = activeSearch && this.activeSearchRefreshMs > 0
      ? Math.min(this.refreshIntervalMs, this.activeSearchRefreshMs)
      : this.refreshIntervalMs
    if (this.sweptAt === undefined || now - this.sweptAt >= sweepInterval) {
      this.forgetAbsent()
      this.sweptAt = now
    }
    return Promise.resolve({ idle: true, complete: !this.waitsForRestore() })
  }

  ensure(sessionId: string): Promise<boolean> {
    return Promise.resolve(transaction(this.db, () => {
      this.start()
      const head = readRow(this.sql.prepare(this.db, 'attached/session').get(sessionId), SESSION_HEAD_ROW)
      if (head === undefined || head.created_at === null) {
        const indexed = readRow(this.sql.prepare(this.db, 'index/session-key').get(sessionId), { session_key: 'int' })
        if (indexed !== undefined) this.evictSessions([indexed.session_key])
        return true
      }
      const key = this.addSession(head)
      // The build already read every event from the frontier through the forward cursor.
      const rows = this.sql.prepare(this.db, 'session-events')
        .all(sessionId, this.frontier(), readCursor(this.db, this.sql, 'event'), this.eventTypes)
      for (const row of readRows(rows, EVENT_ROW)) this.indexRow(row)
      this.writer.refreshTitle(key)
      // A fork inherits only the events below its path’s exclusive end.
      return this.sql.prepare(this.db, 'attached/session-archived')
        .get(key) === undefined
    }))
  }

  close(): void {}

  /** Highest stored `event_no` the descending build has not read, or `0` once it covered the store. */
  private frontier(): number {
    return readCursor(this.db, this.sql, 'frontier')
  }

  /** Report whether some Segment archived before indexing still waits to be restored. */
  private waitsForRestore(): boolean {
    return this.sql.prepare(this.db, 'attached/any-archived').get() !== undefined
  }

  /** Forget indexed Sessions the store no longer holds, while keeping Segments other Sessions still share. */
  private forgetAbsent(): void {
    transaction(this.db, () => {
      const absent = readRows(this.sql.prepare(this.db, 'attached/absent-sessions').all(), { session_key: 'int' })
      if (absent.length > 0) this.evictSessions(absent.map(row => row.session_key))
    })
  }

  private evictSessions(sessionKeys: readonly number[]): void {
    const owners = new Set<number>()
    for (const sessionKey of sessionKeys) {
      for (const path of this.writer.paths(sessionKey)) owners.add(path.owner)
      for (const table of ['paths', 'titles', 'sessions']) {
        runStatement(this.db.prepare(this.sql.text('index/remove-session-row').replaceAll('{{table}}', table)), sessionKey)
      }
    }
    for (const owner of owners) {
      if (this.sql.prepare(this.db, 'index/owner-in-use').get(owner) !== undefined) continue
      if (this.sql.prepare(this.db, 'attached/owner-in-use').get(owner) !== undefined) continue
      this.writer.removeDocs(owner, 0)
      runStatement(this.sql.prepare(this.db, 'attached/forget-archive'), owner)
    }
  }

  /** Point the descending frontier above the newest stored event, and the forward cursor at it; later calls keep it. */
  private start(): void {
    if (readCursor(this.db, this.sql, 'init') === 1) return
    const top = readOne(this.sql.prepare(this.db, 'attached/latest-event').get(), { n: 'int' }).n
    writeCursor(this.db, this.sql, 'frontier', top === 0 ? 0 : top + 1)
    writeCursor(this.db, this.sql, 'event', top)
    writeCursor(this.db, this.sql, 'init', 1)
  }

  /** Index the next lower slice of stored events; returns whether more remain below it. */
  private backfillBatch(): boolean {
    return transaction(this.db, () => {
      const rows = readRows(this.sql.prepare(this.db, 'backfill-events').all(this.frontier(), this.eventTypes, this.batchEvents), EVENT_ROW)
      for (const row of rows) this.indexRow(row)
      const lowest = rows[rows.length - 1]
      const next = lowest === undefined || rows.length < this.batchEvents ? 0 : lowest.event_no
      writeCursor(this.db, this.sql, 'frontier', next)
      return next > 0
    })
  }

  /** Index events appended above the indexed top; returns whether another batch may remain. */
  private forwardBatch(): boolean {
    return transaction(this.db, () => {
      const cursor = readCursor(this.db, this.sql, 'event')
      const rows = readRows(this.sql.prepare(this.db, 'forward-events').all(cursor, this.eventTypes, this.batchEvents), EVENT_ROW)
      for (const row of rows) this.indexRow(row)
      if (rows.length > 0) writeCursor(this.db, this.sql, 'event', (rows[rows.length - 1] as EventRow).event_no)
      return rows.length === this.batchEvents
    })
  }

  private indexRow(row: EventRow): void {
    // A single-Session query may have indexed the event before the build reached it.
    if (this.writer.hasEvent(row.segment_id, row.seq)) return
    if (row.codec === ARCHIVED_CODEC) {
      runStatement(this.sql.prepare(this.db, 'attached/mark-archived'), row.segment_id, row.seq)
      return
    }
    this.indexEvent(row)
  }

  /** Index the next slice of newly stored Session headers; returns whether more remain. */
  private sessionsBatch(): boolean {
    return transaction(this.db, () => {
      this.start()
      const limit = this.sessionHeaderBatch
      const rows = readRows(this.sql.prepare(this.db, 'new-sessions')
        .all(readCursor(this.db, this.sql, 'session'), limit), SESSION_HEAD_ROW)
      for (const row of rows) {
        // A damaged header has no creation time; it cannot match the Session filters, so it is not indexed.
        if (row.created_at === null) continue
        this.addSession(row)
      }
      if (rows.length > 0) writeCursor(this.db, this.sql, 'session', (rows[rows.length - 1] as { session_key: number }).session_key)
      return rows.length === limit
    })
  }

  /** Index one Session header and where its history lives; a later title event refines its title. */
  private addSession(row: RowOf<typeof SESSION_HEAD_ROW>): number {
    const key = this.writer.addSession({
      sessionId: row.session_id, cwd: row.cwd, createdAt: row.created_at as number, origin: row.origin, parentSession: row.parent_session,
    }, row.session_key)
    if (this.writer.paths(key).length === 0) {
      const paths = readRows(this.sql.prepare(this.db, 'attached/segment-paths')
        .all(row.head_segment_id), { member_id: 'int', end_seq: 'int' })
      this.writer.setPaths(key, paths.map(path => ({ owner: path.member_id, endSeq: path.end_seq })))
    }
    return key
  }

  /** Index one Segment whose archived events came back; returns whether one was restored. */
  private restoredBatch(): boolean {
    return transaction(this.db, () => {
      const restored = this.nextRestored()
      if (restored === undefined) return false
      // Events of the Segment that were inline when first read are indexed already; replace them all.
      const segment = restored.segment_id
      const rows = readRows(this.sql.prepare(this.db, 'restored-events').all(segment, this.eventTypes), EVENT_ROW)
      this.writer.removeDocs(segment, 0)
      for (const row of rows) this.indexEvent(row)
      runStatement(this.sql.prepare(this.db, 'attached/forget-archive'), segment)
      return true
    })
  }

  private restoredRemaining(): boolean {
    return this.nextRestored() !== undefined
  }

  private nextRestored(): { segment_id: number } | undefined {
    const hasCold = this.sql.prepare(this.db, 'attached/has-archives').get() !== undefined
    return readRow(this.sql.prepare(this.db, hasCold ? 'attached/restored' : 'attached/pending').get(), { segment_id: 'int' })
  }

  private indexEvent(row: EventRow): void {
    const fields = extractEventFields(row.type, decodeStoredEventData(row.codec, row.data), this.extraction)
    this.writer.addEvent(row.segment_id, row.seq, row.time, fields)
  }
}
