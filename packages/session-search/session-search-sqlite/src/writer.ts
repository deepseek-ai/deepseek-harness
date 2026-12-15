/**
 * Index writes shared by both sources: Session headers, history paths, docs with
 * their trigram postings, and each Session's latest title. Every method runs
 * synchronously inside the caller's transaction.
 * @module @deepseek-ai/dsh-session-search-sqlite/writer
 */

import type { DatabaseSync, StatementSync } from 'node:sqlite'
import type { SessionSearchField } from '@deepseek-ai/dsh-session-search'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { runStatement } from './database.ts'
import type { ExtractedEventFields } from './extract.ts'
import { readRow, readRows } from './rows.ts'
import { cjkGrams, decodeStoredText, encodeStoredText, type TextFolder } from './text.ts'

/**
 * Stored code of a field in `docs.field`; titles carry no postings.
 * @param field - searchable field.
 * @returns its stored code.
 */
export function fieldCode(field: SessionSearchField): number {
  switch (field) {
    case 'title': return 0
    case 'prompt': return 1
    case 'response': return 2
    case 'thinking': return 3
    case 'tool-call': return 4
    case 'tool-result': return 5
    /* v8 ignore next 2 -- closed SessionSearchField union exhaustiveness guard */
    default:
      return assertNever(field, 'session search field')
  }
}

const FIELDS_BY_CODE: readonly SessionSearchField[] = ['title', 'prompt', 'response', 'thinking', 'tool-call', 'tool-result']

/**
 * Read a stored field code back.
 * @param code - `docs.field` value.
 * @returns the field, or `undefined` for an unknown code.
 */
export function fieldOfCode(code: number): SessionSearchField | undefined {
  return FIELDS_BY_CODE[code]
}

/** Header facts of one indexed Session. */
export interface IndexedSessionHeader {
  readonly sessionId: string
  readonly cwd: string | null
  readonly createdAt: number
  readonly origin: string | null
  readonly parentSession: string | null
}

/** One history path entry: docs of `owner` below `endSeq` belong to the Session. */
export interface IndexPath {
  readonly owner: number
  readonly endSeq: number
}

/** Index writer bound to one open search database. */
export class IndexWriter {
  /** Prepared on first use: the build asks once for every stored event it reads. */
  private hasEventStatement: StatementSync | undefined

  constructor(private readonly db: DatabaseSync, private readonly folder: TextFolder) {}

  /**
   * Record a Session's header once; later calls keep the first header.
   * @param header - immutable header facts.
   * @param key - storage key to use, or `undefined` to allocate one.
   * @returns the Session's key.
   */
  addSession(header: IndexedSessionHeader, key?: number): number {
    runStatement(this.db.prepare(`INSERT INTO sessions (session_key, session_id, cwd, created_at, origin, parent_session) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (session_id) DO NOTHING`), key ?? null, header.sessionId, header.cwd, header.createdAt, header.origin, header.parentSession)
    return (readRow(this.db.prepare('SELECT session_key FROM sessions WHERE session_id = ?').get(header.sessionId),
      { session_key: 'int' }) as { session_key: number }).session_key
  }

  /**
   * Record where a Session's history lives and derive its title from it.
   * @param sessionKey - the Session.
   * @param paths - owners and exclusive sequence ends of its history.
   */
  setPaths(sessionKey: number, paths: readonly IndexPath[]): void {
    const insert = this.db.prepare('INSERT OR REPLACE INTO paths (owner, session_key, end_seq) VALUES (?, ?, ?)')
    for (const path of paths) runStatement(insert, path.owner, sessionKey, path.endSeq)
    this.refreshTitle(sessionKey)
  }

  /**
   * Read a Session's history paths.
   * @param sessionKey - the Session.
   * @returns its paths.
   */
  paths(sessionKey: number): IndexPath[] {
    return readRows(this.db.prepare('SELECT owner, end_seq FROM paths WHERE session_key = ?').all(sessionKey),
      { owner: 'int', end_seq: 'int' }).map(row => ({ owner: row.owner, endSeq: row.end_seq }))
  }

  /**
   * Report whether the index already holds an event's fields.
   * @param owner - history owner the event belongs to.
   * @param seq - event sequence within that history.
   * @returns `true` when a doc exists for the event.
   */
  hasEvent(owner: number, seq: number): boolean {
    this.hasEventStatement ??= this.db.prepare('SELECT 1 AS present FROM docs WHERE owner = ? AND seq = ? LIMIT 1')
    return this.hasEventStatement.get(owner, seq) !== undefined
  }

  /**
   * Index the fields of one event. A title updates every Session whose history
   * includes the event and has no later title.
   * @param owner - history owner the event belongs to.
   * @param seq - event sequence within that history.
   * @param time - event time in epoch milliseconds.
   * @param fields - extracted fields.
   * @returns whether any doc was written.
   */
  addEvent(owner: number, seq: number, time: number, fields: ExtractedEventFields): boolean {
    for (const { field, text } of fields) {
      // Titles stay plain text: they are short, and Session rows read them directly.
      const docId = this.insertDoc(owner, seq, time, fieldCode(field), field === 'title' ? text : encodeStoredText(text), text)
      if (field === 'title') {
        runStatement(this.db.prepare(`INSERT INTO titles (session_key, doc_id)
          SELECT p.session_key, ? FROM paths AS p
          LEFT JOIN titles AS t ON t.session_key = p.session_key
          LEFT JOIN docs AS current ON current.doc_id = t.doc_id
          WHERE p.owner = ? AND ? < p.end_seq AND (current.seq IS NULL OR current.seq < ?)
          ON CONFLICT (session_key) DO UPDATE SET doc_id = excluded.doc_id`), docId, owner, seq, seq)
      }
    }
    return fields.length > 0
  }

