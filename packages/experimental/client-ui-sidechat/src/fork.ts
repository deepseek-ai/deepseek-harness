/**
 * The fork a `/side` request runs on the Host: the side conversation branches
 * from its source's latest stored event, a running turn included, and never
 * runs the input its source had queued, continues its standing todo list or
 * goal, or stays in its plan mode.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import type { Agent, AgentHandle, AgentSetup } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-goal'
// Type-only: the `plan/mode` member of SessionEventMap.
import type {} from '@deepseek-ai/dsh-plan-mode'
import { buildForkSeed, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { SessionQueryError, type SessionObservation } from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-session-title'
// Type-only: the `todo/write` member of SessionEventMap.
import type {} from '@deepseek-ai/dsh-tool-todo'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-workspace'
import type { Workspace } from '@deepseek-ai/dsh-workspace'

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

/**
 * Resolve the cut to the last stored event once a turn has started; a log
 * without a `turn/start` has no conversation to branch. The closers a cold
 * read appended in memory after `persistedEventCount` are not stored, so they
 * never enter the inherited prefix: the fork seed closes the open turn itself.
 */
function latestStartedBoundary(events: readonly SessionEvent[], persistedEventCount: number | undefined): SessionSeq | undefined {
  const stored = persistedEventCount === undefined ? events : events.slice(0, persistedEventCount)
  if (stored.findLast(event => event.type === 'turn/start') === undefined) return undefined
  return stored.at(-1)?.seq
}

/** The Workspace the source belongs to; a subagent or side child that is not attached itself belongs with its creator's. */
async function forkWorkspace(ctx: Context, source: SessionHeader): Promise<Workspace | undefined> {
  const workspaces = ctx.workspaceRegistry.list()
  const direct = workspaces.find(workspace => workspace.sessionIds.includes(source.id))
  if (direct !== undefined || source.parentSession === undefined) return direct
  const lineage = await ctx.sessionQuery.traceSession(source.id)
  for (const ancestor of lineage.ancestors) {
    const workspace = workspaces.find(candidate => candidate.sessionIds.includes(ancestor.header.id))
    if (workspace !== undefined) return workspace
  }
  return undefined
}

