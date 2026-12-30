import { setImmediate } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import type {
  ISessions, SessionListState, SessionReference, SessionSummary,
} from '@deepseek-ai/dsh-api-session-controller/client'
import { SessionCreateError } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SubagentAddress } from '@deepseek-ai/dsh-subagent/client'
import type {
  IWorkspaces, EnvironmentId, EnvironmentView, WorkspaceId, WorkspaceSnapshot, WorkspaceView,
} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ClientRemote, DirectoryListing } from '@deepseek-ai/dsh-api-remotes/client'
import { RemoteError, SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { LayoutController } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { DraftInitializationOptions, SessionInputResolver } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { RowToast } from '../src/client/contract/slots.ts'
import { DirectoryBrowseError, UiWorkspaceService } from '../src/client/navigation.ts'
import { en, zh } from '../src/client/locales.ts'
import { createWorkspaceViewStore, FLAT_SESSION_ORDER_KEY } from '../src/client/stores.ts'
import { UNGROUPED_KEY } from '../src/client/tree.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { DirectoryResource } from '@deepseek-ai/dsh-workspace/types'

/** Directory resources of the given paths, in order. */
const dirs = (...paths: string[]): DirectoryResource[] => paths.map(path => ({ kind: 'dir', path }))

const sid = (id: string): SessionId => brandString<SessionId>(id)
const wid = (id: string): WorkspaceId => id as WorkspaceId

/** An environment as the Host delivers it; its first resource is the main folder. */
function environment(id: string, paths: readonly string[]): EnvironmentView {
  return {
    environmentId: id as EnvironmentId, resources: dirs(...paths),
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function persistSelection(selection: {
  readonly sessionId?: SessionId
  readonly subagentAddress?: SubagentAddress
}): Map<string, string> {
  const backing = new Map([['dsh.sessions.current', JSON.stringify(selection)]])
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => { backing.set(key, value) },
    removeItem: (key: string) => { backing.delete(key) },
  })
  return backing
}

function workspace(
  id: string,
  sessionIds: readonly SessionId[] = [],
  createdAt = '2026-01-01T00:00:00.000Z',
): WorkspaceView {
  return {
    workspaceId: wid(id),
    defaultEnvironmentId: `env-${id}` as EnvironmentId,
    path: `/w/${id}`,
    title: id,
    sessionIds,
    createdAt,
    updatedAt: createdAt,
  }
}

function summary(id: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: sid(id),
    displayTitle: id,
    running: false,
    blank: false,
    updatedAt: 0,
    ...overrides,
    retainedBy: overrides.retainedBy ?? {},
  }
}

function sessionState(
  summaries: readonly SessionSummary[] = [],
  phase: SessionListState['phase'] = 'ready',
): SessionListState {
  return {
    ids: summaries.map(item => item.id),
    byId: Object.fromEntries(summaries.map(item => [item.id, item])),
    phase,
    projectionsBySession: {},
  }
}

function workspaceState(
  items: WorkspaceSnapshot['items'] = [],
  archivedSessionIds: readonly SessionId[] = [],
  phase: WorkspaceSnapshot['phase'] = 'ready',
): WorkspaceSnapshot {
  return {
    items,
    archivedSessionIds,
    pinnedSessionIds: [],
    deletingSessionIds: [],
    capabilities: { sessionDelete: true },
    phase,
    state: phase === 'ready' ? 'idle' : 'loading',
    error: null,
  }
}

class MutableSource<T> {
  private readonly listeners = new Set<() => void>()

  constructor(private value: T) {}

  getSnapshot(): T {
    return this.value
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  set(value: T): void {
    this.value = value
    for (const listener of [...this.listeners]) listener()
  }

  update(update: (value: T) => T): void {
    this.set(update(this.value))
  }

  listenersSnapshot(): readonly (() => void)[] {
    return [...this.listeners]
  }
}

interface RetainedSession {
  readonly reference: SessionReference
  readonly release: ReturnType<typeof vi.fn<() => void>>
  readonly snapshot: MutableSource<{ readonly openState: string; readonly openError: { readonly code: string } | null }>
}

class FakeSessions implements ISessions {
  readonly list: MutableSource<SessionListState>
  readonly create: ReturnType<typeof vi.fn<ISessions['create']>>
  readonly fork = vi.fn<ISessions['fork']>(async () => sid('forked'))
  readonly retained: RetainedSession[] = []
  readonly refreshProjections = vi.fn<ISessions['refreshProjections']>(() => Promise.resolve())
  readonly retain = vi.fn<ISessions['retain']>((target) => {
    const release = vi.fn<() => void>()
    const sessionId = typeof target === 'string' ? target : target.childSessionId
    const snapshot = new MutableSource<{ readonly openState: string; readonly openError: { readonly code: string } | null }>({ openState: 'open', openError: null })
    // The fake keeps its listeners after unsubscribe so the spec can report from a replaced reference.
    const session = {
      subscribe: (listener: () => void) => { snapshot.subscribe(listener); return () => {} },
      getSnapshot: () => snapshot.getSnapshot(),
    }
    const binding = { sessionId, session } as never
    const reference: SessionReference = {
      sessionId,
      binding,
      ready: Promise.resolve(binding),
      release,
      [Symbol.dispose]: release,
    }
    this.retained.push({ reference, release, snapshot })
    return reference
  })
  readonly subagentAddress = vi.fn<ISessions['subagentAddress']>()
  readonly binding = vi.fn<ISessions['binding']>(sessionId =>
    this.retained.findLast(item => item.reference.sessionId === sessionId
      && item.release.mock.calls.length === 0)?.reference.binding)
  declare readonly using: ISessions['using']
  declare readonly retainInfo: ISessions['retainInfo']
  declare readonly searchResultLimit: ISessions['searchResultLimit']
  declare readonly refresh: ISessions['refresh']
  declare readonly searchStream: ISessions['searchStream']
  declare readonly scope: ISessions['scope']
  declare readonly scopeOf: ISessions['scopeOf']
  declare readonly sessionOf: ISessions['sessionOf']

  constructor(initial: SessionListState) {
    this.list = new MutableSource(initial)
    this.create = vi.fn<ISessions['create']>(async options =>
      options?.sessionId ?? sid(`created-${String(options?.workspaceId ?? 'none')}`))
  }
}

class FakeWorkspaces implements IWorkspaces {
  readonly initializeDefault = vi.fn<IWorkspaces['initializeDefault']>(async () => undefined)
  readonly list: MutableSource<WorkspaceSnapshot>
  readonly archiveCalls: SessionId[] = []
  readonly unarchiveCalls: SessionId[] = []
  onArchive: IWorkspaces['archiveSession'] = async (sessionId) => {
    this.list.update(state => ({
      ...state,
      archivedSessionIds: [...state.archivedSessionIds, sessionId],
    }))
  }

  onUnarchive: IWorkspaces['unarchiveSession'] = async (sessionId) => {
    this.list.update(state => ({
      ...state,
      archivedSessionIds: state.archivedSessionIds.filter(id => id !== sessionId),
    }))
  }

  readonly archiveAllSessions = vi.fn<IWorkspaces['archiveAllSessions']>(async () => [])
  readonly environments: MutableSource<readonly EnvironmentView[]>
  readonly unavailableDirectories = new MutableSource<ReadonlySet<string>>(new Set())

  declare readonly create: IWorkspaces['create']
  declare readonly updateEnvironment: IWorkspaces['updateEnvironment']
  declare readonly checkResources: IWorkspaces['checkResources']
  readonly insideInstallationDirectory = vi.fn<IWorkspaces['insideInstallationDirectory']>(async () => false)
  declare readonly rename: IWorkspaces['rename']
  declare readonly delete: IWorkspaces['delete']
  declare readonly insertBefore: IWorkspaces['insertBefore']
  declare readonly insertSessionBefore: IWorkspaces['insertSessionBefore']
  readonly pinCalls: SessionId[] = []
  readonly unpinCalls: SessionId[] = []
  onPin: IWorkspaces['pinSession'] = async (sessionId) => {
    this.list.update(state => ({
      ...state,
      pinnedSessionIds: [sessionId, ...state.pinnedSessionIds.filter(id => id !== sessionId)],
    }))
  }

  constructor(initial: WorkspaceSnapshot, environments: readonly EnvironmentView[] = []) {
    this.list = new MutableSource(initial)
    this.environments = new MutableSource(environments)
  }

  archiveSession(sessionId: SessionId): Promise<void> {
    this.archiveCalls.push(sessionId)
    return this.onArchive(sessionId)
  }

  unarchiveSession(sessionId: SessionId): Promise<void> {
    this.unarchiveCalls.push(sessionId)
    return this.onUnarchive(sessionId)
  }

  pinSession(sessionId: SessionId): Promise<void> {
    this.pinCalls.push(sessionId)
    return this.onPin(sessionId)
  }

  readonly deleteSession = vi.fn<IWorkspaces['deleteSession']>(async sessionId => [sessionId])

  async unpinSession(sessionId: SessionId): Promise<void> {
    this.unpinCalls.push(sessionId)
    this.list.update(state => ({
      ...state,
      pinnedSessionIds: state.pinnedSessionIds.filter(id => id !== sessionId),
    }))
  }
}

const listing: DirectoryListing = {
  path: '/home/u',
  home: '/home/u',
  crumbs: [{ name: '/', path: '/', hidden: false }],
  entries: [{ name: 'project', path: '/home/u/project', hidden: false }],
  truncated: false,
}

/** The directory-picking Remote namespace, recorded and scripted per case. */
class FakeDirectoryPicker {
  readonly calls: { method: string; payload: unknown }[] = []

  onPick: () => Promise<RemoteResult<string | null>> = () => Promise.resolve({ ok: true, value: null })
  onList: () => Promise<RemoteResult<DirectoryListing>> = () => Promise.resolve({ ok: true, value: listing })
  onCreateDirectory: () => Promise<RemoteResult<string>> =
    () => Promise.resolve({ ok: true, value: '/home/u/new' })

  readonly remote: ClientRemote['directoryPicker'] = {
    pick: () => this.record('pick', {}, this.onPick()),
    list: (path?: string) => this.record('list', { path }, this.onList()),
    createDirectory: (path: string, name: string) =>
      this.record('createDirectory', { path, name }, this.onCreateDirectory()),
  }

  callsOf(method: string): unknown[] {
    return this.calls.filter(call => call.method === method).map(call => call.payload)
  }

