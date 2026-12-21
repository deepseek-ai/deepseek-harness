/** The agent loop's settings page: how many tool calls one step may run at once. */

import { useCallback } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { SettingsForm, SettingsValueField } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { formLabels } from './locales.ts'
import type { AgentLoopCardFace } from './agent-loop-card-controller.ts'

/** Props the renderer binds for the agent-loop page. */
export type AgentLoopCardProps =
  PropsRuntime<'plugins.item'>
  & PropsLocale<'settings.agentLoop'>
  & InjectFace<AgentLoopCardFace>

/**
 * Render the agent loop's one-liner or its settings form, as the Plugins page asks.
 * @param props - the view asked for, locale copy, the form snapshot, and its actions.
 * @returns the one-liner, or the form.
 */
export function AgentLoopCard(props: AgentLoopCardProps) {
  const { t, edit, resetField } = props
  const state = props.useAgentLoopCard(snapshot => snapshot)
  const editMaxParallel = useCallback((text: string) => { edit('maxParallelToolCalls', text) }, [edit])
  const resetMaxParallel = useCallback(() => { resetField('maxParallelToolCalls') }, [resetField])
  if (props.view === 'summary') return t('description')
  return (
    <SettingsForm flushStart labels={formLabels(t)} state={state} onSave={props.save} onDiscard={props.discard}>
      <SettingsValueField
        id="plugin-config-agent-loop-parallel"
        label={t('maxParallel')}
        hint={t('maxParallelHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        numeric
        disabled={!state.writable}
        {...state.maxParallelToolCalls}
        onEdit={editMaxParallel}
        onReset={resetMaxParallel}
      />
    </SettingsForm>
  )
}
