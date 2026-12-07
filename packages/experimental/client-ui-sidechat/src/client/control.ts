/** Client ownership of side creation, row menu actions, confirmation dialogs and outcome notices. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionActivity, WorkspaceArchiveError } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-ui-sidechat/remote'
import { sidechatAddress } from './resource.ts'
import type { SidechatMenuTarget } from './section.tsx'

/** Locale keys that {@link SidechatNotice} renders as a top-level Toast. */
export type SidechatNoticeKey =
  | 'createFailed'
  | 'noTurn'
  | 'subagentSource'
  | 'sideSource'
  | 'sessionIdCopied'
  | 'sessionIdCopyFailed'
  | 'archived'
  | 'stoppedAndArchived'
  | 'archiveFailed'
  | 'unarchiveFailed'

/** Transient outcome rendered by the root overlay; `serial` restarts the Toast for a repeated notice. */
export interface SidechatNotice {
  readonly serial: number
  readonly key: SidechatNoticeKey
  readonly tone?: 'success' | undefined
  readonly holdMs?: number | undefined
  readonly undoSessionId?: SessionId | undefined
}

/** Pending side conversation rename opened from a Session panel row. */
export interface SidechatRenameTarget {
  readonly sessionId: SessionId
  readonly title: string
}

/** Pending stop-and-archive confirmation after the Host refused to archive a running side conversation. */
export interface SidechatArchiveConfirm {
  readonly sessionId: SessionId
  readonly displayTitle: string
  readonly activity: readonly SessionActivity[]
}

/**
 * Activity list from a Host `workspace/session-active` refusal, or undefined for any other failure.
 * Client plugin bundles do not share error-class identity, so the check compares `error.name`.
 */
function activeSessionRefusal(reason: unknown): readonly SessionActivity[] | undefined {
  if (!(reason instanceof Error) || reason.name !== 'WorkspaceArchiveError') return undefined
  const { rpcError } = reason as WorkspaceArchiveError
  return rpcError.code === 'workspace/session-active' ? rpcError.details.activity : undefined
}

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

/** Forks through the `sidechat` Remote, opens the child beside the active Session, and runs row menu actions. */
export class SidechatControl {
  /** Latest outcome notice, retained across conversation navigation until dismissed. */
  readonly notice = createSnapshotStore<SidechatNotice | null>(null)
  /** Active rename modal target, or null while closed. */
  readonly renameTarget = createSnapshotStore<SidechatRenameTarget | null>(null)
  /** Active stop-and-archive confirmation target, or null while closed. */
  readonly archiveConfirm = createSnapshotStore<SidechatArchiveConfirm | null>(null)
  private serial = 0
  private closed = false
  /** Waits for the Host's announcement of a created child, released at disposal. */
  private readonly waiting = new Set<() => void>()

  /** @param ctx - Client Remote, Session, Workspace and right-Sidebar services. */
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
      this.publish({ key: origin === 'subagent' ? 'subagentSource' : 'sideSource' })
      return
    }
    void this.create(sessionId, main)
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
   * Archive a side conversation; if the Host reports running work, open the stop-and-archive confirmation instead.
   * @param target - captured row target.
   */
  archive(target: SidechatMenuTarget): void {
    this.ctx.uiWorkspace.archiveSession(target.sessionId).then(() => {
      if (this.closed) return
      this.publish({ key: 'archived', tone: 'success', holdMs: 6000, undoSessionId: target.sessionId })
    }).catch((reason: unknown) => {
      if (this.closed) return
      const activity = activeSessionRefusal(reason)
      if (activity !== undefined) {
        const displayTitle = this.ctx.sessions.list.getSnapshot().byId[target.sessionId]?.displayTitle ?? target.displayTitle
        this.archiveConfirm.set({ sessionId: target.sessionId, displayTitle, activity })
        return
      }
      this.ctx.logger.error('Side conversation archive failed', reason)
      this.publish({ key: 'archiveFailed' })
    })
  }

  /** Close the stop-and-archive confirmation without archiving. */
  closeArchiveConfirm(): void {
    this.archiveConfirm.set(null)
  }

  /**
   * Stop running work on the side conversation and archive it, then offer Undo on the root notice.
   * @param sessionId - side conversation to stop and archive.
   */
  async stopAndArchive(sessionId: SessionId): Promise<void> {
    await this.ctx.uiWorkspace.archiveSession(sessionId, { stopActivity: true })
    if (this.closed) return
    this.publish({ key: 'stoppedAndArchived', tone: 'success', holdMs: 6000, undoSessionId: sessionId })
  }

  /**
   * Restore an archived side conversation from the archive notice's Undo action.
   * @param sessionId - archived side conversation to restore.
   */
  undoArchive(sessionId: SessionId): void {
    this.ctx.uiWorkspace.unarchiveSession(sessionId).catch((reason: unknown) => {
      if (this.closed) return
      this.ctx.logger.error('Side conversation unarchive failed', reason)
      this.publish({ key: 'unarchiveFailed' })
    })
  }

  /**
   * Stop publishing results; an operation already issued settles on the Host without further effect here.
   * The owning scope is released with this call, so a Remote response that lands afterwards touches nothing on it.
   */
  dispose(): void {
    this.closed = true
    this.renameTarget.set(null)
    this.archiveConfirm.set(null)
    for (const release of this.waiting) release()
  }

  /** Clear the displayed notice. */
  dismiss(): void {
    this.notice.set(null)
  }

  private publish(fields: Omit<SidechatNotice, 'serial'>): void {
    this.notice.set({ serial: ++this.serial, ...fields })
  }

  private async create(sessionId: SessionId, main: SessionId): Promise<void> {
    const sourceTitle = this.ctx.sessions.list.getSnapshot().byId[sessionId]?.title
    const result = await this.ctx.remote.sidechat.fork({ sessionId })
    if (this.closed) return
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
    this.publish({ key: unavailable ? 'noTurn' : 'createFailed' })
    if (!unavailable) this.ctx.logger.error('Side conversation creation failed', error)
  }

  /**
   * Number the child's title after the source's, skipping numbers Host-listed titles already use, then open
   * it once the Client lists it. A refused rename is logged and the child still opens.
   */
  private async open(childId: SessionId, main: SessionId, sourceTitle: string | undefined): Promise<void> {
    if (sourceTitle !== undefined) {
      const list = this.ctx.sessions.list.getSnapshot()
      const taken = new Set(list.ids.flatMap(id => list.byId[id]?.title ?? []))
      const renamed = await this.ctx.remote.session.rename({ sessionId: childId, title: increasedForkTitle(sourceTitle, taken) })
      if (this.closed) return
      if (!renamed.ok) this.ctx.logger.error('Side conversation setup failed after creation', renamed.error)
    }
    await this.listed(childId)
    if (this.closed) return
    // A released main Session store makes the open a no-op; the stored child then has no left sidebar row.
    this.ctx.sidebarRight.openResourceIn(main, sidechatAddress(childId))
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
