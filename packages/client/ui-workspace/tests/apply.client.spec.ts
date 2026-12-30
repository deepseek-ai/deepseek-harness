import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { MenuRegistry } from '@deepseek-ai/dsh-client-ui-context-menu/src/client/registry.ts'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type {
  ISessions, SessionListState, SessionReference, SessionSnapshot, SessionSummary,
} from '@deepseek-ai/dsh-api-session-controller/client'
import { SessionForkError } from '@deepseek-ai/dsh-api-session-controller/client'
import type {
  EnvironmentId, EnvironmentView, IWorkspaces, WorkspaceId, WorkspaceSnapshot, WorkspaceView,
} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { HostObservable, PropsRenderSlots, StoredEntry } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ShortcutCommand } from '@deepseek-ai/dsh-client-shortcuts/client'
import { RemoteError, StaticRemoteAccess, syncedConfig, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { apply, inject } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { WorkspaceBrowserInjected, WorkspacePickerInjected } from '@deepseek-ai/dsh-client-ui-workspace/client'
import {
  type ArchiveSessionInjected, type EditProjectDialogInjected, menuOpenStateFactory, type PinSessionInjected,
  type RowToastInjected, type SessionArchiveConfirmInjected, type SessionDeleteConfirmInjected, type SessionRenameDialogInjected,
  type WorkspaceViewStoreHandle,
} from '../src/client/contract/slots.ts'
import { EditProjectDialog } from '../src/client/EditProjectDialog.tsx'
import { WorkspaceBrowser } from '../src/client/rows/WorkspaceBrowser.tsx'
import { ArchiveSessionRowButton, SessionArchiveConfirmDialog } from '../src/client/session-actions/ArchiveSession.tsx'
import { SessionDeleteConfirmDialog } from '../src/client/session-actions/DeleteSession.tsx'
import { PinSessionRowButton } from '../src/client/session-actions/PinSession.tsx'
import { SessionRenameDialog } from '../src/client/session-actions/RenameSession.tsx'
import { RowActionToast } from '../src/client/session-actions/RowActionToast.tsx'
import type { ArchiveToastInjected, ToastDisplayInjected } from '../src/client/contract/toast.ts'
import { WorkspacePicker } from '../src/client/WorkspacePicker.tsx'
import { FLAT_SESSION_ORDER_KEY } from '../src/client/stores.ts'
import { UNGROUPED_KEY } from '../src/client/tree.ts'
import { SECTION_HOOK_CONTEXT, SECTION_INJECT } from './section-scroller.client.ts'
import { provideSessionStatus } from './session-status.client.ts'
import type { DirectoryResource } from '@deepseek-ai/dsh-workspace/types'

/** Directory resources of the given paths, in order. */
const dirs = (...paths: string[]): DirectoryResource[] => paths.map(path => ({ kind: 'dir', path }))

const sid = (id: string) => id as SessionId
const summary = (id: string, updatedAt: number): SessionSummary => ({
  id: sid(id), displayTitle: id, running: false, blank: false, updatedAt, retainedBy: {},
})
const sessionState = (items: readonly SessionSummary[]): SessionListState => ({
  ids: items.map(item => item.id),
  byId: Object.fromEntries(items.map(item => [item.id, item])),
  phase: 'ready',
  projectionsBySession: {},
})
const eid = (id: string) => id as EnvironmentId
const workspace = (id: string, sessionIds: readonly string[]): WorkspaceView => ({
  workspaceId: id as WorkspaceId, defaultEnvironmentId: eid(`env-${id}`), path: `/projects/${id}`, title: id,
  sessionIds: sessionIds.map(sid), createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
})
const environment = (id: string, paths: readonly string[]): EnvironmentView => ({
  environmentId: eid(id),
  resources: dirs(...paths),
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
})
const workspaceState = (
  items: readonly WorkspaceView[],
  archivedSessionIds: readonly SessionId[] = [],
  pinnedSessionIds: readonly SessionId[] = [],
): WorkspaceSnapshot => ({
  items, archivedSessionIds, pinnedSessionIds, deletingSessionIds: [], capabilities: { sessionDelete: true },
  state: 'idle', phase: 'ready', error: null,
})

const ALLOWED: HostObservable<boolean> = createSnapshotStore(true)

async function bench(access: 'fake' | 'static' = 'fake') {
  const ctx = new Context()
  const commands = new Map<string, ShortcutCommand>()
  ctx.provide('shortcuts', {
    register: (command: ShortcutCommand) => {
      commands.set(command.id, command)
      return () => { commands.delete(command.id) }
    },
    catalog: createSnapshotStore([]),
  })
  const menuRegistry = new MenuRegistry(vi.fn())
  onTestFinished(() => { menuRegistry.dispose() })
  ctx.provide('contextMenus', { register: menuRegistry.register.bind(menuRegistry), resolve: menuRegistry.resolve.bind(menuRegistry), active: createSnapshotStore(null), open: vi.fn(), close: vi.fn() } as never)
  ctx.provide('uiConversation', {})
  const status = provideSessionStatus(ctx)
  await ctx.plugin(SlotRegistry).await()
  const accessSource = vi.fn((_kind: string, _id: string, _action: string): HostObservable<boolean> => ALLOWED)
  const stopGuard = vi.fn()
  const whenResourceAccess = vi.fn((): () => void => stopGuard)
  if (access === 'static') new StaticRemoteAccess(ctx)
  else ctx.provide('remoteAccess', { source: accessSource, whenAccess: vi.fn(() => () => {}), whenResourceAccess })
  const create = vi.fn<IWorkspaces['create']>(async input => ({
    workspaceId: 'ws-new' as WorkspaceId, defaultEnvironmentId: eid('env-ws-new'), path: input.path,
    title: 'new', sessionIds: [], createdAt: '0', updatedAt: '0',
  }))
  const rename = vi.fn<IWorkspaces['rename']>(async (workspaceId, title) => ({ ...workspace(workspaceId, []), title }))
  const updateEnvironment = vi.fn<IWorkspaces['updateEnvironment']>(async environmentId => environment(environmentId, ['/updated']))
  const selectPanel = vi.fn()
  ctx.provide('layout', { selectPanel, beginNavigation: () => new AbortController().signal })
  const searchFrames = (async function* () {
    yield { type: 'done' as const, hasMore: false, available: true, complete: true }
  })()
  const searchStream = vi.fn(() => searchFrames)
  const renameSession = vi.fn(async (title: string) => ({ ok: true, value: { title, seq: 1 } }))
  const history = createSnapshotStore<Pick<SessionSnapshot, 'openState' | 'subagent'>>({ openState: 'open', subagent: null })
  const session = { rename: renameSession, getSnapshot: () => history.getSnapshot(), subscribe: () => () => {} }
  const binding = vi.fn((_id: string) => ({ session }))
  const retainedIds = new Map<string, number>()
  const scope = vi.fn((id: string) => retainedIds.has(id) ? ctx : undefined)
  const sessionOf = vi.fn((owner: Context) => owner === ctx ? session : undefined)
  const retain = vi.fn((target: string) => {
    const resolved = binding(target)
    retainedIds.set(target, (retainedIds.get(target) ?? 0) + 1)
    let active = true
    const release = vi.fn(() => {
      if (!active) return
      active = false
      const count = retainedIds.get(target)! - 1
      if (count === 0) retainedIds.delete(target)
      else retainedIds.set(target, count)
    })
    return {
      sessionId: target,
      binding: resolved,
      ready: Promise.resolve(resolved),
      release,
      [Symbol.dispose]: release,
    } as unknown as SessionReference
  })
  const using = vi.fn(async (
    target: string,
    _options: unknown,
    operation: (reference: SessionReference) => unknown,
  ) => await operation(retain(target)))
  const fork = vi.fn<ISessions['fork']>(async () => sid('forked'))
  const pinSession = vi.fn(async () => undefined)
  const unpinSession = vi.fn(async () => undefined)
  // The Host snapshots the injected hooks derive from and a pin's order write
  // reads at completion; a test replaces them whole, so an unchanged snapshot
  // keeps its identity between reads.
  let workspaceSnapshot = workspaceState([])
  let sessionSnapshot = sessionState([])
  let environmentSnapshot: readonly EnvironmentView[] = []
  let unavailableSnapshot: ReadonlySet<string> = new Set()
  const checkResources = vi.fn<IWorkspaces['checkResources']>(async () => true)
  const insideInstallationDirectory = vi.fn<IWorkspaces['insideInstallationDirectory']>(async () => true)
  const subscribe = () => () => {}
  const workspacesSubscribe = vi.fn(subscribe)
  const initializeDefault = vi.fn(async (): Promise<WorkspaceView | undefined> => undefined)
  ctx.provide('workspaces', {
    list: { getSnapshot: () => workspaceSnapshot, subscribe: workspacesSubscribe },
    environments: { getSnapshot: () => environmentSnapshot, subscribe },
    unavailableDirectories: { getSnapshot: () => unavailableSnapshot, subscribe },
    create,
    updateEnvironment,
    checkResources,
    insideInstallationDirectory,
    initializeDefault,
    rename,
    delete: vi.fn(async () => undefined),
    insertBefore: vi.fn(async () => undefined),
    archiveSession: vi.fn(async () => undefined),
    unarchiveSession: vi.fn(async () => undefined),
    archiveAllSessions: vi.fn(async (): Promise<readonly SessionId[]> => []),
    pinSession,
    unpinSession,
    insertSessionBefore: vi.fn(async () => ({})),
  } as never)
  const createSession = vi.fn<ISessions['create']>(async () => sid('created'))
  ctx.provide('sessions', {
    list: { getSnapshot: () => sessionSnapshot, subscribe },
    create: createSession,
    retain,
    using,
    searchStream,
    searchResultLimit: 20,
    binding,
    scope,
    sessionOf,
    subagentAddress: vi.fn(() => undefined),
    refreshProjections: vi.fn(() => Promise.resolve()),
    fork,
  } as never)
  const pickDirectory = vi.fn(() => Promise.resolve({ ok: true as const, value: '/projects/picked' }))
  const directoryPicker = { pick: pickDirectory }
  Object.assign(new TestRemote(ctx), { directoryPicker })
  ctx.provide('remote:directoryPicker', directoryPicker as never)
  const locale = new LocaleRuntime(ctx)
  // These specs assert the shipped Chinese copy. There is no jsdom `window`
  // in this lane, so browser-language detection never runs and the locale
  // comes from FALLBACK_LOCALE (en): state the asserted locale explicitly.
  locale.setLocale('zh')
  ctx.provide('locale', locale)
  return {
    ctx, slots: ctx.get('slots') as SlotRegistry, locale, create, rename, updateEnvironment, checkResources, insideInstallationDirectory, createSession, commands, accessSource,
    whenResourceAccess, stopGuard, status,
    retain, using, selectPanel, searchStream, renameSession, binding, fork, pickDirectory, pinSession, unpinSession,
    workspacesSubscribe, initializeDefault, history, scope, sessionOf,
    setWorkspaces: (snapshot: WorkspaceSnapshot): void => { workspaceSnapshot = snapshot },
    setSessions: (snapshot: SessionListState): void => { sessionSnapshot = snapshot },
    setEnvironments: (snapshot: readonly EnvironmentView[]): void => { environmentSnapshot = snapshot },
    setUnavailable: (paths: ReadonlySet<string>): void => { unavailableSnapshot = paths },
  }
}

type HoleName = 'sidebar.workspaces' | 'conversation.hero.workspace' | 'conversation.empty.workspace' | 'shell.overlay'

const MENU_ITEM = 'sidebar.workspaces.session.menu.item'
const ROW_ACTION = 'sidebar.workspaces.session.row.action'
type RowListName = typeof MENU_ITEM | typeof ROW_ACTION | 'shell.overlay'

/** Declare any subset of the holes with a single root registration ('root' is a single slot); the overlay is a list. */
function declare(slots: SlotRegistry, ...names: HoleName[]): () => void {
  const children = Object.fromEntries([...names, 'contextMenu.content', 'contextMenu.icon'].map(name => [
    name, { kind: name === 'shell.overlay' ? 'list' : name.startsWith('contextMenu.') ? 'keyed' : 'single', scope: 'root',
      ...name === 'contextMenu.icon' ? { inline: true } : {},
      ...name === 'sidebar.workspaces' ? { inject: SECTION_INJECT } : {} },
  ]))
  return slots.register({ name: 'root', children } as never, () => null)
}

/** Own the sidebar declaration independently of the frame-wide overlay in lifecycle tests. */
function SidebarDeclarationOwner({ renderSlot }: PropsRenderSlots<'sidebar.workspaces'>) {
  return renderSlot('sidebar.workspaces', { wide: true, collapsed: false, expandSidebar: () => {} }, { hookContext: SECTION_HOOK_CONTEXT })
}

/** The one entry registered under `id` in a list. */
function entry(slots: SlotRegistry, key: RowListName, id: string): StoredEntry {
  const found = slots.entries(key).find(candidate => candidate.options.id === id)
  if (found === undefined) throw new Error(`no ${key} entry ${id}`)
  return found
}

/** An entry's injected face; the shipped factories ignore the positional store actions. */
function faceOf(registration: StoredEntry): object {
  if (registration.inject === undefined) throw new Error(`entry ${String(registration.options.id)} declares no inject face`)
  return registration.inject()
}

/** Select the registered data action, preserving the same captured row owner as pointer triggers. */
function sessionMenuActions(ctx: Context) {
  const select = (id: string, sessionId: SessionId, displayTitle = ''): void => {
    const menu = ctx.contextMenus.resolve({ kind: 'session', value: { sessionId, displayTitle } })
    expect(menu.source.getSnapshot().some(item => item.id === id)).toBe(true)
    menu.select(id)
  }
  return {
    forkSession: (sessionId: SessionId) => { select('session.fork/fork', sessionId) },
    requestSessionRename: (sessionId: SessionId, title: string) => { select('session.rename/rename', sessionId, title) },
    copySessionId: async (sessionId: SessionId) => { select('session.id/copy', sessionId); await settled() },
    toggleRead: (sessionId: SessionId) => { select('session.read-state/mark', sessionId) },
  }
}

/** The viewing-store instance the browser's declared handle hands the renderer. */
function viewInstance(slots: SlotRegistry) {
  const browser = slots.entries('sidebar.workspaces')[0]!
  if (browser.store === undefined) throw new Error('the browser entry declares no viewing store')
  return (browser.store as WorkspaceViewStoreHandle).create()
}

/** Let the injected callbacks' Host-call chains settle: one macrotask drains every pending microtask. */
const settled = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0) })

