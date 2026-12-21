/**
 * Save staged plugin edits only on explicit submission. Unmount discards them. Hide controls when the Host
 * stops serving the namespace.
 * @see [Component catalog](../../../README.md#component-catalog)
 */

import { useEffect, useRef, type ReactNode } from 'react'
import type { SettingsFormShell } from './form-model.ts'
import css from './SettingsForm.module.css'

/** The copy the form frame renders, from the owning plugin's dictionary. */
export interface SettingsFormLabels {
  /** Shown in place of the controls while the namespace is not served. */
  unavailable: string
  /** Shown over the controls while the document is read-only. */
  readOnly: string
  /** Shown beside the save after a save the Host did not accept. */
  saveFailed: string
  /** The save control. */
  save: string
  /** The save control while a save is crossing the wire. */
  saving: string
}

/** Form chrome shared by every settings page. */
export interface SettingsFormProps {
  /** The frame's copy. */
  labels: SettingsFormLabels
  /** The form state: availability, writability, and what a save would do. */
  state: SettingsFormShell
  /** Write every staged edit. */
  onSave: () => void
  /** Drop every staged edit; the form calls it when it leaves the page. */
  onDiscard: () => void
  /** Remove the first direct child's top padding when the surrounding page owns the leading gap. */
  flushStart?: boolean
  /** The plugin's controls. */
  children: ReactNode
}

/**
 * Render one plugin's settings form.
 * @param props - the form's copy, state, controls, optional leading-inset normalization, and save and discard actions.
 * @returns the form, or the unavailable line while the namespace is not served.
 */
export function SettingsForm(props: SettingsFormProps) {
  const { state, labels } = props
  const discard = useRef(props.onDiscard)
  discard.current = props.onDiscard
  useEffect(() => () => { discard.current() }, [])
  if (!state.available) return <p className={css.unavailable} role="status">{labels.unavailable}</p>
  const blocked = !state.dirty || state.invalid || state.saving
  return (
    <div className={css.form} data-flush-start={props.flushStart || undefined}>
      {!state.writable ? <p className={css.readOnly} role="status">{labels.readOnly}</p> : null}
      {props.children}
      <div className={css.footer}>
        {state.failed ? <p className={css.failed} role="status">{labels.saveFailed}</p> : null}
        <button
          type="button"
          className={css.save}
          disabled={blocked}
          onClick={props.onSave}
        >
          {state.saving ? labels.saving : labels.save}
        </button>
      </div>
    </div>
  )
}
