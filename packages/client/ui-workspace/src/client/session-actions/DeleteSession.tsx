/** Confirmation for permanently deleting a Session. */
import { useCallback } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionDeleteConfirmProps } from '../contract/slots.ts'
import browserCss from '../rows/WorkspaceBrowser.module.css'

/**
 * The `shell.overlay` entry: nothing while no confirmation is pending,
 * otherwise the confirmation for one Session. Confirming starts the deletion
 * and closes at once; cancelling keeps the Session.
 * @param props - the request hook, its settlement, the deletion, and the locale seat.
 * @returns the open dialog, or null.
 */
export function SessionDeleteConfirmDialog({
  useDeleteRequest, settleSessionDelete, deleteSession, t,
}: SessionDeleteConfirmProps) {
  const request = useDeleteRequest(pending => pending)
  const sessionId = request?.sessionId
  const confirm = useCallback((): void => {
    /* v8 ignore next -- the button renders only while a request is pending. */
    if (sessionId === undefined) return
    settleSessionDelete()
    deleteSession(sessionId)
  }, [deleteSession, sessionId, settleSessionDelete])
  if (request === null) return null
  const label = request.blank ? t('session.new') : (request.title || t('session.untitled'))
  const title = request.sideConversation ? t('deleteSideConversation.confirm.title') : t('deleteSession.confirm.title')
  const description = request.sideConversation
    ? t('deleteSideConversation.confirm.desc', { title: label })
    : t('deleteSession.confirm.desc', { title: label })
  return (
    <Modal
      open
      onClose={settleSessionDelete}
      closeLabel={t('close')}
      title={title}
      description={description}
      footer={(
        <>
          <Button variant="outline" onClick={settleSessionDelete}>{t('cancel')}</Button>
          <Button variant="outline" className={browserCss.deleteAction} onClick={confirm}>
            {t('deleteSession.confirm.action')}
          </Button>
        </>
      )}
    />
  )
}