describe('ui-workspace apply', () => {
  it('declares the services it drives', () => {
    expect(inject).toEqual(['contextMenus',
      'slots', 'sessions', 'workspaces', 'locale', 'remote', 'remote:directoryPicker', 'layout', 'shortcuts', 'remoteAccess',
      'uiSession', 'uiSession:sessionStatus',
    ])
  })

  it('publishes the Workspace access Hook over the remoteAccess service', async () => {
    const b = await bench()
    onTestFinished(() => b.ctx.fiber.dispose())
    const provideRoot = vi.spyOn(b.slots, 'provideRoot')
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    const keyed = provideRoot.mock.calls.map(([contribution]) => contribution.keyedHooks?.['workspaceAccess']).find(Boolean)
    // `useWorkspaceAccess(workspaceId, action)` reads the Workspace resource's answer; a call without an action names no source.
    expect(keyed?.('w1', 'workspace/follow')).toBe(ALLOWED)
    expect(b.accessSource).toHaveBeenCalledWith('workspace', 'w1', 'workspace/follow')
    expect(keyed?.('w1')).toBeUndefined()
    // `whenAccess` follows the same Workspace resource through the service's resource form.
    const guarded = vi.fn(() => () => {})
    expect(b.ctx.uiWorkspace.whenAccess('w1' as WorkspaceId, 'workspace/follow', guarded)).toBe(b.stopGuard)
    expect(b.whenResourceAccess).toHaveBeenCalledWith('workspace', 'w1', 'workspace/follow', guarded)
  })

  it('hangs Workspace-guarded effects on the calling plugin, so they leave when it unloads', async () => {
    const b = await bench('static')
    onTestFinished(() => b.ctx.fiber.dispose())
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    const dispose = vi.fn()
    const caller = b.ctx.plugin({
      inject: ['uiWorkspace'],
      apply: (callerCtx: Context) => { callerCtx.uiWorkspace.whenAccess('w1' as WorkspaceId, 'workspace/follow', () => dispose) },
    })
    await caller.await()
    expect(dispose).not.toHaveBeenCalled()
    await caller.dispose()
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('reports a default Workspace creation failure through the shared notice overlay', async () => {
    const b = await bench()
    onTestFinished(() => b.ctx.fiber.dispose())
    b.initializeDefault.mockRejectedValueOnce(new Error('denied'))
    declare(b.slots, 'shell.overlay')
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    const face = faceOf(entry(b.slots, 'shell.overlay', 'workspace.row-toast')) as RowToastInjected
    await vi.waitFor(() => {
      expect(face.hooks.toast.getSnapshot()).toMatchObject({ kind: 'defaultWorkspaceFailed' })
    })
    face.dismissToast()
    expect(face.hooks.toast.getSnapshot()).toBeNull()
  })

  it('registers browser and pickers for declarations arriving before or after apply', async () => {
    const before = await bench()
    declare(before.slots, 'sidebar.workspaces')
    await before.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    expect(before.slots.entries('sidebar.workspaces')[0]!.component).toBe(WorkspaceBrowser)
    // Copy rides the standard locale seat: the entry declares the namespace
    // and apply registered both dictionaries.
    expect(before.slots.entries('sidebar.workspaces')[0]!.locale).toBe('workspace')
    expect(before.locale.bind('workspace')('session.new')).toBe('新会话')

    const after = await bench()
    await after.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    declare(after.slots, 'sidebar.workspaces', 'conversation.hero.workspace', 'conversation.empty.workspace', 'shell.overlay')
    await Promise.resolve()
    expect(after.slots.entries('conversation.hero.workspace')[0]!.component).toBe(WorkspacePicker)
    // The row actions follow the browser's own declaration, whenever it lands.
    expect(after.slots.entries(MENU_ITEM)).toHaveLength(0)
    expect(after.slots.entries(ROW_ACTION)).toHaveLength(2)
    expect(after.slots.entries('shell.overlay')).toHaveLength(5)
  })

  it('declares the two Session row lists and registers the shipped actions and overlay surfaces into them', async () => {
    const b = await bench()
    declare(b.slots, 'sidebar.workspaces', 'shell.overlay')
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    // The menu list binds the row's open state into every entry's hook; the
    // hover-button list carries no common face.
    expect(b.slots.spec(MENU_ITEM)).toEqual({
      kind: 'list', scope: 'root', inject: { hooks: { menuOpenState: menuOpenStateFactory, shortcuts: b.ctx.shortcuts.catalog } },
    })
    expect(b.slots.spec(ROW_ACTION)).toEqual({ kind: 'list', scope: 'root' })
    expect(b.slots.spec('sidebar.session.row.trailing')).toEqual({ kind: 'list', scope: 'root', inline: true })
    expect(b.slots.spec('sidebar.session.row.leading')).toEqual({ kind: 'list', scope: 'root', inline: true })

    const rows = (key: RowListName) => b.slots.entries(key)
      .map(registration => [registration.options.id, registration.options.order, registration.component, registration.locale])
    expect(rows(MENU_ITEM)).toEqual([])
    expect(rows(ROW_ACTION)).toEqual([
      ['archive', 100, ArchiveSessionRowButton, 'workspace'],
      ['pin', 200, PinSessionRowButton, 'workspace'],
    ])
    expect(rows('shell.overlay')).toEqual([
      ['workspace.session-rename', undefined, SessionRenameDialog, 'workspace'],
      ['workspace.session-archive', undefined, SessionArchiveConfirmDialog, 'workspace'],
      ['workspace.session-delete', undefined, SessionDeleteConfirmDialog, 'workspace'],
      ['workspace.row-toast', undefined, RowActionToast, undefined],
      ['workspace.edit-project', undefined, EditProjectDialog, 'workspace'],
    ])
    // The Edit workspace dialog declares the hole its Add folder action opens.
    expect(b.slots.spec('workspace.dialogs.directoryFlow')).toEqual({ kind: 'single', scope: 'root' })
    // Only archive notice entries share the browser's viewing store.
    const browser = b.slots.entries('sidebar.workspaces')[0]!
    expect(browser.store).toBeDefined()
    expect(viewInstance(b.slots)).toBe(viewInstance(b.slots))
    const rowToastEntry = entry(b.slots, 'shell.overlay', 'workspace.row-toast')
    expect(rowToastEntry.store).toBeUndefined()
    expect(b.slots.entries('workspace.toast').map(row => row.options.key)).toEqual([
      'readingFailed',
      'sessionIdCopied', 'sessionIdCopyFailed', 'pinFailed', 'unpinFailed', 'archivedNotOpenable',
      'defaultWorkspaceFailed', 'shortcutForkFailed', 'sessionDeleted', 'sessionDeleteBusy',
      'sessionDeleteFailed', 'createFailed', 'forkRequiresOpen', 'archived', 'stoppedAndArchived',
      'workspaceSessionsArchived', 'workspaceSessionsActive', 'workspaceSessionsArchiveFailed',
    ])
    for (const registration of b.slots.entries('workspace.toast')) {
      expect(registration.locale).toBe('workspace')
      expect(registration.store).toBe(['archived', 'stoppedAndArchived', 'workspaceSessionsArchived'].includes(String(registration.options.key)) ? browser.store : undefined)
    }
    for (const registration of [...b.slots.entries(MENU_ITEM), ...b.slots.entries(ROW_ACTION), ...b.slots.entries('shell.overlay')]) {
      if (registration === rowToastEntry) continue
      expect(registration.store).toBeUndefined()
    }
    // Each share raises its own notices inside its callbacks.
    for (const id of ['pin', 'archive']) {
      expect(faceOf(entry(b.slots, ROW_ACTION, id))).not.toHaveProperty('notify')
    }
  })

  it('marks cold Sessions silently and reports only failed writes', async () => {
    const b = await bench()
    onTestFinished(() => b.ctx.fiber.dispose())
    declare(b.slots, 'sidebar.workspaces', 'shell.overlay')
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    const action = sessionMenuActions(b.ctx)
    const toast = faceOf(entry(b.slots, 'shell.overlay', 'workspace.row-toast')) as RowToastInjected
    const menu = b.ctx.contextMenus.resolve({ kind: 'session', value: { sessionId: sid('cold'), displayTitle: 'Cold' } })
    const readAction = () => menu.source.getSnapshot().find(item => item.id === 'session.read-state/mark')
    expect(readAction()?.disabled).toBe(false)
    b.status.readingReady.set(false)
    expect(readAction()?.disabled).toBe(true)
    menu.dispose()
    b.status.readingReady.set(true)
    for (const unread of [true, false]) {
      b.status.setUnread(sid('cold'), !unread)
      b.status.mark.mockResolvedValueOnce(undefined)
      action.toggleRead(sid('cold'))
      await Promise.resolve()
      expect(b.status.mark).toHaveBeenLastCalledWith(sid('cold'), unread)
      expect(toast.hooks.toast.getSnapshot()).toBeNull()
    }
    b.status.table.set(new Map())
    action.toggleRead(sid('cold'))
    await vi.waitFor(() => { expect(toast.hooks.toast.getSnapshot()).toMatchObject({ kind: 'readingFailed' }) })
    expect(b.status.mark).toHaveBeenLastCalledWith(sid('cold'), true)
    expect(b.retain).not.toHaveBeenCalled()
    expect(b.binding).not.toHaveBeenCalled()
  })

  it.each([true, false])('copies an ID directly without loading its Session (clipboard accepted: %s)', async (accepted) => {
    const b = await bench()
    onTestFinished(() => b.ctx.fiber.dispose())
    declare(b.slots, 'sidebar.workspaces', 'shell.overlay')
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    const action = sessionMenuActions(b.ctx)
    const toast = faceOf(entry(b.slots, 'shell.overlay', 'workspace.row-toast')) as RowToastInjected
    const writeText = vi.fn(async () => {
      if (!accepted) throw new Error('clipboard denied')
    })
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    // This spec has no DOM; give the fallback a document without execCommand so a refused write stays refused.
    vi.stubGlobal('document', {})
    onTestFinished(() => { vi.unstubAllGlobals() })
    await action.copySessionId(sid('cold-session'))
    expect(writeText).toHaveBeenCalledExactlyOnceWith('cold-session')
    expect(toast.hooks.toast.getSnapshot()).toMatchObject({ kind: accepted ? 'sessionIdCopied' : 'sessionIdCopyFailed' })
    expect(b.retain).not.toHaveBeenCalled()
    expect(b.using).not.toHaveBeenCalled()
    expect(b.binding).not.toHaveBeenCalled()
  })

  it('publishes shortcut fork failures through the same latest-notice source as row actions', async () => {
    const b = await bench()
    onTestFinished(() => b.ctx.fiber.dispose())
    declare(b.slots, 'shell.overlay')
    const removeBrowser = b.slots.register({
      name: 'shell.overlay', id: 'test-sidebar-owner',
      children: { 'sidebar.workspaces': { kind: 'single', scope: 'root', inject: SECTION_INJECT } },
    }, SidebarDeclarationOwner)
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    b.setSessions(sessionState([{ ...summary('source', 1), retainedBy: { mainView: 1 } }]))
    const browser = faceOf(b.slots.entries('sidebar.workspaces')[0]!) as WorkspaceBrowserInjected
    const toast = faceOf(entry(b.slots, 'shell.overlay', 'workspace.row-toast')) as RowToastInjected
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => { warning.mockRestore() })
    const invoke = () => {
      const resolution = b.commands.get('session.fork')!.resolve({ region: 'page', modal: null, target: null })
      if (resolution.status !== 'handled') throw new Error('the source must be available')
      resolution.run()
    }

    browser.notifyArchivedNotOpenable()
    expect(toast.hooks.toast.getSnapshot()).toMatchObject({ kind: 'archivedNotOpenable' })
    b.fork.mockRejectedValueOnce(new SessionForkError(
      new RemoteError('session/fork-unavailable', 'no completed turn', { sessionId: sid('source') }), sid('source'),
    ))
    invoke()
    await vi.waitFor(() => {
      expect(toast.hooks.toast.getSnapshot()).toMatchObject({ kind: 'shortcutForkFailed', reason: 'unavailable' })
    })
    expect(b.fork).toHaveBeenCalledExactlyOnceWith({ sessionId: sid('source'), increaseTitle: true, onCreated: expect.any(Function) as (childId: SessionId) => void })
    expect(warning).not.toHaveBeenCalled()
    const unavailable = toast.hooks.toast.getSnapshot()
    b.fork.mockRejectedValueOnce(new Error('connection closed'))
    invoke()
    await vi.waitFor(() => {
      expect(toast.hooks.toast.getSnapshot()).toMatchObject({ kind: 'shortcutForkFailed', reason: 'failed' })
    })
    expect(toast.hooks.toast.getSnapshot()).not.toBe(unavailable)
    expect(warning).toHaveBeenCalledExactlyOnceWith('session fork rejected:', expect.any(Error))
    const failure = toast.hooks.toast.getSnapshot()
    removeBrowser()
    expect(b.slots.entries('sidebar.workspaces')).toEqual([])
    expect(entry(b.slots, 'shell.overlay', 'workspace.row-toast').component).toBe(RowActionToast)
    expect(toast.hooks.toast.getSnapshot()).toBe(failure)
    browser.notifyArchivedNotOpenable()
    expect(toast.hooks.toast.getSnapshot()).toMatchObject({ kind: 'archivedNotOpenable' })
    toast.dismissToast()
    expect(toast.hooks.toast.getSnapshot()).toBeNull()
    expect(browser).not.toHaveProperty('dismissForkError')
  })

  it('derives the pinned and archived Sets from the Workspace snapshot, rebuilt only when it changes', async () => {
    const b = await bench()
    b.setWorkspaces(workspaceState([workspace('alpha', ['one', 'two'])], [sid('two')], [sid('one')]))
    declare(b.slots, 'sidebar.workspaces')
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    const pin = faceOf(entry(b.slots, ROW_ACTION, 'pin')) as PinSessionInjected
    const pinButton = faceOf(entry(b.slots, ROW_ACTION, 'pin')) as PinSessionInjected
    const archive = faceOf(entry(b.slots, ROW_ACTION, 'archive')) as ArchiveSessionInjected
    const pinned = pin.hooks.pinned.getSnapshot()
    const archived = pin.hooks.archived.getSnapshot()
    expect(pinned).toEqual(new Set(['one']))
    expect(archived).toEqual(new Set(['two']))
    // One source per set, shared by every entry and held while the snapshot stands.
    expect(pin.hooks.pinned.getSnapshot()).toBe(pinned)
    expect(pinButton.hooks.pinned.getSnapshot()).toBe(pinned)
    expect(archive.hooks.archived.getSnapshot()).toBe(archived)
    // Subscriptions ride the Workspace Controller's list source.
    const listener = vi.fn()
    const unsubscribe = pin.hooks.pinned.subscribe(listener)
    expect(b.workspacesSubscribe).toHaveBeenCalledWith(listener)
    unsubscribe()

    b.setWorkspaces(workspaceState([workspace('alpha', ['one', 'two'])], [], [sid('one'), sid('two')]))
    expect(pin.hooks.pinned.getSnapshot()).toEqual(new Set(['one', 'two']))
    expect(pin.hooks.pinned.getSnapshot()).not.toBe(pinned)
    expect(archive.hooks.archived.getSnapshot()).toEqual(new Set())
  })

  it('pins through the navigation service, which fronts the Session in its group and the flat list of the browser view', async () => {
    const b = await bench()
    b.setWorkspaces(workspaceState([workspace('alpha', ['one', 'two', 'three'])]))
    b.setSessions(sessionState([summary('one', 3), summary('two', 2), summary('three', 1)]))
    declare(b.slots, 'sidebar.workspaces', 'shell.overlay')
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    const view = viewInstance(b.slots)
    const toast = faceOf(entry(b.slots, 'shell.overlay', 'workspace.row-toast')) as RowToastInjected
    expect(view.getSnapshot().sessionOrderByAccount).toEqual({})

    const pin = faceOf(entry(b.slots, ROW_ACTION, 'pin')) as PinSessionInjected
    pin.pinSession(sid('three'))
    expect(b.pinSession).toHaveBeenCalledWith('three')
    await vi.waitFor(() => {
      expect(view.getSnapshot().sessionOrderByAccount).toEqual({
        alpha: ['three', 'one', 'two'],
        [UNGROUPED_KEY]: [],
        [FLAT_SESSION_ORDER_KEY]: ['three', 'one', 'two'],
      })
    })
    // The saved positions lead without leaving Last updated, and a successful pin raises no notice.
    expect(view.getSnapshot().orderBy).toBe('updated')
    expect(toast.hooks.toast.getSnapshot()).toBeNull()

    // The hover button's face is the same behavior.
    const pinButton = faceOf(entry(b.slots, ROW_ACTION, 'pin')) as PinSessionInjected
    pinButton.pinSession(sid('one'))
    expect(b.pinSession).toHaveBeenLastCalledWith('one')
    await vi.waitFor(() => {
      expect(view.getSnapshot().sessionOrderByAccount.alpha).toEqual(['one', 'three', 'two'])
    })

    // Unpin leaves the saved orders as they are.
    const before = view.getSnapshot().sessionOrderByAccount
    pin.unpinSession(sid('one'))
    expect(b.unpinSession).toHaveBeenCalledWith('one')
    await settled()
    expect(view.getSnapshot().sessionOrderByAccount).toBe(before)
    expect(toast.hooks.toast.getSnapshot()).toBeNull()
  })

  it('raises the pin and unpin failure notices and writes no order', async () => {
    const b = await bench()
    b.setWorkspaces(workspaceState([workspace('alpha', ['one'])]))
    b.setSessions(sessionState([summary('one', 1)]))
    declare(b.slots, 'sidebar.workspaces', 'shell.overlay')
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    const view = viewInstance(b.slots)
    const toast = faceOf(entry(b.slots, 'shell.overlay', 'workspace.row-toast')) as RowToastInjected
    const pin = faceOf(entry(b.slots, ROW_ACTION, 'pin')) as PinSessionInjected

    b.pinSession.mockRejectedValueOnce(new Error('pin wire down'))
    pin.pinSession(sid('one'))
    await vi.waitFor(() => { expect(toast.hooks.toast.getSnapshot()).toEqual({ kind: 'pinFailed', seq: 1 }) })
    b.unpinSession.mockRejectedValueOnce(new Error('unpin wire down'))
    pin.unpinSession(sid('one'))
    await vi.waitFor(() => { expect(toast.hooks.toast.getSnapshot()).toEqual({ kind: 'unpinFailed', seq: 2 }) })
    expect(view.getSnapshot().sessionOrderByAccount).toEqual({})
  })

  it('archives through the navigation service and raises the archived notice; Host rejections are console diagnostics', async () => {
    const b = await bench()
    declare(b.slots, 'sidebar.workspaces', 'shell.overlay')
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    const archiveSession = vi.spyOn(b.ctx.uiWorkspace, 'archiveSession').mockResolvedValue(undefined)
    const unarchiveSession = vi.spyOn(b.ctx.uiWorkspace, 'unarchiveSession').mockResolvedValue(undefined)
    const toast = faceOf(entry(b.slots, 'shell.overlay', 'workspace.row-toast')) as RowToastInjected
    const archive = faceOf(entry(b.slots, ROW_ACTION, 'archive')) as ArchiveSessionInjected

    archive.archiveSession(sid('one'))
    expect(archiveSession).toHaveBeenCalledWith('one')
    await vi.waitFor(() => {
      expect(toast.hooks.toast.getSnapshot()).toEqual({ kind: 'archived', sessionId: 'one', seq: 1 })
    })
    // The menu row's face is the same behavior; a restore raises no notice.
    const archiveRow = faceOf(entry(b.slots, ROW_ACTION, 'archive')) as ArchiveSessionInjected
    archiveRow.unarchiveSession(sid('one'))
    expect(unarchiveSession).toHaveBeenCalledWith('one')
    await settled()
    expect(toast.hooks.toast.getSnapshot()).toEqual({ kind: 'archived', sessionId: 'one', seq: 1 })

    const archiveRejection = new Error('archive exploded')
    const unarchiveRejection = new Error('unarchive exploded')
    archiveSession.mockRejectedValueOnce(archiveRejection)
    unarchiveSession.mockRejectedValueOnce(unarchiveRejection)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      archive.archiveSession(sid('two'))
      await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('session archive rejected:', archiveRejection) })
      archive.unarchiveSession(sid('two'))
      await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('session unarchive rejected:', unarchiveRejection) })
    } finally {
      warn.mockRestore()
    }
    // A rejected archive raises no notice.
    expect(toast.hooks.toast.getSnapshot()).toEqual({ kind: 'archived', sessionId: 'one', seq: 1 })
  })

  it('turns the Host\'s running-work refusal into the stop-and-archive confirmation, which archives with stopActivity', async () => {
    const b = await bench()
    b.setSessions(sessionState([{ ...summary('busy', 3), displayTitle: 'Busy session' }]))
    declare(b.slots, 'sidebar.workspaces', 'shell.overlay')
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    const activity = [{ kind: 'turn' as const }, { kind: 'job' as const, items: [{ id: 'bash-1', label: 'pnpm run build' }] }]
    const refusal = Object.assign(new Error('workspace session archive failed: workspace/session-active: active'), {
      name: 'WorkspaceArchiveError',
      rpcError: new RemoteError('workspace/session-active', 'active', { sessionId: sid('busy'), activity }),
    })
    const archiveSession = vi.spyOn(b.ctx.uiWorkspace, 'archiveSession')
      .mockRejectedValueOnce(refusal)
      .mockResolvedValueOnce(undefined)
    const archive = faceOf(entry(b.slots, ROW_ACTION, 'archive')) as ArchiveSessionInjected
    const confirm = faceOf(entry(b.slots, 'shell.overlay', 'workspace.session-archive')) as SessionArchiveConfirmInjected
    const toast = faceOf(entry(b.slots, 'shell.overlay', 'workspace.row-toast')) as RowToastInjected
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      archive.archiveSession(sid('busy'))
      await vi.waitFor(() => {
        expect(confirm.hooks.archiveRequest.getSnapshot()).toEqual({ sessionId: 'busy', displayTitle: 'Busy session', activity })
      })
      // The refusal is a question, not a diagnostic, and nothing is archived yet.
      expect(warn).not.toHaveBeenCalled()
      expect(toast.hooks.toast.getSnapshot()).toBeNull()
      expect(archiveSession).toHaveBeenCalledWith('busy')

      // Cancelling settles the request; confirming asks the Host to stop the work.
      confirm.settleSessionArchive()
      expect(confirm.hooks.archiveRequest.getSnapshot()).toBeNull()
      await confirm.stopAndArchiveSession(sid('busy'))
      expect(archiveSession).toHaveBeenLastCalledWith('busy', { stopActivity: true })
      expect(toast.hooks.toast.getSnapshot()).toEqual({ kind: 'stoppedAndArchived', sessionId: 'busy', seq: 1 })
    } finally {
      warn.mockRestore()
    }
  })

  it('asks before deleting from the Session menu and reports every outcome as a notice', async () => {
    const b = await bench()
    // An untitled Session's display title falls back to its directory; the confirmation names it as its row does.
    b.setSessions(sessionState([
      { ...summary('doomed', 3), displayTitle: 'project-dir' },
      { ...summary('side', 2), title: ' Side (2) ', displayTitle: 'Side (2)', origin: 'side', parentId: sid('doomed') },
      { ...summary('fresh', 1), blank: true, displayTitle: 'project-dir' },
    ]))
    declare(b.slots, 'sidebar.workspaces', 'shell.overlay')
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    const refusal = (code: 'session/not-found' | 'workspace/session-delete-busy' | 'workspace/session-delete-failed') =>
      Object.assign(new Error(`workspace session delete failed: ${code}: refused`), {
        name: 'WorkspaceSessionDeleteError', rpcError: { code, message: 'refused', details: {} },
      })
    const deleteSession = vi.spyOn(b.ctx.uiWorkspace, 'deleteSession')
      .mockResolvedValueOnce([sid('doomed')])
      .mockRejectedValueOnce(refusal('session/not-found'))
      .mockRejectedValueOnce(refusal('workspace/session-delete-busy'))
      .mockRejectedValueOnce(refusal('workspace/session-delete-failed'))
      .mockRejectedValueOnce(new Error('wire down'))
    const confirm = faceOf(entry(b.slots, 'shell.overlay', 'workspace.session-delete')) as SessionDeleteConfirmInjected
    const toast = faceOf(entry(b.slots, 'shell.overlay', 'workspace.row-toast')) as RowToastInjected
    const menu = b.ctx.contextMenus.resolve({ kind: 'session', value: { sessionId: sid('doomed'), displayTitle: 'Doomed' } })
    menu.select('session.delete/delete')
    expect(confirm.hooks.deleteRequest.getSnapshot()).toEqual({ sessionId: 'doomed', title: '', blank: false, sideConversation: false })
    expect(deleteSession).not.toHaveBeenCalled()
    confirm.settleSessionDelete()
    expect(confirm.hooks.deleteRequest.getSnapshot()).toBeNull()
    // Another plugin's menu asks through the service and raises the same confirmation; a later request replaces it.
    b.ctx.uiWorkspace.requestSessionDelete(sid('fresh'))
    expect(confirm.hooks.deleteRequest.getSnapshot()).toEqual({ sessionId: 'fresh', title: '', blank: true, sideConversation: false })
    b.ctx.uiWorkspace.requestSessionDelete(sid('unlisted'))
    expect(confirm.hooks.deleteRequest.getSnapshot()).toEqual({ sessionId: 'unlisted', title: '', blank: false, sideConversation: false })
    b.ctx.uiWorkspace.requestSessionDelete(sid('doomed'))
    b.ctx.uiWorkspace.requestSessionDelete(sid('side'))
    expect(confirm.hooks.deleteRequest.getSnapshot()).toEqual({ sessionId: 'side', title: 'Side (2)', blank: false, sideConversation: true })
    confirm.settleSessionDelete()
    expect(deleteSession).not.toHaveBeenCalled()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const outcomes = ['sessionDeleted', 'sessionDeleted', 'sessionDeleteBusy', 'sessionDeleteFailed', 'sessionDeleteFailed']
      for (const [index, kind] of outcomes.entries()) {
        confirm.deleteSession(sid('doomed'))
        await settled()
        expect(toast.hooks.toast.getSnapshot()).toEqual({ kind, seq: index + 1 })
      }
      expect(deleteSession).toHaveBeenCalledTimes(outcomes.length)
      expect(deleteSession).toHaveBeenCalledWith('doomed')
      // Only the unexpected failures are diagnostics.
      expect(warn).toHaveBeenCalledTimes(2)
    } finally {
      warn.mockRestore()
      menu.dispose()
    }
  })

  it('the notice share takes the notice down, undoes an archive, and shows the archived rows', async () => {
    const b = await bench()
    declare(b.slots, 'sidebar.workspaces', 'shell.overlay')
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    const unarchiveSession = vi.spyOn(b.ctx.uiWorkspace, 'unarchiveSession').mockResolvedValue(undefined)
    const toast = faceOf(entry(b.slots, 'shell.overlay', 'workspace.row-toast')) as RowToastInjected
    const browser = faceOf(b.slots.entries('sidebar.workspaces')[0]!) as WorkspaceBrowserInjected
    const view = viewInstance(b.slots)

    // The browser raises the not-openable notice into the same entry, and the source notifies.
    expect(toast.hooks.toast.getSnapshot()).toBeNull()
    const noticed = vi.fn()
    const unsubscribe = toast.hooks.toast.subscribe(noticed)
    browser.notifyArchivedNotOpenable()
    expect(toast.hooks.toast.getSnapshot()).toEqual({ kind: 'archivedNotOpenable', seq: 1 })
    expect(noticed).toHaveBeenCalledOnce()
    toast.dismissToast()
    expect(toast.hooks.toast.getSnapshot()).toBeNull()
    unsubscribe()

    expect(view.getSnapshot().archivedFilter).toBe('default')
    const archived = b.slots.entries('workspace.toast').find(row => row.options.key === 'archived')!
    const archiveDisplay = faceOf(archived) as ArchiveToastInjected
    archiveDisplay.filterAction({ kind: 'archived', sessionId: sid('one'), seq: 1 }, b.locale.bind('workspace'), toast.dismissToast).onClick()
    expect(view.getSnapshot().archivedFilter).toBe('show')

    archiveDisplay.display({ kind: 'archived', sessionId: sid('one'), seq: 1 }, b.locale.bind('workspace'), toast.dismissToast).actions![0]!.onClick()
    expect(unarchiveSession).toHaveBeenCalledWith('one')
    // A rejected undo is a console diagnostic.
    const rejection = new Error('unarchive exploded')
    unarchiveSession.mockRejectedValueOnce(rejection)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      archiveDisplay.display({ kind: 'archived', sessionId: sid('two'), seq: 2 }, b.locale.bind('workspace'), toast.dismissToast).actions![0]!.onClick()
      await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('session unarchive rejected:', rejection) })
    } finally {
      warn.mockRestore()
    }
  })

  it('routes fork and rename through their shares, the rename dialog, and the browser face', async () => {
    const b = await bench()
    declare(b.slots, 'sidebar.workspaces', 'shell.overlay')
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    const unarchiveSession = vi.spyOn(b.ctx.uiWorkspace, 'unarchiveSession').mockResolvedValue(undefined)

    // Fork goes through the navigation service, which leaves the child unselected.
    const forkSession = vi.spyOn(b.ctx.uiWorkspace, 'forkSession')
    const fork = sessionMenuActions(b.ctx)
    using source = b.ctx.sessions.retain(sid('session'), { source: 'controllerOperation' })
    await source.ready
    b.retain.mockClear()
    fork.forkSession('session' as never)
    await forkSession.mock.results[0]!.value
    const [request] = b.fork.mock.calls[0]!
    const { onCreated, ...payload } = request
    expect(payload).toEqual({ sessionId: 'session', increaseTitle: true, allowMigration: false })
    expect(onCreated).toBeTypeOf('function')
    expect(b.retain).not.toHaveBeenCalled()
    expect(b.selectPanel).not.toHaveBeenCalled()

    // The rename row raises the request the dialog entry reads; settling clears it.
    const rename = sessionMenuActions(b.ctx)
    const dialog = faceOf(entry(b.slots, 'shell.overlay', 'workspace.session-rename')) as SessionRenameDialogInjected
    expect(dialog.hooks.renameRequest.getSnapshot()).toBeNull()
    const requested = vi.fn()
    const unsubscribeRequest = dialog.hooks.renameRequest.subscribe(requested)
    rename.requestSessionRename('session' as never, 'Old title')
    expect(dialog.hooks.renameRequest.getSnapshot()).toEqual({ sessionId: 'session', currentTitle: 'Old title' })
    expect(requested).toHaveBeenCalled()
    unsubscribeRequest()
    dialog.settleSessionRename()
    expect(dialog.hooks.renameRequest.getSnapshot()).toBeNull()
    // The dialog's rename hop reaches the Session face and rethrows a business error.
    await dialog.renameSession('session' as never, 'renamed session')
    expect(b.using).toHaveBeenCalledWith('session', { source: 'workspaceOperation' }, expect.any(Function))
    expect(b.renameSession).toHaveBeenCalledWith('renamed session')
    b.renameSession.mockResolvedValueOnce({
      ok: false, error: new RemoteError('gateway/internal', 'title write failed', {}),
    } as never)
    await expect(dialog.renameSession('session' as never, 'again')).rejects.toThrow('title write failed')

    // The browser raises the same rename request from a title double-click,
    // restores from its search results, and carries none of the row verbs itself.
    const browser = faceOf(b.slots.entries('sidebar.workspaces')[0]!) as WorkspaceBrowserInjected
    browser.requestSessionRename('session' as never, 'Row title')
    expect(dialog.hooks.renameRequest.getSnapshot()).toEqual({ sessionId: 'session', currentTitle: 'Row title' })
    for (const verb of ['forkSession', 'archiveSession', 'pinSession', 'unpinSession', 'renameSession', 'undoArchive', 'showArchived']) {
      expect(browser).not.toHaveProperty(verb)
    }
    await browser.unarchiveSession('session' as never)
    expect(unarchiveSession).toHaveBeenCalledWith('session')
  })

  it.each(['absent', 'cold', 'loading', 'error', 'closed'] as const)(
    'forks a %s source without opening it locally', async (state) => {
      const b = await bench()
      onTestFinished(() => b.ctx.fiber.dispose())
      declare(b.slots, 'sidebar.workspaces', 'shell.overlay')
      await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
      if (state !== 'absent') {
        const source = b.ctx.sessions.retain(sid('source'), { source: 'controllerOperation' })
        onTestFinished(() => { source.release() })
        await source.ready
        b.history.set({ openState: state === 'closed' ? 'open' : state, subagent: null })
        if (state === 'closed') source.release()
      }
      b.retain.mockClear()
      const fork = sessionMenuActions(b.ctx)
      const toast = faceOf(entry(b.slots, 'shell.overlay', 'workspace.row-toast')) as RowToastInjected

      expect(() => { fork.forkSession(sid('source')) }).not.toThrow()
      await vi.waitFor(() => { expect(b.fork).toHaveBeenCalledOnce() })

      const [request] = b.fork.mock.calls[0]!
      const { onCreated, ...payload } = request
      expect(payload).toEqual({ sessionId: 'source', increaseTitle: true, allowMigration: false })
      expect(onCreated).toBeTypeOf('function')
      expect(toast.hooks.toast.getSnapshot()).toBeNull()
      expect(b.retain).not.toHaveBeenCalled()
      expect(b.selectPanel).not.toHaveBeenCalled()
    },
  )

  it('offers to open a source only after the Host refuses migration and never retries the fork', async () => {
    const b = await bench()
    onTestFinished(() => b.ctx.fiber.dispose())
    declare(b.slots, 'sidebar.workspaces', 'shell.overlay')
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    b.fork.mockRejectedValueOnce(new SessionForkError(
      new RemoteError('session/migration-required', 'migration required', { sessionId: sid('source') }),
      sid('source'),
    ))
    const fork = sessionMenuActions(b.ctx)
    const toast = faceOf(entry(b.slots, 'shell.overlay', 'workspace.row-toast')) as RowToastInjected

    fork.forkSession(sid('source'))
    await vi.waitFor(() => {
      expect(toast.hooks.toast.getSnapshot()).toEqual({ kind: 'forkRequiresOpen', sessionId: 'source', seq: 1 })
    })

    expect(b.fork).toHaveBeenCalledOnce()
    expect(b.retain).not.toHaveBeenCalled()
    expect(b.selectPanel).not.toHaveBeenCalled()
    toast.dismissToast()
    ;(faceOf(b.slots.entries('workspace.toast').find(row => row.options.key === 'forkRequiresOpen')!) as ToastDisplayInjected<'forkRequiresOpen'>)
      .display({ kind: 'forkRequiresOpen', sessionId: sid('source'), seq: 1 }, b.locale.bind('workspace'), toast.dismissToast).actions![0]!.onClick()
    expect(b.retain).toHaveBeenCalledExactlyOnceWith('source', { source: 'mainView', facets: { conversation: true } })
    expect(b.selectPanel).toHaveBeenCalledExactlyOnceWith(null)
    expect(b.fork).toHaveBeenCalledOnce()
  })

  it.each(['before the notice', 'after the notice'] as const)(
    'keeps a fork source archived %s closed when its Toast action requests opening', async (timing) => {
      const b = await bench()
      onTestFinished(() => b.ctx.fiber.dispose())
      b.setSessions(sessionState([summary('source', 1)]))
      if (timing === 'before the notice') b.setWorkspaces(workspaceState([], [sid('source')]))
      declare(b.slots, 'sidebar.workspaces', 'shell.overlay')
      await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
      b.fork.mockRejectedValueOnce(new SessionForkError(
        new RemoteError('session/migration-required', 'migration required', { sessionId: sid('source') }),
        sid('source'),
      ))
      const fork = sessionMenuActions(b.ctx)
      const toast = faceOf(entry(b.slots, 'shell.overlay', 'workspace.row-toast')) as RowToastInjected
      fork.forkSession(sid('source'))
      await vi.waitFor(() => {
        expect(toast.hooks.toast.getSnapshot()).toEqual({ kind: 'forkRequiresOpen', sessionId: 'source', seq: 1 })
      })
      if (timing === 'after the notice') b.setWorkspaces(workspaceState([], [sid('source')]))

      toast.dismissToast()
      ;(faceOf(b.slots.entries('workspace.toast').find(row => row.options.key === 'forkRequiresOpen')!) as ToastDisplayInjected<'forkRequiresOpen'>)
        .display({ kind: 'forkRequiresOpen', sessionId: sid('source'), seq: 1 }, b.locale.bind('workspace'), toast.dismissToast).actions![0]!.onClick()

      expect(toast.hooks.toast.getSnapshot()).toEqual({ kind: 'archivedNotOpenable', seq: 2 })
      expect(b.retain).not.toHaveBeenCalled()
      expect(b.fork).toHaveBeenCalledOnce()
      expect(b.selectPanel).not.toHaveBeenCalled()
    },
  )

  it('forks opened read-only subagent history without selecting its child', async () => {
    const b = await bench()
    onTestFinished(() => b.ctx.fiber.dispose())
    declare(b.slots, 'sidebar.workspaces', 'shell.overlay')
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    using source = b.ctx.sessions.retain(sid('source'), { source: 'controllerOperation' })
    await source.ready
    b.history.set({ openState: 'open', subagent: {
      address: { parentSessionId: sid('parent'), childSessionId: sid('source'), mode: 'one-shot' },
    } })
    b.retain.mockClear()
    const fork = sessionMenuActions(b.ctx)
    const toast = faceOf(entry(b.slots, 'shell.overlay', 'workspace.row-toast')) as RowToastInjected

    fork.forkSession(sid('source'))
    await vi.waitFor(() => { expect(b.fork).toHaveBeenCalledOnce() })

    const [request] = b.fork.mock.calls[0]!
    const { onCreated, ...payload } = request
    expect(payload).toEqual({ sessionId: 'source', increaseTitle: true, allowMigration: false })
    expect(onCreated).toBeTypeOf('function')
    expect(toast.hooks.toast.getSnapshot()).toBeNull()
    expect(b.retain).not.toHaveBeenCalled()
    expect(b.selectPanel).not.toHaveBeenCalled()
  })

  it.each(['ordinary', 'other-remote', 'unwrapped-migration'] as const)('keeps a fork failure silent after rejection (%s)', async (kind) => {
    const b = await bench()
    onTestFinished(() => b.ctx.fiber.dispose())
    declare(b.slots, 'sidebar.workspaces', 'shell.overlay')
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    using source = b.ctx.sessions.retain(sid('source'), { source: 'controllerOperation' })
    await source.ready
    b.retain.mockClear()
    const error = kind === 'ordinary'
      ? new Error('fork failed')
      : kind === 'other-remote'
        ? new SessionForkError(
          new RemoteError('session/fork-unavailable', 'no completed turn', { sessionId: sid('source') }),
          sid('source'),
        )
        : new RemoteError('session/migration-required', 'migration required', { sessionId: sid('source') })
    b.fork.mockRejectedValueOnce(error)
    const forkSession = vi.spyOn(b.ctx.uiWorkspace, 'forkSession')
    const fork = sessionMenuActions(b.ctx)
    const toast = faceOf(entry(b.slots, 'shell.overlay', 'workspace.row-toast')) as RowToastInjected

    fork.forkSession(sid('source'))
    expect(forkSession).toHaveBeenCalledOnce()
    await expect(forkSession.mock.results[0]!.value).rejects.toBe(error)

    expect(toast.hooks.toast.getSnapshot()).toBeNull()
    expect(b.fork).toHaveBeenCalledOnce()
    expect(b.retain).not.toHaveBeenCalled()
    expect(b.selectPanel).not.toHaveBeenCalled()
  })

  it('routes browser actions and picker creation to the services', async () => {
    const b = await bench()
    declare(b.slots, 'sidebar.workspaces', 'conversation.hero.workspace')
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    const startSession = vi.spyOn(b.ctx.uiWorkspace, 'startSession').mockImplementation(() => undefined)

    const browser = faceOf(b.slots.entries('sidebar.workspaces')[0]!) as WorkspaceBrowserInjected
    // The browser share delegates to the shared Session navigation action.
    browser.startSession('ws' as never)
    expect(startSession).toHaveBeenLastCalledWith('ws', undefined)
    browser.startSession()
    expect(startSession).toHaveBeenLastCalledWith(undefined, undefined)
    browser.startSession(undefined, { clearPreviousDraft: false })
    expect(startSession).toHaveBeenLastCalledWith(undefined, { clearPreviousDraft: false })
    browser.open('session' as never)
    expect(b.retain).toHaveBeenCalledWith('session', { source: 'mainView', facets: { conversation: true } })
    const signal = new AbortController().signal
    const request = { query: 'match', archived: 'exclude' } as const
    const frames = browser.searchSessions(request, signal)
    expect(b.searchStream).toHaveBeenCalledExactlyOnceWith(request, signal)
    expect(frames).toBe(b.searchStream.mock.results[0]?.value)
    expect(browser.searchResultLimit).toBe(20)
    // Renaming belongs to the Edit workspace dialog; the browser only adopts directories.
    expect(browser).not.toHaveProperty('renameWorkspace')
    await expect(browser.createWorkspace({ path: '/tmp/browser-project' })).resolves.toMatchObject({
      workspaceId: 'ws-new', path: '/tmp/browser-project',
    })
    expect(b.create).toHaveBeenCalledWith({ path: '/tmp/browser-project' })

    const picker = faceOf(b.slots.entries('conversation.hero.workspace')[0]!) as WorkspacePickerInjected
    await picker.createWorkspace({ path: '/tmp/project' })
    expect(b.create).toHaveBeenLastCalledWith({ path: '/tmp/project' })
  })

  it('declares the browser child slots and reports directory-flow occupancy per surface', async () => {
    const b = await bench()
    declare(b.slots, 'sidebar.workspaces', 'conversation.hero.workspace')
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    // Registration declared the child holes (declaration = render authorization).
    expect(b.slots.spec('sidebar.workspaces.directoryFlow')).toMatchObject({ kind: 'single' })
    expect(b.slots.spec('conversation.hero.workspace.directoryFlow')).toMatchObject({ kind: 'single' })

    const browser = faceOf(b.slots.entries('sidebar.workspaces')[0]!) as WorkspaceBrowserInjected
    const picker = faceOf(b.slots.entries('conversation.hero.workspace')[0]!) as WorkspacePickerInjected
    expect(browser.hooks.directoryFlow.getSnapshot()).toBe(false)
    expect(browser.hooks.hostInfo.getSnapshot()).toMatchObject({ home: undefined })
    expect(picker.hooks.directoryFlow.getSnapshot()).toBe(false)
    // A flow occupant flips exactly its own surface, and the source notifies.
    const notified = vi.fn()
    const unsubscribe = browser.hooks.directoryFlow.subscribe(notified)
    const dispose = b.slots.register({ name: 'sidebar.workspaces.directoryFlow' } as never, () => null)
    expect(browser.hooks.directoryFlow.getSnapshot()).toBe(true)
    expect(picker.hooks.directoryFlow.getSnapshot()).toBe(false)
    await Promise.resolve()
    expect(notified).toHaveBeenCalled()
    dispose()
    expect(browser.hooks.directoryFlow.getSnapshot()).toBe(false)
    unsubscribe()
  })

  it('declares the header\'s action list, counts its entries for the header, and drops an entry with its plugin', async () => {
    const b = await bench()
    declare(b.slots, 'sidebar.workspaces')
    const fiber = b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 }))
    await fiber.await()
    expect(b.slots.spec('sidebar.workspaces.header.action')).toEqual({ kind: 'list', scope: 'root' })
    const browser = faceOf(b.slots.entries('sidebar.workspaces')[0]!) as WorkspaceBrowserInjected
    const count = browser.hooks.headerActionCount
    expect(count.getSnapshot()).toBe(0)
    const notified = vi.fn()
    const unsubscribe = count.subscribe(notified)

    // An action registered from a plugin of its own, as a feature package registers one.
    const occupant = b.ctx.plugin({
      inject: ['slots'],
      apply: (ctx: Context) => {
        ctx.slots.inject('sidebar.workspaces.header.action', () => ctx.slots.register(
          { name: 'sidebar.workspaces.header.action', id: 'probe' }, () => null,
        ))
      },
    })
    await occupant.await()
    expect(b.slots.entries('sidebar.workspaces.header.action').map(row => row.options.id)).toEqual(['probe'])
    expect(count.getSnapshot()).toBe(1)
    await Promise.resolve()
    expect(notified).toHaveBeenCalled()

    // Unloading the plugin withdraws its action, and the header hears of it.
    notified.mockClear()
    await occupant.dispose()
    expect(b.slots.entries('sidebar.workspaces.header.action')).toEqual([])
    expect(count.getSnapshot()).toBe(0)
    await Promise.resolve()
    expect(notified).toHaveBeenCalled()
    unsubscribe()

    // The list goes with the browser that declares it.
    await fiber.dispose()
    expect(b.slots.spec('sidebar.workspaces.header.action')).toBeUndefined()
  })

  it('registers the reusable picker Factory and its own directory-flow hole without an outside declaration', async () => {
    const b = await bench()
    const fiber = b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 }))
    await fiber.await()
    expect(b.slots.snapshot('factory:workspace.picker')).toMatchObject([{
      type: 'factory',
      name: 'workspace.picker',
      scope: 'root',
      children: [{ type: 'slot', name: 'workspace.picker.directoryFlow', kind: 'single', scope: 'root', occupants: [] }],
    }])
    expect(b.slots.spec('workspace.picker.directoryFlow')).toEqual({ kind: 'single', scope: 'root' })
    // The hole is independent of the hero and sidebar declarations, which stay absent here.
    expect(b.slots.spec('conversation.hero.workspace.directoryFlow')).toBeUndefined()
    expect(b.slots.spec('sidebar.workspaces.directoryFlow')).toBeUndefined()
    // Registry-contribution disposal proof: the definition and its hole leave with the fiber.
    await fiber.dispose()
    expect(b.slots.snapshot('factory:workspace.picker')).toEqual([])
    expect(b.slots.spec('workspace.picker.directoryFlow')).toBeUndefined()
  })

  it('unregisters every entry on teardown', async () => {
    const b = await bench()
    declare(b.slots, 'sidebar.workspaces', 'conversation.hero.workspace', 'conversation.empty.workspace', 'shell.overlay')
    const fiber = b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 }))
    await fiber.await()
    expect(b.slots.entries(MENU_ITEM)).toHaveLength(0)
    expect(b.slots.entries(ROW_ACTION)).toHaveLength(2)
    expect(b.slots.entries('shell.overlay')).toHaveLength(5)
    await fiber.dispose()
    expect(b.slots.entries('sidebar.workspaces')).toHaveLength(0)
    expect(b.slots.entries('conversation.hero.workspace')).toHaveLength(0)
    expect(b.slots.spec('workspace.dialogs.directoryFlow')).toBeUndefined()
    // The row lists collapse with the browser declaration; the overlay list
    // (declared by the shell) keeps no ui-workspace entry behind.
    expect(b.slots.spec(MENU_ITEM)).toBeUndefined()
    expect(b.slots.entries(MENU_ITEM)).toHaveLength(0)
    expect(b.slots.entries(ROW_ACTION)).toHaveLength(0)
    expect(b.slots.entries('shell.overlay')).toHaveLength(0)
    expect(b.slots.entries('workspace.toast')).toHaveLength(0)
    expect(b.slots.snapshot('factory:workspace.toast.content')).toEqual([])
    expect(b.slots.snapshot('factory:workspace.picker')).toEqual([])
  })
})

