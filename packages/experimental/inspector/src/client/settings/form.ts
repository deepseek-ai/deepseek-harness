/** Staged form over the Host entry's live Inspector fields. */

import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  SettingsFormModel,
  type SettingsFieldSpec, type SettingsFieldState, type SettingsFormActions, type SettingsFormScope, type SettingsFormShell,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { MAX_STALL_PROFILES } from '../../shared/stalls.ts'

/** Switches of the Host entry. */
export type InspectorSwitchField = 'captureFetch' | 'traceSkill' | 'profileStalls'

/** Whole-number limits of the Host entry. */
export type InspectorNumberField = 'stallThresholdMs' | 'stallHeartbeatIntervalMs' | 'stallWindowMs' | 'stallMaxCaptureMs'
  | 'maxStallProfiles'

/** The live fields of the Host entry `experimental-inspector`, as its settings form serves them. */
export type InspectorSettings = Record<InspectorSwitchField, boolean> & Record<InspectorNumberField, number>

/** Staged values the settings page renders. */
export type InspectorSettingsState = SettingsFormShell & Record<InspectorSwitchField, boolean>
  & Record<InspectorNumberField, SettingsFieldState> & {
    /**
     * Whether saving would leave a heartbeat interval that is not smaller than the stall threshold. Both fields are
     * then invalid although each holds a number its own field accepts.
     */
    unordered: boolean
  }

/** Form observable and actions the settings page's slot entry injects. */
export interface InspectorSettingsFace extends SettingsFormActions {
  /** Stage one switch; saving writes it. */
  toggle: (field: InspectorSwitchField, enabled: boolean) => void
  hooks: {
    /** Page snapshot bound by the renderer as `useInspectorSettings`. */
    inspectorSettings: SnapshotStore<InspectorSettingsState>
  }
}

const SWITCHES: readonly InspectorSwitchField[] = ['captureFetch', 'traceSkill', 'profileStalls']
const DURATIONS: readonly InspectorNumberField[] = ['stallThresholdMs', 'stallHeartbeatIntervalMs', 'stallWindowMs', 'stallMaxCaptureMs']

function switchField(field: InspectorSwitchField): SettingsFieldSpec {
  return { field, format: value => String(value === true), parse: text => ({ kind: 'set', value: text === 'true' }) }
}

/** A whole number from 1 to `max`; an empty draft clears the field. */
function wholeNumberField(field: InspectorNumberField, max = Number.MAX_SAFE_INTEGER): SettingsFieldSpec {
  return {
    field,
    format: value => typeof value === 'number' ? String(value) : '',
    parse: (text) => {
      const draft = text.trim()
      if (draft === '') return { kind: 'clear' }
      const value = Number(draft)
      return Number.isSafeInteger(value) && value >= 1 && value <= max ? { kind: 'set', value } : undefined
    },
  }
}

/**
 * Stages the eight live Inspector fields and refuses a heartbeat interval that is not smaller than the stall threshold,
 * the one rule the Host enforces across two fields.
 */
export class InspectorSettingsForm {
  private readonly form: SettingsFormModel<InspectorSettings>
  private readonly store: SnapshotStore<InspectorSettingsState>

  /** @param scope - Shared configuration form of the Host entry `experimental-inspector`. */
  constructor(private readonly scope: SettingsFormScope<InspectorSettings>) {
    this.form = new SettingsFormModel(scope, [
      ...SWITCHES.map(switchField),
      ...DURATIONS.map(field => wholeNumberField(field)),
      wholeNumberField('maxStallProfiles', MAX_STALL_PROFILES),
    ])
    this.store = this.form.bind(() => this.state())
  }

  /**
   * Build the face the settings page's slot registration injects.
   * @returns The page snapshot and its form actions; `save` writes nothing while the staged pair is invalid.
   */
  inject(): InspectorSettingsFace {
    const actions = this.form.actions()
    return {
      ...actions,
      toggle: (field, enabled) => { actions.edit(field, String(enabled)) },
      save: () => { if (!this.store.getSnapshot().invalid) actions.save() },
      hooks: { inspectorSettings: this.store },
    }
  }

  /** Release the accepted-value subscription. */
  dispose(): void {
    this.form.dispose()
  }

  private state(): InspectorSettingsState {
    const shell = this.form.shell()
    const threshold = this.form.field('stallThresholdMs')
    const heartbeat = this.form.field('stallHeartbeatIntervalMs')
    const thresholdMs = this.staged('stallThresholdMs')
    const heartbeatMs = this.staged('stallHeartbeatIntervalMs')
    const unordered = thresholdMs !== undefined && heartbeatMs !== undefined && heartbeatMs >= thresholdMs
    return {
      ...shell,
      invalid: shell.invalid || unordered,
      unordered,
      captureFetch: this.form.field('captureFetch').text === 'true',
      traceSkill: this.form.field('traceSkill').text === 'true',
      profileStalls: this.form.field('profileStalls').text === 'true',
      stallThresholdMs: { ...threshold, invalid: threshold.invalid || unordered },
      stallHeartbeatIntervalMs: { ...heartbeat, invalid: heartbeat.invalid || unordered },
      stallWindowMs: this.form.field('stallWindowMs'),
      stallMaxCaptureMs: this.form.field('stallMaxCaptureMs'),
      maxStallProfiles: this.form.field('maxStallProfiles'),
    }
  }

  /**
   * The value saving would leave in effect for one limit.
   * @param field - Limit to read.
   * @returns The staged number, the inherited value for an empty draft, or undefined for a draft its field rejects.
   */
  private staged(field: InspectorNumberField): number | undefined {
    const state = this.form.field(field)
    if (state.invalid) return undefined
    const draft = state.text.trim()
    if (draft !== '') return Number(draft)
    const base = this.scope.getSnapshot().base
    const inherited: unknown = typeof base === 'object' && base !== null ? Reflect.get(base, field) : undefined
    return typeof inherited === 'number' ? inherited : undefined
  }
}
