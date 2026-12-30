/** What the preview tells and asks while a file is being edited. */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Button, Modal, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import { editFailureLine } from './failure-line.ts'
import type { EditFailure } from './store.ts'
import css from './TextPreview.module.css'

/** The preview's bound copy. */
interface Localized {
  readonly t: TranslateNS<'sidebarDocumentPreview'>
}

/** Non-blocking notices above the editor: an outside-change notice and load/save failures. */
export interface EditNoticeProps extends Localized {
  /** Whether the disk changed while text is unsaved. */
  readonly outsideChange: boolean
  /** Why the last load or save failed. */
  readonly failure: EditFailure | undefined
}

/**
 * Notices above the editor: an outside-change card without action buttons and why the last load or save failed.
 * @param props - what to show.
 * @returns the notices, or nothing.
 */
export function EditNotice({ t, outsideChange, failure }: EditNoticeProps): ReactNode {
  return (
    <>
      {outsideChange && (
        <div className={clsx(css.editNotice, css.editNoticeConflict)} role="alert" data-textpreview-conflict>
          <span className={css.editNoticeText}>
            <StateDot state="warning" size={10} />
            <span>{t('conflictNotice')}</span>
          </span>
        </div>
      )}
      {failure !== undefined && (
        <div className={clsx(css.editNotice, css.editNoticeError)} role="alert" data-textpreview-edit-failed>
          <span className={css.editNoticeText}>
            <StateDot state="error" size={10} />
            <span>{editFailureLine(t, failure)}</span>
          </span>
        </div>
      )}
    </>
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
