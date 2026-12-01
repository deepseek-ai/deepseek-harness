/**
 * The fork a rewind runs on the Host: the child continues the conversation
 * from the completed prefix before the retracted message's Turn and never
 * runs the input its source had queued.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import type { AgentSetup } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import { buildForkSeed, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { SessionQueryError, type SessionObservation } from '@deepseek-ai/dsh-session-query'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-workspace'
import type { RewindRequest } from './types.ts'

/**
 * The inclusive cut before the Turn that carries the message: the prefix
 * through the last `turn/end` before that Turn, extended over the standalone
 * events after it, as the Session Controller's omitted-`atSeq` fork selects
 * the latest completed prefix. The Turn begins at the first queued input or
 * `turn/start` after that prefix, so the inherited prefix never begins with
 * the queue insert that carries the retracted message; a message queued
 * during an earlier Turn stays in the inherited queue, which the child's
 * setup cancels. A message outside every Turn, before the first or after
 * the last `turn/end`, such as a compaction summary, or a Turn that nothing
 * precedes, has no cut.
 */
function boundaryBeforeTurn(events: readonly SessionEvent[], messageId: MessageId): SessionSeq | undefined {
  const message = events.findIndex(event => event.type === 'user/message' && event.data.id === messageId)
  if (message < 0) return undefined
  const start = events.slice(0, message).findLastIndex(event => event.type === 'turn/start')
  if (start < 0 || events.slice(start + 1, message).some(event => event.type === 'turn/end')) return undefined
  let boundary = events.slice(0, start).findLastIndex(event => event.type === 'turn/end')
  for (const next of events.slice(boundary + 1, start)) {
    if ((next.type === 'user/message' && next.surfaceOp === 'append') || next.type === 'agent/inbox/spliced') break
    boundary += 1
  }
  return events[boundary]?.seq
}

/* jscpd:ignore-start -- the composition, the source read, and the creation match the side conversation's fork,
 * whose implementation is private to it; the rewind fork is a copy of that fork with its own cut and origin. */
/**
 * The child's preset and its pre-publication setup, as the Session Controller composes one for a create or
 * resume. The setup cancels the input the child inherited before mounting the preset, so the `agent/created`
 * injections that follow it are kept and a failed cancel rolls the creation back instead of publishing the child.
 */
async function rewindComposition(ctx: Context, source: SessionObservation): Promise<{ agentPreset?: string; setup: AgentSetup }> {
  const presets = ctx.get('agentPresets')
  if (presets === undefined) {
    return { setup: (agentCtx, agent) => { agent.inbox.clear(); installModelSelection(agentCtx) } }
  }
  const agentPreset = (await presets.resolve(source.projections?.values.agentPreset ?? undefined)).id
  return {
    agentPreset,
    setup: async (agentCtx, agent) => {
      agent.inbox.clear()
      installModelSelection(agentCtx)
      await presets.mount(agentCtx, agentPreset)
    },
  }
}
/* jscpd:ignore-end */

/**
 * Fork one Session at the completed prefix before the Turn that carries the
 * retracted message. The child is a seeded Session in the source's Workspace
 * with `origin: 'rewind'` and the source as its `parentSession`, which names
 * the lineage once the source is archived; the pending
 * input it inherits, which starts with the retracted message when the source
 * had queued it, is canceled before its setup. A subagent cannot be the
 * source, as the child would inherit the delegated approval policy and preset
 * without the delegation; neither can a side conversation, as the child would
 * not be listed where its source is.
 * @param ctx - Host context carrying the Session query, Agent, model, and Workspace services.
 * @param request - source Session and the message to retract.
 * @returns the new Session identity.
 * @throws {RemoteError} `session/not-found`, `gateway/bad-request` for a refused source, `session/fork-unavailable` for a
 * message the source's Turns do not carry or whose Turn nothing precedes, `session/workspace-attach-failed` after
 * publication, or `gateway/internal`.
 */
export async function forkBeforeMessage(ctx: Context, request: RewindRequest): Promise<{ sessionId: SessionId }> {
  const { sessionId } = request
  /* jscpd:ignore-start */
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
  /* jscpd:ignore-end */
  if (source.header.origin === 'subagent') {
    throw new RemoteError('gateway/bad-request', 'a subagent Session cannot be rewound', {})
  }
  if (source.header.origin === 'side') {
    throw new RemoteError('gateway/bad-request', 'a side conversation cannot be rewound', {})
  }
  const boundary = boundaryBeforeTurn(source.events, request.messageId)
  if (boundary === undefined) {
    throw new RemoteError(
      'session/fork-unavailable',
      `session "${sessionId}" has no completed prefix before message "${request.messageId}"`,
      { sessionId },
    )
  }
  const seed = buildForkSeed(source.events, boundary)
  const endSeq = SessionLogOffset(Math.min(boundary + 1, source.persistedEventCount ?? boundary + 1))
  const workspace = ctx.workspaceRegistry.list().find(candidate => candidate.sessionIds.includes(sessionId))
  const childId = brandString<SessionId>(`session-${randomUUID()}`)
  const composition = await rewindComposition(ctx, source)
  /* jscpd:ignore-start */
  try {
    const { provider, model } = ctx.agentDefaultModel.currentSelection()
    await ctx.agents.create({
      sessionId: childId,
      seed,
      parentSource: { sessionId, endSeq },
      inheritedEventCount: SessionLogOffset(boundary + 1),
      meta: {
        ...(source.header.cwd === undefined ? {} : { cwd: source.header.cwd }),
        isSeeded: true,
        origin: 'rewind',
        parentSession: sessionId,
        ...(composition.agentPreset === undefined ? {} : { agentPreset: composition.agentPreset }),
      },
      agentOptions: { provider, model },
      setup: composition.setup,
    })
  } catch (error) {
    throw new RemoteError('gateway/internal', `failed to fork session "${sessionId}": ${String(error)}`, {})
  }
  if (workspace !== undefined) {
    try {
      await workspace.attachSession(childId)
    } catch (error) {
      throw new RemoteError(
        'session/workspace-attach-failed',
        `session "${childId}" was forked but could not attach to workspace "${workspace.id}": ${String(error)}`,
        { sessionId: childId, workspaceId: workspace.id },
      )
    }
  }
  /* jscpd:ignore-end */
  return { sessionId: childId }
}
