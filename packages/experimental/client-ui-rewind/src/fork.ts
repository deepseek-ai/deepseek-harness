/**
 * The fork a rewind runs on the Host: the child continues the conversation
 * from the completed prefix before the retracted message's Turn and never
 * runs the input its source had queued.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import type { AgentHandle, AgentSetup } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { SessionEvent, SessionHeader, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { SessionQueryError, type SessionObservation } from '@deepseek-ai/dsh-session-query'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { Workspace } from '@deepseek-ai/dsh-workspace'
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
 * the last `turn/end`, such as a compaction summary, or a Turn without a
 * preceding completed Turn, has no cut.
 */
function boundaryBeforeTurn(events: readonly SessionEvent[], messageId: MessageId): SessionSeq | undefined {
  const message = events.findIndex(event => event.type === 'user/message' && event.data.id === messageId)
  if (message < 0) return undefined
  const start = events.findLastIndex((event, index) => index < message && event.type === 'turn/start')
  if (start < 0 || events.some((event, index) => index > start && index < message && event.type === 'turn/end')) return undefined
  let boundary = events.findLastIndex((event, index) => index < start && event.type === 'turn/end')
  if (boundary < 0) return undefined
  for (const next of events.slice(boundary + 1, start)) {
    if ((next.type === 'user/message' && next.surfaceOp === 'append') || next.type === 'agent/inbox/spliced') break
    boundary += 1
  }
  return events[boundary]?.seq
}

/* jscpd:ignore-start -- independent experimental plugins cannot import each other; workspace lookup and preset composition stay local. */
/** Resolve the Workspace that owns `source`, walking its parent lineage when only an ancestor is attached. */
async function rewindWorkspace(ctx: Context, source: SessionHeader): Promise<Workspace | undefined> {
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

/** Attach the published rewind child to its resolved Workspace, or report `session/workspace-attach-failed`. */
async function attachRewindWorkspace(workspace: Workspace | undefined, sessionId: SessionId): Promise<void> {
  if (workspace === undefined) return
  try {
    await workspace.attachSession(sessionId)
  } catch (error) {
    throw new RemoteError(
      'session/workspace-attach-failed',
      `session "${sessionId}" was forked but could not attach to workspace "${workspace.id}": ${String(error)}`,
      { sessionId, workspaceId: workspace.id },
    )
  }
}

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

/** Read a live or stored source Session for rewinding, mapping a missing Session to `session/not-found`. */
async function observeRewindSource(ctx: Context, sessionId: SessionId): Promise<SessionObservation> {
  try {
    return await ctx.sessionQuery.observeSession(sessionId)
  } catch (error) {
    if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
      throw new RemoteError('session/not-found', `session "${sessionId}" not found`, { sessionId })
    }
    throw new RemoteError('gateway/internal', `fork source unavailable for session "${sessionId}": ${String(error)}`, {})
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
 * @param onCreated - called with the child identity and handle as soon as the Agent is published, before the
 * Workspace attachment settles, so a caller can release a child a deletion finds in that window.
 * @returns the new Session identity.
 * @throws {RemoteError} `session/not-found`, `gateway/bad-request` for a refused source, `session/fork-unavailable` for a
 * message outside a Turn or without a preceding completed Turn, `session/workspace-attach-failed` after
 * publication, or `gateway/internal`.
 */
export async function forkBeforeMessage(
  ctx: Context,
  request: RewindRequest,
  onCreated?: (sessionId: SessionId, handle: AgentHandle) => void,
): Promise<{ newSessionId: SessionId }> {
  const { sessionId } = request
  using source = await observeRewindSource(ctx, sessionId)
  if (source.header.origin === 'subagent') {
    throw new RemoteError('gateway/bad-request', 'a subagent Session cannot be rewound', {})
  }
  if (source.header.origin === 'side') {
    throw new RemoteError('gateway/bad-request', 'a side conversation cannot be rewound', {})
  }
  // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
  const boundary = boundaryBeforeTurn(source.events, request.retractedUserMessageId)
  if (boundary === undefined) {
    throw new RemoteError(
      'session/fork-unavailable',
      `session "${sessionId}" has no completed prefix before message "${request.retractedUserMessageId}"`,
      { sessionId },
    )
  }
  let workspace: Workspace | undefined
  try {
    workspace = await rewindWorkspace(ctx, source.header)
  } catch (error) {
    throw new RemoteError('gateway/internal', `failed to resolve fork workspace for session "${sessionId}": ${String(error)}`, {})
  }
  const childId = brandString<SessionId>(`session-${randomUUID()}`)
  const composition = await rewindComposition(ctx, source)
  let handle: AgentHandle
  try {
    const { provider, model } = ctx.agentDefaultModel.currentSelection()
    const child = await source.data.fork(childId, {
      at: boundary,
      meta: {
        origin: 'rewind',
        parentSession: sessionId,
        ...(composition.agentPreset === undefined ? {} : { agentPreset: composition.agentPreset }),
      },
    })
    handle = await ctx.agents.createFromData(child, {
      mode: 'create',
      agentOptions: { provider, model },
      setup: composition.setup,
    })
  } catch (error) {
    throw new RemoteError('gateway/internal', `failed to fork session "${sessionId}": ${String(error)}`, {})
  }
  onCreated?.(childId, handle)
  try {
    await attachRewindWorkspace(workspace, childId)
  } catch (error) {
    await handle.dispose().catch((disposeError: unknown) => {
      ctx.logger.warn(`rewind: releasing unattached rewind session "${childId}" failed: ${String(disposeError)}`)
    })
    throw error
  }
  return { newSessionId: childId }
}
