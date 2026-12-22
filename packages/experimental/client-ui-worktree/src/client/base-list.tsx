/** The base branch listing of the worktree menu: its search text, the listing it read, and the status shown instead of rows. */

import { useCallback, useEffect, useReducer, useState, type ReactNode } from 'react'
import { Button, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { NS } from './locales.ts'

/** Milliseconds a changed search text rests before the listing is read again. */
const TYPING_PAUSE_MS = 150

/** The listing of the worktree menu while the menu is shown. */
export interface BaseList<T> {
  /** Text in the search field. */
  readonly query: string
  /** Change the search text; the listing is read again after a short pause. */
  readonly setQuery: (query: string) => void
  /** The last listing that arrived, or null before the first one. */
  readonly listing: RemoteResult<T> | null
  /** Read the listing again, as after a failed read. */
  readonly retry: () => void
  /** Clear the search text, as when the menu closes. */
  readonly reset: () => void
}

/**
 * Read the base branches while the menu is open: at once on opening and on a retry, and after a pause while the
 * search text changes. Each new read cancels the one before; the last listing stays until the next arrives.
 * @param open - whether the menu is open.
 * @param read - reads the branches whose names contain the query; the signal aborts the read.
 * @returns the listing state.
 */
export function useBaseList<T>(open: boolean, read: (query: string, signal: AbortSignal) => Promise<RemoteResult<T>>): BaseList<T> {
  const [query, setQuery] = useState('')
  const [listing, setListing] = useState<RemoteResult<T> | null>(null)
  const [attempt, retry] = useReducer((count: number) => count + 1, 0)
  useEffect(() => {
    if (!open) return undefined
    const reading = new AbortController()
    const pause = setTimeout(() => {
      void read(query, reading.signal).then((result) => {
        if (!reading.signal.aborted) setListing(result)
      })
    }, query === '' ? 0 : TYPING_PAUSE_MS)
    return () => {
      clearTimeout(pause)
      reading.abort()
    }
  }, [open, query, attempt, read])
  const reset = useCallback(() => { setQuery('') }, [])
  return { query, setQuery, listing, retry, reset }
}

/**
 * The status the worktree menu shows instead of its rows: reading, a failed read with a retry, or no matching branch.
 * @param props - the listing, the retry, the status row's class, and copy.
 * @returns the status row.
 */
export function BaseListStatus({ listing, retry, className, t }: {
  readonly listing: RemoteResult<unknown> | null
  readonly retry: () => void
  readonly className: string | undefined
} & PropsLocale<typeof NS>): ReactNode {
  if (listing === null) return <div className={className} role="status"><StateDot state="ongoing" />{t('bases.loading')}</div>
  if (listing.ok) return <div className={className}>{t('bases.empty')}</div>
  return (
    <div className={className} role="status">
      <span>{t('bases.failed')}</span>
      <Button size="sm" variant="outline" onClick={retry}>{t('bases.retry')}</Button>
    </div>
  )
}