it('keeps one archive notice for queued cleanup and replaces it on failure', async () => {
  const b = await bench()
  declare(b.slots, 'sidebar.workspaces', 'shell.overlay')
  await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
  vi.spyOn(b.ctx.uiWorkspace, 'archiveSession').mockResolvedValue(undefined)
  const toast = faceOf(entry(b.slots, 'shell.overlay', 'workspace.row-toast')) as RowToastInjected
  const archive = faceOf(entry(b.slots, ROW_ACTION, 'archive')) as ArchiveSessionInjected
  b.ctx.on('workspace/archive-notice', async (_id, next) => {
    await next()
    return { text: '已归档，工作树将被清理', tone: 'success' }
  })
  archive.archiveSession(sid('one'))
  await vi.waitFor(() => { expect(toast.hooks.toast.getSnapshot()).toMatchObject({ kind: 'archived', message: '已归档，工作树将被清理', seq: 1 }) })
  b.setWorkspaces(workspaceState([], [sid('one')]))
  b.ctx.emit('workspace/archive-followup-failed', sid('one'), '已归档，工作树清理失败')
  expect(toast.hooks.toast.getSnapshot()).toMatchObject({ kind: 'archived', message: '已归档，工作树清理失败', tone: 'warning', seq: 2 })
  b.setWorkspaces(workspaceState([]))
  b.ctx.emit('workspace/archive-followup-failed', sid('one'), 'late failure')
  expect(toast.hooks.toast.getSnapshot()?.seq).toBe(2)
})

