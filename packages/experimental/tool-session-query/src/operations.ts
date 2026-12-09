/**
 * Tool operation orchestration over session-query service capabilities.
 *
 * @module @deepseek-ai/dsh-tool-session-query/operations
 */

import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionRecord } from '@deepseek-ai/dsh-session-query'
import {
  SessionSearchError,
  type SessionSearchField,
  type SessionSearchService,
  type SessionSearchSessionHit,
} from '@deepseek-ai/dsh-session-search'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { toolInput } from './input.ts'
import { presentation } from './presentation.ts'
import { serviceBoundary } from './service-boundary.ts'
import { workspaceAccess } from './workspace-access.ts'

type SessionSearchArgs = Parameters<typeof toolInput.buildSessionFilters>[0]

interface EventSearchArgs {
  session_id?: string
  query: string
  fields?: SessionSearchField[]
  seq_from?: number
  seq_to?: number
  time_from?: string
  time_to?: string
}

interface SessionTargetArgs {
  session_id?: string
}

interface EventTargetArgs extends SessionTargetArgs {
  seq: number
}

interface EventReadArgs extends EventTargetArgs {
  before?: number
  after?: number
}

interface SearchCollection<T> {
  readonly items: T[]
  readonly capped: boolean
  readonly complete: boolean
}

/** A time range the index can answer: stored times are non-negative, so a negative upper bound matches nothing. */
function storedTimeRange(range: { from?: number; to?: number } | undefined): { from?: number; to?: number } | null | undefined {
  if (range === undefined) return undefined
  if (range.to !== undefined && range.to < 0) return null
  return {
    ...range.from === undefined || range.from < 0 ? {} : { from: range.from },
    ...range.to === undefined ? {} : { to: range.to },
  }
}

function searchService(ctx: Context): SessionSearchService {
  const service = ctx.get('sessionSearch')
  if (service === undefined || !service.capabilities().enabled) {
    throw new SessionSearchError('session search is unavailable in this deployment', 'SESSION_SEARCH_DISABLED')
  }
  return service
}

/**
 * The requested fields this deployment indexes. A provider ignores unindexed fields, and a request for none but
 * unindexed fields would otherwise read as "no matches"; it fails here naming the fields the model can use.
 * @param ctx - tool context; an absent or disabled service leaves the request for the service boundary to report.
 * @param fields - fields the model asked for, or none for the provider's defaults.
 * @returns the indexed subset, or `undefined` for the provider's defaults.
 */
function indexedFields(ctx: Context, fields: readonly SessionSearchField[] | undefined): readonly SessionSearchField[] | undefined {
  const service = ctx.get('sessionSearch')
  if (fields === undefined || service === undefined || !service.capabilities().enabled) return fields
  const indexed = service.capabilities().indexedFields
  const kept = fields.filter(field => indexed.includes(field))
  if (kept.length > 0) return kept
  throw new HarnessError(
    `none of the requested fields is indexed in this deployment; indexed fields: ${indexed.join(', ')}`,
    'SESSION_SEARCH_INVALID_FILTER',
  )
}

