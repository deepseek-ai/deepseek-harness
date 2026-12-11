/** The side tab: retained child reference, embedded Chat content, live title, notices and row dialogs. */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  IconCheckOutlineRegular, IconQueueOutlineRegular, IconQuoteOutlineRegular, StateDot, Toast, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { MessageId } from '@deepseek-ai/dsh-api-remotes/client'
import type { ChatNode, ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { InjectFace, PropsLocale, PropsRenderFactories, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ConversationViewsProps, WorkspaceSelectedHandler } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-message-quotes/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SidechatArchiveConfirm, SidechatNotice, SidechatRenameTarget } from './control.ts'
import { SidechatArchiveModal, SidechatRenameModal } from './dialogs.tsx'
import { parseSidechatAddress } from './resource.ts'
import { sidechatDotState } from './section.tsx'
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

/** Main-conversation draft insertion verb injected into {@link SidechatInsertAction}. */
export interface SidechatInsertInjected {
  readonly insertIntoMain: (sideSessionId: SessionId, text: string) => boolean
}

/** Side-conversation fork-with-quote verb injected into {@link SidechatSelectionAction}. */
export interface SidechatSelectionInjected {
  readonly forkWithQuote: (sessionId: SessionId, quoteText: string) => boolean
}

function finalizedReplyText(snapshot: ChatSnapshot, messageId: MessageId): string {
  let dividerSeq = -1
  let closing: ChatNode<'turn-tail'>['data']['closing'] = null
  for (const node of snapshot.nodes.values()) {
    if (node.kind === 'inherited-history') {
      dividerSeq = node.anchorSeq
      continue
    }
    if (node.kind !== 'turn-tail') continue
    const candidate = (node as ChatNode<'turn-tail'>).data.closing
    if (candidate?.finalNode.messageId === messageId) closing = candidate
  }
  if (closing === null || closing.finalNode.seq <= dividerSeq) return ''
  return closing.blocks.flatMap(block => block.kind === 'text' ? [block.text] : []).join('').trim()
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
 * Assistant-message action offered only inside a side conversation whose source main conversation remains unarchived:
 * quotes the finalized reply into the source conversation's composer draft and leaves right-Sidebar fullscreen when
 * active.
 * @param props - Session and message identities, Session/Workspace/Chat selectors, insertion callback, and translator.
 * @returns the action button, or null outside an eligible side conversation reply.
 */
export function SidechatInsertAction({
  sessionId, messageId, useSessions, useWorkspaces, useChat, insertIntoMain, t,
}: PropsRuntime<'conversation.chat.assistant-actions'> & InjectFace<SidechatInsertInjected> & PropsLocale<typeof NS>) {
  const parentId = useSessions((list) => {
    const side = list.byId[sessionId]
    const id = side?.origin === 'side' ? side.parentId : undefined
    return id !== undefined && list.byId[id] !== undefined ? id : undefined
  })
  const eligible = useWorkspaces(workspaces => parentId !== undefined && !workspaces.archivedSessionIds.includes(parentId))
  const text = useChat(snapshot => eligible ? finalizedReplyText(snapshot, messageId) : '')
  const [inserted, setInserted] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => { clearTimeout(timer.current) }, [])
  const onInsert = useCallback((): void => {
    if (!insertIntoMain(sessionId, text)) return
    setInserted(true)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      timer.current = undefined
      setInserted(false)
    }, 1500)
  }, [insertIntoMain, sessionId, text])
  if (!eligible || text === '') return null
  const label = inserted ? t('action.insertedToMain') : t('action.insertToMain')
  return (
    <Tooltip label={label} side="bottom">
      <button type="button" className={css.assistantAction} aria-label={label} onClick={onInsert}>
        {inserted ? <IconCheckOutlineRegular /> : <IconQuoteOutlineRegular />}
      </button>
    </Tooltip>
  )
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
 * Live child title in docked and floating headers: shows a warning dot while waiting on user interaction, the ongoing
 * spinner while running, and the conversation glyph otherwise inside a fixed 16px leading box, matching the Session
 * panel row; an unlisted child shows the localized type title.
 * @param props - tab info, Session list and status selectors, and translator.
 * @returns tab header status mark and title text.
 */
export function SidechatTitle({
  useTabInfo, useSessions, useSessionStatus, t,
}: PropsRuntime<'sidebar.right.pane.tab.title'> & PropsLocale<typeof NS>) {
  const { tab } = useTabInfo()
  const id = parseSidechatAddress(tab.contentId)
  const title = useSessions(value => (id === undefined ? undefined : value.byId[id]?.displayTitle)) ?? t('title')
  const running = useSessions(value => id !== undefined && value.byId[id]?.running === true)
  const state = useSessionStatus(statuses => (id === undefined ? 'idle' : sidechatDotState(statuses.get(id), running)))
  return (
    <>
      <span className={css.titleIcon} aria-hidden="true">
        {state === 'idle' ? <IconQueueOutlineRegular size={16} /> : <StateDot state={state} />}
      </span>
      {title}
    </>
  )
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
