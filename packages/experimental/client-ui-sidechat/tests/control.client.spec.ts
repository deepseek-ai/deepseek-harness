/** `/side` forks through `sidechat` with the localized `titlePrefix`, opens the child beside the active Session, and runs row actions. */
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import { EMPTY_INBOX_DISPLAY, type InboxDisplay, type OpenState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { InputState } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SidebarRightPlacement, SidebarRightTarget, TabId } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives/client'
import { SidechatControl } from '../src/client/control.ts'
import { sidechatAddress } from '../src/client/resource.ts'
import type { SidechatMenuTarget } from '../src/client/section.tsx'

const SOURCE = 'session-source' as SessionId
const MAIN = 'session-main' as SessionId
const CHILD = 'session-child' as SessionId
const TAKEN = 'session-taken' as SessionId
const SECOND = 'session-second' as SessionId

function ok<Value>(value: Value): RemoteResult<Value> { return { ok: true, value } }
function failed<Value>(error: RemoteFailure): RemoteResult<Value> { return { ok: false, error } }

function makeArchiveError(code: 'workspace/session-active' | 'workspace/not-found', details: Record<string, unknown>): Error {
  const err = new Error(`archive failed: ${code}`)
  err.name = 'WorkspaceArchiveError'
  return Object.assign(err, { rpcError: new RemoteError(code, 'refused', details as never) })
}

const translate = (key: string, params?: Record<string, unknown>) =>
  params === undefined ? `msg:${key}` : `msg:${key}:${JSON.stringify(params)}`
interface MockSessionState {
  readonly running: boolean
  readonly removed: boolean
  readonly awaitingFirstTurn: boolean
  readonly inbox: InboxDisplay
  readonly openState: OpenState
  readonly promptAttempted: boolean
}

interface MockBinding {
  readonly sessionId: SessionId
  readonly ctx: Context
  readonly session: ReturnType<typeof createSnapshotStore<MockSessionState>>
}

interface MockInput {
  readonly insertQuote: ReturnType<typeof vi.fn<(text: string, summary?: unknown) => boolean>>
  readonly focus: ReturnType<typeof vi.fn<() => void>>
  readonly state: ReturnType<typeof createSnapshotStore<Pick<InputState, 'phase' | 'queue'>>>
}

