/** General display setting that turns automatic previews on or off for this client. */
import type { ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PreferenceInjected } from './mount.ts'
import css from './AppCast.module.css'

/**
 * Toggle automatic previews for this client.
 * @param props Local persistent preference and translated label.
 * @returns Display settings switch.
 */
export function SettingsRow({ t, useEnabled, setEnabled }: PropsRuntime<'settings.general.group.display.item'>
  & PropsLocale<'appCast'> & InjectFace<PreferenceInjected>): ReactNode {
  return <div className={css.preference}><span>{t('enabled')}</span>
    <Switch checked={useEnabled(value => value)} label={t('enabled')} onChange={setEnabled} /></div>
}