function prepareChild(agentCtx: Context, agent: Parameters<AgentSetup>[1], initialTitle: string): void {
  agent.inbox.clear()
  installModelSelection(agentCtx)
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
 * for states the seed never activated or already left; checking the last `todo/write` in the inherited seed also
 * clears an unfinished list an earlier turn left for `todoReminder`, because `todos` resets on `turn/start` while
 * `todoReminder` folds raw `todo/write` events.
 */
function dropInheritedState(ctx: Context, agent: Agent, hasUnfinishedTodo: boolean): void {
  const { session } = agent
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
 * The child's preset and its pre-publication setup, as the Session Controller composes one for a create or
 * resume. The setup cancels the inherited input and seeds the initial title before mounting the preset so the
 * `agent/created` injections that follow it are kept, then drops inherited session-scoped control state once
 * the preset's projection units are mounted; a failure rolls the creation back instead of publishing the child.
 */
async function sideComposition(
  ctx: Context,
  source: SessionObservation,
  seed: readonly SessionEvent[],
  initialTitle: string,
): Promise<{ agentPreset?: string; setup: AgentSetup }> {
  const hasUnfinishedTodo = seed.findLast(event => event.type === 'todo/write')
    ?.data.todos.some(todo => todo.status !== 'completed') === true
  const presets = ctx.get('agentPresets')
  const agentPreset = presets === undefined
    ? undefined
    : (await presets.resolve(source.projections?.values.agentPreset ?? undefined)).id
  return {
    ...(agentPreset === undefined ? {} : { agentPreset }),
    setup: async (agentCtx, agent) => {
      prepareChild(agentCtx, agent, initialTitle)
      if (presets !== undefined && agentPreset !== undefined) await presets.mount(agentCtx, agentPreset)
      dropInheritedState(agentCtx, agent, hasUnfinishedTodo)
    },
  }
}

/**
 * Fork one Session into a side conversation. The cut is the source's latest
 * stored event, a running turn included, which requires a started turn; an
 * open cut receives synthetic fork closers. The child records the source as
 * its `parentSession` with `origin: 'side'`, receives a uniform initial title
 * (`titlePrefix` for the first side conversation, `${titlePrefix} (n)` for
 * subsequent ones) through `sessionTitle.rename` scoped to the source's side
 * conversations, joins the source's Workspace, and cancels inherited pending
 * input, clears inherited todos and goals, and leaves plan mode before
 * publication. A subagent cannot be the source, as the child would inherit the
 * delegated approval policy and preset without the delegation; neither can a
 * side conversation, as side conversations do not nest. A source whose
 * deletion is in progress is refused, and a child that a deletion froze its
 * member set before is removed again instead of outliving it.
 * @param ctx - Host context carrying the Session, query, Agent, model, and Workspace services.
 * @param sessionId - source Session.
 * @param titlePrefix - non-empty base label for the initial title.
 * @param onCreated - called with the child identity and handle as soon as the Agent is published, before the
 * Workspace attachment settles, so a caller can release a child a deletion finds in that window.
 * @returns the new Session identity and the handle that owns its Agent.
 * @throws {RemoteError} `session/not-found`, `gateway/bad-request` for a refused source, `session/fork-unavailable` without a
 * started turn, `session/workspace-attach-failed` after publication, or `gateway/internal`.
 */
export async function forkSideConversation(
  ctx: Context,
  sessionId: SessionId,
  titlePrefix: string,
  onCreated?: (sessionId: SessionId, handle: AgentHandle) => void,
): Promise<{ sessionId: SessionId; handle: AgentHandle }> {
  if (ctx.workspaceRegistry.deletingSessionIds.includes(sessionId)) {
    throw new RemoteError('session/deleting', `session "${sessionId}" is being deleted`, { sessionId })
  }
  let observed: SessionObservation
  try {
    observed = await ctx.sessionQuery.observeSession(sessionId)
  } catch (error) {
    if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
      throw new RemoteError('session/not-found', `session "${sessionId}" not found`, { sessionId })
    }
    throw new RemoteError('gateway/internal', `fork source unavailable for session "${sessionId}": ${String(error)}`, {})
  }
  using source = observed
  if (source.header.origin === 'subagent') {
    throw new RemoteError('gateway/bad-request', 'a subagent Session cannot be the source of a side conversation', {})
  }
  if (source.header.origin === 'side') {
    throw new RemoteError('gateway/bad-request', 'a side conversation cannot be the source of another side conversation', {})
  }
  let events: readonly SessionEvent[]
  try {
    events = await source.data.readEvents(SessionLogOffset(0), SessionLogOffset(source.cursor + 1))
  } catch (error) {
    throw new RemoteError('gateway/internal', `fork source unavailable for session "${sessionId}": ${String(error)}`, {})
  }
  const boundary = latestStartedBoundary(events, source.persistedEventCount)
  if (boundary === undefined || events[boundary]?.seq !== boundary) {
    throw new RemoteError('session/fork-unavailable', `session "${sessionId}" has no started turn to fork from`, { sessionId })
  }
  const seed = buildForkSeed(events, boundary)
  const endSeq = SessionLogOffset(Math.min(boundary + 1, source.persistedEventCount ?? boundary + 1))
  let workspace: Workspace | undefined
  try {
    workspace = await forkWorkspace(ctx, source.header)
  } catch (error) {
    throw new RemoteError('gateway/internal', `failed to resolve fork workspace for session "${sessionId}": ${String(error)}`, {})
  }
  const childId = brandString<SessionId>(`session-${randomUUID()}`)
  let handle: AgentHandle
  try {
    const initialTitle = initialSideTitle(ctx, source, titlePrefix)
    const composition = await sideComposition(ctx, source, seed, initialTitle)
    const defaults = ctx.agentDefaultModel
    handle = await ctx.agents.create({
      sessionId: childId,
      seed,
      parentSource: { sessionId, endSeq },
      inheritedEventCount: SessionLogOffset(boundary + 1),
      meta: {
        ...(source.header.cwd === undefined ? {} : { cwd: source.header.cwd }),
        isSeeded: true,
        origin: 'side',
        parentSession: sessionId,
        ...(composition.agentPreset === undefined ? {} : { agentPreset: composition.agentPreset }),
      },
      agentOptions: {
        get provider() { return defaults.currentSelection().provider },
        get model() { return defaults.currentSelection().model },
        get reasoningEffort() { return defaults.currentSelection().reasoningEffort },
      },
      setup: composition.setup,
    })
  } catch (error) {
    throw new RemoteError('gateway/internal', `failed to fork session "${sessionId}": ${String(error)}`, {})
  }
  onCreated?.(childId, handle)
  // The deletion set is frozen before the release wait, so a side conversation
  // published afterwards is unknown to it; remove it here rather than let the
  // source's history outlive its deletion.
  if (ctx.workspaceRegistry.deletingSessionIds.includes(sessionId)) {
    try {
      await ctx.workspaceRegistry.deleteSession(childId)
    } catch (error) {
      ctx.logger.warn(
        `sidechat: removing side conversation "${childId}" of deleting session "${sessionId}" failed: ${String(error)}`,
      )
    }
    throw new RemoteError('session/deleting', `session "${sessionId}" is being deleted`, { sessionId })
  }
  /* jscpd:ignore-start -- the attachment and its failure match the Session Controller's fork, whose
   * implementation is private to it; the side fork is a copy of that fork with its own cut. */
  if (workspace !== undefined) {
    try {
      await workspace.attachSession(childId)
    } catch (error) {
      await handle.dispose().catch((disposeError: unknown) => {
        ctx.logger.warn(`sidechat: releasing unattached side conversation "${childId}" failed: ${String(disposeError)}`)
      })
      throw new RemoteError(
        'session/workspace-attach-failed',
        `session "${childId}" was forked but could not attach to workspace "${workspace.id}": ${String(error)}`,
        { sessionId: childId, workspaceId: workspace.id },
      )
    }
  }
  /* jscpd:ignore-end */
  return { sessionId: childId, handle }
}
