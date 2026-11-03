/** One stored bot: its run state, switch, readiness check, access editor, secret replacement and removal. */
import { useEffect, useId, useRef, useState } from 'react'
import { Button, Modal, StateDot, Switch, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ImBotReadinessView, ImBotView } from '../types.ts'
import { AccessFields, accessDraft, accessOf, accessProblem, type AccessDraft } from './AccessFields.tsx'
import { Failure } from './Failure.tsx'
import { issueText, platformName, stateText, type Translate } from './copy.ts'
import type { ImBotsModel } from './model.ts'
import css from './ImConnector.module.css'

/** Props of {@link BotCard}. */
export interface BotCardProps {
  readonly t: Translate
  readonly model: ImBotsModel
  readonly bot: ImBotView
  readonly defaultDispatch: boolean
}

/** The readiness check of one card. */
type Check =
  | { readonly kind: 'idle' }
  | { readonly kind: 'checking' }
  | { readonly kind: 'done'; readonly readiness: ImBotReadinessView }
  | { readonly kind: 'failed'; readonly error: unknown }

function Readiness({ check, t }: { readonly check: Check; readonly t: Translate }) {
  switch (check.kind) {
    case 'idle': return null
    case 'checking': return <p role="status" className={css.hint}>{t('checking')}</p>
    case 'failed': return <Failure t={t} error={check.error} />
    case 'done': {
      const { readiness } = check
      if (readiness.kind === 'ready') return <p role="status" className={css.ready}>{t('ready')}</p>
      if (readiness.kind === 'unknown') return <p role="status" className={css.warning}>{t('readinessUnknown', { error: readiness.error })}</p>
      return (
        <ul className={css.issues} aria-label={t('issues')}>
          {readiness.issues.map(issue => (
            <li key={issue.code}>
              <span>{issueText(issue, t)}</span>
              {issue.items !== undefined && issue.items.length > 0 && <code>{issue.items.join(', ')}</code>}
              {issue.url !== undefined && <a href={issue.url} target="_blank" rel="noreferrer">{t('resolve')}</a>}
            </li>
          ))}
        </ul>
      )
    }
  }
}

/**
 * Render one bot with its actions.
 * @param props - the bot, the model and whether a default dispatcher exists.
 * @returns the bot's card.
 */
export function BotCard({ t, model, bot, defaultDispatch }: BotCardProps) {
  const labelId = useId(), secretId = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const [panel, setPanel] = useState<'none' | 'edit' | 'secret'>('none')
  const [label, setLabel] = useState(bot.label)
  const [draft, setDraft] = useState<AccessDraft>(() => accessDraft(bot.access))
  const [secret, setSecret] = useState('')
  const [removing, setRemoving] = useState(false)
  const [check, setCheck] = useState<Check>({ kind: 'idle' })
  const checking = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => { checking.current?.abort() }, [])

  const act = async (action: () => Promise<void>): Promise<boolean> => {
    setBusy(true)
    setError(undefined)
    try {
      await action()
      return true
    } catch (failure) {
      setError(failure)
      return false
    } finally {
      setBusy(false)
    }
  }
  const runCheck = async (): Promise<void> => {
    checking.current?.abort()
    const controller = new AbortController()
    checking.current = controller
    setCheck({ kind: 'checking' })
    try {
      const readiness = await model.check(bot.id, controller.signal)
      setCheck({ kind: 'done', readiness })
    } catch (failure) {
      if (!controller.signal.aborted) setCheck({ kind: 'failed', error: failure })
    }
  }
  const openEdit = (): void => {
    setLabel(bot.label)
    setDraft(accessDraft(bot.access))
    setPanel('edit')
  }
  const state = stateText(bot.state, t)
  const { dispatch } = bot.access
  return (
    <article className={css.card} data-bot-id={bot.id}>
      <div className={css.cardHead}>
        <strong className={css.title}>{bot.label}</strong>
        <Tag tone="neutral">{platformName(bot.platform, t)}</Tag>
        <span className={css.state}><StateDot state={state.dot} />{state.label}</span>
        <Switch label={t('enabled')} checked={bot.enabled} disabled={busy}
          onChange={(enabled) => { void act(() => model.update(bot.id, { enabled })) }} />
      </div>
      <p className={css.meta}>{t('appId', { appId: bot.appId })}</p>
      <p className={css.meta}>
        {bot.access.users.length === 0 && bot.access.chats.length === 0
          ? t('openAccess')
          : t('accessSummary', { users: String(bot.access.users.length), chats: String(bot.access.chats.length) })}
      </p>
      <p className={css.meta}>
        {dispatch === undefined
          ? t(defaultDispatch ? 'noDispatchDefault' : 'noDispatchIgnored')
          : t('dispatchSummary', { preset: dispatch.agentPreset, model: `${dispatch.provider}/${dispatch.model}`, cwd: dispatch.cwd })}
      </p>
      <div className={css.actions}>
        <Button size="sm" variant="outline" disabled={check.kind === 'checking'} onClick={() => { void runCheck() }}>{t('check')}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={openEdit}>{t('edit')}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setSecret(''); setPanel('secret') }}>{t('replaceSecret')}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setRemoving(true) }}>{t('remove')}</Button>
      </div>
      <Readiness check={check} t={t} />
      {panel === 'edit' && (
        <div className={css.panel}>
          <div className={css.field}>
            <label htmlFor={labelId}>{t('label')}</label>
            <input id={labelId} className={css.text} value={label} disabled={busy} onChange={(event) => { setLabel(event.target.value) }} />
          </div>
          <AccessFields t={t} model={model} draft={draft} onChange={setDraft} defaultDispatch={defaultDispatch} disabled={busy} />
          <div className={css.actions}>
            <Button size="sm" variant="primary" disabled={busy || label.trim() === '' || accessProblem(draft) !== undefined}
              onClick={() => {
                void act(() => model.update(bot.id, { label: label.trim(), access: accessOf(draft) }))
                  .then((saved) => { if (saved) setPanel('none') })
              }}>{t('save')}</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setPanel('none') }}>{t('cancel')}</Button>
          </div>
        </div>
      )}
      {panel === 'secret' && (
        <div className={css.panel}>
          <div className={css.field}>
            <label htmlFor={secretId}>{t('secretField')}</label>
            <input id={secretId} className={css.text} type="password" autoComplete="off" value={secret} disabled={busy}
              onChange={(event) => { setSecret(event.target.value) }} />
          </div>
          <div className={css.actions}>
            <Button size="sm" variant="primary" disabled={busy || secret === ''}
              onClick={() => {
                void act(() => model.setSecret(bot.id, secret)).then((saved) => { if (saved) setPanel('none') })
              }}>{t('save')}</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setPanel('none') }}>{t('cancel')}</Button>
          </div>
        </div>
      )}
      {error !== undefined && <Failure t={t} error={error} />}
      <Modal open={removing} onClose={() => { setRemoving(false) }} title={t('removeTitle', { label: bot.label })}
        description={t('removeDescription')} closeLabel={t('cancel')} tone="warning"
        footer={(
          <>
            <Button size="sm" variant="ghost" onClick={() => { setRemoving(false) }}>{t('cancel')}</Button>
            <Button size="sm" variant="primary" onClick={() => { setRemoving(false); void act(() => model.remove(bot.id)) }}>
              {t('remove')}
            </Button>
          </>
        )} />
    </article>
  )
}
