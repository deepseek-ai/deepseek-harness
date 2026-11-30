/** Client ownership of side creation and its outcome notice. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-ui-sidechat/remote'
import { sidechatAddress } from './resource.ts'

/** Transient outcome rendered by the root overlay; `serial` restarts the Toast for a repeated notice. */
export interface SidechatNotice { readonly serial: number; readonly key: 'createFailed' | 'noTurn' | 'subagentSource' | 'sideSource' }

/* jscpd:ignore-start -- the numbering matches the Session Controller Client's fork, whose helpers are
 * private to it; the side conversation numbers its child like an ordinary fork. */
/**
 * Increment a trailing fork number while preserving its half-width or
 * full-width parentheses; an unnumbered title starts with ` (1)`.
 */
function incrementedTitle(title: string): string {
  const ascii = /^(.*?)\((\d+)\)$/u.exec(title)
  if (ascii?.[1] !== undefined && ascii[2] !== undefined) {
    return `${ascii[1]}(${BigInt(ascii[2]) + 1n})`
  }
  const fullWidth = /^(.*?)（(\d+)）$/u.exec(title)
  if (fullWidth?.[1] !== undefined && fullWidth[2] !== undefined) {
    return `${fullWidth[1]}（${BigInt(fullWidth[2]) + 1n}）`
  }
  return `${title} (1)`
}

/** Increment the fork number until the candidate is not taken, as the ordinary fork numbers its child. */
function increasedForkTitle(title: string, taken: ReadonlySet<string>): string {
  let next = incrementedTitle(title)
  while (taken.has(next)) next = incrementedTitle(next)
  return next
}
/* jscpd:ignore-end */

/** Forks through the `sidechat` Remote and opens the child beside the Session that was on screen when the user asked. */
export class SidechatControl {
  /** Latest outcome notice, retained across conversation navigation until dismissed. */
  readonly notice = createSnapshotStore<SidechatNotice | null>(null)
  private serial = 0
  private closed = false
  /** Titles this control assigned, counted as taken before the Host's title frames reach the list. */
  private readonly assigned = new Set<string>()
  /** Waits for the Host's announcement of a created child, released at disposal. */
  private readonly waiting = new Set<() => void>()

  /** @param ctx - Client Remote, Session and right-Sidebar services. */
  constructor(private readonly ctx: Context) {}

  /**
   * Fork through `sidechat.fork`, which cuts at the source's latest event, a running Turn included, and open the
   * child in the right Sidebar of the Session on screen. A subagent source reports that it cannot start a side
   * conversation: its child would inherit the delegated approval policy and preset without the delegation
   * itself. A side conversation reports the same: side conversations do not nest, so a side conversation's
   * source is the main conversation that lists it. The Host refuses both sources as well. It also refuses a
   * source without a started Turn, which the notice reports as having no started turn. The child records
   * `origin: 'side'`, which keeps it out of the left Sidebar, and receives a numbered title like an ordinary
   * fork. Every other call forks.
   * @param sessionId - source conversation.
   */
  fork(sessionId: SessionId): void {
    const main = this.ctx.sidebarRight.mounted.getSnapshot()
    if (main === undefined) {
      this.ctx.logger.warn('Side conversation not created: no conversation is on screen')
      return
    }
    const origin = this.ctx.sessions.list.getSnapshot().byId[sessionId]?.origin
    if (origin === 'subagent' || origin === 'side') {
      this.notice.set({ serial: ++this.serial, key: origin === 'subagent' ? 'subagentSource' : 'sideSource' })
      return
    }
    void this.create(sessionId, main)
  }

  /** Stop publishing results; a fork already issued settles on the Host without further effect here. */
  dispose(): void {
    this.closed = true
    for (const release of this.waiting) release()
  }

  /** Clear the displayed failure. */
  dismiss(): void {
    this.notice.set(null)
  }

  private async create(sessionId: SessionId, main: SessionId): Promise<void> {
    const sourceTitle = this.ctx.sessions.list.getSnapshot().byId[sessionId]?.title
    const result = await this.ctx.remote.sidechat.fork({ sessionId })
    if (result.ok) {
      await this.open(result.value.sessionId, main, sourceTitle)
      return
    }
    const { error } = result
    // A child whose Workspace attachment failed is published, so it still opens.
    if (error.code === 'session/workspace-attach-failed') {
      this.ctx.logger.error('Side conversation setup failed after creation', error)
      await this.open(error.details.sessionId, main, sourceTitle)
      return
    }
    const unavailable = error.code === 'session/fork-unavailable'
    if (!this.closed) this.notice.set({ serial: ++this.serial, key: unavailable ? 'noTurn' : 'createFailed' })
    if (!unavailable) this.ctx.logger.error('Side conversation creation failed', error)
  }

  /**
   * Number the child's title after the source's, skipping numbers that Host-listed titles or this control's
   * earlier assignments already use, then open it once the Client lists it. A refused rename is logged and the
   * child still opens.
   */
  private async open(childId: SessionId, main: SessionId, sourceTitle: string | undefined): Promise<void> {
    if (sourceTitle !== undefined) {
      const list = this.ctx.sessions.list.getSnapshot()
      const taken = new Set([...this.assigned, ...list.ids.flatMap(id => list.byId[id]?.title ?? [])])
      const title = increasedForkTitle(sourceTitle, taken)
      this.assigned.add(title)
      const renamed = await this.ctx.remote.session.rename({ sessionId: childId, title })
      if (!renamed.ok) this.ctx.logger.error('Side conversation setup failed after creation', renamed.error)
    }
    await this.listed(childId)
    // A released main Session store makes the open a no-op; the stored child then has no left sidebar row.
    if (!this.closed) this.ctx.sidebarRight.openResourceIn(main, sidechatAddress(childId))
  }

  /**
   * Wait until the Client lists the child, which the tab's `retain` requires. The Host announces the child over its
   * event stream, which has no order against the fork response, so the announcement, or a list refresh after it,
   * may land after the response; disposal releases the wait.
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
}