it('returns to the ordinary archive notice when a queued cleanup settles without acting', async () => {
  const b = await bench()
  declare(b.slots, 'sidebar.workspaces', 'shell.overlay')
  await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
  vi.spyOn(b.ctx.uiWorkspace, 'archiveSession').mockResolvedValue(undefined)
  const toast = faceOf(entry(b.slots, 'shell.overlay', 'workspace.row-toast')) as RowToastInjected
  const archive = faceOf(entry(b.slots, ROW_ACTION, 'archive')) as ArchiveSessionInjected
  b.ctx.on('workspace/archive-notice', async (_id, next) => {
    await next()
    return { text: '已归档，工作树将被清理', tone: 'success' }
  })
  archive.archiveSession(sid('one'))
  await vi.waitFor(() => { expect(toast.hooks.toast.getSnapshot()).toMatchObject({ kind: 'archived', message: '已归档，工作树将被清理', seq: 1 }) })
  b.setWorkspaces(workspaceState([], [sid('one')]))
  b.ctx.emit('workspace/archive-followup-settled', sid('one'))
  const settled = toast.hooks.toast.getSnapshot()
  expect(settled).toMatchObject({ kind: 'archived', seq: 2 })
  expect(settled).not.toHaveProperty('message')
  b.setWorkspaces(workspaceState([]))
  b.ctx.emit('workspace/archive-followup-settled', sid('one'))
  expect(toast.hooks.toast.getSnapshot()?.seq).toBe(2)
})