async function executeSessionSearch(
  ctx: Context,
  args: SessionSearchArgs,
  exec: ToolRunContext,
  maxResults: number,
): Promise<string> {
  const caller = workspaceAccess.callerOf(exec, ctx)
  const cwd = caller.header.cwd
  if (cwd === undefined) {
    throw new HarnessError(
      'cross-session search is unavailable because the caller session has no workspace',
      'SESSION_QUERY_TOOL_UNAUTHORIZED',
    )
  }
  const query = toolInput.normalizeQuery(args.query)
  const sessionFilters = toolInput.buildSessionFilters(args)
  const fields = indexedFields(ctx, sessionFilters.fields)
  const eventFilters = toolInput.buildEventFilters({
    seqFrom: args.event_seq_from,
    seqTo: args.event_seq_to,
    timeFrom: args.event_time_from,
    timeTo: args.event_time_to,
  })
  let parentSessions: Array<SessionId | null> | undefined
  const requestedParentIds = toolInput.materializeParentSessionIds(args.parent_session_ids)
  if (requestedParentIds !== undefined || args.include_root_sessions === true) {
    const authorizedParentIds = requestedParentIds === undefined
      ? new Set<SessionId>()
      : await workspaceAccess.authorizeSessionIds(ctx, caller, requestedParentIds, exec.signal)
    parentSessions = requestedParentIds?.filter(id => authorizedParentIds.has(id)) ?? []
    if (args.include_root_sessions === true) parentSessions.push(null)
    if (parentSessions.length === 0) return presentation.formatEmptySessionSearch()
  }
  const createdAt = storedTimeRange(sessionFilters.createdAt)
  const eventTime = storedTimeRange(eventFilters.time)
  if (createdAt === null || eventTime === null) return presentation.formatEmptySessionSearch()
  const result = await serviceBoundary.call(ctx, exec.signal, 'session search', async () => {
    const service = searchService(ctx)
    return service.search({
      query,
      scope: { kind: 'workspace', paths: [cwd] },
      excludeSessionIds: [caller.id],
      limit: Math.min(maxResults, service.capabilities().maxLimit),
      ...sessionFilters.includeSessionIds === undefined ? {} : { includeSessionIds: sessionFilters.includeSessionIds },
      ...fields === undefined ? {} : { fields },
      ...parentSessions === undefined ? {} : { parentSessions },
      ...createdAt === undefined ? {} : { createdAt },
      ...eventTime === undefined ? {} : { eventTime },
      ...eventFilters.seq === undefined ? {} : { eventSeq: eventFilters.seq },
    }, { signal: exec.signal })
  })
  // The provider scoped the query to this workspace; recheck each hit before rendering it.
  const items = result.items.filter(hit => hit.sessionId !== caller.id && hit.cwd === cwd)
  const collected: SearchCollection<SessionSearchSessionHit> = { items, capped: result.hasMore, complete: result.complete }

  const ids = items.flatMap(hit => hit.parentSession === undefined ? [hit.sessionId] : [hit.sessionId, hit.parentSession])
  const authorized = await workspaceAccess.authorizeSessionIds(ctx, caller, ids, exec.signal)
  if (items.some(hit => !authorized.has(hit.sessionId))) throw serviceBoundary.unauthorizedTarget()
  return presentation.formatSessionSearch(collected, authorized)
}

async function executeEventSearch(
  ctx: Context,
  args: EventSearchArgs,
  exec: ToolRunContext,
  maxResults: number,
): Promise<string> {
  const caller = workspaceAccess.callerOf(exec, ctx)
  const sessionId = workspaceAccess.targetId(args, caller)
  await workspaceAccess.authorizeTarget(ctx, caller, sessionId, exec.signal)
  const query = toolInput.normalizeQuery(args.query)
  const fields = indexedFields(ctx, toolInput.searchFields(args.fields))
  const range = toolInput.sequenceRange(args.seq_from, args.seq_to)
  if (sessionId === caller.id) {
    const stepStartSeq = caller.boundary.lastStepStartSeq
    // `null` (no step started yet) caps the range to a degenerate `to` the
    // filter validation rejects — the loop never runs tools outside a step.
    range.to = Math.min(range.to ?? Number.MAX_SAFE_INTEGER, (stepStartSeq ?? 0) - 1)
  }
  const title = await workspaceAccess.readTitle(ctx, caller, sessionId, exec.signal)
  if (range.from !== undefined && range.to !== undefined && range.from > range.to) {
    return presentation.formatEventSearch(sessionId, title, { items: [], capped: false, complete: true })
  }
  const filters = toolInput.buildEventFilters({
    seqFrom: range.from,
    seqTo: range.to,
    timeFrom: args.time_from,
    timeTo: args.time_to,
  })
  const time = storedTimeRange(filters.time)
  if (time === null) return presentation.formatEventSearch(sessionId, title, { items: [], capped: false, complete: true })
  const result = await serviceBoundary.call(ctx, exec.signal, 'event search', async () => {
    const service = searchService(ctx)
    return service.searchSession({
      sessionId,
      query,
      limit: Math.min(maxResults, service.capabilities().maxLimit),
      ...fields === undefined ? {} : { fields },
      ...filters.seq === undefined ? {} : { seq: filters.seq },
      ...time === undefined ? {} : { time },
    }, { signal: exec.signal })
  })
  if (result.sessionId !== sessionId || (sessionId !== caller.id && result.cwd !== caller.header.cwd)) {
    throw serviceBoundary.unauthorizedTarget()
  }
  return presentation.formatEventSearch(sessionId, title, { items: [...result.items], capped: result.hasMore, complete: result.complete })
}
async function executeSessionTrace(
  ctx: Context,
  args: SessionTargetArgs,
  exec: ToolRunContext,
): Promise<string> {
  const caller = workspaceAccess.callerOf(exec, ctx)
  const sessionId = workspaceAccess.targetId(args, caller)
  await workspaceAccess.authorizeTarget(ctx, caller, sessionId, exec.signal)
  const trace = await serviceBoundary.call(ctx, exec.signal, 'session lineage trace', () =>
    ctx.sessionQuery.traceSession(sessionId, exec.signal))
  workspaceAccess.assertObservedTargetAuthorized(caller, sessionId, trace.target.header)

  const ancestors: SessionRecord[] = []
  let ancestorBoundary = false
  for (const ancestor of trace.ancestors) {
    if (!workspaceAccess.recordAuthorized(ancestor, caller)) {
      ancestorBoundary = true
      break
    }
    ancestors.push(ancestor)
  }
  if (ancestors.length === trace.ancestors.length && !trace.complete) ancestorBoundary = true
  const descendants = workspaceAccess.authorizeDescendants(trace.descendants, caller)
  const visibleIds = [
    trace.target.header.id,
    ...ancestors.map(record => record.header.id),
    ...workspaceAccess.descendantIds(descendants),
  ]
  const titles = await workspaceAccess.readTitles(ctx, caller, visibleIds, exec.signal)
  return presentation.formatSessionTrace(trace, ancestors, ancestorBoundary, descendants, titles)
}

