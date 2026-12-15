/**
 * Index source over a SQLite Session store attached read-only as `persist`.
 * The build walks the store newest first from a frontier that only moves down, so a
 * query that runs before it finishes finds recent events; a second cursor carries
 * everything appended above the frontier. The store is never written.
 * @module @deepseek-ai/dsh-session-search-sqlite/source-attached
 */

import type { DatabaseSync } from 'node:sqlite'
import { setImmediate as yieldToLoop } from 'node:timers/promises'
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

/** Indexes a SQLite Session store through a read-only attach. */
export class AttachedStoreSource implements IndexSource {
  private readonly eventTypes: string

  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: SearchSqlFiles,
    private readonly writer: IndexWriter,
    private readonly extraction: ExtractionConfig,
    private readonly batchEvents: number,
  ) {
    this.eventTypes = JSON.stringify(indexedEventTypes(extraction))
  }

  tag(): string {
    const version = readOne(this.db.prepare('PRAGMA persist.user_version').get(), { user_version: 'int' }).user_version
    return `sqlite-store:v${version}`
  }

  outdated(eventCursor: number): boolean {
    return eventCursor > readOne(this.db.prepare('SELECT coalesce(max(event_no), 0) AS n FROM persist.events').get(), { n: 'int' }).n
  }

  async update(stopped: () => boolean): Promise<IndexProgress> {
    while (!stopped()) {
      if (this.sessionsBatch()) continue
      if (this.frontier() > 0) {
        this.backfillBatch()
        await yieldToLoop()
        continue
      }
      if (this.restoredBatch()) continue
      // Archived Segments are read once restored; until then the index lacks part of the stored history.
      if (!this.forwardBatch()) {
        this.forgetAbsent()
        return { idle: true, complete: !this.waitsForRestore() }
      }
      await yieldToLoop()
    }
    return { idle: false, complete: false }
  }

  ensure(sessionId: string): Promise<boolean> {
    return Promise.resolve(transaction(this.db, () => {
      this.start()
      const head = readRow(this.db.prepare(`SELECT session_key, session_id, cwd, created_at, origin, parent_session, head_segment_id
        FROM persist.sessions WHERE session_id = ?`).get(sessionId), SESSION_HEAD_ROW)
      if (head === undefined || head.created_at === null) {
        const indexed = readRow(this.db.prepare('SELECT session_key FROM sessions WHERE session_id = ?').get(sessionId), { session_key: 'int' })
        if (indexed !== undefined) this.evictSessions([indexed.session_key])
        return true
      }
      const key = this.addSession(head)
      // The build already read every event from the frontier through the forward cursor.
      const rows = this.db.prepare(this.sql.text('session-events')).all(sessionId, this.frontier(), readCursor(this.db, 'event'), this.eventTypes)
      for (const row of readRows(rows, EVENT_ROW)) this.indexRow(row)
      this.writer.refreshTitle(key)
      // A fork inherits only the events below its path’s exclusive end.
      return this.db.prepare(`SELECT 1 FROM paths AS p JOIN pending_cold AS c ON c.segment_id = p.owner
        WHERE p.session_key = ? AND c.first_seq < p.end_seq LIMIT 1`)
        .get(key) === undefined
    }))
  }

  close(): void {}

  /** Highest stored `event_no` the descending build has not read, or `0` once it covered the store. */
  private frontier(): number {
    return readCursor(this.db, 'frontier')
  }

  /** Report whether some Segment archived before indexing still waits to be restored. */
  private waitsForRestore(): boolean {
    return this.db.prepare('SELECT 1 AS present FROM pending_cold AS c JOIN paths AS p ON p.owner = c.segment_id WHERE c.first_seq < p.end_seq LIMIT 1').get() !== undefined
  }

  /** Forget indexed Sessions the store no longer holds, while keeping Segments other Sessions still share. */
  private forgetAbsent(): void {
    transaction(this.db, () => {
      const absent = readRows(this.db.prepare(`SELECT m.session_key FROM sessions AS m
        LEFT JOIN persist.sessions AS p ON p.session_key = m.session_key AND p.session_id = m.session_id
        WHERE p.session_key IS NULL OR p.created_at IS NULL`).all(), { session_key: 'int' })
      if (absent.length > 0) this.evictSessions(absent.map(row => row.session_key))
    })
  }

  private evictSessions(sessionKeys: readonly number[]): void {
    const owners = new Set<number>()
    for (const sessionKey of sessionKeys) {
      for (const path of this.writer.paths(sessionKey)) owners.add(path.owner)
      for (const table of ['paths', 'titles', 'sessions']) {
        runStatement(this.db.prepare(`DELETE FROM ${table} WHERE session_key = ?`), sessionKey)
      }
    }
    for (const owner of owners) {
      if (this.db.prepare('SELECT 1 AS present FROM paths WHERE owner = ? LIMIT 1').get(owner) !== undefined) continue
      if (this.db.prepare(`SELECT 1 AS present FROM persist.sessions AS s
        JOIN persist.segment_paths AS sp ON sp.segment_id = s.head_segment_id
        WHERE s.created_at IS NOT NULL AND sp.member_id = ? LIMIT 1`).get(owner) !== undefined) continue
      this.writer.removeDocs(owner, 0)
      runStatement(this.db.prepare('DELETE FROM pending_cold WHERE segment_id = ?'), owner)
    }
  }

  /** Point the descending frontier above the newest stored event, and the forward cursor at it; later calls keep it. */
  private start(): void {
    if (readCursor(this.db, 'init') === 1) return
    const top = readOne(this.db.prepare('SELECT max(event_no) AS top FROM persist.events').get(), { top: 'int?' }).top ?? 0
    writeCursor(this.db, 'frontier', top === 0 ? 0 : top + 1)
    writeCursor(this.db, 'event', top)
    writeCursor(this.db, 'init', 1)
  }

  /** Index the next lower slice of stored events. */
  private backfillBatch(): void {
    transaction(this.db, () => {
      const rows = readRows(this.db.prepare(this.sql.text('backfill-events')).all(this.frontier(), this.eventTypes, this.batchEvents), EVENT_ROW)
      for (const row of rows) this.indexRow(row)
      const lowest = rows[rows.length - 1]
      writeCursor(this.db, 'frontier', lowest === undefined ? 0 : lowest.event_no)
    })
  }

  /** Index events appended above the indexed top; returns whether any were found. */
  private forwardBatch(): boolean {
    return transaction(this.db, () => {
      const cursor = readCursor(this.db, 'event')
      const rows = readRows(this.db.prepare(this.sql.text('forward-events')).all(cursor, this.eventTypes, this.batchEvents), EVENT_ROW)
      for (const row of rows) this.indexRow(row)
      if (rows.length > 0) writeCursor(this.db, 'event', (rows[rows.length - 1] as EventRow).event_no)
      return rows.length > 0
    })
  }

  private indexRow(row: EventRow): void {
    // A single-Session query may have indexed the event before the build reached it.
    if (this.writer.hasEvent(row.segment_id, row.seq)) return
    if (row.codec === ARCHIVED_CODEC) {
      runStatement(this.db.prepare(`INSERT INTO pending_cold (segment_id, first_seq) VALUES (?, ?)
        ON CONFLICT (segment_id) DO UPDATE SET first_seq = min(first_seq, excluded.first_seq)`), row.segment_id, row.seq)
      return
    }
    this.indexEvent(row)
  }

  /** Index the next slice of newly stored Session headers; returns whether more remain. */
  private sessionsBatch(): boolean {
    return transaction(this.db, () => {
      this.start()
      const rows = readRows(this.db.prepare(this.sql.text('new-sessions'))
        .all(readCursor(this.db, 'session'), this.batchEvents), SESSION_HEAD_ROW)
      for (const row of rows) {
        // A damaged header has no creation time; it cannot match the Session filters, so it is not indexed.
        if (row.created_at === null) continue
        this.addSession(row)
      }
      if (rows.length > 0) writeCursor(this.db, 'session', (rows[rows.length - 1] as { session_key: number }).session_key)
      return rows.length === this.batchEvents
    })
  }

  /** Index one Session header and where its history lives; a later title event refines its title. */
  private addSession(row: RowOf<typeof SESSION_HEAD_ROW>): number {
    const key = this.writer.addSession({
      sessionId: row.session_id, cwd: row.cwd, createdAt: row.created_at as number, origin: row.origin, parentSession: row.parent_session,
    }, row.session_key)
    if (this.writer.paths(key).length === 0) {
      const paths = readRows(this.db.prepare('SELECT member_id, end_seq FROM persist.segment_paths WHERE segment_id = ?')
        .all(row.head_segment_id), { member_id: 'int', end_seq: 'int' })
      this.writer.setPaths(key, paths.map(path => ({ owner: path.member_id, endSeq: path.end_seq })))
    }
    return key
  }

  /** Index one Segment whose archived events came back; returns whether one was restored. */
  private restoredBatch(): boolean {
    return transaction(this.db, () => {
      const hasCold = this.db.prepare(
        "SELECT 1 AS present FROM persist.sqlite_master WHERE type = 'table' AND name = 'cold_segments'",
      ).get() !== undefined
      const restored = readRow(this.db.prepare(hasCold
        ? 'SELECT p.segment_id FROM pending_cold AS p WHERE NOT EXISTS (SELECT 1 FROM persist.cold_segments AS c WHERE c.segment_id = p.segment_id) LIMIT 1'
        : 'SELECT segment_id FROM pending_cold LIMIT 1').get(), { segment_id: 'int' })
      if (restored === undefined) return false
      // Events of the Segment that were inline when first read are indexed already; replace them all.
      const segment = restored.segment_id
      const rows = readRows(this.db.prepare(this.sql.text('restored-events')).all(segment, this.eventTypes), EVENT_ROW)
      this.writer.removeDocs(segment, 0)
      for (const row of rows) this.indexEvent(row)
      runStatement(this.db.prepare('DELETE FROM pending_cold WHERE segment_id = ?'), segment)
      return true
    })
  }

  private indexEvent(row: EventRow): void {
    const fields = extractEventFields(row.type, decodeStoredEventData(row.codec, row.data), this.extraction)
    this.writer.addEvent(row.segment_id, row.seq, row.time, fields)
  }
}
