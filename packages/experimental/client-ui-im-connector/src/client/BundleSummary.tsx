/** The IM bundle's section on its Plugins detail page: how many bots exist and the way to the IM bots page. */
import { useEffect } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { ImBotsState } from './model.ts'
import type { NS } from './locales.ts'
import css from './BotsPage.module.css'

/** What the summary's registration supplies. */
export interface BundleSummaryInjected {
  readonly hooks: { readonly imBots: HostObservable<ImBotsState> }
  /**
   * Follow the bot count while the summary shows it.
   * @returns the function that stops watching.
   */
  readonly watch: () => () => void
  /** Show the IM bots page. */
  readonly openPage: () => void
}

/** Props the `plugins.bundle.config` slot renders the summary with. */
export type BundleSummaryProps = PropsRuntime<'plugins.bundle.config'> & PropsLocale<typeof NS> & InjectFace<BundleSummaryInjected>

/**
 * Show the bot count and a button that opens the IM bots page.
 * @param props - the translator, the bot state, its watcher and the page opener.
 * @returns the section body.
 */
export function BundleSummary({ t, useImBots, watch, openPage }: BundleSummaryProps) {
  const count = useImBots(state => state.snapshot?.bots.length)
  useEffect(() => watch(), [watch])
  return (
    <div className={css.summary}>
      <div className={css.summaryHead}>
        <h4>{t('summaryTitle')}</h4>
        {count === undefined ? null : <span className={css.summaryCount}>{t('summaryCount', { count: String(count) })}</span>}
      </div>
      <div className={css.summaryRow}>
        <p>{t('summaryText')}</p>
        <Button variant="outline" size="sm" className={css.summaryAction} onClick={openPage}>{t('openPage')}</Button>
      </div>
    </div>
  )
}
