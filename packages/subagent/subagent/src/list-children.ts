/**
 * Direct-child and recursive descendant discovery from parent-owned catalogs.
 * Listing treats the stored catalog, including an empty one, as the parent's complete membership.
 * @module @deepseek-ai/dsh-subagent
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ProjectionSnapshot } from '@deepseek-ai/dsh-session-projection'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SubagentListEntry } from './control-types.ts'
import { SubagentError } from './error.ts'
import { isAgentName, joinAgentPath } from './names.ts'
import type { SubagentCatalogEntry } from './projection-types.ts'

export type { SubagentListEntry } from './control-types.ts'

/** One catalog descendant with its direct parent and edge distance from the requested root. */
export type SubagentDescendantListEntry = SubagentListEntry & {
  /** Parent whose catalog contains this child. */
  readonly parentId: SessionId
  /** Edge distance from the requested root; direct children are `1`. */
  readonly depth: number
  /** Slash-separated names from the requested root; absent when this child or an ancestor below the root has no name. */
  readonly path?: string
}

/**
 * Read the parent's live or cached catalog, observing the Session on a miss.
 * @param ctx - context carrying the Session store, projections, and optional persistence and query services.
 * @param parentSessionId - parent whose direct children are requested.
 * @param signal - cancellation for stored reads.
 * @returns direct-child rows in parent catalog event order.
 * @throws {@link SubagentError} when query or catalog projection is unavailable.
 */
export async function listChildren(
  ctx: Context,
  parentSessionId: SessionId,
  signal?: AbortSignal,
): Promise<SubagentCatalogEntry[]> {
  const options = signal === undefined ? {} : { signal }
  // An unreadable projection falls back to the observation's normal Session diagnostics.
  const projected = await catalogProjection(ctx, parentSessionId, options).catch(() => undefined)
  if (!signal?.aborted && projected?.values.subagentCatalog !== undefined && !('error' in projected)) {
    return projected.values.subagentCatalog
  }
  const query = ctx.get('sessionQuery')
  if (query === undefined) {
    throw new SubagentError(
      'listing subagents requires the sessionQuery service (load @deepseek-ai/dsh-session-query)',
      'SUBAGENT_CONTROL_QUERY_UNAVAILABLE',
    )
  }
  using parent = await query.observeSession(parentSessionId, options)
  const entries = parent.projections?.values.subagentCatalog
  if (entries === undefined) {
    throw new SubagentError(
      'listing subagents requires the registered subagentCatalog projection',
      'SUBAGENT_CONTROL_PROJECTIONS_UNAVAILABLE',
    )
  }
  return entries
}

/** Read only the catalog key. A Session attached during the header lookup takes precedence. */
async function catalogProjection(ctx: Context, id: SessionId, options: { signal?: AbortSignal }): Promise<ProjectionSnapshot | undefined> {
  const sessions = ctx.get('sessions')
  let live = sessions?.get(id)
  const stored = live === undefined ? await ctx.get('sessionPersistence')?.stat(id, options) : undefined
  live ??= sessions?.get(id)
  if (live !== undefined) return ctx.sessionProjections.getProjections(live, ['subagentCatalog'])
  if (stored?.header.id === id) return ctx.sessionProjections.getProjectionsFromCache(stored.header, ['subagentCatalog'])
  return undefined
}

/**
 * Walk reachable parent catalogs in stable pre-order without loading Agents.
 * @see SubagentRuntime.listDescendants for failure and cancellation semantics.
 * @param ctx - context carrying the Session store and query service.
 * @param rootSessionId - parent whose catalog starts the traversal.
 * @param signal - cancellation checked around each catalog read.
 * @returns children and branch diagnostics with catalog parent and depth.
 */
