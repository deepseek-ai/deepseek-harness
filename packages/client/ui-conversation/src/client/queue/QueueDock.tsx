import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import type { Context } from '@deepseek-ai/cordis'
import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import type { FileAttachmentRef, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, IconCloseOutlineRegular,
  FileTypeIcon, fileSizeText, IconEditOutlineRegular, InlineEditor, IconPlayOutlineRegular, IconQueueOutlineRegular,
  IconSendOutlineRegular, IconTrashOutlineRegular, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InboxState } from '@deepseek-ai/dsh-agent/types'
import type { QueueAction } from '@deepseek-ai/dsh-api-session-controller/types'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { UserTextFacts } from '../index.ts'
import { NS } from '../locales.ts'
import css from './QueueDock.module.css'

const EMPTY_QUEUE = [] as const
const QUEUE_TEXT_FACTS: Readonly<Partial<UserTextFacts>> = {
  collapseWhitespace: true,
  trimWhitespace: true,
}

function textOf(content: InboxState['next-turn'][number]['content']): string | null {
  if (!content.every(block => block.type === 'text')) return null
  return extractTextContent(content)
}

/** Queue operations injected by the session-scoped registration. */
export interface QueueDockInjected {
  updateQueue: (itemId: MessageId, action: QueueAction) => Promise<void>
  resumeQueue: () => Promise<void>
  notify: (level: 'info' | 'error', text: string) => void
  /** Resolve one durable queued image into a session-scoped browser URL. */
  loadImage: (attachment: ImageAttachmentRef) => Promise<string>
  /**
   * Add text as new paragraphs after the Session composer's draft.
   * @returns false when the composer refused it: it is sending a message, or the Session was released.
   */
  appendToDraft: (text: string) => boolean
}

/**
 * Durable references carried by one queued row. Inbox projections are wire data
 * despite their typed face, so an image block without a reference is skipped
 * rather than trusted.
 * @param content - the row's wire content blocks.
 * @returns the row's durable image references in block order.
 */
function queueAttachments(content: InboxState['next-turn'][number]['content']): Array<
  | { readonly type: 'image'; readonly attachment: ImageAttachmentRef }
  | { readonly type: 'file'; readonly attachment: FileAttachmentRef }
> {
  const attachments: Array<
    | { readonly type: 'image'; readonly attachment: ImageAttachmentRef }
    | { readonly type: 'file'; readonly attachment: FileAttachmentRef }
  > = []
  for (const block of content) {
    if (block.type === 'image') {
      const { attachment } = block as { attachment?: ImageAttachmentRef }
      if (attachment !== undefined) attachments.push({ type: 'image', attachment })
    }
    if (block.type === 'file') {
      const { attachment } = block as { attachment?: FileAttachmentRef }
      if (attachment !== undefined) attachments.push({ type: 'file', attachment })
    }
  }
  return attachments
}

/** Compact file identity used beside queue thumbnails. */
function QueueFile({ attachment, label }: { attachment: FileAttachmentRef; label: string }) {
  return (
    <span className={css.file} aria-label={label} title={attachment.name}>
      <span className={css.fileIcon} aria-hidden><FileTypeIcon path={attachment.name} size={16} /></span>
      <span className={css.fileName}>{attachment.name}</span>
      <span className={css.fileSize}>{fileSizeText(attachment.bytes)}</span>
    </span>
  )
}

/** One durable queued image as a fixed-size thumbnail; a load failure keeps the empty placeholder. */
function QueueThumb({ attachment, loadImage, label }: {
  attachment: ImageAttachmentRef
  loadImage: QueueDockInjected['loadImage']
  label: string
}) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    loadImage(attachment).then(
      (resolved) => { if (alive) setUrl(resolved) },
      () => { /* placeholder retained; the durable transcript surfaces read errors */ },
    )
    return () => { alive = false }
  }, [attachment, loadImage])
  return url === null
    ? <span className={css.thumb} aria-hidden />
    : <img className={css.thumb} src={url} alt={label} />
}

/** Full props of a dock entry: InputZone owner share + session standard kit + global seat + the locale seat. */
export type QueueDockProps = PropsRuntime<'conversation.input.dock'> & QueueDockInjected & PropsLocale<'conversation'>
  & PropsRenderFactories

/**
 * Queue strip: one item renders directly; multiple items default to a
 * collapsible count header; an empty queue renders nothing. Local queued submissions
 * show sending status and disabled actions until their Host queue rows arrive.
 */
