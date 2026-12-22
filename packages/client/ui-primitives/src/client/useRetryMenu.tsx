/** Retry feedback for menus backed by a remote list of choices. */
import { useEffect, useId, useState } from 'react'
import type { MenuEntry } from './Menu.tsx'
import { RetryLabel } from './RetryLabel.tsx'
import css from './useRetryMenu.module.css'

/** Localized feedback and the current state of the shared list request. */
export interface MenuRetry {
  failed: boolean
  loading: boolean
  message: string
  retryLabel: string
  loadingLabel: string
  onRetry: () => void
}

/**
 * Keep the current choices visible during a retry and route the footer action separately from selection.
 * @param items - available choices, including any saved value.
 * @param onSelect - handles ordinary choices and owns menu dismissal.
 * @param retry - optional request state and action.
 * @returns Menu props with an inline retry spinner for at least 800 ms after a retry.
 */
export function useRetryMenu(items: readonly MenuEntry[], onSelect: (id: string) => void, retry?: MenuRetry) {
  const id = useId()
  const [held, setHeld] = useState<readonly MenuEntry[]>()
  const [minimumElapsed, setMinimumElapsed] = useState(false)
  useEffect(() => {
    if (!held) return
    const timer = window.setTimeout(() => { setMinimumElapsed(true) }, 800)
    return () => { window.clearTimeout(timer) }
  }, [held])

  if (minimumElapsed && !retry?.loading) {
    setHeld(undefined)
    setMinimumElapsed(false)
  }
  const choices = held ?? items
  if (!retry || (!held && !retry.failed && !retry.loading)) return { items, onSelect }
  const busy = !!held || retry.loading
  let actionId = id
  while (choices.some(item => item.id === actionId)) actionId += '-'
  const label = (
    <span className={css.feedback} role="status" aria-busy={busy} aria-label={busy ? retry.loadingLabel : undefined}>
      <span className={css.message}>{held || retry.failed ? retry.message : retry.loadingLabel}</span>
      <span className={css.action}><RetryLabel busy={busy} label={retry.retryLabel} /></span>
    </span>
  )
  return {
    items: choices,
    footer: [{ id: actionId, label, disabled: busy }],
    onSelect(key: string) {
      if (key !== actionId) {
        onSelect(key)
        return
      }
      if (busy) return
      setHeld(items)
      retry.onRetry()
    },
  }
}
