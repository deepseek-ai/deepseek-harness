/**
 * The agent-preset chip in the composer tool row of a started Session.
 *
 * A Session normally fixes its preset before its first turn, on the
 * new-session screen ({@link AgentPresetSeat}). A Session whose turns were
 * written without a preset, such as an imported conversation, opens with
 * turns and no recorded preset. This chip offers the choice there until a
 * turn starts under the recorded preset; the session header names the preset
 * afterwards ({@link AgentPresetLabel}).
 */

import { useEffect } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: pulls the ui-conversation SlotMap merge (the composer tool row).
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-agent-preset-registry/types'
import type { AgentPresetSeatInjected } from './AgentPresetSeat.tsx'
import { presetDisplayText } from './locales.ts'
import { PresetPicker } from './PresetPicker.tsx'
import css from './AgentPresetComposerSeat.module.css'

/** Full component props. */
export type AgentPresetComposerSeatProps =
  PropsRuntime<'conversation.input.left'>
  & PropsLocale<'settings.agentPreset'>
  & InjectFace<AgentPresetSeatInjected>

/**
 * Render the composer agent-preset chip.
 * @param props - composed slot props.
 * @returns the chip and any pending selection refusal, or null for a blank Session,
 * a Session whose preset is fixed, or a view other than the main one.
 */
export function AgentPresetComposerSeat({
  sessionId, useSessions, useSessionRetainInfo, load, select, dismissRefusal, useAgentPresetSeat, useDeveloperTools, t,
}: AgentPresetComposerSeatProps) {
  const developerTools = useDeveloperTools(value => value)
  const state = useAgentPresetSeat(snapshot => snapshot)
  // The chip controller follows the main view's Session, as the new-session chip does.
  const main = useSessionRetainInfo(info => (info?.retainedBy.mainView ?? 0) > 0)
  const offered = useSessions((sessions) => {
    const session = sessions.byId[sessionId]
    return session !== undefined && !session.blank && session.projectionValues?.agentPresetSelectable === true
  }) && main

  useEffect(() => {
    if (offered) void load()
  }, [offered, load])

  if (!offered) return null

  const chosen = state.options.find(option => option.id === state.current)
  const name = chosen === undefined ? state.current : presetDisplayText(chosen, t).name
  return (
    <PresetPicker
      state={state}
      developerTools={developerTools}
      select={select}
      dismissRefusal={dismissRefusal}
      hint={t('composerSeatHint')}
      triggerLabel={t('composerSeatLabel', { name })}
      side="top"
      classes={{ trigger: css.seat, icon: css.seatIcon, label: css.seatLabel, chevron: css.chevron }}
      label={name}
      t={t}
    />
  )
}
