/** The side tab: retained child reference, embedded Chat content, live title, notices and row dialogs. */
import { IconQueueOutlineRegular, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRenderFactories, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ConversationViewsProps, WorkspaceSelectedHandler } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-message-quotes/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SidechatArchiveConfirm, SidechatNotice, SidechatRenameTarget } from './control.ts'
import { SidechatArchiveModal, SidechatRenameModal } from './dialogs.tsx'
import { parseSidechatAddress } from './resource.ts'
import type { NS } from './locales.ts'
import css from './views.module.css'

/** Fixed embedded Chat selection. */
function SidechatChatView({ renderSlot }: ConversationViewsProps) {
  return <>{renderSlot('conversation.session', { view: 'chat' })}</>
}
declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** Replace the embedded child Conversation; receives its Session scope and no owner data. Absence leaves the tab body empty. */
    'sidechat.conversation': { kind: 'single'; scope: 'session' }
  }
}

/** Root overlay inputs keep notices and row action dialogs alive when a conversation unmounts. */
export interface SidechatNoticeInjected {
  readonly hooks: {
    readonly notice: ObservableSnapshot<SidechatNotice | null>
    readonly renameTarget: ObservableSnapshot<SidechatRenameTarget | null>
    readonly archiveConfirm: ObservableSnapshot<SidechatArchiveConfirm | null>
  }
  readonly dismiss: () => void
  readonly undoArchive: (sessionId: SessionId, reopenIn?: readonly SessionId[]) => void
  readonly rename: (sessionId: SessionId, title: string) => Promise<void>
  readonly closeRename: () => void
  readonly stopAndArchive: (sessionId: SessionId) => Promise<void>
  readonly closeArchiveConfirm: () => void
}

/**
 * Bind a retained child reference around the shared Conversation, with loading and failure feedback.
 * @param props - tab info, resource hook, Session scope provider, child slot renderer, and translator.
 * @returns tab body element.
 */
export function SidechatTab({ useResource, useTabInfo, SessionProvider, renderSlot, t }:
  PropsRuntime<'sidebar.right.pane.tab'> & PropsRenderSlots<'sidechat.conversation'> & PropsLocale<typeof NS>) {
  const { tab } = useTabInfo()
  const resource = useResource<'sidechat'>(tab.contentId)
  return <div className={css.root} data-sidechat="" data-sidebar-chat="">
    {resource.value === undefined
      ? <p className={css.notice} role={resource.status === 'failed' ? 'alert' : 'status'}>{t(resource.status === 'failed' ? 'openFailed' : 'loading')}</p>
      : <SessionProvider session={resource.value}>{renderSlot('sidechat.conversation', {})}</SessionProvider>}
  </div>
}

/** A side conversation never shows the Hero, so its Workspace picker is never offered; a pick resolves without adoption. */
const ignoreWorkspacePick: WorkspaceSelectedHandler = () => Promise.resolve()

/** Side-conversation fork-with-quote verb injected into {@link SidechatSelectionAction}. */
export interface SidechatSelectionInjected {
  readonly forkWithQuote: (sessionId: SessionId, quoteText: string) => boolean
}

/**
 * Render the shared Conversation content, Chat view and composer, with the child's Session scope.
 * A side conversation always carries inherited history, so it never shows the blank-Session hero and mounts
 * directly in the active phase so the visible composer receives initial focus.
 * @param props - shared Factory renderer.
 * @returns embedded Conversation tree.
 */
export function SidechatConversation({ renderFactorySlot }: PropsRuntime<'sidechat.conversation'> & PropsRenderFactories) {
  return renderFactorySlot('conversation.content', { variant: 'embedded', phase: 'active', hero: false, onWorkspaceSelected: ignoreWorkspacePick }, {
    slots: { views: SidechatChatView },
  })
}

/**
 * Floating selection-pill action offered only in a main conversation (`origin !== 'side'` and `origin !== 'subagent'`):
 * forks a new side conversation, pre-fills its composer draft with the selected text as a quote block, and clears and
 * dismisses the selection surface.
 * @param props - Session identity, selection callbacks, Session list selector, fork callback, and translator.
 * @returns the Side conversation button inside the selection pill, or null inside a side or subagent Session.
 */
export function SidechatSelectionAction({
  sessionId, readText, clearSelection, dismiss, useSessions, forkWithQuote, t,
}: PropsRuntime<'conversation.chat.selection-actions'> & InjectFace<SidechatSelectionInjected> & PropsLocale<typeof NS>) {
  const eligible = useSessions((list) => {
    const origin = list.byId[sessionId]?.origin
    return origin !== 'side' && origin !== 'subagent'
  })
  if (!eligible) return null
  const label = t('title')
  return (
    <button
      type="button"
      className={css.selectionAction}
      aria-label={label}
      onPointerDown={(event) => { event.preventDefault() }}
      onClick={() => {
        const text = readText()
        if (text === null) {
          dismiss()
          return
        }
        if (!forkWithQuote(sessionId, text)) return
        clearSelection()
        dismiss()
      }}
    >
      {label}
    </button>
  )
}

/**
 * Live child title with the conversation glyph in docked and floating headers, matching the Session list's display title;
 * an unlisted child shows the localized type title.
 * @param props - tab info, Session list selector, and translator.
 * @returns tab header icon and title text.
 */
export function SidechatTitle({ useTabInfo, useSessions, t }: PropsRuntime<'sidebar.right.pane.tab.title'> & PropsLocale<typeof NS>) {
  const { tab } = useTabInfo()
  const id = parseSidechatAddress(tab.contentId)
  const title = useSessions(value => (id === undefined ? undefined : value.byId[id]?.displayTitle)) ?? t('title')
  return <><IconQueueOutlineRegular size={16} className={css.titleIcon} />{title}</>
}

/**
 * Render the active outcome Toast and any pending rename or stop-and-archive dialog in `shell.overlay`.
 * @param props - overlay hooks, action callbacks, and translator.
 * @returns overlay elements, or null while idle.
 */
export function SidechatToast({
  useNotice, useRenameTarget, useArchiveConfirm, dismiss, undoArchive, rename, closeRename, stopAndArchive, closeArchiveConfirm, t,
}: PropsRuntime<'shell.overlay'> & InjectFace<SidechatNoticeInjected> & PropsLocale<typeof NS>) {
  const notice = useNotice(value => value)
  const renameTarget = useRenameTarget(value => value)
  const archiveConfirm = useArchiveConfirm(value => value)
  if (notice === null && renameTarget === null && archiveConfirm === null) return null
  const undoId = notice?.undoSessionId
  const reopenIn = notice?.reopenIn
  const actions = undoId === undefined
    ? undefined
    : [{ label: t('archive.undo'), onClick: () => { dismiss(); undoArchive(undoId, reopenIn) } }]
  return (
    <>
      {notice !== null && (
        <Toast
          key={notice.serial}
          text={t(notice.key)}
          {...(notice.tone === undefined ? {} : { tone: notice.tone })}
          {...(notice.holdMs === undefined ? {} : { holdMs: notice.holdMs })}
          {...(actions === undefined ? {} : { actions })}
          onDone={dismiss}
        />
      )}
      {renameTarget !== null && (
        <SidechatRenameModal
          key={renameTarget.sessionId}
          target={renameTarget}
          onRename={rename}
          onClose={closeRename}
          t={t}
        />
      )}
      {archiveConfirm !== null && (
        <SidechatArchiveModal
          key={archiveConfirm.sessionId}
          target={archiveConfirm}
          onConfirm={stopAndArchive}
          onClose={closeArchiveConfirm}
          t={t}
        />
      )}
    </>
  )
}
