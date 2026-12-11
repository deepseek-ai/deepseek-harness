/**
 * The agent-preset chip in the composer tool row of a started Session.
 *
 * A Session normally fixes its preset before its first turn, on the
 * new-session screen ({@link AgentPresetSeat}). A Session whose turns were
 * written without a preset, such as an imported conversation, opens with
 * turns and no recorded preset. This chip offers the choice there until a
 * turn starts under the recorded preset; the session header names the preset
 * afterwards ({@link AgentPresetLabel}).
 *
 * Nothing else on the screen says that such a Session can change its preset,
 * so a notice above the chip says it (`ComposerPresetNotice`). The
 * notice shows in every such Session until the user closes it or picks a
 * preset from this chip; from then on it stays away in this browser. A click
 * on the notice, or typing in the editor it covers, hides it in that Session
 * only, until the page reloads.
 */

import { useCallback, useEffect } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: pulls the ui-conversation SlotMap merge (the composer tool row).
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-agent-preset-registry/types'
import type { AgentPresetSeatInjected } from './AgentPresetSeat.tsx'
import { presetDisplayText } from './locales.ts'
import { PresetPicker } from './PresetPicker.tsx'
import css from './AgentPresetComposerSeat.module.css'

/** Registration-side business face of the composer chip: the chip face plus the notice's dismissal. */
export interface AgentPresetComposerSeatInjected extends AgentPresetSeatInjected {
  hooks: AgentPresetSeatInjected['hooks'] & {
    /** True once the notice was dismissed in this browser; bound by the renderer as useComposerNoticeDismissed. */
    composerNoticeDismissed: ObservableSnapshot<boolean>
    /** Sessions whose notice stepped aside for the editor; bound by the renderer as useComposerNoticeYielded. */
    composerNoticeYielded: ObservableSnapshot<readonly SessionId[]>
  }
  /** Remember the dismissal: the notice's close button, or a pick from this chip's menu. */
  dismissComposerNotice: () => void
  /** Hide the notice in this Session without dismissing it: the user turned to the editor it covers. */
  yieldComposerNotice: () => void
}

/** Full component props. */
export type AgentPresetComposerSeatProps =
  PropsRuntime<'conversation.input.left'>
  & PropsLocale<'settings.agentPreset'>
  & InjectFace<AgentPresetComposerSeatInjected>

/**
 * Render the composer agent-preset chip.
 * @param props - composed slot props.
 * @returns the chip, its notice until dismissed, and any pending selection refusal, or null for a Session whose log
 * has no started turn, a Session whose preset is fixed, or a view other than the main one.
 */
export function AgentPresetComposerSeat({
  sessionId, useSessions, useSessionRetainInfo, load, select, dismissRefusal, dismissComposerNotice, yieldComposerNotice,
  useAgentPresetSeat, useDeveloperTools, useComposerNoticeDismissed, useComposerNoticeYielded, t,
}: AgentPresetComposerSeatProps) {
  const developerTools = useDeveloperTools(value => value)
  const noticeDismissed = useComposerNoticeDismissed(value => value)
  const noticeYielded = useComposerNoticeYielded(sessions => sessions.includes(sessionId))
  const state = useAgentPresetSeat(snapshot => snapshot)
  // The chip controller follows the main view's Session, as the new-session chip does.
  const main = useSessionRetainInfo(info => (info?.retainedBy.mainView ?? 0) > 0)
  const offered = useSessions((sessions) => {
    const values = sessions.byId[sessionId]?.projectionValues
    // `sessionListMetadata.blank`, not the summary's `blank`: it changes with `agentPresetSelectable`, in the frame
    // of the Session's first `turn/start`. The summary's `blank` clears earlier, when this page's first prompt is
    // accepted, and a new Session would show the chip until that frame arrives.
    return values?.sessionListMetadata?.blank === false && values.agentPresetSelectable === true
  }) && main

  useEffect(() => {
    if (offered) void load()
  }, [offered, load])

  // A pick shows that the user found the menu, so the notice has done its work.
  const pick = useCallback((id: string): Promise<string | undefined> => {
    dismissComposerNotice()
    return select(id)
  }, [dismissComposerNotice, select])

  if (!offered) return null

  const chosen = state.options.find(option => option.id === state.current)
  const name = chosen === undefined ? state.current : presetDisplayText(chosen, t).name
  // The notice names Standard mode and Chat mode, so it shows only where the menu offers both.
  const namesOfferedPresets = state.options.some(option => option.id === 'standard')
    && state.options.some(option => option.id === 'chat')
  return (
    <PresetPicker
      state={state}
      developerTools={developerTools}
      select={pick}
      dismissRefusal={dismissRefusal}
      hint={t('composerSeatHint')}
      triggerLabel={t('composerSeatLabel', { name })}
      side="top"
      classes={{ trigger: css.seat, icon: css.seatIcon, label: css.seatLabel, chevron: css.chevron }}
      label={name}
      notice={noticeDismissed || !namesOfferedPresets || noticeYielded
        ? undefined
        : {
          title: t('composerNoticeTitle'),
          body: t('composerNoticeBody'),
          closeLabel: t('close'),
          onClose: dismissComposerNotice,
          onYield: yieldComposerNotice,
        }}
      t={t}
    />
  )
}
