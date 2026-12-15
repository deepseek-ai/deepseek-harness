/**
 * Reader for packaged SQL resources under `resources/sql/`.
 * @module @deepseek-ai/dsh-session-search-sqlite/sql
 */

import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** Packaged SQL resource names without `.sql` suffix. */
export const SEARCH_SQL_FILES = [
  'backfill-events',
  'forward-events',
  'new-sessions',
  'restored-events',
  'schema',
  'attached/absent-sessions',
  'attached/any-archived',
  'attached/forget-archive',
  'attached/has-archives',
  'attached/latest-event',
  'attached/mark-archived',
  'attached/owner-in-use',
  'attached/pending',
  'attached/restored',
  'attached/segment-paths',
  'attached/session',
  'attached/session-archived',
  'db/add-writer',
  'db/attach',
  'db/persistence-tables',
  'db/read-cursor',
  'db/read-meta',
  'db/remove-writer',
  'db/tables',
  'db/write-cursor',
  'db/write-meta',
  'db/writer-pid',
  'db/writer-pids',
  'index/add-bigrams',
  'index/add-doc',
  'index/add-session',
  'index/add-trigrams',
  'index/affected-sessions',
  'index/delete-bigrams',
  'index/delete-docs',
  'index/delete-paths',
  'index/delete-title',
  'index/delete-trigrams',
  'index/has-event',
  'index/inherited-docs',
  'index/latest-title',
  'index/owner-in-use',
  'index/remove-session-row',
  'index/removed-docs',
  'index/session-key',
  'index/session-paths',
  'index/sharing-sessions',
  'index/update-titles',
  'index/write-path',
  'index/write-title',
  'persistence/indexed-sessions',
  'persistence/record-live',
  'persistence/record-revision',
  'persistence/session-state',
  'search/excerpt',
  'search/header',
  'search/postings',
  'search/recent',
  'search/titles',
  'search/verify',
  'search/within',
  'search/within-postings',
  'session-events',
] as const

/** Closed union of packaged SQL resource names. */
export type SearchSqlFile = typeof SEARCH_SQL_FILES[number]

/** Lazy per-instance SQL file cache. */
export class SearchSqlFiles {
  private readonly cache = new Map<SearchSqlFile, string>()
  private readonly statements = new WeakMap<DatabaseSync, Map<SearchSqlFile, StatementSync>>()

  /**
   * Prepare a fixed statement once per connection. Templates with variable filters use text() instead.
   * @param db - owning connection.
   * @param name - packaged SQL file.
   * @returns reusable statement bound to this connection.
   */
  prepare(db: DatabaseSync, name: SearchSqlFile): StatementSync {
    let entries = this.statements.get(db)
    if (!entries) {
      entries = new Map()
      this.statements.set(db, entries)
    }
    let statement = entries.get(name)
    if (!statement) {
      statement = db.prepare(this.text(name))
      entries.set(name, statement)
    }
    return statement
  }

  /**
   * Read one packaged SQL script on first request and cache its text.
   * @param name - packaged SQL resource identifier.
   * @returns SQL text.
   */
  text(name: SearchSqlFile): string {
    const existing = this.cache.get(name)
    if (existing !== undefined) return existing
    const path = fileURLToPath(new URL(`../resources/sql/${name}.sql`, import.meta.url))
    const loaded = readFileSync(path, 'utf8')
    this.cache.set(name, loaded)
    return loaded
  }
}