function harness(mounted: SessionId | null = MAIN, origin?: 'subagent' | 'side', listsChild = true) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const opened: { main: SessionId; address: string; options?: SidebarRightPlacement & { readonly kind?: string } }[] = []
  const closedTabs: { sessionId: SessionId; tabId: string }[] = []
  const unclosableSessions = new Set<SessionId>()
  const mountedStore = createSnapshotStore<SessionId | undefined>(mounted ?? undefined)
  const openTabs = createSnapshotStore<{ sessionId: SessionId; tabId: string; kind: string; contentId: string }[]>([])
  let targetCurrent = true
  let sessionTabs: { id: TabId; kind: string }[] = []
  const workspaceList = createSnapshotStore<{ archivedSessionIds: readonly SessionId[]; deletingSessionIds: readonly SessionId[] }>({
    archivedSessionIds: [], deletingSessionIds: [],
  })
  const fork = vi.fn((_request: { sessionId: SessionId; titlePrefix?: string }) => Promise.resolve(ok({ sessionId: CHILD })))
  const archiveUnused = vi.fn((_request: { sessionId: SessionId }) => Promise.resolve(ok({ archived: true })))
  const rename = vi.fn((_request: { sessionId: SessionId; title: string }) => Promise.resolve(ok({ title: 'renamed', seq: 1 })))
  const archiveSession = vi.fn((_sessionId: SessionId, _options?: { readonly stopActivity?: boolean }) => Promise.resolve())
  const unarchiveSession = vi.fn((_sessionId: SessionId) => Promise.resolve())
  const openedSessions: SessionId[] = []
  let fullscreen = false
  const exitFullscreen = vi.fn(() => { fullscreen = false })
  const allowed = createSnapshotStore(true)
  const bindings = new Map<SessionId, MockBinding>()
  type RetainStore = ReturnType<typeof createSnapshotStore<{ referenceCount: number; retainedBy: Record<string, number> }>>
  const retainCounts = new Map<SessionId, RetainStore>()
  const ensureRetainStore = (sessionId: SessionId) => {
    let store = retainCounts.get(sessionId)
    if (store === undefined) {
      store = createSnapshotStore({ referenceCount: 0, retainedBy: {} })
      retainCounts.set(sessionId, store)
    }
    return store
  }
  let retainTabOnOpen = false
  let countAtTabOpen = 0
  const inputs = new Map<SessionId, MockInput>()
  const ensureInput = (sessionId: SessionId): MockInput => {
    let input = inputs.get(sessionId)
    if (input === undefined) {
      input = {
        insertQuote: vi.fn(() => true),
        focus: vi.fn(),
        state: createSnapshotStore<Pick<InputState, 'phase' | 'queue'>>({ phase: 'plain', queue: [] }),
      }
      inputs.set(sessionId, input)
    }
    return input
  }
  const retainBinding = (sessionId: SessionId): MockBinding => {
    let entry = bindings.get(sessionId)
    if (entry === undefined) {
      const scoped = new Context()
      Object.assign(scoped, { __sessionId: sessionId })
      entry = {
        sessionId,
        ctx: scoped,
        session: createSnapshotStore<MockSessionState>({
          running: false,
          removed: false,
          awaitingFirstTurn: false,
          inbox: EMPTY_INBOX_DISPLAY,
          openState: 'open',
          promptAttempted: false,
        }),
      }
      bindings.set(sessionId, entry)
    }
    ensureInput(sessionId)
    return entry
  }
  let retainOnOpen = true
  const openSession = vi.fn((target: SessionId) => {
    openedSessions.push(target)
    if (retainOnOpen) retainBinding(target)
  })
  ctx.provide('remote', { sidechat: { fork, archiveUnused }, session: { rename } })
  type MockRow = { id: SessionId; origin?: string; parentId?: SessionId; displayTitle?: string; running?: boolean }
  const rows: Record<string, MockRow> = {
    [SOURCE]: { id: SOURCE, ...(origin === undefined ? {} : { origin }) },
    [MAIN]: { id: MAIN },
    [TAKEN]: { id: TAKEN },
  }
  // The Host's announcement of a child, listed without a title yet, arrives before or after the fork response.
  const withChild: { ids: SessionId[]; byId: Record<string, MockRow> } = {
    ids: [SOURCE, MAIN, TAKEN, CHILD],
    byId: { ...rows, [CHILD]: { id: CHILD, origin: 'side', parentId: MAIN, displayTitle: 'Listed child' } },
  }
  const list = createSnapshotStore(listsChild ? withChild : { ids: [SOURCE, MAIN, TAKEN], byId: rows })
  const announce = (id: SessionId = CHILD): void => {
    const current = list.getSnapshot()
    list.set({ ids: [...current.ids, id], byId: { ...current.byId, [id]: { id } } })
  }
  ctx.provide('sessions', {
    list,
    binding: (sessionId: SessionId) => bindings.get(sessionId),
    retain: (sessionId: SessionId) => {
      const binding = retainBinding(sessionId)
      const store = ensureRetainStore(sessionId)
      const next = store.getSnapshot().referenceCount + 1
      store.set({ referenceCount: next, retainedBy: { sidechat: next } })
      let released = false
      return {
        sessionId,
        binding,
        ready: Promise.resolve(binding),
        release: () => {
          if (released) return
          released = true
          const remaining = Math.max(0, store.getSnapshot().referenceCount - 1)
          store.set({ referenceCount: remaining, retainedBy: remaining === 0 ? {} : { sidechat: remaining } })
        },
        [Symbol.dispose]: () => {},
      }
    },
    retainInfo: (sessionId: SessionId) => ensureRetainStore(sessionId),
  })
  ctx.provide('workspaces', { list: workspaceList })
  ctx.provide('uiWorkspace', { archiveSession, unarchiveSession, openSession })
  const actionAllowed = new Map<string, ReturnType<typeof createSnapshotStore<boolean>>>()
  ctx.provide('remoteAccess', {
    source: (_kind: string, _id: SessionId, action: string) => actionAllowed.get(action) ?? allowed,
  })
  ctx.provide('conversation', {
    input: {
      for: (scoped: Context & { __sessionId?: SessionId }) => ensureInput(scoped.__sessionId ?? MAIN),
    },
  })
  ctx.provide('sidebarRight', {
    mounted: mountedStore,
    openTabs,
    closeIn: (sessionId: SessionId, tabId: string) => {
      const existing = openTabs.getSnapshot().find(entry => entry.sessionId === sessionId && entry.tabId === tabId)
      if (existing?.kind === 'sidechat') {
        control.closeTab(sessionId, { id: tabId as TabId, contentId: existing.contentId })
      }
      closedTabs.push({ sessionId, tabId })
      if (!unclosableSessions.has(sessionId)) {
        openTabs.set(openTabs.getSnapshot().filter(entry => !(entry.sessionId === sessionId && entry.tabId === tabId)))
      }
    },
    openResourceIn: (main: SessionId, address: string, options?: SidebarRightPlacement & { readonly kind?: string }) => {
      opened.push({ main, address, ...(options === undefined ? {} : { options }) })
      if (retainTabOnOpen) {
        countAtTabOpen = ensureRetainStore(CHILD).getSnapshot().referenceCount
        ctx.sessions.retain(CHILD, { source: 'sidechat', facets: { conversation: true } })
      }
    },
    isTargetCurrent: () => targetCurrent,
    isFullscreen: () => fullscreen,
    exitFullscreen,
    tabsIn: () => sessionTabs,
  })
  const error = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const control = new SidechatControl(ctx, translate)
  return {
    control, fork, archiveUnused, rename, archiveSession, unarchiveSession, openSession, allowed, actionAllowed,
    openedSessions, list, bindings, inputs, ensureInput, retainBinding, setRetainOnOpen: (value: boolean) => { retainOnOpen = value },
    setFullscreen: (value: boolean) => { fullscreen = value }, exitFullscreen,
    setTargetCurrent: (value: boolean) => { targetCurrent = value },
    setSessionTabs: (tabs: { id: TabId; kind: string }[]) => { sessionTabs = tabs },
    setRetainTabOnOpen: (value: boolean) => { retainTabOnOpen = value },
    getCountAtTabOpen: () => countAtTabOpen,
    ensureRetainStore,
    announce, opened, closedTabs, openTabs, workspaceList, unclosableSessions, mountedStore, error, warn,
  }
}

