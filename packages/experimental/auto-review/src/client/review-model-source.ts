/** The review model name that the Auto confirmation shows, derived from the Auto mode settings. */
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { AutoReviewRoute } from '../types.ts'
import type { CatalogState } from './catalog-source.ts'
import { routeName, type AutoReviewSettings } from './ReviewSettings.tsx'

/** Fixed route of a settings snapshot; null follows the Session's model, undefined while the settings are unknown. */
function routeOf(snapshot: ConfigFormSnapshot<AutoReviewSettings>): AutoReviewRoute | null | undefined {
  if (snapshot.status !== 'ready' || snapshot.value === undefined) return undefined
  return snapshot.value.model ?? null
}

/**
 * Derive the review model name from the settings and the model catalog.
 * @param settings - the `auto-review` row configuration.
 * @param catalog - the model catalog; observed only while the route is fixed, so a Session-model route loads no catalog.
 * @returns the model name, null when reviews follow the Session's model, or undefined while the settings are unknown.
 */
export function createReviewModelSource(
  settings: HostObservable<ConfigFormSnapshot<AutoReviewSettings>>,
  catalog: HostObservable<CatalogState>,
): HostObservable<string | null | undefined> {
  return {
    getSnapshot: () => {
      const route = routeOf(settings.getSnapshot())
      return route == null ? route : routeName(catalog.getSnapshot().value, route)
    },
    subscribe: (listener) => {
      let offCatalog: (() => void) | undefined
      const follow = (): void => {
        const fixed = routeOf(settings.getSnapshot()) != null
        if (fixed && offCatalog === undefined) offCatalog = catalog.subscribe(listener)
        else if (!fixed && offCatalog !== undefined) { offCatalog(); offCatalog = undefined }
      }
      const offSettings = settings.subscribe(() => { follow(); listener() })
      follow()
      return () => { offSettings(); offCatalog?.() }
    },
  }
}
