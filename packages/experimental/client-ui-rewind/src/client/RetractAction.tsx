/**
 * The retract control under a sent message: it continues the conversation
 * from before this message in a new Session that takes the current one's place.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import { IconTrashOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-rewind/remote'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { NS } from './locales.ts'
import css from './Rewind.module.css'

/** Entry-injected verb and in-flight state of the control. */
export interface RetractActionInjected {
  /**
   * Rewind the entry's Session to before `messageId` and open the child that takes its place.
   * @param messageId - the retracted message.
   * @returns whether the child opened; a refusal or a failed open is logged and reported as false.
   */
  retract: (messageId: MessageId) => Promise<boolean>
  /** @returns whether a retraction of the entry's Session is in flight, from any of its controls. */
  pending: () => boolean
  /**
   * Follow in-flight changes.
   * @param listener - called after a retraction starts or settles.
   * @returns the unsubscribe.
   */
  subscribe: (listener: () => void) => () => void
}

/** Full props of one sent message's retract control. */
export type RetractActionProps = PropsRuntime<'conversation.chat.user-actions'>
  & InjectFace<RetractActionInjected> & PropsLocale<typeof NS>

/**
 * One message's control. It is offered while the current Peer may rewind the
 * Session and the Session is a main conversation, as the Host refuses a
 * subagent or side conversation. Every control of the Session is disabled
 * while a retraction of the Session runs, whichever message asked, and a
 * retraction that did not open the child reports its failure beside the
 * control that asked until the next attempt.
 * @param props - the owner's message id, the injected verb and state, and the translator.
 * @returns the control, or nothing while a retraction cannot be offered.
 */
export function RetractAction({ sessionId, messageId, retract, pending, subscribe, useAccess, useSessions, t }: RetractActionProps) {
  const allowed = useAccess('rewind/rewind')
  const origin = useSessions(s => s.byId[sessionId]?.origin)
  const ongoing = useSyncExternalStore(subscribe, pending)
  const [failed, setFailed] = useState(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  if (!allowed || origin === 'subagent' || origin === 'side') return null
  const onClick = () => {
    setFailed(false)
    void retract(messageId).then((opened) => {
      if (!alive.current) return
      setFailed(!opened)
    })
  }
  return (
    <>
      <Tooltip label={t('action')} side="bottom">
        <button
          type="button"
          className={css.action}
          aria-label={t('action')}
          disabled={ongoing}
          data-action-ongoing={ongoing || undefined}
          onClick={onClick}
        >
          <IconTrashOutlineRegular />
        </button>
      </Tooltip>
      {failed && <span className={css.failure} role="status">{t('failed')}</span>}
    </>
  )
}
