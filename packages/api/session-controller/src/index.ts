/** Session Remote owner: cold reads, explicit Agent commands, and live control state. */

import type { Agent } from '@deepseek-ai/dsh-agent'
import { Context, FiberState, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { errorChain, type MessageSource } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-client-file-upload'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionObservation, SessionRecord } from '@deepseek-ai/dsh-session-query'
import { Remote, RemoteError, TypertRemoteService, principalOf } from '@deepseek-ai/dsh-typert-protocol'
import { canonicalClientTimeZone } from '@deepseek-ai/dsh-util-time'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type {} from '@deepseek-ai/dsh-api-remote-access'
import {
  ApiSessionAgentController,
  type ApiSessionAgentResult,
} from './agent.ts'
import { SessionCommandController, hasPromptContent, type ForkPlanner } from './commands.ts'
import { resolveSessionResource } from './session-resource.ts'
import { SessionControlController } from './control.ts'
import { HistoryController } from './history/controller.ts'
import { StateController } from './state/controller.ts'
import { WebController } from './web/controller.ts'
import { ApiSessionList } from './list.ts'
import { SessionSkillCatalog } from './skill-catalog.ts'
import { SessionMediaReferences } from './media-references.ts'
import { ArchivedSessionGate } from './archived-session-gate.ts'
import type {
  SessionAttachmentRequest,
  SessionAttachmentValue,
  SessionCancelRequest,
  SessionCancelValue,
  SessionControlFrame,
  SessionCreateRequest,
  SessionCreateValue,
  SessionFollowFrame,
  SessionFollowRequest,
  SessionForkRequest,
  SessionForkValue,
  SessionListRequest,
  SessionListValue,
  SessionEventsPage, SessionPageRequest, SessionEventFrame, SessionObserveEventRequest,
  SessionProjectionFrame, SessionStateRequest, SessionState, SessionWaitRequest, SessionWaitValue,
  SessionPromptRequest,
  SessionPromptValue,
  SessionRenameRequest,
  SessionRenameValue,
  SessionResumeQueueRequest,
  SessionResumeQueueValue,
  SessionSearchFrame,
  SessionSearchStreamRequest,
  SessionSelectModelRequest,
  SessionSelectModelValue,
  SessionProjectionsRequest,
  SessionProjectionsValue,
  SessionUpdateQueueRequest,
  SessionUpdateQueueValue,
} from './types.ts'

export type * from './types.ts'
export { ApiSessionNotFound } from './agent.ts'
export type { ForkPlan, ForkPlanner, ForkSetupHook } from './commands.ts'
export type { ForkCut } from './fork-cut.ts'
export { SessionSkillCatalog } from './skill-catalog.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host Session business API and Remote namespace owner. */
    sessionController: SessionController
  }
}

/** Session Controller deployment policy. */
export interface Config {
  /** Moved to the `workspace-files` plugin; a value here fails configuration loading. */
  readonly nativeOpen?: never
  /** Positive integral milliseconds of list work before yielding between complete rows. */
  readonly listWorkSliceMs?: number
  /** Maximum hits requested per expanded continuation window in `session/searchStream`. Defaults to 100. */
  readonly searchExpandedLimit?: number
}

/** Deployment policy after schema defaults have been applied. */
type ResolvedConfig = Config & {
  readonly listWorkSliceMs: number
  readonly searchExpandedLimit: number
}

/** Host service backing the generated `ctx.remote.session` namespace. */
export class SessionController extends TypertRemoteService {
  static inject = [
    'agentDefaultModel',
    'agents',
    'attachments',
    'fileUploads',
    'llm',
    'remoteAccess',
    'sessions',
    'sessionProjections',
    'sessionQuery',
    'typert',
    'typertGateway',
    'workspaceRegistry',
  ]

  static Config: z<Config, ResolvedConfig> = z.object({
    nativeOpen: z.never().description('Moved to the workspace-files plugin configuration.'),
    listWorkSliceMs: z.natural().min(1).default(16),
    searchExpandedLimit: z.natural().min(1).max(1_000).default(100),
  })

  private historyController!: HistoryController
  private stateController!: StateController
  private webController!: WebController

