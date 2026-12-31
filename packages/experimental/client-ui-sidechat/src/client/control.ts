/** Client ownership of side creation, row menu actions, the rename dialog and outcome notices. */
import { flushSync } from 'react-dom'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SidebarRightPlacement, SidebarRightTarget, TabRecord } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-ui-sidechat/remote'
import type { NS } from './locales.ts'
import { parseSidechatAddress, sidechatAddress } from './resource.ts'
import type { SidechatMenuTarget } from './section.tsx'

/** Locale keys that {@link SidechatNotice} renders as a top-level Toast. */
export type SidechatNoticeKey =
  | 'createFailed'
  | 'noTurn'
  | 'subagentSource'
  | 'sideSource'
  | 'sessionIdCopied'
  | 'sessionIdCopyFailed'
  | 'insertUnavailable'

/** Transient outcome rendered by the root overlay; `serial` restarts the Toast for a repeated notice. */
export interface SidechatNotice {
  readonly serial: number
  readonly key: SidechatNoticeKey
  readonly tone?: 'success' | undefined
}

/** Pending side conversation rename opened from a Session panel row. */
export interface SidechatRenameTarget {
  readonly sessionId: SessionId
  readonly title: string
}

/** Placement or deferred placement resolver evaluated once the forked child is ready to open. */
export type SidechatPlacement = SidebarRightPlacement | (() => SidebarRightPlacement)

/** Forks through the `sidechat` Remote, opens the child beside the active Session, and runs row menu actions. */
export class SidechatControl {
  /** Latest outcome notice, retained across conversation navigation until dismissed. */
  readonly notice = createSnapshotStore<SidechatNotice | null>(null)
  /** Active rename modal target, or null while closed. */
  readonly renameTarget = createSnapshotStore<SidechatRenameTarget | null>(null)
  private serial = 0
  private closed = false
  /** Waits for the Host's announcement of a created child, released at disposal. */
  private readonly waiting = new Set<() => void>()

  /**
   * @param ctx - Client Remote, Session, Workspace and right-Sidebar services.
   * @param t - localized `sidechat` translator.
   */
  constructor(
    private readonly ctx: Context,
    private readonly t: PropsLocale<typeof NS>['t'],
  ) {}

  /**
   * Fork through `sidechat.fork`, which cuts at the source's latest event, a running Turn included, and open the
   * child in the right Sidebar of the Session on screen. A subagent source reports that it cannot start a side
   * conversation: its child would inherit the delegated approval policy and preset without the delegation
   * itself. A side conversation reports the same: side conversations do not nest, so a side conversation's
   * source is the main conversation that lists it. The Host refuses both sources as well. It also refuses a
   * source without a started Turn, which the notice reports as having no started turn. The child records
   * `origin: 'side'`, which keeps it out of the left Sidebar, and receives a localized initial title from the
   * Host (`title` for the first side conversation, `title (1)` and up for subsequent ones). When `initialQuote` is
   * supplied, its trimmed text is pre-inserted as an atomic quote block into the new side conversation's composer
   * draft before the tab opens.
   * @param sessionId - source conversation.
   * @param placement - optional right-Sidebar pane and tab replacement (or deferred resolver) for Start card and shortcut launches.
   * @param initialQuote - optional selected transcript text to quote into the child's draft.
   * @returns whether the fork request was accepted.
   */
  fork(sessionId: SessionId, placement?: SidechatPlacement, initialQuote?: string): boolean {
    if (this.closed) return false
    const trimmedQuote = initialQuote?.trim()
    if (initialQuote !== undefined && trimmedQuote === '') return false
    const main = this.ctx.sidebarRight.mounted.getSnapshot()
    if (main === undefined) {
      this.ctx.logger.warn('Side conversation not created: no conversation is on screen')
      return false
    }
    const origin = this.ctx.sessions.list.getSnapshot().byId[sessionId]?.origin
    if (origin === 'subagent' || origin === 'side') {
      this.publish({ key: origin === 'subagent' ? 'subagentSource' : 'sideSource' })
      return false
    }
    void this.create(sessionId, main, placement, trimmedQuote)
    return true
  }

  /**
   * Fork the Session of a captured shortcut target into a side conversation, replacing a Start (guide) tab when the
   * target points at one and targeting its docked pane if that pane remains current when the fork response arrives.
   * @param target - live sidebar target captured when the shortcut resolved.
   */
  forkFromTarget(target: SidebarRightTarget): void {
    if (!this.ctx.sidebarRight.isTargetCurrent(target)) return
    const tab = target.tabId === undefined
      ? undefined
      : this.ctx.sidebarRight.tabsIn(target.sessionId).find(candidate => candidate.id === target.tabId)
    const guideTabId = tab?.kind === 'guide' ? tab.id : undefined
    this.fork(target.sessionId, () => {
      if (guideTabId !== undefined) return { replaceTab: guideTabId }
      return target.host === 'dock' && this.ctx.sidebarRight.isTargetCurrent(target)
        ? { paneId: target.paneId }
        : {}
    })
  }

