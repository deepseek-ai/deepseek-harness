/** Built-in Computer Use settings and profile switch. */
import { useCallback, useState } from 'react'
import type { OwnerOf, PropsLocale, PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots/client'
import { IconWarningOutlineRegular, Switch, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PluginConfigViewProps } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { PermissionPanel, PermissionSetup, type PermissionPanelProps } from './PermissionPanel.tsx'
import preview from './assets/preview.svg'
import previewZh from './assets/preview.zh.svg'

/** @param props Active language and plugin preview renderer. @returns The localized feature image in the detail header. */
export function ComputerUsePreview(props: PropsLocale<'cuaPermissions'> & PropsRenderFactories & { chinese: () => boolean }) {
  return <div data-detail-document>
    {props.renderFactorySlot('plugins.detail.preview', {
      title: props.t('computerUse'),
      image: { src: props.chinese() ? previewZh : preview, alt: props.t('computerUseDescription') },
    })}
  </div>
}

/** @param props Profile preferences and native permission controls. @returns The card description or settings page. */
export function ComputerUseSettings(props: PermissionPanelProps & PluginConfigViewProps) {
  const enabled = props.useCuaInputPreference(state => state.value?.enabled === true)
  if (props.view === 'summary') return props.t('computerUseDescription')
  return enabled ? <PermissionPanel {...props} /> : null
}

/** @param props The profile switch and permission setup actions. @returns Activation control with transient failure feedback. */
export function ComputerUseControl(props: PermissionPanelProps & OwnerOf<'plugins.item.control'> & PropsRenderFactories & {
  setEnabled: (on: boolean) => Promise<boolean>
  openDetails: () => void
}) {
  const { t, setEnabled, openDetails } = props
  const form = props.useCuaInputPreference(state => state)
  const changing = props.useCuaPermissions(state => state.changing)
  const [setup, setSetup] = useState(false)
  const [failure, setFailure] = useState<'failedEnable' | 'failedDisable' | null>(null)
  const clearFailure = useCallback(() => { setFailure(null) }, [])
  const save = useCallback(async (enabled: boolean) => {
    clearFailure()
    const saved = await setEnabled(enabled).catch(() => false)
    if (saved) setSetup(enabled)
    else setFailure(enabled ? 'failedEnable' : 'failedDisable')
  }, [clearFailure, setEnabled])
  const change = useCallback((enabled: boolean) => { void save(enabled) }, [save])
  const dismiss = useCallback(() => { setSetup(false) }, [])
  const show = useCallback(() => { setSetup(false); openDetails() }, [openDetails])
  const toggle = { label: t('enableComputerUse'), checked: form.value?.enabled === true, disabled: !form.writable || changing, onChange: change }
  return <>
    {props.view === 'detail'
      ? props.renderFactorySlot('plugins.detail.toggle', { ...toggle, primary: true, busy: changing })
      : <Switch {...toggle} />}
    {failure !== null && <Toast text={t(failure)} icon={<IconWarningOutlineRegular />} onDone={clearFailure} />}
    {setup && form.value?.enabled && <PermissionSetup {...props} onDismiss={dismiss} onOpenDetails={show} />}
  </>
}
