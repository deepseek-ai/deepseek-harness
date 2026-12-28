/**
 * The dialog that asks before a folder inside the Host's installation directory joins a Workspace, as the folder
 * of a new Workspace or as one more folder of an existing one. An application update replaces that directory as
 * a whole, so files kept in it can be lost.
 */
import type { ReactElement } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WorkspacePickerProps } from './contract/slots.ts'
import css from './WorkspacePicker.module.css'

/**
 * Render the installation-directory dialog. Choosing again is the primary action. A folder that no directory flow
 * just picked offers Cancel in its place, because choosing again reopens that flow.
 * @param props - the `workspace` locale seat, the surface's title, and the person's answers.
 * @returns the dialog element.
 */
export function InstallationDirectoryDialog({ t, title, chooseAgain, flowAvailable, onProceed, onChooseAgain, onDecline }: {
  t: WorkspacePickerProps['t']
  /** What the person was adding, in the surface's words. */
  title: string
  /** Whether the directory flow just picked the folder, so that Choose again can reopen the flow. */
  chooseAgain: boolean
  /** Whether an occupant can serve the directory flow that Choose again reopens. */
  flowAvailable: boolean
  /** The person keeps the folder. */
  onProceed: () => void
  /** The person picks another folder. */
  onChooseAgain: () => void
  /** The person closes the dialog, or cancels where choosing again is not offered. */
  onDecline: () => void
}): ReactElement {
  return (
    <Modal
      open
      onClose={onDecline}
      closeLabel={t('close')}
      title={title}
      description={t('installationDirectory.body')}
      footer={(
        <>
          <Button variant="outline" className={css.modalAction} onClick={onProceed}>{t('installationDirectory.proceed')}</Button>
          {chooseAgain
            ? (
              <Button variant="primary" className={css.modalAction} disabled={!flowAvailable} onClick={onChooseAgain}>
                {t('folderError.retry')}
              </Button>
            )
            : <Button variant="primary" className={css.modalAction} onClick={onDecline}>{t('cancel')}</Button>}
        </>
      )}
    />
  )
}
