/** Rename and stop-and-archive dialogs owned by the side conversation plugin. */
import { useCallback, useState } from 'react'
import type { SessionActivity } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SidechatArchiveConfirm, SidechatRenameTarget } from './control.ts'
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

/**
 * Modal confirmation listing running work that archiving a side conversation will stop.
 * @param props - pending confirmation target, stop-and-archive callback, dismissal callback, and bound translator.
 * @returns open confirmation modal.
 */
export function SidechatArchiveModal({ target, onConfirm, onClose, t }: {
  readonly target: SidechatArchiveConfirm
  readonly onConfirm: (sessionId: SessionId) => Promise<void>
  readonly onClose: () => void
  readonly t: Translate
}) {
  const { busy, error, close, run } = useDialogSubmit(onClose)
  const confirm = useCallback((): void => {
    run(() => onConfirm(target.sessionId))
  }, [onConfirm, run, target.sessionId])
  return (
    <Modal
      open
      title={t('archive.confirm.title')}
      description={t('archive.confirm.desc', { title: target.displayTitle })}
      closeLabel={t('close')}
      onClose={close}
      footer={(
        <>
          <Button variant="outline" disabled={busy} onClick={close}>{t('cancel')}</Button>
          <Button variant="outline" className={css.dangerAction} disabled={busy} onClick={confirm}>
            {t('archive.confirm.action')}
          </Button>
        </>
      )}
    >
      <ul className={css.activityList} aria-label={t('archive.confirm.activity')}>
        {target.activity.map((entry, index) => (
          <li key={`${entry.kind}-${String(index)}`}>{formatActivity(entry, t)}</li>
        ))}
      </ul>
      {busy && <div className={css.dialogStatus} role="status">{t('archive.confirm.pending')}</div>}
      {error !== null && <div className={css.dialogError} role="alert">{error}</div>}
    </Modal>
  )
}

function formatActivity(entry: SessionActivity, t: Translate): string {
  const items = entry.items ?? []
  const n = items.length
  const names = items.map(item => item.label ?? item.id).join(t('archive.confirm.listSeparator'))
  const plural = n === 1 ? 'one' : 'other'
  const kind: string = entry.kind
  switch (kind) {
    case 'turn': return t('archive.confirm.turn')
    case 'subagent': return t(`archive.confirm.subagents.${plural}`, { n, names })
    case 'job': return t(`archive.confirm.jobs.${plural}`, { n, names })
    case 'schedule': return t(`archive.confirm.schedules.${plural}`, { n, names })
    default: return t(`archive.confirm.other.${plural}`, { kind, n })
  }
}
