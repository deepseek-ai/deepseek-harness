/** What the preview tells and asks while a file is being edited. */
import type { ReactNode } from 'react'
import { Button, IconWarningOutlineRegular, Modal, StateDot, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import { editFailureLine } from './failure-line.ts'
import type { EditFailureRecord } from './store.ts'
import css from './TextPreview.module.css'

/** The preview's bound copy. */
interface Localized {
  readonly t: TranslateNS<'sidebarDocumentPreview'>
}

/** The non-blocking notice above the editor. */
export interface EditNoticeProps extends Localized {
  /** Whether the disk changed while text is unsaved. */
  readonly outsideChange: boolean
}

/**
 * The outside-change card above the editor, without action buttons. It stays for as long as the change is unresolved.
 * @param props - whether to show it.
 * @returns the card, or nothing.
 */
export function EditNotice({ t, outsideChange }: EditNoticeProps): ReactNode {
  return outsideChange && (
    <div className={css.editNotice} role="alert" data-textpreview-conflict>
      <span className={css.editNoticeText}>
        <StateDot state="warning" size={10} />
        <span>{t('conflictNotice')}</span>
      </span>
    </div>
  )
}

/**
 * Announce why a file could not be loaded for editing, or not be saved.
 * @param props - current edit failure, bound copy, and dismissal callback.
 * @returns the portal toast while undismissed, or nothing.
 */
export function EditFailureToast({ t, failure, onDone }: Localized & {
  readonly failure: EditFailureRecord | undefined
  readonly onDone: () => void
}): ReactNode {
  if (failure === undefined || failure.dismissed === true) return null
  return (
    // `toastId` identifies each failure occurrence so consecutive identical failures restart the banner.
    <Toast
      key={failure.toastId}
      text={editFailureLine(t, failure)}
      icon={<IconWarningOutlineRegular />}
      // The other failures name a cause, which takes longer to read.
      holdMs={failure.kind === 'not-utf8' ? 3000 : 5000}
      onDone={onDone}
    />
  )
}

/**
 * Ask whether to force save when a save was refused because the file changed or disappeared on disk.
 * @param props - whether the question is open, whether the file was deleted, and its answers.
 * @returns the dialog, or nothing while closed.
 */
export function SaveConflictDialog({ t, open, deleted, onCancel, onForceSave }: Localized & {
  readonly open: boolean
  readonly deleted: boolean
  readonly onCancel: () => void
  readonly onForceSave: () => void
}): ReactNode {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={t(deleted ? 'conflictDeleted' : 'conflictNotice')}
      tone="warning"
      closeLabel={t('unsavedCancel')}
      description={t(deleted ? 'forceSaveDeletedMessage' : 'forceSaveModifiedMessage')}
      footer={(
        <>
          <Button variant="outline" data-modal-autofocus data-textpreview-force-save-cancel onClick={onCancel}>
            {t('unsavedCancel')}
          </Button>
          <Button variant="primary" data-textpreview-force-save-confirm onClick={onForceSave}>
            {t('forceSave')}
          </Button>
        </>
      )}
    />
  )
}

/**
 * Ask whether to discard unsaved text.
 * @param props - whether the question is open, and its two answers.
 * @returns the dialog, or nothing while closed.
 */
export function UnsavedDialog({ t, open, onCancel, onDiscard }: Localized & {
  readonly open: boolean
  readonly onCancel: () => void
  readonly onDiscard: () => void
}): ReactNode {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={t('unsavedTitle')}
      tone="warning"
      closeLabel={t('unsavedCancel')}
      description={t('unsavedMessage')}
      footer={(
        <>
          <Button variant="outline" data-modal-autofocus data-textpreview-unsaved-cancel onClick={onCancel}>
            {t('unsavedCancel')}
          </Button>
          <Button variant="outline" className={css.discard} data-textpreview-unsaved-discard onClick={onDiscard}>
            {t('unsavedDiscard')}
          </Button>
        </>
      )}
    />
  )
}
