/** Browser half: `/side` forks the conversation at its latest event into the right Sidebar through the `sidechat` Remote. */
import type { Context, FiberState } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-resources/client'
import type {} from '@deepseek-ai/dsh-client-shortcuts/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
import { IconQueueOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-commands/client'
import type { SessionPanelActivityItem } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-status/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { SidechatControl } from './control.ts'
import { SIDECHAT_SHORTCUT_ID, SidechatGuideArtwork, SidechatGuideEntry, type SidechatGuideInjected } from './guide.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { parseSidechatAddress, SIDECHAT_ADDRESS, sidechatAddress, sidechatResourceProvider } from './resource.ts'
import { sidechatActivities, SidechatActivityIcon } from './section.tsx'
import {
  SidechatConversation, SidechatInsertAction, SidechatSelectionAction, SidechatTab, SidechatTitle, SidechatToast,
  type SidechatInsertInjected, type SidechatNoticeInjected, type SidechatSelectionInjected,
} from './views.tsx'

/** Value mirror of the `FiberState.FAILED` const enum member, which has no runtime object to import. */
const FIBER_FAILED = 3 as FiberState.FAILED

/** Services used by the side conversation plugin; the UI also waits for the `sidechat` and `session` Remotes. */
export const inject = [
  'remote', 'slots', 'locale', 'sessions', 'workspaces', 'uiWorkspace', 'remoteAccess',
  'resources', 'shortcuts', 'sidebarRight', 'sidebarRightTabs', 'commandUi', 'uiConversation', 'conversation', 'contextMenus',
]

/**
 * Mount the `sidechat` Remote, then register the `/side` command, the `sidechat.new` shortcut, the child resource,
 * its Sidebar tab, close handler and Start entry, the `sidechat` context menu actions, and the Session panel activity
 * until release.
 * @param ctx - Client root with Remote, Session, Workspace, Conversation, resource and right-Sidebar services.
 * @param contribution - generated `sidechat` Remote definitions.
 * @returns the disposer that withdraws the UI, then the Remote.
 */
export async function mountSidechat(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const disposeRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote:sidechat', 'remote:session', ...inject.slice(1)], registerUi)
  const settled = await ui.settle()
  if (settled.state === FIBER_FAILED) { await ui.dispose(); await disposeRemote(); throw settled.reason }
  return async () => { await ui.dispose(); await disposeRemote() }
}

function registerUi(ctx: Context): void {
  const id = '@deepseek-ai/dsh-client-ui-sidechat'
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'sidechat: dictionaries')
  const t = ctx.locale.bind(NS)
  const control = new SidechatControl(ctx, t)
  ctx.effect(() => () => { control.dispose() }, 'sidechat: in-flight operations')
  // Always available: an unavailable command lets a typed `/side` reach the model as a message.
  // The Host refuses a source without a started Turn; the control reports that refusal.
  ctx.effect(() => ctx.commandUi.register({
    name: 'side', label: () => t('command'), description: () => t('command.description'), icon: IconQueueOutlineRegular,
    available: () => true,
    ui: { kind: 'action', run: (session) => { control.fork(session.sessionId) } },
  }), 'sidechat: /side command')
  ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'sidechat.notice', locale: NS,
    inject: (): SidechatNoticeInjected => ({
      hooks: {
        notice: control.notice,
        renameTarget: control.renameTarget,
        archiveConfirm: control.archiveConfirm,
      },
      dismiss: () => { control.dismiss() },
      undoArchive: (sessionId, reopenIn) => { control.undoArchive(sessionId, reopenIn) },
      rename: (sessionId, title) => control.rename(sessionId, title),
      closeRename: () => { control.closeRename() },
      stopAndArchive: sessionId => control.stopAndArchive(sessionId),
      closeArchiveConfirm: () => { control.closeArchiveConfirm() },
    }),
  }, SidechatToast)), 'sidechat: notices and dialogs')
  registerSidechatMenu(ctx, control, t)
  ctx.effect(() => ctx.resources.register(sidechatResourceProvider(ctx.sessions, ctx.uiConversation, {
    isArchived: childId => ctx.workspaces.list.getSnapshot().archivedSessionIds.includes(childId),
    onArchived: (childId) => { control.closeArchivedTab(childId) },
  })), 'sidechat: child resources')
  const defaultShortcut = { code: 'KeyS', modifiers: ['primary', 'alt'] } as const
  ctx.effect(() => ctx.shortcuts.register({
    id: SIDECHAT_SHORTCUT_ID,
    label: () => t('title'),
    aliases: ['side conversation', 'sidechat', 'side'],
    regions: ['page', 'editable', 'terminal'],
    modals: [],
    // `dsh-client-shortcuts` restricts `web:linux` defaults to its three-combination browser set, so Linux Web leaves it unbound.
    defaults: {
      'desktop:macos': defaultShortcut,
      'desktop:windows': defaultShortcut,
      'desktop:linux': defaultShortcut,
      'web:macos': defaultShortcut,
      'web:windows': defaultShortcut,
    },
    resolve: ({ target: element }) => {
      const target = ctx.sidebarRight.commandTarget(element)
      if (target === undefined) return { status: 'blocked', reason: t('shortcut.noSession') }
      return { status: 'handled', run: () => { control.forkFromTarget(target) } }
    },
  }), 'sidechat: shortcut')
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id, kind: 'sidechat',
    patterns: [`${SIDECHAT_ADDRESS}**`],
    canOpen: address => parseSidechatAddress(address) !== undefined,
    title: () => t('title'),
    guide: [{
      id: 'new',
      commandId: SIDECHAT_SHORTCUT_ID,
      order: 40,
      title: () => t('title'),
      description: () => t('guide.description'),
      icon: SidechatGuideArtwork,
    }],
  }), 'sidechat: tab type')
  ctx.effect(() => ctx.sidebarRight.registerCloseHandler('sidechat', (sessionId, tab) => {
    control.closeTab(sessionId, tab)
  }), 'sidechat: auto-archive unused on tab close')
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.guide.entry', () => ctx.slots.register({
    name: 'sidebar.right.tab.guide.entry',
    key: id,
    inject: (): SidechatGuideInjected => ({
      hooks: { shortcuts: ctx.shortcuts.catalog },
      openFromGuide: (sessionId, placement) => { control.fork(sessionId, placement) },
    }),
  }, SidechatGuideEntry)), 'sidechat: Start page entry')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: id, locale: NS,
    children: { 'sidechat.conversation': { kind: 'single', scope: 'session' } },
  }, SidechatTab)), 'sidechat: tab body')
  ctx.effect(() => ctx.slots.inject('sidechat.conversation', () => ctx.slots.register({
    name: 'sidechat.conversation',
  }, SidechatConversation)), 'sidechat: embedded Conversation')
  ctx.effect(() => ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
    name: 'conversation.chat.assistant-actions',
    id: 'sidechat.insert',
    order: 30,
    locale: NS,
    inject: (): SidechatInsertInjected => ({
      insertIntoMain: (sideSessionId, text) => control.insertIntoMain(sideSessionId, text),
    }),
  }, SidechatInsertAction)), 'sidechat: assistant reply insertion')
  ctx.effect(() => ctx.slots.inject('conversation.chat.selection-actions', () => ctx.slots.register({
    name: 'conversation.chat.selection-actions',
    id: 'sidechat.selection',
    order: 100,
    locale: NS,
    inject: (): SidechatSelectionInjected => ({
      forkWithQuote: (sessionId, quoteText) => control.fork(sessionId, undefined, quoteText),
    }),
  }, SidechatSelectionAction)), 'sidechat: text selection action')
  ctx.effect(() => control.watchHiddenTabs(), 'sidechat: close archived and deleting tabs')
  ctx.effect(() => ctx.slots.inject('conversation.session.panel.activity.icon', () => ctx.slots.register({
    name: 'conversation.session.panel.activity.icon',
    key: 'sidechat',
  }, SidechatActivityIcon)), 'sidechat: activity icon')
  // Reading `scope.uiSession.sessionStatus` traverses `uiSession`, so Cordis requires both service names.
  ctx.inject(['uiSession', 'uiSession:sessionStatus', 'sessionPanelActivities'], (scope) => {
    scope.effect(() => scope.sessionPanelActivities.register({
      id: 'sidechat',
      // After subagents (200), before shared tasks (250).
      order: 220,
      title: () => t('section.title'),
      observe: (sessionId) => {
        let cachedList: ReturnType<typeof ctx.sessions.list.getSnapshot> | undefined
        let cachedStatus: ReturnType<typeof scope.uiSession.sessionStatus.getSnapshot> | undefined
        let cachedWorkspaces: ReturnType<typeof ctx.workspaces.list.getSnapshot> | undefined
        let cached: readonly SessionPanelActivityItem[] = []
        const openHandlers = new Map<string, () => void>()
        const openHandler = (childId: SessionId): () => void => {
          const key = String(childId)
          let handler = openHandlers.get(key)
          if (handler === undefined) {
            handler = () => { ctx.sidebarRight.openResource(sidechatAddress(childId), { kind: 'sidechat' }) }
            openHandlers.set(key, handler)
          }
          return handler
        }
        return {
          getSnapshot: () => {
            const list = ctx.sessions.list.getSnapshot()
            const status = scope.uiSession.sessionStatus.getSnapshot()
            const workspaces = ctx.workspaces.list.getSnapshot()
            if (list !== cachedList || status !== cachedStatus || workspaces !== cachedWorkspaces) {
              cachedList = list
              cachedStatus = status
              cachedWorkspaces = workspaces
              cached = sidechatActivities(
                list.projectionsBySession, list.byId, status, sessionId, openHandler,
                [...workspaces.archivedSessionIds, ...workspaces.deletingSessionIds],
              )
            }
            return cached
          },
          subscribe: (listener) => {
            const offs = [
              ctx.sessions.list.subscribe(listener),
              scope.uiSession.sessionStatus.subscribe(listener),
              ctx.workspaces.list.subscribe(listener),
            ]
            return () => {
              for (const off of offs) off()
            }
          },
        }
      },
    }), 'sidechat: Session panel activity')
  })
  // A Session held before this plugin loaded received its projections without `sideConversations`, which the Host
  // half registers at load; the Host serves it on request, so each held Session is read again once.
  for (const row of Object.values(ctx.sessions.list.getSnapshot().byId)) {
    if (!Object.values(row.retainedBy).some(count => count > 0)) continue
    void ctx.sessions.refreshProjections(row.id).catch((error: unknown) => {
      ctx.logger.warn(`sidechat: reading the projections of "${row.id}" failed: ${String(error)}`)
    })
  }
  ctx.inject(['uiSession', 'uiSession:sessionStatus'], (statusScope) => {
    statusScope.effect(() => statusScope.slots.inject('sidebar.right.pane.tab.title', () => statusScope.slots.register({
      name: 'sidebar.right.pane.tab.title',
      key: id,
      locale: NS,
    }, SidechatTitle)), 'sidechat: tab title')
  })
}

