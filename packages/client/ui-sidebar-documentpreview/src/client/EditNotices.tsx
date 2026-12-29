/** What the preview tells and asks while a file is being edited. */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import { editFailureLine } from './failure-line.ts'
import type { EditFailure } from './store.ts'
import css from './TextPreview.module.css'

/** The preview's bound copy. */
interface Localized {
  readonly t: TranslateNS<'sidebarDocumentPreview'>
}

/** The notices about an edited file, and the two ways to resolve an outside change. */
export interface EditNoticeProps extends Localized {
  /** Whether an outside change blocks saving. */
  readonly conflict: boolean
  /** Whether the outside change deleted the file. */
  readonly missing: boolean
  /** Whether a pending load or save disables both choices. */
  readonly locked: boolean
  /** Why the last load or save failed. */
  readonly failure: EditFailure | undefined
  /** Replace the draft with the file on disk. */
  readonly onReload: () => void
  /** Save the draft over what the disk holds now. */
  readonly onOverwrite: () => void
}

/**
 * Notices above the preview: an outside change that blocks saving, and why the last load or save failed.
 * @param props - what to show, and what its buttons do.
 * @returns the notices, or nothing.
 */
export function EditNotice({ t, conflict, missing, locked, failure, onReload, onOverwrite }: EditNoticeProps): ReactNode {
  return (
    <>
      {conflict && (
        <p className={clsx(css.changed, css.conflict)} role="alert" data-textpreview-conflict>
          <span className={css.question}>{t(missing ? 'conflictDeleted' : 'conflictNotice')}</span>
          <span className={css.answers}>
            <button type="button" className={css.action} disabled={locked} data-textpreview-conflict-reload onClick={onReload}>
              {t('reloadFromDisk')}
            </button>
            <button type="button" className={css.action} disabled={locked} data-textpreview-conflict-overwrite onClick={onOverwrite}
              // The notice goes away with the save, and a press would take the cursor out of the text for that.
              onMouseDown={(event) => { event.preventDefault() }}>
              {t('overwrite')}
            </button>
          </span>
        </p>
      )}
      {failure !== undefined && (
        <p className={css.changed} role="alert" data-textpreview-edit-failed>
          <span>{editFailureLine(t, failure)}</span>
        </p>
      )}
    </>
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
