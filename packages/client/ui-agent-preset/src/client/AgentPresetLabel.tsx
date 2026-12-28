/**
 * Shows the recorded preset after the Host locks selection. Hide this label while the composer still
 * offers the choice.
 * @see [Use this package](../../README.md#use-this-package)
 */

import { useEffect, useState } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { IconAgentPresetOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
// Type-only: pulls the ui-conversation SlotMap merge (the header actions).
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PresetDisplaySource } from '@deepseek-ai/dsh-agent-preset-registry/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { AgentPresetSettingsState } from './settings-store.ts'
import { presetDisplayText } from './locales.ts'
import css from './AgentPresetLabel.module.css'

/** Registration-side business face for the header label. */
export interface AgentPresetLabelInjected {
  hooks: {
    /** Roster snapshot bound by the renderer as useAgentPresets. */
    agentPresets: SnapshotStore<AgentPresetSettingsState>
  }
  /** Read the roster, so the label can show a name rather than an id. */
  load: () => Promise<void>
  /** Read display metadata for one Session's recorded preset. */
  readLabel: (sessionId: SessionId) => Promise<PresetDisplaySource | null>
}

/** Full component props. */
export type AgentPresetLabelProps =
  PropsRuntime<'conversation.session.header.actions'>
  & PropsLocale<'settings.agentPreset'>
  & InjectFace<AgentPresetLabelInjected>

/**
 * Render this session's agent-preset name beside its title.
 * @param props - composed slot props.
 * @returns the label, or null when the session records no preset or its composer still offers the choice.
 */
export function AgentPresetLabel({
  sessionId, useSessions, useAgentPresets, load, readLabel, t,
}: AgentPresetLabelProps) {
  const preset = useSessions((state) => {
    const values = state.byId[sessionId]?.projectionValues
    if (typeof values?.agentPreset !== 'string') return undefined
    // The composer chip names a started Session's preset while it can still change.
    return values.sessionListMetadata?.blank === false && values.agentPresetSelectable === true ? undefined : values.agentPreset
  })
  const options = useAgentPresets(state => state.options)
  const rosterFailed = useAgentPresets(state => state.status === 'error')
  const [sessionLabel, setSessionLabel] = useState<{ preset: string; source: PresetDisplaySource | null }>()

  useEffect(() => {
    // Deployments that compose no presets never label anything, so the roster
    // is only worth a request once a session reports one.
    if (preset !== undefined) void load()
  }, [preset, load])

  useEffect(() => {
    if (preset === undefined || !rosterFailed) return
    let active = true
    void readLabel(sessionId).then((source) => {
      if (active) setSessionLabel({ preset, source })
    }, () => {
      // A failed label read keeps the recorded id.
    })
    return () => { active = false }
  }, [preset, readLabel, rosterFailed, sessionId])

  if (preset === undefined) return null

  const option = options.find(entry => entry.id === preset)
  let text: ReturnType<typeof presetDisplayText> | undefined
  if (option !== undefined) {
    text = presetDisplayText(option, t)
  } else if (rosterFailed && sessionLabel?.preset === preset && sessionLabel.source !== null) {
    text = presetDisplayText(sessionLabel.source, t)
  }
  const name = text?.name ?? preset
  return (
    // The label is no control, so a tap pins the bubble: touch has no hover to read it by.
    <Tooltip label={`${name}\n${text?.description ?? t('headerHint')}`} side="bottom" delayMs={500} maxWidth={300} portal openOnClick>
      <span className={css.label}>
        <IconAgentPresetOutlineRegular size={14} className={css.icon} />
        <span className={css.name}>{name}</span>
      </span>
    </Tooltip>
  )
}
