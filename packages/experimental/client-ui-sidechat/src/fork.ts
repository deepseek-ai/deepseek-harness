/**
 * The fork a `/side` request runs on the Host: the side conversation branches
 * from its source's latest stored event, a running turn included, and never
 * runs the input its source had queued, continues its standing todo list, or
 * stays in its plan mode.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import type { Agent, AgentHandle, AgentSetup } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { brandString } from '@deepseek-ai/dsh-brand'
// Type-only: the `plan/mode` member of SessionEventMap.
import type {} from '@deepseek-ai/dsh-plan-mode'
import { buildForkSeed } from '@deepseek-ai/dsh-session'
import { SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { SessionQueryError, type SessionObservation } from '@deepseek-ai/dsh-session-query'
// Type-only: the `todo/write` member of SessionEventMap.
import type {} from '@deepseek-ai/dsh-tool-todo'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-workspace'
import type { Workspace } from '@deepseek-ai/dsh-workspace'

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

/**
 * Clear the standing todo list and leave plan mode when the inherited history left either in effect,
 * after the child's preset has mounted its projection units. Reading `sessionProjections` avoids
 * restating those units' fold rules and writes nothing when the source used neither; checking the last
 * `todo/write` in the inherited seed also clears an unfinished list an earlier turn left for `todoReminder`.
 */
function dropInheritedState(ctx: Context, agent: Agent, hasUnfinishedTodo: boolean): void {
  const { todos, plan } = ctx.sessionProjections.getProjections(agent.session, ['todos', 'plan']).values
  if ((todos?.length ?? 0) > 0 || hasUnfinishedTodo) {
    agent.session.append('todo/write', { todos: [] })
  }
  if (plan?.active === true || plan?.pending === true) {
    agent.session.append('plan/mode', { active: false })
  }
}

/**
 * The child's preset and its pre-publication setup, as the Session Controller composes one for a create or
 * resume. The setup cancels the inherited input before mounting the preset so the `agent/created`
 * injections that follow it are kept, then drops any inherited todo list or plan mode once the preset's
 * projection units are mounted; a failure rolls the creation back instead of publishing the child.
 */
async function sideComposition(
  ctx: Context,
  source: SessionObservation,
  seed: readonly SessionEvent[],
): Promise<{ agentPreset?: string; setup: AgentSetup }> {
  const hasUnfinishedTodo = seed.findLast(event => event.type === 'todo/write')
    ?.data.todos.some(todo => todo.status !== 'completed') === true
  const presets = ctx.get('agentPresets')
  if (presets === undefined) {
    return {
      setup: (agentCtx, agent) => {
        agent.inbox.clear()
        installModelSelection(agentCtx)
        dropInheritedState(ctx, agent, hasUnfinishedTodo)
      },
    }
  }
  const agentPreset = (await presets.resolve(source.projections?.values.agentPreset ?? undefined)).id
  return {
    agentPreset,
    setup: async (agentCtx, agent) => {
      agent.inbox.clear()
      installModelSelection(agentCtx)
      await presets.mount(agentCtx, agentPreset)
      dropInheritedState(ctx, agent, hasUnfinishedTodo)
    },
  }
}

/**
 * Fork one Session into a side conversation. The cut is the source's latest
 * stored event, a running turn included, which requires a started turn; an
 * open cut receives synthetic fork closers. The child records the source as
 * its `parentSession` with `origin: 'side'`, joins the source's Workspace, and
 * cancels the inherited pending input, empties the inherited todo list, and
 * leaves the inherited plan mode before its setup. A subagent cannot be the
 * source, as the child would inherit the delegated approval policy and preset
 * without the delegation; neither can a side conversation, as side
 * conversations do not nest.
 * @param ctx - Host context carrying the Session, query, Agent, model, and Workspace services.
 * @param sessionId - source Session.
 * @param onCreated - called with the child identity and handle as soon as the Agent is published, before the
 * Workspace attachment settles, so a caller can release a child a deletion finds in that window.
 * @returns the new Session identity and the handle that owns its Agent.
 * @throws {RemoteError} `session/not-found`, `gateway/bad-request` for a refused source, `session/fork-unavailable` without a
 * started turn, `session/workspace-attach-failed` after publication, or `gateway/internal`.
 */
export async function forkSideConversation(
  ctx: Context,
  sessionId: SessionId,
  onCreated?: (sessionId: SessionId, handle: AgentHandle) => void,
): Promise<{ sessionId: SessionId; handle: AgentHandle }> {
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
  // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
  const boundary = latestStartedBoundary(source.events, source.persistedEventCount)
  // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
  if (boundary === undefined || source.events[boundary]?.seq !== boundary) {
    throw new RemoteError('session/fork-unavailable', `session "${sessionId}" has no started turn to fork from`, { sessionId })
  }
  // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
  const seed = buildForkSeed(source.events, boundary)
  const endSeq = SessionLogOffset(Math.min(boundary + 1, source.persistedEventCount ?? boundary + 1))
  let workspace: Workspace | undefined
  try {
    workspace = await forkWorkspace(ctx, source.header)
  } catch (error) {
    throw new RemoteError('gateway/internal', `failed to resolve fork workspace for session "${sessionId}": ${String(error)}`, {})
  }
  const childId = brandString<SessionId>(`session-${randomUUID()}`)
  const composition = await sideComposition(ctx, source, seed)
  let handle: AgentHandle
  try {
    const { provider, model } = ctx.agentDefaultModel.currentSelection()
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
      agentOptions: { provider, model },
      setup: composition.setup,
    })
  } catch (error) {
    throw new RemoteError('gateway/internal', `failed to fork session "${sessionId}": ${String(error)}`, {})
  }
  onCreated?.(childId, handle)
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
