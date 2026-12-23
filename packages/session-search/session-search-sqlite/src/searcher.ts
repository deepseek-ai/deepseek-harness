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
import { SESSION_ROW, readOne, readRow, readRows, type RowOf } from './rows.ts'
import type { SearchSqlFiles } from './sql.ts'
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
  content?: MatchRow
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

  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: SearchSqlFiles,
    private readonly config: SearcherConfig,
    private readonly folder: TextFolder,
  ) {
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
   * @param preferContent - show a verified body match even when the title ranks higher.
   * @returns a generator of hit batches whose return value says whether more Sessions match.
   */
  *sessions(
    spec: ResolvedSessionSearchQuery,
    query: CompiledQuery,
    predicate: CompiledSessionPredicate,
    preferContent = false,
  ): Generator<SessionSearchSessionHit[], boolean> {
    const found = new Map<number, SessionMatches>()
    if (spec.searchTitle) {
      for (const row of this.bound(query, () => this.titleMatches(spec, predicate))) this.collect(found, row)
    }
    if (spec.eventFields.length === 0) return yield* this.ranked(found, query, spec.limit)
    const postings = postingsQuery(query)
    if (postings !== undefined) {
      // Traverse the ordered posting list once, not once per verification window.
      const { candidateLimit, candidateDepth } = this.config
      const sql = this.sql.text('search/postings').replaceAll('{{table}}', postings.table)
      const candidates = this.db.prepare(sql).iterate(postings.match, candidateDepth)
      const batch: number[] = []
      const verify = (): void => {
        const rows = this.bound(query, () => this.verify(spec, predicate, batch))
        for (const row of rows) this.collect(found, row, preferContent)
        batch.length = 0
      }
      for (const candidate of candidates) {
        batch.push(readOne(candidate, { doc_id: 'int' }).doc_id)
        if (batch.length < candidateLimit) continue
        verify()
        if (found.size > spec.limit) break
      }
      if (batch.length > 0) verify()
      return yield* this.ranked(found, query, spec.limit)
    }
    // Short terms outside CJK have no postings: scan stored text newest first and send each window's new Sessions.
    // Windows continue below the lowest doc scanned, so texts indexed during the stream never repeat a Session.
    // After the limit, scanning continues only to learn whether another Session matches.
    let below = BELOW_EVERYTHING
    const emitted = new Set<number>()
    for (let scanned = 0; scanned < this.config.candidateDepth; scanned += this.config.candidateWindow) {
      const size = Math.min(this.config.candidateWindow, this.config.candidateDepth - scanned)
      const window = this.bound(query, () => this.scannedMatches(spec, predicate, below, size))
      below = window.below
      for (const row of window.rows) {
        if (!emitted.has(row.session_key)) this.collect(found, row, preferContent)
      }
      const fresh = [...found.values()].sort(rank)
      found.clear()
      const batch = fresh.slice(0, spec.limit - emitted.size)
      for (const entry of batch) emitted.add(entry.session.session_key)
      if (batch.length > 0) yield batch.map(entry => this.hit(entry, query))
      if (fresh.length > batch.length) return true
      if (window.exhausted) return false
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
    return readRow(this.sql.prepare(this.db, 'search/header').get(sessionId), SESSION_ROW)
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
      clauses.push(this.sql.text('search/within-postings').replaceAll('{{table}}', postings.table).trim())
      params.push(postings.match)
    }
    params.push(spec.limit + 1)
    const sql = this.sql.text('search/within').replace('/*ranges*/', where(clauses))
    const rows = this.bound(query, () => readRows(this.db.prepare(sql).all(...params),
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
    const sql = this.sql.text('search/titles')
      .replace('/*ranges*/', where(clauses))
      .replace('/*sessions*/', predicate.sql)
    return readRows(this.db.prepare(sql).all(...params), MATCH_ROW)
  }

  /** Score the given texts against the bound query and join each match to the Sessions whose history holds it. */
  private verify(spec: ResolvedSessionSearchQuery, predicate: CompiledSessionPredicate, docIds: readonly number[]): MatchRow[] {
    const params: Array<string | number> = [JSON.stringify(docIds), JSON.stringify(spec.eventFields.map(fieldCode))]
    const clauses = [...rangeClauses('d.time', spec.eventTime, params), ...rangeClauses('d.seq', spec.eventSeq, params)]
    params.push(...predicate.params)
    const sql = this.sql.text('search/verify')
      .replace('/*ranges*/', where(clauses))
      .replace('/*sessions*/', predicate.sql)
    return readRows(this.db.prepare(sql).all(...params), MATCH_ROW)
  }

  private scannedMatches(
    spec: ResolvedSessionSearchQuery,
    predicate: CompiledSessionPredicate,
    below: RecencyCursor,
    size: number,
  ): { rows: MatchRow[]; exhausted: boolean; below: RecencyCursor } {
    const window = readRows(this.sql.prepare(this.db, 'search/recent').all(below.time, below.doc_id, size),
      { doc_id: 'int', time: 'int' })
    const last = window.at(-1)
    const rows = last ? this.verify(spec, predicate, window.map(row => row.doc_id)) : []
    return { rows, exhausted: window.length < size, below: last ?? below }
  }

  private collect(found: Map<number, SessionMatches>, row: MatchRow, content = false): void {
    // Title rows are collected first, at most one per Session, so a known Session only gains event rows.
    const entry = found.get(row.session_key)
    if (entry === undefined) found.set(row.session_key, { session: row, best: row })
    else {
      if (better(row, entry.best)) entry.best = row
      if (content && entry.best.field === 0 && (entry.content === undefined || better(row, entry.content))) entry.content = row
    }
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
    const { session } = entry
    const best = entry.best.field === 0 ? entry.content ?? entry.best : entry.best
    const texts = readRows(this.sql.prepare(this.db, 'search/excerpt')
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
