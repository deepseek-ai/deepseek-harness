/**
 * Host half of the side conversation plugin: forks each side conversation at
 * its source's latest event, records it on its source Session, and projects
 * the source's list of them, which the Client half lists in the Session panel.
 */
import { Context, Service } from '@deepseek-ai/cordis'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-projection'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
// Type-only: the `workspace/session-release` dispatch.
import type {} from '@deepseek-ai/dsh-workspace'
import { forkSideConversation } from './fork.ts'
import { recordSideConversation, sideConversationsProjection } from './projection.ts'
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
    'agents', 'sessions', 'sessionProjections', 'sessionController', 'sessionQuery', 'agentDefaultModel', 'workspaceRegistry',
  ]

  private readonly handles = new Map<SessionId, AgentHandle>()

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
  async fork(request: SidechatForkRequest): Promise<SidechatForkValue> {
    // The child is published before its Workspace attachment settles; registering it here is what lets a deletion
    // in that window release its write handle, and a failed attachment removes the entry through agent/disposed.
    const { sessionId } = await forkSideConversation(this.ctx, request.sessionId, (childId, handle) => {
      this.handles.set(childId, handle)
    })
    return { sessionId }
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    const projection = await ctx.sessionProjections.register(sideConversationsProjection)
    ctx.fiber.assertActive()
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
    // A deletion releases the side conversation Agents this plugin created and
    // therefore holds, closing their write handles before the registry reserves
    // the deletion; a disposed Agent leaves the map through `agent/disposed`.
    ctx.on('agent/disposed', ({ agent }) => {
      if (this.handles.get(agent.id)?.agent === agent) this.handles.delete(agent.id)
    })
    ctx.on('workspace/session-release', ({ sessionIds }) => this.release(sessionIds))
    ctx.effect(() => () => this.releaseAll().catch((error: unknown) => {
      ctx.logger.warn(`sidechat: releasing side conversation Agents on unload failed: ${String(error)}`)
    }), 'sidechat: side conversation Agents')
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
