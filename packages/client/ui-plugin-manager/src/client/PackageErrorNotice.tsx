/** Package failure notices with collapsible diagnostics when more detail is available. */
import type { ReactNode } from 'react'
import type { ManagementError } from '@deepseek-ai/dsh-api-remotes/client'
import { IconChevronDownOutlineRegular, IconWarningOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PluginManagerLocaleKey } from './locales.ts'
import { managementText, type Translate } from './presentation.ts'
import css from './PluginManagerPage.module.css'

const SUMMARY_KEYS = new Map<ManagementError['code'], PluginManagerLocaleKey>([
  ['incompatible-version', 'packageErrorVersion'],
  ['operation-error', 'packageErrorRead'],
])

/**
 * Show bundle and platform restrictions directly; keep other diagnostics in a native disclosure.
 * @param props - the package's inventory error and localized copy.
 * @returns The category notice with initially collapsed details when available.
 */
export function PackageErrorNotice({ error, t, canUninstall = true }: {
  readonly error: ManagementError
  readonly t: Translate
  readonly canUninstall?: boolean
}): ReactNode {
  const key = SUMMARY_KEYS.get(error.code)
  const diagnostic = managementText(error, t, canUninstall)
  const shortReason = error.code === 'not-bundle' ? t('packageErrorBundle') : diagnostic
  const summary = key === undefined ? diagnostic : t(key)
  return (
    <div className={`${css.failure} ${css.packageError}`} data-package-error={error.code}>
      <IconWarningOutlineRegular className={css.failureIcon} aria-hidden="true" />
      {error.code === 'not-bundle' || error.code === 'unsupported-platform' ? (
        <p className={css.failureText} role="status">{shortReason}</p>
      ) : (
        <details className={css.packageErrorDetails}>
          <summary className={css.packageErrorSummary}>
            <span className={css.failureText} role="status">{summary}</span>
            <span className={css.detailsToggle}>
              <span className={css.packageErrorShow}>{t('packageErrorShow')}</span>
              <span className={css.packageErrorHide}>{t('packageErrorHide')}</span>
              <IconChevronDownOutlineRegular className={css.detailsChevron} aria-hidden="true" />
            </span>
          </summary>
          <div className={css.packageErrorBody}>
            <p className={css.packageErrorDiagnostic}>{diagnostic}</p>
          </div>
        </details>
      )}
    </div>
  )
}
