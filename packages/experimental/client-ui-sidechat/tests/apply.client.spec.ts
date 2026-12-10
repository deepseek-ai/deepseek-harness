/** Plugin removal releases every contribution and the `sidechat` Remote, and the `/side` command and row menu run the control. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ResourceProvider } from '@deepseek-ai/dsh-client-resources/client'
import type { ShortcutCatalogEntry, ShortcutCommand } from '@deepseek-ai/dsh-client-shortcuts/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import type { CommandContribution } from '@deepseek-ai/dsh-client-ui-commands/client'
import type { MenuContribution } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import { IconQueueOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionActivitySource } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SidebarRightGuideEntry, SidebarRightTarget, TabId } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { SIDECHAT_SHORTCUT_ID, SidechatGuideArtwork, type SidechatGuideInjected } from '../src/client/guide.tsx'
import { inject, mountSidechat } from '../src/client/mount.ts'
import { sidechatAddress } from '../src/client/resource.ts'
import type { SidechatInsertInjected, SidechatNoticeInjected } from '../src/client/views.tsx'
import type { SidechatMenuTarget, SidechatSectionInjected } from '../src/client/section.tsx'

const contribution: TypertRemoteContribution = { package: '@deepseek-ai/dsh-client-ui-sidechat', descriptors: [] }

/** The Remote double, accepting the generated `sidechat` contribution as the Client Remote service would. */
class MountingRemote extends TestRemote {
  readonly mounted = vi.fn()
  readonly unmounted = vi.fn(async () => {})

  override $mount(value?: TypertRemoteContribution): Promise<() => Promise<void>> {
    this.mounted(value)
    return Promise.resolve(this.unmounted)
  }
}