it('falls back to the ordinary notice when a follow-up notice provider fails', async () => {
  const b = await bench()
  declare(b.slots, 'sidebar.workspaces', 'shell.overlay')
  await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
  vi.spyOn(b.ctx.uiWorkspace, 'archiveSession').mockResolvedValue(undefined)
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const failure = new Error('notice unavailable')
  b.ctx.on('workspace/archive-notice', () => { throw failure })
  const toast = faceOf(entry(b.slots, 'shell.overlay', 'workspace.row-toast')) as RowToastInjected
  const archive = faceOf(entry(b.slots, ROW_ACTION, 'archive')) as ArchiveSessionInjected
  archive.archiveSession(sid('one'))
  await vi.waitFor(() => { expect(toast.hooks.toast.getSnapshot()).toEqual({ kind: 'archived', sessionId: 'one', seq: 1 }) })
  expect(warning).toHaveBeenCalledWith('session archive notice unavailable:', failure)
  warning.mockRestore()
})

it('captures Workspace menu requests, rechecks mutable access, and withdraws registrations on unload', async () => {
  const b = await bench()
  b.setWorkspaces(workspaceState([workspace('alpha', [])]))
  declare(b.slots, 'sidebar.workspaces', 'shell.overlay')
  const fiber = b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 }))
  await fiber.await()
  const browser = faceOf(b.slots.entries('sidebar.workspaces')[0]!) as WorkspaceBrowserInjected
  const dialog = faceOf(entry(b.slots, 'shell.overlay', 'workspace.edit-project')) as EditProjectDialogInjected
  const target = { kind: 'workspace' as const, value: { workspaceId: 'alpha' as WorkspaceId, path: '/projects/alpha', displayTitle: 'Alpha' } }
  const menu = b.ctx.contextMenus.resolve(target)
  await menu.ready
  expect(menu.source.getSnapshot().map(item => item.id))
    .toEqual(['workspace.edit/edit', 'workspace.archiveAllSessions/archiveAllSessions', 'workspace.delete/delete'])
  expect(menu.source.getSnapshot()[0]).toMatchObject({ label: '编辑工作区…', icon: { key: 'workspace.rename' } })
  // Edit workspace asks the plugin's dialog entry; the browser's own request stays for deletion.
  menu.select('workspace.edit/edit')
  expect(dialog.hooks.editProjectRequest.getSnapshot()).toBe('alpha')
  expect(browser.hooks.workspaceActionRequest.getSnapshot()).toBeNull()
  dialog.settleEditProject()
  expect(dialog.hooks.editProjectRequest.getSnapshot()).toBeNull()
  const editDenied = b.ctx.contextMenus.resolve(target)
  await editDenied.ready
  b.accessSource.mockReturnValueOnce(createSnapshotStore(false))
  editDenied.select('workspace.edit/edit')
  expect(dialog.hooks.editProjectRequest.getSnapshot()).toBeNull()
  const removed = b.ctx.contextMenus.resolve(target)
  await removed.ready
  b.setWorkspaces(workspaceState([]))
  removed.select('workspace.delete/delete')
  expect(browser.hooks.workspaceActionRequest.getSnapshot()).toBeNull()
  b.setWorkspaces(workspaceState([workspace('alpha', [])]))
  const denied = b.ctx.contextMenus.resolve(target)
  await denied.ready
  b.accessSource.mockReturnValueOnce(createSnapshotStore(false))
  denied.select('workspace.delete/delete')
  expect(browser.hooks.workspaceActionRequest.getSnapshot()).toBeNull()
  const deletion = b.ctx.contextMenus.resolve(target)
  await deletion.ready
  deletion.select('workspace.delete/delete')
  expect(browser.hooks.workspaceActionRequest.getSnapshot()).toStrictEqual({ action: 'delete', workspaceId: 'alpha', displayTitle: 'Alpha' })
  // Without the rename grant the menu offers no Edit workspace.
  b.accessSource.mockImplementation((_kind, _id, action) => createSnapshotStore(action !== 'workspace/rename'))
  const withoutEdit = b.ctx.contextMenus.resolve(target)
  await withoutEdit.ready
  expect(withoutEdit.source.getSnapshot().map(item => item.id))
    .toEqual(['workspace.archiveAllSessions/archiveAllSessions', 'workspace.delete/delete'])
  b.accessSource.mockImplementation(() => ALLOWED)
  const pending = b.ctx.contextMenus.resolve(target)
  await pending.ready
  await fiber.dispose()
  expect(pending.source.getSnapshot()).toEqual([])
})

