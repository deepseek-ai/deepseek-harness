/**
 * Host check-and-delete for a side conversation closed before any post-fork
 * turn, user message, logged command, compaction, or user inbox prompt.
 */
import type { Context } from '@deepseek-ai/cordis'
import { SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionId, UserMessage } from '@deepseek-ai/dsh-session'
import { SessionQueryError, type SessionObservation } from '@deepseek-ai/dsh-session-query'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-workspace'
import type { SidechatDeleteUnusedValue } from './types.ts'

function isUserPrompt(message: UserMessage): boolean {
  return message.source.kind === 'user'
}

/**
 * Whether one post-fork Session event represents user or turn activity in a side conversation.
 * @param event - post-fork event to classify.
 * @returns true for a started turn, user message, logged command, compaction event, or user inbox prompt.
 */
export function isSideUsageEvent(event: SessionEvent): boolean {
  switch (event.type) {
    case 'turn/start':
    case 'user/message':
    case 'command/run':
      return true
    case 'agent/inbox/spliced':
      return event.data.inserted.some(isUserPrompt)
    // Merge-extensible SessionEventMap: `compaction/*` events live in optional `@deepseek-ai/dsh-compaction`.
    default:
      return event.type.startsWith('compaction/')
  }
}

function hasOwnUsage(ownEvents: readonly SessionEvent[]): boolean {
  if (ownEvents[0]?.type !== 'session/end-seed' || ownEvents[0].data.inherited !== true) return true
  return ownEvents.slice(1).some(isSideUsageEvent)
}

async function readOwnSideEvents(ctx: Context, sessionId: SessionId): Promise<readonly SessionEvent[]> {
  let observed: SessionObservation
  try {
    observed = await ctx.sessionQuery.observeSession(sessionId, { projectionMode: 'none' })
  } catch (error) {
    if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
      throw new RemoteError('session/not-found', `session "${sessionId}" not found`, { sessionId })
    }
    throw new RemoteError('gateway/internal', `unused check unavailable for session "${sessionId}": ${String(error)}`, {})
  }
  using child = observed
  if (child.header.origin !== 'side') {
    throw new RemoteError('gateway/bad-request', 'only a side conversation can be deleted as unused', {})
  }
  if (child.cursor < child.inheritedEventCount) return []
  try {
    return await child.data.readEvents(child.inheritedEventCount, SessionLogOffset(child.cursor + 1))
  } catch (error) {
    throw new RemoteError('gateway/internal', `unused check unavailable for session "${sessionId}": ${String(error)}`, {})
  }
}

/** Whether the side conversation's post-fork Host log holds no usage event. */
async function isUnused(ctx: Context, sessionId: SessionId): Promise<boolean> {
  return !hasOwnUsage(await readOwnSideEvents(ctx, sessionId))
}

/** Whether no `workspace/session-activity` provider reports work for the side conversation. */
async function isIdle(ctx: Context, sessionId: SessionId): Promise<boolean> {
  const activity = await ctx.waterfall('workspace/session-activity', { sessionId }, () => Promise.resolve([]))
  return activity.length === 0
}

/**
 * Permanently delete one side conversation when its post-fork Host log contains no usage event (`isSideUsageEvent`).
 * Restore `session/end-seed` markers, model changes, and `session/title` renames do not count as usage. An archived
 * side conversation, a backend without Session deletion, a side conversation whose release does not finish in time,
 * and one another process holds are left as they are. The registry repeats the archive, activity, and usage checks
 * once it holds the side conversation's write lock, so a message, running work, or an archive that arrives before
 * then keeps the side conversation; work still running when the deletion releases the side conversation's holders
 * stops with its Agent.
 * @param ctx - Host context carrying the Session query and Workspace services.
 * @param sessionId - side conversation Session identity.
 * @returns whether the Host deleted the side conversation.
 * @throws {RemoteError} `session/not-found`, `gateway/bad-request` for a non-side Session, or `gateway/internal`.
 */
export async function deleteUnusedSideConversation(
  ctx: Context,
  sessionId: SessionId,
): Promise<SidechatDeleteUnusedValue> {
  const registry = ctx.workspaceRegistry
  const archived = (): boolean => registry.archivedSessionIds.includes(sessionId)
  if (!registry.canDeleteSessions || archived() || !(await isUnused(ctx, sessionId))) {
    return { deleted: false }
  }
  let deleted: readonly SessionId[]
  try {
    deleted = await registry.deleteSession(sessionId, {
      precondition: async () => !archived()
        && await isIdle(ctx, sessionId)
        && await isUnused(ctx, sessionId),
    })
  } catch (error) {
    if (error instanceof RemoteError) throw error
    if (error instanceof Error
      && (error.name === 'SessionAlreadyOwnedError' || error.name === 'WorkspaceSessionReleaseTimeoutError')) {
      return { deleted: false }
    }
    if (error instanceof Error && error.name === 'WorkspaceUnknownSessionError') {
      throw new RemoteError('session/not-found', error.message, { sessionId }, { cause: error })
    }
    throw new RemoteError('gateway/internal', `failed to delete unused session "${sessionId}": ${String(error)}`, {})
  }
  return { deleted: deleted.length > 0 }
}
