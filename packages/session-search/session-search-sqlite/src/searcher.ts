/**
 * Ranked reads over the index. Trigram postings narrow candidates for terms of
 * three or more code points; every candidate is verified against its stored
 * text, and queries made only of shorter terms scan stored text newest first.
 * Candidates are taken newest first, so a query that runs while the index is
 * still being built answers from the recent history the build already holds.
 * @module @deepseek-ai/dsh-session-search-sqlite/searcher
 */

import type { DatabaseSync } from 'node:sqlite'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type {
  SessionSearchField,
  SessionSearchNumberRange,
  SessionSearchMatch,
  SessionSearchSessionHit,
} from '@deepseek-ai/dsh-session-search'
import { buildExcerpt, matchScore, matchText, type CompiledQuery } from './match.ts'
import type { CompiledSessionPredicate, ResolvedSessionSearchQuery, ResolvedWithinSearchQuery } from './query-plan.ts'
import { SESSION_ROW, readRow, readRows, type RowOf } from './rows.ts'
import { decodeStoredText, type TextFolder } from './text.ts'
import { fieldCode, fieldOfCode } from './writer.ts'

/** Relative weight of each field; a match's score is multiplied by its field's weight. */
export interface SearchWeights {
  /** Weight of title matches. Defaults to 4. */
  readonly title: number
  /** Weight of text the user sent. Defaults to 3. */
  readonly prompt: number
  /** Weight of assistant response text. Defaults to 2. */
  readonly response: number
  /** Weight of assistant reasoning. Defaults to 1. */
  readonly thinking: number
  /** Weight of tool names and arguments. Defaults to 1.5. */
  readonly toolCall: number
  /** Weight of tool result text. Defaults to 0.5. */
  readonly toolResult: number
}

/** Read-side tuning shared by both search shapes. */
export interface SearcherConfig {
  readonly weights: SearchWeights
  readonly snippetChars: number
  /** Newest candidate texts that one cross-Session search verifies and ranks together in its first pass. */
  readonly candidateLimit: number
  /**
   * Candidate texts one cross-Session search verifies at most. While no more Sessions than the result limit
   * matched, a search keeps verifying older candidates, in passes of `candidateLimit`, up to this bound.
   */
  readonly candidateDepth: number
  /** Texts one window of a short-query scan verifies before its new Sessions are sent. */
  readonly candidateWindow: number
}

const MATCH_ROW = { ...SESSION_ROW, doc_id: 'int', seq: 'int', time: 'int', field: 'int', score: 'real' } as const
type MatchRow = RowOf<typeof MATCH_ROW>
type SessionRow = RowOf<typeof SESSION_ROW>

const SESSION_COLUMNS = 's.session_key, s.session_id, s.cwd, s.created_at, s.parent_session'

function rangeClauses(column: string, range: SessionSearchNumberRange | undefined, params: Array<string | number>): string[] {
  const clauses: string[] = []
  if (range?.from !== undefined) { clauses.push(`${column} >= ?`); params.push(range.from) }
  if (range?.to !== undefined) { clauses.push(`${column} <= ?`); params.push(range.to) }
  return clauses
}

function where(clauses: readonly string[]): string {
  return clauses.map(clause => ` AND ${clause}`).join('')
}

/** Position of the next unscanned text in newest-first order. */
interface RecencyCursor {
  readonly time: number
  readonly doc_id: number
}

/** Above every stored text, where a newest-first scan starts. */
const BELOW_EVERYTHING: RecencyCursor = { time: Number.MAX_SAFE_INTEGER, doc_id: Number.MAX_SAFE_INTEGER }

/** The postings table and expression that narrow candidates for a query. */
interface Postings {
  readonly table: 'docs_fts' | 'cjk_fts'
  readonly match: string
}

function postingsQuery(query: CompiledQuery): Postings | undefined {
  if (query.trigrams !== undefined) return { table: 'docs_fts', match: query.trigrams }
  return query.cjk === undefined ? undefined : { table: 'cjk_fts', match: query.cjk }
}

/** Matching texts of one Session gathered during a cross-Session search. */
interface SessionMatches {
  readonly session: SessionRow
  best: MatchRow
}

function better(left: MatchRow, right: MatchRow): boolean {
  return left.score > right.score || (left.score === right.score && left.time > right.time)
}

