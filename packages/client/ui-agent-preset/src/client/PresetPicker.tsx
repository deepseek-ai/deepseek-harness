/**
 * One preset chip: its trigger, the menu of selectable presets, the Toast for
 * a refused selection, and the composer chip's notice above the trigger. The
 * new-session chip and the composer chip share it and supply their own
 * trigger classes, label node, and menu side.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  IconAgentPresetOutlineRegular, IconChevronDownOutlineRegular, IconWarningOutlineRegular, Menu, Toast,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ComposerPresetNotice, type ComposerPresetNoticeProps } from './ComposerPresetNotice.tsx'
import type { AgentPresetSeatState } from './seat-store.ts'
import { presetDisplayText } from './locales.ts'
import css from './PresetPicker.module.css'

/** Duration of a selection-refusal banner, including a revision becoming unavailable during a pick. */
const REFUSAL_HOLD_MS = 8000

/** Classes of one chip's trigger, from the chip's own CSS module. */
export interface PresetPickerClasses {
  /** The Menu anchor wrapper around the trigger. */
  readonly anchor?: string | undefined
  /** The trigger button. */
  readonly trigger: string | undefined
  /** The preset glyph. */
  readonly icon: string | undefined
  /** The span holding the shown preset name. */
  readonly label: string | undefined
  /** The trailing chevron. */
  readonly chevron: string | undefined
}

/** Props of one preset chip. */
export interface PresetPickerProps extends PropsLocale<'settings.agentPreset'> {
  /** Chip snapshot: options, the shown preset, pending work, and the last refusal. */
  readonly state: AgentPresetSeatState
  /** The unbound picker has choices but the Host marks no default. */
  readonly chooseMode?: boolean
  /** Select one preset; resolves to a refusal, or undefined. */
  readonly select: (id: string) => Promise<string | undefined>
  /** Acknowledge the refusal whose Toast finished. */
  readonly dismissRefusal: (error: AgentPresetSeatState['error']) => void
  /** Trigger title while no refusal is pending. */
  readonly hint: string
  /** Accessible name of the trigger; omit when its visible label always names it. */
  readonly triggerLabel?: string
  /** Side of the trigger the menu opens on. */
  readonly side?: 'top' | 'bottom'
  /** Trigger classes. */
  readonly classes: PresetPickerClasses
  /** Content of the label span; the caller owns any animation of it. */
  readonly label: ReactNode
  /**
   * Copy and dismissal of the notice above the trigger; omit for a chip without one. The notice renders with the
   * trigger and leaves while the menu is open, since the menu opens over the same place.
   */
  readonly notice?: ComposerPresetNoticeProps | undefined
}

/**
 * A recorded mode can differ from the only mode offered for selection.
 * @param state Current selection and available modes.
 * @returns Whether the only choice is already selected.
 */
export function isCurrentPresetOnlyChoice({ current, options }: AgentPresetSeatState): boolean {
  return options.length === 1 && options[0]?.id === current
}

/**
 * Render one preset chip.
 * @param props - chip state, callbacks, and trigger chrome.
 * @returns The trigger unless the current preset is the only choice, and any pending refusal Toast.
 */
export function PresetPicker({
  state, chooseMode, select, dismissRefusal, hint, triggerLabel, side, classes, label, notice, t,
}: PresetPickerProps) {
  const [open, setOpen] = useState(false)
  // The seq keys the banner, so picking the same broken preset twice replays
  // it rather than leaving the first one silently in place.
  const toastSeq = useRef(0)
  const [toast, setToast] = useState<{ seq: number; error: Exclude<AgentPresetSeatState['error'], string | null> } | null>(null)

  useEffect(() => {
    if (state.error !== null && typeof state.error === 'object') {
      toastSeq.current += 1
      setToast({ seq: toastSeq.current, error: state.error })
    } else setToast(null)
  }, [state.error])

  const { options } = state
  useEffect(() => {
    setOpen(false)
  }, [options.length])

  const closeMenu = useCallback((): void => { setOpen(false) }, [])
  const selectPreset = useCallback((id: string): void => {
    setOpen(false)
    void select(id)
  }, [select])

  const ready = options.length > 0
    ? state.current !== '' || chooseMode
    : state.current !== '' && (state.unavailable !== undefined || state.error !== null)
  const menuOpen = open && options.length > 0

  return (
    <>
      {ready && !isCurrentPresetOnlyChoice(state) && <Menu
        open={menuOpen}
        onClose={closeMenu}
        items={options.map((option) => {
          const text = presetDisplayText(option, t)
          return {
            id: option.id,
            // Name and description together: the id alone never says what a
            // preset does, which is why the roster carries display copy.
            label: (
              <span className={css.item}>
                <span className={css.itemName}>{text.name}</span>
                <span className={css.itemDesc}>{text.description ?? t('noDescription')}</span>
              </span>
            ),
          }
        })}
        selectedId={state.current}
        onSelect={selectPreset}
        align="start"
        {...side === undefined ? {} : { side }}
        portal
        {...classes.anchor === undefined ? {} : { className: classes.anchor }}
        anchor={(
          <>
            <button
              type="button"
              className={classes.trigger}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              {...triggerLabel === undefined ? {} : { 'aria-label': triggerLabel }}
              title={(typeof state.error === 'object' ? state.error?.reason : state.error) ?? hint}
              disabled={state.busy || options.length === 0}
              onClick={() => { setOpen(value => !value) }}
            >
              <IconAgentPresetOutlineRegular className={classes.icon} />
              <span className={classes.label}>{label}</span>
              <IconChevronDownOutlineRegular className={classes.chevron} />
            </button>
            {!menuOpen && notice !== undefined && <ComposerPresetNotice {...notice} />}
          </>
        )}
      />}
      {toast !== null && (
        <RefusalToast key={toast.seq} error={toast.error} t={t} dismiss={dismissRefusal} />
      )}
    </>
  )
}

/** The toast of one refused selection, acknowledging it once it has been shown. */
function RefusalToast({ error, t, dismiss }: {
  readonly error: Exclude<AgentPresetSeatState['error'], string | null>
  readonly t: PresetPickerProps['t']
  readonly dismiss: (error: AgentPresetSeatState['error']) => void
}) {
  const done = useCallback((): void => { dismiss(error) }, [dismiss, error])
  return (
    <Toast
      text={t('switchRefused', { name: presetDisplayText(error.preset, t).name, reason: error.reason })}
      icon={<IconWarningOutlineRegular />}
      holdMs={REFUSAL_HOLD_MS}
      // The composer card, which is the content column both chips belong
      // to — hence a page query, not `closest`. Absent, the banner centers
      // on the window, which is off-center whenever the sidebar is open.
      anchor={document.querySelector<HTMLElement>('[data-composer-card]')}
      onDone={done}
    />
  )
}