  /**
   * Quote a side conversation's finalized assistant reply into its source main conversation's composer draft,
   * exiting right-Sidebar fullscreen when active, after opening the source in the main area first when it is not
   * currently displayed there.
   * @param sideSessionId - side conversation supplying the reply.
   * @param text - assistant prose to insert.
   * @returns whether the source conversation's draft accepted the reply.
   */
  insertIntoMain(sideSessionId: SessionId, text: string): boolean {
    const trimmed = text.trim()
    if (this.closed || trimmed === '') return false
    const list = this.ctx.sessions.list.getSnapshot()
    const side = list.byId[sideSessionId]
    const parentId = side?.origin === 'side' ? side.parentId : undefined
    if (parentId === undefined
      || list.byId[parentId] === undefined
      || this.ctx.workspaces.list.getSnapshot().archivedSessionIds.includes(parentId)) {
      this.publish({ key: 'insertUnavailable' })
      return false
    }
    if (this.ctx.sidebarRight.mounted.getSnapshot() !== parentId || this.ctx.sessions.binding(parentId) === undefined) {
      flushSync(() => { this.ctx.uiWorkspace.openSession(parentId) })
    }
    const binding = this.ctx.sessions.binding(parentId)
    if (binding === undefined) {
      this.publish({ key: 'insertUnavailable' })
      return false
    }
    const input = this.ctx.conversation.input.for(binding.ctx)
    // No summary: a sent message keeps only the quoted text, so the draft quote shows that text too.
    if (!input.insertQuote(trimmed)) {
      this.publish({ key: 'insertUnavailable' })
      return false
    }
    if (this.ctx.sidebarRight.isFullscreen()) {
      this.ctx.sidebarRight.exitFullscreen()
    }
    return true
  }

  /**
   * Open the rename dialog seeded with the side conversation's persisted title.
   * @param target - captured row target.
   */
  requestRename(target: SidechatMenuTarget): void {
    this.renameTarget.set({ sessionId: target.sessionId, title: target.title })
  }

  /** Close the rename dialog without mutating the Session. */
  closeRename(): void {
    this.renameTarget.set(null)
  }

  /**
   * Persist a new title for a side conversation through `session.rename`.
   * @param sessionId - side conversation to rename.
   * @param title - trimmed non-empty title.
   * @throws {RemoteError} The failure returned by `session.rename`.
   */
  async rename(sessionId: SessionId, title: string): Promise<void> {
    const result = await this.ctx.remote.session.rename({ sessionId, title })
    if (!result.ok) throw result.error
  }

  /**
   * Copy a side conversation's Session ID to the system clipboard and announce the outcome.
   * @param sessionId - side conversation whose ID is copied.
   */
  async copySessionId(sessionId: SessionId): Promise<void> {
    const copied = await writeClipboard(sessionId)
    if (this.closed) return
    this.publish(copied ? { key: 'sessionIdCopied', tone: 'success' } : { key: 'sessionIdCopyFailed' })
  }

  /**
   * Close open Sidebar tabs for an archived side conversation while the control remains active.
   * @param sessionId - archived side conversation whose tabs should close.
   */
  closeArchivedTab(sessionId: SessionId): void {
    if (this.closed) return
    this.closeOpenTabs(sessionId)
  }

  /**
   * Ask the Host to silently and permanently delete a side conversation when its last visible tab in this window
   * closes; the Host decides solely from `isSideUsageEvent` in the authoritative Session log.
   * @param ownerSessionId - Session owning the closing right-Sidebar tab.
   * @param tab - closing tab record.
   */
  closeTab(ownerSessionId: SessionId, tab: Pick<TabRecord, 'id' | 'contentId'>): void {
    const childId = parseSidechatAddress(tab.contentId)
    if (childId === undefined || !this.canDeleteUnused(childId, ownerSessionId, tab.id)) {
      return
    }
    void this.deleteUnused(childId)
  }

  /**
   * Close open Sidebar tabs whose side conversation is in `workspaces.list`'s archive set or deletion set, whether
   * archived or deleted from this window, from another window, or before reload. Closing is deferred to a microtask
   * so an outer Sidebar layout commit finishes reconciling its occurrences before `closeIn` re-enters it.
   * @returns the subscription disposer.
   */
  watchHiddenTabs(): () => void {
    let scheduled = false
    let active = true
    const flush = (): void => {
      scheduled = false
      if (!active || this.closed) return
      const { archivedSessionIds, deletingSessionIds } = this.ctx.workspaces.list.getSnapshot()
      const hidden = new Set([...archivedSessionIds, ...deletingSessionIds])
      if (hidden.size === 0) return
      const targets = new Set<SessionId>()
      for (const entry of this.ctx.sidebarRight.openTabs.getSnapshot()) {
        const childId = parseSidechatAddress(entry.contentId)
        if (childId !== undefined && hidden.has(childId)) targets.add(childId)
      }
      for (const childId of targets) this.closeOpenTabs(childId)
    }
    const schedule = (): void => {
      if (scheduled) return
      scheduled = true
      queueMicrotask(flush)
    }
    schedule()
    const offWorkspaces = this.ctx.workspaces.list.subscribe(schedule)
    const offOpenTabs = this.ctx.sidebarRight.openTabs.subscribe(schedule)
    return () => {
      active = false
      offOpenTabs()
      offWorkspaces()
    }
  }