function rank(left: SessionMatches, right: SessionMatches): number {
  return right.best.score - left.best.score || right.best.time - left.best.time || left.session.session_key - right.session.session_key
}

/** Executes ranked reads; owns no transaction and never writes. */
export class SessionSearcher {
  private query: CompiledQuery | undefined
  private readonly weightByCode: readonly number[]

  constructor(private readonly db: DatabaseSync, private readonly config: SearcherConfig, private readonly folder: TextFolder) {
    const { title, prompt, response, thinking, toolCall, toolResult } = config.weights
    this.weightByCode = [title, prompt, response, thinking, toolCall, toolResult]
    // Verifies one stored text against the query bound for the running statement; -1 means no match.
    db.function('search_score', { deterministic: false }, (text, field) => this.score(text as string | Uint8Array, Number(field)))
  }

  /**
   * Search across Sessions, yielding newly ranked Sessions in batches.
   * @param spec - resolved request.
   * @param query - compiled query.
   * @param predicate - compiled Session predicate.
   * @returns a generator of hit batches whose return value says whether more Sessions match.
   */
  *sessions(
    spec: ResolvedSessionSearchQuery,
    query: CompiledQuery,
    predicate: CompiledSessionPredicate,
  ): Generator<SessionSearchSessionHit[], boolean> {
    const found = new Map<number, SessionMatches>()
    if (spec.searchTitle) {
      for (const row of this.bound(query, () => this.titleMatches(spec, predicate))) this.collect(found, row)
    }
    if (spec.eventFields.length === 0) return yield* this.ranked(found, query, spec.limit)
    const postings = postingsQuery(query)
    if (postings !== undefined) {
      // The newest `candidateLimit` candidates are ranked together. Older candidates are read only while no more
      // Sessions than the limit matched, so a rare match is found below many candidates that fail verification.
      let below = BELOW_EVERYTHING
      let verified = 0
      for (;;) {
        const size = Math.min(this.config.candidateLimit, this.config.candidateDepth - verified)
        const rows = this.bound(query, () => this.indexedMatches(spec, predicate, postings, below, size))
        for (const row of rows) this.collect(found, row)
        verified += size
        below = rows.below
        if (rows.exhausted || found.size > spec.limit || verified >= this.config.candidateDepth) break
      }
      return yield* this.ranked(found, query, spec.limit)
    }
    // Short terms outside CJK have no postings: scan stored text newest first and send each window's new Sessions.
    // Windows continue below the lowest doc scanned, so texts indexed during the stream never repeat a Session.
    // After the limit, scanning continues only to learn whether another Session matches.
    let below = BELOW_EVERYTHING
    const emitted = new Set<number>()
    for (let scanned = 0; scanned < this.config.candidateDepth; scanned += this.config.candidateWindow) {
      const size = Math.min(this.config.candidateWindow, this.config.candidateDepth - scanned)
      const rows = this.bound(query, () => this.scannedMatches(spec, predicate, below, size))
      below = rows.below
      for (const row of rows) {
        if (!emitted.has(row.session_key)) this.collect(found, row)
      }
      const fresh = [...found.values()].sort(rank)
      found.clear()
      const batch = fresh.slice(0, spec.limit - emitted.size)
      for (const entry of batch) emitted.add(entry.session.session_key)
      if (batch.length > 0) yield batch.map(entry => this.hit(entry, query))
      if (fresh.length > batch.length) return true
      if (rows.exhausted) return false
    }
    // The depth bound ended the scan before another Session matched; none is known beyond those sent.
    return false
  }

  /**
   * Read the header facts of one indexed Session.
   * @param sessionId - target Session.
   * @returns the Session row, or `undefined` when it is not indexed.
   */
  session(sessionId: SessionId): SessionRow | undefined {
    return readRow(this.db.prepare(`SELECT ${SESSION_COLUMNS} FROM sessions AS s WHERE s.session_id = ?`).get(sessionId), SESSION_ROW)
  }

