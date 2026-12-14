/** Built-in Computer Use settings and profile switch. */
import { useCallback, useState } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PluginConfigViewProps } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { PermissionPanel, PermissionSetup, type PermissionPanelProps } from './PermissionPanel.tsx'
import preview from './assets/preview.svg'
import previewZh from './assets/preview.zh.svg'
import css from './PermissionPanel.module.css'

/** @param props Profile preferences, language, and native permission controls. @returns The card description or settings page. */
export function ComputerUseSettings(props: PermissionPanelProps & PluginConfigViewProps & { chinese: () => boolean }) {
  const enabled = props.useCuaInputPreference(state => state.value?.enabled === true)
  if (props.view === 'summary') return props.t('computerUseDescription')
  return <>
    <div data-detail-document><img className={css.preview} alt={props.t('computerUseDescription')} src={props.chinese() ? previewZh : preview} /></div>
    {enabled && <PermissionPanel {...props} />}
  </>
}

/** @param props The profile switch and permission setup actions. @returns Activation control for the card or its detail page. */
export function ComputerUseControl(props: PermissionPanelProps & {
  setEnabled: (on: boolean) => Promise<boolean>
  openDetails: () => void
}) {
  const { t, setEnabled, openDetails } = props
  const form = props.useCuaInputPreference(state => state)
  const changing = props.useCuaPermissions(state => state.changing)
  const [setup, setSetup] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = useCallback(async (enabled: boolean) => {
    setError(null)
    try {
      if (await setEnabled(enabled)) setSetup(enabled)
      else setError(t('inputNotSaved'))
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
    }
  }, [setEnabled, t])
  const change = useCallback((enabled: boolean) => { void save(enabled) }, [save])
  const dismiss = useCallback(() => { setSetup(false) }, [])
  const show = useCallback(() => { setSetup(false); openDetails() }, [openDetails])
  return <>
    <Switch label={t('enableComputerUse')} checked={form.value?.enabled === true}
      disabled={!form.writable || changing} onChange={change} />
    {error !== null && <span role="alert">{error}</span>}
    {setup && form.value?.enabled && <PermissionSetup {...props} onDismiss={dismiss} onOpenDetails={show} />}
  </>
}