  private agents!: ApiSessionAgentController
  private commands!: SessionCommandController
  private controlState!: SessionControlController
  private listState!: ApiSessionList
  private readonly listWorkSliceMs: number
  private readonly searchExpandedLimit: number
  private readonly promotions = new Set<Promise<void>>()
  private readonly releases = new Set<Promise<void>>()
  /** Sessions whose release is being published, mapped to whether a deletion announced them meanwhile. */
  private readonly pendingReleases = new Map<SessionId, { deleted: boolean }>()

  /**
   * @param ctx - Host context containing the Session capability assembly.
   * @param config - list-scheduling deployment policy.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'sessionController', { namespace: 'session' })
    const resolved = SessionController.Config(config)
    this.listWorkSliceMs = resolved.listWorkSliceMs
    this.searchExpandedLimit = resolved.searchExpandedLimit
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    ctx.typert.resources.register('session', { resolve: resolveSessionResource })
    this.agents = new ApiSessionAgentController(ctx)
    this.agents.initialize()
    this.commands = new SessionCommandController(ctx, this.agents, process.cwd())
    ctx.effect(() => ctx.fileUploads.registerAgentResolver(async (sessionId) => {
      const result = await this.agents.resolveAgent(sessionId)
      if ('error' in result) throw result.error
      return result.agent
    }), 'session-controller: file-upload Agent resolver')
    this.controlState = new SessionControlController(ctx)
    // Registered before history so reverse-order teardown closes every
    // follower before waiting for already-admitted promotions.
    ctx.effect(() => async () => {
      await Promise.allSettled([...this.promotions])
    }, 'session-controller.promotions')
    ctx.effect(() => async () => {
      await Promise.allSettled([...this.releases])
    }, 'session-controller.releases')
    // Assistant-stream observation must be live before the list read yields: an Agent's
    // opening frame arriving during that await would otherwise have no listener.
    this.historyController = new HistoryController(ctx)
    this.stateController = new StateController(ctx, this.historyController)
    this.webController = new WebController(ctx, this.historyController, (observation) => { this.promote(observation) })
    this.listState = new ApiSessionList(ctx, this.listWorkSliceMs, this.searchExpandedLimit)
    await this.commands.initialize()
    ctx.fiber.assertActive()
    await this.listState.initialize()
    ctx.fiber.assertActive()
    ctx.plugin(SessionMediaReferences)
    ctx.plugin(SessionSkillCatalog)
    // An archived Session, or a subagent descendant of one, runs no model step
    // until it is restored; what it still runs is stopped by the owners that
    // answer the Workspace registry's archive-admission events.
    ctx.plugin(ArchivedSessionGate)

    ctx.on('session/created', (session) => {
      ctx.emit('api-session/added', this.listState.summaryFor(session))
    })
    // A Session leaving the Host registry stays listed, as a cold row, while
    // storage holds a listable record of it; otherwise clients drop it.
    ctx.on('session/disposed', (session) => {
      const task = this.publishRelease(session)
      this.releases.add(task)
      void task.finally(() => { this.releases.delete(task) })
    })
    // A stop, for archive or deletion, releases the Agents this controller
    // holds; a later open resumes them. Deleted members, including Sessions
    // that were never live, leave client lists.
    ctx.on('workspace/session-stop', ({ sessionIds }) => this.agents.release(sessionIds))
    ctx.on('workspace/session-deleted', ({ sessionIds }) => {
      for (const sessionId of sessionIds) {
        const pending = this.pendingReleases.get(sessionId)
        if (pending !== undefined) pending.deleted = true
        ctx.emit('api-session/deleted', sessionId)
      }
    })
    const publishAgentAvailability = ({ agent }: { agent: Agent }): undefined => {
      if (ctx.sessions.get(agent.id) === agent.session) {
        ctx.emit('api-session/added', this.listState.summaryFor(agent.session))
      }
    }
    ctx.on('agent/created', publishAgentAvailability)
    ctx.on('agent/disposed', publishAgentAvailability)
    ctx.on('agent/status', ({ agent, status }) => {
      ctx.emit('api-session/status', agent.id, status === 'running')
    })
    ctx.on('agent/error', ({ agent, error }) => {
      ctx.emit('api-session/error', agent.id, errorChain(error))
    })
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'user/message' || event.data.source.kind !== 'user') return
      ctx.emit('api-session/activity', session.id, event.time)
    })
  }

  /**
   * Publish the list change for a Session that left the Host registry.
   * A stored record with a working directory is re-listed cold; a Session
   * storage does not hold is deleted for clients. A failed storage read
   * publishes nothing, so the unavailable row that `agent/disposed` published
   * stays. Nothing is published once a deletion announced the Session during
   * the read, which already published `api-session/deleted`.
   * @param session - Session that left the registry.
   */
  private async publishRelease(session: Session): Promise<void> {
    const pending = { deleted: false }
    this.pendingReleases.set(session.id, pending)
    let record: Pick<SessionRecord, 'header' | 'formatStatus'> | undefined
    try {
      record = await this.ctx.get('sessionPersistence')?.stat(session.id)
    } catch (error) {
      this.ctx.logger.warn(`session-controller: reading stored Session "${session.id}" after release failed: ${errorChain(error)}`)
      return
    } finally {
      if (this.pendingReleases.get(session.id) === pending) this.pendingReleases.delete(session.id)
    }
    // Teardown disposes every Session; no client listens once this scope stops.
    if (pending.deleted || this.ctx.fiber.state !== FiberState.ACTIVE || this.ctx.sessions.get(session.id) !== undefined) return
    if (record?.header.cwd === undefined) this.ctx.emit('api-session/deleted', session.id)
    else this.ctx.emit('api-session/added', this.listState.summarizeCold(record))
  }

