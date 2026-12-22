/**
 * Search index lifecycle: owner-only file creation, an application-id guard
 * against clobbering other databases, schema initialization, and the optional
 * read-only URI `ATTACH` of a SQLite Session store.
 * @module @deepseek-ai/dsh-session-search-sqlite/database
 */

import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import { mkdir, open, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { errorMessage } from '@deepseek-ai/dsh-error'
import { SessionSearchError } from '@deepseek-ai/dsh-session-search'
import { readOne, readRows } from './rows.ts'
import type { SearchSqlFiles } from './sql.ts'

/** Schema version of the disposable FTS5 search database; an index of another version is reset in place. */
const SESSION_SEARCH_SQLITE_SCHEMA_VERSION = 2

/** SQLite `application_id` (`DSHS`) protecting canonical databases from derived resets. */
export const SESSION_SEARCH_SQLITE_APPLICATION_ID = 0x44534853

/** SQLite `application_id` (`DSPC`) stamped by `@deepseek-ai/dsh-session-persistence-sqlite`. */
const PERSISTENCE_SQLITE_APPLICATION_ID = 0x44535043

/** Largest WAL or rollback journal SQLite keeps after a checkpoint or commit: 4 MiB. */
const INDEX_JOURNAL_LIMIT_BYTES = 4 * 1024 * 1024

/** WAL pages between automatic checkpoints: 256 pages of 16 KiB, so a checkpoint keeps the WAL near the journal limit. */
const INDEX_WAL_AUTOCHECKPOINT_PAGES = 256

/** Free pages below which the index keeps its free space for reuse: 256 pages, or 4 MiB. */
const RECLAIM_MIN_FREE_PAGES = 256

/** Share of the file that free pages must reach before the index returns them to the file system: one twentieth. */
const RECLAIM_MIN_FREE_SHARE = 20

/** Free pages one reclaim pass returns at most: 4 MiB, which takes about 16 ms, so a large deletion spreads over paced passes. */
const RECLAIM_PAGES_PER_PASS = 256

/** Supported SQLite journal modes for the derived search database. */
export type SearchJournalMode = 'wal' | 'delete' | 'truncate' | 'persist'

/** Tables of the schema, including the FTS5 shadow tables. */
const OWNED_TABLES = new Set([
  'search_meta',
  'sessions',
  'paths',
  'docs',
  'titles',
  'docs_fts',
  'docs_fts_data',
  'docs_fts_idx',
  'docs_fts_docsize',
  'docs_fts_config',
  'cjk_fts',
  'cjk_fts_data',
  'cjk_fts_idx',
  'cjk_fts_docsize',
  'cjk_fts_config',
  'pending_cold',
  'stored_sessions',
  'writers',
])

const REQUIRED_PERSISTENCE_TABLES = ['events', 'segment_paths', 'segments', 'sessions'] as const

async function createOwnerOnlyFile(path: string): Promise<void> {
  // Append mode creates a missing file with owner-only permissions and leaves an existing one unchanged.
  await (await open(path, 'a', 0o600)).close()
}

/**
 * Check whether the configured SQLite persistence database file currently exists.
 * @param persistencePath - resolved `sessions.sqlite` path.
 * @returns `true` when a regular file is reachable at the path.
 */
async function persistenceFileExists(persistencePath: string): Promise<boolean> {
  try {
    return (await stat(persistencePath)).isFile()
  } catch (_unreachable) {
    // A missing file or an unreadable path both mean the store cannot be attached now.
    return false
  }
}

function listUserTables(db: DatabaseSync, sql: SearchSqlFiles): string[] {
  return readRows(db.prepare(sql.text('db/tables')).all(), { name: 'text' }).map(row => row.name)
}

function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

/**
 * Open and validate the search index, then attach `persistencePath` read-only as `persist` when given.
 * @param indexPath - dedicated index file path or `:memory:`; configuration resolution keeps it apart from `persistencePath`.
 * @param journalMode - SQLite journal mode for the index.
 * @param sql - packaged SQL resource reader.
 * @param persistencePath - SQLite Session store to attach, if the source reads one.
 * @param busyTimeoutMs - milliseconds SQLite waits on a concurrent index lock before failing.
 * @returns initialized `DatabaseSync`, with `persist` attached read-only when `persistencePath` was given.
 */
export async function openSearchDatabase(
  indexPath: string,
  journalMode: SearchJournalMode,
  sql: SearchSqlFiles,
  persistencePath: string | undefined,
  busyTimeoutMs: number,
): Promise<DatabaseSync> {
  if (persistencePath !== undefined && !(await persistenceFileExists(persistencePath))) {
    throw new SessionSearchError(
      `SQLite session persistence database does not exist at "${persistencePath}"`,
      'SESSION_SEARCH_SOURCE_UNAVAILABLE',
    )
  }
  if (indexPath !== ':memory:') {
    await mkdir(dirname(indexPath), { recursive: true, mode: 0o700 })
    await createOwnerOnlyFile(indexPath)
  }
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(indexPath)
  try {
    // Incremental auto-vacuum applies to a new, empty index file; an existing file keeps the mode it was created with.
    db.exec(`PRAGMA page_size = 16384; PRAGMA auto_vacuum = INCREMENTAL; PRAGMA busy_timeout = ${busyTimeoutMs};`)
    transaction(db, () => {
      const appId = readOne(db.prepare('PRAGMA application_id').get(), { application_id: 'int' }).application_id
      const version = readOne(db.prepare('PRAGMA user_version').get(), { user_version: 'int' }).user_version
      const tables = listUserTables(db, sql)
      if (appId !== 0 && appId !== SESSION_SEARCH_SQLITE_APPLICATION_ID) {
        throw new SessionSearchError(
          `session-search index at "${indexPath}" belongs to another SQLite application`,
          'SESSION_SEARCH_INDEX_FAILED',
        )
      }
      if (appId === 0 && tables.length > 0) {
        throw new SessionSearchError(
          `session-search index at "${indexPath}" contains unrecognized non-empty tables`,
          'SESSION_SEARCH_INDEX_FAILED',
        )
      }
      if (appId === SESSION_SEARCH_SQLITE_APPLICATION_ID) {
        const unknown = tables.filter(name => !OWNED_TABLES.has(name))
        if (unknown.length > 0) {
          throw new SessionSearchError(
            `session-search index at "${indexPath}" contains foreign tables: ${unknown.join(', ')}`,
            'SESSION_SEARCH_INDEX_FAILED',
          )
        }
        if (version !== SESSION_SEARCH_SQLITE_SCHEMA_VERSION) {
          if (tables.includes('writers')) assertNoWriters(db, sql)
          resetDerivedTables(db, sql)
        }
      }
      if (appId !== SESSION_SEARCH_SQLITE_APPLICATION_ID || version !== SESSION_SEARCH_SQLITE_SCHEMA_VERSION) {
        db.exec(`PRAGMA application_id = ${SESSION_SEARCH_SQLITE_APPLICATION_ID}`)
        db.exec(sql.text('schema'))
        db.exec(`PRAGMA user_version = ${SESSION_SEARCH_SQLITE_SCHEMA_VERSION}`)
      }
    })
    db.exec(`PRAGMA journal_mode = ${journalMode.toUpperCase()}; PRAGMA synchronous = NORMAL;`)
    db.exec(`PRAGMA journal_size_limit = ${INDEX_JOURNAL_LIMIT_BYTES}; PRAGMA wal_autocheckpoint = ${INDEX_WAL_AUTOCHECKPOINT_PAGES};`)

    if (persistencePath !== undefined) {
      runStatement(db.prepare(sql.text('db/attach')), `${pathToFileURL(persistencePath).href}?mode=ro`)
      verifyAttachedPersistence(db, sql, persistencePath)
    }
    return db
  } catch (error: unknown) {
    db.close()
    if (error instanceof SessionSearchError) throw error
    throw new SessionSearchError(
      `failed to open SQLite session-search index: ${errorMessage(error)}`,
      'SESSION_SEARCH_INDEX_FAILED',
      { cause: error },
    )
  }
}

/**
 * Execute a write statement without converting SQLite's `last_insert_rowid()` to `number`: FTS5 tombstone
 * writes leave internal segment block ids above `Number.MAX_SAFE_INTEGER` on the connection.
 * @param statement - prepared SQLite statement.
 * @param params - bound input values.
 * @returns big-integer write counts and `lastInsertRowid`.
 */
export function runStatement(
  statement: StatementSync,
  ...params: SQLInputValue[]
): { changes: number | bigint; lastInsertRowid: number | bigint } {
  statement.setReadBigInts(true)
  return statement.run(...params)
}

/**
 * Run one write transaction on the derived index, rolling back when `body` throws.
 * @param db - open search database.
 * @param body - synchronous work inside the transaction.
 * @returns the value `body` returned after the commit.
 */
export function transaction<T>(db: DatabaseSync, body: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = body()
    db.exec('COMMIT')
    return result
  } catch (error: unknown) {
    db.exec('ROLLBACK')
    throw error
  }
}

