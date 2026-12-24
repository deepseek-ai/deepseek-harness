/** This page's client plugin synchronization failures with a retry action. */
import { useState, type ReactNode } from 'react'
import type { ClientEntryState } from '@deepseek-ai/dsh-client-modules/client'
import { FailureNotice, useRetryNotice } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from './presentation.ts'
import css from './PluginManagerPage.module.css'

/**
 * Show client plugin synchronization failures reported by the page's module system; it is independent of the Host's bundle list.
 * @param props - the latest synchronization state, the page copy and retry callback.
 * @returns the failure notice card, or null when no entries failed.
 */
export function ClientSyncNotice({ sync, t, retry }: {
  readonly sync: ClientEntryState
  readonly t: Translate
  readonly retry: () => void
}): ReactNode {
  // Reconciliation clears the failures while the request is in flight. Keep the last result visible until it settles.
  const [settled, setSettled] = useState(sync.failures)
  if (!sync.syncing && settled !== sync.failures) setSettled(sync.failures)
  const failures = sync.syncing && sync.failures.length === 0 ? settled : sync.failures
  const { message, ...feedback } = useRetryNotice(failures.length ? t('clientSyncSummary') : undefined, sync.syncing, retry)
  if (message === undefined) return null
  return (
    <FailureNotice className={css.readError} data-client-sync-failure message={message}
      retryLabel={t('retry')} retryAriaLabel={t('clientSyncRetry')} {...feedback}>
      {t('clientSyncFailed')}
      <ul className={css.failureList}>
        {failures.map(failure => (
          <li key={failure.id}>
            <span>{failure.id}</span>
            <span>{failure.message}</span>
          </li>
        ))}
      </ul>
    </FailureNotice>
  )
}
