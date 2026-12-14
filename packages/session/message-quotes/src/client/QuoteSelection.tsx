/** Quote action bar rendered through the Chat text-interaction Slot. */
import { useEffect, useMemo } from 'react'
import type { PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './QuoteSelection.module.css'

/** Area-local text-selection callbacks passed to `conversation.chat.selection-actions` entries. */
export interface SelectionActionOwnerProps {
  /** Extract the current valid selection text, or null when the DOM selection moved or cleared. */
  readonly readText: () => string | null
  /** Clear the active browser selection after an action consumes it. */
  readonly clearSelection: () => void
  /** Dismiss the floating text-interaction surface. */
  readonly dismiss: () => void
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** Secondary actions rendered after Quote text inside the floating selection pill. */
    'conversation.chat.selection-actions': {
      kind: 'list'
      scope: 'session'
      owner: SelectionActionOwnerProps
    }
  }
}

/**
 * Render the floating action pill for a selection admitted by the Quote plugin, followed by any
 * secondary `conversation.chat.selection-actions` contributions.
 * @param props - area-local text interaction, child slot renderer, and standard Session/composer seats.
 * @returns the selection action bar after a valid selection in a writable conversation.
 */
export function QuoteSelectionAction({ dismiss, readText, clearSelection, inputActions, useSession, renderSlot, t }:
PropsRuntime<'conversation.chat.text-interaction'>
  & PropsRenderSlots<'conversation.chat.selection-actions'>
  & PropsLocale<'messageQuotes'>) {
  const enabled = useSession(s => !s.removed && (s.subagent === null
    || s.subagent.address.mode === 'continuable'))
  const owner = useMemo(
    (): SelectionActionOwnerProps => ({ readText, clearSelection, dismiss }),
    [readText, clearSelection, dismiss],
  )
  useEffect(() => {
    if (!enabled) dismiss()
  }, [enabled, dismiss])
  if (!enabled) return null
  return (
    <div className={css.bar} data-selection-action-bar="">
      <button type="button" className={css.action} aria-label={t('quote.add')}
        onPointerDown={(event) => { event.preventDefault() }}
        onClick={() => {
          const text = readText()
          if (text === null) { dismiss(); return }
          if (!inputActions.insertQuote(text)) return
          clearSelection()
          dismiss()
        }}>{t('quote.add')}</button>
      {renderSlot('conversation.chat.selection-actions', owner)}
    </div>
  )
}