/**
 * Return free pages to the file system after deletions, such as forgotten Sessions or a narrower field
 * configuration. The index keeps a small free list for reuse; once free pages reach both
 * {@link RECLAIM_MIN_FREE_PAGES} and one {@link RECLAIM_MIN_FREE_SHARE}th of the file, one call returns at most
 * {@link RECLAIM_PAGES_PER_PASS} of them, so a batch deletion is reclaimed in short paced passes instead of one
 * full rewrite. An index created before incremental auto-vacuum keeps its free pages for reuse.
 * Call it outside a transaction.
 * @param db - open search database.
 * @returns whether enough free pages remain for another pass.
 */
export function reclaimFreePages(db: DatabaseSync): boolean {
  if (!reclaimable(db)) return false
  db.exec(`PRAGMA incremental_vacuum(${RECLAIM_PAGES_PER_PASS})`)
  return reclaimable(db)
}

function reclaimable(db: DatabaseSync): boolean {
  // An index without incremental auto-vacuum cannot return pages; its free list stays for reuse.
  if (readOne(db.prepare('PRAGMA auto_vacuum').get(), { auto_vacuum: 'int' }).auto_vacuum !== 2) return false
  const free = readOne(db.prepare('PRAGMA freelist_count').get(), { freelist_count: 'int' }).freelist_count
  const pages = readOne(db.prepare('PRAGMA page_count').get(), { page_count: 'int' }).page_count
  return free >= RECLAIM_MIN_FREE_PAGES && free * RECLAIM_MIN_FREE_SHARE >= pages
}

