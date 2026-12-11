/** Session panel activity projection and per-row application icon for live Computer Use applications. */
import type { ReactNode } from 'react'
import type { Resources, ResourceSnapshot } from '@deepseek-ai/dsh-client-resources/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { IconLayersOutlineRegular, IconWarningOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionPanelActivityItem } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { CuaApplicationId, CuaSessionApp } from '../access-types.ts'
import { appIconAddress } from './app-icon-resource.ts'
import { sessionAppsAddress } from './session-apps-resource.ts'
import css from './AppActivity.module.css'

/** Stable activity and slot key for the Session panel's Computer use section. */
export const COMPUTER_USE_ACTIVITY_ID = 'computer-use-apps'

/** Shared empty item list reused when a Session has no live Computer Use applications. */
const NO_ITEMS: readonly SessionPanelActivityItem[] = []

/** Props of the per-row application icon registered in `conversation.session.panel.activity.item.status`. */
export type AppItemIconProps = Pick<
  PropsRuntime<'conversation.session.panel.activity.item.status'>,
  'sessionId' | 'itemId' | 'useResource'
>

/** Localized trailing labels shown for `running` and `inactive` Computer Use applications. */
export interface AppStatusLabels {
  /** Trailing label shown while an application is `running` (such as "Active" or "操作中"). */
  readonly active: string
  /** Trailing label shown once an application is `inactive` (such as "Finished" or "已结束"). */
  readonly finished: string
}

function appRowTime(app: CuaSessionApp, labels: AppStatusLabels): number | string {
  switch (app.status) {
    case 'running': return labels.active
    case 'done': return app.lastUsedAt
    case 'inactive': return labels.finished
    /* v8 ignore next -- Host sessionApps stream emits the closed CuaSessionAppStatus union. */
    default: return assertNever(app.status)
  }
}

/**
 * Project one Session's live Computer Use applications into `SessionPanelActivityItem` rows for the Session panel,
 * ordered newest-first by `lastUsedAt`.
 * @param apps - live applications reported by the Host's `cua-session-apps` stream.
 * @param labels - localized trailing labels for `running` and `inactive` applications.
 * @returns activity items carrying live status and trailing text or timestamp.
 */
export function sessionAppActivities(
  apps: readonly CuaSessionApp[],
  labels: AppStatusLabels,
): SessionPanelActivityItem[] {
  return [...apps]
    .sort((left, right) => right.lastUsedAt - left.lastUsedAt)
    .map((app): SessionPanelActivityItem => ({
      id: String(app.appId),
      status: app.status,
      text: app.appName.trim(),
      time: appRowTime(app, labels),
    }))
}

/**
 * Observe one Session's live Computer Use applications as a `SessionPanelActivityItem` snapshot backed by the
 * `cua-session-apps` resource. Subscribing holds the Host stream open; unsubscribing releases it.
 * @param resources - client resource service hosting `cua-session-apps`.
 * @param locale - client locale store, subscribed so trailing status labels follow language changes.
 * @param sessionId - Session whose applications to observe.
 * @param labels - returns the localized trailing labels for `running` and `inactive` applications.
 * @returns a memoized observable snapshot of the Session's activity items.
 */
export function observeSessionAppsActivity(
  resources: Pick<Resources, 'source'>,
  locale: ObservableSnapshot<{ readonly revision: number }>,
  sessionId: SessionId,
  labels: () => AppStatusLabels,
): ObservableSnapshot<readonly SessionPanelActivityItem[]> {
  const source = resources.source(sessionAppsAddress(sessionId))
  let cachedApps: readonly CuaSessionApp[] | undefined
  let cachedRevision = -1
  let cachedItems: readonly SessionPanelActivityItem[] = NO_ITEMS
  return {
    getSnapshot: () => {
      const apps = source.getSnapshot().value as readonly CuaSessionApp[] | undefined
      const revision = locale.getSnapshot().revision
      if (apps !== cachedApps || revision !== cachedRevision) {
        cachedApps = apps
        cachedRevision = revision
        cachedItems = apps === undefined || apps.length === 0
          ? NO_ITEMS
          : sessionAppActivities(apps, labels())
      }
      return cachedItems
    },
    subscribe: (listener) => {
      const offSource = source.subscribe(listener)
      const offLocale = locale.subscribe(listener)
      return () => {
        offSource()
        offLocale()
      }
    },
  }
}

/**
 * Render one application icon in the three states the permission page uses for a saved application.
 * @param icon - current `cua-app-icon` resource snapshot.
 * @returns the native PNG, unavailable warning mark, or placeholder glyph.
 */
function renderAppIcon(icon: ResourceSnapshot<string | null>): ReactNode {
  // The resource keeps its last answer through a later failure, so a loaded icon stays.
  if (typeof icon.value === 'string') {
    return (
      <img
        className={css.icon}
        src={icon.value}
        alt=""
        aria-hidden="true"
        width={16}
        height={16}
        draggable={false}
        data-cua-app-icon="resolved"
      />
    )
  }
  if (icon.value === null) {
    return (
      <span aria-hidden="true" className={css.iconUnavailable} data-cua-app-icon="unavailable">
        <IconWarningOutlineRegular size={16} />
      </span>
    )
  }
  return (
    <span aria-hidden="true" className={css.iconPlaceholder} data-cua-app-icon="placeholder">
      <IconLayersOutlineRegular size={16} />
    </span>
  )
}

/**
 * Keyed `conversation.session.panel.activity.item.status` glyph rendering each Computer Use row's application icon
 * from the `cua-app-icon` client resource.
 * @param props - Session identity, application id (`itemId`), and the global resource hook.
 * @returns the 16px application icon in resolved, unavailable, or placeholder state.
 */
export function AppItemIcon({ sessionId, itemId, useResource }: AppItemIconProps): ReactNode {
  const icon = useResource<'cua-app-icon'>(itemId.length > 0 ? appIconAddress(sessionId, itemId as CuaApplicationId) : '')
  return renderAppIcon(icon)
}
