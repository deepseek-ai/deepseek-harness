/**
 * Host half of the side conversation plugin: forks each side conversation at
 * its source's latest event, records it on its source Session, and projects
 * the source's list of them, which the Client half lists in the Session panel.
 */
import { Context, Service } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { forkSideConversation } from './fork.ts'
import { recordSideConversation, sideConversationsProjection } from './projection.ts'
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
 * stays unlisted. Unload stops new `fork`, `deleteUnused`, and `session/event` admissions and drains in-flight
 * forks, deletions, and pending source records before releasing the projection.
 */
export default class SidechatController extends TypertRemoteService {
  static inject = [
    'sessions', 'sessionProjections', 'sessionController', 'sessionQuery', 'workspaceRegistry', 'systemPrompt',
  ]

  private readonly serviceCtx: Context
  private readonly signal: AbortSignal
  private readonly sourceChains = new Map<SessionId, Promise<unknown>>()

  /** @param ctx - Host context. */
  constructor(ctx: Context) {
    super(ctx, 'sidechat')
    this.serviceCtx = ctx
    this.signal = ctx.fiber.signal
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
    if (!this.isCurrent()) {
      return Promise.reject(new RemoteError('gateway/cancelled', 'sidechat service is unloading', {}))
    }
    const titlePrefix = resolveTitlePrefix(request.titlePrefix)
    const previous = this.sourceChains.get(request.sessionId)
    const run = this.serviceCtx.fiber.task<SidechatForkValue>(async () => {
      await previous
      if (!this.isCurrent()) {
        throw new RemoteError('gateway/cancelled', 'sidechat service is unloading', {})
      }
      return forkSideConversation(this.serviceCtx, request.sessionId, titlePrefix)
    })
    const settled = run.then(() => undefined, () => undefined)
    this.sourceChains.set(request.sessionId, settled)
    void settled.finally(() => {
      if (this.sourceChains.get(request.sessionId) === settled) this.sourceChains.delete(request.sessionId)
    })
    return run
  }

  /**
   * Permanently delete a side conversation when its post-fork Host log contains no usage event; an archived side
   * conversation, a backend without Session deletion, and a side conversation that is not released in time or that
   * another process holds are left as they are.
   * @param request - side conversation Session identity.
   * @returns whether the side conversation was deleted.
   */
  @Remote('deleteUnused')
  deleteUnused(request: SidechatDeleteUnusedRequest): Promise<SidechatDeleteUnusedValue> {
    if (!this.isCurrent()) {
      return Promise.reject(new RemoteError('gateway/cancelled', 'sidechat service is unloading', {}))
    }
    return this.serviceCtx.fiber.task<SidechatDeleteUnusedValue>(() => deleteUnusedSideConversation(this.serviceCtx, request.sessionId))
  }

  private isCurrent(): boolean {
    return this.serviceCtx.fiber.signal === this.signal
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    const projection = await ctx.sessionProjections.register(sideConversationsProjection)
    registerSidechatPrompt(ctx)
    const recordChains = new Map<SessionId, Promise<void>>()
    const inFlightChildren = new Set<SessionId>()
    ctx.on('session/event', (session, event) => {
      const { header } = session
      if (header.origin !== 'side' || header.parentSession === undefined || !isSideUsageEvent(event)) return
      // The listener can receive usage during loading and while earlier tasks drain.
      if (!ctx.fiber.isLive) return
      const source = header.parentSession
      if (inFlightChildren.has(header.id)) return
      const residentSource = ctx.sessions.get(source)
      if (residentSource !== undefined && projection.stateOf(residentSource).ids.includes(header.id)) return
      inFlightChildren.add(header.id)
      const previous = recordChains.get(source)
      const task = ctx.fiber.task<void>(async () => {
        await previous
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
  }
}
