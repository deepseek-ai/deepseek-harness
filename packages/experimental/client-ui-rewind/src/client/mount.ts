/** Mounts the `rewind` Remote, the sent-message retract action, and the root confirmation and failure overlay. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-rewind/remote'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { RewindRequest } from '../types.ts'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import {
  RetractAction, RewindOverlay, type RetractActionInjected, type RewindNotice, type RewindOverlayInjected,
} from './RetractAction.tsx'

/** Services the browser half uses; the action also waits for the `rewind` and `session` Remotes. */
export const inject = ['remote', 'slots', 'locale', 'sessions', 'uiWorkspace']

/**
 * Mount the `rewind` Remote and the retract action for the plugin's lifetime;
 * Cordis unloads the dependent action fiber before tearing down the Remote.
 * @param ctx - Client plugin lifetime with Remote, slot, locale, Session, and Workspace services.
 * @param contribution - generated `rewind` Remote definitions.
 */
export async function mountRewind(ctx: Context, contribution: TypertRemoteContribution): Promise<void> {
  await ctx.remote.$mount(contribution)
  await ctx.inject(['remote.rewind', 'remote.session', 'slots', 'locale', 'sessions', 'uiWorkspace'], registerAction)
}

/**
 * Owns confirmation state, failure notices, and in-flight retractions through
 * the `rewind` Remote, one retraction per Session at a time: a second request
 * for a Session whose retraction is in flight joins it, and the controls of
 * that Session select from {@link inFlightIds} to stay disabled together. Once
 * released, a Remote response that lands afterwards touches nothing.
 */
class Retraction {
  readonly inFlightIds = createSnapshotStore<ReadonlySet<SessionId>>(new Set())
  readonly confirmTarget = createSnapshotStore<RewindRequest | null>(null)
  readonly notice = createSnapshotStore<RewindNotice | null>(null)
  private serial = 0
  private closed = false
  private readonly inFlight = new Map<SessionId, Promise<boolean>>()
  /** Waits for the Host's announcement of a created child, released at disposal. */
  private readonly waiting = new Set<() => void>()

  /** @param ctx - Client scope that holds the `rewind` and `session` Remotes. */
  constructor(private readonly ctx: Context) {}

  /** Stop handing children over; a rewind already issued settles on the Host without further effect here. */
  dispose(): void {
    this.closed = true
    this.confirmTarget.set(null)
    this.notice.set(null)
    for (const release of this.waiting) release()
  }

  /** Read the release state again after each await, as disposal may land during any of them. */
  private released(): boolean {
    return this.closed
  }

  /** Open confirmation for `messageId` unless disposed or `sessionId` already has a retraction in flight. */
  request(sessionId: SessionId, messageId: MessageId): void {
    if (this.released() || this.inFlight.has(sessionId)) return
    this.confirmTarget.set({ sessionId, messageId })
  }

  /** Dismiss the confirmation dialog while its Session has no retraction in flight. */
  cancel(): void {
    const target = this.confirmTarget.getSnapshot()
    if (target === null || this.inFlight.has(target.sessionId)) return
    this.confirmTarget.set(null)
  }

  /** Run the pending confirmation's retraction, closing the dialog when it settles. */
  confirm(): Promise<boolean> {
    const target = this.confirmTarget.getSnapshot()
    if (target === null) return Promise.resolve(false)
    return this.retract(target.sessionId, target.messageId)
  }

  /** Clear the displayed failure Toast. */
  dismissNotice(): void {
    this.notice.set(null)
  }

  /**
   * Rewind the Session to before the message, give the child the source's
   * current title as the Branch action titles its child, retry archiving the
   * source when the Host archive failed, and open the child once the Client
   * lists it, unless the main view moved to another Session meanwhile, which
   * keeps that Session with the child listed. A child whose Workspace
   * attachment failed is published, so it opens as well. A message without a
   * preceding completed Turn publishes the `noTurn` Toast; any other Remote
   * refusal logs an error and publishes the `failed` Toast.
   * @param sessionId - source conversation.
   * @param messageId - the retracted message.
   * @returns whether the child opened.
   */
  retract(sessionId: SessionId, messageId: MessageId): Promise<boolean> {
    const running = this.inFlight.get(sessionId)
    if (running !== undefined) return running
    const task = this.run(sessionId, messageId).finally(() => {
      this.inFlight.delete(sessionId)
      this.inFlightIds.set(new Set(this.inFlight.keys()))
      if (this.confirmTarget.getSnapshot()?.sessionId === sessionId) {
        this.confirmTarget.set(null)
      }
    })
    this.inFlight.set(sessionId, task)
    this.inFlightIds.set(new Set(this.inFlight.keys()))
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
      const unavailable = result.error.code === 'session/fork-unavailable'
      this.notice.set({ serial: ++this.serial, key: unavailable ? 'noTurn' : 'failed' })
      if (!unavailable) ctx.logger.error(`rewind: session "${sessionId}" was not rewound`, result.error)
      return false
    }
    if (result.ok && !result.value.sourceArchived) {
      await ctx.uiWorkspace.archiveSession(sessionId, { stopActivity: true }).catch((error: unknown) => {
        if (!this.released()) ctx.logger.error(`rewind: source "${sessionId}" could not be archived`, error)
      })
      if (this.released()) return false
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
 * Register the dictionaries, the root confirmation and failure overlay, and the
 * sent-message retract action backed by one scope-owned {@link Retraction}.
 * @param ctx - Client scope that holds the `rewind` and `session` Remotes.
 */
function registerAction(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'rewind: dictionaries')
  const retraction = new Retraction(ctx)
  ctx.effect(() => () => { retraction.dispose() }, 'rewind: in-flight retractions')
  ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'rewind.overlay', locale: NS,
    inject: (): RewindOverlayInjected => ({
      hooks: {
        confirmTarget: retraction.confirmTarget,
        retracting: retraction.inFlightIds,
        notice: retraction.notice,
      },
      confirm: () => retraction.confirm(),
      cancel: () => { retraction.cancel() },
      dismissNotice: () => { retraction.dismissNotice() },
    }),
  }, RewindOverlay)), 'rewind: confirmation and failure overlay')
  ctx.effect(() => ctx.slots.inject('conversation.chat.user-actions', () => ctx.slots.register({
    name: 'conversation.chat.user-actions', id: 'rewind-retract', order: 90, locale: NS,
    inject: (sessionId): RetractActionInjected => ({
      hooks: { retracting: retraction.inFlightIds },
      requestRetract: (messageId) => { retraction.request(sessionId, messageId) },
    }),
  }, RetractAction)), 'rewind: retract action')
}
