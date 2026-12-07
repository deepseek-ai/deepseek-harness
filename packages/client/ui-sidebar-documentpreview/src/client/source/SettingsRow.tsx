/** General settings row for the switch that turns on the new file preview. */
import { useCallback, useState } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from './locales.ts'
import css from './SettingsRow.module.css'

/** The Host `ui-sidebar-documentpreview` field this row edits. */
export interface NewFilePreviewSettings {
  newFilePreview: boolean
}

/** Accepted settings and the writer supplied by the plugin. */
export interface SettingsRowInjected {
  hooks: { newFilePreview: HostObservable<ConfigFormSnapshot<NewFilePreviewSettings>> }
  /**
   * Write the switch.
   * @param enabled - requested value.
   * @returns whether the Host accepted it; transport failures reject.
   */
  setEnabled(enabled: boolean): Promise<boolean>
}

/**
 * Render the accepted value; a refused or failed write keeps it and shows an error.
 * @param props - settings hook, writer and localized copy.
 * @returns the General settings row.
 */
export function SettingsRow({ useNewFilePreview, setEnabled, t }:
  PropsRuntime<'settings.general.group.display.item'> & PropsLocale<'sidebarSourcePreview'> & InjectFace<SettingsRowInjected>) {
  const { value, status, writable } = useNewFilePreview(snapshot => snapshot)
  const [write, setWrite] = useState<'idle' | 'pending' | 'failed'>('idle')
  const change = useCallback((enabled: boolean): void => {
    setWrite('pending')
    void setEnabled(enabled)
      .then(accepted => accepted ? 'idle' as const : 'failed' as const, () => 'failed' as const)
      .then(setWrite)
  }, [setEnabled])
  return <div className={css.row}>
    <div>
      <div className={css.title}>{t('settings.title')}</div>
      {write === 'failed' && <div className={css.error} role="alert">{t('settings.error')}</div>}
    </div>
    <Switch label={t('settings.title')} checked={value?.newFilePreview === true}
      disabled={write === 'pending' || status !== 'ready' || !writable} onChange={change} />
  </div>
}
