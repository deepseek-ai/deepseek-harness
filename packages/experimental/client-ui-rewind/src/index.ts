/**
 * Host half of the rewind plugin: the `rewind` Remote that continues a
 * conversation from before one of its sent messages in a new Session that
 * takes the source's place, with the source archived.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { Service } from '@deepseek-ai/cordis'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-workspace'
import { forkBeforeMessage } from './fork.ts'
import type { RewindRequest, RewindResponse } from './types.ts'

export type {} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host half of the rewind plugin; its `rewind` is the `rewind` Remote namespace. */
    rewind: RewindController
  }
}

/**
 * A rewind is one Remote call: the plugin forks the source at the completed
 * prefix before the retracted message's Turn, then archives the source with
 * its running work stopped. The child is a seeded Session in the source's
 * Workspace with `origin: 'rewind'` and the source as `parentSession`, which
 * names the lineage a reader follows back through archived sources, and the
 * Chat draws no inherited-history divider in the child, as the inherited
 * history is the conversation's own; the caller titles the child and opens
 * it. The archived source keeps the retracted message and everything after
 * it. An archive that fails is logged and reported through
 * `sourceArchived: false`, leaving the source listed; the child is returned
 * either way. A request for a source whose rewind is in flight is refused, so
 * two controls or two pages cannot rewind one source at once.
 */
export default class RewindController extends TypertRemoteService {
  static inject = ['agents', 'sessionQuery', 'agentDefaultModel', 'workspaceRegistry']

  /** Sources whose rewind is in flight; a second request for one is refused until the first settles. */
  private readonly rewinding = new Set<SessionId>()
  /** Agents this plugin created, by Session id, so a deletion or unload can release them. */
  private readonly handles = new Map<SessionId, AgentHandle>()

  /** @param ctx - Host context carrying the Session query, Agent, model, and Workspace services. */
  constructor(ctx: Context) {
    super(ctx, 'rewind')
  }

  protected [Service.init](): void {
    const ctx = this.ctx
    // A disposed Agent leaves the map through `agent/disposed`, including one whose Workspace attachment failed.
    ctx.on('agent/disposed', ({ agent }) => {
      if (this.handles.get(agent.id)?.agent === agent) this.handles.delete(agent.id)
    })
    // A rewind Session is a plain root, so a deletion of it must find the Agent this plugin created.
    ctx.on('workspace/session-release', ({ sessionIds }) => this.release(sessionIds))
    ctx.effect(() => () => this.releaseAll().catch((error: unknown) => {
      ctx.logger.warn(`rewind: releasing rewind Agents on unload failed: ${String(error)}`)
    }), 'rewind: rewind Agents')
  }

  /**
   * Continue the conversation from before one sent message in a new Session that takes this one's place. The
   * child inherits the completed prefix before the message's Turn and cancels the pending input it inherits,
   * so the retracted message runs in neither Session again; once the child is published, the source is archived
   * with its running work stopped, and an archive failure is logged and reported through `sourceArchived: false`.
   * A source whose rewind is in flight is refused, so two controls or two pages cannot rewind one source at once;
   * a settled rewind leaves the source open to another.
   * @param request - source Session and the message to retract.
   * @returns the child identity and whether the source archive committed.
   * @throws {RemoteError} `session/not-found`, `gateway/bad-request` for a subagent or side-conversation source,
   * `rewind/in-flight` if a rewind of the source is already running, `session/fork-unavailable` if the message is
   * outside a Turn or has no preceding completed Turn, `session/workspace-attach-failed` after publication, or
   * `gateway/internal`.
   */
  @Remote('rewind')
  async rewind(request: RewindRequest): Promise<RewindResponse> {
    const { sessionId } = request
    if (this.rewinding.has(sessionId)) {
      throw new RemoteError('rewind/in-flight', `session "${sessionId}" is already being rewound`, { sessionId })
    }
    this.rewinding.add(sessionId)
    try {
      const child = await forkBeforeMessage(this.ctx, request, (childId, handle) => {
        this.handles.set(childId, handle)
      })
      const sourceArchived = await this.archiveSource(sessionId)
      return { ...child, sourceArchived }
    } finally {
      this.rewinding.delete(sessionId)
    }
  }

  /**
   * Release the held Agents of the rewind Sessions being deleted.
   * @param sessionIds - the deletion set.
   * @returns resolution once every held rewind Agent is disposed.
   */
  private async release(sessionIds: readonly SessionId[]): Promise<void> {
    const targets: AgentHandle[] = []
    for (const sessionId of sessionIds) {
      const handle = this.handles.get(sessionId)
      if (handle === undefined) continue
      this.handles.delete(sessionId)
      targets.push(handle)
    }
    await this.disposeAll(targets)
  }

  /** Dispose every held Agent (service shutdown). A disposed Agent leaves the map through `agent/disposed`. */
  private async releaseAll(): Promise<void> {
    const targets = [...this.handles.values()]
    this.handles.clear()
    await this.disposeAll(targets)
  }

  /**
   * Drain each Agent's subagent descendants while it is still live, then dispose it.
   * @param targets - held Agents leaving their owner.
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
        failures, `releasing the Agents of session(s) ${targets.map(handle => handle.agent.id).join(', ')} failed`,
      )
    }
  }

  /** Archive the source, stopping its running Turn, subagents, jobs, and schedules; a failure is logged. */
  private async archiveSource(sessionId: SessionId): Promise<boolean> {
    try {
      await this.ctx.workspaceRegistry.archiveSession(sessionId, { stopActivity: true })
      return true
    } catch (error: unknown) {
      this.ctx.logger.warn(`rewind: archiving session "${sessionId}" after its rewind failed: ${String(error)}`)
      return false
    }
  }
}
