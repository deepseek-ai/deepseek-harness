/**
 * The retract control under each sent message and the root confirmation and
 * failure overlay that serves it.
 */
import { useCallback } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { Button, IconTrashOutlineRegular, Modal, Toast, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-rewind/remote'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RewindRequest } from '../types.ts'
import type { NS } from './locales.ts'
import css from './Rewind.module.css'

/** Transient failure rendered by the root overlay; `serial` restarts the Toast for a repeated notice. */
export interface RewindNotice {
  readonly serial: number
  readonly key: 'noTurn' | 'failed'
}

/** Entry-injected verb and in-flight Session store of the control. */
export interface RetractActionInjected {
  hooks: {
    /** Sessions whose retraction is currently in flight. */
    retracting: ObservableSnapshot<ReadonlySet<SessionId>>
  }
  /**
   * Open the confirmation dialog to retract `messageId` and archive what follows.
   * @param messageId - the clicked sent message.
   */
  requestRetract: (messageId: MessageId) => void
}

/** Full props of one sent message's retract control. */
export type RetractActionProps = PropsRuntime<'conversation.chat.user-actions'>
  & InjectFace<RetractActionInjected> & PropsLocale<typeof NS>

/** Root overlay inputs keep the confirmation dialog and failure Toast alive across Session switches. */
export interface RewindOverlayInjected {
  hooks: {
    /** Pending retraction awaiting user confirmation. */
    confirmTarget: ObservableSnapshot<RewindRequest | null>
    /** Sessions whose retraction is currently in flight. */
    retracting: ObservableSnapshot<ReadonlySet<SessionId>>
    /** Latest transient failure notice. */
    notice: ObservableSnapshot<RewindNotice | null>
  }
  /** Confirm and run the pending retraction. */
  confirm: () => Promise<boolean>
  /** Dismiss the confirmation dialog while idle. */
  cancel: () => void
  /** Clear the displayed failure Toast. */
  dismissNotice: () => void
}

/** Full props of the root confirmation and failure overlay. */
export type RewindOverlayProps = PropsRuntime<'shell.overlay'>
  & InjectFace<RewindOverlayInjected> & PropsLocale<typeof NS>

/**
 * One message's control. It is offered on every durable sent message while the
 * current Peer may rewind the Session and the Session is a main conversation;
 * inside a subagent or side conversation it is absent, as the Host refuses
 * those sources. Clicking opens the root confirmation dialog; every control of
 * the Session stays disabled while a retraction of the Session runs.
 * @param props - the owner's message id, the injected verb and hook, and the translator.
 * @returns the control, or nothing while a retraction cannot be offered.
 */
export function RetractAction({
  sessionId, messageId, requestRetract, useRetracting, useAccess, useSessions, t,
}: RetractActionProps) {
  const allowed = useAccess('rewind/rewind')
  const origin = useSessions(s => s.byId[sessionId]?.origin)
  const ongoing = useRetracting(ids => ids.has(sessionId))
  const onRequest = useCallback((): void => { requestRetract(messageId) }, [requestRetract, messageId])
  if (!allowed || origin === 'subagent' || origin === 'side') return null
  return (
    <Tooltip label={t('action')} side="bottom">
      <button
        type="button"
        className={css.action}
        aria-label={t('action')}
        disabled={ongoing}
        onClick={onRequest}
      >
        <IconTrashOutlineRegular />
      </button>
    </Tooltip>
  )
}

/**
 * Root confirmation Modal and transient failure Toast, hosted in `shell.overlay`
 * so both survive when the child replaces the source conversation on screen.
 * @param props - confirmation target, in-flight Session set, failure notice, verbs, and translator.
 * @returns the confirmation Modal and any active failure Toast.
 */
export function RewindOverlay({
  useConfirmTarget, useRetracting, useNotice, confirm, cancel, dismissNotice, t,
}: RewindOverlayProps) {
  const target = useConfirmTarget(value => value)
  const retracting = useRetracting(ids => target !== null && ids.has(target.sessionId))
  const notice = useNotice(value => value)
  const onConfirm = useCallback((): void => { void confirm() }, [confirm])
  return (
    <>
      <Modal
        open={target !== null}
        onClose={cancel}
        closeLabel={t('close')}
        title={t('confirm.title')}
        description={t('confirm.description')}
        footer={(
          <>
            <Button variant="outline" disabled={retracting} onClick={cancel}>{t('cancel')}</Button>
            <Button variant="primary" data-modal-autofocus disabled={retracting} onClick={onConfirm}>
              {t('confirm.action')}
            </Button>
          </>
        )}
      />
      {notice !== null && <Toast key={notice.serial} text={t(notice.key)} onDone={dismissNotice} />}
    </>
  )
}