export function QueueDock({
  useSession, useProjection, useAccess, updateQueue, resumeQueue, notify, loadImage, appendToDraft, renderFactorySlot, t,
}: QueueDockProps) {
  const inbox = useProjection('inbox') as unknown as InboxState | undefined
  const pendingSubmissions = useSession(s => s.pendingSubmissions)
  const queue = useMemo(() => {
    const rows = inbox?.['next-turn'] ?? EMPTY_QUEUE
    const inChat = new Set(pendingSubmissions.filter(item => item.placement === 'transcript').map(item => item.requestId))
    return inChat.size === 0 ? rows : rows.filter(({ source }) => (
      source.kind !== 'user' || !('rpcId' in source) || !inChat.has(source.rpcId)
    ))
  }, [inbox, pendingSubmissions])
  const pendingQueue = useMemo(() => {
    const admitted = new Set(queue.flatMap(({ source }) => (
      source.kind === 'user' && 'rpcId' in source ? [source.rpcId] : []
    )))
    return pendingSubmissions.filter(submission => (
      submission.placement === 'queued' && !admitted.has(submission.requestId)
    ))
  }, [pendingSubmissions, queue])
  const rowCount = queue.length + pendingQueue.length
  const running = useSession(s => s.running)
  const queueMutable = useSession(s => s.subagent === null || s.subagent.address.mode === 'continuable')
  const resumeAllowed = useAccess('session/resumeQueue')
  const canResume = queueMutable && !running && queue.length > 0 && resumeAllowed
  const [editing, setEditing] = useState<{ id: MessageId; text: string; original: string } | null>(null)
  const [busy, setBusy] = useState<MessageId | 'resume' | null>(null)
  const [collapsed, setCollapsed] = useState(true)
  const listId = useId()
  const cancelEdit = useCallback((): void => { setEditing(null) }, [])
  const changeEdit = useCallback((text: string): void => {
    setEditing(current => current === null ? null : { ...current, text })
  }, [])

  useEffect(() => {
    if (rowCount === 0 && !collapsed) setCollapsed(true)
    // A save in flight decides its own edit.
    if (editing === null || busy === editing.id || (queueMutable && queue.some(row => row.id === editing.id))) return
    // The row left the queue unsaved: the agent took it, it was steered, or another
    // Client removed it. Changed text moves to the composer instead of being dropped.
    if (queueMutable && editing.text.trim() !== '' && editing.text !== editing.original && !appendToDraft(editing.text)) {
      notify('error', t('queue.editFailed'))
    }
    setEditing(null)
  }, [appendToDraft, busy, collapsed, editing, notify, queue, queueMutable, rowCount, t])

  const applyAction = useCallback(async (
    itemId: MessageId,
    action: QueueAction,
    failure: string,
    succeeded?: () => void,
  ): Promise<void> => {
    setBusy(itemId)
    try {
      await updateQueue(itemId, action)
      // Batched with clearing busy, so a saved edit never looks unsaved once its row leaves.
      succeeded?.()
    } catch {
      notify('error', failure)
    } finally {
      setBusy(current => current === itemId ? null : current)
    }
  }, [notify, updateQueue])

  const saveEdit = useCallback(async (): Promise<void> => {
    if (editing === null || editing.text.trim() === '') return
    await applyAction(
      editing.id,
      { kind: 'edit', content: [{ type: 'text', text: editing.text }] },
      t('queue.editFailed'),
      cancelEdit,
    )
  }, [applyAction, cancelEdit, editing, t])
  // Control clicks discard the reply, so the click handler itself returns nothing.
  const commitEdit = useCallback((): void => { void saveEdit() }, [saveEdit])
  const runResume = useCallback(async (): Promise<void> => {
    setBusy('resume')
    try {
      await resumeQueue()
    } catch {
      notify('error', t('queue.resumeFailed'))
    } finally {
      setBusy(current => current === 'resume' ? null : current)
    }
  }, [notify, resumeQueue, t])

  if (rowCount === 0) return null

  const interactionActive = queueMutable && (editing !== null || busy !== null)
  const expanded = !collapsed || interactionActive
  const listVisible = rowCount === 1 || expanded

  return (
    <div className={css.dock} data-queue-dock="">
      <div className={css.panel}>
        {rowCount > 1 && (
          <div className={css.headerRow}>
            <button
              type="button"
              className={canResume ? `${css.header} ${css.headerSplit}` : css.header}
              aria-controls={listId}
              aria-expanded={expanded}
              disabled={interactionActive}
              onClick={() => { setCollapsed(value => !value) }}
            >
              <span className={css.lead} aria-hidden><IconQueueOutlineRegular /></span>
              <span className={css.count}>{t('queue.count', { n: rowCount })}</span>
              {!listVisible && pendingQueue.length > 0 && (
                <span className={css.status} role="status">{t('queue.sending')}</span>
              )}
              {!canResume && (
                <span className={css.chevron} aria-hidden>
                  {expanded ? <IconChevronDownOutlineRegular /> : <IconChevronUpOutlineRegular />}
                </span>
              )}
            </button>
            {canResume && (
              <div className={css.headerActions}>
                <Tooltip portal label={t('queue.resume')} side="bottom" delayMs={500}>
                  <button
                    type="button"
                    className={css.action}
                    aria-label={t('queue.resume')}
                    disabled={busy !== null || editing !== null}
                    onClick={() => { void runResume() }}
                  >
                    <IconPlayOutlineRegular size={14} />
                  </button>
                </Tooltip>
                <button
                  type="button"
                  className={css.action}
                  aria-hidden="true"
                  tabIndex={-1}
                  disabled={interactionActive}
                  onClick={() => { setCollapsed(value => !value) }}
                >
                  <span className={css.chevron}>
                    {expanded ? <IconChevronDownOutlineRegular /> : <IconChevronUpOutlineRegular />}
                  </span>
                </button>
              </div>
            )}
          </div>
        )}
        <ul id={listId} className={css.list} hidden={!listVisible}>
          {listVisible && queue.map((row) => {
            const attachments = queueAttachments(row.content)
            const text = textOf(row.content)
            // Disabled buttons fire no hover events, so these hints stay native titles.
            const editHint = text === null ? t('queue.edit.unsupported') : undefined
            const steerHint = running ? undefined : t('queue.steer.unavailable')
            return (
              <li key={row.id} className={css.row}>
                {/* Single-item strip has no count header, so the row itself carries the queue glyph. */}
                {rowCount === 1 && <span className={css.lead} aria-hidden><IconQueueOutlineRegular /></span>}
                {editing?.id === row.id
                  ? (
                    <InlineEditor
                      value={editing.text}
                      label={t('queue.edit')}
                      onChange={changeEdit}
                      onSave={commitEdit}
                      onCancel={cancelEdit}
                    />
                  )
                  : (
                    <>
                      {attachments.length > 0 && (
                        <span className={css.attachments}>
                          {attachments.map((item, index) => item.type === 'image'
                            ? (
                              <QueueThumb
                                key={`${item.attachment.attachmentId}:${index}`}
                                attachment={item.attachment}
                                loadImage={loadImage}
                                label={t('queue.image')}
                              />
                            )
                            : (
                              <QueueFile
                                key={`${item.attachment.attachmentId}:${item.attachment.name}:${index}`}
                                attachment={item.attachment}
                                label={t('queue.file', { name: item.attachment.name })}
                              />
                            ))}
                        </span>
                      )}
                      <span className={css.preview}>{renderFactorySlot('conversation.user.text', {
                        text: extractTextContent(row.content),
                        facts: QUEUE_TEXT_FACTS,
                        interactive: false, ellipsis: true,
                      })}</span>
                    </>
                  )}
                {queueMutable && <div className={css.actions}>
                  {editing?.id === row.id
                    ? (
                      <>
                        <Tooltip portal label={t('queue.save')} side="bottom" delayMs={500}>
                          <button
                            type="button"
                            className={css.action}
                            aria-label={t('queue.save')}
                            disabled={busy !== null || editing.text.trim() === ''}
                            onClick={() => { void saveEdit() }}
                          >
                            <IconCheckOutlineRegular size={14} />
                          </button>
                        </Tooltip>
                        <Tooltip portal label={t('queue.cancelEdit')} side="bottom" delayMs={500}>
                          <button
                            type="button"
                            className={css.action}
                            aria-label={t('queue.cancelEdit')}
                            disabled={busy !== null}
                            onClick={() => { setEditing(null) }}
                          >
                            <IconCloseOutlineRegular size={14} />
                          </button>
                        </Tooltip>
                      </>
                    )
                    : (
                      <>
                        <Tooltip portal label={t('queue.edit')} side="bottom" delayMs={500} disabled={text === null}>
                          <button
                            type="button"
                            className={css.action}
                            aria-label={t('queue.edit')}
                            title={editHint}
                            disabled={busy !== null || text === null}
                            onClick={() => {
                              if (text !== null) setEditing({ id: row.id, text, original: text })
                            }}
                          >
                            <IconEditOutlineRegular size={14} />
                          </button>
                        </Tooltip>
                        <Tooltip portal label={t('queue.remove')} side="bottom" delayMs={500}>
                          <button
                            type="button"
                            className={css.action}
                            aria-label={t('queue.remove')}
                            disabled={busy !== null}
                            onClick={() => {
                              void applyAction(
                                row.id,
                                { kind: 'remove' },
                                t('queue.removeFailed'),
                              )
                            }}
                          >
                            <IconTrashOutlineRegular size={14} />
                          </button>
                        </Tooltip>
                        {rowCount === 1 && canResume
                          ? (
                            <Tooltip portal label={t('queue.resume')} side="bottom" delayMs={500}>
                              <button
                                type="button"
                                className={css.action}
                                aria-label={t('queue.resume')}
                                disabled={busy !== null}
                                onClick={() => { void runResume() }}
                              >
                                <IconPlayOutlineRegular size={14} />
                              </button>
                            </Tooltip>
                          )
                          : (
                            <Tooltip portal label={t('queue.steer')} side="bottom" delayMs={500} disabled={!running}>
                              <button
                                type="button"
                                className={css.action}
                                aria-label={t('queue.steer')}
                                title={steerHint}
                                disabled={busy !== null || !running}
                                onClick={() => {
                                  void applyAction(
                                    row.id,
                                    { kind: 'steer' },
                                    t('queue.steerFailed'),
                                  )
                                }}
                              >
                                <IconSendOutlineRegular />
                              </button>
                            </Tooltip>
                          )}
                      </>
                    )}
                </div>}
              </li>
            )
          })}
          {listVisible && pendingQueue.map((submission) => {
            return (
              <li key={submission.requestId} className={`${css.row} ${css.pendingRow}`} data-submission-echo="">
                {rowCount === 1 && <span className={css.lead} aria-hidden><IconQueueOutlineRegular /></span>}
                {submission.attachments.length > 0 && (
                  <span className={css.attachments}>
                    {submission.attachments.map((attachment, index) => attachment.type === 'image'
                      ? (
                        <img
                          key={`${attachment.value.previewUrl}:${index}`}
                          className={css.thumb}
                          src={attachment.value.previewUrl}
                          alt={t('queue.image')}
                        />
                      )
                      : (
                        <QueueFile
                          key={`${attachment.value.attachmentId}:${attachment.value.name}:${index}`}
                          attachment={attachment.value}
                          label={t('queue.file', { name: attachment.value.name })}
                        />
                      ))}
                  </span>
                )}
                <span className={css.preview}>{renderFactorySlot('conversation.user.text', {
                  text: submission.text,
                  facts: QUEUE_TEXT_FACTS,
                  interactive: false, ellipsis: true,
                })}</span>
                <span className={css.status} role="status">{t('queue.sending')}</span>
                {queueMutable && <div className={css.actions}>
                  <button
                    type="button"
                    className={css.action}
                    aria-label={t('queue.edit')}
                    title={t('queue.sending')}
                    disabled
                  >
                    <IconEditOutlineRegular size={14} />
                  </button>
                  <button
                    type="button"
                    className={css.action}
                    aria-label={t('queue.remove')}
                    title={t('queue.sending')}
                    disabled
                  >
                    <IconTrashOutlineRegular size={14} />
                  </button>
                  <button
                    type="button"
                    className={css.action}
                    aria-label={t('queue.steer')}
                    title={t('queue.sending')}
                    disabled
                  >
                    <IconSendOutlineRegular />
                  </button>
                </div>}
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}

/** Registers queue actions backed by the session-scoped conversation service. */
export const queueDockEntry = {
  name: 'conversation-queue-dock',
  inject: ['slots', 'conversation', 'sessions', 'uiConversation'],
  apply(ctx: Context): void {
    ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
      name: 'conversation.input.dock',
      id: 'queue',
      order: 20,
      locale: NS,
      inject: (sessionId: SessionId): QueueDockInjected => {
        const actx = ctx.sessions.scope(sessionId)
        if (actx === undefined) throw new Error(`queue dock: session "${sessionId}" resolved no scope`)
        const conversation = actx.get('conversation')
        if (conversation === undefined) throw new Error('queue dock: conversation service unavailable')
        return {
          updateQueue: (itemId, action) => conversation.updateQueue(itemId, action),
          resumeQueue: () => conversation.resumeQueue(),
          notify: (level, text) => { conversation.input.for(actx).notify(level, text) },
          loadImage: attachment => ctx.uiConversation.imageUrl(sessionId, attachment),
          appendToDraft: (text) => {
            const binding = ctx.sessions.binding(sessionId)
            return binding !== undefined
              && conversation.input.requestDraftInitialization(binding, { prompt: text, whenDraftExists: 'append' }) === 'applied'
          },
        }
      },
    }, QueueDock))
  },
}
