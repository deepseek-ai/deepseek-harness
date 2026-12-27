/** Create a plugin through the Code mode from the Add plugin menu. */
import { useCallback, useEffect } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { IconAgentPresetOutlineRegular, MenuItemButton } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AgentPresetSettingsState } from './settings-store.ts'
import css from './CreatePluginMenuItem.module.css'

/** Roster and navigation supplied by the preset plugin. */
export interface CreatePluginMenuItemInjected {
  hooks: {
    agentPresets: SnapshotStore<AgentPresetSettingsState>
  }
  load: () => Promise<void>
  startPluginDraft: () => void
}

type CreatePluginMenuItemProps = PropsRuntime<'plugins.add.actions'>
  & PropsLocale<'settings.agentPreset'> & InjectFace<CreatePluginMenuItemInjected>

/**
 * Close the Add plugin menu before opening Code mode without sending a message.
 * @param props - locale, roster, dismissal and navigation callbacks.
 * @returns a stable menu item that explains why Code mode is unavailable.
 */
export function CreatePluginMenuItem({
  t, useAgentPresets, load, onDismiss, startPluginDraft,
}: CreatePluginMenuItemProps) {
  const roster = useAgentPresets(state => state)
  const enabled = roster.status === 'ready' && roster.options.some(option => option.id === 'ptc')
  useEffect(() => { void load() }, [load])

  let description = t('createPluginDescription')
  if (roster.status === 'idle' || roster.status === 'loading') description = t('createPluginChecking')
  else if (roster.status === 'error' || roster.status === 'unavailable') description = t('createPluginUnavailable')
  else if (!enabled) description = t('createPluginMissing')
  const onSelect = useCallback((): void => {
    onDismiss()
    startPluginDraft()
  }, [onDismiss, startPluginDraft])

  return (
    <MenuItemButton icon={<IconAgentPresetOutlineRegular size={14} />} disabled={!enabled} onSelect={onSelect}>
      <span className={css.copy}>
        <span>{t('createPlugin')}</span>
        <span className={css.description} title={description}>{description}</span>
      </span>
    </MenuItemButton>
  )
}