  private closeOpenTabs(sessionId: SessionId): void {
    const address = sidechatAddress(sessionId)
    for (const entry of this.ctx.sidebarRight.openTabs.getSnapshot()) {
      if (entry.contentId === address) this.ctx.sidebarRight.closeIn(entry.sessionId, entry.tabId)
    }
  }

  private canDeleteUnused(childId: SessionId, closingOwnerId?: SessionId, closingTabId?: string): boolean {
    if (this.closed) return false
    const { archivedSessionIds, deletingSessionIds, capabilities } = this.ctx.workspaces.list.getSnapshot()
    if (!capabilities.sessionDelete || archivedSessionIds.includes(childId) || deletingSessionIds.includes(childId)) {
      return false
    }
    if (this.ctx.sidebarRight.mounted.getSnapshot() === childId) return false
    const row = this.ctx.sessions.list.getSnapshot().byId[childId]
    if (row?.origin !== 'side' || row.running) return false
    if (
      !this.ctx.remoteAccess.source('session', childId, 'sidechat/deleteUnused').getSnapshot()
      || !this.ctx.remoteAccess.source('session', childId, 'workspace/deleteSession').getSnapshot()
    ) {
      return false
    }
    const address = sidechatAddress(childId)
    return !this.ctx.sidebarRight.openTabs.getSnapshot().some(
      entry => entry.contentId === address && !(entry.sessionId === closingOwnerId && entry.tabId === closingTabId),
    )
  }

  private async deleteUnused(childId: SessionId): Promise<void> {
    await Promise.resolve()
    if (!this.canDeleteUnused(childId)) return
    const result = await this.ctx.remote.sidechat.deleteUnused({ sessionId: childId })
    if (!result.ok && !this.closed) {
      this.ctx.logger.warn('Side conversation delete on close failed', result.error)
    }
  }

  /**
   * Stop publishing results; an operation already issued settles on the Host without further effect here.
   * The owning scope is released with this call, so a Remote response that lands afterwards touches nothing on it.
   */
  dispose(): void {
    this.closed = true
    this.renameTarget.set(null)
    for (const release of this.waiting) release()
  }

  /** Clear the displayed notice. */
  dismiss(): void {
    this.notice.set(null)
  }

  private publish(fields: Omit<SidechatNotice, 'serial'>): void {
    this.notice.set({ serial: ++this.serial, ...fields })
  }

  private async create(
    sessionId: SessionId,
    main: SessionId,
    placement?: SidechatPlacement,
    initialQuote?: string,
  ): Promise<void> {
    const result = await this.ctx.remote.sidechat.fork({ sessionId, titlePrefix: this.t('title') })
    if (this.closed) return
    if (result.ok) {
      await this.open(result.value.sessionId, main, placement, initialQuote)
      return
    }
    const { error } = result
    // A child whose Workspace attachment failed is published, so it still opens.
    if (error.code === 'session/workspace-attach-failed') {
      this.ctx.logger.error('Side conversation setup failed after creation', error)
      await this.open(error.details.sessionId, main, placement, initialQuote)
      return
    }
    const unavailable = error.code === 'session/fork-unavailable'
    this.publish({ key: unavailable ? 'noTurn' : 'createFailed' })
    if (!unavailable) this.ctx.logger.error('Side conversation creation failed', error)
  }

  /** Open the forked child once the Client lists it, seeding any initial quote before `openResourceIn` pins the tab. */
  private async open(
    childId: SessionId,
    main: SessionId,
    placement?: SidechatPlacement,
    initialQuote?: string,
  ): Promise<void> {
    await this.listed(childId)
    if (this.closed) return
    const options = { kind: 'sidechat', ...(typeof placement === 'function' ? placement() : placement) }
    let reference: ReturnType<typeof this.ctx.sessions.retain> | undefined
    try {
      if (initialQuote !== undefined) {
        reference = this.ctx.sessions.retain(childId, { source: 'sidechat', facets: { conversation: true }, connection: false })
        this.ctx.conversation.input.for(reference.binding.ctx).insertQuote(initialQuote)
      }
      // A released main Session store makes the open a no-op; the stored child then has no left sidebar row.
      this.ctx.sidebarRight.openResourceIn(main, sidechatAddress(childId), options)
    } finally {
      reference?.release()
    }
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