export async function listDescendants(
  ctx: Context,
  rootSessionId: SessionId,
  signal?: AbortSignal,
): Promise<SubagentDescendantListEntry[]> {
  const sessions = ctx.get('sessions')
  if (sessions === undefined) {
    throw new SubagentError(
      'listing subagents requires the session store (load @deepseek-ai/dsh-session-store)',
      'SUBAGENT_CONTROL_SESSION_STORE_UNAVAILABLE',
    )
  }
  const readChildren = async (id: SessionId): Promise<SubagentCatalogEntry[]> => {
    assertListingNotCancelled(signal)
    let children: SubagentCatalogEntry[]
    try {
      children = await listChildren(ctx, id, signal)
    } catch (error) {
      assertListingNotCancelled(signal)
      throw error
    }
    assertListingNotCancelled(signal)
    return children
  }
  type Position = { entry: SubagentCatalogEntry; parentId: SessionId; depth: number; parentPath: string | undefined }
  const stack: Position[] = (await readChildren(rootSessionId))
    .map(entry => ({ entry, parentId: rootSessionId, depth: 1, parentPath: '' }))
    .reverse()
  const visited = new Set<SessionId>([rootSessionId])
  const result: SubagentDescendantListEntry[] = []
  for (let position = stack.pop(); position !== undefined; position = stack.pop()) {
    const { entry, parentId, depth, parentPath } = position
    if (visited.has(entry.id)) continue
    visited.add(entry.id)
    const path = joinAgentPath(parentPath, 'name' in entry ? entry.name : undefined)
    const at = { parentId, depth, ...path === undefined ? {} : { path } }
    let children: SubagentCatalogEntry[]
    try {
      children = entry.mode === 'external' ? [] : await readChildren(entry.id)
    } catch (error) {
      if (error instanceof SubagentError) throw error
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      result.push({
        kind: 'diagnostic', id: entry.id, ...at,
        reason: code === 'SESSION_QUERY_CORRUPT_SESSION' || code === 'SESSION_QUERY_SOURCE_CONFLICT'
          ? 'corrupt' : 'unavailable',
      })
      continue
    }
    if (entry.mode === 'unknown') {
      result.push({ kind: 'diagnostic', id: entry.id, ...at, reason: 'unsupported' })
    } else {
      const { createdAt: _createdAt, ...identity } = entry
      result.push({
        ...identity, kind: 'child', ...at,
        activity: sessions.get(entry.id) === undefined ? 'inactive' : 'running',
        hasChildren: children.length > 0,
      })
    }
    // Catalog event order defines siblings; the stack visits the first one next.
    for (const child of [...children].reverse()) {
      stack.push({ entry: child, parentId: entry.id, depth: depth + 1, parentPath: path })
    }
  }
  return result
}

/**
 * Resolve a slash-separated name by reading only the catalogs along its path.
 * @param ctx - context carrying the Session query service.
 * @param rootSessionId - tree root whose catalog holds the first name.
 * @param name - candidate full name relative to the root.
 * @param signal - cancellation forwarded to each catalog read.
 * @returns the named member's Session id, or undefined when the text is not a name in this tree.
 * @throws {@link SubagentError} when a catalog dependency is unavailable; Session read failures propagate.
 */
export async function resolveAgentPath(
  ctx: Context,
  rootSessionId: SessionId,
  name: string,
  signal: AbortSignal,
): Promise<SessionId | undefined> {
  const segments = name.split('/')
  if (!segments.every(isAgentName)) return undefined
  let current = rootSessionId
  for (const [index, segment] of segments.entries()) {
    const children = await listChildren(ctx, current, signal)
    const child = children.find(entry => 'name' in entry && entry.name === segment)
    if (child === undefined) return undefined
    // External and unknown children own no local Session, so they are the last segment too.
    if (index < segments.length - 1 && child.mode !== 'continuable' && child.mode !== 'one-shot') return undefined
    current = child.id
  }
  return current
}

/** Stop the complete traversal when its caller cancels. */
function assertListingNotCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new SubagentError('subagent listing was cancelled', 'CANCELLED')
  }
}
