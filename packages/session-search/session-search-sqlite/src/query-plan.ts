/**
 * Request validation and SQL WHERE compilation for the SQLite FTS5 session search provider.
 * @module @deepseek-ai/dsh-session-search-sqlite/query-plan
 */

import {
  SessionSearchError,
  type SessionSearchField,
  type SessionSearchNumberRange,
  type SessionSearchQuery,
  type SessionSearchWithinQuery,
} from '@deepseek-ai/dsh-session-search'
import type { SessionId, SessionOrigin } from '@deepseek-ai/dsh-session'

/** Resolved configuration limits and field sets consumed during query planning. */
export interface SearchQueryPlanConfig {
  readonly indexedFields: readonly SessionSearchField[]
  readonly defaultFields: readonly SessionSearchField[]
  readonly defaultLimit: number
  readonly maxLimit: number
}

/** Validated cross-session or workspace search specification. */
export interface ResolvedSessionSearchQuery {
  readonly query: string
  readonly workspacePaths: readonly string[] | undefined
  readonly requireCwd: boolean
  readonly searchTitle: boolean
  readonly eventFields: readonly Exclude<SessionSearchField, 'title'>[]
  readonly includeSessionIds: readonly SessionId[] | undefined
  readonly excludeSessionIds: readonly SessionId[] | undefined
  readonly origins: readonly (SessionOrigin | null)[] | undefined
  readonly parentSessions: readonly (SessionId | null)[] | undefined
  readonly createdAt: SessionSearchNumberRange | undefined
  readonly eventTime: SessionSearchNumberRange | undefined
  readonly eventSeq: SessionSearchNumberRange | undefined
  readonly limit: number
}

/** Validated single-session search specification. */
export interface ResolvedWithinSearchQuery {
  readonly sessionId: SessionId
  readonly query: string
  readonly searchTitle: boolean
  readonly eventFields: readonly Exclude<SessionSearchField, 'title'>[]
  readonly seq: SessionSearchNumberRange | undefined
  readonly time: SessionSearchNumberRange | undefined
  readonly limit: number
}

/** Parameterized SQL predicate fragment over the index's `sessions AS s`. */
export interface CompiledSessionPredicate {
  readonly sql: string
  readonly params: readonly (string | number)[]
  readonly impossible: boolean
}

function resolveLimit(limit: number | undefined, config: SearchQueryPlanConfig): number {
  const resolved = limit ?? config.defaultLimit
  if (!Number.isSafeInteger(resolved) || resolved < 1 || resolved > config.maxLimit) {
    throw new SessionSearchError(
      `session-search limit must be an integer between 1 and ${config.maxLimit}`,
      'SESSION_SEARCH_INVALID_LIMIT',
    )
  }
  return resolved
}

function resolveRange(
  label: string,
  range: { readonly from?: number; readonly to?: number } | undefined,
): SessionSearchNumberRange | undefined {
  if (range === undefined) return undefined
  const { from, to } = range
  if (from !== undefined && (!Number.isSafeInteger(from) || from < 0)) {
    throw new SessionSearchError(`${label}.from must be a non-negative safe integer`, 'SESSION_SEARCH_INVALID_FILTER')
  }
  if (to !== undefined && (!Number.isSafeInteger(to) || to < 0)) {
    throw new SessionSearchError(`${label}.to must be a non-negative safe integer`, 'SESSION_SEARCH_INVALID_FILTER')
  }
  return {
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
  }
}

function resolveFields(
  requested: readonly SessionSearchField[] | undefined,
  config: SearchQueryPlanConfig,
): { searchTitle: boolean; eventFields: Exclude<SessionSearchField, 'title'>[] } {
  const source = requested ?? config.defaultFields
  if (requested !== undefined && requested.length === 0) {
    throw new SessionSearchError('session-search fields must not be empty', 'SESSION_SEARCH_INVALID_FILTER')
  }
  const indexed = new Set(config.indexedFields)
  const active = [...new Set(source)].filter(field => indexed.has(field))
  const searchTitle = active.includes('title')
  const eventFields = active.filter((field): field is Exclude<SessionSearchField, 'title'> => field !== 'title')
  return { searchTitle, eventFields }
}

function validateQueryText(query: string): string {
  if (typeof query !== 'string') {
    throw new SessionSearchError('session-search query must be a string', 'SESSION_SEARCH_INVALID_QUERY')
  }
  if (query.includes('\0')) {
    throw new SessionSearchError('session-search query must not contain NUL', 'SESSION_SEARCH_INVALID_QUERY')
  }
  const trimmed = query.trim()
  if (trimmed === '') {
    throw new SessionSearchError('session-search query must contain non-whitespace text', 'SESSION_SEARCH_INVALID_QUERY')
  }
  return trimmed
}

/**
 * Validate and normalize a cross-session or workspace search query.
 * @param request - caller search query.
 * @param config - active indexed fields, default fields, and result limits.
 * @returns resolved query specification.
 */