  /**
   * Request background activation through the existing Session Agent controller.
   * @param observation - owned lease disposed by the background task; callers retain their own lease separately.
   */
  private promote(observation: SessionObservation): void {
    const sessionId = observation.header.id
    const task = (async () => {
      using ownedObservation = observation
      const result = await this.agents.resolveObservedAgent(ownedObservation)
      if ('error' in result) this.ctx.emit('api-session/error', sessionId, result.error.message)
    })().catch((error: unknown) => {
      this.ctx.logger.error(`session-controller: background activation for "${sessionId}" failed: ${errorChain(error)}`)
    })
    this.promotions.add(task)
    void task.finally(() => { this.promotions.delete(task) })
  }

  /**
   * Resolve or resume one ordinary Session for another Host API domain.
   * @param sessionId - Session identity whose Agent owns the operation.
   * @returns the live Agent or the stable Session-domain failure.
   */
  resolveAgent(sessionId: SessionId): Promise<ApiSessionAgentResult> {
    return this.agents.resolveAgent(sessionId)
  }

  /**
   * Read all visible Session rows without resuming an Agent.
   * @param _request - reserved empty list request.
   * @param signal - cancellation for persistence reads and summary generation.
   * @returns visible Session summaries ordered by activity.
   */
  @Remote('list')
  async list(_request: SessionListRequest, signal: AbortSignal): Promise<SessionListValue> {
    const items = await this.listState.list(signal)
    return { items: items.filter(item => this.ctx.remoteAccess.allows({ kind: 'session', id: item.sessionId })) }
  }

  /**
   * Stream ranked Session search hits as the index finds them, without resuming an Agent. A
   * non-owner receives only the hits whose Session `allows()` admits; `hasMore` describes the
   * bounded result before that filtering.
   * @param request - search text, archived-Session choice, and follow-up `expanded`, `seen`, and `continuation` options.
   * @param signal - cancellation owned by the Remote stream carrier.
   * @returns authorized `matches` batches followed by one `done` frame.
   */
  @Remote({ mode: 'stream' })
  async *searchStream(request: SessionSearchStreamRequest, signal: AbortSignal): AsyncIterable<SessionSearchFrame> {
    for await (const frame of this.listState.searchStream(request, signal)) {
      if (frame.type === 'done') {
        yield frame
        continue
      }
      const items = frame.items.filter(item => this.ctx.remoteAccess.allows({ kind: 'session', id: item.sessionId }))
      if (items.length > 0) yield { type: 'matches', items }
    }
  }

  /**
   * Create one ordinary Session for a new conversation, reusing the named blank Session while it is reusable.
   * @param request - optional blank Session to reuse, location, and Agent preset.
   * @returns the created or reused Session identity and its preset when configured.
   */
  @Remote('create')
  create(request: SessionCreateRequest): Promise<SessionCreateValue> {
    return this.commands.create(request)
  }

  /**
   * Select one Session-local model after explicitly resuming the Session; save the default in the background.
   * @param request - Session identity and requested model selection.
   * @returns the normalized selection installed for the Session, without waiting for default persistence.
   */
  @Remote('selectModel')
  selectModel(request: SessionSelectModelRequest): Promise<SessionSelectModelValue> {
    return this.commands.selectModel(request)
  }

