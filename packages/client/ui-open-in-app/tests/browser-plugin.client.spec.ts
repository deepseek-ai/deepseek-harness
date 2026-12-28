// @vitest-environment jsdom
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { isMobileDevice } from '@deepseek-ai/dsh-client-ui-primitives/client'
/**
 * Browser-half lifecycle over the real SlotRegistry: the dictionary,
 * header-slot, and document-preview path registrations with fiber teardown
 * proving removal (HMR safety) and the injected controller faces.
 */

import type { ShortcutCommand } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { LayoutController, type MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { createLayoutStore } from '@deepseek-ai/dsh-client-ui-layout/src/client/stores.ts'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { apply, inject, type OpenInAppActionInjected, type OpenPathInjected } from '../src/client/index.ts'
import { apply as nodeApply } from '../src/index.ts'
import { OpenInAppAction } from '../src/client/OpenInAppAction.tsx'
import { OpenPathAction } from '../src/client/OpenPathAction.tsx'
import { OpenPathEmptyAction } from '../src/client/OpenPathEmptyAction.tsx'
import { MenuRegistry } from '@deepseek-ai/dsh-client-ui-context-menu/src/client/registry.ts'
import type { OpenTargetReporter } from '../src/client/OpenTargetButton.tsx'
import { FileRouteAction } from '../src/client/FileRouteAction.tsx'
import { ContextMenuApplicationIcon } from '../src/client/context-menus.tsx'
import type { OpenInAppOutcome } from '../src/client/outcome.ts'
import { OpenInAppToast, type OpenInAppToastProps, type OpenInAppToastSource } from '../src/client/open-toast.tsx'
import { en, NS, zh } from '../src/client/locales.ts'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', async original => ({
  ...await original<typeof import('@deepseek-ai/dsh-client-ui-primitives/client')>(),
  isMobileDevice: vi.fn(() => false),
}))

beforeEach(() => { vi.mocked(isMobileDevice).mockReturnValue(false) })

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

/** The desktop Remote the path controls call; answers a desktop and acknowledges every gesture. */
const remote = {
  desktopFiles: {
    applications: vi.fn(async (_request: { path: string }, _signal?: AbortSignal) => ({ ok: true as const, value: [] })),
    canOpen: vi.fn(async () => ({ ok: true as const, value: true })),
    open: vi.fn(async () => ({ ok: true as const, value: { opened: true as const } })),
  },
  workspaceFiles: {
    stat: vi.fn(async (_sessionId: SessionId, location: { path: string }) => ({ ok: true as const, value: { absolutePath: `/w/${location.path}` } })),
  },
}

/** Boot the browser half over a real slot tree that declares the header list and the document-preview seats. */
async function bench() {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  ctx.slots.register({
    name: 'root',
    children: {
      'sidebar.workspaces.session.menu.item': { kind: 'list', scope: 'root' },
      'conversation.session.header.utilities': { kind: 'list', scope: 'session' },
      'sidebar.right.tab.files.actions': { kind: 'list', scope: 'session' },
      'sidebar.right.tab.document.actions': { kind: 'list', scope: 'session' },
      'sidebar.right.tab.document.unpreviewable': { kind: 'list', scope: 'session' },
      'deliverables.file.actions': { kind: 'list', scope: 'session' },
      'deliverables.review.file.actions': { kind: 'list', scope: 'session' },
      'shell.overlay': { kind: 'list', scope: 'root' },
      'contextMenu.icon': { kind: 'keyed', scope: 'root', inline: true },
    },
  } as never, () => null)
  const list = createSnapshotStore<SessionListState>({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} })
  const commands = new Map<string, ShortcutCommand>()
  const layoutStore = createLayoutStore().create()
  const layout = new LayoutController(layoutStore.actions, id => id === 'plugins', {
    getSnapshot: () => layoutStore.getSnapshot().panelInfo,
    subscribe: listener => layoutStore.subscribe(listener),
  })
  const notify = vi.fn()
  const menus = new MenuRegistry(notify)
  ctx.effect(() => () => { menus.dispose() })
  ctx.provide('contextMenus', { register: menus.register.bind(menus), resolve: menus.resolve.bind(menus), open: vi.fn(), notify } as never)
  ctx.provide('layout', layout)
  ctx.provide('sessions', { list })
  ctx.provide('shortcuts', { register: (command: ShortcutCommand) => { commands.set(command.id, command); return () => { commands.delete(command.id) } }, catalog: createSnapshotStore([]) })
  ctx.provide('locale', new LocaleRuntime(ctx))
  ctx.provide('remote', remote as never)
  ctx.provide('fileActions', {} as never)
  ctx.provide('sidebarRight', {} as never)
  ctx.provide('sidebarRightTabs', {} as never)
  ctx.provide('remote:workspaceFiles', {} as never)
  ctx.provide('remote:desktopFiles', remote.desktopFiles as never)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  return { ctx, fiber, list, commands, layout, notify }
}

