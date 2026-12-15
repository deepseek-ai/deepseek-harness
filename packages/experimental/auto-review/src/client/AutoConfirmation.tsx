/**
 * Auto mode's content in the permission confirmation: the review model with a
 * link to its setting, and the token cost of reviewing with the
 * conversation's model.
 */
import type { ReactNode } from 'react'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-permission-presets/client'
import type { NS } from './locales.ts'
import css from './AutoConfirmation.module.css'

/** Business face of the confirmation content. */
export interface AutoConfirmationInjected {
  readonly hooks: {
    /**
     * Review model display name; null follows the Session's model, and undefined while the settings are
     * unknown. Bound as `useReviewModel`.
     */
    readonly reviewModel: HostObservable<string | null | undefined>
    /** Whether the current Peer can open the Plugins page; bound as `useSettingsNavigation`. */
    readonly settingsNavigation: HostObservable<boolean>
  }
  /** Open Auto mode settings on the Plugins page; call only while `settingsNavigation` holds. */
  readonly openSettings: () => void
}

/** Full props of the confirmation content. */
export type AutoConfirmationProps = Pick<PropsRuntime<'permission.confirmation.content'>, 'dismiss'>
  & InjectFace<AutoConfirmationInjected> & PropsLocale<typeof NS>

/**
 * Render the review model row and the cost note of the Auto confirmation.
 * @param props - the dialog's dismissal, the review model and navigation hooks, and copy.
 * @returns the content; the row is absent while the settings are unknown, and its action while the
 * Plugins page is unreachable.
 */
export function AutoConfirmation({
  dismiss, openSettings, useReviewModel, useSettingsNavigation, t,
}: AutoConfirmationProps): ReactNode {
  const reviewModel = useReviewModel(name => name)
  const navigable = useSettingsNavigation(present => present)
  // The dialog covers the page, so it closes without switching modes before the settings open.
  const open = (): void => {
    dismiss()
    openSettings()
  }
  return (
    <div className={css.content} data-auto-review-confirmation="">
      {reviewModel !== undefined && (
        <div className={css.model}>
          <span className={css.modelText}>
            <span className={css.modelLabel}>{t('auto.confirm.reviewModel')}</span>
            <span className={css.modelName}>{reviewModel ?? t('settings.model.session')}</span>
          </span>
          {navigable && (
            <button type="button" className={css.settings} onClick={open}>
              {t('auto.confirm.settings')}
            </button>
          )}
        </div>
      )}
      <p className={css.cost}>{t('auto.confirm.cost')}</p>
    </div>
  )
}
