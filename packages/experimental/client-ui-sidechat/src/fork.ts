/**
 * The fork a `/side` request runs on the Host: the side conversation branches
 * from its source's latest stored event, a running turn included, and never
 * runs the input its source had queued, continues its standing todo list or
 * goal, or stays in its plan mode.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-goal'
// Type-only: the `plan/mode` member of SessionEventMap.
import type {} from '@deepseek-ai/dsh-plan-mode'
import { SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-session-title'
// Type-only: the `todo/write` member of SessionEventMap.
import type {} from '@deepseek-ai/dsh-tool-todo'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-workspace'

/**
 * Resolve the initial title for this source's next side conversation: the bare `titlePrefix` for the first
 * unarchived or recorded side conversation, and `${titlePrefix} (n)` (`(1)`, `(2)`, …) thereafter.
 */
function initialSideTitle(
  ctx: Context,
  source: SessionObservation,
  titlePrefix: string,
): string {
  const archived = new Set<SessionId>(ctx.workspaceRegistry.archivedSessionIds)
  const siblingIds = new Set<SessionId>(source.projections?.values.sideConversations ?? [])
  for (const resident of ctx.sessions.list()) {
    if (resident.header.origin === 'side' && resident.header.parentSession === source.header.id && !archived.has(resident.id)) {
      siblingIds.add(resident.id)
    }
  }
  return siblingIds.size === 0 ? titlePrefix : `${titlePrefix} (${String(siblingIds.size)})`
}

/** Cancel the inherited input and record the initial title; runs before the child's Agent preset mounts. */
function prepareChild(agentCtx: Context, agent: Agent, initialTitle: string): void {
  agent.inbox.clear()
  const titles = agentCtx.get('sessionTitle')
  if (titles === undefined) {
    agent.session.append('session/title', { title: initialTitle, messageSeqs: [], source: { kind: 'user' } })
    return
  }
  try {
    titles.rename(agent.session, initialTitle)
  } catch (error: unknown) {
    agentCtx.logger.warn(`sidechat: initial title for "${agent.session.id}" rejected: ${String(error)}`)
  }
}
/**
 * Clear the standing todo list and goal and leave plan mode when the inherited history left any of them in effect,
 * after the child's preset has mounted its projection units. Reading `sessionProjections` avoids writing records
 * for states the inherited prefix never activated or already left; the last inherited `todo/write` also clears an
 * unfinished list an earlier turn left for `todoReminder`, because `todos` resets on `turn/start` while
 * `todoReminder` folds raw `todo/write` events.
 */
async function dropInheritedState(ctx: Context, agent: Agent): Promise<void> {
  const { session } = agent
  const inherited = await session.readEvents(SessionLogOffset(0), session.inheritedEventCount)
  const hasUnfinishedTodo = inherited.findLast(event => event.type === 'todo/write')
    ?.data.todos.some(todo => todo.status !== 'completed') === true
  const { todos, plan, goal } = ctx.sessionProjections.getProjections(session, ['todos', 'plan', 'goal']).values
  if ((todos?.length ?? 0) > 0 || hasUnfinishedTodo) {
    session.append('todo/write', { todos: [] })
  }
  if (plan?.active === true || plan?.pending === true) {
    session.append('plan/mode', { active: false })
  }
  if (goal != null) {
    session.append('goal/change', {
      kind: 'goal/change',
      version: 1,
      operation: 'clear',
      cleared: { id: goal.goal.id, revision: goal.goal.revision + 1 },
      clearedAt: Math.max(Date.now(), goal.updatedAt),
    })
  }
}

/**
 * Fork one Session into a side conversation through the Session Controller's
 * Host fork. The cut is the source's latest stored event, a running turn
 * included, which requires a started turn; an open cut receives synthetic fork
 * closers. The child records the source as its `parentSession` with
 * `origin: 'side'`, receives a uniform initial title (`titlePrefix` for the
 * first side conversation, `${titlePrefix} (n)` for subsequent ones) through
 * `sessionTitle.rename` scoped to the source's side conversations, joins the
 * source's Workspace, and cancels inherited pending input, clears inherited
 * todos and goals, and leaves plan mode before publication. A subagent cannot
 * be the source, as the child would inherit the delegated approval policy and
 * preset without the delegation; neither can a side conversation, as side
 * conversations do not nest. A source whose deletion is in progress is refused,
 * and the Session Controller holds the child's Agent so a deletion releases it.
 * @param ctx - Host context carrying the Session Controller, Session projection, and Workspace services.
 * @param sessionId - source Session.
 * @param titlePrefix - non-empty base label for the initial title.
 * @returns the new Session identity.
 * @throws {RemoteError} `session/not-found`, `session/deleting` for a source being deleted, `gateway/bad-request` for a
 * refused source, `session/fork-unavailable` without a started turn, `session/workspace-attach-failed` after publication,
 * or `gateway/internal`.
 */
export function forkSideConversation(
  ctx: Context,
  sessionId: SessionId,
  titlePrefix: string,
): Promise<{ sessionId: SessionId }> {
  return ctx.sessionController.forkSession(sessionId, (source) => {
    if (source.header.origin === 'subagent') {
      throw new RemoteError('gateway/bad-request', 'a subagent Session cannot be the source of a side conversation', {})
    }
    if (source.header.origin === 'side') {
      throw new RemoteError('gateway/bad-request', 'a side conversation cannot be the source of another side conversation', {})
    }
    const initialTitle = initialSideTitle(ctx, source, titlePrefix)
    return {
      cut: { kind: 'latest-started' },
      // A side conversation records its source so the source can list its side conversations.
      meta: { origin: 'side', parentSession: sessionId },
      // Canceling before the preset mounts keeps the `agent/created` injections that follow it.
      beforePresetMount: (agentCtx, agent) => { prepareChild(agentCtx, agent, initialTitle) },
      afterPresetMount: (agentCtx, agent) => dropInheritedState(agentCtx, agent),
    }
  })
}
