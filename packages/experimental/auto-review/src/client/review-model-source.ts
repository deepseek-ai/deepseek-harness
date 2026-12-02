/** Auto mode settings the permission picker's Auto confirmation shows: the review model name and the confirmation switch. */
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

/** The confirmation switch as the permission picker reads it. */
export interface ConfirmationSetting {
  /** Whether switching to Auto skips the confirmation. */
  readonly skipped: boolean
  /** Whether this client may change the switch; false when the Host serves the row read-only. */
  readonly writable: boolean
}

/**
 * Derive the confirmation switch from the settings.
 * @param settings - the `auto-review` row configuration.
 * @returns the switch and its writability, or undefined while the settings are unknown; the snapshot keeps its
 * reference until the settings change.
 */
export function createConfirmationSettingSource(
  settings: HostObservable<ConfigFormSnapshot<AutoReviewSettings>>,
): HostObservable<ConfirmationSetting | undefined> {
  let derived:
    | { readonly from: ConfigFormSnapshot<AutoReviewSettings>; readonly value: ConfirmationSetting | undefined }
    | undefined
  return {
    getSnapshot: () => {
      const snapshot = settings.getSnapshot()
      if (derived?.from !== snapshot) {
        const value = snapshot.status === 'ready' && snapshot.value !== undefined
          ? { skipped: snapshot.value.skipConfirmation, writable: snapshot.writable }
          : undefined
        derived = { from: snapshot, value }
      }
      return derived.value
    },
    subscribe: listener => settings.subscribe(listener),
  }
}
