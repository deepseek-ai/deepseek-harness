/** The bot list on the IM bundle's plugin page. */
import { useEffect, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import { AddBot } from './AddBot.tsx'
import { BotCard } from './BotCard.tsx'
import type { ImBotsModel, ImBotsState } from './model.ts'
import type { NS } from './locales.ts'
import css from './ImConnector.module.css'

/** What the page's registration supplies: the shared bot state and its model. */
export interface BotsPageInjected {
  hooks: { imBots: HostObservable<ImBotsState> }
  model: ImBotsModel
}

/** Props the slot renders the page with. */
export type BotsPageProps = PropsRuntime<'plugins.bundle.config'> & PropsLocale<typeof NS> & InjectFace<BotsPageInjected>

/**
 * List the stored bots and add new ones; the list refreshes while the page is open.
 * @param props - the slot's runtime props, the translator, the bot state and the model.
 * @returns the bot page.
 */
export function BotsPage({ t, useImBots, model }: BotsPageProps) {
  const { phase, snapshot } = useImBots(value => value)
  const [adding, setAdding] = useState(false)
  useEffect(() => model.watch(), [model])
  const platforms = snapshot?.platforms ?? []
  const defaultDispatch = snapshot?.defaultDispatch ?? false
  return (
    <section className={css.page} aria-label={t('bots')}>
      <div className={css.pageHead}>
        <h3>{t('bots')}</h3>
        <Button size="sm" variant="primary" disabled={adding || platforms.length === 0} onClick={() => { setAdding(true) }}>
          {t('addBot')}
        </Button>
      </div>
      {phase === 'loading' && <p role="status" className={css.hint}>{t('loading')}</p>}
      {phase === 'failed' && (
        <div className={css.error} role="alert">
          <p>{t('loadFailed')}</p>
          <Button size="sm" variant="outline" onClick={() => { void model.refresh() }}>{t('retry')}</Button>
        </div>
      )}
      {snapshot !== undefined && platforms.length === 0 && <p className={css.hint}>{t('noPlatforms')}</p>}
      {adding && (
        <AddBot t={t} model={model} platforms={platforms} defaultDispatch={defaultDispatch} onClose={() => { setAdding(false) }} />
      )}
      {snapshot?.bots.length === 0 && !adding && <p className={css.hint}>{t('empty')}</p>}
      {snapshot?.bots.map(bot => <BotCard key={bot.id} t={t} model={model} bot={bot} defaultDispatch={defaultDispatch} />)}
    </section>
  )
}
