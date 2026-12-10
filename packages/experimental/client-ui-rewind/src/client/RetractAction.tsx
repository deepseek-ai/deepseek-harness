/**
 * The retract control under each sent message and the root failure Toast
 * overlay that serves it.
 */
import { useCallback } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { IconTrashOutlineRegular, Toast, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-rewind/remote'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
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
   * Retract `messageId` and archive what follows.
   * @param messageId - the clicked sent message.
   */
  retract: (messageId: MessageId) => Promise<boolean>
}

/** Full props of one sent message's retract control. */
export type RetractActionProps = PropsRuntime<'conversation.chat.user-actions'>
  & InjectFace<RetractActionInjected> & PropsLocale<typeof NS>

/** Root overlay inputs keep the failure Toast alive across Session switches. */
export interface RewindOverlayInjected {
  hooks: {
    /** Latest transient failure notice. */
    notice: ObservableSnapshot<RewindNotice | null>
  }
  /** Clear the displayed failure Toast. */
  dismissNotice: () => void
}

/** Full props of the root failure overlay. */
export type RewindOverlayProps = PropsRuntime<'shell.overlay'>
  & InjectFace<RewindOverlayInjected> & PropsLocale<typeof NS>

/**
 * One message's control. It is offered on every durable sent message while the
 * current Peer may rewind the Session and the Session is a main conversation;
 * inside a subagent or side conversation it is absent, as the Host refuses
 * those sources. Clicking retracts through the Remote; every control of the
 * Session stays disabled while a retraction of the Session runs.
 * @param props - the owner's message id, the injected verb and hook, and the translator.
 * @returns the control, or nothing while a retraction cannot be offered.
 */
export function RetractAction({
  sessionId, messageId, retract, useRetracting, useAccess, useSessions, t,
}: RetractActionProps) {
  const allowed = useAccess('rewind/rewind')
  const origin = useSessions(s => s.byId[sessionId]?.origin)
  const ongoing = useRetracting(ids => ids.has(sessionId))
  const onRetract = useCallback((): void => { void retract(messageId) }, [retract, messageId])
  if (!allowed || origin === 'subagent' || origin === 'side') return null
  return (
    <Tooltip label={t('action')} side="bottom">
      <button
        type="button"
        className={css.action}
        aria-label={t('action')}
        disabled={ongoing}
        onClick={onRetract}
      >
        <IconTrashOutlineRegular />
      </button>
    </Tooltip>
  )
}

/**
 * Transient failure Toast hosted in `shell.overlay` so it survives when a
 * retraction replaces or leaves the source conversation.
 * @param props - failure notice, dismiss verb, and translator.
 * @returns the active failure Toast, or nothing while idle.
 */
export function RewindOverlay({ useNotice, dismissNotice, t }: RewindOverlayProps) {
  const notice = useNotice(value => value)
  if (notice === null) return null
  return <Toast key={notice.serial} text={t(notice.key)} onDone={dismissNotice} />
}