describe('SidechatControl.fork', () => {
  it('forks the source with the localized side title prefix without a separate rename RPC and opens the child in the mounted Session', async () => {
    const { control, fork, rename, opened } = harness(MAIN)
    control.fork(SOURCE)
    await vi.waitFor(() => { expect(opened).toHaveLength(1) })
    expect(fork).toHaveBeenCalledExactlyOnceWith({ sessionId: SOURCE, titlePrefix: 'msg:title' })
    expect(rename).not.toHaveBeenCalled()
    expect(opened).toEqual([{ main: MAIN, address: sidechatAddress(CHILD), options: { kind: 'sidechat' } }])
  })

  it('opens the child once the Host announces it', async () => {
    const h = harness(MAIN, undefined, false)
    h.control.fork(SOURCE)
    await vi.waitFor(() => { expect(h.fork).toHaveBeenCalledOnce() })
    await Promise.resolve()
    expect(h.opened).toEqual([])
    // The announcement lands after the fork response.
    h.announce()
    await vi.waitFor(() => { expect(h.opened).toEqual([{ main: MAIN, address: sidechatAddress(CHILD), options: { kind: 'sidechat' } }]) })
  })

  it('releases a wait for an announcement at disposal without opening', async () => {
    const h = harness(MAIN, undefined, false)
    h.control.fork(SOURCE)
    await vi.waitFor(() => { expect(h.fork).toHaveBeenCalledOnce() })
    await Promise.resolve()
    // A list change that still lacks the child keeps waiting.
    h.announce(SECOND)
    await Promise.resolve()
    expect(h.opened).toEqual([])
    h.control.dispose()
    h.announce()
    await Promise.resolve()
    expect(h.opened).toEqual([])
  })

  it('forks on every call and never without a mounted Session', async () => {
    const h = harness()
    h.control.fork(SOURCE)
    h.control.fork(SOURCE)
    await vi.waitFor(() => { expect(h.opened).toHaveLength(2) })
    expect(h.fork).toHaveBeenCalledTimes(2)
    expect(h.rename).not.toHaveBeenCalled()
    const none = harness(null)
    none.control.fork(SOURCE)
    expect(none.fork).not.toHaveBeenCalled()
    expect(none.warn).toHaveBeenCalledWith('Side conversation not created: no conversation is on screen')
  })

  it.each([['subagent', 'subagentSource'], ['side', 'sideSource']] as const)('declines a %s source with a notice', (origin, key) => {
    const { control, fork } = harness(MAIN, origin)
    control.fork(SOURCE)
    expect(fork).not.toHaveBeenCalled()
    expect(control.notice.getSnapshot()).toEqual({ serial: 1, key })
  })

  it('reports a source without a started Turn as having no started turn, without logging', async () => {
    const h = harness()
    h.fork.mockResolvedValueOnce(failed(new RemoteError('session/fork-unavailable', 'no started turn', { sessionId: SOURCE })))
    h.control.fork(SOURCE)
    await vi.waitFor(() => { expect(h.control.notice.getSnapshot()).toEqual({ serial: 1, key: 'noTurn' }) })
    expect(h.error).not.toHaveBeenCalled()
    expect(h.opened).toEqual([])
  })

  it('reports a failed creation as a dismissable notice and logs it', async () => {
    const h = harness()
    h.fork.mockResolvedValueOnce(failed(new RemoteError('gateway/internal', 'Connection lost', {})))
    h.control.fork(SOURCE)
    await vi.waitFor(() => { expect(h.control.notice.getSnapshot()).toEqual({ serial: 1, key: 'createFailed' }) })
    expect(h.error).toHaveBeenCalledWith('Side conversation creation failed', expect.any(RemoteError))
    expect(h.opened).toEqual([])
    h.control.dismiss()
    expect(h.control.notice.getSnapshot()).toBeNull()
    h.fork.mockResolvedValueOnce(failed(new RemoteError('session/not-found', 'gone', { sessionId: SOURCE })))
    h.control.fork(SOURCE)
    await vi.waitFor(() => { expect(h.control.notice.getSnapshot()).toEqual({ serial: 2, key: 'createFailed' }) })
  })

  it('opens a created child whose Workspace attachment failed, without a notice', async () => {
    const h = harness(MAIN)
    h.fork.mockResolvedValueOnce(failed(new RemoteError('session/workspace-attach-failed', 'full', { sessionId: CHILD, workspaceId: 'ws' })))
    h.control.fork(SOURCE)
    await vi.waitFor(() => { expect(h.opened).toEqual([{ main: MAIN, address: sidechatAddress(CHILD), options: { kind: 'sidechat' } }]) })
    expect(h.control.notice.getSnapshot()).toBeNull()
    expect(h.error).toHaveBeenCalledExactlyOnceWith('Side conversation setup failed after creation', expect.any(RemoteError))
  })

  it('neither opens nor reports after disposal', async () => {
    const h = harness()
    const slow = Promise.withResolvers<RemoteResult<{ sessionId: SessionId }>>()
    h.fork.mockReturnValueOnce(slow.promise)
    h.control.fork(SOURCE)
    h.control.dispose()
    slow.resolve(ok({ sessionId: CHILD }))
    await slow.promise
    await Promise.resolve()
    expect(h.opened).toEqual([])
    const failing = harness()
    failing.fork.mockImplementationOnce(() => { failing.control.dispose(); return Promise.resolve(failed(new RemoteError('gateway/internal', 'late', {}))) })
    failing.control.fork(SOURCE)
    await vi.waitFor(() => { expect(failing.fork).toHaveBeenCalledOnce() })
    await Promise.resolve()
    expect(failing.control.notice.getSnapshot()).toBeNull()
    expect(failing.error).not.toHaveBeenCalled()
  })

  it('forks with an initial quote into the child draft and releases the temporary reference right after openResourceIn retains the tab', async () => {
    const unmounted = harness(null)
    expect(unmounted.control.fork(SOURCE, undefined, 'Selected excerpt')).toBe(false)
    expect(unmounted.warn).toHaveBeenCalledWith('Side conversation not created: no conversation is on screen')

    const subagent = harness(MAIN, 'subagent')
    expect(subagent.control.fork(SOURCE, undefined, 'Selected excerpt')).toBe(false)
    expect(subagent.control.notice.getSnapshot()).toEqual({ serial: 1, key: 'subagentSource' })

    const side = harness(MAIN, 'side')
    expect(side.control.fork(SOURCE, undefined, 'Selected excerpt')).toBe(false)
    expect(side.control.notice.getSnapshot()).toEqual({ serial: 1, key: 'sideSource' })

    const h = harness()
    expect(h.control.fork(SOURCE, undefined, '   ')).toBe(false)
    expect(h.fork).not.toHaveBeenCalled()

    // No-op `openResourceIn` still releases the temporary reference in `finally`.
    expect(h.control.fork(SOURCE, undefined, '  First excerpt  ')).toBe(true)
    await vi.waitFor(() => { expect(h.opened).toHaveLength(1) })
    expect(h.ensureInput(CHILD).insertQuote).toHaveBeenCalledExactlyOnceWith('First excerpt')
    expect(h.ensureRetainStore(CHILD).getSnapshot().referenceCount).toBe(0)

    // Synchronous tab retention inside `openResourceIn` overlaps with the temporary reference, which releases right after.
    const live = harness()
    live.setRetainTabOnOpen(true)
    expect(live.control.fork(SOURCE, undefined, 'Second excerpt')).toBe(true)
    await vi.waitFor(() => { expect(live.opened).toHaveLength(1) })
    expect(live.getCountAtTabOpen()).toBe(1)
    expect(live.ensureRetainStore(CHILD).getSnapshot().referenceCount).toBe(1)

    live.control.dispose()
    expect(live.control.fork(SOURCE, undefined, 'After dispose')).toBe(false)
  })

  it('touches nothing on its released Cordis scope when the fork response lands after release', async () => {
    const root = new Context()
    onTestFinished(() => root.fiber.dispose())
    const opened: unknown[] = []
    const forkCall = Promise.withResolvers<RemoteResult<{ sessionId: SessionId }>>()
    const fork = vi.fn(() => forkCall.promise)
    root.provide('remote', { sidechat: { fork }, session: { rename: vi.fn() } })
    root.provide('sessions', { list: createSnapshotStore({ ids: [SOURCE], byId: { [SOURCE]: { id: SOURCE, title: 'Plan' } } }) })
    root.provide('sidebarRight', { mounted: createSnapshotStore<SessionId | undefined>(MAIN), openResourceIn: (...args: unknown[]) => { opened.push(args) } })
    let control: SidechatControl | undefined
    const fiber = root.use({ inject: ['remote', 'sessions', 'sidebarRight'], apply: (scope: Context) => {
      control = new SidechatControl(scope, translate)
      scope.effect(() => () => { control?.dispose() })
    } })
    await fiber
    control!.fork(SOURCE)
    // The pending call is in flight when the scope is released.
    await vi.waitFor(() => { expect(fork).toHaveBeenCalledOnce() })
    await fiber.dispose()
    forkCall.resolve(ok({ sessionId: CHILD }))
    await forkCall.promise
    await Promise.resolve()
    await Promise.resolve()
    expect(opened).toEqual([])
  })

  it('forwards pane and Start-tab replacement from forkFromTarget for current docked and floating targets', async () => {
    const h = harness()
    const guideId = 'tab-guide' as TabId
    const filesId = 'tab-files' as TabId
    h.setSessionTabs([{ id: guideId, kind: 'guide' }, { id: filesId, kind: 'files' }])

    // Stale target does nothing.
    h.setTargetCurrent(false)
    h.control.forkFromTarget({
      sessionId: SOURCE,
      paneId: 'pane-dock' as never,
      host: 'dock',
      tabId: guideId,
      occurrence: undefined,
      navigationRevision: undefined,
    } satisfies SidebarRightTarget)
    expect(h.fork).not.toHaveBeenCalled()

    // Docked Start target replaces the guide tab without pinning `paneId`, so a closed split pane falls back safely.
    h.setTargetCurrent(true)
    h.control.forkFromTarget({
      sessionId: SOURCE,
      paneId: 'pane-dock' as never,
      host: 'dock',
      tabId: guideId,
      occurrence: undefined,
      navigationRevision: undefined,
    })
    await vi.waitFor(() => {
      expect(h.opened).toEqual([{
        main: MAIN,
        address: sidechatAddress(CHILD),
        options: { kind: 'sidechat', replaceTab: guideId },
      }])
    })

    // Docked pane without an active tab targets the pane while it remains current, and drops `paneId` if it closed in flight.
    h.opened.length = 0
    h.control.forkFromTarget({
      sessionId: SOURCE,
      paneId: 'pane-empty' as never,
      host: 'dock',
      tabId: undefined,
      occurrence: undefined,
      navigationRevision: undefined,
    })
    await vi.waitFor(() => {
      expect(h.opened).toEqual([{
        main: MAIN,
        address: sidechatAddress(CHILD),
        options: { kind: 'sidechat', paneId: 'pane-empty' as never },
      }])
    })

    h.opened.length = 0
    const pendingFork = Promise.withResolvers<RemoteResult<{ sessionId: SessionId }>>()
    h.fork.mockReturnValueOnce(pendingFork.promise)
    h.control.forkFromTarget({
      sessionId: SOURCE,
      paneId: 'pane-closed-in-flight' as never,
      host: 'dock',
      tabId: filesId,
      occurrence: undefined,
      navigationRevision: undefined,
    })
    h.setTargetCurrent(false)
    pendingFork.resolve(ok({ sessionId: CHILD }))
    await vi.waitFor(() => {
      expect(h.opened).toEqual([{
        main: MAIN,
        address: sidechatAddress(CHILD),
        options: { kind: 'sidechat' },
      }])
    })
    h.setTargetCurrent(true)

    // Floating non-guide target opens in the default docked column without replacing the floating tab.
    h.opened.length = 0
    h.control.forkFromTarget({
      sessionId: SOURCE,
      paneId: 'pane-float' as never,
      host: 'float',
      tabId: filesId,
      occurrence: undefined,
      navigationRevision: undefined,
    })
    await vi.waitFor(() => {
      expect(h.opened).toEqual([{
        main: MAIN,
        address: sidechatAddress(CHILD),
        options: { kind: 'sidechat' },
      }])
    })
  })
})

