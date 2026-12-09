/**
 * Checked reads of SQLite result rows. Both databases are files another
 * process may have written, so every column is checked before use.
 * @module @deepseek-ai/dsh-session-search-sqlite/rows
 */

import type { SQLOutputValue } from 'node:sqlite'
import { SessionSearchError } from '@deepseek-ai/dsh-session-search'

/** Column kinds: integers, nullable integers, reals, text, nullable text, and stored event payloads. */
export type ColumnKind = 'int' | 'int?' | 'real' | 'text' | 'text?' | 'payload'

/** The TypeScript value one column kind reads as. */
export type ColumnValue<K extends ColumnKind> =
  K extends 'int' | 'real' ? number
    : K extends 'int?' ? number | null
      : K extends 'text' ? string
        : K extends 'text?' ? string | null
          : string | Uint8Array

/** Named columns of one result row. */
export type RowShape = Readonly<Record<string, ColumnKind>>

/** The checked object one row shape reads as. */
export type RowOf<S extends RowShape> = { -readonly [K in keyof S]: ColumnValue<S[K]> }

function column(row: Record<string, SQLOutputValue>, key: string, kind: ColumnKind): ColumnValue<ColumnKind> {
  const value = row[key]
  switch (kind) {
    case 'int':
      if (typeof value === 'number' && Number.isSafeInteger(value)) return value
      break
    case 'int?':
      if (value === null || (typeof value === 'number' && Number.isSafeInteger(value))) return value
      break
    case 'real':
      if (typeof value === 'number' && Number.isFinite(value)) return value
      break
    case 'text':
      if (typeof value === 'string') return value
      break
    case 'text?':
      if (value === null || typeof value === 'string') return value
      break
    case 'payload':
      if (typeof value === 'string' || value instanceof Uint8Array) return value
      break
  }
  throw new SessionSearchError(`unexpected ${kind} column "${key}" in a session search row`, 'SESSION_SEARCH_INDEX_FAILED')
}

/**
 * Read one optional row.
 * @param row - result of `StatementSync.get`.
 * @param shape - expected columns.
 * @returns the checked row, or `undefined` when the statement returned none.
 * @throws {SessionSearchError} `SESSION_SEARCH_INDEX_FAILED` when a column is missing or mistyped.
 */
export function readRow<S extends RowShape>(row: Record<string, SQLOutputValue> | undefined, shape: S): RowOf<S> | undefined {
  if (row === undefined) return undefined
  const out: Record<string, ColumnValue<ColumnKind>> = {}
  for (const [key, kind] of Object.entries(shape)) out[key] = column(row, key, kind)
  return out as RowOf<S>
}

/**
 * Read one row that the statement always returns.
 * @param row - result of `StatementSync.get`.
 * @param shape - expected columns.
 * @returns the checked row.
 * @throws {SessionSearchError} `SESSION_SEARCH_INDEX_FAILED` when the row is absent or mistyped.
 */
export function readOne<S extends RowShape>(row: Record<string, SQLOutputValue> | undefined, shape: S): RowOf<S> {
  const checked = readRow(row, shape)
  if (checked === undefined) throw new SessionSearchError('a session search statement returned no row', 'SESSION_SEARCH_INDEX_FAILED')
  return checked
}

/**
 * Read every row of a statement result.
 * @param rows - result of `StatementSync.all`.
 * @param shape - expected columns.
 * @returns the checked rows in order.
 * @throws {SessionSearchError} `SESSION_SEARCH_INDEX_FAILED` when a column is missing or mistyped.
 */
export function readRows<S extends RowShape>(rows: Record<string, SQLOutputValue>[], shape: S): RowOf<S>[] {
  return rows.map(row => readOne(row, shape))
}

/** Columns of one stored event read for indexing. */
export const EVENT_ROW = {
  event_no: 'int', segment_id: 'int', seq: 'int', type: 'text', time: 'int', codec: 'int', data: 'payload',
} as const satisfies RowShape

/** Header facts of one indexed Session that search results report. */
export const SESSION_ROW = {
  session_key: 'int', session_id: 'text', cwd: 'text?', created_at: 'int', parent_session: 'text?',
} as const satisfies RowShape
