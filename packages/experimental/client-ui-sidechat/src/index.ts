/**
 * Host half of the side conversation plugin: forks each side conversation at
 * its source's latest event, records it on its source Session, and projects
 * the source's list of them, which the Client half lists in the Session panel.
 */
import { Context, FiberState, Service, type Fiber } from '@deepseek-ai/cordis'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
// Type-only: the `workspace/session-release` dispatch.
import type {} from '@deepseek-ai/dsh-workspace'
import { forkSideConversation } from './fork.ts'
import { recordSideConversation, sideConversationsProjection, type SideConversationsState } from './projection.ts'
import { registerSidechatPrompt } from './policy.ts'
import { deleteUnusedSideConversation, isSideUsageEvent } from './unused.ts'
import type {
  SidechatDeleteUnusedRequest,
  SidechatDeleteUnusedValue,
  SidechatForkRequest,
  SidechatForkValue,
} from './types.ts'

export type {} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host half of the side conversation plugin; its `fork` is the `sidechat` Remote namespace. */
    sidechat: SidechatController
  }
}

const DEFAULT_TITLE_PREFIX = 'Side conversation'

function resolveTitlePrefix(titlePrefix: string | undefined): string {
  const trimmed = titlePrefix?.trim()
  return trimmed === undefined || trimmed === '' ? DEFAULT_TITLE_PREFIX : trimmed
}

/**
 * Register the `sideConversations` projection and `sidechat:policy` prompt section, and record each side conversation
 * on its source upon its first post-fork turn, user message, logged command, compaction, or admitted user prompt so
 * unused side tabs stay out of the source's Session panel until used. A resident source receives the record at once;
 * a cold source is resumed through the Session Controller first, as the next prompt to it would. A source that already
 * lists the side conversation is left alone, and a source that cannot be resumed is logged while the side conversation
 * stays unlisted. Unload stops new `fork`, `deleteUnused`, and `session/event` admissions, drains in-flight forks
 * and pending source records, and releases the projection last.
 */
export default class SidechatController extends TypertRemoteService {
  static inject = [
    'agents', 'sessions', 'sessionProjections', 'sessionController', 'sessionQuery', 'agentDefaultModel',
    'workspaceRegistry', 'systemPrompt',
  ]

  private readonly serviceCtx: Context
  private readonly ownerFiber: Fiber
  private readonly sourceChains = new Map<SessionId, Promise<unknown>>()
  private readonly handles = new Map<SessionId, AgentHandle>()

  /** @param ctx - Host context. */
  constructor(ctx: Context) {
    super(ctx, 'sidechat')
    this.serviceCtx = ctx
    this.ownerFiber = ctx.fiber
  }

  /**
   * Fork a side conversation from the source's latest stored event, a running turn included, which requires a
   * started turn. Concurrent forks of the same source run in arrival order so numbered initial titles never
   * collide. The child records the source as its `parentSession` with `origin: 'side'`, joins the source's
   * Workspace, and never runs the input its source had queued: the inherited queue is canceled before the
   * child's setup. A subagent or a side conversation cannot be the source.
   * @param request - source Session and optional localized title prefix.
   * @returns the new Session identity.
   */
  @Remote('fork')
  fork(request: SidechatForkRequest): Promise<SidechatForkValue> {
    if (!this.active()) {
      return Promise.reject(new RemoteError('gateway/cancelled', 'sidechat service is unloading', {}))
    }
    const titlePrefix = resolveTitlePrefix(request.titlePrefix)
    const previous = this.sourceChains.get(request.sessionId) ?? Promise.resolve()
    const run = previous.then(() => {
      if (!this.active()) {
        throw new RemoteError('gateway/cancelled', 'sidechat service is unloading', {})
      }
      // The child is published before its Workspace attachment settles; keeping its handle here is what lets a
      // deletion in that window release its write handle, and a failed attachment disposes it before the error.
      return forkSideConversation(this.serviceCtx, request.sessionId, titlePrefix, (childId, handle) => {
        this.handles.set(childId, handle)
      }).then(({ sessionId }) => ({ sessionId }))
    })
    const settled = run.then(() => undefined, () => undefined)
    this.sourceChains.set(request.sessionId, settled)
    void settled.finally(() => {
      if (this.sourceChains.get(request.sessionId) === settled) this.sourceChains.delete(request.sessionId)
    })
    return run
  }

  /**
   * Permanently delete a side conversation when its post-fork Host log contains no usage event; an archived or
   * deleting side conversation, a backend without Session deletion, and a side conversation another process holds
   * are left as they are.
   * @param request - side conversation Session identity.
   * @returns whether the side conversation was deleted.
   */
  @Remote('deleteUnused')
  deleteUnused(request: SidechatDeleteUnusedRequest): Promise<SidechatDeleteUnusedValue> {
    if (!this.active()) {
      return Promise.reject(new RemoteError('gateway/cancelled', 'sidechat service is unloading', {}))
    }
    return deleteUnusedSideConversation(this.serviceCtx, request.sessionId)
  }

