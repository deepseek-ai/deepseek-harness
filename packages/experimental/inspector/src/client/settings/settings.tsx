/** Plugins-page configuration of the Inspector fields that the Host applies without restarting the Worker. */
import type { Context } from '@deepseek-ai/cordis'
import { useCallback, useId } from 'react'
import type { ReactNode } from 'react'
import { SettingsForm, SettingsValueField, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SettingsFieldState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: the `ctx.configForms` Context merge.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: the Plugins page's `plugins.row.config` slot declaration.
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { MAX_STALL_PROFILES } from '../../shared/stalls.ts'
import {
  InspectorSettingsForm,
  type InspectorNumberField, type InspectorSettings, type InspectorSettingsFace, type InspectorSwitchField,
} from './form.ts'
import { zh, en, ja, es, fr, de, ru, pt, formLabels } from './locales.ts'
import css from './settings.module.css'

const NS = 'inspectorSettings'
/** Profile entry id of the Host plugin, which the Developer tools bundle sets to the plugin name. */
const ENTRY_ID = 'experimental-inspector'

type Locale = PropsLocale<typeof NS>

/**
 * One staged switch with its visible label and hint.
 * @param props - Field, copy, staged state, and the form's toggle action.
 * @returns The labelled switch row.
 */
function SwitchRow({ field, label, hint, checked, disabled, toggle }: {
  field: InspectorSwitchField
  label: string
  hint: string
  checked: boolean
  disabled: boolean
  toggle: InspectorSettingsFace['toggle']
}): ReactNode {
  const hintId = useId()
  const change = useCallback((enabled: boolean): void => { toggle(field, enabled) }, [toggle, field])
  return <div className={css.switch}>
    <div className={css.head}>
      <span className={css.label}>{label}</span>
      <Switch checked={checked} label={label} describedBy={hintId} disabled={disabled} onChange={change} />
    </div>
    <p id={hintId} className={css.hint}>{hint}</p>
  </div>
}

/**
 * One staged whole-number limit.
 * @param props - Field, copy, staged state, and the form's edit and reset actions.
 * @returns The labelled input with its override badge and reset.
 */
function LimitField({ t, field, label, hint, invalidLabel, state, disabled, edit, resetField }: Locale & {
  field: InspectorNumberField
  label: string
  hint: string
  invalidLabel: string
  state: SettingsFieldState
  disabled: boolean
} & Pick<InspectorSettingsFace, 'edit' | 'resetField'>): ReactNode {
  const id = useId()
  const onEdit = useCallback((text: string): void => { edit(field, text) }, [edit, field])
  const onReset = useCallback((): void => { resetField(field) }, [resetField, field])
  return <SettingsValueField
    id={id} label={label} hint={hint} invalidLabel={invalidLabel}
    overriddenLabel={t('overridden')} resetLabel={t('reset')}
    numeric disabled={disabled} {...state} onEdit={onEdit} onReset={onReset}
  />
}

/**
 * Render the row's one-line description, or the staged live fields in two headed groups with one save.
 * @param props - The view the Plugins page asks for, page copy, the form snapshot, and its actions.
 * @returns The description, the form, or the unavailable line while the Host does not serve the entry.
 */
function InspectorSettingsPage(props: PropsRuntime<'plugins.row.config'> & Locale & InjectFace<InspectorSettingsFace>): ReactNode {
  const { t, toggle, edit, resetField } = props
  const state = props.useInspectorSettings(snapshot => snapshot)
  const headingId = useId()
  if (props.view === 'summary') return t('summary')
  const disabled = !state.writable || state.saving
  const limit = { t, disabled, edit, resetField }
  return <SettingsForm labels={formLabels(t)} state={state} onSave={props.save} onDiscard={props.discard}>
    <section className={css.section} aria-labelledby={`${headingId}-network`}>
      <h3 className={css.heading} id={`${headingId}-network`}>{t('networkSection')}</h3>
      <div className={css.rows}>
        <SwitchRow field="captureFetch" label={t('captureFetch')} hint={t('captureFetchHint')}
          checked={state.captureFetch} disabled={disabled} toggle={toggle} />
      </div>
    </section>
    <section className={css.section} aria-labelledby={`${headingId}-stalls`}>
      <h3 className={css.heading} id={`${headingId}-stalls`}>{t('stallSection')}</h3>
      <div className={css.rows}>
        <SwitchRow field="profileStalls" label={t('profileStalls')} hint={t('profileStallsHint')}
          checked={state.profileStalls} disabled={disabled} toggle={toggle} />
        <LimitField {...limit} field="stallThresholdMs" label={t('stallThreshold')} hint={t('stallThresholdHint')}
          invalidLabel={t(state.unordered ? 'invalidThresholdOrder' : 'invalidDuration')} state={state.stallThresholdMs} />
        <LimitField {...limit} field="stallHeartbeatIntervalMs" label={t('stallHeartbeat')} hint={t('stallHeartbeatHint')}
          invalidLabel={t(state.unordered ? 'invalidHeartbeatOrder' : 'invalidDuration')} state={state.stallHeartbeatIntervalMs} />
        <LimitField {...limit} field="stallMaxCaptureMs" label={t('stallMaxCapture')} hint={t('stallMaxCaptureHint')}
          invalidLabel={t('invalidDuration')} state={state.stallMaxCaptureMs} />
        <LimitField {...limit} field="stallWindowMs" label={t('stallWindow')} hint={t('stallWindowHint')}
          invalidLabel={t('invalidDuration')} state={state.stallWindowMs} />
        <LimitField {...limit} field="maxStallProfiles" label={t('maxStallProfiles')}
          hint={t('maxStallProfilesHint', { max: MAX_STALL_PROFILES })}
          invalidLabel={t('invalidMaxProfiles', { max: MAX_STALL_PROFILES })} state={state.maxStallProfiles} />
        <SwitchRow field="traceSkill" label={t('traceSkill')} hint={t('traceSkillHint')}
          checked={state.traceSkill} disabled={disabled} toggle={toggle} />
      </div>
    </section>
  </SettingsForm>
}

/**
 * Register the configuration page of the Inspector row on the Plugins page while the Host serves the entry's form.
 * @param ctx - Client context whose slots, locale, and configuration forms own the page.
 */
export function registerInspectorSettings(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }))
  const form = new InspectorSettingsForm(ctx.configForms.get<InspectorSettings>(ENTRY_ID))
  ctx.effect(() => () => { form.dispose() })
  // The key names the only bundle that declares this row: the Developer tools bundle, under the row id `experimental-inspector`.
  ctx.effect(() => ctx.configForms.whileServed([ENTRY_ID], () => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
    name: 'plugins.row.config', key: '@deepseek-ai/dsh-experimental-inspector-profile#experimental-inspector', locale: NS,
    inject: () => form.inject(),
  }, InspectorSettingsPage))))
}
