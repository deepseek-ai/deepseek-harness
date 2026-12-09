/**
 * The notice above the composer agent-preset chip: it says that the Session's
 * preset can still be chosen and what the two everyday presets are for.
 *
 * It takes no focus, and the chip stays reachable below it. It covers part of
 * the composer's editor, so it steps aside when the user turns to the editor:
 * a click on the notice focuses the editor, and that click or the first input
 * in the editor asks the caller to hide the notice without dismissing it.
 * Only its close button dismisses it; the caller decides what else does and
 * remembers the dismissal.
 */

import { useEffect, useId, useRef, type KeyboardEvent, type MouseEvent } from 'react'
import { IconAgentPresetOutlineRegular, IconCloseOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './ComposerPresetNotice.module.css'

/** Props of the composer preset notice. */
export interface ComposerPresetNoticeProps {
  /** One-line statement that the preset can be chosen here. */
  readonly title: string
  /** What a preset changes and which preset suits which work. */
  readonly body: string
  /** Accessible name of the close button. */
  readonly closeLabel: string
  /** Dismiss the notice: the close button, or Escape while focus is inside it. */
  readonly onClose: () => void
  /** Hide the notice without dismissing it: the user clicked it or began typing in the editor it covers. */
  readonly onYield: () => void
}

/** The composer card and its editor, as `ui-conversation` marks them. */
const COMPOSER_CARD = '[data-composer-card]'
const COMPOSER_EDITOR = '[data-composer-input]'
/** The editor cancels `beforeinput` to apply text itself, so `input` alone would miss ordinary typing. */
const EDITOR_INPUT_EVENTS = ['beforeinput', 'input'] as const
/**
 * The arrow's outline in a 16 by 7 box whose first pixel row lies on the notice's bottom border: a concave arc leaves
 * the border on each side, and the tip is rounded.
 */
const ARROW_OUTLINE = 'M0 .5A4 4 0 0 1 2.828 1.672L6.586 5.43A2 2 0 0 0 9.414 5.43L13.172 1.672A4 4 0 0 1 16 .5'
/** The outline closed along the box's top edge: the area that hides the border under the arrow. */
const ARROW_AREA = `${ARROW_OUTLINE}V0H0Z`

/**
 * Render the composer preset notice inside the chip's positioned wrapper.
 * @param props - localized copy and the dismissal and step-aside callbacks.
 * @returns the notice, centered above the wrapper with an arrow pointing at it.
 */
export function ComposerPresetNotice({ title, body, closeLabel, onClose, onYield }: ComposerPresetNoticeProps) {
  const titleId = useId()
  const root = useRef<HTMLSpanElement>(null)

  // Text typed under the notice would be unreadable, so the first input in the editor hides it.
  useEffect(() => {
    const card = root.current?.closest(COMPOSER_CARD)
    if (card === null || card === undefined) return
    const onInput = (event: Event): void => {
      if (event.target instanceof Element && event.target.closest(COMPOSER_EDITOR) !== null) onYield()
    }
    for (const type of EDITOR_INPUT_EVENTS) card.addEventListener(type, onInput)
    return () => {
      for (const type of EDITOR_INPUT_EVENTS) card.removeEventListener(type, onInput)
    }
  }, [onYield])

  const closeOnEscape = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    // The composer's own Escape handling must not also run for this key press.
    event.stopPropagation()
    onClose()
  }
  // A click on the notice lands where the editor is, so it goes to the editor.
  const yieldToEditor = (event: MouseEvent<HTMLElement>): void => {
    event.currentTarget.closest(COMPOSER_CARD)?.querySelector<HTMLElement>(COMPOSER_EDITOR)?.focus()
    onYield()
  }
  const close = (event: MouseEvent): void => {
    // The close button dismisses; it does not also step aside for the editor.
    event.stopPropagation()
    onClose()
  }
  // Spans throughout: the chip's wrapper is a span, which cannot hold block elements.
  return (
    <span
      ref={root}
      role="note"
      aria-labelledby={titleId}
      className={css.notice}
      onKeyDown={closeOnEscape}
      onClick={yieldToEditor}
    >
      <IconAgentPresetOutlineRegular className={css.icon} />
      <span id={titleId} className={css.title}>{title}</span>
      <span className={css.body}>{body}</span>
      <button type="button" className={css.close} aria-label={closeLabel} onClick={close}>
        <IconCloseOutlineRegular size={10} />
      </button>
      <svg className={css.arrow} viewBox="0 0 16 7" width={16} height={7} aria-hidden="true">
        <path className={css.arrowArea} d={ARROW_AREA} />
        <path className={css.arrowEdge} d={ARROW_OUTLINE} />
      </svg>
    </span>
  )
}