describe('SidechatControl row actions', () => {
  const target: SidechatMenuTarget = { sessionId: CHILD, title: 'Draft', displayTitle: 'Captured title' }

  it('tracks rename requests and submits or rejects through session.rename', async () => {
    const h = harness()
    h.control.requestRename(target)
    expect(h.control.renameTarget.getSnapshot()).toEqual({ sessionId: CHILD, title: 'Draft' })
    await h.control.rename(CHILD, 'Updated')
    expect(h.rename).toHaveBeenCalledExactlyOnceWith({ sessionId: CHILD, title: 'Updated' })
    const failure = new RemoteError('session/title-invalid', 'Title rejected', { sessionId: CHILD })
    h.rename.mockResolvedValueOnce(failed(failure))
    await expect(h.control.rename(CHILD, 'Bad')).rejects.toBe(failure)
    h.control.closeRename()
    expect(h.control.renameTarget.getSnapshot()).toBeNull()
  })

  it('copies the Session ID and publishes success or failure unless disposed', async () => {
    const clip = vi.spyOn(primitives, 'writeClipboard')
    onTestFinished(() => { clip.mockRestore() })
    const h = harness()
    clip.mockResolvedValueOnce(true)
    await h.control.copySessionId(CHILD)
    expect(h.control.notice.getSnapshot()).toEqual({ serial: 1, key: 'sessionIdCopied', tone: 'success' })
    clip.mockResolvedValueOnce(false)
    await h.control.copySessionId(CHILD)
    expect(h.control.notice.getSnapshot()).toEqual({ serial: 2, key: 'sessionIdCopyFailed' })
    h.control.dismiss()
    clip.mockImplementationOnce(() => { h.control.dispose(); return Promise.resolve(true) })
    await h.control.copySessionId(CHILD)
    expect(h.control.notice.getSnapshot()).toBeNull()
  })

  it('archives an idle side conversation, closes its open tabs, raises confirmation on active work, and reports other failures', async () => {
    const h = harness()
    h.unclosableSessions.add(TAKEN)
    h.openTabs.set([
      { sessionId: MAIN, tabId: 'tab-child', kind: 'sidechat', contentId: sidechatAddress(CHILD) },
      { sessionId: TAKEN, tabId: 'tab-saved', kind: 'sidechat', contentId: sidechatAddress(CHILD) },
      { sessionId: MAIN, tabId: 'tab-other', kind: 'sidechat', contentId: sidechatAddress(SECOND) },
    ])
    h.control.archive(target)
    await vi.waitFor(() => {
      expect(h.control.notice.getSnapshot()).toEqual({
        serial: 1, key: 'archived', tone: 'success', holdMs: 6000, undoSessionId: CHILD, reopenIn: [MAIN],
      })
    })
    expect(h.archiveSession).toHaveBeenCalledExactlyOnceWith(CHILD)
    expect(h.closedTabs).toEqual([
      { sessionId: MAIN, tabId: 'tab-child' },
      { sessionId: TAKEN, tabId: 'tab-saved' },
    ])

    // Active work on a listed child uses the current Session list displayTitle; an unlisted child falls back to the captured title.
    const activity = [{ kind: 'turn' as never }]
    h.archiveSession.mockRejectedValueOnce(makeArchiveError('workspace/session-active', { sessionId: CHILD, activity }))
    h.control.archive(target)
    await vi.waitFor(() => {
      expect(h.control.archiveConfirm.getSnapshot()).toEqual({ sessionId: CHILD, displayTitle: 'Listed child', activity })
    })
    h.control.closeArchiveConfirm()
    expect(h.control.archiveConfirm.getSnapshot()).toBeNull()

    const unlisted = harness(MAIN, undefined, false)
    unlisted.archiveSession.mockRejectedValueOnce(makeArchiveError('workspace/session-active', { sessionId: CHILD, activity }))
    unlisted.control.archive(target)
    await vi.waitFor(() => {
      expect(unlisted.control.archiveConfirm.getSnapshot()).toEqual({ sessionId: CHILD, displayTitle: 'Captured title', activity })
    })

    // Non-active WorkspaceArchiveError, generic Error, and non-Error rejections log and publish `archiveFailed`.
    for (const reason of [makeArchiveError('workspace/not-found', {}), new Error('offline'), 'offline']) {
      h.archiveSession.mockRejectedValueOnce(reason)
      h.control.archive(target)
      await vi.waitFor(() => { expect(h.control.notice.getSnapshot()?.key).toBe('archiveFailed') })
      h.control.dismiss()
    }
    expect(h.error).toHaveBeenCalledTimes(3)
  })

  it('stops and archives on confirmation, watches archived tabs across windows, reopens closed tabs on Undo, and drops late outcomes after disposal', async () => {
    const h = harness()
    const stopWatching = h.control.watchHiddenTabs()
    onTestFinished(() => { stopWatching() })
    // Simulate workspace archive arriving inside `archiveSession` before its Promise settles (and across other tabs).
    h.openTabs.set([
      { sessionId: MAIN, tabId: 'tab-running', kind: 'sidechat', contentId: sidechatAddress(CHILD) },
      { sessionId: MAIN, tabId: 'tab-file', kind: 'file', contentId: 'dsh-resource://file/session/main/a.ts' },
    ])
    h.archiveSession.mockImplementationOnce(async () => {
      h.workspaceList.set({ archivedSessionIds: [CHILD] , deletingSessionIds: [] })
    })
    await h.control.stopAndArchive(CHILD)
    expect(h.archiveSession).toHaveBeenCalledWith(CHILD, { stopActivity: true })
    expect(h.closedTabs).toEqual([{ sessionId: MAIN, tabId: 'tab-running' }])
    expect(h.control.notice.getSnapshot()).toEqual({
      serial: 1, key: 'stoppedAndArchived', tone: 'success', holdMs: 6000, undoSessionId: CHILD, reopenIn: [MAIN],
    })

    // A tab opened or restored for an already-archived child closes on a microtask, never inside `openTabs` publish.
    let insidePublish = true
    const closedSynchronously: boolean[] = []
    const unsubscribeProbe = h.openTabs.subscribe(() => {
      if (insidePublish && h.closedTabs.length > 1) closedSynchronously.push(true)
    })
    h.openTabs.set([{ sessionId: SOURCE, tabId: 'tab-restored', kind: 'sidechat', contentId: sidechatAddress(CHILD) }])
    // Coalesce a second notification in the same synchronous turn before the microtask flushes.
    h.workspaceList.set({ archivedSessionIds: [CHILD] , deletingSessionIds: [] })
    insidePublish = false
    unsubscribeProbe()
    expect(closedSynchronously).toEqual([])
    expect(h.closedTabs).toEqual([{ sessionId: MAIN, tabId: 'tab-running' }])
    await Promise.resolve()
    expect(h.closedTabs).toEqual([
      { sessionId: MAIN, tabId: 'tab-running' },
      { sessionId: SOURCE, tabId: 'tab-restored' },
    ])

    // `closeArchivedTab` closes adopted tabs for an archived child when active and ignores calls after disposal.
    h.openTabs.set([{ sessionId: MAIN, tabId: 'tab-adopted', kind: 'sidechat', contentId: sidechatAddress(CHILD) }])
    h.control.closeArchivedTab(CHILD)
    expect(h.closedTabs.at(-1)).toEqual({ sessionId: MAIN, tabId: 'tab-adopted' })

    h.workspaceList.set({ archivedSessionIds: [] , deletingSessionIds: [] })
    h.control.undoArchive(CHILD, [MAIN])
    await vi.waitFor(() => {
      expect(h.opened).toEqual([{ main: MAIN, address: sidechatAddress(CHILD), options: { kind: 'sidechat' } }])
    })
    expect(h.unarchiveSession).toHaveBeenCalledExactlyOnceWith(CHILD)

    h.unarchiveSession.mockRejectedValueOnce(new Error('gone'))
    h.control.undoArchive(CHILD)
    await vi.waitFor(() => { expect(h.control.notice.getSnapshot()?.key).toBe('unarchiveFailed') })
    expect(h.error).toHaveBeenCalledWith('Side conversation unarchive failed', expect.any(Error))

    // Unsubscribing or disposing before a queued microtask runs cancels the pending close pass.
    const unsubscribedBeforeFlush = harness()
    unsubscribedBeforeFlush.workspaceList.set({ archivedSessionIds: [CHILD] , deletingSessionIds: [] })
    unsubscribedBeforeFlush.openTabs.set([{ sessionId: MAIN, tabId: 'tab-skip', kind: 'sidechat', contentId: sidechatAddress(CHILD) }])
    const stopEarly = unsubscribedBeforeFlush.control.watchHiddenTabs()
    stopEarly()
    await Promise.resolve()
    expect(unsubscribedBeforeFlush.closedTabs).toEqual([])

    const disposedBeforeFlush = harness()
    const stopDisposed = disposedBeforeFlush.control.watchHiddenTabs()
    onTestFinished(() => { stopDisposed() })
    await Promise.resolve()
    disposedBeforeFlush.openTabs.set([{ sessionId: MAIN, tabId: 'tab-disposed', kind: 'sidechat', contentId: sidechatAddress(CHILD) }])
    disposedBeforeFlush.workspaceList.set({ archivedSessionIds: [CHILD] , deletingSessionIds: [] })
    disposedBeforeFlush.control.dispose()
    disposedBeforeFlush.control.closeArchivedTab(CHILD)
    await Promise.resolve()
    expect(disposedBeforeFlush.closedTabs).toEqual([])

    // Disposal clears open dialogs and suppresses late archive, stopAndArchive, and undoArchive completions.
    const late = harness()
    late.control.requestRename(target)
    late.archiveSession.mockImplementationOnce(() => { late.control.dispose(); return Promise.resolve() })
    late.control.archive(target)
    expect(late.control.renameTarget.getSnapshot()).toBeNull()
    await Promise.resolve()
    expect(late.control.notice.getSnapshot()).toBeNull()

    const lateFail = harness()
    lateFail.archiveSession.mockImplementationOnce(() => { lateFail.control.dispose(); return Promise.reject(new Error('late')) })
    lateFail.control.archive(target)
    await Promise.resolve()
    expect(lateFail.control.notice.getSnapshot()).toBeNull()

    const lateStop = harness()
    lateStop.archiveSession.mockImplementationOnce(() => { lateStop.control.dispose(); return Promise.resolve() })
    await lateStop.control.stopAndArchive(CHILD)
    expect(lateStop.control.notice.getSnapshot()).toBeNull()

    const lateRestoreOk = harness()
    lateRestoreOk.unarchiveSession.mockImplementationOnce(() => { lateRestoreOk.control.dispose(); return Promise.resolve() })
    lateRestoreOk.control.undoArchive(CHILD, [MAIN])
    await Promise.resolve()
    expect(lateRestoreOk.opened).toEqual([])

    const lateUndo = harness()
    lateUndo.unarchiveSession.mockImplementationOnce(() => { lateUndo.control.dispose(); return Promise.reject(new Error('late')) })
    lateUndo.control.undoArchive(CHILD)
    await Promise.resolve()
    expect(lateUndo.control.notice.getSnapshot()).toBeNull()
  })

  it('inserts an assistant reply into the source main conversation draft or reports unavailability', () => {
    const h = harness()
    // Blank text or disposed control returns false quietly.
    expect(h.control.insertIntoMain(CHILD, '   ')).toBe(false)
    expect(h.control.notice.getSnapshot()).toBeNull()

    // Non-side Session, archived parent, or unretainable parent publishes `insertUnavailable`.
    expect(h.control.insertIntoMain(MAIN, 'Answer')).toBe(false)
    expect(h.control.notice.getSnapshot()?.key).toBe('insertUnavailable')
    h.workspaceList.set({ archivedSessionIds: [MAIN] , deletingSessionIds: [] })
    expect(h.control.insertIntoMain(CHILD, 'Answer')).toBe(false)
    h.workspaceList.set({ archivedSessionIds: [] , deletingSessionIds: [] })
    h.setRetainOnOpen(false)
    expect(h.control.insertIntoMain(CHILD, 'Answer')).toBe(false)
    expect(h.openedSessions).toEqual([MAIN])

    // Unretained parent opens first, then accepts the trimmed reply as a quote without a summary or focus steal.
    h.setRetainOnOpen(true)
    expect(h.control.insertIntoMain(CHILD, '  Verified conclusion  ')).toBe(true)
    expect(h.openedSessions).toEqual([MAIN, MAIN])
    expect(h.ensureInput(MAIN).insertQuote).toHaveBeenCalledExactlyOnceWith('Verified conclusion')
    expect(h.exitFullscreen).not.toHaveBeenCalled()
    expect(h.ensureInput(MAIN).focus).not.toHaveBeenCalled()

    // While the right Sidebar is fullscreen, a successful insertion exits fullscreen without moving keyboard focus.
    h.setFullscreen(true)
    expect(h.control.insertIntoMain(CHILD, 'Fullscreen reply')).toBe(true)
    expect(h.exitFullscreen).toHaveBeenCalledOnce()
    expect(h.ensureInput(MAIN).focus).not.toHaveBeenCalled()
    h.setFullscreen(false)

    // Once MAIN is both retained and currently displayed on screen, inserting skips `openSession`;
    // if another conversation is on screen while MAIN stays retained, `openSession` navigates back to MAIN.
    expect(h.control.insertIntoMain(CHILD, 'Already visible')).toBe(true)
    expect(h.openedSessions).toEqual([MAIN, MAIN])
    h.mountedStore.set(SOURCE)
    expect(h.control.insertIntoMain(CHILD, 'Navigate back')).toBe(true)
    expect(h.openedSessions).toEqual([MAIN, MAIN, MAIN])
    h.mountedStore.set(MAIN)

    // A composer that rejects `insertQuote` (such as a claimed command draft or sending turn) publishes
    // `insertUnavailable` without exiting fullscreen.
    h.setFullscreen(true)
    h.exitFullscreen.mockClear()
    h.ensureInput(MAIN).insertQuote.mockReturnValueOnce(false)
    h.control.dismiss()
    expect(h.control.insertIntoMain(CHILD, 'Claimed')).toBe(false)
    expect(h.exitFullscreen).not.toHaveBeenCalled()
    expect(h.control.notice.getSnapshot()?.key).toBe('insertUnavailable')
    h.setFullscreen(false)

    h.control.dispose()
    expect(h.control.insertIntoMain(CHILD, 'After dispose')).toBe(false)
  })

  it('calls sidechat.archiveUnused without a Toast when the last visible tab in this window closes with no submission', async () => {
    const h = harness()
    const childAddress = sidechatAddress(CHILD)
    h.retainBinding(CHILD)
    // Composer draft text or a claimed slash-command prefix lives only in Client memory and still auto-archives.
    h.ensureInput(CHILD).state.set({ phase: 'claimed', queue: [] })
    h.openTabs.set([{ sessionId: MAIN, tabId: 'tab-child', kind: 'sidechat', contentId: childAddress }])
    h.control.closeTab(MAIN, { id: 'tab-child' as TabId, contentId: childAddress })
    // Closing another tab id while `tab-child` is still in `openTabs` does not issue a second request.
    h.control.closeTab(MAIN, { id: 'tab-dup' as TabId, contentId: childAddress })
    h.openTabs.set([])
    await vi.waitFor(() => { expect(h.archiveUnused).toHaveBeenCalledExactlyOnceWith({ sessionId: CHILD }) })
    expect(h.control.notice.getSnapshot()).toBeNull()
  })

  it('calls sidechat.archiveUnused for an unretained side tab so cold or restored tabs are checked on the Host', async () => {
    const h = harness()
    const childAddress = sidechatAddress(CHILD)
    h.openTabs.set([{ sessionId: MAIN, tabId: 'tab-cold', kind: 'sidechat', contentId: childAddress }])
    h.control.closeTab(MAIN, { id: 'tab-cold' as TabId, contentId: childAddress })
    h.openTabs.set([])
    await vi.waitFor(() => { expect(h.archiveUnused).toHaveBeenCalledExactlyOnceWith({ sessionId: CHILD }) })
  })

  it('skips sidechat.archiveUnused for foreign, non-side, running, denied, mounted, archived, or multi-tab closes', async () => {
    const h = harness()
    const childAddress = sidechatAddress(CHILD)
    const closeAndRemove = (ownerSessionId: SessionId, tabId: string, contentId = childAddress): void => {
      h.control.closeTab(ownerSessionId, { id: tabId as TabId, contentId })
      h.openTabs.set(h.openTabs.getSnapshot().filter(entry => !(entry.sessionId === ownerSessionId && entry.tabId === tabId)))
    }

    h.control.closeTab(MAIN, { id: 'tab-file' as TabId, contentId: 'dsh-resource://file/session/main/a.ts' })
    h.openTabs.set([{ sessionId: MAIN, tabId: 'tab-source', kind: 'sidechat', contentId: sidechatAddress(SOURCE) }])
    closeAndRemove(MAIN, 'tab-source', sidechatAddress(SOURCE))

    const baseList = h.list.getSnapshot()
    h.list.set({ ...baseList, byId: { ...baseList.byId, [CHILD]: { ...baseList.byId[CHILD]!, running: true } } })
    h.openTabs.set([{ sessionId: MAIN, tabId: 'tab-running', kind: 'sidechat', contentId: childAddress }])
    closeAndRemove(MAIN, 'tab-running')
    h.list.set(baseList)

    const archiveUnusedAccess = createSnapshotStore(false)
    h.actionAllowed.set('sidechat/archiveUnused', archiveUnusedAccess)
    h.openTabs.set([{ sessionId: MAIN, tabId: 'tab-denied-unused', kind: 'sidechat', contentId: childAddress }])
    closeAndRemove(MAIN, 'tab-denied-unused')
    h.actionAllowed.delete('sidechat/archiveUnused')

    const archiveWorkspaceAccess = createSnapshotStore(false)
    h.actionAllowed.set('workspace/archiveSession', archiveWorkspaceAccess)
    h.openTabs.set([{ sessionId: MAIN, tabId: 'tab-denied-workspace', kind: 'sidechat', contentId: childAddress }])
    closeAndRemove(MAIN, 'tab-denied-workspace')
    h.actionAllowed.delete('workspace/archiveSession')

    h.mountedStore.set(CHILD)
    h.openTabs.set([{ sessionId: MAIN, tabId: 'tab-mounted', kind: 'sidechat', contentId: childAddress }])
    closeAndRemove(MAIN, 'tab-mounted')
    h.mountedStore.set(MAIN)

    h.workspaceList.set({ archivedSessionIds: [CHILD] , deletingSessionIds: [] })
    h.openTabs.set([{ sessionId: MAIN, tabId: 'tab-archived', kind: 'sidechat', contentId: childAddress }])
    closeAndRemove(MAIN, 'tab-archived')
    h.workspaceList.set({ archivedSessionIds: [] , deletingSessionIds: [] })

    h.openTabs.set([
      { sessionId: MAIN, tabId: 'tab-dock', kind: 'sidechat', contentId: childAddress },
      { sessionId: MAIN, tabId: 'tab-float', kind: 'sidechat', contentId: childAddress },
    ])
    closeAndRemove(MAIN, 'tab-dock')

    // Tab remaining open (or replaced back onto screen before the microtask) aborts the RPC.
    h.control.closeTab(MAIN, { id: 'tab-float' as TabId, contentId: childAddress })
    await Promise.resolve()
    expect(h.archiveUnused).not.toHaveBeenCalled()
  })

  it('logs RPC failures from sidechat.archiveUnused unless disposed', async () => {
    const h = harness()
    const childAddress = sidechatAddress(CHILD)
    const rpcErr = new RemoteError('gateway/internal', 'offline', {})
    h.archiveUnused.mockResolvedValueOnce(failed(rpcErr))
    h.openTabs.set([{ sessionId: MAIN, tabId: 'tab-warn', kind: 'sidechat', contentId: childAddress }])
    h.control.closeTab(MAIN, { id: 'tab-warn' as TabId, contentId: childAddress })
    h.openTabs.set([])
    await vi.waitFor(() => {
      expect(h.warn).toHaveBeenCalledWith('Side conversation auto-archive on close failed', rpcErr)
    })
    expect(h.control.notice.getSnapshot()).toBeNull()

    const disposed = harness()
    disposed.archiveUnused.mockImplementationOnce(() => {
      disposed.control.dispose()
      return Promise.resolve(failed(rpcErr))
    })
    disposed.openTabs.set([{ sessionId: MAIN, tabId: 'tab-dispose', kind: 'sidechat', contentId: childAddress }])
    disposed.control.closeTab(MAIN, { id: 'tab-dispose' as TabId, contentId: childAddress })
    disposed.openTabs.set([])
    await vi.waitFor(() => { expect(disposed.archiveUnused).toHaveBeenCalledOnce() })
    await Promise.resolve()
    expect(disposed.warn).not.toHaveBeenCalled()
    disposed.control.closeTab(MAIN, { id: 'tab-after-dispose' as TabId, contentId: childAddress })
  })
})