  /**
   * Rank matches inside one Session.
   * @param spec - resolved single-Session request.
   * @param query - compiled query.
   * @param sessionKey - the Session's key.
   * @returns up to `limit + 1` ranked hits.
   */
  withinSession(spec: ResolvedWithinSearchQuery, query: CompiledQuery, sessionKey: number): SessionSearchMatch[] {
    const fields = [...spec.searchTitle ? [fieldCode('title')] : [], ...spec.eventFields.map(fieldCode)]
    const params: Array<string | number> = [sessionKey, JSON.stringify(fields)]
    const clauses = [...rangeClauses('d.seq', spec.seq, params), ...rangeClauses('d.time', spec.time, params)]
    const postings = postingsQuery(query)
    if (postings !== undefined) {
      clauses.push(`(d.field = 0 OR d.doc_id IN (SELECT rowid FROM ${postings.table} WHERE ${postings.table} MATCH ?))`)
      params.push(postings.match)
    }
    params.push(spec.limit + 1)
    const rows = this.bound(query, () => readRows(this.db.prepare(`WITH h AS MATERIALIZED (
        SELECT d.doc_id, d.seq, d.time, d.field, d.text, search_score(d.text, d.field) AS score
        FROM paths AS p CROSS JOIN docs AS d ON d.owner = p.owner AND d.seq < p.end_seq
        WHERE p.session_key = ? AND d.field IN (SELECT value FROM json_each(?))${where(clauses)}
          AND (d.field != 0 OR d.doc_id = (SELECT doc_id FROM titles WHERE session_key = p.session_key)))
      SELECT doc_id, seq, time, field, text, score FROM h WHERE score >= 0 ORDER BY score DESC, seq ASC LIMIT ?`).all(...params),
    { doc_id: 'int', seq: 'int', time: 'int', field: 'int', text: 'payload', score: 'real' }))
    return rows.map(row => ({
      seq: SessionSeq(row.seq),
      time: row.time,
      field: fieldOfCode(row.field) as SessionSearchField,
      ...buildExcerpt(decodeStoredText(row.text), query.terms, this.config.snippetChars, this.folder),
    }))
  }

  private score(text: string | Uint8Array, field: number): number {
    const match = matchText(decodeStoredText(text), (this.query as CompiledQuery).terms, this.folder)
    return match === undefined ? -1 : matchScore(match) * (this.weightByCode[field] as number)
  }

  /** Run one statement with the query bound for {@link score}. */
  private bound<T>(query: CompiledQuery, run: () => T): T {
    this.query = query
    try {
      return run()
    } finally {
      this.query = undefined
    }
  }

  private titleMatches(spec: ResolvedSessionSearchQuery, predicate: CompiledSessionPredicate): MatchRow[] {
    const params: Array<string | number> = [...predicate.params]
    const clauses = [...rangeClauses('d.time', spec.eventTime, params), ...rangeClauses('d.seq', spec.eventSeq, params)]
    return readRows(this.db.prepare(`WITH h AS MATERIALIZED (
        SELECT ${SESSION_COLUMNS}, d.doc_id, d.seq, d.time, d.field, search_score(d.text, d.field) AS score
        FROM titles AS t CROSS JOIN docs AS d ON d.doc_id = t.doc_id CROSS JOIN sessions AS s ON s.session_key = t.session_key
        WHERE ${predicate.sql}${where(clauses)})
      SELECT * FROM h WHERE score >= 0`).all(...params), MATCH_ROW)
  }

  /** Verify the next `size` candidates of a postings query below `below`, newest first. */
  private indexedMatches(
    spec: ResolvedSessionSearchQuery,
    predicate: CompiledSessionPredicate,
    postings: Postings,
    below: RecencyCursor,
    size: number,
  ): MatchRow[] & { exhausted: boolean; below: RecencyCursor } {
    const { table, match } = postings
    const window = readRows(this.db.prepare(`SELECT posting.rowid AS doc_id, ranked.time
      FROM ${table} AS posting CROSS JOIN docs AS ranked ON ranked.doc_id = posting.rowid
      WHERE ${table} MATCH ? AND (ranked.time, ranked.doc_id) < (?, ?)
      ORDER BY ranked.time DESC, ranked.doc_id DESC LIMIT ?`).all(match, below.time, below.doc_id, size),
    { doc_id: 'int', time: 'int' })
    return this.verifyWindow(spec, predicate, window, below, size)
  }