  private active(): boolean {
    return this.ownerFiber.state === FiberState.ACTIVE
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    let projection!: ProjectionHandle<SideConversationsState>
    const stateOwner = ctx.plugin({
      name: 'sidechat-projection',
      apply: async (scope: Context) => {
        projection = await scope.sessionProjections.register(sideConversationsProjection)
      },
    })
    await stateOwner
    this.ownerFiber.assertActive()
    registerSidechatPrompt(ctx)
    const sourceChains = this.sourceChains
    const recordChains = new Map<SessionId, Promise<void>>()
    const inFlightChildren = new Set<SessionId>()
    const onSessionEvent = ctx.on('session/event', (session, event) => {
      const { header } = session
      if (header.origin !== 'side' || header.parentSession === undefined || !isSideUsageEvent(event)) return
      const source = header.parentSession
      if (inFlightChildren.has(header.id)) return
      const residentSource = ctx.sessions.get(source)
      if (residentSource !== undefined && projection.stateOf(residentSource).ids.includes(header.id)) return
      inFlightChildren.add(header.id)
      const previous = recordChains.get(source) ?? Promise.resolve()
      const task = previous.then(async () => {
        await Promise.resolve()
        let resident = ctx.sessions.get(source)
        if (resident === undefined) {
          const resolved = await ctx.sessionController.resolveAgent(source)
          if ('error' in resolved) throw resolved.error
          resident = resolved.agent.session
        }
        if (projection.stateOf(resident).ids.includes(header.id)) return
        recordSideConversation(resident, header)
      }).catch((error: unknown) => {
        ctx.logger.warn(`sidechat: recording side conversation "${header.id}" on "${source}" failed: ${String(error)}`)
      }).finally(() => {
        inFlightChildren.delete(header.id)
        if (recordChains.get(source) === task) recordChains.delete(source)
      })
      recordChains.set(source, task)
    })
    // `ctx.effect` invokes generator cleanups in reverse yield order:
    // 1. unsubscribe `onSessionEvent` and drain in-flight `sourceChains`
    // 2. drain `recordChains` source-record writes while `projection` stays registered
    // 3. dispose `stateOwner` to release `projection`
    ctx.effect(function* () {
      yield stateOwner.dispose
      yield async () => {
        while (recordChains.size > 0) await Promise.allSettled([...recordChains.values()])
      }
      yield async () => {
        while (sourceChains.size > 0) await Promise.allSettled([...sourceChains.values()])
      }
      yield onSessionEvent
    }, 'sidechat: drain forks and pending records before releasing projection')
    ctx.effect(() => () => this.releaseAll().catch((error: unknown) => {
      ctx.logger.warn(`sidechat: releasing side conversation Agents on unload failed: ${String(error)}`)
    }), 'sidechat: side conversation Agents')
    // A deletion releases the side conversation Agents this plugin created and therefore
    // holds, closing their write handles before the registry reserves the deletion; a
    // disposed Agent leaves the map through `agent/disposed`.
    ctx.on('agent/disposed', ({ agent }) => {
      if (this.handles.get(agent.id)?.agent === agent) this.handles.delete(agent.id)
    })
    ctx.on('workspace/session-release', ({ sessionIds }) => this.release(sessionIds))
  }

  /**
   * Release the held Agents of the side conversations being deleted.
   * @param sessionIds - the deletion set.
   * @returns resolution once every held side conversation Agent is disposed.
   * @throws {AggregateError} naming the drain and disposal failures; every Agent is still disposed.
   */
  private async release(sessionIds: readonly SessionId[]): Promise<void> {
    const targets = sessionIds.flatMap((sessionId) => {
      const handle = this.handles.get(sessionId)
      if (handle === undefined) return []
      this.handles.delete(sessionId)
      return [handle]
    })
    await this.disposeAll(targets)
  }

  /** Release every held side conversation Agent, for plugin unload. */
  private async releaseAll(): Promise<void> {
    const targets = [...this.handles.values()]
    this.handles.clear()
    await this.disposeAll(targets)
  }

  /**
   * Drain each Agent's subagent descendants while it is still live, then dispose it, which stops its turn,
   * cancels its owned background work, and closes its write handle.
   * @param targets - handles the map no longer holds.
   * @returns resolution once every Agent is disposed.
   * @throws {AggregateError} naming the drain and disposal failures; every Agent is still disposed.
   */
  private async disposeAll(targets: readonly AgentHandle[]): Promise<void> {
    if (targets.length === 0) return
    const failures: unknown[] = []
    try {
      await this.ctx.get('subagents')?.drainDescendants(targets.map(handle => handle.agent))
    } catch (error: unknown) {
      failures.push(error)
    }
    for (const result of await Promise.allSettled(targets.map(handle => handle.dispose()))) {
      if (result.status === 'rejected') failures.push(result.reason)
    }
    if (failures.length > 0) {
      throw /* plain-error: Groups independent release failures; the Workspace registry only logs them. */ new AggregateError(
        failures, 'releasing the side conversation Agents failed',
      )
    }
  }
}
