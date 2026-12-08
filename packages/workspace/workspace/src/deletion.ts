/**
 * Deletion set of a permanent Session deletion: the requested Session and
 * every subagent and side-conversation descendant reachable from it.
 * @module @deepseek-ai/dsh-workspace/src/deletion
 */

import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session'

/**
 * Collect the Sessions one deletion removes. Starting at `rootId`, the walk
 * follows `parentSession` links only into children whose `origin` is
 * `subagent` or `side`; ordinary forks, including historical ones that still
 * name a source in `parentSession`, and `rewind` children stay out of the set.
 * @param rootId - the Session the caller asked to delete.
 * @param headers - every known Session header; duplicate ids are harmless.
 * @returns the root first, then descendants in breadth-first order, without duplicates.
 */
export function collectDeletionSet(rootId: SessionId, headers: Iterable<SessionHeader>): readonly SessionId[] {
  const children = new Map<SessionId, SessionId[]>()
  for (const header of headers) {
    if (header.parentSession === undefined) continue
    if (header.origin !== 'subagent' && header.origin !== 'side') continue
    const siblings = children.get(header.parentSession)
    if (siblings === undefined) children.set(header.parentSession, [header.id])
    else if (!siblings.includes(header.id)) siblings.push(header.id)
  }
  const collected = [rootId]
  const seen = new Set(collected)
  for (let index = 0; index < collected.length; index += 1) {
    for (const child of children.get(collected[index] as SessionId) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      collected.push(child)
    }
  }
  return collected
}