  /**
   * Rename one Session after explicitly resuming it.
   * @param request - Session identity and proposed title.
   * @returns the accepted title and durable event sequence.
   */
  @Remote('rename')
  rename(request: SessionRenameRequest): Promise<SessionRenameValue> {
    return this.commands.rename(request)
  }

  /**
   * Fork one cold-readable exact event prefix into a new Session. An omitted
   * boundary selects the latest completed-turn prefix; an open cut receives
   * synthetic fork closers.
   * @param request - source Session, optional exact inclusive event boundary, and migration preflight choice.
   * @returns the new Session identity.
   */
  @Remote('fork')
  fork(request: SessionForkRequest): Promise<SessionForkValue> {
    return this.commands.fork(request)
  }

  /**
   * Fork one Session into a live child for another Host API domain: observe the
   * source without resuming it, let `plan` choose the cut, child header fields,
   * and setup hooks, store the child, publish its Agent composed from the
   * source's Agent preset, and attach it to the source's Workspace.
   * @param sessionId - source Session.
   * @param plan - inspects the observed source and returns its fork; a refusal is thrown as a `RemoteError`.
   * @returns the new Session identity.
   * @throws {RemoteError} `session/not-found`, whatever `plan` throws, `session/fork-unavailable` when no stored
   *   event satisfies the cut, the `agent-preset/*` refusal of the source's Agent preset, `gateway/internal`, or
   *   `session/workspace-attach-failed` once the child is published.
   */
  forkSession(sessionId: SessionId, plan: ForkPlanner): Promise<SessionForkValue> {
    return this.commands.forkSession(sessionId, plan)
  }

  /**
   * Admit one prompt after explicitly resuming its Session.
   * @param request - Session identity, prompt content, source metadata, and delivery mode.
   * @param signal - caller cancellation before prompt admission begins.
   * @returns acknowledgement that the Agent accepted the prompt.
   */
  @Remote('prompt')
  async prompt(request: SessionPromptRequest, signal: AbortSignal): Promise<SessionPromptValue> {
    signal.throwIfAborted()
    if (request.content.length > 0 && !hasPromptContent(request.content)) {
      throw new RemoteError('gateway/bad-request', 'prompt content must include non-whitespace text or an attachment', {})
    }
    const clientTimeZone = request.clientTimeZone === undefined
      ? undefined
      : canonicalClientTimeZone(request.clientTimeZone)
    if (request.clientTimeZone !== undefined && clientTimeZone === undefined) {
      throw new RemoteError(
        'session/invalid-time-zone',
        'clientTimeZone must be UTC or a valid IANA Area/Location name',
        { value: request.clientTimeZone },
      )
    }
    // The caller is recorded only when it is not the owner, so owner messages keep their exact source.
    const principal = principalOf(this.ctx.invocation)
    const source: MessageSource = {
      kind: request.content.length === 0 ? 'retry' : 'user',
      rpcId: request.requestId,
      ...(clientTimeZone === undefined ? {} : { clientTimeZone }),
      ...(principal === undefined ? {} : { principal }),
    }
    return this.commands.prompt(request, source)
  }

  /**
   * Read one image from the attachment store after gateway authorization.
   * @param request - image reference and gateway permission scope; Session existence is not checked.
   * @returns the durable attachment reference and base64-encoded bytes.
   */
  @Remote('attachment')
  attachment(request: SessionAttachmentRequest): Promise<SessionAttachmentValue> {
    return this.commands.attachment(request)
  }

  /**
   * Mutate one still-pending queue occurrence, resuming a cold Agent first.
   * @param request - Session, queue item, and requested mutation.
   * @returns acknowledgement that the queue mutation was applied.
   */
  @Remote('updateQueue')
  updateQueue(request: SessionUpdateQueueRequest): Promise<SessionUpdateQueueValue> {
    return this.commands.updateQueue(request)
  }

  /**
   * Wake an idle Agent to consume its already-pending inbox in original order, resuming a cold Agent first.
   * @param request - target Session.
   * @returns acknowledgement that queue resumption was admitted.
   */
  @Remote('resumeQueue')
  resumeQueue(request: SessionResumeQueueRequest): Promise<SessionResumeQueueValue> {
    return this.commands.resumeQueue(request)
  }