/**
 * Drop and recreate every index table in place when the source or the
 * field-indexing options change.
 * @param db - open search database.
 * @param sql - packaged SQL resource reader.
 */
export function rebuildDerivedTables(db: DatabaseSync, sql: SearchSqlFiles): void {
  assertNoWriters(db, sql)
  resetDerivedTables(db, sql)
  db.exec(sql.text('schema'))
  db.exec(`PRAGMA user_version = ${SESSION_SEARCH_SQLITE_SCHEMA_VERSION}`)
}

function assertNoWriters(db: DatabaseSync, sql: SearchSqlFiles): void {
  if (readRows(db.prepare(sql.text('db/writer-pids')).all(), { pid: 'int' }).some(row => processRuns(row.pid))) {
    throw new SessionSearchError(
      'another provider is using this index with a different source or extraction configuration; stop it or select another indexPath',
      'SESSION_SEARCH_INDEX_FAILED',
    )
  }
}

function resetDerivedTables(db: DatabaseSync, sql: SearchSqlFiles): void {
  // Virtual tables first: dropping one removes its shadow tables.
  for (const name of ['docs_fts', 'cjk_fts']) db.exec(`DROP TABLE IF EXISTS ${name}`)
  for (const name of listUserTables(db, sql)) {
    db.exec(`DROP TABLE IF EXISTS ${quoteIdentifier(name)}`)
  }
}

/**
 * Check whether a recorded index writer still runs on this host.
 * @param pid - process id recorded when the writer opened the index.
 * @returns whether the process exists.
 */
export function processRuns(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error: unknown) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function verifyAttachedPersistence(db: DatabaseSync, sql: SearchSqlFiles, sourcePath: string): void {
  const sourceAppId = readOne(db.prepare('PRAGMA persist.application_id').get(), { application_id: 'int' }).application_id
  if (sourceAppId !== PERSISTENCE_SQLITE_APPLICATION_ID) {
    throw new SessionSearchError(
      `attached database at "${sourcePath}" is not a SQLite session persistence store`,
      'SESSION_SEARCH_SOURCE_UNAVAILABLE',
    )
  }
  const present = new Set(readRows(db.prepare(sql.text('db/persistence-tables')).all(), { name: 'text' }).map(row => row.name))
  for (const required of REQUIRED_PERSISTENCE_TABLES) {
    if (!present.has(required)) {
      throw new SessionSearchError(
        `attached SQLite session store at "${sourcePath}" is missing table "${required}"`,
        'SESSION_SEARCH_SOURCE_UNAVAILABLE',
      )
    }
  }
}