it('mounts the Remote, registers contributions through effects, and removes all of them at disposal', async () => {
  expect(inject).toEqual(expect.arrayContaining(['remote', 'shortcuts', 'commandUi', 'workspaces', 'uiWorkspace', 'remoteAccess']))
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const fork = vi.fn(() => Promise.resolve({ ok: false as const, error: new RemoteError('gateway/internal', 'offline', {}) }))
  const renameRpc = vi.fn(() => Promise.resolve({ ok: true as const, value: { title: 'Renamed', seq: 1 } }))
  const remote = new MountingRemote(ctx, { sidechat: { fork }, session: { rename: renameRpc } })
  const records = new Map<string, {
    select?: (owner: { sessionId: SessionId | undefined }) => unknown
    inject?: (id: SessionId) => object
    label?: () => string
  }>()
  ctx.provide('slots', {
    inject: (_name: string, register: () => () => void) => ctx.effect(register),
    register: (options: {
      name: string
      select?: (owner: { sessionId: SessionId | undefined }) => unknown
      inject?: (id: SessionId) => object
      label?: () => string
    }) => {
      records.set(options.name, options)
      return () => { records.delete(options.name) }
    },
  } as never)
  const unregisterLocale = vi.fn()
  ctx.provide('locale', {
    register: () => unregisterLocale,
    bind: () => (key: string) => key,
    getSnapshot: () => ({ active: 'en', locales: [], revision: 0 }),
    subscribe: () => () => {},
  } as never)
  let provider: ResourceProvider<'sidechat'> | undefined
  const unregisterResource = vi.fn()
  ctx.provide('resources', { register: (value: ResourceProvider<'sidechat'>) => { provider = value; return unregisterResource } } as never)
  const release = vi.fn()
  // One Session held in the main view before the plugin loaded, one only listed, and one held but refusing the read.
  const byId = {
    held: { id: 'held', retainedBy: { mainView: 1 } },
    listed: { id: 'listed', retainedBy: {} },
    failing: { id: 'failing', retainedBy: { sidechat: 1 } },
    main: { id: 'main', retainedBy: {} },
    child: { id: 'child', origin: 'side', parentId: 'main', retainedBy: {} },
  }
  const list = createSnapshotStore({
    ids: Object.keys(byId),
    byId,
    projectionsBySession: {
      main: { state: 'ready', error: null, values: { sideConversations: ['child' as SessionId] } },
    },
  })
  const refreshProjections = vi.fn((id: string) => id === 'failing' ? Promise.reject(new Error('offline')) : Promise.resolve())
  const binding = { sessionId: 'child' as SessionId, ctx }
  const mainBinding = { sessionId: 'main' as SessionId, ctx }
  ctx.provide('sessions', {
    retain: vi.fn(() => ({ release, binding })),
    binding: vi.fn((id: SessionId) => (id === 'main' ? mainBinding : undefined)),
    list,
    refreshProjections,
  } as never)
  const workspaceList = createSnapshotStore<{ archivedSessionIds: readonly SessionId[] }>({ archivedSessionIds: [] })
  ctx.provide('workspaces', { list: workspaceList } as never)
  const archiveSession = vi.fn(() => Promise.resolve())
  const unarchiveSession = vi.fn(() => Promise.resolve())
  ctx.provide('uiWorkspace', { archiveSession, unarchiveSession } as never)
  const allowed = createSnapshotStore(true)
  ctx.provide('remoteAccess', { source: () => allowed } as never)
  const setInheritedHistoryFolded = vi.fn()
  const conversationOf = vi.fn(() => ({ setInheritedHistoryFolded }))
  ctx.provide('uiConversation', { binding: conversationOf } as never)
  const insertQuote = vi.fn(() => true)
  ctx.provide('conversation', {
    input: {
      for: () => ({ insertQuote }),
    },
  } as never)
  let definition: {
    title: () => string
    canOpen: (address: string) => boolean
    guide?: readonly SidebarRightGuideEntry[]
  } | undefined
  const unregisterTabs = vi.fn()
  ctx.provide('sidebarRightTabs', { register: (value: typeof definition) => { definition = value; return unregisterTabs } } as never)
  const openResource = vi.fn()
  const openResourceIn = vi.fn()
  const closeIn = vi.fn()
  const commandTarget = vi.fn<() => SidebarRightTarget | undefined>(() => undefined)
  const openTabs = createSnapshotStore([
    { sessionId: 'main' as SessionId, tabId: 'tab-child', kind: 'sidechat', contentId: sidechatAddress('child' as SessionId) },
    { sessionId: 'main' as SessionId, tabId: 'tab-file', kind: 'file', contentId: 'dsh-resource://file/session/main/a.ts' },
  ])
  ctx.provide('sidebarRight', {
    mounted: { getSnapshot: () => 'main', subscribe: () => () => {} },
    openTabs,
    closeIn,
    openResourceIn,
    openResource,
    commandTarget,
    isTargetCurrent: () => true,
    isFullscreen: () => false,
    exitFullscreen: vi.fn(),
    tabsIn: () => [{ id: 'tab-guide' as TabId, kind: 'guide' }],
  } as never)
  const catalog = createSnapshotStore<readonly ShortcutCatalogEntry[]>([])
  let registeredShortcut: ShortcutCommand | undefined
  const unregisterShortcut = vi.fn()
  ctx.provide('shortcuts', {
    catalog,
    register: (entry: ShortcutCommand) => {
      registeredShortcut = entry
      return unregisterShortcut
    },
  } as never)
  const statusStore = createSnapshotStore<SessionStatusSnapshot>(new Map())
  ctx.provide('uiSession', { sessionStatus: statusStore } as never)
  ctx.provide('uiSession.sessionStatus', statusStore as never)
  let activitySource: SessionActivitySource | undefined
  const unregisterActivitySource = vi.fn()
  ctx.provide('sessionActivities', {
    registerSource: (source: SessionActivitySource) => {
      activitySource = source
      return unregisterActivitySource
    },
  } as never)
  const opener = { getSnapshot: () => null, subscribe: () => () => {} }
  const menus = new Map<string, MenuContribution<'sidechat'>>()
  ctx.provide('contextMenus', {
    opener,
    register: (entry: MenuContribution<'sidechat'>) => {
      menus.set(entry.id, entry)
      return () => { menus.delete(entry.id) }
    },
  } as never)
  let command: CommandContribution | undefined
  const unregisterCommand = vi.fn()
  ctx.provide('commandUi', { register: (value: CommandContribution) => { command = value; return unregisterCommand } } as never)
  vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const clip = vi.spyOn(primitives, 'writeClipboard').mockResolvedValue(true)
  onTestFinished(() => { clip.mockRestore() })

  const fiber = ctx.plugin({ inject: [...inject], apply: (child: Context) => mountSidechat(child, contribution) })
  await fiber.await()
  expect(remote.mounted).toHaveBeenCalledExactlyOnceWith(contribution)
  expect(refreshProjections.mock.calls.map(([id]) => id)).toEqual(['held', 'failing'])
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('reading the projections of "failing" failed: Error: offline')) })

  expect(definition!.title()).toBe('title')
  expect(definition!.canOpen(sidechatAddress('child' as SessionId))).toBe(true)
  expect(definition!.canOpen('https://example.test')).toBe(false)
  expect(definition!.guide).toHaveLength(1)
  expect(definition!.guide![0]!.id).toBe('new')
  expect(definition!.guide![0]!.commandId).toBe(SIDECHAT_SHORTCUT_ID)
  expect(definition!.guide![0]!.order).toBe(40)
  expect(definition!.guide![0]!.title()).toBe('title')
  expect(definition!.guide![0]!.description?.()).toBe('guide.description')
  expect(definition!.guide![0]!.icon).toBe(SidechatGuideArtwork)

  // Start page slot forwards `shortcuts.catalog` directly and launches `control.fork` with placement.
  const guideInjected = records.get('sidebar.right.tab.guide.entry')!.inject!('main' as SessionId) as SidechatGuideInjected
  expect(guideInjected.hooks.shortcuts).toBe(catalog)
  guideInjected.openFromGuide('main' as SessionId, { replaceTab: 'tab-guide' as TabId })
  await vi.waitFor(() => { expect(fork).toHaveBeenCalledOnce() })
  fork.mockClear()

  // Global shortcut reports blocked without an on-screen Session and forks from the captured target otherwise.
  expect(registeredShortcut!.id).toBe(SIDECHAT_SHORTCUT_ID)
  expect(registeredShortcut!.label()).toBe('title')
  expect(registeredShortcut!.defaults['desktop:macos']).toEqual({ code: 'KeyS', modifiers: ['primary', 'alt'] })
  expect(registeredShortcut!.defaults['desktop:windows']).toEqual({ code: 'KeyS', modifiers: ['primary', 'alt'] })
  expect(registeredShortcut!.defaults['web:linux']).toBeUndefined()
  expect(registeredShortcut!.resolve({ target: null } as never)).toEqual({ status: 'blocked', reason: 'shortcut.noSession' })
  commandTarget.mockReturnValueOnce({
    sessionId: 'main' as SessionId,
    paneId: 'pane-1' as never,
    host: 'dock',
    tabId: 'tab-guide' as TabId,
    occurrence: undefined,
    navigationRevision: undefined,
  })
  const resolved = registeredShortcut!.resolve({ target: null } as never)
  expect(resolved.status).toBe('handled')
  if (resolved.status === 'handled') resolved.run()
  await vi.waitFor(() => { expect(fork).toHaveBeenCalledOnce() })
  fork.mockClear()

  // The command is always offered, so a typed `/side` is consumed instead of reaching the model as a message.
  expect(command!.name).toBe('side')
  expect(command!.label?.()).toBe('command')
  expect(command!.description?.()).toBe('command.description')
  expect(command!.icon).toBe(IconQueueOutlineRegular)
  expect(command!.available({ sessionId: 'main' as SessionId })).toBe(true)
  expect(command!.ui.kind).toBe('action')
  if (command!.ui.kind === 'action') command!.ui.run({ sessionId: 'main' as SessionId })
  await vi.waitFor(() => { expect(fork).toHaveBeenCalledOnce() })

  const overlay = records.get('shell.overlay')!.inject!('main' as SessionId) as SidechatNoticeInjected
  await vi.waitFor(() => { expect(overlay.hooks.notice.getSnapshot()).not.toBeNull() })
  overlay.dismiss()
  expect(overlay.hooks.notice.getSnapshot()).toBeNull()

  // The three `sidechat` context menu contributions resolve without shortcut commandIds and wire to the control.
  const target: SidechatMenuTarget = { sessionId: 'child' as SessionId, title: 'Old', displayTitle: 'Child' }
  const signal = new AbortController().signal
  expect([...menus.keys()]).toEqual(['sidechat.rename', 'sidechat.id', 'sidechat.archive'])
  for (const entry of menus.values()) expect(entry.observe?.(target).length).toBeGreaterThan(0)
  // Assistant-action slot wires to `control.insertIntoMain`, and selection-action slot wires to `control.fork`.
  const insertInjected = records.get('conversation.chat.assistant-actions')!.inject!('child' as SessionId) as SidechatInsertInjected
  expect(insertInjected.insertIntoMain('child' as SessionId, 'Side answer')).toBe(true)
  expect(insertQuote).toHaveBeenCalledWith('Side answer')
  const selectionInjected = records.get('conversation.chat.selection-actions')!.inject!('main' as SessionId) as {
    forkWithQuote: (id: SessionId, quoteText: string) => boolean
  }
  expect(selectionInjected.forkWithQuote('main' as SessionId, '   ')).toBe(false)

  const renameItems = await menus.get('sidechat.rename')!.resolve(target, signal)
  const copyItems = await menus.get('sidechat.id')!.resolve(target, signal)
  const archiveItems = await menus.get('sidechat.archive')!.resolve(target, signal)
  expect(renameItems.map(item => [item.id, item.commandId])).toEqual([['rename', undefined]])
  expect(copyItems.map(item => [item.id, item.commandId])).toEqual([['copy', undefined]])
  expect(archiveItems.map(item => [item.id, item.commandId])).toEqual([['archive', undefined]])

  void renameItems[0]!.run?.()
  expect(overlay.hooks.renameTarget.getSnapshot()).toEqual({ sessionId: 'child', title: 'Old' })
  await overlay.rename('child' as SessionId, 'Renamed')
  expect(renameRpc).toHaveBeenCalledExactlyOnceWith({ sessionId: 'child', title: 'Renamed' })
  overlay.closeRename()
  expect(overlay.hooks.renameTarget.getSnapshot()).toBeNull()

  await copyItems[0]!.run?.()
  expect(clip).toHaveBeenCalledExactlyOnceWith('child')

  void archiveItems[0]!.run?.()
  expect(archiveSession).toHaveBeenCalledWith('child')
  await overlay.stopAndArchive('child' as SessionId)
  expect(archiveSession).toHaveBeenCalledWith('child', { stopActivity: true })
  overlay.closeArchiveConfirm()
  overlay.undoArchive('child' as SessionId)
  expect(unarchiveSession).toHaveBeenCalledExactlyOnceWith('child')

  // Archiving in `workspaces.list` closes open sidechat tabs on a microtask while leaving other tabs alone,
  // and pinning an already-archived tab skips retention and closes it too.
  closeIn.mockClear()
  workspaceList.set({ archivedSessionIds: ['listed' as SessionId, 'child' as SessionId] })
  expect(closeIn).not.toHaveBeenCalled()
  await Promise.resolve()
  expect(closeIn).toHaveBeenCalledExactlyOnceWith('main', 'tab-child')
  closeIn.mockClear()
  const archivedStream = provider!.open(sidechatAddress('child' as SessionId), { signal })[Symbol.asyncIterator]()
  expect((await archivedStream.next()).done).toBe(true)
  await Promise.resolve()
  expect(closeIn).toHaveBeenCalledExactlyOnceWith('main', 'tab-child')
  expect(await menus.get('sidechat.archive')!.resolve(target, signal)).toEqual([])
  workspaceList.set({ archivedSessionIds: [] })
  allowed.set(false)
  expect(await menus.get('sidechat.rename')!.resolve(target, signal)).toEqual([])
  expect(await menus.get('sidechat.archive')!.resolve(target, signal)).toEqual([])

  expect(records.get('conversation.session.panel.activity.icon')).toMatchObject({
    name: 'conversation.session.panel.activity.icon',
    key: 'sidechat',
  })
  expect(activitySource!.id).toBe('sidechat')
  expect(activitySource!.title()).toBe('section.title')
  const observed = activitySource!.observe('main' as SessionId)
  const firstActivities = observed.getSnapshot()
  expect(firstActivities).toEqual([{ id: 'child', status: 'inactive' }])
  expect(observed.getSnapshot()).toBe(firstActivities)
  const onActivitiesChanged = vi.fn()
  const offActivities = observed.subscribe(onActivitiesChanged)
  statusStore.set(new Map([['child' as SessionId, { running: true } as never]]))
  expect(onActivitiesChanged).toHaveBeenCalledTimes(1)
  expect(observed.getSnapshot()).toEqual([{ id: 'child', status: 'running' }])
  offActivities()
  statusStore.set(new Map())
  expect(onActivitiesChanged).toHaveBeenCalledTimes(1)

  expect(records.get('conversation.session.panel.section')!.label!()).toBe('section.title')
  const section = records.get('conversation.session.panel.section')!.inject!('main' as SessionId) as SidechatSectionInjected
  // The rows read the menu plugin's opener to tell their own open menu.
  expect(section.hooks.menuOpener).toBe(opener)
  section.open('child' as SessionId)
  expect(openResource).toHaveBeenCalledExactlyOnceWith(sidechatAddress('child' as SessionId), { kind: 'sidechat' })
  const abort = new AbortController()
  const iterator = provider!.open(sidechatAddress('child' as SessionId), { signal: abort.signal })[Symbol.asyncIterator]()
  expect((await iterator.next()).done).toBe(false)
  // Opening the child folds its inherited history through the Conversation service.
  expect(conversationOf).toHaveBeenCalledExactlyOnceWith(binding)
  expect(setInheritedHistoryFolded).toHaveBeenCalledExactlyOnceWith(true)
  const stopped = iterator.next()
  abort.abort()
  expect((await stopped).done).toBe(true)
  expect(setInheritedHistoryFolded).toHaveBeenLastCalledWith(false)
  expect(release).toHaveBeenCalledOnce()

  await fiber.dispose()
  closeIn.mockClear()
  workspaceList.set({ archivedSessionIds: ['child' as SessionId] })
  await Promise.resolve()
  expect(closeIn).not.toHaveBeenCalled()
  expect(records.size).toBe(0)
  expect(menus.size).toBe(0)
  expect(unregisterTabs).toHaveBeenCalledOnce()
  expect(unregisterResource).toHaveBeenCalledOnce()
  expect(unregisterCommand).toHaveBeenCalledOnce()
  expect(unregisterShortcut).toHaveBeenCalledOnce()
  expect(unregisterActivitySource).toHaveBeenCalledOnce()
  expect(unregisterLocale).toHaveBeenCalledOnce()
  expect(remote.unmounted).toHaveBeenCalledOnce()
})