  /**
   * Remove an owner's docs in a sequence range and re-derive the titles that pointed at them.
   * @param owner - history owner.
   * @param fromSeq - first removed sequence.
   * @param endSeq - exclusive end, or the rest of the owner when omitted.
   */
  removeDocs(owner: number, fromSeq: number, endSeq = Number.MAX_SAFE_INTEGER): void {
    const removed = readRows(this.db.prepare('SELECT doc_id, field FROM docs WHERE owner = ? AND seq >= ? AND seq < ?').all(owner, fromSeq, endSeq),
      { doc_id: 'int', field: 'int' })
    const deletePosting = this.db.prepare('DELETE FROM docs_fts WHERE rowid = ?')
    const deleteGrams = this.db.prepare('DELETE FROM cjk_fts WHERE rowid = ?')
    for (const row of removed) {
      if (row.field === 0) continue
      runStatement(deletePosting, row.doc_id)
      runStatement(deleteGrams, row.doc_id)
    }
    runStatement(this.db.prepare('DELETE FROM docs WHERE owner = ? AND seq >= ? AND seq < ?'), owner, fromSeq, endSeq)
    const affected = readRows(this.db.prepare('SELECT session_key FROM paths WHERE owner = ?').all(owner), { session_key: 'int' })
    for (const { session_key: sessionKey } of affected) this.refreshTitle(sessionKey)
  }

  /**
   * Forget a Session: its header, paths, title, and the docs it owns. Each other Session whose history
   * includes those docs, such as a fork, first receives its own copy of the part it includes.
   * @param sessionKey - the Session, which is also the owner of its own docs.
   */
  removeSession(sessionKey: number): void {
    // A fork is indexed after the Sessions it shares, so ascending keys copy into a fork's parent before the fork.
    const sharing = readRows(this.db.prepare('SELECT session_key, end_seq FROM paths WHERE owner = ? AND session_key <> ? ORDER BY session_key')
      .all(sessionKey, sessionKey), { session_key: 'int', end_seq: 'int' })
    for (const path of sharing) this.copyDocs(sessionKey, path.session_key, path.end_seq)
    runStatement(this.db.prepare('DELETE FROM paths WHERE owner = ?'), sessionKey)
    this.removeDocs(sessionKey, 0)
    for (const table of ['paths', 'titles', 'stored_sessions', 'sessions']) {
      runStatement(this.db.prepare(`DELETE FROM ${table} WHERE session_key = ?`), sessionKey)
    }
    for (const path of sharing) this.refreshTitle(path.session_key)
  }

  /**
   * Point a Session at its latest title doc along its paths.
   * @param sessionKey - the Session.
   */
  refreshTitle(sessionKey: number): void {
    const latest = readRow(this.db.prepare(`SELECT d.doc_id FROM paths AS p
      JOIN docs AS d ON d.owner = p.owner AND d.seq < p.end_seq AND d.field = 0
      WHERE p.session_key = ? ORDER BY d.seq DESC LIMIT 1`).get(sessionKey), { doc_id: 'int' })
    if (latest === undefined) {
      runStatement(this.db.prepare('DELETE FROM titles WHERE session_key = ?'), sessionKey)
    } else {
      runStatement(this.db.prepare('INSERT INTO titles (session_key, doc_id) VALUES (?, ?) ON CONFLICT (session_key) DO UPDATE SET doc_id = excluded.doc_id'),
        sessionKey, latest.doc_id)
    }
  }

  /**
   * Copy an owner's docs below `endSeq` to a Session that shares them, as docs the Session owns.
   * Events its history already holds through its other paths are skipped.
   */
  private copyDocs(owner: number, sessionKey: number, endSeq: number): void {
    const rows = readRows(this.db.prepare(`SELECT d.seq, d.time, d.field, d.text FROM docs AS d
      WHERE d.owner = ? AND d.seq < ? AND NOT EXISTS (SELECT 1 FROM paths AS p
        JOIN docs AS held ON held.owner = p.owner AND held.seq = d.seq AND held.seq < p.end_seq
        WHERE p.session_key = ? AND p.owner <> ?)
      ORDER BY d.doc_id`).all(owner, endSeq, sessionKey, owner), { seq: 'int', time: 'int', field: 'int', text: 'payload' })
    for (const row of rows) this.insertDoc(sessionKey, row.seq, row.time, row.field, row.text, decodeStoredText(row.text))
  }

  /**
   * Store one doc and, unless it is a title, its postings.
   * @returns the doc's id.
   */
  private insertDoc(owner: number, seq: number, time: number, field: number, stored: string | Uint8Array, text: string): number {
    const docId = Number(runStatement(this.db.prepare('INSERT INTO docs (owner, seq, time, field, text) VALUES (?, ?, ?, ?, ?)'),
      owner, seq, time, field, stored).lastInsertRowid)
    if (field !== fieldCode('title')) {
      const folded = this.folder.foldText(text)
      runStatement(this.db.prepare('INSERT INTO docs_fts (rowid, text) VALUES (?, ?)'), docId, folded)
      const grams = cjkGrams(folded)
      if (grams !== '') runStatement(this.db.prepare('INSERT INTO cjk_fts (rowid, grams) VALUES (?, ?)'), docId, grams)
    }
    return docId
  }
}
