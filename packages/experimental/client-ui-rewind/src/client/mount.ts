/** Mounts the `rewind` Remote and the sent-message retract action; the entry supplies the generated Remote definitions. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-rewind/remote'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { RetractAction, type RetractActionInjected } from './RetractAction.tsx'

/** Services the browser half uses; the action also waits for the `rewind` and `session` Remotes. */
export const inject = ['remote', 'slots', 'locale', 'sessions', 'uiWorkspace']

/**
 * Mount the `rewind` Remote and the retract action for the plugin's lifetime,
 * withdrawing the action before the Remote.
 * @param ctx - Client plugin lifetime with Remote, slot, locale, Session, and Workspace services.
 * @param contribution - generated `rewind` Remote definitions.
 * @returns disposer joining action and Remote withdrawal.
 */
export async function mountRewind(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.rewind', 'remote.session', 'slots', 'locale', 'sessions', 'uiWorkspace'], registerAction)
  try { await ui } catch (error) { await ui.dispose(); await unmountRemote(); throw error }
  return async () => { await ui.dispose(); await unmountRemote() }
}

/**
 * Retracts through the `rewind` Remote and hands the child to the main area,
 * one retraction per Session at a time: a second request for a Session
 * whose retraction is in flight joins it, and the controls of that Session
 * read the in-flight state to stay disabled together. Once released, a
 * Remote response that lands afterwards touches nothing.
 */
class Retraction {
  private closed = false
  private readonly inFlight = new Map<SessionId, Promise<boolean>>()
  private readonly listeners = new Set<() => void>()
  /** Waits for the Host's announcement of a created child, released at disposal. */
  private readonly waiting = new Set<() => void>()

  /** @param ctx - Client scope that holds the `rewind` and `session` Remotes. */
  constructor(private readonly ctx: Context) {}

  /** Stop handing children over; a rewind already issued settles on the Host without further effect here. */
  dispose(): void {
    this.closed = true
    for (const release of this.waiting) release()
  }

  /**
   * Whether a retraction of the Session is in flight.
   * @param sessionId - the Session a control belongs to.
   * @returns true from the request until it settles, however many controls asked.
   */
  pending(sessionId: SessionId): boolean {
    return this.inFlight.has(sessionId)
  }

  /**
   * Follow in-flight changes of every Session.
   * @param listener - called after a retraction starts or settles.
   * @returns the unsubscribe.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Read the release state again after each await, as disposal may land during any of them. */
  private released(): boolean {
    return this.closed
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener()
  }

  /**
   * Rewind the Session to before the message, give the child the source's
   * current title as the Branch action titles its child, and open it once the
   * Client lists it, unless the main view moved to another Session meanwhile,
   * which keeps that Session with the child listed. A child whose Workspace
   * attachment failed is published, so it opens as well. A refusal or a
   * refused title is logged. A request for a Session whose retraction is in flight
   * returns that retraction's outcome instead of asking the Host again.
   * @param sessionId - source conversation.
   * @param messageId - the retracted message.
   * @returns whether the child opened.
   */
  retract(sessionId: SessionId, messageId: MessageId): Promise<boolean> {
    const running = this.inFlight.get(sessionId)
    if (running !== undefined) return running
    const task = this.run(sessionId, messageId).finally(() => {
      this.inFlight.delete(sessionId)
      this.notify()
    })
    this.inFlight.set(sessionId, task)
    this.notify()
    return task
  }

  private async run(sessionId: SessionId, messageId: MessageId): Promise<boolean> {
    const { ctx } = this
    const title = ctx.sessions.list.getSnapshot().byId[sessionId]?.title
    const result = await ctx.remote.rewind.rewind({ sessionId, messageId })
    if (this.released()) return false
    let childId: SessionId
    if (result.ok) {
      childId = result.value.sessionId
    } else if (result.error.code === 'session/workspace-attach-failed') {
      childId = result.error.details.sessionId
      ctx.logger.error(`rewind: session "${sessionId}" was rewound into an unattached child`, result.error)
    } else {
      ctx.logger.error(`rewind: session "${sessionId}" was not rewound`, result.error)
      return false
    }
    if (title !== undefined) {
      const renamed = await ctx.remote.session.rename({ sessionId: childId, title })
      if (this.released()) return false
      if (!renamed.ok) ctx.logger.error(`rewind: child "${childId}" keeps its inherited title`, renamed.error)
    }
    await this.listed(childId)
    if (this.released()) return false
    // The child replaces the source on screen only while the main view still shows the source: a response
    // that lands after the user moved to another Session leaves that Session open, with the child listed.
    const viewed = this.viewed()
    if (viewed !== undefined && viewed !== sessionId && viewed !== childId) {
      ctx.logger.info(`rewind: child "${childId}" of "${sessionId}" is listed; the main view moved to "${viewed}" meanwhile`)
      return true
    }
    ctx.uiWorkspace.openSession(childId)
    return true
  }

  /** The Session the main view shows, marked by its `mainView` retention; undefined with none, as after an archive. */
  private viewed(): SessionId | undefined {
    return Object.values(this.ctx.sessions.list.getSnapshot().byId).find(row => (row.retainedBy.mainView ?? 0) > 0)?.id
  }

  /* jscpd:ignore-start -- the wait matches the side conversation's, whose control is private to it. */
  /**
   * Wait until the Client lists the child, which opening it requires. The Host announces the child over its
   * event stream, which has no order against the rewind response, so the announcement may land after the
   * response; disposal releases the wait.
   */
  private listed(childId: SessionId): Promise<void> {
    const { list } = this.ctx.sessions
    if (list.getSnapshot().byId[childId] !== undefined) return Promise.resolve()
    return new Promise((resolve) => {
      const release = (): void => { unsubscribe(); this.waiting.delete(release); resolve() }
      const unsubscribe = list.subscribe(() => { if (list.getSnapshot().byId[childId] !== undefined) release() })
      this.waiting.add(release)
    })
  }
  /* jscpd:ignore-end */
}

/**
 * Register the dictionaries and the action, whose injected verb retracts through one {@link Retraction}
 * released with the scope and whose injected state keeps a Session's controls disabled together.
 * @param ctx - Client scope that holds the `rewind` and `session` Remotes.
 */
function registerAction(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'rewind: dictionaries')
  const retraction = new Retraction(ctx)
  ctx.effect(() => () => { retraction.dispose() }, 'rewind: in-flight retractions')
  ctx.effect(() => ctx.slots.inject('conversation.chat.user-actions', () => ctx.slots.register({
    name: 'conversation.chat.user-actions', id: 'rewind-retract', order: 90, locale: NS,
    inject: (sessionId): RetractActionInjected => ({
      retract: messageId => retraction.retract(sessionId, messageId),
      pending: () => retraction.pending(sessionId),
      subscribe: listener => retraction.subscribe(listener),
    }),
  }, RetractAction)), 'rewind: retract action')
}