function registerSidechatMenu(ctx: Context, control: SidechatControl, t: PropsLocale<typeof NS>['t']): void {
  ctx.effect(() => ctx.contextMenus.register({
    id: 'sidechat.rename',
    target: 'sidechat',
    order: 100,
    observe: ({ sessionId }) => [ctx.locale, ctx.remoteAccess.source('session', sessionId, 'session/rename')],
    resolve: target => ctx.remoteAccess.source('session', target.sessionId, 'session/rename').getSnapshot()
      ? [{ id: 'rename', label: t('menu.rename'), icon: { key: 'workspace.rename' }, run: () => { control.requestRename(target) } }]
      : [],
  }), 'sidechat: rename menu')
  ctx.effect(() => ctx.contextMenus.register({
    id: 'sidechat.id',
    target: 'sidechat',
    order: 200,
    observe: () => [ctx.locale],
    resolve: ({ sessionId }) => [{
      id: 'copy', label: t('menu.copySessionId'), icon: { key: 'workspace.copy' }, separatorBefore: true,
      run: () => control.copySessionId(sessionId),
    }],
  }), 'sidechat: copy ID menu')
  ctx.effect(() => ctx.contextMenus.register({
    id: 'sidechat.archive',
    target: 'sidechat',
    order: 300,
    observe: ({ sessionId }) => [
      ctx.workspaces.list, ctx.locale, ctx.remoteAccess.source('session', sessionId, 'workspace/archiveSession'),
    ],
    resolve: target => !ctx.workspaces.list.getSnapshot().archivedSessionIds.includes(target.sessionId)
      && ctx.remoteAccess.source('session', target.sessionId, 'workspace/archiveSession').getSnapshot()
      ? [{
        id: 'archive', label: t('menu.archive'), icon: { key: 'workspace.archive' }, separatorBefore: true,
        run: () => { control.archive(target) },
      }]
      : [],
  }), 'sidechat: archive menu')
  // Same group as archive, after it; the Workspace delete confirmation asks first and reports the outcome.
  ctx.effect(() => ctx.contextMenus.register({
    id: 'sidechat.delete',
    target: 'sidechat',
    order: 400,
    observe: ({ sessionId }) => [
      ctx.workspaces.list, ctx.locale, ctx.remoteAccess.source('session', sessionId, 'workspace/deleteSession'),
    ],
    resolve: ({ sessionId }) => ctx.workspaces.list.getSnapshot().capabilities.sessionDelete
      && ctx.remoteAccess.source('session', sessionId, 'workspace/deleteSession').getSnapshot()
      ? [{
        id: 'delete', label: t('menu.delete'), icon: { key: 'workspace.delete' }, danger: true,
        run: () => { ctx.uiWorkspace.requestSessionDelete(sessionId) },
      }]
      : [],
  }), 'sidechat: delete menu')
}