it('loads the browser entry through its generated Remote contribution', async () => {
  vi.doMock('@deepseek-ai/dsh-client-ui-sidechat/remote', () => ({ default: contribution }))
  onTestFinished(() => { vi.doUnmock('@deepseek-ai/dsh-client-ui-sidechat/remote') })
  const browser = await import('../src/client/index.ts')
  expect(browser.inject).toEqual(inject)
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const remote = new MountingRemote(ctx, { sidechat: {}, session: {} })
  ctx.provide('slots', { inject: (_name: string, register: () => () => void) => ctx.effect(register), register: () => () => {} } as never)
  ctx.provide('locale', { register: () => () => {}, bind: () => (key: string) => key } as never)
  ctx.provide('sessions', { list: { getSnapshot: () => ({ ids: [], byId: {} }), subscribe: () => () => {} } } as never)
  ctx.provide('workspaces', { list: { getSnapshot: () => ({ archivedSessionIds: [] }), subscribe: () => () => {} } } as never)
  ctx.provide('uiWorkspace', {} as never)
  ctx.provide('remoteAccess', { source: () => ({ getSnapshot: () => true, subscribe: () => () => {} }) } as never)
  for (const name of ['resources', 'sidebarRightTabs', 'commandUi', 'contextMenus']) ctx.provide(name, { register: () => () => {} } as never)
  ctx.provide('shortcuts', { catalog: { getSnapshot: () => [], subscribe: () => () => {} }, register: () => () => {} } as never)
  ctx.provide('sidebarRight', { openTabs: { getSnapshot: () => [], subscribe: () => () => {} } } as never)
  ctx.provide('uiConversation', {} as never)
  ctx.provide('conversation', {} as never)
  const fiber = ctx.plugin({ inject: [...browser.inject], apply: browser.apply })
  await fiber.await()
  expect(remote.mounted).toHaveBeenCalledExactlyOnceWith(contribution)
  await fiber.dispose()
  expect(remote.unmounted).toHaveBeenCalledOnce()
})

it('withdraws the Remote when the UI fails to register', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const remote = new MountingRemote(ctx, { sidechat: {}, session: {} })
  ctx.provide('locale', { register: () => { throw new Error('no dictionaries') }, bind: () => (key: string) => key } as never)
  for (const name of [
    'slots', 'sessions', 'workspaces', 'uiWorkspace', 'remoteAccess',
    'resources', 'shortcuts', 'sidebarRight', 'sidebarRightTabs', 'commandUi', 'uiConversation', 'conversation', 'contextMenus',
  ]) {
    ctx.provide(name, {} as never)
  }
  const fiber = ctx.plugin({ inject: [...inject], apply: (child: Context) => mountSidechat(child, contribution) })
  await expect(fiber.await()).rejects.toThrow('no dictionaries')
  expect(remote.unmounted).toHaveBeenCalledOnce()
})
