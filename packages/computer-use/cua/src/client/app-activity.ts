/** Session panel activity projection for live Computer Use applications. */
import type { Resources, ResourceSnapshot } from '@deepseek-ai/dsh-client-resources/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { SessionPanelActivityItem } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { CuaApplicationId, CuaSessionApp } from '../access-types.ts'
import { appIconAddress } from './app-icon-resource.ts'
import { sessionAppsAddress } from './session-apps-resource.ts'

/** Stable activity id for the Session panel's Computer use section. */
export const COMPUTER_USE_ACTIVITY_ID = 'computer-use-apps'

/** Shared empty item list reused when a Session has no live Computer Use applications. */
const NO_ITEMS: readonly SessionPanelActivityItem[] = []

/** Localized labels shown for `running`, `done` (idle), and `inactive` (finished) Computer Use applications. */
export interface AppStatusLabels {
  /** Label shown while an application is `running` (such as "Active" or "操作中"). */
  readonly active: string
  /** Hover-card status label shown while an application still holds a handle but is idle (such as "Idle" or "空闲"). */
  readonly idle: string
  /** Label shown once an application has no active handle left (such as "Finished" or "已结束"). */
  readonly finished: string
}

function appRowPresentation(
  app: CuaSessionApp,
  labels: AppStatusLabels,
): { readonly time: number | string; readonly statusText: string } {
  switch (app.status) {
    case 'running': return { time: labels.active, statusText: labels.active }
    case 'done': return { time: app.lastUsedAt, statusText: labels.idle }
    case 'inactive': return { time: labels.finished, statusText: labels.finished }
    /* v8 ignore next -- Host sessionApps stream emits the closed CuaSessionAppStatus union. */
    default: return assertNever(app.status)
  }
}

/**
 * Project one Session's live Computer Use applications into `SessionPanelActivityItem` rows for the Session panel,
 * ordered newest-first by `lastUsedAt`. Rows only set `icon` when a native PNG icon is available, letting the panel
 * fall back to its default status icon otherwise.
 * @param apps - live applications reported by the Host's `cua-session-apps` stream.
 * @param labels - localized status labels for `running`, `done` (idle), and `inactive` (finished) applications.
 * @param iconOf - optional lookup returning the resolved native PNG data URL for an application.
 * @returns activity items carrying live status, optional custom icon, hover status text, and trailing text or timestamp.
 */
export function sessionAppActivities(
  apps: readonly CuaSessionApp[],
  labels: AppStatusLabels,
  iconOf?: (appId: CuaApplicationId) => string | undefined,
): SessionPanelActivityItem[] {
  return [...apps]
    .sort((left, right) => right.lastUsedAt - left.lastUsedAt)
    .map((app): SessionPanelActivityItem => {
      const { time, statusText } = appRowPresentation(app, labels)
      const icon = iconOf?.(app.appId)
      return {
        id: String(app.appId),
        status: app.status,
        text: app.appName.trim(),
        ...(icon === undefined ? {} : { icon }),
        time,
        details: { statusText },
      }
    })
}

/**
 * Observe one Session's live Computer Use applications as a `SessionPanelActivityItem` snapshot backed by the
 * `cua-session-apps` and `cua-app-icon` resources. Subscribing holds the Host stream and per-app icon subscriptions
 * open; unsubscribing releases them.
 * @param resources - client resource service hosting `cua-session-apps` and `cua-app-icon`.
 * @param locale - client locale store, subscribed so status labels follow language changes.
 * @param sessionId - Session whose applications to observe.
 * @param labels - returns the localized status labels for `running`, `done` (idle), and `inactive` (finished) apps.
 * @returns a memoized observable snapshot of the Session's activity items.
 */
export function observeSessionAppsActivity(
  resources: Pick<Resources, 'source'>,
  locale: ObservableSnapshot<{ readonly revision: number }>,
  sessionId: SessionId,
  labels: () => AppStatusLabels,
): ObservableSnapshot<readonly SessionPanelActivityItem[]> {
  const source = resources.source(sessionAppsAddress(sessionId))
  const iconSubs = new Map<
    CuaApplicationId,
    { readonly source: ObservableSnapshot<ResourceSnapshot<unknown>>; readonly off: () => void }
  >()
  let iconVersion = 0
  let cachedApps: readonly CuaSessionApp[] | undefined
  let cachedRevision = -1
  let cachedIconVersion = -1
  let cachedItems: readonly SessionPanelActivityItem[] = NO_ITEMS

  const iconOf = (appId: CuaApplicationId): string | undefined => {
    const value = iconSubs.get(appId)?.source.getSnapshot().value
    return typeof value === 'string' ? value : undefined
  }

  return {
    getSnapshot: () => {
      const apps = source.getSnapshot().value as readonly CuaSessionApp[] | undefined
      const revision = locale.getSnapshot().revision
      if (apps !== cachedApps || revision !== cachedRevision || iconVersion !== cachedIconVersion) {
        cachedApps = apps
        cachedRevision = revision
        cachedIconVersion = iconVersion
        cachedItems = apps === undefined || apps.length === 0
          ? NO_ITEMS
          : sessionAppActivities(apps, labels(), iconOf)
      }
      return cachedItems
    },
    subscribe: (listener) => {
      const syncIcons = (): void => {
        const apps = source.getSnapshot().value as readonly CuaSessionApp[] | undefined
        const wanted = new Set<CuaApplicationId>((apps ?? []).map(app => app.appId))
        for (const [appId, entry] of [...iconSubs]) {
          if (wanted.has(appId)) continue
          entry.off()
          iconSubs.delete(appId)
          iconVersion += 1
        }
        for (const appId of wanted) {
          if (iconSubs.has(appId)) continue
          const iconSource = resources.source(appIconAddress(sessionId, appId))
          const off = iconSource.subscribe(() => {
            iconVersion += 1
            listener()
          })
          iconSubs.set(appId, { source: iconSource, off })
          iconVersion += 1
        }
      }
      const offSource = source.subscribe(() => {
        syncIcons()
        listener()
      })
      const offLocale = locale.subscribe(listener)
      syncIcons()
      return () => {
        offSource()
        offLocale()
        for (const entry of iconSubs.values()) entry.off()
        iconSubs.clear()
      }
    },
  }
}
