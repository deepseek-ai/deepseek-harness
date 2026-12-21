/** This page's client plugin synchronization failures with a retry action. */
import type { ReactNode } from 'react'
import type { ClientEntryState } from '@deepseek-ai/dsh-client-modules/client'
import { FailureNotice } from './FailureNotice.tsx'
import type { Translate } from './presentation.ts'
import css from './PluginManagerPage.module.css'

/**
 * Show client plugin synchronization failures reported by the page's module system; it is independent of the Host's bundle list.
 * @param props - the latest synchronization state, the page copy, retry callback, and whether the host view spans full width.
 * @returns the failure notice card, or null when no entries failed.
 */
export function ClientSyncNotice({ sync, t, retry, fullWidth }: {
  readonly sync: ClientEntryState
  readonly t: Translate
  readonly retry: () => void
  readonly fullWidth: boolean
}): ReactNode {
  if (sync.failures.length === 0) return null
  return (
    <div className={css.clientSyncFailure} data-full-width={fullWidth}>
      <FailureNotice data-client-sync-failure message={t('clientSyncFailed')} retryLabel={t('clientSyncRetry')} retryDisabled={sync.syncing} onRetry={retry}>
        <ul className={css.failureList}>
          {sync.failures.map(failure => (
            <li key={failure.id}>
              <span className={css.failureName}>{failure.id}</span>
              <span className={css.failureMessage}>{failure.message}</span>
            </li>
          ))}
        </ul>
      </FailureNotice>
    </div>
  )
}
