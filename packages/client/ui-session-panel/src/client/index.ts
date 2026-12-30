/**
 * Session panel plugin, browser half: a Session header toggle and a floating
 * panel in the Chat View's aside. The panel draws the titles of custom
 * environment/context sections registered in `conversation.session.panel.section`
 * alongside live activity sections rendered uniformly from the
 * `sessionPanelActivities` service, lays out marked rows, offers the fold control
 * and row hover details Factories, and ships the Environment section with the
 * Session's main folder row and, while the Workspace UI is loaded, the
 * environment row whose button opens the Edit workspace dialog.
 */
import { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore, type ObservableSnapshot, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { RemoteHostFacts } from '@deepseek-ai/dsh-api-remotes/client'
import type { EnvironmentView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the `uiWorkspace` service merge.
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { SessionPanelActivityHub, type SessionPanelActivities } from './activities.ts'
import { EnvironmentSection } from './EnvironmentSection.tsx'
import { islandSource } from './island.ts'
import { PanelDetails } from './PanelDetails.tsx'
import { PanelFold } from './PanelFold.tsx'
import { ProjectEnvironmentRow } from './ProjectEnvironmentRow.tsx'
import { ProjectRow } from './ProjectRow.tsx'
import { SessionPanel } from './SessionPanel.tsx'
import { SessionPanelToggle } from './SessionPanelToggle.tsx'
import { ENVIRONMENT_SECTION_ID, sectionSource } from './sections.ts'
import type {
  ProjectEnvironmentRowInjected, ProjectRowInjected, SessionPanelInjected, SessionPanelToggleInjected,
} from './slots.ts'
import { SessionPanelState } from './visibility.ts'
import { de, en, es, fr, ja, NS, pt, ru, zh, type SessionPanelKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Session panel copy. */
    sessionPanel: SessionPanelKey
  }
}

export type {
  PanelDetailsFact, PanelDetailsProps, PanelDetailsStatus, PanelFoldProps,
  SessionPanelActivityItemActionsOwnerProps, SessionPanelActivityItemContentOwnerProps,
  SessionPanelActivityItemDetailsOwnerProps,
  SessionPanelActivityItemStatusOwnerProps, SessionPanelPresentation, SessionPanelSectionOwnerProps,
} from './slots.ts'
export type {
  SessionPanelActivities, SessionPanelActivity, SessionPanelActivityItem, SessionPanelActivityItemAction,
  SessionPanelActivityItemDetails, SessionPanelActivityItemStatus, SessionPanelActivityItemUsage,
} from './activities.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Where plugins report the work of Sessions; the Session panel and Session island read from it. */
    sessionPanelActivities: SessionPanelActivities
  }
}

/** The environments of a composition without a Workspace Controller client; one array, so the store's value keeps its identity. */
const NO_ENVIRONMENTS: readonly EnvironmentView[] = []

/** No folder is known to be unavailable; one set, so the store's value keeps its identity. */
const NO_DIRECTORIES: ReadonlySet<string> = new Set()

/**
 * Required services: the slot registry, dictionaries, the Host facts of the Remote carrier, and the `uiResponsive`
 * owner of the panel's `useMediaQuery` prop.
 */
export const inject = ['slots', 'locale', 'remote', 'uiResponsive']