  /**
   * Cancel one active Agent turn without dropping its pending inbox.
   * @param request - Session whose active Agent turn is cancelled.
   * @returns acknowledgement that cancellation was requested.
   */
  @Remote('cancel')
  cancel(request: SessionCancelRequest): SessionCancelValue {
    return this.commands.cancel(request)
  }

  /**
   * Read one cold-safe, message-aligned Session history page.
   * @param request - durable address, optional fixed cut, backward cursor, and page budget.
   * @param signal - cancellation for persistence reads.
   * @returns one chronological page with its inclusive cursor.
   */
  @Remote
  events(request: SessionPageRequest, signal: AbortSignal): Promise<SessionEventsPage> {
    return this.historyController.events(request, signal)
  }

  /**
   * Subscribe to Session events without reading a snapshot.
   * @param request - Session address.
   * @param signal - subscription cancellation.
   * @returns readiness and subsequent events, without a snapshot.
   */
  @Remote({ mode: 'stream' })
  observeEvent(request: SessionObserveEventRequest, signal: AbortSignal): AsyncIterable<SessionEventFrame> {
    return this.historyController.observeEvent(request, signal)
  }

  /**
   * Subscribe to Session projection changes.
   * @param request - target Session.
   * @param signal - subscription cancellation.
   * @returns readiness followed by one projection change frame per driven event.
   */
  @Remote({ mode: 'stream' })
  observeProjections(request: SessionProjectionsRequest, signal: AbortSignal): AsyncIterable<SessionProjectionFrame> {
    return this.historyController.observeProjections(request, signal)
  }

  /**
   * Read passive Session state.
   * @param request - target Session.
   * @param signal - read cancellation.
   * @returns current passive state.
   */
  @Remote
  state(request: SessionStateRequest, signal: AbortSignal): Promise<SessionState> {
    return this.stateController.state(request, signal)
  }

  /**
   * Subscribe to complete Session state replacements.
   * @param request - target Session.
   * @param signal - subscription cancellation.
   * @returns complete passive state replacements.
   */
  @Remote({ mode: 'stream' })
  observeState(request: SessionStateRequest, signal: AbortSignal): AsyncIterable<SessionState> {
    return this.stateController.observeState(request, signal)
  }

  /**
   * Wait for Session quiescence or pending input with bounded assistant output.
   * @param request - Session, wait bounds and output window.
   * @param signal - caller cancellation.
   * @returns stopping state and bounded assistant output.
   */
  @Remote
  wait(request: SessionWaitRequest, signal: AbortSignal): Promise<SessionWaitValue> {
    return this.stateController.wait(request, signal)
  }

  /**
   * Follow one Session log from its opening or resume cursor.
   * @param request - durable address and last committed sequence already held by the caller.
   * @param signal - cancellation owned by the Remote stream carrier.
   * @returns a complete opening snapshot followed by gap-free durable event
   *   frames and optional cursorless assistant-stream frames.
   */
  @Remote({ mode: 'stream' })
  follow(request: SessionFollowRequest, signal: AbortSignal): AsyncIterable<SessionFollowFrame> {
    return this.webController.follow(request, signal)
  }

  /**
   * Read exact projections, returning cached hints only when migration is required.
   * @param request - Session whose current values are required.
   * @param signal - cancellation for the Session read.
   * @returns a sequenced baseline, cached hints when migration is deferred, or null when absent.
   */
  @Remote('projections')
  projections(request: SessionProjectionsRequest, signal: AbortSignal): Promise<SessionProjectionsValue> {
    return this.historyController.projections(request, signal)
  }

  /**
   * Stream a complete live-control baseline followed by replacement frames.
   * @param signal - cancellation owned by the Remote stream carrier.
   * @returns one complete baseline followed by live replacement frames.
   */
  @Remote({ mode: 'stream' })
  async *control(signal: AbortSignal): AsyncIterable<SessionControlFrame> {
    for await (const frame of this.controlState.control(signal)) {
      switch (frame.type) {
        case 'baseline': {
          const projections = Object.fromEntries(Object.entries(frame.value.projections)
            .filter(([sessionId]) => this.ctx.remoteAccess.allows({ kind: 'session', id: sessionId as SessionId })))
          yield { type: 'baseline', value: { ...frame.value, projections } }
          break
        }
        case 'projection':
          if (this.ctx.remoteAccess.allows({ kind: 'session', id: frame.sessionId })) yield frame
          break
        /* v8 ignore next -- closed control-frame union. */
        default:
          assertNever(frame)
      }
    }
  }
}

export default SessionController