function headerEntryIds(ctx: Context): (string | undefined)[] {
  return ctx.slots.entries('conversation.session.header.utilities').map(entry => entry.options.id)
}

/** The one announcement store the frame-wide overlay entry exposes. */
function toastSource(ctx: Context): Omit<OpenInAppToastSource, 'report'> {
  const overlay = ctx.slots.entries('shell.overlay')[0]
  if (overlay === undefined) throw new Error('expected the open-in-app overlay entry')
  expect(overlay.component).toBe(OpenInAppToast)
  expect(overlay.options).toMatchObject({ id: 'open-in-app.toast' })
  expect(overlay.locale).toBe(NS)
  return (overlay.inject as () => Omit<OpenInAppToastSource, 'report'>)()
}

describe('open-in-app browser half', () => {
  it('renders captured application images and the default glyph without an image URL', () => {
    const view = render(createElement(ContextMenuApplicationIcon, { icon: { key: 'open-in-app.application', src: '/captured.png' } }))
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe('/captured.png')
    fireEvent.error(view.container.querySelector('img')!)
    expect(view.container.querySelector('img')).toBeNull()
    expect(view.container.querySelector('svg')).not.toBeNull()
    view.rerender(createElement(ContextMenuApplicationIcon, { icon: { key: 'open-in-app.application', src: '/new.png' } }))
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe('/new.png')
    view.rerender(createElement(ContextMenuApplicationIcon, { icon: { key: 'open-in-app.application' } }))
    expect(view.container.querySelector('img')).toBeNull()
    expect(view.container.querySelector('svg')).not.toBeNull()
  })
  it.each([
    [false, true], [true, true], [false, false], [true, false],
  ])('shares native feedback after Session menu dismissal (mobile=%s, success=%s)', async (mobile, success) => {
    vi.mocked(isMobileDevice).mockReturnValue(mobile)
    const fetcher = vi.fn(async (input: string | URL) => String(input) === 'open-in-app/apps'
      ? new Response(JSON.stringify({ apps: ['finder'] })) : new Response('', { status: success ? 200 : 502 }))
    vi.stubGlobal('fetch', fetcher)
    const { ctx, fiber, list, notify } = await bench()
    const id = 'captured' as SessionId
    list.set({ ...list.getSnapshot(), ids: [id], byId: {
      [id]: { id, displayTitle: 'Captured', cwd: '/captured', running: false, blank: false, updatedAt: 0, retainedBy: {} },
    } })
    const menu = ctx.contextMenus.resolve({ kind: 'session', value: { sessionId: id, displayTitle: 'Captured' } })
    const toast = toastSource(ctx)
    try {
      expect(ctx.slots.entries('contextMenu.icon').map(entry => entry.options.key)).toEqual([
        'open-in-app.reveal', 'open-in-app.copy', 'open-in-app.sidebar', 'open-in-app.float', 'open-in-app.application',
      ])
      expect(ctx.slots.entries('sidebar.workspaces.session.menu.item')).toHaveLength(0)
      await vi.waitFor(() => { expect(menu.source.getSnapshot()[0]).toMatchObject({ label: 'Open in', disabled: false }) })
      menu.select(menu.source.getSnapshot()[0]!.children![0]!.id)
      menu.dispose()
      const face: Partial<OpenInAppActionInjected> = ctx.slots.entries('sidebar.right.tab.files.actions')[0]!.inject!()
      await vi.waitFor(() => { expect(face.hooks?.openInAppLaunch.getSnapshot().phase).toBe(success ? 'idle' : 'error') })
      expect(toast.hooks.toast.getSnapshot()).toEqual(success
        ? mobile ? { kind: 'opened', seq: 1 } : null
        : { kind: 'failed', failure: 'openError', seq: 1 })
      expect(notify).not.toHaveBeenCalled()
      expect(fetcher).toHaveBeenCalledWith('open-in-app/open', expect.objectContaining({
        body: JSON.stringify({ app: 'finder', path: '/captured' }),
      }))
    } finally { menu.dispose(); await fiber.dispose() }
    expect(ctx.slots.entries('contextMenu.icon')).toEqual([])
    const removed = ctx.contextMenus.resolve({ kind: 'session', value: { sessionId: id, displayTitle: 'Captured' } })
    expect(removed.source.getSnapshot()).toEqual([])
    removed.dispose()
  })
  it('refuses absent workspaces and reports failed keyboard launches to the app-wide toast', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => String(input) === 'open-in-app/apps'
      ? new Response(JSON.stringify({ apps: ['finder'] })) : new Response('failed', { status: 500 })))
    const { ctx, fiber, list, commands } = await bench()
    try {
      const command = commands.get('workspace.openLocal')!
      expect(command.label()).toBe(en['open.tooltip'])
      const context = { region: 'page', modal: null, target: null } as const
      expect(command.resolve(context).status).toBe('blocked')
      const id = 'main' as SessionId
      const row = { id, displayTitle: 'Main', cwd: '/workspace', running: false, blank: false, updatedAt: 0, retainedBy: {} }
      list.set({ ...list.getSnapshot(), ids: [id], byId: { [id]: row } })
      expect(command.resolve(context).status).toBe('blocked')
      list.set({ ...list.getSnapshot(), byId: { [id]: { ...row, retainedBy: { mainView: 1 } } } })
      await vi.waitFor(() => { expect(command.resolve(context).status).toBe('handled') })
      const result = command.resolve(context)
      if (result.status !== 'handled') throw new Error('Expected an available workspace')
      const toast = toastSource(ctx)
      expect(toast.hooks.toast.getSnapshot()).toBeNull()
      result.run()
      // The keyboard path has no control of its own: its failure reaches the same overlay store.
      await vi.waitFor(() => {
        expect(toast.hooks.toast.getSnapshot()).toEqual({ kind: 'failed', failure: 'openError', seq: 1 })
      })
    } finally { await fiber.dispose() }
  })
  it('captures the main directory and remembered app before dispatch and shares pointer launch occupancy', async () => {
    let finish!: (response: Response) => void
    const fetcher = vi.fn((input: string | URL, _init?: RequestInit) => String(input) === 'open-in-app/apps'
      ? Promise.resolve(new Response(JSON.stringify({ apps: ['finder', 'cursor'] })))
      : new Promise<Response>((resolve) => { finish = resolve }))
    vi.stubGlobal('fetch', fetcher)
    const { ctx, fiber, list, commands } = await bench()
    const id = 'main' as SessionId
    const select = (cwd: string) => { list.set({ ...list.getSnapshot(), ids: [id], byId: {
      [id]: { id, displayTitle: 'Main', cwd, running: false, blank: false, updatedAt: 0, retainedBy: { mainView: 1 } },
    } }) }
    const entry = ctx.slots.entries('sidebar.right.tab.files.actions')[0]
    const face = (entry?.inject as unknown as () => OpenInAppActionInjected)()
    await vi.waitFor(() => { expect(face.hooks.openInAppApps.getSnapshot()).toEqual(['finder', 'cursor']) })
    select('/first')
    face.choose('cursor')
    const command = commands.get('workspace.openLocal')!
    const context = { region: 'page', modal: null, target: null } as const
    const resolution = command.resolve(context)
    select('/second')
    face.choose('finder')
    if (resolution.status !== 'handled') throw new Error('available workspace was blocked')
    resolution.run()
    expect(command.resolve(context).status).toBe('blocked')
    // A gesture another launch already holds reports deliberate silence, not a second success.
    await expect(face.launch('finder', '/second')).resolves.toEqual({ kind: 'skipped' })
    const calls = fetcher.mock.calls.filter(call => call[0] === 'open-in-app/open')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.[1]?.body).toBe(JSON.stringify({ app: 'cursor', path: '/first' }))
    finish(new Response('{}'))
    await vi.waitFor(() => { expect(face.hooks.openInAppLaunch.getSnapshot().phase).toBe('idle') })
    await fiber.dispose()
    expect(commands.size).toBe(0)
  })

  it.each([
    ['mobile', true, 'open', { kind: 'opened' }, 'path.opened'],
    ['mobile', true, 'reveal', { kind: 'revealed' }, 'path.revealed'],
    ['mobile', true, 'open', { kind: 'failed', failure: 'openError' }, 'path.openError'],
    ['mobile', true, 'reveal', { kind: 'failed', failure: 'revealError' }, 'path.revealError'],
    ['desktop', false, 'open', { kind: 'failed', failure: 'openError' }, 'path.openError'],
    ['desktop', false, 'reveal', { kind: 'failed', failure: 'revealError' }, 'path.revealError'],
  ] as const)('keeps %s feedback after the initiating card unmounts (mobile=%s, %s, %j)', async (_device, mobile, action, outcome, message) => {
    vi.mocked(isMobileDevice).mockReturnValue(mobile)
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => String(input) === 'open-in-app/apps'
      ? Response.json({ apps: [] })
      : Response.json([{ id: 'editor', name: 'Editor', default: true, icon: null }])))
    const { ctx, fiber } = await bench()
    const pending = Promise.withResolvers<OpenInAppOutcome>()
    try {
      const entry = ctx.slots.entries('deliverables.file.actions')[0]!
      const report = entry.inject!().report as OpenTargetReporter['report']
      const toast = toastSource(ctx)
      render(createElement(OpenInAppToast, {
        useToast: bindSnapshotSelector(toast.hooks.toast), dismiss: toast.dismiss, t: makeTranslate(en),
      } as OpenInAppToastProps))
      const onAction = vi.fn(() => pending.promise)
      const control = render(createElement(FileRouteAction, {
        report, actionUrl: 'api/present.open?sessionId=s&seq=2&index=0',
        available: true, pending: false, onAction, t: makeTranslate(en),
      }))
      await screen.findByRole('button', { name: 'Open in Editor' })
      if (action === 'reveal') {
        fireEvent.click(screen.getByRole('button', { name: en['path.more'] }))
        fireEvent.click(screen.getByRole('menuitem', { name: en['path.reveal'] }))
      } else fireEvent.click(screen.getByRole('button', { name: 'Open in Editor' }))
      expect(onAction).toHaveBeenCalledWith(action, undefined)
      control.unmount()
      expect(screen.queryByRole('button')).toBeNull()
      expect(screen.queryByRole('alert')).toBeNull()
      expect(ctx.slots.entries('shell.overlay')).toHaveLength(1)
      await act(async () => { pending.resolve(outcome) })
      expect(screen.getByRole('alert').textContent).toBe(en[message])
      expect(toast.hooks.toast.getSnapshot()).toEqual({ ...outcome, seq: 1 })
    } finally {
      await act(async () => { pending.resolve({ kind: 'skipped' }) })
      cleanup()
      await fiber.dispose()
    }
  })

  it('declares the services it binds', () => {
    expect(inject).toEqual(['contextMenus', 'sidebarRight', 'sidebarRightTabs', 'sessions', 'slots', 'locale', 'remote', 'remote:desktopFiles', 'remote:workspaceFiles', 'shortcuts', 'layout'])
  })

  it('does not open a retained workspace while a global panel hides the Session header', async () => {
    const fetcher = vi.fn(async (input: string | URL) => new Response(
      String(input) === 'open-in-app/apps' ? JSON.stringify({ apps: ['finder'] }) : '{}',
    ))
    vi.stubGlobal('fetch', fetcher)
    const { ctx, fiber, list, commands, layout } = await bench()
    try {
      const id = 'main' as SessionId
      list.set({ ...list.getSnapshot(), ids: [id], byId: {
        [id]: { id, displayTitle: 'Main', cwd: '/workspace', running: false, blank: false, updatedAt: 0, retainedBy: { mainView: 1 } },
      } })
      const entry = ctx.slots.entries('sidebar.right.tab.files.actions')[0]
      const face = (entry?.inject as unknown as () => OpenInAppActionInjected)()
      await vi.waitFor(() => { expect(face.hooks.openInAppApps.getSnapshot()).toEqual(['finder']) })
      const command = commands.get('workspace.openLocal')!
      const context = { region: 'page', modal: null, target: null } as const
      expect(command.resolve(context).status).toBe('handled')

      layout.selectPanel('plugins' as MainPanelId)
      expect(list.getSnapshot().byId[id]?.retainedBy.mainView).toBe(1)
      expect(command.resolve(context).status).toBe('blocked')
      expect(fetcher.mock.calls.filter(([input]) => input === 'open-in-app/open')).toEqual([])

      layout.selectPanel(null)
      const resolution = command.resolve(context)
      if (resolution.status !== 'handled') throw new Error('visible Session header was blocked')
      resolution.run()
      await vi.waitFor(() => { expect(face.hooks.openInAppLaunch.getSnapshot().phase).toBe('idle') })
      expect(fetcher.mock.calls.filter(([input]) => input === 'open-in-app/open')).toHaveLength(1)
      expect(toastSource(ctx).hooks.toast.getSnapshot()).toBeNull()
    } finally { await fiber.dispose() }
  })

  it('registers both document-preview path controls behind one desktop answer, and fiber teardown removes them', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ apps: [] }), { status: 200 })))
    const { ctx, fiber } = await bench()
    const header = ctx.slots.entries('sidebar.right.tab.document.actions')[0]
    const empty = ctx.slots.entries('sidebar.right.tab.document.unpreviewable')[0]
    expect(header?.component).toBe(OpenPathAction)
    expect(empty?.component).toBe(OpenPathEmptyAction)
    expect(ctx.slots.entries('deliverables.file.actions')).toHaveLength(1)
    expect(header?.options).toMatchObject({ id: 'open-in-app' })
    const face = (header?.inject as unknown as () => OpenPathInjected)()
    const emptyFace = (empty?.inject as unknown as () => OpenPathInjected)()
    expect(emptyFace.hooks.openInAppDesktop).toBe(face.hooks.openInAppDesktop)
    expect(emptyFace.applications).toBe(face.applications)
    expect(face.hooks.openInAppDesktop.getSnapshot()).toBeNull()
    await Promise.all([face.loadDesktop(), emptyFace.loadDesktop()])
    expect(remote.desktopFiles.canOpen).toHaveBeenCalledOnce()
    const signal = new AbortController().signal
    await expect(face.applications('/w/clip.mp4', signal)).resolves.toEqual([])
    expect(remote.desktopFiles.applications).toHaveBeenCalledWith({ path: '/w/clip.mp4' }, signal)
    expect(face.hooks.openInAppDesktop.getSnapshot()).toBe(true)
    expect(await face.openPath('/w/clip.mp4', 'reveal')).toEqual({ kind: 'revealed' })
    expect(remote.desktopFiles.open).toHaveBeenLastCalledWith({ path: '/w/clip.mp4', action: 'reveal' })
    await fiber.dispose()
    expect(ctx.slots.entries('sidebar.right.tab.document.actions').map(entry => entry.options.id)).not.toContain('open-in-app')
    expect(ctx.slots.entries('sidebar.right.tab.document.unpreviewable').map(entry => entry.options.id)).not.toContain('open-in-app')
    expect(ctx.slots.entries('deliverables.file.actions')).toHaveLength(0)
  })

  it('lets a file-menu association refresh outlive the menu and cancels it with the plugin', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ apps: [] }), { status: 200 })))
    const { ctx, fiber } = await bench()
    let refresh: AbortSignal | undefined
    remote.desktopFiles.applications.mockImplementationOnce((_request, signal) => {
      refresh = signal
      return new Promise<never>(() => {})
    })
    const menu = ctx.contextMenus.resolve({ kind: 'file', value: { sessionId: 'files' as SessionId, path: 'notes.txt' } })
    await menu.ready
    expect(remote.workspaceFiles.stat).toHaveBeenCalledWith('files', { path: 'notes.txt' }, expect.any(AbortSignal))
    expect(remote.desktopFiles.applications).toHaveBeenCalledWith({ path: '/w/notes.txt' }, refresh)
    menu.dispose()
    expect(refresh?.aborted).toBe(false)
    // A remote file target hides local open/reveal without calling desktopFiles,
    // while statting the remote target for sidebar/float/copyPath.
    const remoteMenu = ctx.contextMenus.resolve({
      kind: 'file',
      value: { sessionId: 'files' as SessionId, hostId: 'dev-01', path: '/srv/notes.txt' },
    })
    await remoteMenu.ready
    expect(remoteMenu.source.getSnapshot().map(action => action.id)).toEqual([
      'open-in-app.file/sidebar', 'open-in-app.file/float', 'open-in-app.file/copyPath',
    ])
    expect(remote.workspaceFiles.stat).toHaveBeenLastCalledWith('files', { hostId: 'dev-01', path: '/srv/notes.txt' }, expect.any(AbortSignal))
    expect(remote.desktopFiles.applications).toHaveBeenCalledTimes(1)
    remoteMenu.dispose()
    await fiber.dispose()
    expect(refresh?.aborted).toBe(true)
  })

  it('injects the announcement seat into the delivery entries and releases every entry with the fiber', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ apps: [] }), { status: 200 })))
    const { ctx, fiber } = await bench()
    const entry = ctx.slots.entries('deliverables.review.file.actions')[0]
    const face = (entry?.inject as () => OpenTargetReporter & Record<string, unknown>)()
    face.report({ kind: 'failed', failure: 'revealError' })
    expect(toastSource(ctx).hooks.toast.getSnapshot()).toEqual({ kind: 'failed', failure: 'revealError', seq: 1 })
    await fiber.dispose()
    expect(ctx.slots.entries('deliverables.review.file.actions')).toHaveLength(0)
    expect(ctx.slots.entries('shell.overlay')).toHaveLength(0)
  })

  it('keeps the file-tree control without an independent Session header opener and removes it on teardown', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ apps: [] }), { status: 200 })))
    const { ctx, fiber } = await bench()
    expect(headerEntryIds(ctx)).toEqual([])
    expect(ctx.slots.entries('sidebar.right.tab.files.actions')[0]?.component).toBe(OpenInAppAction)
    await fiber.dispose()
    expect(headerEntryIds(ctx)).toEqual([])
    expect(ctx.slots.entries('sidebar.right.tab.files.actions')).toHaveLength(0)
  })

  it('injects the controller face: availability sources, launch carrier, choice, and icon URLs', async () => {
    const fetcher = vi.fn(async (input: string | URL, init?: RequestInit) => {
      void init
      const url = String(input)
      if (url === 'open-in-app/apps') {
        return new Response(JSON.stringify({ apps: ['finder', 'cursor', 7] }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetcher)
    const { ctx, fiber } = await bench()
    const entry = ctx.slots.entries('sidebar.right.tab.files.actions')[0]
    const injected: Partial<OpenInAppActionInjected> | undefined = entry?.inject?.()
    if (injected?.hooks === undefined || injected.iconUrl === undefined
      || injected.choose === undefined || injected.launch === undefined || injected.report === undefined) {
      throw new Error('expected the injected open-in-app actions')
    }
    const { hooks } = injected

    await vi.waitFor(() => {
      expect(hooks.openInAppApps.getSnapshot()).toEqual(['finder', 'cursor'])
    })
    expect(injected.iconUrl('cursor')).toBe('open-in-app/icon/cursor')

    injected.choose('cursor')
    expect(hooks.openInAppChoice.getSnapshot()).toBe('cursor')

    const toast = toastSource(ctx)
    injected.report({ kind: 'revealed' })
    expect(toast.hooks.toast.getSnapshot()).toBeNull()

    await expect(injected.launch('cursor', '/w/dir')).resolves.toEqual({ kind: 'opened' })
    const openCall = fetcher.mock.calls.find(call => call[0] === 'open-in-app/open')
    expect(openCall?.[1]).toMatchObject({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app: 'cursor', path: '/w/dir' }),
    })
    await fiber.dispose()
  })

  it('publishes an empty availability list when the host read fails, and launches return named failures on HTTP errors', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
      if (String(input) === 'open-in-app/apps') throw new Error('down')
      return new Response('', { status: 502 })
    }))
    const { ctx, fiber } = await bench()
    const entry = ctx.slots.entries('sidebar.right.tab.files.actions')[0]
    const injected: Partial<OpenInAppActionInjected> | undefined = entry?.inject?.()
    if (injected?.hooks === undefined || injected.launch === undefined) throw new Error('expected the injected launch action')
    const { hooks } = injected
    await vi.waitFor(() => {
      expect(hooks.openInAppApps.getSnapshot()).toEqual([])
    })
    await expect(injected.launch('finder', '/w/dir')).resolves.toEqual({ kind: 'failed', failure: 'openError' })
    await fiber.dispose()
  })

  it('registers both dictionaries under its own namespace and releases them with the fiber', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ apps: [] }), { status: 200 })))
    const { ctx, fiber } = await bench()
    ctx.locale.setLocale('zh')
    const translate = ctx.locale.bind(NS)
    expect(translate('path.more')).toBe(zh['path.more'])
    ctx.locale.setLocale('en')
    expect(translate('path.more')).toBe(en['path.more'])
    await fiber.dispose()
    expect(translate('path.more')).not.toBe(en['path.more'])
  })

  it('keeps the English dictionary key-identical to the Chinese source of truth', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  })
})

describe('ui-open-in-app node half', () => {
  it('the node apply is an inert loader seat', () => {
    expect(() => { nodeApply() }).not.toThrow()
  })
})
