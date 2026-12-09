/**
 * Host half of the side conversation plugin: forks each side conversation at
 * its source's latest event, records it on its source Session, and projects
 * the source's list of them, which the Client half lists in the Session panel.
 */
import { Context, Service } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-session-projection'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { forkSideConversation } from './fork.ts'
import { recordSideConversation, sideConversationsProjection } from './projection.ts'
import { registerSidechatPrompt } from './policy.ts'
import type { SidechatForkRequest, SidechatForkValue } from './types.ts'

export type {} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host half of the side conversation plugin; its `fork` is the `sidechat` Remote namespace. */
    sidechat: SidechatController
  }
}

/**
 * Register the `sideConversations` projection and record every side conversation on its source when its
 * Agent is first created; a resumed, cleared, or compacted side conversation is already recorded. A resident
 * source receives the record at once; a cold source is resumed through the Session Controller first, as the
 * next prompt to it would. The record is appended after the creation returns, so the side conversation's own
 * creation never waits on its source, and a source that already lists the side conversation is left alone. A
 * source that cannot be resumed is logged and the side conversation stays unlisted. Pending records are drained
 * before the plugin is released.
 */
export default class SidechatController extends TypertRemoteService {
  static inject = [
    'agents', 'sessions', 'sessionProjections', 'sessionController', 'sessionQuery', 'agentDefaultModel',
    'workspaceRegistry', 'systemPrompt',
  ]

  /** @param ctx - Host context. */
  constructor(ctx: Context) {
    super(ctx, 'sidechat')
  }

  /**
   * Fork a side conversation from the source's latest stored event, a running turn included, which requires a
   * started turn. The child records the source as its `parentSession` with `origin: 'side'`, joins the source's
   * Workspace, and never runs the input its source had queued: the inherited queue is canceled before the
   * child's setup. A subagent or a side conversation cannot be the source.
   * @param request - source Session.
   * @returns the new Session identity.
   */
  @Remote('fork')
  fork(request: SidechatForkRequest): Promise<SidechatForkValue> {
    return forkSideConversation(this.ctx, request.sessionId)
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    const projection = await ctx.sessionProjections.register(sideConversationsProjection)
    ctx.fiber.assertActive()
    registerSidechatPrompt(ctx)
    const pending = new Set<Promise<void>>()
    ctx.on('agent/created', ({ agent, source: start }) => {
      const { header } = agent.session
      if (start !== 'startup' || header.origin !== 'side' || header.parentSession === undefined) return
      const source = header.parentSession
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
    ctx.effect(() => async () => { await Promise.allSettled(pending) }, 'sidechat: pending side conversation records')
  }
}
