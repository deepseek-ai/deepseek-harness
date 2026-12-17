/** Rename dialog owned by the side conversation plugin. */
import { useCallback, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SidechatRenameTarget } from './control.ts'
import type { NS } from './locales.ts'
import css from './views.module.css'

type Translate = PropsLocale<typeof NS>['t']

function useDialogSubmit(onClose: () => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const close = useCallback((): void => { if (!busy) onClose() }, [busy, onClose])
  const run = useCallback((work: () => Promise<void>): void => {
    setBusy(true)
    setError(null)
    work().then(
      () => { setBusy(false); onClose() },
      (reason: unknown) => { setBusy(false); setError(reason instanceof Error ? reason.message : String(reason)) },
    )
  }, [onClose])
  const clearError = useCallback((): void => { setError(null) }, [])
  return { busy, error, clearError, close, run }
}

/**
 * Modal form that edits a side conversation's title and submits through `session.rename`.
 * @param props - pending rename target, submit callback, dismissal callback, and bound translator.
 * @returns open rename modal.
 */
export function SidechatRenameModal({ target, onRename, onClose, t }: {
  readonly target: SidechatRenameTarget
  readonly onRename: (sessionId: SessionId, title: string) => Promise<void>
  readonly onClose: () => void
  readonly t: Translate
}) {
  const [draft, setDraft] = useState(target.title)
  const [composing, setComposing] = useState(false)
  const { busy, error, clearError, close, run } = useDialogSubmit(onClose)
  const trimmed = draft.trim()
  const disabled = busy || trimmed === ''
  const submit = useCallback((): void => {
    if (!disabled) run(() => onRename(target.sessionId, trimmed))
  }, [disabled, onRename, run, target.sessionId, trimmed])
  return (
    <Modal
      open
      onClose={close}
      closeLabel={t('close')}
      title={t('rename.title')}
      footer={(
        <>
          <Button variant="outline" disabled={busy} onClick={close}>{t('cancel')}</Button>
          <Button variant="primary" disabled={disabled} onClick={submit}>{t('menu.rename')}</Button>
        </>
      )}
    >
      <input
        className={css.dialogInput}
        value={draft}
        aria-label={t('rename.field')}
        data-modal-autofocus
        disabled={busy}
        onFocus={(event) => { event.target.select() }}
        onChange={(event) => { setDraft(event.target.value); clearError() }}
        onCompositionStart={() => { setComposing(true) }}
        onCompositionEnd={() => { setComposing(false) }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !composing && !event.nativeEvent.isComposing) {
            event.preventDefault()
            submit()
          }
        }}
      />
      {error !== null && <div className={css.dialogError} role="alert">{error}</div>}
    </Modal>
  )
}
