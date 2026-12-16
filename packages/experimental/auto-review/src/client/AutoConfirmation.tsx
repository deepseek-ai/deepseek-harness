/**
 * Auto mode's content in the permission confirmation: the review model with a
 * link to its setting, and the token cost of reviewing with the
 * conversation's model.
 */
import type { ReactNode } from 'react'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-permission-presets/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { AutoReviewRoute } from '../types.ts'
import type { CatalogState } from './catalog-source.ts'
import type { NS } from './locales.ts'
import { routeName, type AutoReviewSettings } from './ReviewSettings.tsx'
import css from './AutoConfirmation.module.css'

/** Business face of the confirmation content. */
export interface AutoConfirmationInjected {
  readonly hooks: {
    /** Host configuration of the row; bound as `useSettings`. */
    readonly settings: HostObservable<ConfigFormSnapshot<AutoReviewSettings>>
    /** Model catalog that names a fixed review model; observed, and so loaded, only while one is fixed. Bound as `useCatalog`. */
    readonly catalog: HostObservable<CatalogState>
    /** Whether the current Peer can open the Plugins page; bound as `useSettingsNavigation`. */
    readonly settingsNavigation: HostObservable<boolean>
  }
  /** Open Auto mode settings on the Plugins page; call only while `settingsNavigation` holds. */
  readonly openSettings: () => void
}

/** Full props of the confirmation content. */
export type AutoConfirmationProps = Pick<PropsRuntime<'permission.confirmation.content'>, 'dismiss' | 'target'>
  & InjectFace<AutoConfirmationInjected> & PropsLocale<typeof NS>

/** Fixed route of a settings snapshot; null follows the Session's model, undefined while the settings are unknown. */
function routeOf(snapshot: ConfigFormSnapshot<AutoReviewSettings>): AutoReviewRoute | null | undefined {
  if (snapshot.status !== 'ready' || snapshot.value === undefined) return undefined
  return snapshot.value.model ?? null
}

/**
 * Name of a fixed review model from the catalog.
 * @param props - the fixed route and the catalog hook.
 * @returns the catalog name, or the model id while the catalog does not list it.
 */
function FixedModelName({ route, useCatalog }: { readonly route: AutoReviewRoute } & Pick<AutoConfirmationProps, 'useCatalog'>): ReactNode {
  return useCatalog(state => routeName(state.value, route))
}

/**
 * Render the review model row and the cost note of the Auto confirmation.
 * @param props - the dialog's dismissal and target, the settings, catalog, and navigation hooks, and copy.
 * @returns the content; the row is absent while the settings are unknown, and its action while the
 * Plugins page is unreachable or would open behind the settings dialog.
 */
export function AutoConfirmation({
  dismiss, target, openSettings, useSettings, useCatalog, useSettingsNavigation, t,
}: AutoConfirmationProps): ReactNode {
  const route = useSettings(routeOf)
  // A default is chosen inside the settings dialog, which would stay open over the Plugins page.
  const navigable = useSettingsNavigation(present => present) && target === 'session'
  // The dialog covers the page, so it closes without switching modes before the settings open.
  const open = (): void => {
    dismiss()
    openSettings()
  }
  return (
    <div className={css.content} data-auto-review-confirmation="">
      {route !== undefined && (
        <div className={css.model}>
          <span className={css.modelText}>
            <span className={css.modelLabel}>{t('auto.confirm.reviewModel')}</span>
            <span className={css.modelName}>
              {route === null ? t('settings.model.session') : <FixedModelName route={route} useCatalog={useCatalog} />}
            </span>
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
