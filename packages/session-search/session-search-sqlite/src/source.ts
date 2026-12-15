/**
 * What a provider reads Sessions from, and the index bookkeeping both sources share.
 * @module @deepseek-ai/dsh-session-search-sqlite/source
 */

import type { SearchSqlFiles } from './sql.ts'
import type { DatabaseSync } from 'node:sqlite'
import type { SessionSearchStreamFrame } from '@deepseek-ai/dsh-session-search'
import { runStatement } from './database.ts'
import { readOne, readRow } from './rows.ts'

/** What an update of the index left outstanding. */
export interface IndexProgress {
  /** Whether nothing more can be indexed now; background indexing stops until a later query updates again. */
  readonly idle: boolean
  /**
   * Whether the index covers the whole stored history of every stored Session. Stored history the source cannot read
   * yet, such as archived events waiting to be restored, leaves it `false` even when the source is idle.
   */
  readonly complete: boolean
  /** Settled updates may still have unavailable history. */
  readonly progress?: Extract<SessionSearchStreamFrame, { type: 'done' }>['progress']
}

/**
 * Producer of index contents. The service runs one `update` at a time; `ensure` may run while an
 * update waits between its writes, so each write commits whole and never repeats an indexed event.
 */
export interface IndexSource {
  /** Identity of the data the index describes; a different value rebuilds the index. */
  tag(): string
  /**
   * Report whether progress recorded by an earlier run no longer fits the data.
   * @param eventCursor - the last stored event the index recorded reading, `0` when none.
   * @returns `true` to rebuild the index.
   */
  outdated(eventCursor: number): boolean
  /**
   * Index one bounded slice of the outstanding work, newest Sessions first, so a
   * query that runs before the build finishes still finds recent text.
   * @param stopped - reports that the provider closed or replaced the index, so work ends before its next write.
   * @param activeSearch - whether a caller is actively searching right now, allowing opportunistic out-of-band discovery.
   * @returns what remains outstanding; a stopped update reports neither idle nor complete.
   */
  update(stopped: () => boolean, activeSearch?: boolean): Promise<IndexProgress>
  /**
   * Index the events of one Session that a single-Session query names and the index lacks, such as
   * events the background build has not reached yet, so the query can read its whole history.
   * @param sessionId - the Session to index.
   * @returns whether the index now holds the Session's whole stored history; `false`
   *   while some of its events cannot be read yet.
   */
  ensure(sessionId: string): Promise<boolean>
  /** Release listeners and other resources. */
  close(): void
}

const META_ROW = { source_tag: 'text', options_key: 'text', event: 'int' } as const

/**
 * Read the index's recorded source identity, options, and progress.
 * @param db - open index.
 * @param sql - packaged index statements.
 * @returns the recorded state, or `undefined` for a new index.
 */
export function readMeta(db: DatabaseSync, sql: SearchSqlFiles): { sourceTag: string; optionsKey: string; event: number } | undefined {
  const row = readRow(sql.prepare(db, 'db/read-meta').get(), META_ROW)
  return row === undefined ? undefined : { sourceTag: row.source_tag, optionsKey: row.options_key, event: row.event }
}

/**
 * Read one recorded progress value inside the caller's transaction.
 * @param db - open index.
 * @param sql - packaged index statements.
 * @param name - cursor name.
 * @returns the value, `0` when absent.
 */
export function readCursor(db: DatabaseSync, sql: SearchSqlFiles, name: string): number {
  return readOne(sql.prepare(db, 'db/read-cursor')
    .get(name), { value: 'int' }).value
}

/**
 * Record one progress value inside the caller's transaction.
 * @param db - open index.
 * @param sql - packaged index statements.
 * @param name - cursor name.
 * @param value - new value.
 */
export function writeCursor(db: DatabaseSync, sql: SearchSqlFiles, name: string, value: number): void {
  runStatement(sql.prepare(db, 'db/write-cursor'), `$.${name}`, value)
}