it('archives a Workspace\'s Sessions from its menu and reports the outcome', async () => {
  const b = await bench()
  b.setWorkspaces(workspaceState([workspace('alpha', ['one', 'two']), workspace('beta', ['old'])], [sid('old')]))
  declare(b.slots, 'sidebar.workspaces', 'shell.overlay')
  await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
  const toast = faceOf(entry(b.slots, 'shell.overlay', 'workspace.row-toast')) as RowToastInjected
  const archiveAll = vi.spyOn(b.ctx.uiWorkspace, 'archiveAllSessions').mockResolvedValue([sid('one'), sid('two')])
  const target = (id: string) => ({ kind: 'workspace' as const, value: { workspaceId: id as WorkspaceId, path: `/projects/${id}`, displayTitle: id } })
  const itemOf = async (id: string) => {
    const menu = b.ctx.contextMenus.resolve(target(id))
    await menu.ready
    return { menu, item: menu.source.getSnapshot().find(entry => entry.id === 'workspace.archiveAllSessions/archiveAllSessions') }
  }

  // A Workspace whose members are all archived offers the action disabled.
  expect((await itemOf('beta')).item).toMatchObject({ label: '归档所有会话', disabled: true })
  const alpha = await itemOf('alpha')
  expect(alpha.item).toMatchObject({ disabled: false })
  const announced = vi.fn()
  b.ctx.on('workspace/sessions-archived', announced)
  alpha.menu.select('workspace.archiveAllSessions/archiveAllSessions')
  expect(archiveAll).toHaveBeenCalledWith('alpha')
  await vi.waitFor(() => { expect(toast.hooks.toast.getSnapshot()).toMatchObject({ kind: 'workspaceSessionsArchived', count: 2 }) })
  expect(announced).toHaveBeenCalledWith([sid('one'), sid('two')])
  // Nothing archived announces nothing.
  archiveAll.mockResolvedValueOnce([])
  ;(await itemOf('alpha')).menu.select('workspace.archiveAllSessions/archiveAllSessions')
  await vi.waitFor(() => { expect(toast.hooks.toast.getSnapshot()).toMatchObject({ kind: 'workspaceSessionsArchived', count: 0 }) })
  expect(announced).toHaveBeenCalledTimes(1)

  const refusal = Object.assign(new Error('workspace session archive failed: workspace/sessions-active'), {
    name: 'WorkspaceArchiveError',
    rpcError: new RemoteError('workspace/sessions-active', 'active', {
      workspaceId: 'alpha' as WorkspaceId, sessions: [{ sessionId: sid('one'), activity: [] }, { sessionId: sid('two'), activity: [] }],
    }),
  })
  archiveAll.mockRejectedValueOnce(refusal)
  ;(await itemOf('alpha')).menu.select('workspace.archiveAllSessions/archiveAllSessions')
  await vi.waitFor(() => { expect(toast.hooks.toast.getSnapshot()).toMatchObject({ kind: 'workspaceSessionsActive', count: 2 }) })

  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const failure = new Error('carrier lost')
  archiveAll.mockRejectedValueOnce(failure)
  ;(await itemOf('alpha')).menu.select('workspace.archiveAllSessions/archiveAllSessions')
  await vi.waitFor(() => { expect(toast.hooks.toast.getSnapshot()).toMatchObject({ kind: 'workspaceSessionsArchiveFailed' }) })
  expect(warning).toHaveBeenCalledWith('workspace sessions archive rejected:', failure)
  const otherArchiveError = Object.assign(new Error('missing'), {
    name: 'WorkspaceArchiveError', rpcError: new RemoteError('workspace/not-found', 'gone', { workspaceId: 'alpha' as WorkspaceId }),
  })
  archiveAll.mockRejectedValueOnce(otherArchiveError)
  ;(await itemOf('alpha')).menu.select('workspace.archiveAllSessions/archiveAllSessions')
  await vi.waitFor(() => { expect(warning).toHaveBeenCalledWith('workspace sessions archive rejected:', otherArchiveError) })
  warning.mockRestore()

  // Without the endpoint grant the action is absent.
  b.accessSource.mockImplementation((_kind, _id, action) => createSnapshotStore(action !== 'workspace/archiveAllSessions'))
  expect((await itemOf('alpha')).item).toBeUndefined()
})

