/**
 * Host half of the side conversation plugin: forks each side conversation at
 * its source's latest event, records it on its source Session, and projects
 * the source's list of them, which the Client half lists in the Session panel.
 */
import { Context, FiberState, Service, type Fiber } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { forkSideConversation } from './fork.ts'
import { recordSideConversation, sideConversationsProjection, type SideConversationsState } from './projection.ts'
import { registerSidechatPrompt } from './policy.ts'
import type { SidechatForkRequest, SidechatForkValue } from './types.ts'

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
 * Register the `sideConversations` projection and `sidechat:policy` prompt section, and record every side conversation
 * on its source when its Agent is first created; a resumed, cleared, or compacted side conversation is already
 * recorded. A resident source receives the record at once; a cold source is resumed through the Session Controller
 * first, as the next prompt to it would. The record is appended after the creation returns, so the side conversation's
 * own creation never waits on its source, and a source that already lists the side conversation is left alone. A source
 * that cannot be resumed is logged and the side conversation stays unlisted. Unload stops new `fork` and external
 * `agent/created` admissions, drains already-admitted forks first so their `agent/created` events record on the source,
 * unsubscribes `agent/created`, drains pending source records, and releases the projection last.
 */
export default class SidechatController extends TypertRemoteService {
  static inject = [
    'agents', 'sessions', 'sessionProjections', 'sessionController', 'sessionQuery', 'agentDefaultModel',
    'workspaceRegistry', 'systemPrompt',
  ]

  private readonly ownerFiber: Fiber
  private readonly sourceChains = new Map<SessionId, Promise<unknown>>()

  /** @param ctx - Host context. */
  constructor(ctx: Context) {
    super(ctx, 'sidechat')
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
      return forkSideConversation(this.ctx, request.sessionId, titlePrefix)
    })
    const settled = run.then(() => undefined, () => undefined)
    this.sourceChains.set(request.sessionId, settled)
    void settled.finally(() => {
      if (this.sourceChains.get(request.sessionId) === settled) this.sourceChains.delete(request.sessionId)
    })
    return run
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
    const pending = new Set<Promise<void>>()
    const onCreated = ctx.on('agent/created', ({ agent, source: start }) => {
      const { header } = agent.session
      if (start !== 'startup' || header.origin !== 'side' || header.parentSession === undefined) return
      const source = header.parentSession
      if (!this.active() && !sourceChains.has(source)) return
      const task = (async () => {
        await Promise.resolve()
        let resident = ctx.sessions.get(source)
        if (resident === undefined) {
          const resolved = await ctx.sessionController.resolveAgent(source)
          if ('error' in resolved) throw resolved.error
          resident = resolved.agent.session
        }
        if (projection.stateOf(resident).ids.includes(header.id)) return
        recordSideConversation(resident, header)
      })().catch((error: unknown) => {
        ctx.logger.warn(`sidechat: recording side conversation "${header.id}" on "${source}" failed: ${String(error)}`)
      })
      pending.add(task)
      void task.finally(() => { pending.delete(task) })
    })
    // `ctx.effect` invokes generator cleanups in reverse yield order:
    // 1. drain in-flight `sourceChains` while `onCreated` still listens for their created Agents
    // 2. unsubscribe `onCreated`
    // 3. drain `pending` source-record writes while `projection` stays registered
    // 4. dispose `stateOwner` to release `projection`
    ctx.effect(function* () {
      yield stateOwner.dispose
      yield async () => {
        while (pending.size > 0) await Promise.allSettled([...pending])
      }
      yield onCreated
      yield async () => {
        while (sourceChains.size > 0) await Promise.allSettled([...sourceChains.values()])
      }
    }, 'sidechat: drain forks and pending records before releasing projection')
  }
}
