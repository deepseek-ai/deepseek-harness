/** The shell executor's settings page: the limits every command the agent runs is bound by. */

import { useCallback } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { SettingsForm, SettingsValueField } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { formLabels } from './locales.ts'
import type { ShellCardFace } from './shell-card-controller.ts'

/** Props the renderer binds for the shell page. */
export type ShellCardProps =
  PropsRuntime<'plugins.item'>
  & PropsLocale<'settings.shell'>
  & InjectFace<ShellCardFace>

/**
 * Render the shell executor's one-liner or its settings form, as the Plugins page asks.
 * @param props - the view asked for, locale copy, the form snapshot, and its actions.
 * @returns the one-liner, or the form.
 */
export function ShellCard(props: ShellCardProps) {
  const { t, edit, resetField } = props
  const state = props.useShellCard(snapshot => snapshot)
  const onEditTimeoutMs = useCallback((text: string): void => { edit('timeoutMs', text) }, [edit])
  const onResetTimeoutMs = useCallback((): void => { resetField('timeoutMs') }, [resetField])
  const onEditMaxOutputBytes = useCallback((text: string): void => { edit('maxOutputBytes', text) }, [edit])
  const onResetMaxOutputBytes = useCallback((): void => { resetField('maxOutputBytes') }, [resetField])
  if (props.view === 'summary') return t('description')
  const disabled = !state.writable
  return (
    <SettingsForm flushStart labels={formLabels(t)} state={state} onSave={props.save} onDiscard={props.discard}>
      <SettingsValueField
        id="plugin-config-shell-timeout"
        label={t('timeoutMs')}
        hint={t('timeoutMsHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        numeric
        disabled={disabled}
        {...state.timeoutMs}
        onEdit={onEditTimeoutMs}
        onReset={onResetTimeoutMs}
      />
      <SettingsValueField
        id="plugin-config-shell-output"
        label={t('maxOutputBytes')}
        hint={t('maxOutputBytesHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        numeric
        disabled={disabled}
        {...state.maxOutputBytes}
        onEdit={onEditMaxOutputBytes}
        onReset={onResetMaxOutputBytes}
      />
    </SettingsForm>
  )
}
