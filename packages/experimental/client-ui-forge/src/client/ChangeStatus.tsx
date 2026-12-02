/**
 * The status control in the header of a change request's changes view: a button with the checks outcome that opens
 * the change request's status blocks in a panel over the view, where the Session panel's card is out of sight.
 */

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ChangeRequestSnapshot } from '@deepseek-ai/dsh-experimental-forge/types'
import { ChecksMark } from './ChangeRequestCard.tsx'
import type { NS } from './locales.ts'
import { useMinuteClock } from './minute-clock.ts'
import { ReviewStatus, type StatusActions } from './review-page/ReviewStatus.tsx'
import type { ChangeRequestEntry } from './status.ts'
import css from './ChangeStatus.module.css'

/** What the status blocks need beyond the change request: the language of numbers, the pointer, and the actions they run. */
export interface ChangeStatusFacts {
  /** Active UI language for numeric formatting. */
  readonly locale: string
  /** Whether the primary pointer is coarse, so the blocks' explanations open on a press. */
  readonly coarsePointer: boolean
  /** The actions the blocks run on the change request. */
  readonly actions: StatusActions
}

/** The actions a surface with a Session binding always offers the status blocks, beyond opening a link. */
export type BoundStatusActions = {
  readonly [K in Exclude<keyof StatusActions, 'openLink' | 'viewChanges'>]-?: NonNullable<StatusActions[K]>
}

/** Props of the status control. */
export interface ChangeStatusProps extends ChangeStatusFacts, PropsLocale<typeof NS> {
  /** The change request. */
  readonly entry: ChangeRequestEntry
  /** Its latest snapshot. */
  readonly snapshot: ChangeRequestSnapshot
}

/** The status blocks of the open panel, whose relative times follow the minute while it shows. */
function StatusBlocks({ entry, snapshot, locale, coarsePointer, actions, t }: ChangeStatusProps): ReactNode {
  const now = useMinuteClock()
  // Only the row of the changed lines names the change request, and this panel leaves that row out.
  return <ReviewStatus frame={entry} snapshot={snapshot} name={snapshot.title} now={now} actions={actions} locale={locale}
    coarsePointer={coarsePointer} lines={false} t={t} />
}

/**
 * Render the button and, while open, the panel. A press outside the panel, or Escape, closes it; a press or a key in
 * a menu that a block opens belongs to that menu. Opening hands the keyboard to the panel, and Escape hands it back to
 * the button. A folded header draws a button that has an outcome mark as the mark alone. The owner renders the control
 * only while it has the change request's entry, which a hidden tab does not, so the panel and the menus of its blocks
 * leave with a tab that hides.
 * @param props - the change request, its snapshot, the number locale, the pointer, the actions, and copy.
 * @returns the button with its panel.
 */
export function ChangeStatus({ entry, snapshot, locale, coarsePointer, actions, t }: ChangeStatusProps): ReactNode {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  // Set by a press that React routes through this control, which includes the menus its blocks portal elsewhere.
  const pressedInside = useRef(false)
  const id = useId()
  useEffect(() => {
    if (!open) return
    // The press that opened the panel went through this control before the listener below existed to clear its mark.
    pressedInside.current = false
    panel.current?.focus({ preventScroll: true })
    // React hears a press at its root, before the document does.
    const onPointerDown = (): void => {
      if (pressedInside.current) pressedInside.current = false
      else setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => { document.removeEventListener('pointerdown', onPointerDown) }
  }, [open])
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !open) return
    // A menu that a block opened closes itself first.
    if (event.target instanceof Element && event.target.closest('[role="menu"], [data-menu-popup]') !== null) return
    event.stopPropagation()
    setOpen(false)
    button.current?.focus()
  }
  const label = t('change.status')
  return (
    <span className={css.control} onPointerDownCapture={() => { pressedInside.current = true }} onKeyDown={onKeyDown}>
      {/* The tooltip names the button only where the header folded it to its mark. */}
      <Tooltip label={label} side="bottom" portal delayMs={500} disabled={open} onlyWhenClipped>
        <button ref={button} type="button" className={css.toggle} aria-expanded={open} aria-controls={open ? id : undefined}
          data-forge-change-status="" onClick={() => { setOpen(!open) }}>
          <ChecksMark snapshot={snapshot} />
          <span className={css.label}>{label}</span>
        </button>
      </Tooltip>
      {open && (
        <div ref={panel} id={id} className={css.panel} role="group" aria-label={label} tabIndex={-1}
          data-forge-change-status-menu="">
          <StatusBlocks entry={entry} snapshot={snapshot} locale={locale} coarsePointer={coarsePointer} actions={actions} t={t} />
        </div>
      )}
    </span>
  )
}