export function resolveSessionSearchQuery(
  request: SessionSearchQuery,
  config: SearchQueryPlanConfig,
): ResolvedSessionSearchQuery {
  const query = validateQueryText(request.query)
  const limit = resolveLimit(request.limit, config)
  const { searchTitle, eventFields } = resolveFields(request.fields, config)
  let workspacePaths: readonly string[] | undefined
  if (request.scope?.kind === 'workspace') {
    workspacePaths = [...new Set(request.scope.paths)]
  }
  return {
    query,
    workspacePaths,
    requireCwd: request.requireCwd === true,
    searchTitle,
    eventFields,
    includeSessionIds: request.includeSessionIds === undefined ? undefined : [...new Set(request.includeSessionIds)],
    excludeSessionIds: request.excludeSessionIds === undefined ? undefined : [...new Set(request.excludeSessionIds)],
    origins: request.origins === undefined ? undefined : [...new Set(request.origins)],
    parentSessions: request.parentSessions === undefined ? undefined : [...new Set(request.parentSessions)],
    createdAt: resolveRange('createdAt', request.createdAt),
    eventTime: resolveRange('eventTime', request.eventTime),
    eventSeq: resolveRange('eventSeq', request.eventSeq),
    limit,
  }
}

/**
 * Validate and normalize a single-session search query.
 * @param request - caller single-session search query.
 * @param config - active indexed fields, default fields, and result limits.
 * @returns resolved single-session query specification.
 */
export function resolveWithinSearchQuery(
  request: SessionSearchWithinQuery,
  config: SearchQueryPlanConfig,
): ResolvedWithinSearchQuery {
  if (typeof request.sessionId !== 'string' || request.sessionId.trim() === '') {
    throw new SessionSearchError('session-search sessionId must be a non-empty string', 'SESSION_SEARCH_INVALID_FILTER')
  }
  const query = validateQueryText(request.query)
  const limit = resolveLimit(request.limit, config)
  const { searchTitle, eventFields } = resolveFields(request.fields, config)
  return {
    sessionId: request.sessionId,
    query,
    searchTitle,
    eventFields,
    seq: resolveRange('seq', request.seq),
    time: resolveRange('time', request.time),
    limit,
  }
}

/**
 * Compile session-level SQL predicates over the index's `sessions AS s`, using `json_each(?)`
 * for arbitrary-size ID/path lists so large archive sets never exceed SQLite's variable limit.
 * @param spec - resolved cross-session query.
 * @returns SQL predicate fragment and ordered bind values.
 */
export function compileSessionPredicate(spec: ResolvedSessionSearchQuery): CompiledSessionPredicate {
  if (!spec.searchTitle && spec.eventFields.length === 0) {
    return { sql: '0', params: [], impossible: true }
  }
  if (spec.workspacePaths !== undefined && spec.workspacePaths.length === 0) {
    return { sql: '0', params: [], impossible: true }
  }
  if (spec.includeSessionIds !== undefined && spec.includeSessionIds.length === 0) {
    return { sql: '0', params: [], impossible: true }
  }
  if (spec.origins !== undefined && spec.origins.length === 0) {
    return { sql: '0', params: [], impossible: true }
  }
  if (spec.parentSessions !== undefined && spec.parentSessions.length === 0) {
    return { sql: '0', params: [], impossible: true }
  }
  if (spec.createdAt?.from !== undefined && spec.createdAt.to !== undefined && spec.createdAt.from > spec.createdAt.to) {
    return { sql: '0', params: [], impossible: true }
  }

  const clauses: string[] = []
  const params: Array<string | number> = []

  if (spec.workspacePaths !== undefined) {
    clauses.push('s.cwd IN (SELECT value FROM json_each(?))')
    params.push(JSON.stringify(spec.workspacePaths))
  }
  if (spec.requireCwd) clauses.push('s.cwd IS NOT NULL')
  if (spec.includeSessionIds !== undefined) {
    clauses.push('s.session_id IN (SELECT value FROM json_each(?))')
    params.push(JSON.stringify(spec.includeSessionIds))
  }
  if (spec.excludeSessionIds !== undefined && spec.excludeSessionIds.length > 0) {
    clauses.push('s.session_id NOT IN (SELECT value FROM json_each(?))')
    params.push(JSON.stringify(spec.excludeSessionIds))
  }
  if (spec.origins !== undefined) {
    addNullableJsonList(clauses, params, 's.origin', spec.origins)
  }
  if (spec.parentSessions !== undefined) {
    addNullableJsonList(clauses, params, 's.parent_session', spec.parentSessions)
  }
  if (spec.createdAt?.from !== undefined) {
    clauses.push('s.created_at >= ?')
    params.push(spec.createdAt.from)
  }
  if (spec.createdAt?.to !== undefined) {
    clauses.push('s.created_at <= ?')
    params.push(spec.createdAt.to)
  }
  return { sql: clauses.length === 0 ? '1' : clauses.join(' AND '), params, impossible: false }
}

function addNullableJsonList(
  clauses: string[],
  params: Array<string | number>,
  column: string,
  values: readonly (string | null)[],
): void {
  const nonNull = values.filter((v): v is string => v !== null)
  const parts: string[] = []
  if (nonNull.length > 0) {
    parts.push(`${column} IN (SELECT value FROM json_each(?))`)
    params.push(JSON.stringify(nonNull))
  }
  if (values.includes(null)) parts.push(`${column} IS NULL`)
  clauses.push(`(${parts.join(' OR ')})`)
}