  /** Verify one newest-first window of texts and report where the next window starts. */
  private verifyWindow(
    spec: ResolvedSessionSearchQuery,
    predicate: CompiledSessionPredicate,
    window: ReadonlyArray<{ doc_id: number; time: number }>,
    below: RecencyCursor,
    size: number,
  ): MatchRow[] & { exhausted: boolean; below: RecencyCursor } {
    const last = window[window.length - 1]
    if (last === undefined) return Object.assign<MatchRow[], { exhausted: boolean; below: RecencyCursor }>([], { exhausted: true, below })
    const rows = this.verify(spec, predicate, window.map(row => row.doc_id))
    return Object.assign(rows, { exhausted: window.length < size, below: { time: last.time, doc_id: last.doc_id } })
  }

  /** Score the given texts against the bound query and join each match to the Sessions whose history holds it. */
  private verify(spec: ResolvedSessionSearchQuery, predicate: CompiledSessionPredicate, docIds: readonly number[]): MatchRow[] {
    const params: Array<string | number> = [JSON.stringify(docIds), JSON.stringify(spec.eventFields.map(fieldCode))]
    const clauses = [...rangeClauses('d.time', spec.eventTime, params), ...rangeClauses('d.seq', spec.eventSeq, params)]
    params.push(...predicate.params)
    return readRows(this.db.prepare(`WITH h AS MATERIALIZED (
        SELECT d.doc_id, d.owner, d.seq, d.time, d.field, search_score(d.text, d.field) AS score
        FROM (SELECT value AS doc_id FROM json_each(?)) AS w CROSS JOIN docs AS d ON d.doc_id = w.doc_id
        WHERE d.field IN (SELECT value FROM json_each(?))${where(clauses)})
      SELECT ${SESSION_COLUMNS}, h.doc_id, h.seq, h.time, h.field, h.score
      FROM h CROSS JOIN paths AS p ON p.owner = h.owner AND h.seq < p.end_seq
      CROSS JOIN sessions AS s ON s.session_key = p.session_key
      WHERE h.score >= 0 AND ${predicate.sql}`).all(...params), MATCH_ROW)
  }

  private scannedMatches(
    spec: ResolvedSessionSearchQuery,
    predicate: CompiledSessionPredicate,
    below: RecencyCursor,
    size: number,
  ): MatchRow[] & { exhausted: boolean; below: RecencyCursor } {
    const window = readRows(this.db.prepare(`SELECT doc_id, time FROM docs
      WHERE (time, doc_id) < (?, ?) ORDER BY time DESC, doc_id DESC LIMIT ?`).all(below.time, below.doc_id, size),
    { doc_id: 'int', time: 'int' })
    return this.verifyWindow(spec, predicate, window, below, size)
  }

  private collect(found: Map<number, SessionMatches>, row: MatchRow): void {
    // Title rows are collected first, at most one per Session, so a known Session only gains event rows.
    const entry = found.get(row.session_key)
    if (entry === undefined) found.set(row.session_key, { session: row, best: row })
    else if (better(row, entry.best)) entry.best = row
  }

  /** Send the best `limit` Sessions; the return value says whether another matching Session was found. */
  private *ranked(
    found: Map<number, SessionMatches>,
    query: CompiledQuery,
    limit: number,
  ): Generator<SessionSearchSessionHit[], boolean> {
    const ranked = [...found.values()].sort(rank)
    if (ranked.length > 0) yield ranked.slice(0, limit).map(entry => this.hit(entry, query))
    return ranked.length > limit
  }

  private hit(entry: SessionMatches, query: CompiledQuery): SessionSearchSessionHit {
    const { session, best } = entry
    const texts = readRows(this.db.prepare(`SELECT d.doc_id, d.text FROM docs AS d WHERE d.doc_id = ?
      UNION ALL SELECT d.doc_id, d.text FROM titles AS t JOIN docs AS d ON d.doc_id = t.doc_id WHERE t.session_key = ?`)
      .all(best.doc_id, session.session_key), { doc_id: 'int', text: 'payload' }).map(row => decodeStoredText(row.text))
    const bestText = texts[0] as string
    const title = texts[1]
    return {
      sessionId: SessionId(session.session_id),
      ...(title === undefined ? {} : { title }),
      ...(session.cwd === null ? {} : { cwd: session.cwd }),
      createdAt: session.created_at,
      ...(session.parent_session === null ? {} : { parentSession: SessionId(session.parent_session) }),
      match: {
        field: fieldOfCode(best.field) as SessionSearchField,
        seq: SessionSeq(best.seq),
        time: best.time,
        ...buildExcerpt(bestText, query.terms, this.config.snippetChars, this.folder),
      },
    }
  }
}
