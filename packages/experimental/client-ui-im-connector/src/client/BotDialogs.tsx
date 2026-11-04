/** The dialogs one stored bot opens from its row: Edit, Check setup, Replace secret and Remove. */
import { useState } from 'react'
import { IconUsersOutlineRegular, IconUserOutlineRegular, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ImBotAccessView, ImBotId, ImBotUpdateRequest, ImBotView } from '../types.ts'
import type { BotsActions } from './actions.ts'
import { accessKind, type AccessKind, type Translate } from './copy.ts'
import { ChoiceCards, DialogFrame, PrimaryButton, SecondaryButton, TextField, type ChoiceCard } from './DialogParts.tsx'
import { DispatchFields, dispatchDraft, dispatchOf, dispatchProblem, type DispatchDraft, type WorkspaceChoice } from './DispatchFields.tsx'
import { Readiness, type ReadinessCheck } from './Readiness.tsx'
import css from './Dialog.module.css'

/**
 * The access a choice saves. Agents may always publish into the admitted chats, since the bot's own agent answers
 * through that right; a kept list keeps its users and chats.
 */
function accessOf(bot: ImBotView, kind: AccessKind): Pick<ImBotAccessView, 'users' | 'chats' | 'writable'> {
  switch (kind) {
    /* v8 ignore next -- the Only me choice is offered only for a bot with an owner */
    case 'owner': return { users: bot.owner === undefined ? [] : [bot.owner], chats: [], writable: true }
    case 'anyone': return { users: [], chats: [], writable: true }
    case 'limited': return { users: bot.access.users, chats: bot.access.chats, writable: true }
  }
}

/** The owner's avatar, or the person glyph when the platform derives none or it fails to load. */
function OwnerMark({ avatar }: { readonly avatar: string | undefined }) {
  const [failed, setFailed] = useState(false)
  if (avatar === undefined || failed) return <IconUserOutlineRegular size={20} />
  return <img src={avatar} className={css.ownerAvatar} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => { setFailed(true) }} />
}

/**
 * The access choices of one bot: only its owner when it has one, everyone, and its current list when it has one
 * neither choice describes.
 */
function accessCards(bot: ImBotView, t: Translate): ChoiceCard<AccessKind>[] {
  const cards: ChoiceCard<AccessKind>[] = []
  if (bot.owner !== undefined) {
    cards.push({
      value: 'owner', title: t('accessChoiceOwner'), description: t('accessChoiceOwnerDescription'),
      icon: <OwnerMark avatar={bot.ownerAvatar} />,
    })
  }
  cards.push({
    value: 'anyone', title: t('accessChoiceAnyone'), description: t('accessChoiceAnyoneDescription'),
    icon: <IconUsersOutlineRegular size={20} />,
  })
  if (accessKind(bot) === 'limited') {
    cards.push({
      value: 'limited', title: t('accessChoiceKeep'),
      description: t('accessChoiceKeepDescription', { users: String(bot.access.users.length), chats: String(bot.access.chats.length) }),
    })
  }
  return cards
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
  const [access, setAccess] = useState<AccessKind>(() => accessKind(bot))
  const [enabled, setEnabled] = useState(bot.enabled)
  const [dispatch, setDispatch] = useState<DispatchDraft>(() => dispatchDraft(bot.access.dispatch, !defaultDispatch))
  const [attempted, setAttempted] = useState(false)
  const [saving, setSaving] = useState(false)
  const submit = async (): Promise<void> => {
    setAttempted(true)
    if (dispatchProblem(dispatch) !== undefined) return
    setSaving(true)
    const saved = await save(bot.id, {
      label: name.trim(), enabled,
      access: { ...accessOf(bot, access), dispatch: dispatchOf(dispatch) },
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
        <ChoiceCards label={t('access')} value={access} onChange={setAccess} cards={accessCards(bot, t)} />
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
