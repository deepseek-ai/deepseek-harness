/** Dialog that names the new branch of a requested worktree, from the New Session option or after a failed attempt. */

import { useCallback, useId, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react'
import clsx from 'clsx'
import { Button, Checkbox, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { branchLabel, branchNameProblem } from '../branch-name.ts'
import type { NS } from './locales.ts'
import css from './WorktreeNameDialog.module.css'

/**
 * Outcome of a worktree request: accepted; refused for its branch name, which the dialog shows; or failed otherwise,
 * which the request reports itself.
 */
export type WorktreeRequestResult = 'accepted' | 'invalid-name' | 'branch-exists' | 'failed'

/** The browser's last choice of whether a new name starts with the prefix. */
export interface WorktreePrefixChoice {
  /** @returns whether the field of a request without a name starts with the prefix; true until the user unchecks it. */
  readonly get: () => boolean
  /** @param prefixed - whether the user's checkbox click or requested name keeps the prefix. */
  readonly set: (prefixed: boolean) => void
}

/** Props of the naming dialog. */
export interface WorktreeNameDialogProps extends PropsLocale<typeof NS> {
  /** `name` names the branch of the open request; `retry` renames it after a failed attempt, then tries again. */
  readonly mode: 'name' | 'retry'
  /** The chosen name the field starts with, or null for a request without one. */
  readonly initial: string | null
  /** Prefix of generated names; a field that holds only the prefix names no branch yet. */
  readonly prefix: string
  /** Whether a field without a chosen name starts with the prefix; the dialog records each checkbox click and each requested name. */
  readonly prefixChoice: WorktreePrefixChoice
  /** Base of the request, or null for HEAD. */
  readonly from: string | null
  /** Whether the request already names its branch, which offers a return to generated names. */
  readonly named: boolean
  /**
   * Request the worktree on `name`, or on generated names for null; in `retry` mode the caller also tries again
   * once the request is accepted.
   */
  readonly submit: (name: string | null) => Promise<WorktreeRequestResult>
  /** Close the dialog without a request. */
  readonly close: () => void
}

/**
 * Render the dialog: one branch name field checked against Git's branch-name rules while it is typed, and checked by
 * the Host when it is confirmed, and, for a non-empty prefix, a checkbox that is checked while the field starts with
 * the prefix and adds or removes it. Each click and each requested name records whether the name starts with the
 * prefix. A refused name keeps the dialog open with the reason under the field; an accepted request closes it.
 * @param props - mode, chosen name, prefix, the remembered prefix choice, base, the request, and copy.
 * @returns the dialog.
 */
export function WorktreeNameDialog({
  mode, initial, prefix, prefixChoice, from, named, submit, close, t,
}: WorktreeNameDialogProps): ReactNode {
  const [value, setValue] = useState(() => initial ?? (prefixChoice.get() ? prefix : ''))
  const [refusal, setRefusal] = useState<{ readonly name: string; readonly text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const fieldId = useId()
  const messageId = useId()
  // A field that is empty or holds only the prefix names no branch yet, so it gets the hint rather than a rule it
  // breaks, such as a trailing `/`.
  const blank = value === '' || value === prefix
  const prefixed = prefix !== '' && value.startsWith(prefix)
  const problem = blank ? null : branchNameProblem(value)
  const error = problem !== null ? t(`branchName.${problem}`) : refusal?.name === value ? refusal.text : null
  const retry = mode === 'retry'
  const send = useCallback((name: string | null): void => {
    if (name !== null && prefix !== '') prefixChoice.set(name.startsWith(prefix))
    setBusy(true)
    void submit(name).then((result) => {
      setBusy(false)
      if (result === 'accepted') close()
      else if (name !== null && result === 'branch-exists') setRefusal({ name, text: t('branchName.exists', { name }) })
      else if (name !== null && result === 'invalid-name') setRefusal({ name, text: t('branchName.invalid') })
    })
  }, [close, prefix, prefixChoice, submit, t])
  const confirmable = !busy && error === null && !blank
  const base = from === null ? null : branchLabel(from)
  let hint = base === null ? t('nameDialog.hintHead') : t('nameDialog.hint', { branch: base })
  if (blank && prefixed) hint = t('nameDialog.prefixOnly')
  const sendGenerated = useCallback((): void => { send(null) }, [send])
  const sendValue = useCallback((): void => { send(value) }, [send, value])
  const changeValue = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setValue(event.target.value) }, [])
  const pressEnter = useCallback((event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
    event.preventDefault()
    if (confirmable) send(value)
  }, [confirmable, send, value])
  const togglePrefix = useCallback((next: boolean): void => {
    setValue(next ? `${prefix}${value}` : value.slice(prefix.length))
    prefixChoice.set(next)
  }, [prefix, prefixChoice, value])
  return (
    <Modal open onClose={close} title={t(retry ? 'nameDialog.retryTitle' : 'nameDialog.title')} closeLabel={t('nameDialog.close')}
      footer={<>
        {named && !retry && (
          <Button variant="outline" className={css.auto} disabled={busy} onClick={sendGenerated}>{t('nameDialog.auto')}</Button>
        )}
        <Button variant="outline" onClick={close}>{t('nameDialog.cancel')}</Button>
        <Button variant="primary" disabled={!confirmable} onClick={sendValue}>
          {t(retry ? 'nameDialog.retry' : 'nameDialog.confirm')}
        </Button>
      </>}>
      <div className={css.form} data-forge-worktree-name="">
        <label className={css.label} htmlFor={fieldId}>{t('nameDialog.field')}</label>
        <Input id={fieldId} data-modal-autofocus className={clsx(css.field, error !== null && css.invalid)} value={value}
          spellCheck={false} autoCapitalize="off" autoComplete="off" aria-invalid={error !== null} aria-describedby={messageId}
          onChange={changeValue}
          onKeyDown={pressEnter} />
        <p id={messageId} className={clsx(css.message, error !== null && css.error)} role={error === null ? undefined : 'alert'}>{error ?? hint}</p>
        {prefix !== '' && (
          <Checkbox checked={prefixed} disabled={busy} label={t('nameDialog.prefix', { prefix })} onChange={togglePrefix} />
        )}
      </div>
    </Modal>
  )
}