async function executeEventTrace(
  ctx: Context,
  args: EventTargetArgs,
  exec: ToolRunContext,
): Promise<string> {
  toolInput.assertNonNegativeSafeInteger('seq', args.seq)
  const seq = SessionSeq(args.seq)
  const caller = workspaceAccess.callerOf(exec, ctx)
  const sessionId = workspaceAccess.targetId(args, caller)
  await workspaceAccess.authorizeTarget(ctx, caller, sessionId, exec.signal)
  const trace = await serviceBoundary.call(ctx, exec.signal, 'event trace', () =>
    ctx.sessionQuery.traceEvent({ sessionId, seq }, exec.signal))
  workspaceAccess.assertObservedTargetAuthorized(caller, sessionId, trace.session)
  const title = await workspaceAccess.readTitle(ctx, caller, sessionId, exec.signal)
  return presentation.formatEventTrace(sessionId, title, trace)
}

async function executeEventRead(
  ctx: Context,
  args: EventReadArgs,
  exec: ToolRunContext,
): Promise<string> {
  toolInput.assertNonNegativeSafeInteger('seq', args.seq)
  const seq = SessionSeq(args.seq)
  if (args.before !== undefined) toolInput.assertNonNegativeSafeInteger('before', args.before)
  if (args.after !== undefined) toolInput.assertNonNegativeSafeInteger('after', args.after)
  const caller = workspaceAccess.callerOf(exec, ctx)
  const sessionId = workspaceAccess.targetId(args, caller)
  await workspaceAccess.authorizeTarget(ctx, caller, sessionId, exec.signal)
  const window = await serviceBoundary.call(ctx, exec.signal, 'event read', () =>
    ctx.sessionQuery.readEvent({
      sessionId,
      seq,
      ...args.before === undefined ? {} : { before: args.before },
      ...args.after === undefined ? {} : { after: args.after },
    }, exec.signal))
  workspaceAccess.assertObservedTargetAuthorized(caller, sessionId, window.session)
  const title = await workspaceAccess.readTitle(ctx, caller, sessionId, exec.signal)
  return presentation.formatEventRead(sessionId, title, window)
}

/** Five model-facing session-query operation implementations; the two searches use `ctx.sessionSearch`. */
export const operations = {
  executeSessionSearch,
  executeEventSearch,
  executeSessionTrace,
  executeEventTrace,
  executeEventRead,
}
