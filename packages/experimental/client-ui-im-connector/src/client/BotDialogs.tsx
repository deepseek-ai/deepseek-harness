/** The dialogs one stored bot opens from its row: Edit, Check setup, Replace secret and Remove. */
import { useState } from 'react'
import { Checkbox, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ImBotId, ImBotUpdateRequest, ImBotView } from '../types.ts'
import type { BotsActions } from './actions.ts'
import type { Translate } from './copy.ts'
import { DialogFrame, PrimaryButton, SecondaryButton, TextField } from './DialogParts.tsx'
import { DispatchFields, dispatchDraft, dispatchOf, dispatchProblem, type DispatchDraft, type WorkspaceChoice } from './DispatchFields.tsx'
import { Readiness, type ReadinessCheck } from './Readiness.tsx'
import css from './Dialog.module.css'

function ids(text: string): string[] {
  return text.split(/[\s,]+/).filter(id => id !== '')
}

/** Props shared by the row dialogs. */
interface RowDialogProps {
  readonly t: Translate
  readonly bot: ImBotView
  readonly onClose: () => void
}

/**
 * Edit one bot's name, who may talk to it, its answering agent and whether it runs. A failed save keeps the dialog
 * open; the outcome is reported as an app-wide notice either way.
 * @param props - the bot, the save callback, the choice reader, the known Workspaces and the close callback.
 * @returns the open dialog.
 */
export function EditBotDialog({ t, bot, onClose, save, loadChoices, defaultDispatch, workspaces }: RowDialogProps & {
  readonly save: (id: ImBotId, patch: ImBotUpdateRequest) => Promise<boolean>
  readonly loadChoices: BotsActions['dispatchChoices']
  readonly defaultDispatch: boolean
  readonly workspaces: readonly WorkspaceChoice[]
}) {
  const [name, setName] = useState(bot.label)
  const [users, setUsers] = useState(bot.access.users.join('\n'))
  const [chats, setChats] = useState(bot.access.chats.join('\n'))
  const [writable, setWritable] = useState(bot.access.writable)
  const [enabled, setEnabled] = useState(bot.enabled)
  const [dispatch, setDispatch] = useState<DispatchDraft>(() => dispatchDraft(bot.access.dispatch, false))
  const [attempted, setAttempted] = useState(false)
  const [saving, setSaving] = useState(false)
  const open = users.trim() === '' && chats.trim() === ''
  const submit = async (): Promise<void> => {
    setAttempted(true)
    if (dispatchProblem(dispatch) !== undefined) return
    setSaving(true)
    const saved = await save(bot.id, {
      label: name.trim(), enabled,
      access: { users: ids(users), chats: ids(chats), writable, dispatch: dispatchOf(dispatch) },
    })
    setSaving(false)
    if (saved) onClose()
  }
  return (
    <DialogFrame title={t('editTitle')} closeLabel={t('close')} onClose={() => { if (!saving) onClose() }}
      footer={(
        <>
          <SecondaryButton disabled={saving} onClick={onClose}>{t('cancel')}</SecondaryButton>
          <PrimaryButton disabled={name.trim() === ''} busy={saving} busyLabel={t('waiting')} onClick={() => { void submit() }}>
            {t('save')}
          </PrimaryButton>
        </>
      )}>
      <TextField label={t('name')} value={name} onChange={setName} autofocus />
      <div className={css.switchRow}>
        <span className={css.switchText}>
          <span>{t('enabled')}</span>
          <span className={css.hint}>{t('enabledDescription')}</span>
        </span>
        <Switch label={t('enabled')} checked={enabled} onChange={setEnabled} />
      </div>
      <section className={css.section} aria-label={t('access')}>
        <h3 className={css.sectionTitle}>{t('access')}</h3>
        <TextField label={t('users')} value={users} onChange={setUsers} multiline hint={t('usersHint')} />
        <TextField label={t('chats')} value={chats} onChange={setChats} multiline hint={t('chatsHint')} />
        {open ? <p className={css.hint} role="status">{t('openAccess')}</p> : null}
        <Checkbox label={t('writable')} checked={writable} onChange={setWritable} />
      </section>
      <DispatchFields t={t} draft={dispatch} onChange={setDispatch} defaultDispatch={defaultDispatch} loadChoices={loadChoices}
        workspaces={workspaces} showProblem={attempted} />
    </DialogFrame>
  )
}

/**
 * Show whether one bot's application is set up; the page starts the check when it opens the dialog.
 * @param props - the bot, the running check, its restart and the close callback.
 * @returns the open dialog.
 */
export function CheckBotDialog({ t, bot, onClose, check, onRetry }: RowDialogProps & {
  readonly check: ReadinessCheck
  readonly onRetry: () => void
}) {
  return (
    <DialogFrame title={t('checkTitle', { name: bot.label })} closeLabel={t('close')} onClose={onClose}
      footer={(
        <>
          <SecondaryButton disabled={check.kind === 'checking'} onClick={onRetry}>{t('retry')}</SecondaryButton>
          <PrimaryButton onClick={onClose}>{t('done')}</PrimaryButton>
        </>
      )}>
      <Readiness check={check} t={t} />
    </DialogFrame>
  )
}

/**
 * Replace one bot's secret; a failed replacement keeps the dialog open.
 * @param props - the bot, the replace callback and the close callback.
 * @returns the open dialog.
 */
export function SecretDialog({ t, bot, onClose, replaceSecret }: RowDialogProps & { readonly replaceSecret: BotsActions['replaceSecret'] }) {
  const [secret, setSecret] = useState('')
  const [saving, setSaving] = useState(false)
  return (
    <DialogFrame title={t('secretTitle')} description={t('secretDescription')} closeLabel={t('close')}
      onClose={() => { if (!saving) onClose() }}
      footer={(
        <>
          <SecondaryButton disabled={saving} onClick={onClose}>{t('cancel')}</SecondaryButton>
          <PrimaryButton disabled={secret === ''} busy={saving} busyLabel={t('waiting')} onClick={() => {
            setSaving(true)
            void replaceSecret(bot.id, secret).then((saved) => {
              setSaving(false)
              if (saved) onClose()
            })
          }}>{t('save')}</PrimaryButton>
        </>
      )}>
      <TextField label={t('secretField')} value={secret} onChange={setSecret} secret autofocus />
    </DialogFrame>
  )
}

/**
 * Confirm removing one bot. The removal starts when the dialog closes, and its outcome is an app-wide notice.
 * @param props - the bot, the confirm callback and the close callback.
 * @returns the open dialog.
 */
export function RemoveBotDialog({ t, bot, onClose, onConfirm }: RowDialogProps & { readonly onConfirm: () => void }) {
  return (
    <DialogFrame title={t('removeTitle', { name: bot.label })} description={t('removeDescription')} closeLabel={t('close')}
      onClose={onClose}
      footer={(
        <>
          <SecondaryButton onClick={onClose}>{t('cancel')}</SecondaryButton>
          <PrimaryButton danger onClick={() => { onClose(); onConfirm() }}>{t('remove')}</PrimaryButton>
        </>
      )} />
  )
}