describe('Edit workspace wiring', () => {
  /** The applied plugin over every hole its Workspace surfaces register into. */
  async function applied() {
    const b = await bench()
    onTestFinished(() => b.ctx.fiber.dispose())
    declare(b.slots, 'sidebar.workspaces', 'conversation.hero.workspace', 'shell.overlay')
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ recentViewLimit: 10 })).await()
    // Startup restoration finds an empty installation and opens nothing.
    await settled()
    return {
      ...b,
      browser: faceOf(b.slots.entries('sidebar.workspaces')[0]!) as WorkspaceBrowserInjected,
      picker: faceOf(b.slots.entries('conversation.hero.workspace')[0]!) as WorkspacePickerInjected,
      dialog: faceOf(entry(b.slots, 'shell.overlay', 'workspace.edit-project')) as EditProjectDialogInjected,
    }
  }

  /** Show a blank Session of Workspace `alpha` on the New Session page. */
  function showBlank(b: Awaited<ReturnType<typeof applied>>, blank: Partial<SessionSummary>): void {
    b.setSessions(sessionState([{ ...summary('blank', 1), blank: true, ...blank }]))
    b.ctx.uiWorkspace.openSession(sid('blank'))
    b.createSession.mockClear()
  }

  /** Let the Host answer a folder change the way the Controller does: the environment list holds the new folders at once. */
  function answerFolders(b: Awaited<ReturnType<typeof applied>>): void {
    b.updateEnvironment.mockImplementationOnce(async (environmentId, resources) => {
      const changed = environment(environmentId, resources.map(resource => resource.path))
      b.setEnvironments([changed])
      return changed
    })
  }

  it('answers one request at a time, from other plugins through the navigation service', async () => {
    const b = await applied()
    b.setWorkspaces(workspaceState([workspace('alpha', []), workspace('beta', [])]))
    const request = b.dialog.hooks.editProjectRequest
    expect(request.getSnapshot()).toBeNull()
    const asked = vi.fn()
    const unsubscribe = request.subscribe(asked)

    b.ctx.uiWorkspace.editProject('alpha' as WorkspaceId)
    expect(request.getSnapshot()).toBe('alpha')
    expect(b.accessSource).toHaveBeenLastCalledWith('workspace', 'alpha', 'workspace/rename')
    expect(asked).toHaveBeenCalledOnce()
    unsubscribe()
    // A later request replaces the open one.
    b.ctx.uiWorkspace.editProject('beta' as WorkspaceId)
    expect(request.getSnapshot()).toBe('beta')
    b.dialog.settleEditProject()
    expect(request.getSnapshot()).toBeNull()

    // Without the rename grant the request opens nothing.
    b.accessSource.mockReturnValueOnce(createSnapshotStore(false))
    b.ctx.uiWorkspace.editProject('alpha' as WorkspaceId)
    expect(request.getSnapshot()).toBeNull()
  })

  it('hands the dialog the Controller environments, the Host facts, and its own directory-flow occupancy', async () => {
    const b = await applied()
    b.setEnvironments([environment('env-alpha', ['/projects/alpha'])])
    expect(b.dialog.hooks.environments.getSnapshot()).toEqual([environment('env-alpha', ['/projects/alpha'])])
    expect(b.dialog.hooks.hostInfo.getSnapshot()).toMatchObject({ home: undefined })
    // Add folder is offered only while a picker package fills the dialog's own hole.
    expect(b.dialog.hooks.directoryFlow.getSnapshot()).toBe(false)
    const dispose = b.slots.register({ name: 'workspace.dialogs.directoryFlow' } as never, () => null)
    expect(b.dialog.hooks.directoryFlow.getSnapshot()).toBe(true)
    expect(b.browser.hooks.directoryFlow.getSnapshot()).toBe(false)
    expect(b.picker.hooks.directoryFlow.getSnapshot()).toBe(false)
    dispose()
    expect(b.dialog.hooks.directoryFlow.getSnapshot()).toBe(false)
  })

  it('hands the dialog the folders the Controller holds unavailable, and forwards its checks to the Controller', async () => {
    const b = await applied()
    const gone = new Set(['/projects/gone'])
    b.setUnavailable(gone)
    expect(b.dialog.hooks.unavailableDirectories.getSnapshot()).toBe(gone)
    b.dialog.checkFolders(dirs('/projects/alpha', '/projects/gone'))
    expect(b.checkResources).toHaveBeenCalledExactlyOnceWith(dirs('/projects/alpha', '/projects/gone'))
  })

  it('forwards the dialog\'s installation-directory question and the person\'s acceptance to the Controller', async () => {
    const b = await applied()
    b.setWorkspaces(workspaceState([workspace('alpha', [])]))
    b.setEnvironments([environment('env-alpha', ['/projects/alpha'])])
    answerFolders(b)
    await expect(b.dialog.insideInstallationDirectory('/installed/data')).resolves.toBe(true)
    expect(b.insideInstallationDirectory).toHaveBeenCalledExactlyOnceWith('/installed/data')
    const resources = dirs('/projects/alpha', '/installed/data')
    await b.dialog.saveProject(workspace('alpha', []), { resources, acceptInstallationDirectory: true })
    expect(b.updateEnvironment.mock.calls).toStrictEqual([['env-alpha', resources, { acceptInstallationDirectory: true }]])
  })

  it('saves a Workspace name alone without writing its environment or touching the New Session page', async () => {
    const b = await applied()
    b.setWorkspaces(workspaceState([workspace('alpha', ['blank'])]))
    showBlank(b, { cwd: '/elsewhere' })
    await b.dialog.saveProject(workspace('alpha', ['blank']), { title: 'Renamed' })
    expect(b.rename).toHaveBeenCalledExactlyOnceWith('alpha', 'Renamed')
    expect(b.updateEnvironment).not.toHaveBeenCalled()
    await settled()
    expect(b.createSession).not.toHaveBeenCalled()
  })

  it('saves the folders to the Workspace\'s environment after the name', async () => {
    const b = await applied()
    b.setWorkspaces(workspaceState([workspace('alpha', [])]))
    b.setEnvironments([environment('env-alpha', ['/projects/alpha'])])
    answerFolders(b)
    await b.dialog.saveProject(workspace('alpha', []), { title: 'Renamed', resources: dirs('/projects/alpha', '/srv/shared') })
    expect(b.rename).toHaveBeenCalledExactlyOnceWith('alpha', 'Renamed')
    expect(b.updateEnvironment.mock.calls).toStrictEqual([['env-alpha', dirs('/projects/alpha', '/srv/shared')]])
    expect(b.rename.mock.invocationCallOrder[0]).toBeLessThan(b.updateEnvironment.mock.invocationCallOrder[0]!)
    // The main folder stayed, so the page that shows no blank Session of the Workspace is left alone.
    await settled()
    expect(b.createSession).not.toHaveBeenCalled()
  })

  it('moves the New Session page to a blank Session in the new main folder, before the Workspace row follows', async () => {
    const b = await applied()
    b.setWorkspaces(workspaceState([workspace('alpha', ['blank'])]))
    b.setEnvironments([environment('env-alpha', ['/projects/alpha', '/srv/shared'])])
    showBlank(b, { cwd: '/projects/alpha', projectionValues: { agentPreset: 'reviewer' } })
    answerFolders(b)
    await b.dialog.saveProject(workspace('alpha', ['blank']), { resources: dirs('/srv/shared', '/projects/alpha') })
    expect(b.rename).not.toHaveBeenCalled()
    // The Workspace row still carries the previous main folder: the blank created there is not named for reuse.
    await vi.waitFor(() => {
      expect(b.createSession).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'alpha', agentPreset: 'reviewer' })
    })
  })

  it('keeps the New Session page when the folder change leaves the main folder where it was', async () => {
    const b = await applied()
    b.setWorkspaces(workspaceState([workspace('alpha', ['blank'])]))
    b.setEnvironments([environment('env-alpha', ['/projects/alpha'])])
    showBlank(b, { cwd: '/projects/alpha' })
    answerFolders(b)
    await b.dialog.saveProject(workspace('alpha', ['blank']), { resources: dirs('/projects/alpha', '/srv/shared') })
    await settled()
    expect(b.createSession).not.toHaveBeenCalled()
  })

  it('leaves the folders alone when the rename is refused', async () => {
    const b = await applied()
    b.setWorkspaces(workspaceState([workspace('alpha', [])]))
    b.rename.mockRejectedValueOnce(new Error('name taken'))
    await expect(b.dialog.saveProject(workspace('alpha', []), { title: 'Beta', resources: dirs('/srv/shared') }))
      .rejects.toThrow('name taken')
    expect(b.updateEnvironment).not.toHaveBeenCalled()
  })

  it('keeps the New Session page when the folder change is refused', async () => {
    const b = await applied()
    b.setWorkspaces(workspaceState([workspace('alpha', ['blank'])]))
    showBlank(b, { cwd: '/elsewhere' })
    b.updateEnvironment.mockRejectedValueOnce(new Error('not a directory'))
    await expect(b.dialog.saveProject(workspace('alpha', ['blank']), { resources: dirs('/missing') })).rejects.toThrow('not a directory')
    await settled()
    expect(b.createSession).not.toHaveBeenCalled()
  })
})