  private record<T>(method: string, payload: unknown, result: Promise<T>): Promise<T> {
    this.calls.push({ method, payload })
    return result
  }
}

interface BenchOptions {
  readonly conversation?: boolean
  readonly configureWorkspaces?: (workspaces: FakeWorkspaces) => void
  readonly workspaces?: WorkspaceSnapshot
  /** Environments the Host delivered; none unless a case names them. */
  readonly environments?: readonly EnvironmentView[]
  readonly sessions?: SessionListState
  readonly configureSessions?: (sessions: FakeSessions) => void
}

/** The targets the main view retained, oldest first; recent-view retentions are left out. */
function mainViews(b: ReturnType<typeof bench>): unknown[] {
  return b.sessions.retain.mock.calls.filter(([, options]) => options?.source === 'mainView').map(([target]) => target)
}

function bench(options: BenchOptions = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.effect(() => locale.register('workspace', { en, zh }))
  ctx.provide('locale', locale)
  const requestDraftInitialization = vi.fn<SessionInputResolver['requestDraftInitialization']>(() => 'applied')
  if (options.conversation !== false) ctx.provide('conversation', { input: { requestDraftInitialization } })
  const layout = new LayoutController({
    selectPanel: vi.fn(), retainMainPanels: vi.fn(),
    setSidebar: vi.fn(), toggleSidebar: vi.fn(), setViewportWidth: vi.fn(),
    setRightbar: vi.fn(), openRightbar: vi.fn(), closeRightbar: vi.fn(),
  }, () => true, createSnapshotStore({ activePanelId: null }))
  const selectPanel = vi.spyOn(layout, 'selectPanel')
  ctx.provide('layout', layout)
  ctx.effect(() => () => { layout.dispose() })
  const directoryPicker = new FakeDirectoryPicker()
  const workspaces = new FakeWorkspaces(options.workspaces ?? workspaceState([], [], 'pending'), options.environments)
  const sessions = new FakeSessions(options.sessions ?? sessionState([], 'pending'))
  options.configureWorkspaces?.(workspaces)
  options.configureSessions?.(sessions)
  const view = createWorkspaceViewStore().create()
  const notify = vi.fn<(toast: RowToast) => void>()
  const status = new MutableSource<SessionStatusSnapshot>(new Map())
  ctx.provide('uiSession', { sessionStatus: status } as never)
  const openEditProject = vi.fn<(workspaceId: WorkspaceId) => void>()
  const uiWorkspace = new UiWorkspaceService(
    ctx,
    directoryPicker.remote,
    workspaces,
    sessions,
    view.actions,
    notify,
    createSnapshotStore<number | undefined>(10),
    openEditProject,
  )
  return {
    ctx, directoryPicker, sessions, uiWorkspace, workspaces, layout, selectPanel, view, notify, requestDraftInitialization, status,
    openEditProject,
  }
}

function lastOpening(open: MockInstance<UiWorkspaceService['openWorkspace']>): Promise<void> {
  const result = open.mock.results.at(-1)
  if (result?.type !== 'return') throw new Error('startSession did not start Workspace navigation')
  return result.value
}

describe('UiWorkspaceService', () => {
  it('prepares and selects the default Workspace after both startup baselines', async () => {
    const b = bench({ configureWorkspaces: (workspaces) => {
      workspaces.initializeDefault.mockImplementation(async () => {
        const item = workspace('default')
        workspaces.list.set(workspaceState([item]))
        return item
      })
    } })
    expect(b.workspaces.initializeDefault).not.toHaveBeenCalled()
    b.sessions.list.set(sessionState())
    expect(b.workspaces.initializeDefault).not.toHaveBeenCalled()
    b.workspaces.list.set(workspaceState())
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('created-default'), { source: 'mainView', facets: { conversation: true } })
    })
    expect(b.workspaces.initializeDefault).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal))
    expect(b.sessions.create).toHaveBeenCalledWith({ workspaceId: wid('default') })
    expect(b.notify).not.toHaveBeenCalled()
  })

  it('leaves an ineligible empty installation without a Session or failure notice', async () => {
    const b = bench({ workspaces: workspaceState(), sessions: sessionState() })
    await setImmediate()
    b.workspaces.list.set(workspaceState())
    b.sessions.list.set(sessionState())
    await setImmediate()
    expect(b.workspaces.initializeDefault).toHaveBeenCalledOnce()
    expect(b.sessions.create).not.toHaveBeenCalled()
    expect(b.notify).not.toHaveBeenCalled()
  })

  it('requires explicit selection when the startup Session list contains history', async () => {
    const b = bench({ workspaces: workspaceState(), sessions: sessionState([summary('history')]) })
    await setImmediate()
    expect(b.workspaces.initializeDefault).not.toHaveBeenCalled()
    expect(b.sessions.create).not.toHaveBeenCalled()
  })

  it('publishes a startup directory failure once without creating a Session', async () => {
    const b = bench({ workspaces: workspaceState(), sessions: sessionState(), configureWorkspaces: (workspaces) => {
      workspaces.initializeDefault.mockRejectedValueOnce(new Error('denied'))
    } })
    await vi.waitFor(() => { expect(b.notify).toHaveBeenCalledExactlyOnceWith({ kind: 'defaultWorkspaceFailed' }) })
    b.workspaces.list.set(workspaceState())
    await setImmediate()
    expect(b.workspaces.initializeDefault).toHaveBeenCalledOnce()
    expect(b.sessions.create).not.toHaveBeenCalled()
    expect(b.notify).toHaveBeenCalledExactlyOnceWith({ kind: 'defaultWorkspaceFailed' })
  })

  it.each(['session', 'panel', 'disposal'] as const)('cancels startup directory preparation after %s navigation', async (kind) => {
    const pending = Promise.withResolvers<WorkspaceView>()
    const b = bench({ workspaces: workspaceState(), sessions: sessionState(), configureWorkspaces: (workspaces) => {
      workspaces.initializeDefault.mockReturnValueOnce(pending.promise)
    } })
    if (kind === 'session') b.uiWorkspace.openSession(sid('manual'))
    else if (kind === 'panel') b.layout.selectPanel('other-panel' as MainPanelId)
    else await b.ctx.fiber.dispose()
    expect(b.workspaces.initializeDefault.mock.calls[0]![0]?.aborted).toBe(true)
    pending.resolve(workspace('default'))
    await setImmediate()
    expect(b.sessions.create).not.toHaveBeenCalled()
    expect(b.sessions.retain.mock.calls.map(args => args[0])).toEqual(kind === 'session' ? [sid('manual')] : [])
    expect(b.notify).not.toHaveBeenCalled()
  })

  it.each(['session', 'panel', 'disposal'] as const)('suppresses a startup directory failure after %s navigation', async (kind) => {
    const pending = Promise.withResolvers<WorkspaceView>()
    const b = bench({ workspaces: workspaceState(), sessions: sessionState(), configureWorkspaces: (workspaces) => {
      workspaces.initializeDefault.mockReturnValueOnce(pending.promise)
    } })
    if (kind === 'session') b.uiWorkspace.openSession(sid('manual'))
    else if (kind === 'panel') b.layout.selectPanel('other-panel' as MainPanelId)
    else await b.ctx.fiber.dispose()
    pending.reject(new Error('late failure'))
    await setImmediate()
    expect(b.sessions.create).not.toHaveBeenCalled()
    expect(b.notify).not.toHaveBeenCalled()
  })

  it.each([false, true])('reports Session failure without a directory error and retains the Workspace (superseded: %s)', async (superseded) => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const created = Promise.withResolvers<SessionId>()
    const b = bench({ workspaces: workspaceState(), sessions: sessionState(), configureWorkspaces: (workspaces) => {
      workspaces.initializeDefault.mockImplementationOnce(async () => {
        const item = workspace('default')
        workspaces.list.set(workspaceState([item]))
        return item
      })
    }, configureSessions: (sessions) => { sessions.create.mockReturnValueOnce(created.promise) } })
    await vi.waitFor(() => { expect(b.sessions.create).toHaveBeenCalledOnce() })
    if (superseded) b.layout.selectPanel('other-panel' as MainPanelId)
    const failure = new Error('session failed')
    created.reject(failure)
    await vi.waitFor(() => {
      expect(warning).toHaveBeenCalledExactlyOnceWith('initial Session restoration failed:', failure)
    })
    expect(b.workspaces.list.getSnapshot().items).toEqual([workspace('default')])
    expect(b.notify).not.toHaveBeenCalled()
    expect(b.sessions.retain).not.toHaveBeenCalled()
  })

  it('retains an explicit main target before revealing its Conversation', () => {
    const b = bench()
    b.uiWorkspace.openSession(sid('target'))
    expect(b.selectPanel).toHaveBeenCalledWith(null)
    expect(b.sessions.retain).toHaveBeenCalledWith(sid('target'), { source: 'mainView', facets: { conversation: true } })
    expect(b.sessions.refreshProjections).not.toHaveBeenCalled()
  })

  it('keeps a left Session as a recent view until navigation returns to it or disposes', async () => {
    const b = bench({ sessions: sessionState([summary('a'), summary('b'), summary('blank', { blank: true })]) })
    const live = (): SessionId[] => b.sessions.retained
      .filter(item => item.release.mock.calls.length === 0)
      .map(item => item.reference.sessionId)
    b.uiWorkspace.openSession(sid('a'))
    b.uiWorkspace.openSession(sid('b'))
    expect(b.sessions.retain).toHaveBeenLastCalledWith(sid('a'), { source: 'recentViews' })
    expect(live()).toEqual([sid('b'), sid('a')])
    b.uiWorkspace.openSession(sid('a'))
    expect(live()).toEqual([sid('a'), sid('b')])
    b.uiWorkspace.openSession(sid('blank'))
    b.uiWorkspace.openSession(sid('b'))
    expect(live()).toEqual([sid('a'), sid('b')])
    await b.ctx.fiber.dispose()
    expect(live()).toEqual([])
  })

  it('keeps ten recent views when the main view returns to one and ignores reselecting the current Session', () => {
    const ids = Array.from({ length: 12 }, (_, index) => `r${index}`)
    const b = bench({ sessions: sessionState(ids.map(id => summary(id))) })
    const recent = (): SessionId[] => b.sessions.retained
      .filter(item => item.release.mock.calls.length === 0 && b.sessions.retain.mock.calls[b.sessions.retained.indexOf(item)]?.[1].source === 'recentViews')
      .map(item => item.reference.sessionId)
    for (const id of ids.slice(0, 11)) b.uiWorkspace.openSession(sid(id))
    expect(recent()).toHaveLength(10)
    expect(recent()).not.toContain(sid('r10'))
    b.uiWorkspace.openSession(sid('r5'))
    expect(recent()).toHaveLength(10)
    expect(recent()).toContain(sid('r10'))
    expect(recent()).not.toContain(sid('r5'))
    const calls = b.sessions.retain.mock.calls.length
    b.uiWorkspace.openSession(sid('r5'))
    expect(b.sessions.retain.mock.calls.slice(calls)).toEqual([[sid('r5'), { source: 'mainView', facets: { conversation: true } }]])
    expect(recent()).toHaveLength(10)
  })

  it('returns to a recent view through the same generation without reopening its history', async () => {
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value) },
      removeItem: (key: string) => { storage.delete(key) },
      clear: () => { storage.clear() },
    })
    const runtime = await SlotTestRuntime.create()
    const sessions = runtime.sessions
    const opened = vi.fn()
    await sessions.add({ id: 'a', initialOpen: opened })
    await sessions.add({ id: 'b' })
    const b = bench()
    runtime.ctx.provide('layout', b.layout)
    const owner = runtime.ctx.isolate('uiWorkspace').isolate('uiSession')
    owner.provide('uiSession', { sessionStatus: b.status } as never)
    const uiWorkspace = new UiWorkspaceService(
      owner, b.directoryPicker.remote, b.workspaces, sessions, b.view.actions, b.notify,
      createSnapshotStore<number | undefined>(10), b.openEditProject,
    )
    uiWorkspace.openSession(sid('a'))
    const binding = sessions.binding('a')
    expect(sessions.retainInfo(sid('a')).getSnapshot().retainedFacets?.conversation).toBe(1)
    uiWorkspace.openSession(sid('b'))
    expect(sessions.binding('a')).toBe(binding)
    expect(sessions.retainInfo(sid('a')).getSnapshot().retainedFacets?.conversation).toBeUndefined()
    uiWorkspace.openSession(sid('a'))
    expect(sessions.binding('a')).toBe(binding)
    expect(sessions.retainInfo(sid('a')).getSnapshot().retainedFacets?.conversation).toBe(1)
    expect(opened).toHaveBeenCalledOnce()
    await runtime.dispose()
    expect(sessions.retainInfo(sid('a')).getSnapshot().referenceCount).toBe(0)
  })

  it('reconciles recent views from Session and Workspace list changes until disposal', async () => {
    const b = bench({ sessions: sessionState([summary('a'), summary('b'), summary('c')]) })
    const live = (id: string): boolean => b.sessions.retained.some((item, index) => item.reference.sessionId === sid(id)
      && item.release.mock.calls.length === 0 && b.sessions.retain.mock.calls[index]?.[1].source === 'recentViews')
    b.uiWorkspace.openSession(sid('a'))
    b.uiWorkspace.openSession(sid('b'))
    b.uiWorkspace.openSession(sid('c'))
    expect(live('a') && live('b')).toBe(true)
    b.workspaces.list.update(state => ({ ...state, archivedSessionIds: [sid('a')] }))
    expect(live('a')).toBe(false)
    b.sessions.list.set(sessionState([summary('c')]))
    expect(live('b')).toBe(false)
    b.status.set(new Map([[sid('c'), { running: true, pendingInteraction: undefined, completionUnread: false, completionFailed: false }]]))
    await b.ctx.fiber.dispose()
    expect(b.sessions.list.listenersSnapshot()).toHaveLength(0)
    expect(b.workspaces.list.listenersSnapshot()).toHaveLength(0)
    expect(b.status.listenersSnapshot()).toHaveLength(0)
  })

  it('keeps the current panel when retaining the target fails', () => {
    const b = bench()
    b.sessions.retain.mockImplementationOnce(() => { throw new Error('open failed') })
    expect(() => { b.uiWorkspace.openSession(sid('target')) }).toThrow('open failed')
    expect(b.selectPanel).not.toHaveBeenCalled()
  })

  it('releases a newly retained target when Workspace preparation throws', async () => {
    const b = bench({
      workspaces: workspaceState([workspace('a')]),
      sessions: sessionState([], 'pending'),
    })
    b.uiWorkspace.openSession(sid('current'))
    const failure = new Error('preparation failed')

    await expect(b.uiWorkspace.openWorkspace(wid('a'), () => { throw failure })).rejects.toBe(failure)

    expect(b.sessions.retained.map(item => item.reference.sessionId)).toEqual([sid('current'), sid('created-a')])
    expect(b.sessions.retained[0]!.release).not.toHaveBeenCalled()
    expect(b.sessions.retained[1]!.release).toHaveBeenCalledOnce()
  })

  it('opens only the latest Workspace when creation finishes out of order', async () => {
    const b = bench({ workspaces: workspaceState([workspace('a'), workspace('b')]) })
    const first = Promise.withResolvers<SessionId>()
    const second = Promise.withResolvers<SessionId>()
    b.sessions.create.mockImplementation(options => options?.workspaceId === wid('a') ? first.promise : second.promise)
    const prepareA = vi.fn()
    const prepareB = vi.fn()
    const openingA = b.uiWorkspace.openWorkspace(wid('a'), prepareA)
    const openingB = b.uiWorkspace.openWorkspace(wid('b'), prepareB)
    second.resolve(sid('newer'))
    await openingB
    first.resolve(sid('older'))
    await openingA
    expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('newer'), { source: 'mainView', facets: { conversation: true } })
    expect(prepareB).toHaveBeenCalledExactlyOnceWith(sid('newer'))
    expect(prepareA).not.toHaveBeenCalled()
  })

  it('does not reopen a Workspace after a later panel or Session navigation', async () => {
    for (const panel of [true, false]) {
      const b = bench({ workspaces: workspaceState([workspace('a')]) })
      const created = Promise.withResolvers<SessionId>()
      b.sessions.create.mockReturnValueOnce(created.promise)
      const opening = b.uiWorkspace.openWorkspace(wid('a'))
      if (panel) b.layout.selectPanel('other-panel' as MainPanelId)
      else b.uiWorkspace.openSession(sid('chosen'))
      created.resolve(sid('late'))
      await opening
      expect(b.sessions.retain.mock.calls.map(args => args[0])).toEqual(panel ? [] : [sid('chosen')])
    }
  })

  it('does not deliver pending Workspace and fork targets after disposal', async () => {
    for (const kind of ['workspace', 'fork'] as const) {
      const b = bench({ workspaces: workspaceState([workspace('a')]) })
      const created = Promise.withResolvers<SessionId>()
      b.sessions.create.mockReturnValueOnce(created.promise)
      b.sessions.fork.mockReturnValueOnce(created.promise)
      const pending = kind === 'workspace' ? b.uiWorkspace.openWorkspace(wid('a')) : b.uiWorkspace.forkSession(sid('source'))
      await b.ctx.fiber.dispose()
      created.resolve(sid('late'))
      await pending
      expect(b.sessions.retain).not.toHaveBeenCalled()
    }
  })

  it.each(['disposal', 'a later navigation'] as const)('keeps a creation refused after %s silent', async (kind) => {
    const b = bench({ workspaces: workspaceState([workspace('a')]) })
    const created = Promise.withResolvers<SessionId>()
    b.sessions.create.mockReturnValueOnce(created.promise)
    const pending = b.uiWorkspace.openWorkspace(wid('a'))
    if (kind === 'disposal') await b.ctx.fiber.dispose()
    else b.uiWorkspace.openSession(sid('elsewhere'))
    created.reject(new Error('late refusal'))
    await expect(pending).rejects.toThrow('late refusal')
    expect(b.notify).not.toHaveBeenCalled()
  })

  it('ignores a rejected startup selection and stale catalog callbacks after disposal', async () => {
    const created = Promise.withResolvers<SessionId>()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const b = bench({
      workspaces: workspaceState([workspace('a')], [], 'ready'),
      sessions: sessionState([], 'pending'),
      configureSessions: (sessions) => { sessions.create.mockReturnValue(created.promise) },
    })
    const staleReconcile = b.sessions.list.listenersSnapshot()[0]!
    b.sessions.list.set(sessionState())
    await b.ctx.fiber.dispose()
    staleReconcile()
    created.reject(new Error('late failure'))
    await Promise.resolve()

    expect(warning).not.toHaveBeenCalled()
  })

  it('does not run startup selection after a main Session was chosen while catalogs loaded', () => {
    const b = bench()
    b.uiWorkspace.openSession(sid('chosen'))

    b.workspaces.list.set(workspaceState([workspace('a')]))
    b.sessions.list.set(sessionState())

    expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('chosen'), { source: 'mainView', facets: { conversation: true } })
    expect(b.sessions.create).not.toHaveBeenCalled()
  })

  it('forks with title increment without selecting or retaining the child, and rejects failure', async () => {
    const b = bench()
    b.uiWorkspace.openSession(sid('source'))
    b.sessions.retain.mockClear()
    b.selectPanel.mockClear()
    await b.uiWorkspace.forkSession(sid('source'))
    expect(b.sessions.fork).toHaveBeenCalledWith({ sessionId: sid('source'), increaseTitle: true, onCreated: expect.any(Function) as (childId: SessionId) => void })
    expect(b.sessions.retain).not.toHaveBeenCalled()
    b.sessions.fork.mockRejectedValueOnce(new Error('fork failed'))
    await expect(b.uiWorkspace.forkSession(sid('source'))).rejects.toThrow('fork failed')
    expect(b.sessions.retain).not.toHaveBeenCalled()
    expect(b.selectPanel).not.toHaveBeenCalled()
    expect(b.sessions.retained[0]!.release).not.toHaveBeenCalled()
  })

  it.each([undefined, false, true])('forwards migration permission %s without retaining or selecting a Session', async (allowMigration) => {
    const b = bench()
    const onCreated = vi.fn<(childId: SessionId) => void>()
    b.sessions.fork.mockImplementationOnce(async (options) => {
      options.onCreated?.(sid('forked'))
      return sid('forked')
    })
    const options = allowMigration === undefined ? undefined : { allowMigration }

    await expect(b.uiWorkspace.forkSession(sid('source'), onCreated, options)).resolves.toBe(sid('forked'))

    expect(b.sessions.fork).toHaveBeenCalledExactlyOnceWith({
      sessionId: sid('source'), increaseTitle: true, onCreated: expect.any(Function) as (childId: SessionId) => void,
      ...allowMigration === undefined ? {} : { allowMigration },
    })
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(sid('forked'))
    expect(b.sessions.retain).not.toHaveBeenCalled()
    expect(b.selectPanel).not.toHaveBeenCalled()
  })

  it.each([
    ['its Workspace', 'a'],
    ['Ungrouped', ''],
  ])('saves a Manual fork child directly above its source in %s and the flat list', async (_name, key) => {
    const members = [sid('one'), sid('source'), sid('three')]
    const b = bench({
      workspaces: workspaceState(key === '' ? [] : [workspace(wid('a'), members)]),
      sessions: sessionState([
        summary('one', { updatedAt: 3 }), summary('source', { updatedAt: 2 }), summary('three', { updatedAt: 1 }),
      ]),
    })
    b.view.actions.setOrderBy('manual', { [key]: members, [FLAT_SESSION_ORDER_KEY]: members })
    b.sessions.fork.mockImplementationOnce(async (options) => {
      options.onCreated?.(sid('forked'))
      return sid('forked')
    })

    await b.uiWorkspace.forkSession(sid('source'))

    expect(b.view.getSnapshot().sessionOrderByAccount).toMatchObject({
      [key]: ['one', 'forked', 'source', 'three'],
      [FLAT_SESSION_ORDER_KEY]: ['one', 'forked', 'source', 'three'],
    })
  })

  function manualForkBench(options: { pinned?: readonly SessionId[]; flat?: boolean } = {}) {
    const members = [sid('one'), sid('source'), sid('three')]
    const workspaces = workspaceState([workspace(wid('a'), members)])
    const b = bench({
      workspaces: { ...workspaces, pinnedSessionIds: options.pinned ?? [] },
      sessions: sessionState([
        summary('one', { updatedAt: 3 }), summary('source', { updatedAt: 2 }), summary('three', { updatedAt: 1 }),
      ]),
    })
    b.view.actions.setOrderBy('manual', { a: members, [FLAT_SESSION_ORDER_KEY]: members })
    b.sessions.fork.mockImplementationOnce(async (options) => {
      options.onCreated?.(sid('forked'))
      return sid('forked')
    })
    return b
  }

  it('forwards an event cut and places the child above its source', async () => {
    const b = manualForkBench()
    const onCreated = vi.fn<(childId: SessionId) => void>()

    await b.uiWorkspace.forkSession(sid('source'), onCreated, { atSeq: 7 })

    expect(b.sessions.fork).toHaveBeenCalledWith(expect.objectContaining({ sessionId: sid('source'), atSeq: 7 }))
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(sid('forked'))
    expect(b.view.getSnapshot().sessionOrderByAccount.a).toEqual(['one', 'forked', 'source', 'three'])
  })

  it('leads the ordinary rows with a fork of a pinned source in the saved order', async () => {
    const b = manualForkBench({ pinned: [sid('source')] })

    await b.uiWorkspace.forkSession(sid('source'))

    expect(b.view.getSnapshot().sessionOrderByAccount.a).toEqual(['one', 'forked', 'source', 'three'])
  })

  it('keeps a fork position that an order already saves', async () => {
    const b = manualForkBench()
    b.view.actions.setSessionOrder('a', ['forked', 'one', 'source', 'three'], {})

    await b.uiWorkspace.forkSession(sid('source'))

    expect(b.view.getSnapshot().sessionOrderByAccount).toMatchObject({
      a: ['forked', 'one', 'source', 'three'],
      [FLAT_SESSION_ORDER_KEY]: ['one', 'forked', 'source', 'three'],
    })
  })

  it('moves a fork child that is already a member above its source', async () => {
    const b = manualForkBench()
    b.workspaces.list.set(workspaceState([workspace(wid('a'), [sid('one'), sid('source'), sid('three'), sid('forked')])]))
    b.sessions.list.set(sessionState([
      summary('one', { updatedAt: 3 }), summary('source', { updatedAt: 2 }), summary('three', { updatedAt: 1 }),
      summary('forked', { updatedAt: 4 }),
    ]))

    await b.uiWorkspace.forkSession(sid('source'))

    expect(b.view.getSnapshot().sessionOrderByAccount.a).toEqual(['one', 'forked', 'source', 'three'])
  })

  it('leaves an order that does not list the source to the supplementation rule', async () => {
    const b = manualForkBench()
    b.view.actions.setSessionOrder('a', ['one', 'three'], {})
    b.view.actions.setSessionOrder(FLAT_SESSION_ORDER_KEY, ['one', 'three'], {})
    b.sessions.list.set(sessionState([summary('one', { updatedAt: 3 }), summary('three', { updatedAt: 1 })]))

    await b.uiWorkspace.forkSession(sid('source'))

    expect(b.view.getSnapshot().sessionOrderByAccount[FLAT_SESSION_ORDER_KEY]).toEqual(['one', 'three'])
  })

  it.each(['disposal', 'pending Workspace list'] as const)('does not save a fork position after %s', async (kind) => {
    const b = manualForkBench()
    const created = Promise.withResolvers<SessionId>()
    b.sessions.fork.mockReset()
    b.sessions.fork.mockImplementationOnce(async (options) => {
      const childId = await created.promise
      options.onCreated?.(childId)
      return childId
    })
    const before = b.view.getSnapshot().sessionOrderByAccount
    const forking = b.uiWorkspace.forkSession(sid('source'))
    if (kind === 'disposal') await b.ctx.fiber.dispose()
    else b.workspaces.list.set(workspaceState([], [], 'pending'))
    created.resolve(sid('forked'))
    await forking

    expect(b.view.getSnapshot().sessionOrderByAccount).toEqual(before)
  })

  it('leaves Last updated without a saved order when a fork completes', async () => {
    const b = bench({
      workspaces: workspaceState([workspace(wid('a'), [sid('source')])]),
      sessions: sessionState([summary('source')]),
    })
    b.sessions.fork.mockImplementationOnce(async (options) => {
      options.onCreated?.(sid('forked'))
      return sid('forked')
    })

    await b.uiWorkspace.forkSession(sid('source'))

    expect(b.view.getSnapshot()).toMatchObject({ orderBy: 'updated', sessionOrderByAccount: {} })
  })

  it('does not supersede a pending Workspace selection when a sidebar fork completes', async () => {
    const b = bench({ workspaces: workspaceState([workspace('a')]) })
    const created = Promise.withResolvers<SessionId>()
    b.sessions.create.mockReturnValueOnce(created.promise)
    const opening = b.uiWorkspace.openWorkspace(wid('a'))
    await b.uiWorkspace.forkSession(sid('source'))
    created.resolve(sid('chosen'))
    await opening
    expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('chosen'), { source: 'mainView', facets: { conversation: true } })
  })

  it('pins on the Host, then leads the Session in its group and flat saved orders; unpin leaves them', async () => {
    const b = bench({
      workspaces: workspaceState([workspace(wid('a'), [sid('one'), sid('two'), sid('three')])]),
      sessions: sessionState([summary('one', { updatedAt: 3 }), summary('two', { updatedAt: 2 }), summary('three', { updatedAt: 1 })]),
    })
    b.view.actions.setSessionOrder('a', ['one', 'two', 'three'], {})
    await b.uiWorkspace.pinSession(sid('three'))
    expect(b.workspaces.pinCalls).toEqual([sid('three')])
    expect(b.view.getSnapshot().sessionOrderByAccount).toMatchObject({
      a: ['three', 'one', 'two'],
      [FLAT_SESSION_ORDER_KEY]: ['three', 'one', 'two'],
    })
    // Unpin is a Host fact only: the saved positions do not move.
    await b.uiWorkspace.unpinSession(sid('three'))
    expect(b.workspaces.unpinCalls).toEqual([sid('three')])
    expect(b.view.getSnapshot().sessionOrderByAccount.a).toEqual(['three', 'one', 'two'])
    // A rejected pin writes no order.
    b.workspaces.onPin = async () => { throw new Error('pin failed') }
    await expect(b.uiWorkspace.pinSession(sid('one'))).rejects.toThrow('pin failed')
    expect(b.view.getSnapshot().sessionOrderByAccount.a).toEqual(['three', 'one', 'two'])
  })

  it('keeps newer saved orders when a pending pin completes', async () => {
    const b = bench({
      workspaces: workspaceState([workspace('a', [sid('one'), sid('two'), sid('three')])]),
      sessions: sessionState([summary('one', { updatedAt: 3 }), summary('two', { updatedAt: 2 }), summary('three', { updatedAt: 1 })]),
    })
    const pending = Promise.withResolvers<undefined>()
    const hostPin = b.workspaces.onPin
    b.workspaces.onPin = async (sessionId) => { await pending.promise; await hostPin(sessionId) }
    const pin = b.uiWorkspace.pinSession(sid('three'))
    b.view.actions.setSessionOrder('a', ['two', 'one', 'three'], {})
    b.view.actions.setSessionOrder(FLAT_SESSION_ORDER_KEY, ['two', 'one', 'three'], {})
    pending.resolve(undefined)
    await pin
    expect(b.view.getSnapshot().sessionOrderByAccount).toMatchObject({
      a: ['three', 'two', 'one'],
      [FLAT_SESSION_ORDER_KEY]: ['three', 'two', 'one'],
    })
  })

  it('uses the membership current at completion when a Workspace disappears during a pending pin', async () => {
    const b = bench({
      workspaces: workspaceState([workspace('a', [sid('one'), sid('two')])]),
      sessions: sessionState([summary('one', { updatedAt: 2 }), summary('two', { updatedAt: 1 })]),
    })
    const pending = Promise.withResolvers<undefined>()
    const hostPin = b.workspaces.onPin
    b.workspaces.onPin = async (sessionId) => { await pending.promise; await hostPin(sessionId) }
    const pin = b.uiWorkspace.pinSession(sid('two'))
    b.workspaces.list.update(state => ({ ...state, items: [] }))
    pending.resolve(undefined)
    await pin
    expect(b.view.getSnapshot().sessionOrderByAccount).not.toHaveProperty('a')
    expect(b.view.getSnapshot().sessionOrderByAccount).toMatchObject({
      [UNGROUPED_KEY]: ['two', 'one'],
      [FLAT_SESSION_ORDER_KEY]: ['two', 'one'],
    })
  })

  it('keeps saved Workspace members whose summaries are temporarily missing when pinning in Last updated', async () => {
    const b = bench({
      workspaces: workspaceState([workspace('a', [sid('one'), sid('two'), sid('three')])]),
      sessions: sessionState([summary('one', { updatedAt: 3 }), summary('two', { updatedAt: 2 }), summary('three', { updatedAt: 1 })]),
    })
    await b.uiWorkspace.pinSession(sid('one'))
    expect(b.view.getSnapshot().sessionOrderByAccount.a).toEqual(['one', 'two', 'three'])
    b.sessions.list.set(sessionState([summary('one', { updatedAt: 3 }), summary('three', { updatedAt: 1 })]))
    await b.uiWorkspace.pinSession(sid('three'))
    expect(b.view.getSnapshot().orderBy).toBe('updated')
    expect(b.view.getSnapshot().sessionOrderByAccount.a).toEqual(['three', 'one', 'two'])
  })

  it('reuses only an unarchived member blank and coalesces concurrent creation', async () => {
    const b = bench({
      sessions: sessionState([
        summary('stray', { blank: true, cwd: '/w/a' }),
        summary('blank', { blank: true, cwd: '/w/a' }),
        summary('archived', { blank: true, cwd: '/w/b' }),
      ], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('blank')]), workspace('b', [sid('archived')])], [sid('archived')]),
    })
    await expect(b.uiWorkspace.connectWorkspace(wid('a'))).resolves.toBe(sid('blank'))
    expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a'), sessionId: sid('blank') })
    b.sessions.create.mockClear()
    b.sessions.retain.mockClear()
    const created = Promise.withResolvers<SessionId>()
    b.sessions.create.mockReturnValue(created.promise)
    const first = b.uiWorkspace.connectWorkspace(wid('b'))
    const second = b.uiWorkspace.connectWorkspace(wid('b'))
    expect(b.sessions.create).toHaveBeenCalledOnce()
    created.resolve(sid('new'))
    await expect(Promise.all([first, second])).resolves.toEqual([sid('new'), sid('new')])
    await expect(b.uiWorkspace.connectWorkspace(wid('missing'))).rejects.toThrow('unknown workspace')
    expect(b.sessions.retain).not.toHaveBeenCalled()
  })

  it('returns New Session to the Workspace blank that holds its unsent draft', async () => {
    const b = bench({
      sessions: sessionState([summary('blank', { blank: true, cwd: '/w/a' })], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('blank')])]),
    })
    b.uiWorkspace.startSession(wid('a'))
    await vi.waitFor(() => {
      expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a'), sessionId: sid('blank') })
    })
    await vi.waitFor(() => { expect(b.sessions.retain).toHaveBeenCalledWith(sid('blank'), expect.anything()) })
  })

  it('reuses any blank without a requested preset and only a matching blank with one', async () => {
    const b = bench({
      sessions: sessionState([
        summary('creator', { blank: true, cwd: '/w/a', projectionValues: { agentPreset: 'cordis' } }),
        summary('plain', { blank: true, cwd: '/w/a', projectionValues: { agentPreset: 'standard' } }),
      ], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('creator'), sid('plain')])]),
    })
    await expect(b.uiWorkspace.connectWorkspace(wid('a'))).resolves.toBe(sid('creator'))
    await expect(b.uiWorkspace.connectWorkspace(wid('a'), { agentPreset: 'standard' })).resolves.toBe(sid('plain'))
    await expect(b.uiWorkspace.connectWorkspace(wid('a'), { agentPreset: 'ptc' })).resolves.toBe(sid('created-a'))
    expect(b.sessions.create.mock.calls).toEqual([
      [{ workspaceId: wid('a'), sessionId: sid('creator') }],
      [{ workspaceId: wid('a'), sessionId: sid('plain'), agentPreset: 'standard' }],
      [{ workspaceId: wid('a'), agentPreset: 'ptc' }],
    ])
  })

  it('reports a refused explicit Session creation through the Workspace notice', async () => {
    const b = bench({ workspaces: workspaceState([workspace('a')]), sessions: sessionState() })
    // Startup restoration creates its own Session first and stays quiet on failure (pinned above).
    await vi.waitFor(() => { expect(b.sessions.retain).toHaveBeenCalledOnce() })
    b.sessions.retain.mockClear()
    expect(b.notify).not.toHaveBeenCalled()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const refused = new SessionCreateError(new RemoteError(
      'agent-preset/invalid',
      'agent-presets: preset "broken" failed to mount: row "missing-tool" names a plugin that cannot be resolved',
      { agentPreset: 'broken', reason: 'row "missing-tool" names a plugin that cannot be resolved' },
    ), undefined)
    b.sessions.create.mockRejectedValueOnce(refused)
    b.uiWorkspace.startSession(wid('a'))
    await vi.waitFor(() => {
      expect(b.notify).toHaveBeenCalledExactlyOnceWith({
        kind: 'createFailed',
        message: 'agent-preset/invalid: agent-presets: preset "broken" failed to mount: row "missing-tool" names a plugin that cannot be resolved',
      })
    })
    expect(warning).toHaveBeenCalledExactlyOnceWith('new session failed:', refused)
    expect(b.sessions.retain).not.toHaveBeenCalled()

    // The hero picker reaches the same creation through openWorkspace; a
    // failure that is not a Host refusal keeps its own message.
    b.sessions.create.mockRejectedValueOnce(new Error('create failed'))
    await expect(b.uiWorkspace.openWorkspace(wid('a'))).rejects.toThrow('create failed')
    expect(b.notify).toHaveBeenLastCalledWith({ kind: 'createFailed', message: 'create failed' })
    b.sessions.create.mockRejectedValueOnce('rejected without an Error')
    await expect(b.uiWorkspace.openWorkspace(wid('a'))).rejects.toBe('rejected without an Error')
    expect(b.notify).toHaveBeenLastCalledWith({ kind: 'createFailed', message: 'rejected without an Error' })
    expect(b.notify).toHaveBeenCalledTimes(3)
  })

  it('uses only an explicit Workspace or the recent-Workspace policy for new Sessions', async () => {
    const current = summary('current', { cwd: '/w/current-home', updatedAt: 1 })
    const recent = summary('recent', { cwd: '/w/recent-home', updatedAt: 2 })
    const b = bench({
      sessions: sessionState([current, recent]),
      workspaces: workspaceState([
        workspace('old'),
        workspace('current-home', [current.id]),
        workspace('recent-home', [recent.id]),
      ]),
    })
    b.uiWorkspace.startSession(wid('old'))
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenLastCalledWith(sid('created-old'), { source: 'mainView', facets: { conversation: true } })
    })
    b.uiWorkspace.openSession(current.id)
    b.uiWorkspace.startSession()
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenCalledWith(sid('created-current-home'), { source: 'mainView', facets: { conversation: true } })
    })
    // Leaving a non-blank Session keeps it as a recent view after the new main view is retained.
    expect(b.sessions.retain).toHaveBeenLastCalledWith(current.id, { source: 'recentViews' })
    const recentOnly = bench({
      sessions: sessionState([current, recent]),
      workspaces: workspaceState([
        workspace('current-home', [current.id]),
        workspace('recent-home', [recent.id]),
      ]),
    })
    recentOnly.uiWorkspace.startSession()
    await vi.waitFor(() => {
      expect(recentOnly.sessions.retain).toHaveBeenLastCalledWith(sid('created-recent-home'), { source: 'mainView', facets: { conversation: true } })
    })
    b.sessions.create.mockRejectedValueOnce(new Error('create failed'))
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    b.uiWorkspace.startSession(wid('recent-home'))
    await vi.waitFor(() => { expect(warning).toHaveBeenCalledWith('new session failed:', expect.any(Error)) })
    const empty = bench()
    empty.uiWorkspace.startSession()
    expect(empty.selectPanel).toHaveBeenCalledWith(null)

    const missingMember = bench({
      sessions: sessionState(),
      workspaces: workspaceState([
        workspace('older', [sid('missing')], '2026-01-01T00:00:00.000Z'),
        workspace('newer', [], '2026-02-01T00:00:00.000Z'),
      ]),
    })
    missingMember.uiWorkspace.startSession()
    await vi.waitFor(() => {
      expect(missingMember.sessions.create).toHaveBeenCalledWith({ workspaceId: wid('newer') })
    })
  })

  it('opens nothing when a New Session request has no Workspace to open', () => {
    const b = bench()

    b.uiWorkspace.startSession()

    expect(b.selectPanel).toHaveBeenCalledWith(null)
  })

  describe('startSession draft initialization', () => {
    it.each<{ name: string; options: DraftInitializationOptions }>([
      { name: 'plain text', options: { prompt: '草稿 🧭\nsecond line', clearPreviousDraft: true } },
      { name: 'empty text', options: { prompt: '' } },
      { name: 'clear without prompt', options: { clearPreviousDraft: true } },
      { name: 'replace without prompt', options: { whenDraftExists: 'replace' } },
      { name: 'appended text', options: { prompt: 'next', whenDraftExists: 'append' } },
      { name: 'reference-like text', options: { prompt: '🧭 @notes.md' } },
    ])('prepares $name on the retained target before replacing the current selection', async ({ options }) => {
      const backing = persistSelection({})
      const b = bench({ workspaces: workspaceState([workspace('a')]) })
      const opening = vi.spyOn(b.uiWorkspace, 'openWorkspace')
      b.uiWorkspace.openSession(sid('previous'))
      const previous = b.sessions.retained[0]!
      b.selectPanel.mockClear()
      b.sessions.create.mockResolvedValueOnce(sid('actual-target'))
      b.requestDraftInitialization.mockImplementation((binding) => {
        const target = b.sessions.retained[1]!
        expect(binding).toBe(target.reference.binding)
        expect(binding.sessionId).toBe(sid('actual-target'))
        expect(target.release).not.toHaveBeenCalled()
        expect(previous.release).not.toHaveBeenCalled()
        expect(JSON.parse(backing.get('dsh.sessions.current')!)).toEqual({ sessionId: sid('previous') })
        expect(b.selectPanel).not.toHaveBeenCalled()
        return 'applied'
      })

      b.uiWorkspace.startSession(wid('a'), options)
      await lastOpening(opening)

      expect(b.requestDraftInitialization).toHaveBeenCalledExactlyOnceWith(b.sessions.retained[1]!.reference.binding, options)
      expect(b.sessions.binding).toHaveBeenCalledExactlyOnceWith(sid('actual-target'))
      expect(previous.release).toHaveBeenCalledOnce()
      expect(b.sessions.retained[1]!.release).not.toHaveBeenCalled()
      expect(JSON.parse(backing.get('dsh.sessions.current')!)).toEqual({ sessionId: sid('actual-target') })
      expect(b.notify).not.toHaveBeenCalled()
    })

    it.each<DraftInitializationOptions | undefined>([
      undefined, {}, { clearPreviousDraft: false }, { whenDraftExists: 'append' }, { clearPreviousDraft: true, whenDraftExists: 'keep' },
    ])('does not invoke the draft API for options that cannot change text %j', async (options) => {
      const b = bench({ workspaces: workspaceState([workspace('a')]) })
      const opening = vi.spyOn(b.uiWorkspace, 'openWorkspace')

      b.uiWorkspace.startSession(wid('a'), options)
      if (options === undefined) await vi.waitFor(() => { expect(b.sessions.retain).toHaveBeenCalledOnce() })
      else await lastOpening(opening)

      expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('created-a'), { source: 'mainView', facets: { conversation: true } })
      expect(b.sessions.binding).not.toHaveBeenCalled()
      expect(b.requestDraftInitialization).not.toHaveBeenCalled()
      expect(b.notify).not.toHaveBeenCalled()
    })

    it('opens the retained target when its draft is preserved', async () => {
      const backing = persistSelection({})
      const b = bench({ workspaces: workspaceState([workspace('a')]) })
      const opening = vi.spyOn(b.uiWorkspace, 'openWorkspace')
      b.uiWorkspace.openSession(sid('previous'))
      b.requestDraftInitialization.mockReturnValue('preserved')

      b.uiWorkspace.startSession(wid('a'), { prompt: 'keep the existing draft' })
      await lastOpening(opening)

      expect(b.requestDraftInitialization).toHaveBeenCalledExactlyOnceWith(
        b.sessions.retained[1]!.reference.binding, { prompt: 'keep the existing draft' },
      )
      expect(b.sessions.retained[0]!.release).toHaveBeenCalledOnce()
      expect(b.sessions.retained[1]!.release).not.toHaveBeenCalled()
      expect(JSON.parse(backing.get('dsh.sessions.current')!)).toEqual({ sessionId: sid('created-a') })
      expect(b.notify).not.toHaveBeenCalled()
    })

    it('captures prompt text and clear intent before asynchronous Session creation', async () => {
      const b = bench({ workspaces: workspaceState([workspace('a')]) })
      const created = Promise.withResolvers<SessionId>()
      b.sessions.create.mockReturnValueOnce(created.promise)
      const opening = vi.spyOn(b.uiWorkspace, 'openWorkspace')
      const options = {
        prompt: '🧭 @notes.md',
        clearPreviousDraft: true,
      }
      const expected = { ...options }
      b.uiWorkspace.startSession(wid('a'), options)
      const completion = lastOpening(opening)
      expect(b.sessions.create).toHaveBeenCalledOnce()
      expect(b.requestDraftInitialization).not.toHaveBeenCalled()

      options.clearPreviousDraft = false
      options.prompt = 'caller replaced the prompt'
      created.resolve(sid('captured'))
      await completion

      expect(b.requestDraftInitialization).toHaveBeenCalledExactlyOnceWith(
        b.sessions.retained[0]!.reference.binding, expected,
      )
      expect(b.requestDraftInitialization.mock.calls[0]![1]).not.toBe(options)
    })

    it.each(['workspace', 'session', 'panel', 'disposal'] as const)(
      'never initializes a pending target superseded by %s', async (kind) => {
        const b = bench({ workspaces: workspaceState([workspace('a'), workspace('b')]) })
        const created = Promise.withResolvers<SessionId>()
        b.sessions.create.mockReturnValueOnce(created.promise)
        const opening = vi.spyOn(b.uiWorkspace, 'openWorkspace')
        b.uiWorkspace.startSession(wid('a'), { prompt: 'late draft' })
        const completion = lastOpening(opening)
        expect(b.sessions.create).toHaveBeenCalledOnce()
        expect(b.requestDraftInitialization).not.toHaveBeenCalled()

        if (kind === 'workspace') {
          b.uiWorkspace.startSession(wid('b'), { prompt: 'chosen draft' })
          await lastOpening(opening)
        } else if (kind === 'session') b.uiWorkspace.openSession(sid('chosen'))
        else if (kind === 'panel') b.layout.selectPanel('other-panel' as MainPanelId)
        else await b.ctx.fiber.dispose()
        created.resolve(sid('late'))
        await completion

        expect(b.sessions.retained.some(item => item.reference.sessionId === sid('late'))).toBe(false)
        expect(b.sessions.binding).not.toHaveBeenCalledWith(sid('late'))
        if (kind === 'workspace') {
          expect(b.requestDraftInitialization).toHaveBeenCalledExactlyOnceWith(
            b.sessions.retained[0]!.reference.binding, { prompt: 'chosen draft' },
          )
        } else expect(b.requestDraftInitialization).not.toHaveBeenCalled()
        expect(b.notify).not.toHaveBeenCalled()
      },
    )

    it.each(['blocked', 'missing conversation', 'missing binding'] as const)(
      'keeps the previous selection and releases the target after %s', async (failure) => {
        const backing = persistSelection({})
        const b = bench({ workspaces: workspaceState([workspace('a')]), conversation: failure !== 'missing conversation' })
        const opening = vi.spyOn(b.uiWorkspace, 'openWorkspace')
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        b.uiWorkspace.openSession(sid('previous'))
        b.selectPanel.mockClear()
        b.requestDraftInitialization.mockReturnValue('blocked')
        if (failure === 'missing binding') b.sessions.binding.mockReturnValueOnce(undefined)

        b.uiWorkspace.startSession(wid('a'), { prompt: 'unsent' })
        await expect(lastOpening(opening)).rejects.toThrow('Could not fill the draft. Please try again shortly.')

        expect(b.notify).toHaveBeenCalledExactlyOnceWith({
          kind: 'createFailed', message: 'Could not fill the draft. Please try again shortly.',
        })
        expect(warning).toHaveBeenCalledExactlyOnceWith('new session failed:', expect.any(Error))
        expect(b.sessions.retained[0]!.release).not.toHaveBeenCalled()
        expect(b.sessions.retained[1]!.release).toHaveBeenCalledOnce()
        expect(b.sessions.binding(sid('created-a'))).toBeUndefined()
        expect(JSON.parse(backing.get('dsh.sessions.current')!)).toEqual({ sessionId: sid('previous') })
        expect(b.selectPanel).not.toHaveBeenCalled()
        expect(b.requestDraftInitialization).toHaveBeenCalledTimes(failure === 'blocked' ? 1 : 0)
      },
    )

    it('requests a Workspace without clearing the current selection when no Workspace is available', () => {
      const backing = persistSelection({})
      const b = bench()
      b.uiWorkspace.openSession(sid('ungrouped'))
      b.selectPanel.mockClear()

      b.uiWorkspace.startSession(undefined, { prompt: 'unsent' })

      expect(b.notify).toHaveBeenCalledExactlyOnceWith({ kind: 'createFailed', message: 'Choose a workspace first.' })
      expect(b.sessions.create).not.toHaveBeenCalled()
      expect(b.requestDraftInitialization).not.toHaveBeenCalled()
      expect(b.sessions.retained[0]!.release).not.toHaveBeenCalled()
      expect(JSON.parse(backing.get('dsh.sessions.current')!)).toEqual({ sessionId: sid('ungrouped') })
      expect(b.selectPanel).not.toHaveBeenCalled()
    })

    it('reports an unknown explicit Workspace without preparing a draft or changing selection', async () => {
      const backing = persistSelection({})
      const b = bench()
      const opening = vi.spyOn(b.uiWorkspace, 'openWorkspace')
      const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      b.uiWorkspace.openSession(sid('previous'))
      b.selectPanel.mockClear()

      b.uiWorkspace.startSession(wid('missing'), { prompt: 'unsent' })
      await expect(lastOpening(opening)).rejects.toThrow('unknown workspace missing')

      expect(b.notify).toHaveBeenCalledExactlyOnceWith({
        kind: 'createFailed', message: 'uiWorkspace.connectWorkspace: unknown workspace missing',
      })
      expect(warning).toHaveBeenCalledExactlyOnceWith('new session failed:', expect.any(Error))
      expect(b.requestDraftInitialization).not.toHaveBeenCalled()
      expect(b.sessions.retained).toHaveLength(1)
      expect(b.sessions.retained[0]!.release).not.toHaveBeenCalled()
      expect(JSON.parse(backing.get('dsh.sessions.current')!)).toEqual({ sessionId: sid('previous') })
      expect(b.selectPanel).not.toHaveBeenCalled()
    })
  })

  it('releases a prepared Workspace target when synchronous preparation supersedes it', async () => {
    const b = bench({ workspaces: workspaceState([workspace('a')]) })

    await b.uiWorkspace.openWorkspace(wid('a'), () => {
      b.uiWorkspace.openSession(sid('override'))
    })

    expect(b.sessions.retained.map(item => item.reference.sessionId)).toEqual([
      sid('created-a'), sid('override'),
    ])
    expect(b.sessions.retained[0]!.release).toHaveBeenCalledOnce()
    expect(b.sessions.retained[1]!.release).not.toHaveBeenCalled()
  })

  it('opens the most recent Workspace after both startup catalogs become ready', async () => {
    const b = bench()
    b.workspaces.list.set(workspaceState([
      workspace('newest', [], '2026-03-01T00:00:00.000Z'),
      workspace('same-time', [], '2026-03-01T00:00:00.000Z'),
      workspace('older', [], '2026-01-01T00:00:00.000Z'),
    ]))
    b.sessions.list.set(sessionState())
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenCalledWith(sid('created-newest'), { source: 'mainView', facets: { conversation: true } })
    })
  })

  it('uses catalog order for Workspace connects without reading the saved selection', async () => {
    persistSelection({ sessionId: sid('saved') })
    const b = bench({
      sessions: sessionState([
        summary('first', { blank: true, cwd: '/w/a' }),
        summary('saved', { blank: true, cwd: '/w/a' }),
      ], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('first'), sid('saved')])]),
    })
    await expect(b.uiWorkspace.connectWorkspace(wid('a'))).resolves.toBe(sid('first'))
  })

  it.each([
    { archived: true, cwd: '/w/a' },
    { archived: false, cwd: '/other' },
  ])('does not reclaim an ineligible saved blank: %j', async ({ archived, cwd }) => {
    persistSelection({ sessionId: sid('saved') })
    const b = bench({
      sessions: sessionState([summary('saved', { blank: true, cwd })]),
      workspaces: workspaceState([workspace('a', [sid('saved')])], archived ? [sid('saved')] : []),
    })
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('created-a'), { source: 'mainView', facets: { conversation: true } })
    })
    expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a') })
  })

  it('restores a saved ungrouped blank directly', () => {
    persistSelection({ sessionId: sid('saved') })
    const b = bench({
      sessions: sessionState([summary('saved', { blank: true })]),
      workspaces: workspaceState(),
    })
    expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('saved'), { source: 'mainView', facets: { conversation: true } })
    expect(b.sessions.create).not.toHaveBeenCalled()
  })

  it('reclaims the saved blank before opening history, even when another blank is listed first', async () => {
    persistSelection({ sessionId: sid('saved') })
    const acquired = Promise.withResolvers<SessionId>()
    const b = bench({
      sessions: sessionState([
        summary('other', { blank: true, cwd: '/w/a' }),
        summary('saved', { blank: true, cwd: '/w/a' }),
      ]),
      workspaces: workspaceState([workspace('a', [sid('other'), sid('saved')])]),
      configureSessions: (sessions) => { sessions.create.mockReturnValue(acquired.promise) },
    })
    await vi.waitFor(() => {
      expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a'), sessionId: sid('saved') })
    })
    expect(b.sessions.retain).not.toHaveBeenCalled()
    acquired.resolve(sid('saved'))
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('saved'), { source: 'mainView', facets: { conversation: true } })
    })
  })

  it.each(['saved', 'workspace'])('opens the Session the Host returns for the selected %s blank', async (source) => {
    if (source === 'saved') persistSelection({ sessionId: sid('held') })
    const b = bench({
      sessions: sessionState([
        summary('held', { blank: true, cwd: '/w/a' }),
        summary('free', { blank: true, cwd: '/w/a' }),
      ], source === 'saved' ? 'ready' : 'pending'),
      workspaces: workspaceState([workspace('a', [sid('held'), sid('free')])]),
      configureSessions: (sessions) => { sessions.create.mockResolvedValueOnce(sid('created-a')) },
    })
    if (source === 'saved') {
      await vi.waitFor(() => {
        expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('created-a'), { source: 'mainView', facets: { conversation: true } })
      })
    } else {
      await expect(b.uiWorkspace.connectWorkspace(wid('a'))).resolves.toBe(sid('created-a'))
    }
    expect(b.sessions.create.mock.calls).toEqual([[{ workspaceId: wid('a'), sessionId: sid('held') }]])
  })

  it('reloads the projections of a blank the Host declined so a stale blank row is corrected', async () => {
    const b = bench({
      sessions: sessionState([summary('stale', { blank: true, cwd: '/w/a' })], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('stale')])]),
      configureSessions: (sessions) => { sessions.create.mockResolvedValueOnce(sid('fresh')) },
    })

    await expect(b.uiWorkspace.connectWorkspace(wid('a'))).resolves.toBe(sid('fresh'))

    expect(b.sessions.refreshProjections).toHaveBeenCalledExactlyOnceWith(sid('stale'))
  })

  it('leaves the projections of a reused blank to its own follow', async () => {
    const b = bench({
      sessions: sessionState([summary('blank', { blank: true, cwd: '/w/a' })], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('blank')])]),
    })

    await expect(b.uiWorkspace.connectWorkspace(wid('a'))).resolves.toBe(sid('blank'))

    expect(b.sessions.refreshProjections).not.toHaveBeenCalled()
  })

  it('reports a failed projection reload of a declined blank without failing the connection', async () => {
    const failure = new Error('projection reader crashed')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const b = bench({
      sessions: sessionState([summary('stale', { blank: true, cwd: '/w/a' })], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('stale')])]),
      configureSessions: (sessions) => {
        sessions.create.mockResolvedValueOnce(sid('fresh'))
        sessions.refreshProjections.mockRejectedValueOnce(failure)
      },
    })

    await expect(b.uiWorkspace.connectWorkspace(wid('a'))).resolves.toBe(sid('fresh'))

    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledExactlyOnceWith('declined blank Session projection reload failed:', failure)
    })
  })

  it('restores a saved blank under the preset it recorded', async () => {
    persistSelection({ sessionId: sid('saved') })
    const b = bench({
      sessions: sessionState([summary('saved', { blank: true, cwd: '/w/a', projectionValues: { agentPreset: 'ptc' } })]),
      workspaces: workspaceState([workspace('a', [sid('saved')])]),
    })
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('saved'), { source: 'mainView', facets: { conversation: true } })
    })
    expect(b.sessions.create.mock.calls).toEqual([[{ workspaceId: wid('a'), sessionId: sid('saved'), agentPreset: 'ptc' }]])
  })

  it('restores a saved blank under the preset its log recorded when the listed value lags', async () => {
    persistSelection({ sessionId: sid('saved') })
    const b = bench({
      sessions: sessionState([summary('saved', { blank: true, cwd: '/w/a', projectionValues: { agentPreset: 'standard' } })]),
      workspaces: workspaceState([workspace('a', [sid('saved')])]),
      configureSessions: (sessions) => {
        sessions.refreshProjections.mockImplementation(async (id) => {
          sessions.list.update(state => ({
            ...state,
            byId: { ...state.byId, [id]: { ...state.byId[id]!, projectionValues: { agentPreset: 'ptc' } } },
          }))
        })
      },
    })
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('saved'), { source: 'mainView', facets: { conversation: true } })
    })
    expect(b.sessions.refreshProjections).toHaveBeenCalledExactlyOnceWith(sid('saved'))
    expect(b.sessions.create.mock.calls).toEqual([[{ workspaceId: wid('a'), sessionId: sid('saved'), agentPreset: 'ptc' }]])
  })

  it.each(['agent-preset/not-found', 'agent-preset/invalid'] as const)(
    'restores a saved blank under the default when its recorded preset fails with %s',
    async (code) => {
      persistSelection({ sessionId: sid('saved') })
      const b = bench({
        sessions: sessionState([summary('saved', { blank: true, cwd: '/w/a', projectionValues: { agentPreset: 'liangshen' } })]),
        workspaces: workspaceState([workspace('a', [sid('saved')])]),
        configureSessions: (sessions) => {
          const refusal = code === 'agent-preset/not-found'
            ? new RemoteError(code, 'unknown preset', { agentPreset: 'liangshen', available: ['standard'] })
            : new RemoteError(code, 'activation failed', { agentPreset: 'liangshen', reason: 'activation failed' })
          sessions.create.mockRejectedValueOnce(new SessionCreateError(refusal, sid('saved')))
        },
      })
      await vi.waitFor(() => {
        expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('saved'), { source: 'mainView', facets: { conversation: true } })
      })
      expect(b.sessions.create.mock.calls).toEqual([
        [{ workspaceId: wid('a'), sessionId: sid('saved'), agentPreset: 'liangshen' }],
        [{ workspaceId: wid('a'), sessionId: sid('saved') }],
      ])
      expect(b.notify).not.toHaveBeenCalled()
    },
  )

  it('does not retry a saved blank restoration refused for another reason', async () => {
    persistSelection({ sessionId: sid('saved') })
    const refused = new SessionCreateError(new RemoteError('gateway/internal', 'read failed', {}), sid('saved'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const b = bench({
      sessions: sessionState([summary('saved', { blank: true, cwd: '/w/a', projectionValues: { agentPreset: 'ptc' } })]),
      workspaces: workspaceState([workspace('a', [sid('saved')])]),
      configureSessions: (sessions) => { sessions.create.mockRejectedValueOnce(refused) },
    })
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('initial Session restoration failed:', refused) })
    expect(b.sessions.create).toHaveBeenCalledOnce()
    expect(b.sessions.retain).not.toHaveBeenCalled()
  })

  it('requests the New Session preset from the Host with the reusable blank', async () => {
    const b = bench({
      sessions: sessionState([summary('blank', { blank: true, cwd: '/w/a' })], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('blank')])]),
    })
    b.uiWorkspace.startSession(wid('a'), { agentPreset: 'ptc' })
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('blank'), { source: 'mainView', facets: { conversation: true } })
    })
    expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a'), sessionId: sid('blank'), agentPreset: 'ptc' })
  })

  it('coalesces only Workspace connections that request the same preset', async () => {
    const acquired = Promise.withResolvers<SessionId>()
    const b = bench({
      sessions: sessionState([summary('blank', { blank: true, cwd: '/w/a' })], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('blank')])]),
      configureSessions: (sessions) => { sessions.create.mockReturnValue(acquired.promise) },
    })
    const plain = b.uiWorkspace.connectWorkspace(wid('a'))
    const creator = b.uiWorkspace.connectWorkspace(wid('a'), { agentPreset: 'ptc' })
    const again = b.uiWorkspace.connectWorkspace(wid('a'), { agentPreset: 'ptc' })
    expect(b.sessions.create.mock.calls).toEqual([
      [{ workspaceId: wid('a'), sessionId: sid('blank') }],
      [{ workspaceId: wid('a'), sessionId: sid('blank'), agentPreset: 'ptc' }],
    ])
    acquired.resolve(sid('blank'))
    await expect(Promise.all([plain, creator, again])).resolves.toEqual([sid('blank'), sid('blank'), sid('blank')])
  })

  it('does not join an earlier Workspace connection that a different preset request superseded', async () => {
    const earliest = Promise.withResolvers<SessionId>()
    const b = bench({
      sessions: sessionState([summary('blank', { blank: true, cwd: '/w/a' })], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('blank')])]),
      configureSessions: (sessions) => { sessions.create.mockReturnValueOnce(earliest.promise) },
    })
    const plain = b.uiWorkspace.connectWorkspace(wid('a'))
    const creator = b.uiWorkspace.connectWorkspace(wid('a'), { agentPreset: 'ptc' })
    const latest = b.uiWorkspace.connectWorkspace(wid('a'))
    expect(b.sessions.create.mock.calls).toEqual([
      [{ workspaceId: wid('a'), sessionId: sid('blank') }],
      [{ workspaceId: wid('a'), sessionId: sid('blank'), agentPreset: 'ptc' }],
      [{ workspaceId: wid('a'), sessionId: sid('blank') }],
    ])
    earliest.resolve(sid('blank'))
    await expect(Promise.all([plain, creator, latest])).resolves.toEqual([sid('blank'), sid('blank'), sid('blank')])
  })

  it('asks the dialog entry for the Edit workspace dialog of one Workspace', () => {
    const b = bench()
    b.uiWorkspace.editProject(wid('a'))
    expect(b.openEditProject).toHaveBeenCalledExactlyOnceWith(wid('a'))
  })

  it('names a reusable blank by the main folder the environment list holds, ahead of the Workspace row', async () => {
    const options = {
      sessions: sessionState([
        summary('row-blank', { blank: true, cwd: '/w/a' }), summary('moved-blank', { blank: true, cwd: '/w/moved' }),
      ], 'pending'),
      // The Workspace row still carries the previous main folder.
      workspaces: workspaceState([workspace('a', [sid('row-blank'), sid('moved-blank')])]),
    } satisfies BenchOptions
    const ahead = bench({ ...options, environments: [environment('env-a', ['/w/moved', '/w/a'])] })
    await expect(ahead.uiWorkspace.connectWorkspace(wid('a'))).resolves.toBe(sid('moved-blank'))
    expect(ahead.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a'), sessionId: sid('moved-blank') })
    // While the list does not hold the Workspace's environment, the row's path is the main folder.
    const unlisted = bench({ ...options, environments: [environment('env-other', ['/w/moved'])] })
    await expect(unlisted.uiWorkspace.connectWorkspace(wid('a'))).resolves.toBe(sid('row-blank'))
    expect(unlisted.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a'), sessionId: sid('row-blank') })
  })

  it('restores a saved blank only while it was created in the main folder the environment list holds', async () => {
    persistSelection({ sessionId: sid('saved') })
    const b = bench({
      sessions: sessionState([summary('saved', { blank: true, cwd: '/w/a' })]),
      workspaces: workspaceState([workspace('a', [sid('saved')])]),
      environments: [environment('env-a', ['/w/moved', '/w/a'])],
    })
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('created-a'), { source: 'mainView', facets: { conversation: true } })
    })
    // The Host refuses to reuse a blank from another directory than the request starts in, so the saved one is not named.
    expect(b.sessions.create.mock.calls).toEqual([[{ workspaceId: wid('a') }]])
  })

  describe('realignBlank', () => {
    /** Workspaces `a` (environment `env-a`, row path `/w/a`) and `b`; the main view shows the given Session. */
    function realignBench(
      shown: SessionSummary | undefined,
      options: { readonly listedIn?: 'a' | 'b'; readonly open?: boolean; readonly environments?: readonly EnvironmentView[] } = {},
    ) {
      const members = shown === undefined ? [] : [shown.id]
      const b = bench({
        sessions: sessionState(shown === undefined ? [] : [shown], 'pending'),
        workspaces: workspaceState([
          workspace('a', options.listedIn === 'b' ? [] : members), workspace('b', options.listedIn === 'b' ? members : []),
        ]),
        environments: options.environments ?? [environment('env-a', ['/w/moved', '/w/a'])],
      })
      if (options.open !== false) b.uiWorkspace.openSession(shown?.id ?? sid('unlisted'))
      b.sessions.retain.mockClear()
      return b
    }

    it.each<[string, SessionSummary | undefined, Parameters<typeof realignBench>[1], string]>([
      ['nothing is shown in the main view', summary('blank', { blank: true, cwd: '/w/a' }), { open: false }, 'a'],
      ['the shown Session is not listed', undefined, {}, 'a'],
      ['the shown Session is not blank', summary('history', { cwd: '/w/a' }), {}, 'a'],
      ['another Workspace lists the shown blank', summary('blank', { blank: true, cwd: '/w/a' }), { listedIn: 'b' }, 'a'],
      ['the Workspace is not listed', summary('blank', { blank: true, cwd: '/w/a' }), {}, 'gone'],
      ['the shown blank was created in the main folder', summary('blank', { blank: true, cwd: '/w/moved' }), {}, 'a'],
      ['the list holds no environment for the Workspace and the blank was created in the row\'s path', summary('blank', {
        blank: true, cwd: '/w/a',
      }), { environments: [] }, 'a'],
    ])('keeps the New Session page when %s', async (_case, shown, options, workspaceId) => {
      const b = realignBench(shown, options)
      b.uiWorkspace.realignBlank(wid(workspaceId))
      await setImmediate()
      expect(b.sessions.create).not.toHaveBeenCalled()
      expect(b.sessions.retain).not.toHaveBeenCalled()
    })

    it('opens a blank Session in the new main folder while the Workspace row still holds the previous path', async () => {
      const b = realignBench(summary('blank', { blank: true, cwd: '/w/a' }))
      b.uiWorkspace.realignBlank(wid('a'))
      await vi.waitFor(() => {
        expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('created-a'), { source: 'mainView', facets: { conversation: true } })
      })
      // The blank created in the previous main folder is not named for reuse.
      expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a') })
    })

    it('runs the replacement under the preset listed for the replaced blank', async () => {
      const b = realignBench(summary('blank', { blank: true, cwd: '/w/a', projectionValues: { agentPreset: 'ptc' } }))
      b.uiWorkspace.realignBlank(wid('a'))
      await vi.waitFor(() => { expect(b.sessions.retain).toHaveBeenCalledOnce() })
      expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a'), agentPreset: 'ptc' })
    })

    it('reports a failed replacement through the Workspace notice and the console', async () => {
      const b = realignBench(summary('blank', { blank: true, cwd: '/w/a' }))
      const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const failure = new Error('host offline')
      b.sessions.create.mockRejectedValueOnce(failure)
      b.uiWorkspace.realignBlank(wid('a'))
      await vi.waitFor(() => { expect(warning).toHaveBeenCalledExactlyOnceWith('new session realignment failed:', failure) })
      expect(b.notify).toHaveBeenCalledExactlyOnceWith({ kind: 'createFailed', message: 'host offline' })
      expect(b.sessions.retain).not.toHaveBeenCalled()
    })
  })

  it.each(['workspace', 'panel'])('does not let saved blank restoration replace a later %s navigation', async (target) => {
    persistSelection({ sessionId: sid('saved') })
    const acquired = Promise.withResolvers<SessionId>()
    const created = Promise.withResolvers<SessionId>()
    const acquisitionDone = vi.fn()
    const b = bench({
      sessions: sessionState([summary('saved', { blank: true, cwd: '/w/a' })]),
      workspaces: workspaceState([workspace('a', [sid('saved')]), workspace('b')]),
      configureSessions: (sessions) => {
        sessions.create.mockImplementation(options => options?.sessionId === sid('saved')
          ? acquired.promise.then((id) => { acquisitionDone(); return id }) : created.promise)
      },
    })
    const opening = target === 'workspace' ? b.uiWorkspace.openWorkspace(wid('b')) : undefined
    if (target === 'panel') b.layout.selectPanel('other-panel' as MainPanelId)
    acquired.resolve(sid('saved'))
    await vi.waitFor(() => { expect(acquisitionDone).toHaveBeenCalledOnce() })
    expect(b.sessions.retain).not.toHaveBeenCalled()
    created.resolve(sid('created-b'))
    await opening
    expect(b.sessions.retain.mock.calls.map(([id]) => id)).toEqual(target === 'workspace' ? [sid('created-b')] : [])
  })

  it('coalesces overlapping blank acquisitions before starting history', async () => {
    const acquired = Promise.withResolvers<SessionId>()
    const b = bench({
      sessions: sessionState([summary('blank', { blank: true, cwd: '/w/a' })], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('blank')])]),
      configureSessions: (sessions) => { sessions.create.mockReturnValue(acquired.promise) },
    })
    const first = b.uiWorkspace.connectWorkspace(wid('a'))
    const second = b.uiWorkspace.connectWorkspace(wid('a'))
    expect(b.sessions.create).toHaveBeenCalledOnce()
    acquired.resolve(sid('blank'))
    await expect(Promise.all([first, second])).resolves.toEqual([sid('blank'), sid('blank')])
  })

  it.each([
    new Error('filesystem denied'),
    'failed transport',
    new SessionCreateError(new RemoteError('gateway/internal', 'read failed', {}), sid('blank')),
  ])('does not replace a blank after a non-contention failure: %s', async (error) => {
    const b = bench({
      sessions: sessionState([summary('blank', { blank: true, cwd: '/w/a' })], 'pending'),
      workspaces: workspaceState([workspace('a', [sid('blank')])]),
      configureSessions: (sessions) => { sessions.create.mockRejectedValue(error) },
    })
    await expect(b.uiWorkspace.connectWorkspace(wid('a'))).rejects.toBe(error)
    expect(b.sessions.create).toHaveBeenCalledOnce()
    expect(b.sessions.retain).not.toHaveBeenCalled()
  })

  it('waits for a new catalog before retrying failed startup blank acquisition', async () => {
    persistSelection({ sessionId: sid('blank') })
    const failure = new Error('read failed')
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const b = bench({
      sessions: sessionState([summary('blank', { blank: true, cwd: '/w/a' })]),
      workspaces: workspaceState([workspace('a', [sid('blank')])]),
      configureSessions: (sessions) => { sessions.create.mockRejectedValueOnce(failure) },
    })
    await vi.waitFor(() => {
      expect(warning).toHaveBeenCalledWith('initial Session restoration failed:', failure)
    })
    expect(b.sessions.retain).not.toHaveBeenCalled()
    b.sessions.list.set(b.sessions.list.getSnapshot())
    await vi.waitFor(() => {
      expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(sid('blank'), { source: 'mainView', facets: { conversation: true } })
    })
  })

  it('keeps an explicit creation failure visible after a failed startup and a catalog update', async () => {
    const startupFailure = new Error('startup failed')
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const creating = Promise.withResolvers<undefined>()
    const created = Promise.withResolvers<SessionId>()
    const b = bench({
      sessions: sessionState(),
      workspaces: workspaceState([workspace('a')]),
      configureSessions: (sessions) => {
        sessions.create.mockRejectedValueOnce(startupFailure).mockImplementationOnce(() => {
          creating.resolve(undefined)
          return created.promise
        })
      },
    })
    await vi.waitFor(() => {
      expect(warning).toHaveBeenCalledExactlyOnceWith('initial Session restoration failed:', startupFailure)
    })

    b.uiWorkspace.startSession(wid('a'))
    await creating.promise
    b.sessions.list.set(sessionState([summary('creating', { blank: true, cwd: '/w/a' })]))
    created.reject(new Error('creation refused'))

    await vi.waitFor(() => {
      expect(b.notify).toHaveBeenCalledExactlyOnceWith({ kind: 'createFailed', message: 'creation refused' })
    })
    expect(b.sessions.create).toHaveBeenCalledTimes(2)
    expect(b.sessions.retain).not.toHaveBeenCalled()
    expect(warning.mock.calls).toEqual([
      ['initial Session restoration failed:', startupFailure],
      ['new session failed:', expect.any(Error)],
    ])
  })

  it('settles empty startup without creating a Session on later catalog updates', () => {
    const b = bench({ sessions: sessionState(), workspaces: workspaceState() })
    b.workspaces.list.set(workspaceState([workspace('a')]))
    expect(b.sessions.create).not.toHaveBeenCalled()
  })

  it('opens a fresh blank of the Workspace when a catalog update archives the selected blank', async () => {
    const b = bench()
    b.uiWorkspace.openSession(sid('blank'))
    b.workspaces.list.set(workspaceState([workspace('a', [sid('blank')])], [sid('blank')]))
    expect(b.sessions.retained[0]!.release).toHaveBeenCalledOnce()
    // The archived blank is not reused, so the Workspace gets another one.
    await vi.waitFor(() => { expect(b.sessions.retain).toHaveBeenLastCalledWith(sid('created-a'), expect.anything()) })
    expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a') })
  })

  it('does not let a pending startup Workspace replace a manual Session selection', async () => {
    const created = Promise.withResolvers<SessionId>()
    const b = bench({
      workspaces: workspaceState([workspace('a')]),
      sessions: sessionState(),
      configureSessions: (sessions) => { sessions.create.mockReturnValue(created.promise) },
    })
    b.uiWorkspace.openSession(sid('chosen'))

    created.resolve(sid('automatic'))
    await b.uiWorkspace.connectWorkspace(wid('a'))

    expect(b.sessions.retain.mock.calls.map(([target]) => target)).toEqual([sid('chosen')])
  })

  it('keeps a chosen panel and pending navigation when initial connection finishes', async () => {
    const created = Promise.withResolvers<SessionId>()
    const b = bench({
      workspaces: workspaceState([workspace('a')]),
      sessions: sessionState(),
      configureSessions: (sessions) => { sessions.create.mockReturnValueOnce(created.promise) },
    })
    const panel = 'other-panel' as MainPanelId
    b.layout.selectPanel(panel)
    const navigation = b.layout.beginNavigation()
    created.resolve(sid('restored'))
    await b.uiWorkspace.connectWorkspace(wid('a'))
    expect(b.sessions.retained).toHaveLength(0)
    expect(b.selectPanel.mock.calls).toEqual([[panel]])
    expect(navigation.aborted).toBe(false)
  })

  it('keeps a chosen panel when the saved target becomes discoverable', () => {
    const saved = sid('saved')
    persistSelection({ sessionId: saved })
    const b = bench({ workspaces: workspaceState(), sessions: sessionState([], 'pending') })
    const panel = 'other-panel' as MainPanelId
    b.layout.selectPanel(panel)
    b.sessions.list.set(sessionState([summary('saved')]))
    expect(b.sessions.retained[0]!.reference.sessionId).toBe(saved)
    expect(b.selectPanel.mock.calls).toEqual([[panel]])
  })

  it('restores a persisted subagent address without a parent catalog', () => {
    const address: SubagentAddress = {
      parentSessionId: sid('parent'),
      childSessionId: sid('child'),
      mode: 'continuable',
    }
    persistSelection({ sessionId: address.childSessionId, subagentAddress: address })

    const b = bench({
      workspaces: workspaceState(),
      sessions: sessionState(),
    })

    expect(b.sessions.retain).toHaveBeenCalledExactlyOnceWith(address, { source: 'mainView', facets: { conversation: true } })
    expect(b.sessions.refreshProjections).not.toHaveBeenCalled()
  })

  it('persists a catalog-resolved address after string subagent navigation', () => {
    const address: SubagentAddress = {
      parentSessionId: sid('parent'),
      childSessionId: sid('child'),
      mode: 'continuable',
    }
    const backing = persistSelection({})
    const b = bench({
      configureSessions: (sessions) => { sessions.subagentAddress.mockReturnValue(address) },
    })

    b.uiWorkspace.openSession(address.childSessionId)

    expect(JSON.parse(backing.get('dsh.sessions.current')!)).toEqual({
      sessionId: address.childSessionId,
      subagentAddress: address,
    })
  })

  it('reports and retries a failed persisted Session restoration', async () => {
    const failure = new Error('restore failed')
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const sessions = sessionState([summary('saved')])
    persistSelection({ sessionId: sid('saved') })
    const b = bench({
      workspaces: workspaceState(),
      sessions,
      configureSessions: (face) => {
        face.retain.mockImplementationOnce(() => { throw failure })
      },
    })

    await vi.waitFor(() => {
      expect(warning).toHaveBeenCalledWith('initial Session restoration failed:', failure)
    })
    b.sessions.list.set(sessions)

    expect(b.sessions.retain).toHaveBeenCalledTimes(2)
    expect(b.sessions.retained).toHaveLength(1)
    expect(b.sessions.retained[0]!.reference.sessionId).toBe(sid('saved'))
  })

  it('clears a selected Session when an external archive snapshot arrives', () => {
    const b = bench()
    b.uiWorkspace.openSession(sid('current'))

    b.workspaces.list.set(workspaceState([], [sid('current')]))

    expect(b.sessions.retained[0]!.release).toHaveBeenCalledOnce()
    expect(b.selectPanel).toHaveBeenCalledTimes(2)
  })

  it('clears a selected Session, or a subagent view inside it, while it is being deleted', () => {
    const b = bench()
    b.uiWorkspace.openSession(sid('current'))
    b.workspaces.list.set({ ...workspaceState(), deletingSessionIds: [sid('other')] })
    expect(b.sessions.retained[0]!.release).not.toHaveBeenCalled()

    b.workspaces.list.set({ ...workspaceState(), deletingSessionIds: [sid('current')] })
    expect(b.sessions.retained[0]!.release).toHaveBeenCalledOnce()
    expect(b.selectPanel).toHaveBeenCalledTimes(2)

    b.uiWorkspace.openSession({ parentSessionId: sid('root'), childSessionId: sid('child'), mode: 'continuable' })
    b.workspaces.list.set({ ...workspaceState(), deletingSessionIds: [sid('root'), sid('child')] })
    expect(b.sessions.retained[1]!.release).toHaveBeenCalledOnce()
  })

  it('clears the main view when the open Session reports that the Host no longer stores it', () => {
    const b = bench()
    b.uiWorkspace.openSession(sid('current'))
    b.sessions.retained[0]!.snapshot.set({ openState: 'error', openError: { code: 'session/not-found' } })
    expect(b.sessions.retained[0]!.release).toHaveBeenCalledOnce()
    expect(b.selectPanel).toHaveBeenCalledTimes(2)

    b.uiWorkspace.openSession(sid('other'))
    b.sessions.retained[1]!.snapshot.set({ openState: 'error', openError: { code: 'session/not-found' } })
    expect(b.sessions.retained[1]!.release).toHaveBeenCalledOnce()
    // A failure other than a missing Session keeps the view and its open error.
    b.uiWorkspace.openSession(sid('broken'))
    b.sessions.retained[2]!.snapshot.set({ openState: 'error', openError: { code: 'gateway/internal' } })
    expect(b.sessions.retained[2]!.release).not.toHaveBeenCalled()
    // A stale report from a reference already replaced does not clear the current view.
    b.sessions.retained[1]!.snapshot.set({ openState: 'error', openError: { code: 'session/not-found' } })
    expect(b.sessions.retained[2]!.release).not.toHaveBeenCalled()
  })

  it('forwards deletion and clears the selection only when the deletion removed the selected Session', async () => {
    const b = bench()
    b.uiWorkspace.openSession(sid('current'))
    b.workspaces.deleteSession.mockResolvedValueOnce([sid('other')])
    await expect(b.uiWorkspace.deleteSession(sid('other'))).resolves.toEqual([sid('other')])
    expect(b.sessions.retained[0]!.release).not.toHaveBeenCalled()

    b.workspaces.deleteSession.mockResolvedValueOnce([sid('root'), sid('current')])
    await expect(b.uiWorkspace.deleteSession(sid('root'))).resolves.toEqual([sid('root'), sid('current')])
    expect(b.workspaces.deleteSession).toHaveBeenLastCalledWith(sid('root'))
    expect(b.sessions.retained[0]!.release).toHaveBeenCalledOnce()
    // Nothing is selected any more, so a later deletion clears nothing.
    await expect(b.uiWorkspace.deleteSession(sid('current'))).resolves.toEqual([sid('current')])
    expect(b.selectPanel).toHaveBeenCalledTimes(2)

    b.workspaces.deleteSession.mockRejectedValueOnce(new Error('delete refused'))
    await expect(b.uiWorkspace.deleteSession(sid('current'))).rejects.toThrow('delete refused')
  })

  it('clears a selected Session after archiving it without an intervening snapshot', async () => {
    const b = bench()
    b.workspaces.onArchive = async () => {}
    b.uiWorkspace.openSession(sid('current'))

    await b.uiWorkspace.archiveSession(sid('current'))

    expect(b.sessions.retained[0]!.release).toHaveBeenCalledOnce()
    expect(b.selectPanel).toHaveBeenCalledTimes(2)
  })

  it('opens the Workspace blank after archiving or deleting the selected Session, and stays empty without a Workspace', async () => {
    const sessions = sessionState([
      summary('current'), summary('next'),
      summary('blank', { blank: true, cwd: '/w/a' }),
    ])
    const workspaces = workspaceState([workspace('a', [sid('current'), sid('next'), sid('blank')])])
    const b = bench({ sessions: { ...sessions, phase: 'pending' } })
    b.workspaces.onArchive = async () => {}
    // Selecting before the lists are ready leaves startup restoration nothing to open.
    b.uiWorkspace.openSession(sid('current'))
    b.sessions.list.set(sessions)
    b.workspaces.list.set(workspaces)
    await b.uiWorkspace.archiveSession(sid('current'))
    await vi.waitFor(() => { expect(mainViews(b).at(-1)).toBe(sid('blank')) })
    expect(b.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: wid('a'), sessionId: sid('blank') })

    b.uiWorkspace.openSession(sid('next'))
    b.workspaces.deleteSession.mockResolvedValueOnce([sid('next')])
    await b.uiWorkspace.deleteSession(sid('next'))
    await vi.waitFor(() => { expect(b.sessions.create).toHaveBeenCalledTimes(2) })
    await vi.waitFor(() => { expect(mainViews(b).at(-1)).toBe(sid('blank')) })

    // A Session no Workspace lists leaves the main view empty.
    b.uiWorkspace.openSession(sid('loose'))
    b.workspaces.deleteSession.mockResolvedValueOnce([sid('loose')])
    await b.uiWorkspace.deleteSession(sid('loose'))
    expect(b.sessions.retained.at(-1)!.release).toHaveBeenCalledOnce()
    expect(b.sessions.create).toHaveBeenCalledTimes(2)
  })

  it('reports a refused opening after leaving the selected Session', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const sessions = sessionState([summary('current')])
    const items = [workspace('a', [sid('current')])]
    const b = bench({ sessions: { ...sessions, phase: 'pending' } })
    b.uiWorkspace.openSession(sid('current'))
    b.sessions.list.set(sessions)

    const refused = new Error('creation refused')
    b.sessions.create.mockRejectedValueOnce(refused)
    b.workspaces.list.set(workspaceState(items))
    b.uiWorkspace.openSession(sid('current'))
    b.workspaces.deleteSession.mockResolvedValueOnce([sid('current')])
    await b.uiWorkspace.deleteSession(sid('current'))
    await vi.waitFor(() => {
      expect(warning).toHaveBeenCalledWith('opening the Workspace after leaving a Session failed:', refused)
    })
    expect(b.notify).toHaveBeenLastCalledWith({ kind: 'createFailed', message: 'creation refused' })
  })

  it('forwards archive commands and preserves failures', async () => {
    const idle = sid('idle')
    const b = bench()

    await b.uiWorkspace.archiveSession(idle)
    expect(b.workspaces.archiveCalls).toEqual([idle])

    b.workspaces.onArchive = () => Promise.reject(new Error('archive rejected'))
    await expect(b.uiWorkspace.archiveSession(idle)).rejects.toThrow('archive rejected')
    expect(b.workspaces.archiveCalls).toEqual([idle, idle])
  })

  it('clears the selection only when a Workspace archive includes the selected Session', async () => {
    const b = bench()
    b.uiWorkspace.openSession(sid('current'))
    b.workspaces.archiveAllSessions.mockResolvedValueOnce([sid('other')])
    await expect(b.uiWorkspace.archiveAllSessions(wid('alpha'))).resolves.toEqual(['other'])
    expect(b.sessions.retained[0]!.release).not.toHaveBeenCalled()

    b.workspaces.archiveAllSessions.mockResolvedValueOnce([sid('current')])
    await b.uiWorkspace.archiveAllSessions(wid('alpha'))
    expect(b.workspaces.archiveAllSessions).toHaveBeenLastCalledWith('alpha')
    expect(b.sessions.retained[0]!.release).toHaveBeenCalledOnce()
    // With nothing selected the archive leaves the selection alone.
    await b.uiWorkspace.archiveAllSessions(wid('alpha'))
  })

  it('forwards unarchive commands and preserves failures', async () => {
    const idle = sid('idle')
    const b = bench()

    await b.uiWorkspace.unarchiveSession(idle)
    expect(b.workspaces.unarchiveCalls).toEqual([idle])

    b.workspaces.onUnarchive = () => Promise.reject(new Error('unarchive rejected'))
    await expect(b.uiWorkspace.unarchiveSession(idle)).rejects.toThrow('unarchive rejected')
    expect(b.workspaces.unarchiveCalls).toEqual([idle, idle])
  })

  it('passes directory operations to the Host and preserves structured browse failures', async () => {
    const b = bench()
    b.directoryPicker.onPick = () => Promise.resolve({ ok: true, value: '/w/alpha' })
    await expect(b.uiWorkspace.pickDirectory()).resolves.toBe('/w/alpha')
    b.directoryPicker.onPick = () => Promise.resolve({ ok: true, value: null })
    await expect(b.uiWorkspace.pickDirectory()).resolves.toBeNull()
    expect(b.directoryPicker.callsOf('pick')).toEqual([{}, {}])

    await expect(b.uiWorkspace.listDirectory()).resolves.toEqual(listing)
    await expect(b.uiWorkspace.listDirectory('/home/u')).resolves.toEqual(listing)
    expect(b.directoryPicker.callsOf('list')).toEqual([{ path: undefined }, { path: '/home/u' }])
    await expect(b.uiWorkspace.createDirectory('/home/u', 'new')).resolves.toBe('/home/u/new')
    expect(b.directoryPicker.callsOf('createDirectory')).toEqual([{ path: '/home/u', name: 'new' }])
    b.directoryPicker.onPick = () => Promise.resolve({
      ok: false, error: new RemoteError('gateway/internal', 'no chooser', {}),
    })
    await expect(b.uiWorkspace.pickDirectory()).rejects.toThrow('directory picker failed: no chooser')
    b.directoryPicker.onList = () => Promise.resolve({
      ok: false, error: new RemoteError('directory-picker/unreadable', 'denied', { path: '/private' }),
    })
    const listFailure = b.uiWorkspace.listDirectory('/private')
    await expect(listFailure).rejects.toBeInstanceOf(DirectoryBrowseError)
    await expect(listFailure).rejects.toMatchObject({ rpcError: { code: 'directory-picker/unreadable' } })
    b.directoryPicker.onCreateDirectory = () => Promise.resolve({
      ok: false, error: new RemoteError('directory-picker/exists', 'taken', { path: '/home/u/new' }),
    })
    await expect(b.uiWorkspace.createDirectory('/home/u', 'new')).rejects.toMatchObject({
      rpcError: { code: 'directory-picker/exists' },
    })
  })
})
