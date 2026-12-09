/**
 * Reader for packaged SQL resources under `resources/sql/`.
 * @module @deepseek-ai/dsh-session-search-sqlite/sql
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** Packaged SQL resource names without `.sql` suffix. */
const SEARCH_SQL_FILES = [
  'backfill-events',
  'forward-events',
  'new-sessions',
  'restored-events',
  'schema',
  'session-events',
] as const

/** Closed union of packaged SQL resource names. */
export type SearchSqlFile = typeof SEARCH_SQL_FILES[number]

/** Lazy per-instance SQL file cache. */
export class SearchSqlFiles {
  private readonly cache = new Map<SearchSqlFile, string>()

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