/**
 * Client plugin body: register the dictionaries, provide `sessionPanelActivities`,
 * and register the fold control and row details Factories, the header toggle,
 * the panel, and the Environment section with its main folder row and, once
 * the `uiWorkspace` service is available, its environment row.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-session-panel: dictionaries')
  const t = ctx.locale.bind(NS)
  const state = new SessionPanelState()
  ctx.effect(() => () => { state.dispose() }, 'ui-session-panel: overlay follower and dock probes')
  const activities = new SessionPanelActivityHub()
  const sections = sectionSource(ctx, activities.registeredActivities)
  const island = islandSource(activities, sections)
  const disposeActivities = ctx[ClientContext.services].provide('sessionPanelActivities', activities)
  ctx.effect(() => () => {
    void disposeActivities()
    activities.dispose()
  }, 'ui-session-panel: session activities')
  const host: ObservableSnapshot<RemoteHostFacts> = {
    getSnapshot: () => ctx.remote.$host,
    subscribe: listener => ctx.on('connection/reset', listener),
  }

  // The Workspace Controller client delivers the saved environments and the folders its checks found unavailable.
  // Without that service both stores stay empty and the folder row names the main folder alone.
  const environments = createSnapshotStore<readonly EnvironmentView[]>(NO_ENVIRONMENTS)
  const unavailableDirectories = createSnapshotStore<ReadonlySet<string>>(NO_DIRECTORIES)
  ctx.inject(['workspaces'], (scope: ClientContext) => {
    /** Keep one store on the service's observable while the service is present, and empty it when the service leaves. */
    const mirror = <Value>(source: ObservableSnapshot<Value>, store: SnapshotStore<Value>, empty: Value, label: string): void => {
      const follow = (): void => { store.set(source.getSnapshot()) }
      follow()
      scope.effect(() => source.subscribe(follow), `ui-session-panel: ${label}`)
      scope.effect(() => () => { store.set(empty) }, `ui-session-panel: ${label} withdrawn`)
    }
    mirror(scope.workspaces.environments, environments, NO_ENVIRONMENTS, 'saved environments')
    mirror(scope.workspaces.unavailableDirectories, unavailableDirectories, NO_DIRECTORIES, 'unavailable folders')
  })

  ctx.slots.registerFactory({ name: 'conversation.session.panel.fold', scope: 'root' }, PanelFold)
  ctx.slots.registerFactory({ name: 'conversation.session.panel.details', scope: 'root' }, PanelDetails)

  ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities',
    id: 'session-panel',
    // The first utility: left of change requests, sharing, and the schedule catalog.
    order: -10,
    locale: NS,
    children: {
      'conversation.session.panel.activity.icon': { kind: 'keyed', scope: 'session', inline: true },
    },
    inject: (): SessionPanelToggleInjected => ({
      hooks: { visibility: state.visibility, dockable: state.dockable, island },
      toggle: (sessionId) => { state.toggle(sessionId) },
      watchIsland: sessionId => activities.hold(sessionId),
    }),
  }, SessionPanelToggle))

  ctx.slots.inject('conversation.chat.aside', () => ctx.slots.register({
    name: 'conversation.chat.aside',
    locale: NS,
    children: {
      'conversation.session.panel.section': { kind: 'list', scope: 'session' },
      'conversation.session.panel.section.actions': { kind: 'keyed', scope: 'session' },
      'conversation.session.panel.activity.item.status': { kind: 'keyed', scope: 'session', inline: true },
      'conversation.session.panel.activity.item.details': { kind: 'keyed', scope: 'session' },
      'conversation.session.panel.activity.item.content': { kind: 'keyed', scope: 'session' },
      'conversation.session.panel.activity.item.actions': { kind: 'keyed', scope: 'session', inline: true },
    },
    inject: (): SessionPanelInjected => ({
      hooks: { visibility: state.visibility, sections, probes: state.probes, activityItems: activities.items },
      watchActivityItems: sessionId => activities.hold(sessionId),
      createProbeRef: (sessionId, probe) => state.createProbeRef(sessionId, probe),
      closeOverlay: (sessionId) => { state.closeOverlay(sessionId) },
      moveSection: (id, target, placement) => { sections.move(id, target, placement) },
    }),
  }, SessionPanel))

  ctx.slots.inject('conversation.session.panel.section', () => ctx.slots.register({
    name: 'conversation.session.panel.section',
    id: ENVIRONMENT_SECTION_ID,
    order: 0,
    label: () => t('section.environment'),
    children: {
      'conversation.session.panel.environment.row': { kind: 'list', scope: 'session' },
    },
  }, EnvironmentSection))

  ctx.slots.inject('conversation.session.panel.environment.row', () => ctx.slots.register({
    name: 'conversation.session.panel.environment.row',
    id: 'project',
    order: 0,
    locale: NS,
    inject: (): ProjectRowInjected => ({
      hooks: { host, environments, unavailableDirectories },
      checkFolders: (resources) => { void ctx.get('workspaces')?.checkResources(resources) },
    }),
  }, ProjectRow))

  // The environment row opens the Workspace UI's Edit workspace dialog, so it registers while that UI is loaded.
  ctx.inject(['uiWorkspace'], (scope: ClientContext) => {
    scope.slots.inject('conversation.session.panel.environment.row', () => scope.slots.register({
      name: 'conversation.session.panel.environment.row',
      id: 'environment',
      // Above the main folder row (0).
      order: -10,
      locale: NS,
      inject: (): ProjectEnvironmentRowInjected => ({
        editProject: (workspaceId) => { scope.uiWorkspace.editProject(workspaceId) },
      }),
    }, ProjectEnvironmentRow))
  })
}
