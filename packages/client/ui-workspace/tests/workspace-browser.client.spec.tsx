// @vitest-environment jsdom
import { contextMenuHook, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Profiler } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { allowAllAccess, bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type {
  SessionListState, SessionSearchItem, SessionSearchFrame, SessionSummary,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type {
  EnvironmentId, WorkspaceId, WorkspaceSnapshot, WorkspaceView,
} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionStatus, SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionPendingInteraction } from '@deepseek-ai/dsh-client-ui-session/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import type {
  DirectoryFlowOwnerProps, WorkspaceActionRequest, WorkspaceBrowserProps, WorkspaceHeaderActionOwnerProps,
} from '../src/client/contract/slots.ts'
import { createWorkspaceShortcutControls } from '../src/client/shortcuts.ts'
import { createWorkspaceViewStore, FLAT_SESSION_ORDER_KEY } from '../src/client/stores.ts'
import { UNGROUPED_KEY } from '../src/client/tree.ts'
import { WorkspaceBrowser } from '../src/client/rows/WorkspaceBrowser.tsx'
import { renderMenuButton } from './menu-button.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'

// Every fixture carries the resource hook the resources plugin merges into GlobalStandardProps.
const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined, reload: () => {} })) as GlobalStandardProps['useResource']
const usePanelInfo: GlobalStandardProps['usePanelInfo'] = selector => selector({ activePanelId: null })

afterEach(cleanup)
const scrollIntoView = vi.fn()
beforeEach(() => {
  localStorage.clear()
  createWorkspaceViewStore().create().actions.setOrderBy('manual', {})
  Element.prototype.scrollIntoView = scrollIntoView
  scrollIntoView.mockClear()
})

// The seat's key domain is workspace ∪ common; the stub mirrors the real
// lookup chain (namespace, then common vocabulary, then the key).
const t: WorkspaceBrowserProps['t'] = makeTranslate(zh, commonZh)

const sid = (id: string) => id as SessionId
const wid = (id: string) => id as WorkspaceId
/** Text matcher for a label whose matched words a search row marks in their own elements. */
const shown = (text: string) => (_content: string, element: Element | null): boolean =>
  element !== null && element.textContent === text && ![...element.children].some(child => child.textContent === text)
const summary = (id: string, updatedAt: number, overrides: Partial<SessionSummary> = {}): SessionSummary => ({
  id: sid(id), title: overrides.displayTitle ?? id, displayTitle: id, running: false, blank: false, updatedAt, ...overrides,
  retainedBy: overrides.retainedBy ?? {},
})
const sessionState = (
  items: readonly SessionSummary[],
  overrides: Partial<SessionListState> & { main?: SessionId } = {},
): SessionListState => {
  const { main, ...stateOverrides } = overrides
  const state: SessionListState = {
    ids: items.map(item => item.id),
    byId: Object.fromEntries(items.map(item => [item.id, item])),
    phase: 'ready',
    projectionsBySession: {},
    ...stateOverrides,
  }
  if (main === undefined) return state
  const row = state.byId[main]
  if (row === undefined) return state
  return {
    ...state,
    byId: { ...state.byId, [main]: { ...row, retainedBy: { ...row.retainedBy, mainView: 1 } } },
  }
}
const workspace = (id: string, sessionIds: string[], title = id): WorkspaceView => ({
  workspaceId: wid(id), defaultEnvironmentId: `env-${id}` as EnvironmentId, path: `/projects/${id}`, title,
  sessionIds: sessionIds.map(sid), createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
})
const workspaceState = (
  items: readonly WorkspaceView[],
  archivedSessionIds: readonly SessionId[] = [],
  pinnedSessionIds: readonly SessionId[] = [],
): WorkspaceSnapshot => ({
  items,
  archivedSessionIds,
  pinnedSessionIds,
  deletingSessionIds: [],
  capabilities: { sessionDelete: true },
  state: 'idle',
  phase: 'ready',
  error: null,
})
const noPendingInteraction: SessionStatusSnapshot = new Map()
const contentHit = (
  id: string, snippet: string, highlights: SessionSearchItem['highlights'] = [],
): SessionSearchItem => ({ sessionId: sid(id), field: 'response', snippet, highlights })
/** Host search stream that delivers each hit in its own batch, then the result bound. */
async function* searchStream(
  items: readonly SessionSearchItem[] = [], hasMore = false,
): AsyncGenerator<SessionSearchFrame> {
  for (const item of items) yield { type: 'matches', items: [item] }
  yield { type: 'done', hasMore, available: true, complete: true }
}
/** Host search stream whose frames arrive when the test releases them, or whose iteration then fails. */
function heldSearchStream() {
  const gate = Promise.withResolvers<readonly SessionSearchFrame[]>()
  const stream = (async function* (): AsyncGenerator<SessionSearchFrame> { yield* await gate.promise })()
  return { stream, release: gate.resolve, fail: gate.reject }
}
function hook<T>(snapshot: T) {
  return function select<S>(selector: (state: T) => S): S { return selector(snapshot) }
}

/** jsdom lacks DragEvent — fireEvent builds no dataTransfer, which a Session row reads at drag end. */
function dragEnd(row: Element, dropEffect: DataTransfer['dropEffect'] = 'none'): void {
  fireEvent.dragEnd(row, { dataTransfer: { dropEffect } })
}

/** jsdom lacks DragEvent — the fireEvent fallback drops clientY, so pin it on the built event. */
function fireDrag(row: HTMLElement, kind: 'dragOver' | 'drop', clientY: number): void {
  const event = kind === 'dragOver' ? createEvent.dragOver(row) : createEvent.drop(row)
  Object.defineProperty(event, 'clientY', { value: clientY })
  Object.defineProperty(event, 'dataTransfer', { value: { effectAllowed: '', dropEffect: '' } })
  fireEvent(row, event)
}

function dragData(): Pick<DataTransfer, 'effectAllowed' | 'dropEffect' | 'setData' | 'setDragImage'> {
  return { effectAllowed: 'uninitialized', dropEffect: 'none', setData: vi.fn(), setDragImage: vi.fn() }
}

// The default child stub: an open directory flow shows its marker; the two
// Session row lists stay empty (their entries have their own spec). A stub
// satisfies the generic render signature only with an erased owner type.
const renderDirectoryFlowOnly: WorkspaceBrowserProps['renderSlot'] = (name: string, owner: object) =>
  name === 'sidebar.workspaces.directoryFlow' && (owner as DirectoryFlowOwnerProps).open
    ? <div data-testid="directory-flow" />
    : null

// Mounted outside a sidebar, the browser binds its list area to nothing.
const SECTION_SCROLLER = { bindScrollerRef: () => {} }

function mount(overrides: Partial<WorkspaceBrowserProps> = {}) {
  const controls = createWorkspaceShortcutControls()
  const request = createSnapshotStore<WorkspaceActionRequest | null>(null)
  const store = createWorkspaceViewStore().create()
  const props: WorkspaceBrowserProps = {
    useWorkspaceActionRequest: bindSnapshotSelector(request),
    settleWorkspaceAction: () => { request.set(null) },
    useContextMenuOpener: selector => selector(null),
    useShortcuts: select => select([]),
    useWorkspaceShortcuts: bindSnapshotSelector(controls.state),
    requestSearch: controls.search,
    requestAddWorkspace: controls.add,
    closeAddWorkspace: controls.closeAdd,
    setDirectoryBusy: controls.directoryBusy,
    requestSessionRename: controls.rename,
    wide: true,
    collapsed: false,
    expandSidebar: vi.fn(),
    useSessions: hook(sessionState([])),
    useSessionStatus: hook(noPendingInteraction),
    useSessionRetainInfo: () => undefined,
    usePanelInfo,
    useContextMenu: contextMenuHook(),
    ...responsiveHooks(), ...themeHooks(),
    useResource,
    useWorkspaces: hook(workspaceState([])),
    ...allowAllAccess,
    useStore: bindSnapshotSelector(store),
    actions: store.actions,
    startSession: vi.fn(),
    open: vi.fn(),
    searchSessions: vi.fn(() => searchStream()),
    searchResultLimit: 20,
    useSectionScroller: () => SECTION_SCROLLER,
    notifyArchivedNotOpenable: vi.fn(),
    deleteWorkspace: vi.fn(async () => {}),
    unarchiveSession: vi.fn(async () => {}),
    insertWorkspaceBefore: vi.fn(async () => {}),
    createWorkspace: vi.fn(async () => workspace('created', [])),
    useDirectoryFlow: bindSnapshotSelector({ getSnapshot: () => true, subscribe: () => () => {} }),
    useHeaderActionCount: select => select(0),
    useHostInfo: selector => selector({ home: undefined, isLoopback: true }),
    useSearchRetryMs: selector => selector(2000),
    useSearchRetryMaxMs: selector => selector(30_000),
    renderSlot: renderDirectoryFlowOnly,
    renderFactorySlot: renderMenuButton,
    t,
    ...overrides,
  }
  const view = render(<WorkspaceBrowser {...props} />)
  return { view, props, store, controls, openDeleteDialog: (workspaceId: WorkspaceId, displayTitle: string) => {
    act(() => { request.set({ action: 'delete', workspaceId, displayTitle }) })
  } }
}

/** Re-render with (possibly) changed props — WorkspaceBrowser has no side channel. */
function rerender(b: ReturnType<typeof mount>, overrides: Partial<WorkspaceBrowserProps>) {
  Object.assign(b.props, overrides)
  b.view.rerender(<WorkspaceBrowser {...b.props} />)
}

describe('WorkspaceBrowser', () => {
  it.each(['workspace', 'flat', 'ungrouped'] as const)('passes the standard menu factory through the %s list', (mode) => {
    const preferences = createWorkspaceViewStore().create()
    preferences.actions.setGroupBy(mode === 'flat' ? 'flat' : 'workspace')
    preferences.actions.setGroupExpanded(mode === 'ungrouped' ? UNGROUPED_KEY : 'alpha', true)
    const renderFactorySlot = vi.fn(renderMenuButton)
    mount({
      useSessions: hook(sessionState([summary('session-one', 10)])),
      useWorkspaces: hook(workspaceState(mode === 'ungrouped' ? [] : [workspace('alpha', ['session-one'])])),
      renderFactorySlot,
    })
    expect(renderFactorySlot).toHaveBeenCalledWith('contextMenu.button', {
      target: { kind: 'session', value: { sessionId: sid('session-one'), displayTitle: 'session-one' } },
      label: '会话“session-one”的操作', size: 'row', opener: expect.any(String) as string,
    })
    if (mode === 'workspace') {
      expect(renderFactorySlot).toHaveBeenCalledWith('contextMenu.button', {
        target: { kind: 'workspace', value: { workspaceId: wid('alpha'), path: '/projects/alpha', displayTitle: 'alpha' } },
        label: '工作区“alpha”的操作', size: 'row', opener: expect.any(String) as string,
      })
    }
  })

  it('binds the list area as the section scroller only while the sidebar is wide', () => {
    const bindScrollerRef = vi.fn()
    const browser = mount({ useSectionScroller: () => ({ bindScrollerRef }) })
    const list = browser.view.container.querySelector<HTMLElement>('[data-sidebar-list-area]')!
    expect(bindScrollerRef).toHaveBeenLastCalledWith(list)
    rerender(browser, { wide: false })
    // React 19's development build detaches a callback ref with extra undefined arguments after null.
    expect(bindScrollerRef.mock.lastCall?.[0]).toBeNull()
    expect(browser.view.container.querySelector('[data-sidebar-list-area]')).toBe(list)
    rerender(browser, { wide: true })
    expect(bindScrollerRef).toHaveBeenLastCalledWith(list)
    browser.view.unmount()
    expect(bindScrollerRef.mock.lastCall?.[0]).toBeNull()
  })

  it.each(['workspace', 'flat', 'ungrouped'] as const)('keeps %s recency independent of arrival order and saved manual positions', (mode) => {
    localStorage.clear()
    const preferences = createWorkspaceViewStore().create()
    preferences.actions.setGroupBy(mode === 'flat' ? 'flat' : 'workspace')
    const account = mode === 'ungrouped' ? UNGROUPED_KEY : 'alpha'
    preferences.actions.setSessionOrder(account, ['older', 'newer'], {})
    preferences.actions.setSessionOrder(UNGROUPED_KEY, ['older', 'newer'], {})
    preferences.actions.setSessionOrder(FLAT_SESSION_ORDER_KEY, ['older', 'newer'], {})
    preferences.actions.setGroupExpanded(account, true)
    preferences.actions.setGroupExpanded(UNGROUPED_KEY, true)
    localStorage.setItem('dsh.workspace.view.v5', JSON.stringify({ ...preferences.getSnapshot(), orderBy: 'updated' }))
    const b = mount({
      useSessions: hook(sessionState([summary('newer', 100)])),
      useWorkspaces: hook(workspaceState(mode === 'ungrouped' ? [] : [workspace(account, ['older', 'newer'])])),
    })
    const names = () => screen.getAllByRole('treeitem')
      .filter(row => row.getAttribute('aria-expanded') === null)
      .map(row => row.textContent?.includes('newer') ? 'newer' : 'older')
    expect(names()).toEqual(['newer'])
    rerender(b, { useSessions: hook(sessionState([summary('older', 20), summary('newer', 100)])) })
    expect(names()).toEqual(['newer', 'older'])
    rerender(b, { useSessions: hook(sessionState([summary('older', 80), summary('newer', 100)])) })
    expect(names()).toEqual(['newer', 'older'])
    rerender(b, { useSessions: hook(sessionState([summary('older', 120), summary('newer', 100)])) })
    expect(names()).toEqual(['older', 'newer'])
    rerender(b, { useSessions: hook(sessionState([summary('older', 80), summary('newer', 100)])) })
    expect(names()).toEqual(['newer', 'older'])
    expect(b.store.getSnapshot().sessionOrderByAccount[account]).toEqual(['older', 'newer'])
    b.view.unmount()
    const restored = mount({
      useSessions: hook(sessionState([summary('older', 80), summary('newer', 100)])),
      useWorkspaces: b.props.useWorkspaces,
    })
    expect(names()).toEqual(['newer', 'older'])
    act(() => { restored.store.actions.setOrderBy('manual', {}) })
    expect(names()).toEqual(['newer', 'older'])
  })

  it.each(['workspace', 'flat', 'ungrouped'] as const)('starts Manual from the current %s order and forgets discarded layouts', (mode) => {
    localStorage.clear()
    const preferences = createWorkspaceViewStore().create()
    preferences.actions.setGroupBy(mode === 'flat' ? 'flat' : 'workspace')
    const account = mode === 'flat' ? FLAT_SESSION_ORDER_KEY : mode === 'ungrouped' ? UNGROUPED_KEY : 'alpha'
    preferences.actions.setGroupExpanded(account, true)
    const b = mount({
      useSessions: hook(sessionState([summary('a', 30), summary('b', 20), summary('c', 10)])),
      useWorkspaces: hook(workspaceState(mode === 'ungrouped' ? [] : [workspace('alpha', ['c', 'a', 'b'])])),
    })
    const names = () => screen.getAllByRole('treeitem').filter(row => row.getAttribute('aria-expanded') === null)
      .map(row => row.querySelector('[class*="title"]')?.textContent)
    const pick = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
      fireEvent.click(screen.getByRole('menuitem', { name }))
    }
    expect(names()).toEqual(['a', 'b', 'c'])
    pick('手动排序')
    expect(names()).toEqual(['a', 'b', 'c'])
    const source = screen.getByText('c').closest('[role="treeitem"]') as HTMLElement
    const target = screen.getByText('a').closest('[role="treeitem"]') as HTMLElement
    target.getBoundingClientRect = () => ({
      top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
    })
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(target, 'drop', 102)
    expect(names()).toEqual(['c', 'a', 'b'])
    rerender(b, { useSessions: hook(sessionState([summary('a', 30), summary('b', 40), summary('c', 10)])) })
    expect(names()).toEqual(['c', 'a', 'b'])
    b.view.unmount()
    const restored = mount({ useSessions: b.props.useSessions, useWorkspaces: b.props.useWorkspaces })
    expect(names()).toEqual(['c', 'a', 'b'])
    expect(restored.store.getSnapshot().orderBy).toBe('manual')
    pick('最近更新')
    expect(names()).toEqual(['b', 'a', 'c'])
    pick('手动排序')
    expect(names()).toEqual(['b', 'a', 'c'])
  })

  it.each(['workspace', 'flat'] as const)('keeps the provisional blank first and time ties stable in %s recency', (groupBy) => {
    localStorage.clear()
    const preferences = createWorkspaceViewStore().create()
    preferences.actions.setGroupBy(groupBy)
    preferences.actions.setGroupExpanded('alpha', true)
    const b = mount({
      useSessions: hook(sessionState([
        summary('tie-b', 100), summary('blank', 1, { blank: true }), summary('tie-a', 100),
      ], { main: sid('blank') })),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['missing', 'tie-b', 'blank', 'tie-a'])])),
    })
    const rows = () => screen.getAllByRole('treeitem').filter(row => row.getAttribute('aria-expanded') === null)
    expect(rows().map(row => row.textContent)).toEqual([
      expect.stringContaining('新会话'), expect.stringContaining('tie-a'), expect.stringContaining('tie-b'),
    ])
    expect(b.store.getSnapshot().sessionOrderByAccount).toEqual({})
    rerender(b, { useSessions: hook(sessionState([
      summary('tie-b', 100), summary('blank', 1), summary('tie-a', 100),
    ], { main: sid('blank') })) })
    expect(rows().map(row => row.textContent)).toEqual([
      expect.stringContaining('tie-a'), expect.stringContaining('tie-b'), expect.stringContaining('blank'),
    ])
    expect(b.store.getSnapshot().orderBy).toBe('updated')
  })

  it('moves focus into Workspace controls without selecting a Session while a main panel is active', () => {
    const panelInfo = { activePanelId: 'panel-a' as MainPanelId }
    const b = mount({
      usePanelInfo: hook(panelInfo),
      useSessions: hook(sessionState([summary('current', 1)], { main: sid('current') })),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['current'])])),
    })
    fireEvent.click(screen.getByText('alpha'))
    const current = screen.getByText('current').closest('[role="treeitem"]')
    expect(current?.getAttribute('aria-selected')).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    const input = screen.getByPlaceholderText('搜索会话')
    expect(document.activeElement).toBe(input)
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }))
    const add = screen.getByRole('button', { name: '添加工作区' })
    add.focus()
    fireEvent.click(add)
    expect(document.activeElement).toBe(add)
    expect(screen.getByTestId('directory-flow')).toBeTruthy()
    expect(panelInfo.activePanelId).toBe('panel-a')
    expect(b.props.open).not.toHaveBeenCalled()
    expect(b.props.startSession).not.toHaveBeenCalled()
  })

  it('workspace hover card shows a POSIX home descendant as ~', () => {
    vi.useFakeTimers()
    try {
      mount({
        useWorkspaces: hook(workspaceState([{
          ...workspace('project', []),
          path: '/home/u/Documents/project',
          title: 'Project',
        }])),
        useHostInfo: selector => selector({ home: '/home/u', isLoopback: true }),
      })
      fireEvent.pointerEnter(screen.getByRole('treeitem').parentElement as HTMLElement)
      act(() => { vi.advanceTimersByTime(800) })
      expect(screen.getByText('~/Documents/project')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['workspace', 'flat', 'ungrouped'] as const)('%s Session hover card shows the Session directory with home as ~', (mode) => {
    vi.useFakeTimers()
    try {
      localStorage.clear()
      const preferences = createWorkspaceViewStore().create()
      preferences.actions.setGroupBy(mode === 'flat' ? 'flat' : 'workspace')
      preferences.actions.setGroupExpanded(mode === 'ungrouped' ? UNGROUPED_KEY : 'alpha', true)
      localStorage.setItem('dsh.workspace.view.v5', JSON.stringify(preferences.getSnapshot()))
      mount({
        useSessions: hook(sessionState([summary('located', 1, { cwd: '/home/u/Documents/project' })])),
        useWorkspaces: hook(workspaceState(mode === 'ungrouped' ? [] : [workspace('alpha', ['located'])])),
        useHostInfo: selector => selector({ home: '/home/u', isLoopback: true }),
      })
      fireEvent.pointerEnter(screen.getByText('located').closest('[role="treeitem"]')?.parentElement as HTMLElement)
      act(() => { vi.advanceTimersByTime(800) })
      expect(screen.getByText('~/Documents/project')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('prunes deleted Workspace view state only after the Workspace baseline is ready', async () => {
    const pending = {
      ...workspaceState([]),
      phase: 'pending' as const,
      state: 'loading' as const,
    }
    const b = mount({ useWorkspaces: hook(pending) })
    act(() => {
      b.store.actions.setGroupExpanded('deleted', true)
      b.store.actions.setSessionOrder('deleted', ['session'], {})
    })
    expect(b.store.getSnapshot().groupExpansion).toEqual({ deleted: true })

    rerender(b, { useWorkspaces: hook(workspaceState([])) })
    await waitFor(() => {
      expect(b.store.getSnapshot().groupExpansion).toEqual({})
      expect(b.store.getSnapshot().sessionOrderByAccount).toEqual({})
    })
  })

  it.each(['workspace', 'flat', 'ungrouped'] as const)('retains the new Session position through a %s Workspace reconnect', (mode) => {
    const account = mode === 'flat' ? FLAT_SESSION_ORDER_KEY : mode === 'ungrouped' ? UNGROUPED_KEY : 'alpha'
    const old = summary('old', 10)
    const absent = summary('absent', 5)
    const blank = summary('blank', 1, { blank: true })
    const groups = (ids: string[]) => workspaceState(mode === 'ungrouped' ? [] : [workspace('alpha', ids)])
    const preferences = createWorkspaceViewStore().create()
    preferences.actions.setGroupBy(mode === 'flat' ? 'flat' : 'workspace')
    preferences.actions.setGroupExpanded(account, true)
    preferences.actions.setSessionOrder(account, ['old', 'absent'], {})
    const b = mount({
      useSessions: hook(sessionState([old, absent])),
      useWorkspaces: hook(groups(['old', 'absent'])),
    })
    const names = () => screen.getAllByRole('treeitem')
      .filter(row => row.getAttribute('aria-expanded') === null)
      .map(row => row.textContent)
    rerender(b, {
      useSessions: hook(sessionState([old, blank], { main: blank.id })),
      useWorkspaces: hook({ ...groups(['old', 'blank']), state: 'loading' }),
    })
    expect(names()).toEqual([expect.stringContaining('新会话'), expect.stringContaining('old')])
    expect(b.store.getSnapshot().sessionOrderByAccount[account]).toEqual(['blank', 'old', 'absent'])

    rerender(b, {
      useSessions: hook(sessionState([old, { ...blank, blank: false, updatedAt: 20 }], { main: blank.id })),
    })
    expect(names()).toEqual([expect.stringContaining('blank'), expect.stringContaining('old')])
    expect(b.store.getSnapshot().sessionOrderByAccount[account]).toEqual(['blank', 'old', 'absent'])

    rerender(b, {
      useSessions: hook(sessionState([old, absent, { ...blank, blank: false, updatedAt: 20 }], { main: blank.id })),
      useWorkspaces: hook(groups(['old', 'absent', 'blank'])),
    })
    expect(names()).toEqual([
      expect.stringContaining('blank'), expect.stringContaining('old'), expect.stringContaining('absent'),
    ])
    expect(b.store.getSnapshot().sessionOrderByAccount[account]).toEqual(['blank', 'old', 'absent'])
    rerender(b, {
      useSessions: hook(sessionState([old, { ...blank, blank: false, updatedAt: 20 }], { main: blank.id })),
      useWorkspaces: hook(groups(['old', 'blank'])),
    })
    expect(b.store.getSnapshot().sessionOrderByAccount[account]).toEqual(['blank', 'old', 'absent'])
  })

  it('reconciles a late blank and its first prompt while the sidebar is collapsed', async () => {
    const old = summary('old', 10)
    const blank = summary('blank', 1, { blank: true })
    const b = mount({
      wide: false,
      useSessions: hook(sessionState([old])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['old', 'blank'])])),
    })
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toBeUndefined()

    rerender(b, {
      useSessions: hook(sessionState([old, blank], { main: blank.id })),
    })
    await waitFor(() => {
      expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['blank', 'old'])
    })

    rerender(b, {
      useSessions: hook(sessionState([old, { ...blank, blank: false, updatedAt: 20 }], { main: blank.id })),
    })
    await waitFor(() => {
      expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['blank', 'old'])
    })

    rerender(b, { wide: true })
    expect(screen.getAllByRole('treeitem').slice(1).map(row => row.textContent)).toEqual([
      expect.stringContaining('blank'),
      expect.stringContaining('old'),
    ])
  })

  it('drops the obsolete timestamp ledger from persisted viewing state', async () => {
    localStorage.clear()
    localStorage.setItem('dsh.workspace.view.v5', JSON.stringify({
      groupBy: 'workspace',
      orderBy: 'manual',
      groupExpansion: {},
      sessionOrderByAccount: {},
      sessionUpdatedAtByAccount: { alpha: { old: 10 } },
    }))
    mount()
    await waitFor(() => {
      const persisted = JSON.parse(localStorage.getItem('dsh.workspace.view.v5') ?? '{}') as Record<string, unknown>
      expect(persisted).not.toHaveProperty('sessionUpdatedAtByAccount')
    })
  })

  it('hides archived Sessions when a persisted v5 view has no archived filter', () => {
    const key = 'dsh.workspace.view.v5'
    const previous = localStorage.getItem(key)
    try {
      localStorage.setItem(key, JSON.stringify({
        groupBy: 'workspace', orderBy: 'manual', groupExpansion: { alpha: true }, sessionOrderByAccount: {},
      }))
      const b = mount({
        useSessions: hook(sessionState([summary('alive', 2), summary('gone', 1)])),
        useWorkspaces: hook(workspaceState([workspace('alpha', ['alive', 'gone'])], [sid('gone')])),
      })
      expect(b.store.getSnapshot().archivedFilter).toBeUndefined()
      expect(screen.getByText(shown('alive'))).toBeTruthy()
      expect(screen.queryByText(shown('gone'))).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
      fireEvent.click(screen.getByRole('menuitem', { name: '全部对话（显示已归档）' }))
      expect(b.store.getSnapshot().archivedFilter).toBe('show')
      expect(screen.getByText(shown('gone'))).toBeTruthy()
    } finally {
      cleanup()
      if (previous === null) localStorage.removeItem(key)
      else localStorage.setItem(key, previous)
    }
  })

  it('renders the grouped tree by default and switches to the flat list via Group by', () => {
    const sessions = sessionState([summary('alpha-s', 2), summary('beta-s', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['alpha-s']), workspace('beta', ['beta-s'])])),
    })
    expect(screen.getByText('工作区')).toBeTruthy()
    expect(screen.getByText('alpha')).toBeTruthy()
    // Sessions hidden while their group is folded.
    expect(screen.queryByText('alpha-s')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    expect(screen.getByText('分组方式')).toBeTruthy() // the menu heading label
    expect(screen.getAllByRole('separator')).toHaveLength(2)
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      '按工作区', '按工作区树', '单列表', '手动排序', '最近更新', '隐藏已归档', '全部对话（显示已归档）', '仅显示已归档',
    ])
    expect(screen.getByRole('menuitem', { name: '按工作区' }).querySelector('svg')).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: '手动排序' }).querySelector('svg')).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: '单列表' }))
    // Store-driven flip: title changes, rows flatten newest-first, headers gone.
    expect(b.store.getSnapshot().groupBy).toBe('flat')
    expect(screen.getByText('会话')).toBeTruthy()
    expect(screen.queryByText('alpha')).toBeNull()
    expect(screen.getByText('alpha-s')).toBeTruthy()
    expect(screen.getByText('beta-s')).toBeTruthy()

    // Back to workspace grouping through the same menu.
    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    expect(screen.getByRole('menuitem', { name: '手动排序' }).hasAttribute('disabled')).toBe(false)
    fireEvent.click(screen.getByRole('menuitem', { name: '按工作区' }))
    expect(b.store.getSnapshot().groupBy).toBe('workspace')
    expect(screen.getByText('工作区')).toBeTruthy()

    // Escape closes the menu without picking.
    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(b.store.getSnapshot().groupBy).toBe('workspace')
  })

  it('picking 全部对话（显示已归档） keeps existing rows and reveals archived ones in place', () => {
    mount({
      useSessions: hook(sessionState([summary('kept', 2), summary('stored', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['kept', 'stored'])], [sid('stored')])),
    })
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.getByText('kept')).toBeTruthy()
    expect(screen.queryByText('stored')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '全部对话（显示已归档）' }))
    expect(screen.getByText('kept')).toBeTruthy()
    expect(screen.getByText('stored')).toBeTruthy()
  })

  it('the archived filters are one exclusive choice and re-picking keeps it', () => {
    const b = mount({
      useSessions: hook(sessionState([summary('kept', 2), summary('stored', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['kept', 'stored'])], [sid('stored')])),
    })
    fireEvent.click(screen.getByText('alpha'))
    const pick = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
      fireEvent.click(screen.getByRole('menuitem', { name }))
    }

    // 仅显示已归档 hides the live rows and shows the archived one.
    pick('仅显示已归档')
    expect(b.store.getSnapshot().archivedFilter).toBe('only')
    expect(screen.queryByText('kept')).toBeNull()
    expect(screen.getByText('stored')).toBeTruthy()

    // Picking another filter replaces it: everything visible.
    pick('全部对话（显示已归档）')
    expect(b.store.getSnapshot().archivedFilter).toBe('show')
    expect(screen.getByText('kept')).toBeTruthy()
    expect(screen.getByText('stored')).toBeTruthy()

    // Re-picking the selected filter keeps it selected.
    pick('全部对话（显示已归档）')
    expect(b.store.getSnapshot().archivedFilter).toBe('show')
    expect(screen.getByText('kept')).toBeTruthy()
    expect(screen.getByText('stored')).toBeTruthy()

    // 隐藏已归档 is the explicit way back to the default hidden view.
    pick('隐藏已归档')
    expect(b.store.getSnapshot().archivedFilter).toBe('default')
    expect(screen.getByText('kept')).toBeTruthy()
    expect(screen.queryByText('stored')).toBeNull()
  })

  it('仅显示已归档 hides Workspaces without archived Sessions', () => {
    mount({
      useSessions: hook(sessionState([summary('kept', 2), summary('stored', 1)])),
      useWorkspaces: hook(workspaceState(
        [workspace('alpha', ['kept', 'stored']), workspace('beta', ['kept'])],
        [sid('stored')],
      )),
    })
    expect(screen.getByText('alpha')).toBeTruthy()
    expect(screen.getByText('beta')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '仅显示已归档' }))
    expect(screen.getByText('alpha')).toBeTruthy()
    expect(screen.queryByText('beta')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '隐藏已归档' }))
    expect(screen.getByText('beta')).toBeTruthy()
  })

  it('the empty 仅显示已归档 view names its filter and offers the way back', () => {
    const b = mount({
      useSessions: hook(sessionState([summary('kept', 2)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['kept'])])),
    })
    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '仅显示已归档' }))
    expect(screen.getByText('暂无已归档会话')).toBeTruthy()
    expect(screen.queryByText('暂无会话')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '查看其他会话' }))
    expect(b.store.getSnapshot().archivedFilter).toBe('default')
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.getByText('kept')).toBeTruthy()
    expect(screen.queryByText('暂无已归档会话')).toBeNull()
  })

  it('仅显示已归档 nests tree children of hidden Workspaces under the nearest shown ancestor', () => {
    mount({
      useSessions: hook(sessionState([summary('live', 2), summary('stored', 1)])),
      useWorkspaces: hook(workspaceState(
        [
          { ...workspace('root', ['live'], 'Projects'), path: '/projects' },
          workspace('child', ['stored'], 'Child'),
        ],
        [sid('stored')],
      )),
    })
    const choose = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
      fireEvent.click(screen.getByRole('menuitem', { name }))
    }
    choose('按工作区树')
    const parentSection = screen.getByText('Projects').closest<HTMLElement>('[class*="groupSection"]')!
    expect(within(parentSection).getByText('Child')).toBeTruthy()

    // Projects keeps no archived Sessions, so Child rises to the top level.
    choose('仅显示已归档')
    expect(screen.queryByText('Projects')).toBeNull()
    expect(screen.getByText('Child')).toBeTruthy()
  })

  it('keeps the picked archived filter across remounts through the view store', () => {
    const seats = {
      useSessions: hook(sessionState([summary('kept', 2), summary('stored', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['kept', 'stored'])], [sid('stored')])),
    }
    const b = mount(seats)
    fireEvent.click(screen.getByText('alpha'))
    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '全部对话（显示已归档）' }))
    expect(b.store.getSnapshot().archivedFilter).toBe('show')

    cleanup()
    const remounted = mount(seats)
    expect(remounted.store.getSnapshot().archivedFilter).toBe('show')
    // The persisted group expansion also survives, so the rows are already out.
    expect(screen.getByText('stored')).toBeTruthy()
  })

  it('keeps Workspaces as siblings by default and restores the selected tree grouping', () => {
    const workspaces = hook(workspaceState([
      { ...workspace('root', [], 'Projects'), path: '/projects' },
      workspace('child', ['child-session'], 'Child'),
    ]))
    const sessions = hook(sessionState([summary('child-session', 1)]))
    const b = mount({ useWorkspaces: workspaces, useSessions: sessions })
    const parentSection = () => screen.getByText('Projects').closest<HTMLElement>('[class*="groupSection"]')!
    const choose = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
      fireEvent.click(screen.getByRole('menuitem', { name }))
    }
    expect(b.store.getSnapshot().groupBy).toBe('workspace')
    expect(screen.getByText('Child')).toBeTruthy()
    expect(within(parentSection()).queryByText('Child')).toBeNull()
    choose('按工作区树')
    expect(b.store.getSnapshot().groupBy).toBe('workspace-tree')
    expect(within(parentSection()).getByText('Child')).toBeTruthy()
    fireEvent.click(screen.getByText('Projects'))
    expect(screen.queryByText('Child')).toBeNull()
    choose('按工作区')
    expect(screen.getByText('Child')).toBeTruthy()
    expect(within(parentSection()).queryByText('Child')).toBeNull()
    choose('按工作区树')
    expect(screen.queryByText('Child')).toBeNull()
    b.view.unmount()
    const restored = mount({ useWorkspaces: workspaces, useSessions: sessions })
    expect(restored.store.getSnapshot().groupBy).toBe('workspace-tree')
    expect(screen.queryByText('Child')).toBeNull()
    fireEvent.click(screen.getByText('Projects'))
    expect(within(parentSection()).getByText('Child')).toBeTruthy()
    choose('单列表')
    expect(screen.queryByText('Projects')).toBeNull()
    expect(screen.getByText('child-session')).toBeTruthy()
  })

  it('persists flat-list drag order locally and applies Last updated within that account', async () => {
    const sessions = sessionState([summary('one', 3), summary('two', 2), summary('three', 1)])
    const workspaces = workspaceState([
      workspace('alpha', ['one']),
      workspace('beta', ['two']),
    ])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaces),
    })
    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '单列表' }))
    expect(b.store.getSnapshot().sessionOrderByAccount[FLAT_SESSION_ORDER_KEY]).toBeUndefined()

    const one = screen.getByText('one').closest('[role="treeitem"]') as HTMLElement
    const three = screen.getByText('three').closest('[role="treeitem"]') as HTMLElement
    three.getBoundingClientRect = () => ({
      top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34,
      x: 0, y: 150, toJSON: () => ({}),
    })
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(three, 'drop', 180)
    expect(b.store.getSnapshot().sessionOrderByAccount[FLAT_SESSION_ORDER_KEY])
      .toEqual(['two', 'three', 'one'])

    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '最近更新' }))
    await waitFor(() => {
      expect(screen.getAllByRole('treeitem').map(row => row.textContent)).toEqual([
        expect.stringContaining('one'), expect.stringContaining('two'), expect.stringContaining('three'),
      ])
      expect(b.store.getSnapshot().sessionOrderByAccount).toEqual({})
    })

    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '手动排序' }))
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(three, 'drop', 180)
    b.view.unmount()

    const restored = mount({ useSessions: hook(sessions), useWorkspaces: hook(workspaces) })
    expect(restored.store.getSnapshot().groupBy).toBe('flat')
    expect(restored.store.getSnapshot().orderBy).toBe('manual')
    expect(screen.getAllByRole('treeitem').map(row => row.textContent)).toEqual([
      expect.stringContaining('two'),
      expect.stringContaining('three'),
      expect.stringContaining('one'),
    ])
  })

  it('expands a group on click and opens a session row', () => {
    const open = vi.fn()
    mount({
      useSessions: hook(sessionState([summary('alpha-s', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['alpha-s'])])),
      open,
    })
    fireEvent.click(screen.getByText('alpha'))
    fireEvent.click(screen.getByText('alpha-s'))
    expect(open).toHaveBeenCalledWith(sid('alpha-s'))
    // Collapse hides the row again.
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.queryByText('alpha-s')).toBeNull()
  })

  it('a title double-click asks for the rename dialog with the row title', () => {
    const requestSessionRename = vi.fn()
    const open = vi.fn()
    const b = mount({
      useSessions: hook(sessionState([summary('alpha-s', 1, { displayTitle: 'Alpha session' })])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['alpha-s'])])),
      requestSessionRename,
      open,
    })
    fireEvent.click(screen.getByText('alpha'))
    fireEvent.mouseDown(screen.getByText('Alpha session'), { detail: 1 })
    fireEvent.mouseDown(screen.getByText('Alpha session'), { detail: 2 })
    fireEvent.doubleClick(screen.getByText('Alpha session'))
    expect(requestSessionRename).toHaveBeenCalledWith(sid('alpha-s'), 'Alpha session')
    expect(open).not.toHaveBeenCalled()
    // The flat list threads the same request.
    act(() => { b.store.actions.setGroupBy('flat') })
    fireEvent.mouseDown(screen.getByText('Alpha session'), { detail: 1 })
    fireEvent.mouseDown(screen.getByText('Alpha session'), { detail: 2 })
    fireEvent.doubleClick(screen.getByText('Alpha session'))
    expect(requestSessionRename).toHaveBeenCalledTimes(2)
  })

  it('renders row actions inline while Session menus belong to the global overlay', () => {
    const rendered = vi.fn()
    const renderSlot: WorkspaceBrowserProps['renderSlot'] = (name: string, owner: object) => {
      rendered(name, owner)
      return null
    }
    const b = mount({
      useSessions: hook(sessionState([summary('alpha-s', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['alpha-s'])])),
      renderSlot,
    })
    expect(rendered).not.toHaveBeenCalledWith('sidebar.workspaces.session.menu.item', expect.anything())
    fireEvent.click(screen.getByText('alpha'))
    const owner = { sessionId: sid('alpha-s'), displayTitle: 'alpha-s' }
    expect(rendered).not.toHaveBeenCalledWith('sidebar.workspaces.session.menu.item', owner)
    expect(rendered).toHaveBeenCalledWith('sidebar.workspaces.session.row.action', owner)
    rendered.mockClear()
    act(() => { b.store.actions.setGroupBy('flat') })
    expect(rendered).not.toHaveBeenCalledWith('sidebar.workspaces.session.menu.item', owner)
    expect(rendered).toHaveBeenCalledWith('sidebar.workspaces.session.row.action', owner)
  })

  it('shows five sessions by default and clears transient show-all when the Workspace collapses', () => {
    const items = Array.from({ length: 7 }, (_, index) => summary(`session-${index + 1}`, 7 - index))
    const b = mount({
      useSessions: hook(sessionState(items)),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    fireEvent.click(screen.getByText('alpha'))
    for (const item of items.slice(0, 5)) expect(screen.getByText(item.displayTitle)).toBeTruthy()
    expect(screen.queryByText('session-6')).toBeNull()
    expect(screen.queryByText('session-7')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '展开其余 2 个会话' }))
    expect(screen.getByText('session-6')).toBeTruthy()
    expect(screen.getByText('session-7')).toBeTruthy()
    expect(screen.getByRole('button', { name: '收起' })).toBeTruthy()

    fireEvent.click(screen.getByText('alpha'))
    expect(b.store.getSnapshot().groupExpansion).toEqual({ alpha: false })
    fireEvent.click(screen.getByText('alpha'))
    expect(b.store.getSnapshot().groupExpansion).toEqual({ alpha: true })
    expect(screen.queryByText('session-6')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 2 个会话' })).toBeTruthy()
  })

  it('raises the watermark to the last attention row and keeps it after the attention ends', () => {
    const items = Array.from({ length: 12 }, (_, index) => summary(`session-${index + 1}`, 12 - index))
    const b = mount({
      useSessions: hook(sessionState(items)),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    const status = (id: string, value: Partial<SessionStatus>) =>
      hook<SessionStatusSnapshot>(new Map([[sid(id), {
        running: false, pendingInteraction: undefined, completionUnread: false, completionFailed: false, ...value,
      }]]))
    const expectVisible = (count: number) => {
      expect(screen.getAllByRole('treeitem').map(row => within(row).getByText(/^(alpha|session-\d+)$/u).textContent))
        .toEqual(['alpha', ...items.slice(0, count).map(item => item.displayTitle)])
    }
    fireEvent.click(screen.getByText('alpha'))
    expectVisible(5)
    rerender(b, { useSessionStatus: status('session-9', { running: true }) })
    expectVisible(9)
    expect(screen.getByRole('button', { name: '展开其余 3 个会话' })).toBeTruthy()
    rerender(b, { useSessionStatus: status('session-9', {}) })
    expectVisible(9)

    fireEvent.click(screen.getByText('alpha'))
    fireEvent.click(screen.getByText('alpha'))
    expectVisible(5)
    rerender(b, { useSessionStatus: status('session-7', {
      pendingInteraction: { key: 'question:1', kind: 'plan-review', sessionId: sid('session-7') } as SessionPendingInteraction,
    }) })
    expectVisible(7)
    rerender(b, { useSessionStatus: status('session-8', { completionUnread: true, completionFailed: false }) })
    expectVisible(8)
    fireEvent.click(screen.getByRole('button', { name: '展开其余 4 个会话' }))
    expectVisible(12)
    fireEvent.click(screen.getByRole('button', { name: '收起' }))
    expectVisible(8)
  })

  it('keeps the raised row count, not the Session, when a new Session pushes it down', () => {
    const items = Array.from({ length: 12 }, (_, index) => summary(`session-${index + 1}`, 20 - index))
    const b = mount({
      useSessions: hook(sessionState(items)),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    fireEvent.click(screen.getByText('alpha'))
    const running = (value: boolean) => hook<SessionStatusSnapshot>(new Map([[sid('session-9'), {
      running: value, pendingInteraction: undefined, completionUnread: false, completionFailed: false,
    }]]))
    rerender(b, { useSessionStatus: running(true) })
    rerender(b, { useSessionStatus: running(false) })
    expect(screen.getByText('session-9')).toBeTruthy()
    const newest = summary('newest', 30)
    rerender(b, {
      useSessions: hook(sessionState([newest, ...items])),
      useWorkspaces: hook(workspaceState([workspace('alpha', [newest.id, ...items.map(item => item.id)])])),
    })
    expect(screen.getByText('session-8')).toBeTruthy()
    expect(screen.queryByText('session-9')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 4 个会话' })).toBeTruthy()
  })

  it('stops automatic raises at 50 rows while Show more continues past them', () => {
    const items = Array.from({ length: 60 }, (_, index) => summary(`session-${index + 1}`, 60 - index))
    const b = mount({
      useSessions: hook(sessionState(items)),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    fireEvent.click(screen.getByText('alpha'))
    const running = (...ids: string[]) => hook<SessionStatusSnapshot>(new Map(ids.map(id => [sid(id), {
      running: true, pendingInteraction: undefined, completionUnread: false, completionFailed: false,
    }])))
    rerender(b, {
      useSessions: hook(sessionState(items, { main: sid('session-53') })),
      useSessionStatus: hook<SessionStatusSnapshot>(new Map([
        [sid('session-55'), { running: true, pendingInteraction: undefined, completionUnread: false, completionFailed: false }],
        [sid('session-56'), { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
        [sid('session-57'), {
          running: false, completionUnread: false, completionFailed: false,
          pendingInteraction: { key: 'question:1', kind: 'question', sessionId: sid('session-57') } as SessionPendingInteraction,
        }],
      ])),
    })
    expect(screen.queryByText('session-6')).toBeNull()
    for (const id of ['session-53', 'session-55', 'session-56', 'session-57']) expect(screen.queryByText(id)).toBeNull()
    rerender(b, { useSessionStatus: running('session-50', 'session-55') })
    expect(screen.getByText('session-50')).toBeTruthy()
    expect(screen.queryByText('session-51')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '展开其余 10 个会话' }))
    expect(screen.getByText('session-55')).toBeTruthy()
    expect(screen.queryByText('session-56')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '展开其余 5 个会话' }))
    expect(screen.getByText('session-60')).toBeTruthy()
  })

  it('selects the parent row while the main view shows its subagent Session', () => {
    const child = summary('child', 0, { origin: 'subagent', parentId: sid('parent') })
    mount({
      useSessions: hook(sessionState([summary('parent', 2), summary('other', 1), child], { main: child.id })),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['parent', 'other'])])),
    })
    const selected = (name: string) => screen.getByText(name).closest('[role="treeitem"]')?.getAttribute('aria-selected')
    expect(selected('parent')).toBe('true')
    expect(selected('other')).toBe('false')
    expect(screen.queryByText('child')).toBeNull()
  })

  it('covers the current session and a parent with a running child', () => {
    const items = Array.from({ length: 9 }, (_, index) => summary(`session-${index + 1}`, 9 - index))
    const child = summary('child', 0, { origin: 'subagent', running: true })
    const b = mount({
      useSessions: hook(sessionState([...items, child], {
        projectionsBySession: {
          [sid('session-7')]: {
            state: 'ready', error: null,
            values: { subagentCatalog: [{ id: child.id, mode: 'continuable', label: 'child', createdAt: 1 }] },
          },
        },
      })),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.getByText('session-7')).toBeTruthy()
    expect(screen.queryByText('session-8')).toBeNull()
    expect(screen.queryByText('child')).toBeNull()
    rerender(b, { useSessions: hook(sessionState(items, { main: sid('session-8') })) })
    expect(screen.getByText('session-8')).toBeTruthy()
    expect(screen.queryByText('session-9')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 1 个会话' })).toBeTruthy()
  })

  it.each([false, true])('expands 17 ordinary sessions five at a time and resets after the final partial batch (blank: %s)', (withBlank) => {
    const ordinary = Array.from({ length: 17 }, (_, index) => summary(`session-${index + 1}`, 17 - index))
    const blank = summary('blank', 18, { blank: true })
    const items = withBlank ? [blank, ...ordinary] : ordinary
    mount({
      useSessions: hook(sessionState(items, withBlank ? { main: blank.id } : {})),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    if (!withBlank) fireEvent.click(screen.getByText('alpha'))
    const expectVisible = (count: number) => {
      for (const [index, item] of ordinary.entries()) {
        expect(screen.queryByText(item.displayTitle) !== null).toBe(index < count)
      }
      expect(screen.getAllByRole('treeitem')).toHaveLength(count + 1 + Number(withBlank))
      expect(screen.queryByText('新会话') !== null).toBe(withBlank)
    }
    expectVisible(5)
    const labels: string[] = []
    for (const [remaining, visible] of [[12, 10], [7, 15], [2, 17]] as const) {
      const overflow = screen.getByRole('button', { name: `展开其余 ${remaining} 个会话` })
      labels.push(overflow.textContent ?? '')
      expect(screen.queryByRole('button', { name: '收起' })).toBeNull()
      fireEvent.click(overflow)
      expectVisible(visible)
    }
    expect(screen.queryByRole('button', { name: /展开其余/ })).toBeNull()
    const collapse = screen.getByRole('button', { name: '收起' })
    labels.push(collapse.textContent ?? '')
    expect(labels).toMatchInlineSnapshot(`
      [
        "展开其余 12 个会话",
        "展开其余 7 个会话",
        "展开其余 2 个会话",
        "收起",
      ]
    `)
    fireEvent.click(collapse)
    expectVisible(5)
    fireEvent.click(screen.getByRole('button', { name: '展开其余 12 个会话' }))
    expectVisible(10)
    expect(screen.getByRole('button', { name: '展开其余 7 个会话' })).toBeTruthy()
  })

  it('keeps each Workspace batch limit independent when another Workspace expands or collapses', () => {
    const alpha = Array.from({ length: 17 }, (_, index) => summary(`alpha-${index + 1}`, 17 - index))
    const beta = Array.from({ length: 11 }, (_, index) => summary(`beta-${index + 1}`, 11 - index))
    mount({
      useSessions: hook(sessionState([...alpha, ...beta])),
      useWorkspaces: hook(workspaceState([
        workspace('alpha', alpha.map(item => item.id)),
        workspace('beta', beta.map(item => item.id)),
      ])),
    })
    fireEvent.click(screen.getByText('alpha'))
    fireEvent.click(screen.getByText('beta'))
    fireEvent.click(screen.getByRole('button', { name: '展开其余 12 个会话' }))
    expect(screen.getByText('alpha-10')).toBeTruthy()
    expect(screen.queryByText('alpha-11')).toBeNull()
    expect(screen.queryByText('beta-6')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '展开其余 6 个会话' }))
    expect(screen.getByText('beta-10')).toBeTruthy()
    expect(screen.queryByText('beta-11')).toBeNull()
    fireEvent.click(screen.getByText('alpha'))
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.queryByText('alpha-6')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 12 个会话' })).toBeTruthy()
    expect(screen.getByText('beta-10')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '展开其余 1 个会话' }))
    expect(screen.getByText('beta-11')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '收起' }))
    expect(screen.queryByText('beta-6')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 6 个会话' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '展开其余 12 个会话' })).toBeTruthy()
  })

  it('keeps the blank New Session outside the five-row folding quota', () => {
    const ordinary = Array.from({ length: 6 }, (_, index) => summary(`session-${index + 1}`, 6 - index))
    const blank = summary('blank', 7, { blank: true })
    const b = mount({
      useSessions: hook(sessionState([blank, ...ordinary], { main: blank.id })),
      useWorkspaces: hook(workspaceState([workspace('alpha', [blank.id, ...ordinary.map(item => item.id)])])),
    })
    expect(screen.getByText('新会话')).toBeTruthy()
    for (const item of ordinary.slice(0, 5)) expect(screen.getByText(item.displayTitle)).toBeTruthy()
    expect(screen.queryByText('session-6')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 1 个会话' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '展开其余 1 个会话' }))
    expect(screen.getByText('session-6')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '收起' }))
    expect(screen.queryByText('session-6')).toBeNull()

    rerender(b, {
      useSessions: hook(sessionState([{ ...blank, blank: false }, ...ordinary], { main: blank.id })),
    })
    expect(screen.getByText('blank')).toBeTruthy()
    expect(screen.queryByText('session-5')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 2 个会话' })).toBeTruthy()
  })

  it('pins the blank while collapsed drags keep an ordinary source visible', async () => {
    const ordinary = Array.from({ length: 6 }, (_, index) => summary(`session-${index + 1}`, 6 - index))
    const blank = summary('blank', 7, { blank: true })
    const b = mount({
      useSessions: hook(sessionState([blank, ...ordinary], { main: blank.id })),
      useWorkspaces: hook(workspaceState([workspace('alpha', [blank.id, ...ordinary.map(item => item.id)])])),
    })
    await waitFor(() => {
      expect(b.store.getSnapshot().sessionOrderByAccount.alpha)
        .toEqual(['blank', 'session-1', 'session-2', 'session-3', 'session-4', 'session-5', 'session-6'])
    })

    const blankRow = screen.getByText('新会话').closest('[role="treeitem"]') as HTMLElement
    expect(blankRow.draggable).toBe(false)
    fireEvent.dragStart(blankRow, { dataTransfer: dragData() })
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha)
      .toEqual(['blank', 'session-1', 'session-2', 'session-3', 'session-4', 'session-5', 'session-6'])

    blankRow.getBoundingClientRect = () => ({
      top: 200, bottom: 234, left: 0, right: 200, width: 200, height: 34,
      x: 0, y: 200, toJSON: () => ({}),
    })
    const session5 = screen.getByText('session-5').closest('[role="treeitem"]') as HTMLElement
    fireEvent.dragStart(session5, { dataTransfer: dragData() })
    fireDrag(blankRow, 'drop', 205)
    dragEnd(session5)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha)
      .toEqual(['blank', 'session-5', 'session-1', 'session-2', 'session-3', 'session-4', 'session-6'])
    expect(screen.getByText('session-5')).toBeTruthy()
    expect(screen.queryByText('session-6')).toBeNull()
  })

  it('reorders a newly exposed batch row while preserving the blank and hidden tail', () => {
    const ordinary = Array.from({ length: 12 }, (_, index) => summary(`session-${index + 1}`, 12 - index))
    const blank = summary('blank', 13, { blank: true })
    const b = mount({
      useSessions: hook(sessionState([blank, ...ordinary], { main: blank.id })),
      useWorkspaces: hook(workspaceState([workspace('alpha', [blank.id, ...ordinary.map(item => item.id)])])),
    })
    fireEvent.click(screen.getByRole('button', { name: '展开其余 7 个会话' }))
    const source = screen.getByText('session-10').closest('[role="treeitem"]') as HTMLElement
    const target = screen.getByText('session-6').closest('[role="treeitem"]') as HTMLElement
    target.getBoundingClientRect = () => ({
      top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34,
      x: 0, y: 100, toJSON: () => ({}),
    })
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(target, 'drop', 105)

    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual([
      'blank', 'session-1', 'session-2', 'session-3', 'session-4', 'session-5',
      'session-10', 'session-6', 'session-7', 'session-8', 'session-9', 'session-11', 'session-12',
    ])
    expect(screen.getAllByRole('treeitem').slice(1).map(row => row.querySelector('[class*="title"]')?.textContent)).toEqual([
      '新会话', 'session-1', 'session-2', 'session-3', 'session-4', 'session-5',
      'session-10', 'session-6', 'session-7', 'session-8', 'session-9',
    ])
    expect(screen.queryByText('session-11')).toBeNull()
    expect(screen.queryByText('session-12')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 2 个会话' })).toBeTruthy()
  })

  it('discards manual positions on recency selection and switches to Manual on drag', async () => {
    const initial = sessionState([summary('one', 3), summary('two', 2)])
    const b = mount({
      useSessions: hook(initial),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['two', 'one'])])),
    })
    fireEvent.click(screen.getByText('alpha'))
    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '最近更新' }))
    await waitFor(() => {
      const rows = screen.getAllByRole('treeitem').slice(1)
      expect(rows[0]?.textContent).toContain('one')
      expect(rows[1]?.textContent).toContain('two')
    })

    const [one, two] = screen.getAllByRole('treeitem').slice(1) as [HTMLElement, HTMLElement]
    two.getBoundingClientRect = () => ({
      top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34, x: 0, y: 150, toJSON: () => ({}),
    })
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(one, 'drop', 180)
    expect(b.store.getSnapshot().orderBy).toBe('updated')
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(two, 'drop', 180)
    expect(b.store.getSnapshot().orderBy).toBe('manual')
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one'])

    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '手动排序' }))
    expect(screen.getAllByRole('treeitem').slice(1)[0]?.textContent).toContain('two')

    const updated = sessionState([summary('one', 4), summary('two', 2)])
    rerender(b, { useSessions: hook(updated) })
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one'])
    expect(screen.getAllByRole('treeitem').slice(1)[0]?.textContent).toContain('two')

    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '最近更新' }))
    await waitFor(() => {
      expect(b.store.getSnapshot().sessionOrderByAccount).toEqual({})
      expect(screen.getAllByRole('treeitem').slice(1)[0]?.textContent).toContain('one')
    })

    const promoted = sessionState([summary('one', 4), summary('two', 5)])
    rerender(b, { useSessions: hook(promoted) })
    await waitFor(() => {
      expect(b.store.getSnapshot().sessionOrderByAccount).toEqual({})
      expect(screen.getAllByRole('treeitem').slice(1)[0]?.textContent).toContain('two')
    })

    b.view.unmount()
    const restored = mount({
      useSessions: hook(promoted),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['two', 'one'])])),
    })
    expect(restored.store.getSnapshot().sessionOrderByAccount).toEqual({})
    expect(screen.getAllByRole('treeitem').slice(1)[0]?.textContent).toContain('two')
  })

  it('hides archived rows in both modes once the archive set carries them', () => {
    const b = mount({
      useSessions: hook(sessionState([summary('kept-s', 2), summary('gone-s', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['kept-s', 'gone-s'])])),
    })
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.getByText('gone-s')).toBeTruthy()

    // The archive-set echo hides the row in grouped and flat modes.
    rerender(b, { useWorkspaces: hook(workspaceState([workspace('alpha', ['kept-s', 'gone-s'])], [sid('gone-s')])) })
    expect(screen.queryByText('gone-s')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '单列表' }))
    expect(screen.getByText('kept-s')).toBeTruthy()
    expect(screen.queryByText('gone-s')).toBeNull()
  })

  it.each(['workspace', 'flat', 'ungrouped'] as const)(
    'keeps complete %s order through archived filters and both drag partitions',
    async (mode) => {
      const account = mode === 'flat' ? FLAT_SESSION_ORDER_KEY : mode === 'ungrouped' ? UNGROUPED_KEY : 'alpha'
      const saved = ['a', 'p', 'kept-archive', 'b', 'q', 'c']
      const preferences = createWorkspaceViewStore().create()
      preferences.actions.setGroupBy(mode === 'flat' ? 'flat' : 'workspace')
      preferences.actions.setGroupExpanded(account, true)
      preferences.actions.setSessionOrder(account, saved, {})
      const items = ['a', 'p', 'kept-archive', 'b', 'q', 'c', 'missing-archive']
        .map((id, index) => summary(id, 100 - index))
      const b = mount({
        useSessions: hook(sessionState(items)),
        useWorkspaces: hook(workspaceState(
          mode === 'ungrouped' ? [] : [workspace('alpha', items.map(item => item.id))],
          [sid('kept-archive'), sid('missing-archive')],
          [sid('p'), sid('q')],
        )),
      })
      const names = () => screen.getAllByRole('treeitem')
        .filter(row => row.getAttribute('aria-expanded') === null)
        .map(row => row.querySelector('[class*="title"]')?.textContent)
      expect(names()).toEqual(['p', 'q', 'a', 'b', 'c'])
      expect(b.store.getSnapshot().sessionOrderByAccount[account]).toEqual(saved)

      act(() => { b.store.actions.setArchivedFilter('only') })
      await waitFor(() => { expect(names()).toEqual(['kept-archive', 'missing-archive']) })
      expect(b.store.getSnapshot().sessionOrderByAccount[account]).toEqual(saved)
      act(() => { b.store.actions.setArchivedFilter('default') })
      await waitFor(() => { expect(names()).toEqual(['p', 'q', 'a', 'b', 'c']) })

      const dragBefore = (sourceId: string, targetId: string): void => {
        const source = screen.getByText(sourceId).closest('[role="treeitem"]') as HTMLElement
        const target = screen.getByText(targetId).closest('[role="treeitem"]') as HTMLElement
        target.getBoundingClientRect = () => ({
          top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
        })
        fireEvent.dragStart(source, { dataTransfer: dragData() })
        fireDrag(target, 'drop', 105)
      }
      dragBefore('b', 'a')
      expect(b.store.getSnapshot().sessionOrderByAccount[account])
        .toEqual(['b', 'a', 'p', 'kept-archive', 'q', 'c', 'missing-archive'])
      await waitFor(() => { expect(names()).toEqual(['p', 'q', 'b', 'a', 'c']) })
      dragBefore('q', 'p')
      expect(b.store.getSnapshot().sessionOrderByAccount[account])
        .toEqual(['b', 'a', 'q', 'p', 'kept-archive', 'c', 'missing-archive'])
      await waitFor(() => { expect(names()).toEqual(['q', 'p', 'b', 'a', 'c']) })
      b.view.unmount()

      const restored = mount({ useSessions: b.props.useSessions, useWorkspaces: b.props.useWorkspaces })
      expect(names()).toEqual(['q', 'p', 'b', 'a', 'c'])
      act(() => { restored.store.actions.setArchivedFilter('only') })
      await waitFor(() => { expect(names()).toEqual(['kept-archive', 'missing-archive']) })
    },
  )

  it('does not replace a saved flat order when the archived-only view is empty', () => {
    const preferences = createWorkspaceViewStore().create()
    preferences.actions.setGroupBy('flat')
    preferences.actions.setSessionOrder(FLAT_SESSION_ORDER_KEY, ['c', 'a', 'b'], {})
    const b = mount({
      useSessions: hook(sessionState([summary('a', 3), summary('b', 2), summary('c', 1)])),
    })
    act(() => { b.store.actions.setArchivedFilter('only') })
    expect(screen.queryByRole('treeitem')).toBeNull()
    expect(b.store.getSnapshot().sessionOrderByAccount[FLAT_SESSION_ORDER_KEY]).toEqual(['c', 'a', 'b'])
    act(() => { b.store.actions.setArchivedFilter('default') })
    expect(screen.getAllByRole('treeitem').map(row => row.querySelector('[class*="title"]')?.textContent))
      .toEqual(['c', 'a', 'b'])
  })

  it.each(['show', 'only'] as const)('does not open an archived row in the %s filter; it raises the not-openable notice instead', (filter) => {
    const open = vi.fn()
    const notifyArchivedNotOpenable = vi.fn()
    const b = mount({
      useSessions: hook(sessionState([summary('gone', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['gone'])], [sid('gone')])),
      open,
      notifyArchivedNotOpenable,
    })
    act(() => { b.store.actions.setArchivedFilter(filter) })
    fireEvent.click(screen.getByText('alpha'))
    fireEvent.click(screen.getByText(shown('gone')))
    expect(open).not.toHaveBeenCalled()
    expect(notifyArchivedNotOpenable).toHaveBeenCalledOnce()
    expect(screen.getByText(shown('gone')).closest('[role="treeitem"]')?.getAttribute('aria-description'))
      .toBe('已归档对话暂时无法查看，请取消归档后查看')
  })

  it('does not open an archived search result or clear its query; it raises the not-openable notice instead', async () => {
    const open = vi.fn()
    const notifyArchivedNotOpenable = vi.fn()
    const b = mount({
      useSessions: hook(sessionState([summary('gone', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['gone'])], [sid('gone')])),
      open,
      notifyArchivedNotOpenable,
    })
    act(() => { b.store.actions.setArchivedFilter('show') })
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    const input = screen.getByPlaceholderText('搜索会话')
    fireEvent.change(input, { target: { value: 'gone' } })
    await act(async () => { await Promise.resolve() })
    const row = within(screen.getByRole('tree', { name: '搜索结果' })).getByRole('treeitem')
    fireEvent.click(row)
    expect(open).not.toHaveBeenCalled()
    expect(notifyArchivedNotOpenable).toHaveBeenCalledOnce()
    expect(row.getAttribute('aria-description')).toBe('已归档对话暂时无法查看，请取消归档后查看')
    expect((input as HTMLInputElement).value).toBe('gone')
  })

  it('offers unarchive on archived search results only', async () => {
    const unarchiveSession = vi.fn(async () => {})
    mount({
      useSessions: hook(sessionState([summary('alive', 2), summary('gone', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['alive', 'gone'])], [sid('gone')])),
      unarchiveSession,
    })
    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '全部对话（显示已归档）' }))
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: 'e' } })
    await act(async () => { await Promise.resolve() })
    const tree = screen.getByRole('tree', { name: '搜索结果' })
    expect(within(tree).getByText(shown('alive'))).toBeTruthy()
    expect(within(tree).getByText(shown('gone'))).toBeTruthy()
    const unarchive = within(tree).getAllByRole('button', { name: '取消归档' })
    expect(unarchive).toHaveLength(1)
    fireEvent.click(unarchive[0]!)
    expect(unarchiveSession).toHaveBeenCalledWith(sid('gone'))
  })

  it('renders a fork child as a top-level row without a session twist', () => {
    const parent = summary('parent-s', 2)
    const child = { ...summary('child-s', 1), parentId: parent.id }
    mount({
      useSessions: hook(sessionState([parent, child])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['parent-s', 'child-s'])])),
    })
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.getByText('child-s')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /展开|收起/ })).toBeNull()
    expect(screen.getByText('child-s').closest('[role="treeitem"]')?.getAttribute('draggable')).toBe('true')
  })

  it('expands the target group before starting a session from its ＋', () => {
    const startSession = vi.fn()
    const b = mount({
      useSessions: hook(sessionState([summary('alpha-s', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['alpha-s'])])),
      startSession,
    })
    startSession.mockImplementation(() => {
      expect(b.store.getSnapshot().groupExpansion).toEqual({ alpha: true })
    })
    expect(screen.queryByText('alpha-s')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '在“alpha”中新建会话' }))
    expect(b.store.getSnapshot().groupExpansion).toEqual({ alpha: true })
    expect(screen.getByText('alpha-s')).toBeTruthy()
    expect(startSession).toHaveBeenCalledWith(wid('alpha'))
  })

  it('auto-expands the Ungrouped bucket for a loose current session; its header has neither menu nor ＋', () => {
    mount({
      useSessions: hook(sessionState([summary('loose', 1)], { main: sid('loose') })),
      useWorkspaces: hook(workspaceState([workspace('alpha', [])])),
    })
    // The loose session's group is UNGROUPED_KEY: expanded by the effect.
    expect(screen.getByText('loose')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '工作区“未分组”的操作' })).toBeNull()
    expect(screen.queryByRole('button', { name: '在“未分组”中新建会话' })).toBeNull()
  })

  it('keeps an already-expanded group when the selection moves within it', () => {
    const first = sessionState([summary('a', 2), summary('b', 1)], { main: sid('a') })
    const b = mount({
      useSessions: hook(first),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['a', 'b'])])),
    })
    expect(screen.getByText('a')).toBeTruthy()
    // Selection hop inside the same group: the effect re-runs and leaves the
    // expansion list unchanged (no duplicate key, group still open).
    rerender(b, { useSessions: hook({ ...first, main: sid('b') }) })
    expect(screen.getByText('b')).toBeTruthy()
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.queryByText('b')).toBeNull()
  })

  it('shows only the current blank session as the localized New Session, excluded from search', () => {
    const currentBlank = summary('alpha-blank', 9, { blank: true })
    const staleBlank = summary('beta-blank', 8, { blank: true })
    const sessions = sessionState(
      [currentBlank, staleBlank],
      { main: currentBlank.id },
    )
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([
        workspace('alpha', ['alpha-blank']), workspace('beta', ['beta-blank']),
      ])),
    })
    expect(screen.getByText('新会话')).toBeTruthy()
    expect(screen.queryByText('alpha-blank')).toBeNull()
    expect(screen.queryByText('beta-blank')).toBeNull()

    rerender(b, { useSessions: hook({ ...sessions, main: staleBlank.id }) })
    expect(screen.getAllByText('新会话')).toHaveLength(1)
    b.store.actions.setGroupBy('flat')
    rerender(b, {})
    expect(screen.getAllByText('新会话')).toHaveLength(1)
    // Search excludes blank rows entirely — neither the canonical stored
    // title nor the localized display label participates in matching.
    fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: 'new session' } })
    expect(screen.queryByText('新会话')).toBeNull()
    fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: '新会话' } })
    expect(screen.queryByText('新会话')).toBeNull()
  })

  it.each(['workspace', 'flat', 'ungrouped'] as const)('keeps a new blank first across %s mode switches and enables drag after the first prompt', (mode) => {
    localStorage.clear()
    const preferences = createWorkspaceViewStore().create()
    preferences.actions.setGroupBy(mode === 'flat' ? 'flat' : 'workspace')
    const account = mode === 'flat' ? FLAT_SESSION_ORDER_KEY : mode === 'ungrouped' ? UNGROUPED_KEY : 'alpha'
    preferences.actions.setGroupExpanded(account, true)
    const groups = (ids: string[]) => hook(workspaceState(mode === 'ungrouped' ? [] : [workspace('alpha', ids)]))
    const b = mount({
      useSessions: hook(sessionState([summary('old', 100), summary('mid', 200)])),
      useWorkspaces: groups(['old', 'mid']),
    })
    const names = () => screen.getAllByRole('treeitem').filter(row => row.getAttribute('aria-expanded') === null)
      .map(row => row.querySelector('[class*="title"]')?.textContent)
    const pick = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
      fireEvent.click(screen.getByRole('menuitem', { name }))
    }
    pick('手动排序')
    pick('最近更新')
    rerender(b, {
      useSessions: hook(sessionState([
        summary('old', 100), summary('mid', 200), summary('blank', 1, { blank: true }),
      ], { main: sid('blank') })),
      useWorkspaces: groups(['old', 'mid', 'blank']),
    })
    expect(names()).toEqual(['新会话', 'mid', 'old'])
    expect(b.store.getSnapshot().orderBy).toBe('updated')
    pick('手动排序')
    expect(names()).toEqual(['新会话', 'mid', 'old'])
    pick('最近更新')
    const blank = screen.getByText('新会话').closest('[role="treeitem"]') as HTMLElement
    expect(blank.draggable).toBe(false)
    const old = screen.getByText('old').closest('[role="treeitem"]') as HTMLElement
    old.getBoundingClientRect = () => ({
      top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34, x: 0, y: 150, toJSON: () => ({}),
    })
    fireEvent.dragStart(blank, { dataTransfer: dragData() })
    fireDrag(old, 'drop', 180)
    expect(names()).toEqual(['新会话', 'mid', 'old'])
    b.view.unmount()
    const restored = mount({ useSessions: b.props.useSessions, useWorkspaces: b.props.useWorkspaces })
    expect(names()).toEqual(['新会话', 'mid', 'old'])
    rerender(restored, { useSessions: hook(sessionState([
      summary('old', 100), summary('mid', 200), summary('blank', 300),
    ], { main: sid('blank') })) })
    expect(names()).toEqual(['blank', 'mid', 'old'])
    const ordinaryBlank = screen.getByText('blank').closest('[role="treeitem"]') as HTMLElement
    expect(ordinaryBlank.draggable).toBe(true)
    const restoredOld = screen.getByText('old').closest('[role="treeitem"]') as HTMLElement
    restoredOld.getBoundingClientRect = () => old.getBoundingClientRect()
    fireEvent.dragStart(ordinaryBlank, { dataTransfer: dragData() })
    fireDrag(restoredOld, 'drop', 180)
    expect(names()).toEqual(['mid', 'old', 'blank'])
    rerender(restored, {
      useSessions: hook(sessionState([
        summary('old', 100), summary('mid', 200), summary('blank', 300), summary('new-blank', 1, { blank: true }),
      ], { main: sid('new-blank') })),
      useWorkspaces: groups(['old', 'mid', 'blank', 'new-blank']),
    })
    expect(names()).toEqual(['新会话', 'mid', 'old', 'blank'])
    pick('最近更新')
    expect(names()).toEqual(['新会话', 'blank', 'mid', 'old'])
    pick('手动排序')
    expect(names()).toEqual(['新会话', 'blank', 'mid', 'old'])
  })

  it('shows local metadata matches immediately, then clears back to the grouped tree', async () => {
    vi.useFakeTimers()
    try {
      const sessions = sessionState([
        summary('needle-row', 2, { displayTitle: 'Needle row' }),
        summary('other-row', 1, { displayTitle: 'Other row' }),
      ])
      mount({
        useSessions: hook(sessions),
        useWorkspaces: hook(workspaceState([workspace('alpha', ['needle-row', 'other-row'])])),
      })
      fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
      const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话')
      fireEvent.change(input, { target: { value: 'needle' } })
      const resultTree = screen.getByRole('tree', { name: '搜索结果' })
      expect(screen.getByText(shown('Needle row'))).toBeTruthy()
      expect(screen.queryByText('Other row')).toBeNull()
      const status = screen.getByRole('status')
      expect(status.getAttribute('aria-label')).toBe('正在搜索会话历史…')
      // Local matches already show, so only one skeleton row trails them.
      expect(status.childElementCount).toBe(1)
      expect(resultTree.contains(status)).toBe(false)

      fireEvent.change(input, { target: { value: 'zzz' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })
      expect(screen.getByText('无匹配会话')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: '清除搜索' }))
      expect(input.value).toBe('')
      expect(screen.getByRole('tree', { name: '会话' })).toBeTruthy()
      // Clicking the field row focuses the input (wide mode).
      fireEvent.click(input.parentElement as HTMLElement)
      expect(document.activeElement).toBe(input)
    } finally {
      vi.useRealTimers()
    }
  })

  it('collapses an empty search on outside click but keeps a non-empty query expanded', () => {
    mount()
    const search = screen.getByRole('button', { name: '搜索会话' })
    fireEvent.click(search)
    expect(search.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(document.body)
    expect(search.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(search)
    const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话')
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.click(document.body)
    expect(search.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(search)
    fireEvent.change(input, { target: { value: 'kept' } })
    fireEvent.click(document.body)
    expect(search.getAttribute('aria-expanded')).toBe('true')
    expect(input.value).toBe('kept')
  })

  it.each(Object.entries({ zh, en, ja, es, fr, de, ru, pt }))('announces pending search without visible footer text in %s', async (_, dictionary) => {
    vi.useFakeTimers()
    try {
      mount({
        t: makeTranslate(dictionary, commonZh),
        useSessions: hook(sessionState([summary('one', 1)])),
        searchSessions: async function* (): AsyncGenerator<SessionSearchFrame> {
          yield { type: 'matches', items: [contentHit('one', 'needle')] }
          yield {
            type: 'done', hasMore: false, available: true, complete: false,
            progress: { state: 'failed' },
          }
        },
      })
      fireEvent.change(screen.getByPlaceholderText(dictionary['search.placeholder']), { target: { value: 'needle' } })
      const status = screen.getByRole('status', { name: dictionary['search.pending'] })
      expect(status.textContent).toBe('')
      await act(async () => { await vi.advanceTimersByTimeAsync(150) })
      expect(screen.queryByRole('status')).toBeNull()
      expect(screen.getByText('needle')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('appends newly indexed matches, then stops at a failed revision without retrying forever', async () => {
    vi.useFakeTimers()
    try {
      let runs = 0
      const searchSessions = vi.fn(async function* (): AsyncGenerator<SessionSearchFrame> {
        runs += 1
        const items = [contentHit('one', 'needle A')]
        if (runs > 1) items.unshift(contentHit('two', 'needle B'))
        yield { type: 'matches', items }
        yield {
          type: 'done', available: true, complete: false, hasMore: false,
          progress: { state: runs === 1 ? 'indexing' : 'failed' },
        }
      })
      mount({ useSessions: hook(sessionState([summary('one', 1), summary('two', 2)])), searchSessions })
      fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: 'needle' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(150) })
      expect(screen.getByRole('status', { name: '正在搜索会话历史…' }).childElementCount).toBe(1)
      await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
      expect(screen.getAllByRole('treeitem').map(row => row.textContent)).toEqual([
        expect.stringContaining('needle A'), expect.stringContaining('needle B'),
      ])
      expect(screen.queryByRole('status')).toBeNull()
      await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
      expect(searchSessions).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports no matches the same way when archived history waits for restoration', async () => {
    mount({ searchSessions: async function* (): AsyncGenerator<SessionSearchFrame> {
      yield { type: 'done', available: true, complete: false, hasMore: false, progress: { state: 'settled' } }
    } })
    fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: 'needle' } })
    // An incomplete index with no hits reads like any other empty search.
    expect(await screen.findByText('无匹配会话')).toBeTruthy()
  })

  it('expands at the bottom, caches subsequent pages and resets on a new query', async () => {
    vi.useFakeTimers()
    try {
      const rows = Array.from({ length: 60 }, (_, i) => summary(`id-${i}`, i + 1))
      const hits = rows.map(row => contentHit(row.id, 'needle'))
      const searchSessions = vi.fn(({ expanded }: { expanded?: boolean }) => searchStream(
        expanded ? hits.slice(20) : hits.slice(0, 20), !expanded,
      ))
      mount({ useSessions: hook(sessionState(rows)), searchSessions })
      const input = screen.getByPlaceholderText('搜索会话')
      fireEvent.change(input, { target: { value: 'needle' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(150) })
      expect(screen.getAllByRole('treeitem')).toHaveLength(20)
      const seat = screen.getByRole('tree').closest('[data-sidebar-list-area]')!
      Object.defineProperties(seat, { clientHeight: { value: 300 }, scrollHeight: { value: 900 } })
      fireEvent.scroll(seat, { target: { scrollTop: 500 } })
      expect(searchSessions).toHaveBeenCalledTimes(1)
      // The page requested at the bottom hides More until it arrives, so a second scroll requests nothing.
      fireEvent.scroll(seat, { target: { scrollTop: 600 } })
      fireEvent.scroll(seat, { target: { scrollTop: 600 } })
      expect(screen.getAllByRole('treeitem')).toHaveLength(20)
      expect(screen.getByRole('status', { name: '正在搜索会话历史…' }).childElementCount).toBe(1)
      await act(async () => { await vi.advanceTimersByTimeAsync(1) })
      expect(searchSessions).toHaveBeenLastCalledWith({
        query: 'needle', archived: 'exclude', expanded: true, continuation: true, seen: rows.slice(0, 20).map(row => row.id),
      }, expect.any(AbortSignal))
      expect(screen.getAllByRole('treeitem')).toHaveLength(40)
      fireEvent.click(screen.getByRole('button', { name: '更多' }))
      expect(screen.getAllByRole('treeitem')).toHaveLength(60)
      expect(screen.queryByRole('status')).toBeNull()
      expect(screen.queryByRole('button', { name: '更多' })).toBeNull()
      expect(searchSessions).toHaveBeenCalledTimes(2)
      fireEvent.change(input, { target: { value: 'other' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(150) })
      expect(screen.getAllByRole('treeitem')).toHaveLength(20)
      expect(searchSessions).toHaveBeenLastCalledWith({ query: 'other', archived: 'exclude' }, expect.any(AbortSignal))
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves a first page that shows More without scrolling until the list area scrolls', async () => {
    vi.useFakeTimers()
    try {
      const rows = Array.from({ length: 40 }, (_, i) => summary(`id-${i}`, i + 1))
      const searchSessions = vi.fn(({ expanded }: { expanded?: boolean }) => searchStream(
        rows.slice(expanded ? 20 : 0, expanded ? 40 : 20).map(row => contentHit(row.id, 'needle')), !expanded,
      ))
      mount({ useSessions: hook(sessionState(rows)), searchSessions })
      fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: 'needle' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(150) })
      expect(screen.getByRole('button', { name: '更多' })).toBeTruthy()
      // The whole first page fits, so the unscrolled list area already shows its bottom.
      const seat = screen.getByRole('tree').closest('[data-sidebar-list-area]')!
      Object.defineProperties(seat, { clientHeight: { value: 900, configurable: true }, scrollHeight: { value: 900, configurable: true } })
      fireEvent.scroll(seat, { target: { scrollTop: 0 } })
      expect(screen.getAllByRole('treeitem')).toHaveLength(20)
      expect(searchSessions).toHaveBeenCalledTimes(1)
      Object.defineProperty(seat, 'scrollHeight', { value: 940 })
      // Focus scrolls More into view at the bottom; that scroll leaves the next page to an activation.
      const more = screen.getByRole('button', { name: '更多' })
      act(() => { more.focus() })
      fireEvent.scroll(seat, { target: { scrollTop: 40 } })
      await act(async () => { await vi.advanceTimersByTimeAsync(1) })
      expect(searchSessions).toHaveBeenCalledTimes(1)
      act(() => { more.blur() })
      fireEvent.scroll(seat, { target: { scrollTop: 40 } })
      await act(async () => { await vi.advanceTimersByTimeAsync(1) })
      expect(searchSessions).toHaveBeenCalledTimes(2)
      expect(screen.getAllByRole('treeitem')).toHaveLength(40)
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens a Host content hit, exits search, and reveals its hidden grouped row', async () => {
    createWorkspaceViewStore().create().actions.setGroupBy('workspace-tree')
    createWorkspaceViewStore().create().actions.setGroupExpanded('root', false)
    vi.useFakeTimers()
    try {
      const open = vi.fn()
      const searchSessions = vi.fn(() => searchStream(
        [contentHit('body-hit', '…the waterfall token appears here…', [{ start: 5, end: 20 }])],
        true,
      ))
      const b = mount({
        useSessions: hook(sessionState([
          summary('newest-1', 6),
          summary('newest-2', 5),
          summary('newest-3', 4),
          summary('newest-4', 3),
          summary('newest-5', 2),
          summary('body-hit', 1, { displayTitle: 'Research notes' }),
        ])),
        useWorkspaces: hook(workspaceState([
          { ...workspace('root', []), path: '/projects' },
          workspace('research', [
            'newest-1', 'newest-2', 'newest-3', 'newest-4', 'newest-5', 'body-hit',
          ], 'Research Workspace'),
        ])),
        open,
        searchSessions,
      })
      const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话')
      fireEvent.change(input, { target: { value: 'waterfall token' } })
      expect(screen.getByRole('status', { name: '正在搜索会话历史…' })).toBeTruthy()
      expect(screen.queryByText('Research notes')).toBeNull()

      await act(async () => { await vi.advanceTimersByTimeAsync(250) })

      expect(searchSessions).toHaveBeenCalledWith({ query: 'waterfall token', archived: 'exclude' }, expect.any(AbortSignal))
      expect(screen.getByText('Research notes')).toBeTruthy()
      expect(screen.queryByText('Research Workspace')).toBeNull()
      expect(screen.getByText('waterfall token', { selector: 'mark' }).parentElement?.textContent)
        .toBe('…the waterfall token appears here…')
      expect(screen.getByRole('button', { name: '更多' }).textContent).toBe('')
      fireEvent.click(screen.getByRole('treeitem'))
      expect(open).toHaveBeenCalledWith(sid('body-hit'))
      expect(input.value).toBe('')
      expect(screen.queryByRole('tree', { name: '搜索结果' })).toBeNull()
      expect(screen.getByRole('tree', { name: '会话' })).toBeTruthy()
      expect(b.store.getSnapshot().groupExpansion).toEqual({ root: true, research: true })
      const targetRow = screen.getByText('Research notes').closest('[role="treeitem"]')
      expect(targetRow).toBeTruthy()
      expect(screen.getByRole('button', { name: '收起' })).toBeTruthy()
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
      expect(scrollIntoView.mock.instances.at(-1)).toBe(targetRow)
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits for authoritative Workspace membership before revealing a grouped search result', async () => {
    const sessions = sessionState([
      summary('newest-1', 6),
      summary('newest-2', 5),
      summary('newest-3', 4),
      summary('newest-4', 3),
      summary('newest-5', 2),
      summary('target', 1, { displayTitle: 'Needle session' }),
    ])
    const pending = { ...workspaceState([]), phase: 'pending' as const, state: 'loading' as const }
    const b = mount({ useSessions: hook(sessions), useWorkspaces: hook(pending) })
    const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话')
    fireEvent.change(input, { target: { value: 'needle' } })
    fireEvent.click(screen.getByRole('treeitem'))

    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(b.store.getSnapshot().groupExpansion).toEqual({})

    rerender(b, {
      useWorkspaces: hook(workspaceState([workspace('research', [
        'newest-1', 'newest-2', 'newest-3', 'newest-4', 'newest-5', 'target',
      ])])),
    })
    await waitFor(() => {
      expect(b.store.getSnapshot().groupExpansion).toEqual({ research: true })
      expect(screen.getByText('Needle session')).toBeTruthy()
    })
    const targetRow = screen.getByText('Needle session').closest('[role="treeitem"]')
    expect(scrollIntoView.mock.instances.at(-1)).toBe(targetRow)
    expect(screen.getByRole('button', { name: '收起' })).toBeTruthy()
  })

  it('waits for the reconnect baseline before resolving reveal membership', async () => {
    const sessions = sessionState([
      summary('newest-1', 6),
      summary('newest-2', 5),
      summary('newest-3', 4),
      summary('newest-4', 3),
      summary('newest-5', 2),
      summary('target', 1, { displayTitle: 'Needle session' }),
    ])
    const reconnecting = {
      ...workspaceState([workspace('stale', [...sessions.ids])]),
      state: 'loading' as const,
    }
    const b = mount({ useSessions: hook(sessions), useWorkspaces: hook(reconnecting) })
    const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话')
    fireEvent.change(input, { target: { value: 'needle' } })
    fireEvent.click(screen.getByRole('treeitem'))

    expect(b.store.getSnapshot().groupExpansion).toEqual({})
    expect(scrollIntoView).not.toHaveBeenCalled()

    rerender(b, {
      useWorkspaces: hook(workspaceState([workspace('current', [...sessions.ids])])),
    })
    await waitFor(() => {
      expect(b.store.getSnapshot().groupExpansion).toEqual({ current: true })
      expect(screen.getByText('Needle session')).toBeTruthy()
    })
    const targetRow = screen.getByText('Needle session').closest('[role="treeitem"]')
    expect(scrollIntoView.mock.instances.at(-1)).toBe(targetRow)
    expect(b.store.getSnapshot().groupExpansion).not.toHaveProperty('stale')
  })

  it('raises the watermark to a search result beyond the initial five rows', () => {
    const items = Array.from({ length: 17 }, (_, index) => summary(`session-${index + 1}`, 17 - index))
    const b = mount({
      useSessions: hook(sessionState(items)),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话')
    fireEvent.change(input, { target: { value: 'session-11' } })
    fireEvent.click(screen.getByRole('treeitem'))

    expect(b.props.open).toHaveBeenCalledWith(sid('session-11'))
    expect(input.value).toBe('')
    expect(screen.getByText('session-11')).toBeTruthy()
    expect(screen.queryByText('session-12')).toBeNull()
    expect(scrollIntoView.mock.instances.at(-1)).toBe(screen.getByText('session-11').closest('[role="treeitem"]'))
    fireEvent.click(screen.getByRole('button', { name: '展开其余 6 个会话' }))
    expect(screen.getByText('session-16')).toBeTruthy()
    fireEvent.click(screen.getByText('alpha'))
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.queryByText('session-6')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 12 个会话' })).toBeTruthy()
  })

  it('reveals a search result beyond the automatic 50-row limit', () => {
    const items = Array.from({ length: 60 }, (_, index) => summary(`session-${index + 1}`, 60 - index))
    mount({
      useSessions: hook(sessionState(items)),
      useWorkspaces: hook(workspaceState([workspace('alpha', items.map(item => item.id))])),
    })
    fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: 'session-58' } })
    fireEvent.click(screen.getByRole('treeitem'))
    expect(screen.getByText('session-58')).toBeTruthy()
    expect(screen.queryByText('session-59')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 2 个会话' })).toBeTruthy()
  })

  it('keeps the bounded group projection when the revealed result is already within it', () => {
    const sessions = sessionState([
      summary('target', 6, { displayTitle: 'Needle session' }),
      summary('second', 5),
      summary('third', 4),
      summary('fourth', 3),
      summary('fifth', 2),
      summary('hidden', 1),
    ])
    mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([workspace('research', [...sessions.ids])])),
    })
    const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话')
    fireEvent.change(input, { target: { value: 'needle' } })
    fireEvent.click(screen.getByRole('treeitem'))

    expect(screen.getByText('Needle session')).toBeTruthy()
    expect(screen.queryByText('hidden')).toBeNull()
    expect(screen.getByRole('button', { name: '展开其余 1 个会话' })).toBeTruthy()
    expect(scrollIntoView).toHaveBeenCalledOnce()
  })

  it('cancels a pending row reveal when a new search begins', () => {
    const sessions = sessionState([summary('target', 1, { displayTitle: 'Needle session' })])
    const pending = { ...workspaceState([]), phase: 'pending' as const, state: 'loading' as const }
    const b = mount({ useSessions: hook(sessions), useWorkspaces: hook(pending) })
    const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话')
    fireEvent.change(input, { target: { value: 'needle' } })
    fireEvent.click(screen.getByRole('treeitem'))

    fireEvent.change(input, { target: { value: 'another query' } })
    fireEvent.change(input, { target: { value: '' } })
    rerender(b, { useWorkspaces: hook(workspaceState([workspace('research', ['target'])])) })

    expect(b.store.getSnapshot().groupExpansion).toEqual({})
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('returns search navigation to the flat list and scrolls to the selected row', () => {
    const open = vi.fn()
    const b = mount({
      useSessions: hook(sessionState([
        summary('target', 2, { displayTitle: 'Needle session' }),
        summary('other', 1),
      ])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['target', 'other'])])),
      open,
    })
    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '单列表' }))
    const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话')
    fireEvent.change(input, { target: { value: 'needle' } })
    fireEvent.click(screen.getByRole('treeitem'))

    expect(open).toHaveBeenCalledWith(sid('target'))
    expect(input.value).toBe('')
    expect(screen.queryByRole('tree', { name: '搜索结果' })).toBeNull()
    const targetRow = screen.getByText('Needle session').closest('[role="treeitem"]')
    expect(targetRow).toBeTruthy()
    expect(screen.queryByText('alpha')).toBeNull()
    expect(scrollIntoView.mock.instances.at(-1)).toBe(targetRow)
    expect(b.store.getSnapshot().groupExpansion).toEqual({})
  })

  it('bounds programmatic search input to a schema-valid request without splitting an astral character', async () => {
    vi.useFakeTimers()
    try {
      const searchSessions = vi.fn(() => searchStream())
      mount({ searchSessions })
      const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话')
      expect(input.maxLength).toBe(500)
      fireEvent.change(input, { target: { value: 'y'.repeat(501) } })
      expect(input.value).toBe('y'.repeat(500))
      const expected = `prefix${'x'.repeat(493)}`
      fireEvent.change(input, {
        target: { value: `prefix\0${'x'.repeat(493)}😀tail` },
      })

      expect(input.value).toBe(expected)
      expect(input.value.length).toBe(499)
      expect(input.value).not.toContain('\0')
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })
      expect(searchSessions).toHaveBeenCalledOnce()
      expect(searchSessions).toHaveBeenCalledWith({ query: expected, archived: 'exclude' }, expect.any(AbortSignal))
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the metadata-only search scope only as an empty state', async () => {
    vi.useFakeTimers()
    try {
      const searchSessions = async function* (): AsyncGenerator<SessionSearchFrame> {
        yield { type: 'done', available: false, complete: true, hasMore: false }
      }
      mount({
        useSessions: hook(sessionState([summary('local', 1, { displayTitle: 'Needle title' })])),
        searchSessions,
      })
      const input = screen.getByPlaceholderText('搜索会话')
      for (const query of ['needle', 'absent']) {
        fireEvent.change(input, { target: { value: query } })
        expect(screen.getByRole('status', { name: '正在搜索会话历史…' })).toBeTruthy()
        await act(async () => { await vi.advanceTimersByTimeAsync(150) })
        expect(screen.queryByRole('status')).toBeNull()
        expect(screen.queryByText('仅搜索会话标题、工作区和会话 ID') !== null).toBe(query === 'absent')
        expect(screen.queryByText('无匹配会话')).toBeNull()
        expect(screen.queryByRole('treeitem') !== null).toBe(query === 'needle')
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps local matches without a warning when Host search fails', async () => {
    vi.useFakeTimers()
    try {
      const held = heldSearchStream()
      const searchSessions = vi.fn(() => held.stream)
      mount({
        useSessions: hook(sessionState([
          summary('local-hit', 1, { displayTitle: 'Needle title' }),
        ])),
        useWorkspaces: hook(workspaceState([workspace('alpha', ['local-hit'])])),
        searchSessions,
      })
      fireEvent.change(screen.getByPlaceholderText('搜索会话'), {
        target: { value: 'needle' },
      })
      expect(screen.getByText(shown('Needle title'))).toBeTruthy()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(250)
        held.fail(new Error('index unavailable'))
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(screen.getByText(shown('Needle title'))).toBeTruthy()
      expect(screen.queryByText('内容搜索暂不可用，仅显示名称匹配。')).toBeNull()
      expect(screen.queryByText('无匹配会话')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('says no sessions match when Host search fails and nothing matches locally', async () => {
    vi.useFakeTimers()
    try {
      const held = heldSearchStream()
      mount({ searchSessions: vi.fn(() => held.stream) })
      fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: 'absent' } })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150)
        held.fail(new Error('index unavailable'))
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(screen.queryByRole('status')).toBeNull()
      expect(screen.getByText('无匹配会话')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('aborts a superseded request and ignores its stale result', async () => {
    vi.useFakeTimers()
    try {
      const first = heldSearchStream()
      const searchSessions = vi.fn((request: { query: string }, _signal: AbortSignal) => request.query === 'first'
        ? first.stream
        : searchStream([contentHit('second-hit', 'second excerpt')]))
      mount({
        useSessions: hook(sessionState([
          summary('first-hit', 2, { displayTitle: 'Old result' }),
          summary('second-hit', 1, { displayTitle: 'Fresh result' }),
        ])),
        searchSessions,
      })
      const input = screen.getByPlaceholderText('搜索会话')
      fireEvent.change(input, { target: { value: 'first' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })
      const firstSignal = searchSessions.mock.calls[0]?.[1] as AbortSignal
      expect(firstSignal.aborted).toBe(false)

      fireEvent.change(input, { target: { value: 'second' } })
      expect(firstSignal.aborted).toBe(true)
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })
      expect(screen.getByText('Fresh result')).toBeTruthy()

      await act(async () => {
        first.release([
          { type: 'matches', items: [contentHit('first-hit', 'stale excerpt')] },
          { type: 'done', hasMore: false, available: true, complete: true },
        ])
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(screen.queryByText('Old result')).toBeNull()
      expect(screen.getByText('Fresh result')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores a rejected request after it has been superseded', async () => {
    vi.useFakeTimers()
    try {
      const first = heldSearchStream()
      const searchSessions = vi.fn((request: { query: string }) => request.query === 'first' ? first.stream : searchStream())
      mount({ searchSessions })
      const input = screen.getByPlaceholderText('搜索会话')
      fireEvent.change(input, { target: { value: 'first' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })

      fireEvent.change(input, { target: { value: 'second' } })
      await act(async () => {
        first.fail(new Error('stale failure'))
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(screen.queryByText('内容搜索暂不可用，仅显示名称匹配。')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows streamed hits before the search finishes and keeps them when the stream fails', async () => {
    vi.useFakeTimers()
    try {
      const gate = Promise.withResolvers<undefined>()
      const searchSessions = vi.fn(async function* (): AsyncGenerator<SessionSearchFrame> {
        yield { type: 'matches', items: [contentHit('early', 'early excerpt')] }
        await gate.promise
        throw new Error('connection lost')
      })
      mount({
        useSessions: hook(sessionState([summary('early', 1, { displayTitle: 'Early result' })])),
        searchSessions,
      })
      fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: 'excerpt' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(150) })
      expect(screen.getByText('Early result')).toBeTruthy()
      expect(screen.getByRole('status', { name: '正在搜索会话历史…' })).toBeTruthy()

      await act(async () => {
        gate.resolve(undefined)
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(screen.getByText('Early result')).toBeTruthy()
      expect(screen.queryByRole('status', { name: '正在搜索会话历史…' })).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([false, true])('stops incomplete searches while collapsed, then resumes the query (wide layout: %s)', async (wide) => {
    vi.useFakeTimers()
    try {
      const searchSessions = vi.fn(async function* (_request: { query: string }, _signal: AbortSignal): AsyncGenerator<SessionSearchFrame> {
        yield { type: 'done', hasMore: false, available: true, complete: false }
      })
      const b = mount({ searchSessions })
      fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: 'needle' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(150) })
      rerender(b, { wide, collapsed: true })
      expect(searchSessions.mock.calls[0]?.[1].aborted).toBe(true)
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
      expect(searchSessions).toHaveBeenCalledOnce()
      rerender(b, { wide: true, collapsed: false })
      expect(screen.getByPlaceholderText<HTMLInputElement>('搜索会话').value).toBe('needle')
      await act(async () => { await vi.advanceTimersByTimeAsync(150) })
      expect(searchSessions).toHaveBeenCalledTimes(2)
      expect(searchSessions).toHaveBeenLastCalledWith({ query: 'needle', archived: 'exclude' }, expect.any(AbortSignal))
    } finally {
      vi.useRealTimers()
    }
  })

  it('repeats an incomplete search after pauses that double up to 30 seconds', async () => {
    vi.useFakeTimers()
    try {
      const searchSessions = vi.fn(async function* (): AsyncGenerator<SessionSearchFrame> {
        yield { type: 'done', hasMore: false, available: true, complete: false }
      })
      mount({ searchSessions })
      fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: 'needle' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(150) })
      const calls: number[] = []
      for (const pause of [2000, 4000, 8000, 16_000, 30_000, 30_000]) {
        await act(async () => { await vi.advanceTimersByTimeAsync(pause - 1) })
        calls.push(searchSessions.mock.calls.length)
        await act(async () => { await vi.advanceTimersByTimeAsync(1) })
      }
      expect(calls).toEqual([1, 2, 3, 4, 5, 6])
      expect(searchSessions).toHaveBeenCalledTimes(7)
    } finally {
      vi.useRealTimers()
    }
  })

  it('repeats an incomplete search only after the synced pauses arrive', async () => {
    vi.useFakeTimers()
    try {
      const searchSessions = vi.fn(async function* (): AsyncGenerator<SessionSearchFrame> {
        yield { type: 'done', hasMore: false, available: true, complete: false }
      })
      const b = mount({
        searchSessions,
        useSearchRetryMs: selector => selector(undefined),
        useSearchRetryMaxMs: selector => selector(undefined),
      })
      fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: 'needle' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(150 + 60_000) })
      expect(searchSessions).toHaveBeenCalledOnce()
      rerender(b, { useSearchRetryMs: selector => selector(1000), useSearchRetryMaxMs: selector => selector(30_000) })
      await act(async () => { await vi.advanceTimersByTimeAsync(150) })
      expect(searchSessions).toHaveBeenCalledTimes(2)
      await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
      expect(searchSessions).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows a skeleton after partial results and repeats the search until the Host index covers every Session', async () => {
    vi.useFakeTimers()
    try {
      let runs = 0
      const searchSessions = vi.fn(async function* (): AsyncGenerator<SessionSearchFrame> {
        runs += 1
        yield { type: 'matches', items: [contentHit(runs === 1 ? 'recent' : 'older', 'needle')] }
        if (runs === 2) {
          // A refresh that fails keeps the hits already shown.
          throw new Error('connection lost')
        }
        yield { type: 'done', hasMore: false, available: true, complete: runs >= 3 }
      })
      mount({
        useSessions: hook(sessionState([
          summary('recent', 2, { displayTitle: 'Recent title' }),
          summary('older', 1, { displayTitle: 'Older title' }),
        ])),
        searchSessions,
      })
      fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: 'needle' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(150) })
      expect(screen.getByText('Recent title')).toBeTruthy()
      expect(screen.getByRole('status', { name: '正在搜索会话历史…' }).childElementCount).toBe(1)
      await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
      expect(searchSessions).toHaveBeenCalledTimes(2)
      expect(screen.getByText('Recent title')).toBeTruthy()
      // A failed refresh stops retries and removes the skeleton.
      expect(screen.queryByRole('status')).toBeNull()
      fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: 'needles' } })
      fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: 'needle' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(150) })
      expect(screen.getByText('Older title')).toBeTruthy()
      expect(screen.queryByRole('status')).toBeNull()
      await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
      expect(searchSessions).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['default', 'exclude'],
    ['show', 'include'],
    ['only', 'only'],
  ] as const)('asks the Host for archived Sessions per the %s archived filter', async (filter, archived) => {
    vi.useFakeTimers()
    try {
      const searchSessions = vi.fn(() => searchStream())
      const b = mount({ searchSessions })
      act(() => { b.store.actions.setArchivedFilter(filter) })
      fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: 'needle' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(150) })
      expect(searchSessions).toHaveBeenCalledExactlyOnceWith({ query: 'needle', archived }, expect.any(AbortSignal))
    } finally {
      vi.useRealTimers()
    }
  })

  it('searches again when the archive set changes unless archived Sessions are included either way', async () => {
    vi.useFakeTimers()
    try {
      const searchSessions = vi.fn(() => searchStream())
      const b = mount({ searchSessions })
      fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: 'needle' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(150) })
      // Unarchiving a Session elsewhere can add a content match that the first search left out.
      rerender(b, { useWorkspaces: hook(workspaceState([], [sid('old')])) })
      await act(async () => { await vi.advanceTimersByTimeAsync(150) })
      expect(searchSessions).toHaveBeenCalledTimes(2)
      act(() => { b.store.actions.setArchivedFilter('show') })
      await act(async () => { await vi.advanceTimersByTimeAsync(150) })
      rerender(b, { useWorkspaces: hook(workspaceState([], [])) })
      await act(async () => { await vi.advanceTimersByTimeAsync(150) })
      expect(searchSessions).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('marks every matched range and moves a long lead before the leading match out of view', async () => {
    vi.useFakeTimers()
    try {
      const lead = 'x'.repeat(80)
      const snippet = `${lead} alpha and beta here`
      const searchSessions = vi.fn(() => searchStream([
        contentHit('marked', snippet, [
          { start: 81, end: 86 },
          { start: 83, end: 90 },
          { start: 91, end: 95 },
          { start: 95, end: 95 },
          { start: 95, end: 100 },
          { start: 100, end: 110 },
        ]),
        contentHit('plain', 'no match ranges'),
      ]))
      mount({
        useSessions: hook(sessionState([
          summary('marked', 2, { displayTitle: 'Marked row' }),
          summary('plain', 1, { displayTitle: 'Plain row' }),
        ])),
        searchSessions,
      })
      fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: 'alpha beta' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(150) })
      const excerpt = screen.getByText('alpha', { selector: 'mark' }).parentElement
      expect([...excerpt?.querySelectorAll('mark') ?? []].map(mark => mark.textContent)).toEqual(['alpha', 'beta', ' here'])
      expect(excerpt?.textContent).toBe(`…${'x'.repeat(15)} alpha and beta here`)
      expect(screen.getByText('no match ranges').querySelector('mark')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
  it('shows the no-sessions empty state in both modes and resolves an empty search', async () => {
    vi.useFakeTimers()
    try {
      const b = mount()
      expect(screen.getByText('暂无会话')).toBeTruthy()
      b.store.actions.setGroupBy('flat')
      rerender(b, {})
      expect(screen.getByText('暂无会话')).toBeTruthy()
      fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: 'x' } })
      // No matches yet, so the empty list shows two skeleton rows.
      expect(screen.getByRole('status', { name: '正在搜索会话历史…' }).childElementCount).toBe(2)
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })
      expect(screen.getByText('无匹配会话')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['clear', 'escape', 'outside'] as const)('animates %s search dismissal without carrying spacing motion through the rail', (dismissal) => {
    vi.useFakeTimers()
    try {
      const b = mount()
      const add = screen.getByRole('button', { name: '添加工作区' })
      const header = add.closest('[class*="sectionHeader"]')!
      // jsdom observes the motion opt-in; the browser suite measures the resulting transitions.
      const motionEnabled = () => header.className.includes('searchSpacingMotion')
      expect(motionEnabled()).toBe(false)
      fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
      expect(motionEnabled()).toBe(true)
      rerender(b, { wide: false })
      expect(motionEnabled()).toBe(false)
      rerender(b, { wide: true })
      expect(motionEnabled()).toBe(false)
      const input = screen.getByPlaceholderText<HTMLInputElement>('搜索会话')
      if (dismissal === 'clear') {
        fireEvent.change(input, { target: { value: 'query' } })
        fireEvent.click(screen.getByRole('button', { name: '清除搜索' }))
      } else if (dismissal === 'escape') {
        fireEvent.change(input, { target: { value: 'query' } })
        fireEvent.keyDown(input, { key: 'Escape' })
      } else fireEvent.click(document.body)
      expect(motionEnabled()).toBe(true)
      expect(input.value).toBe('')
      expect(screen.getByRole('button', { name: '搜索会话' }).getAttribute('aria-expanded')).toBe('false')
      expect(screen.getByRole('button', { name: '添加工作区' })).toBe(add)
      expect(add.closest('[class*="sectionHeader"]')).toBe(header)
      rerender(b, { wide: false })
      fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
      rerender(b, { wide: true })
      expect(motionEnabled()).toBe(false)
      act(() => { vi.advanceTimersByTime(300) })
      expect(document.activeElement).toBe(screen.getByPlaceholderText('搜索会话'))
      expect(screen.getByRole('button', { name: '添加工作区' })).toBe(add)
    } finally {
      vi.useRealTimers()
    }
  })

  it('preserves the add button and its open directory flow across rail layout changes', () => {
    const b = mount({ wide: false })
    const add = screen.getByRole('button', { name: '添加工作区' })
    fireEvent.click(add)
    const flow = screen.getByTestId('directory-flow')
    for (const wide of [true, false, true]) {
      rerender(b, { wide })
      expect(screen.getByRole('button', { name: '添加工作区' })).toBe(add)
      expect(screen.getByTestId('directory-flow')).toBe(flow)
    }
  })

  it.each([false, true])('commits rail search intent before synchronously expanding the shell (prior search: %s)', (usedSearch) => {
    const layout = createSnapshotStore({ wide: usedSearch })
    const useLayout = bindSnapshotSelector(layout)
    const b = mount({ wide: false, expandSidebar: () => { layout.set({ wide: true }) } })
    const committedSearchStates: boolean[] = []
    function Shell() {
      return <WorkspaceBrowser {...b.props} wide={useLayout(state => state.wide)} />
    }
    b.view.rerender(<Profiler id="rail-search" onRender={() => {
      // The shell's external-store update can commit before state queued by a passive effect.
      if (screen.queryByPlaceholderText('搜索会话') === null) return
      committedSearchStates.push(screen.getByRole('button', { name: '搜索会话' }).getAttribute('aria-expanded') === 'true')
    }}><Shell /></Profiler>)
    if (usedSearch) {
      fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
      fireEvent.keyDown(screen.getByPlaceholderText('搜索会话'), { key: 'Escape' })
      act(() => { layout.set({ wide: false }) })
    }
    committedSearchStates.length = 0
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    expect(committedSearchStates.length).toBeGreaterThan(0)
    expect(committedSearchStates.every(Boolean)).toBe(true)
    expect(screen.getByRole('button', { name: '搜索会话' }).getAttribute('aria-expanded')).toBe('true')
  })

  it('treats a new shortcut source with no request as idle', () => {
    const b = mount()
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    fireEvent.keyDown(screen.getByPlaceholderText('搜索会话'), { key: 'Escape' })
    const controls = createWorkspaceShortcutControls()
    rerender(b, { useWorkspaceShortcuts: bindSnapshotSelector(controls.state), requestSearch: controls.search })
    expect(screen.getByRole('button', { name: '搜索会话' }).getAttribute('aria-expanded')).toBe('false')
    act(() => { controls.search() })
    expect(screen.getByRole('button', { name: '搜索会话' }).getAttribute('aria-expanded')).toBe('true')
  })

  it('expands an inert drawer with retained wide content before focusing search', () => {
    vi.useFakeTimers()
    try {
      const expandSidebar = vi.fn(() => { b.view.container.removeAttribute('inert') })
      const b = mount({ wide: true, expandSidebar })
      b.view.container.setAttribute('inert', '')
      act(() => { b.controls.search() })
      expect(expandSidebar).toHaveBeenCalledOnce()
      act(() => { vi.advanceTimersByTime(300) })
      expect(document.activeElement).toBe(screen.getByPlaceholderText('搜索会话'))
    } finally {
      vi.useRealTimers()
    }
  })

  it('rail state renders icon controls that request expansion', () => {
    vi.useFakeTimers()
    try {
      const expandSidebar = vi.fn()
      const b = mount({ wide: false, expandSidebar })
      // No wide chrome in rail state.
      expect(screen.queryByText('工作区')).toBeNull()
      expect(screen.queryByPlaceholderText('搜索会话')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
      expect(expandSidebar).toHaveBeenCalledTimes(1)
      // The input accepts typing during the slide and does not reclaim focus afterward.
      rerender(b, { wide: true })
      const input = screen.getByPlaceholderText('搜索会话')
      expect(document.activeElement).toBe(input)
      const clear = screen.getByRole('button', { name: '清除搜索' })
      clear.focus()
      act(() => { vi.advanceTimersByTime(300) })
      expect(document.activeElement).toBe(clear)
      fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
      expect(expandSidebar).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('dismisses a rail-opened search on the next outside click without a timer', () => {
    const b = mount({ wide: false })
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    rerender(b, { wide: true })
    expect(document.activeElement).toBe(screen.getByPlaceholderText('搜索会话'))
    fireEvent.click(document.body)
    expect(screen.getByRole('button', { name: '搜索会话' }).getAttribute('aria-expanded')).toBe('false')
  })

  it('rail add-workspace raises the directory flow in place, with no menu and no expansion', () => {
    const expandSidebar = vi.fn()
    mount({ wide: false, expandSidebar, useWorkspaces: hook(workspaceState([workspace('alpha', [])])) })
    fireEvent.click(screen.getByRole('button', { name: '添加工作区' }))
    expect(expandSidebar).not.toHaveBeenCalled()
    // Adding is the header's only action, so the gesture IS that action: no
    // one-row popover, and existing workspaces stay in the tree below.
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'alpha' })).toBeNull()
    expect(screen.getByTestId('directory-flow')).toBeTruthy()
  })

  it('hides the add button when no directory-flow occupant is composed', () => {
    mount({
      useWorkspaces: hook(workspaceState([workspace('alpha', [])])),
      useDirectoryFlow: bindSnapshotSelector({ getSnapshot: () => false, subscribe: () => () => {} }),
    })
    // Nothing to add with, so the header offers no dead button.
    expect(screen.queryByRole('button', { name: '添加工作区' })).toBeNull()
    expect(screen.getByText('alpha')).toBeTruthy()
  })

  it('uses the full expanded Workspace section when resolving a Workspace drop half', () => {
    const insertWorkspaceBefore = vi.fn(async () => {})
    const sessions = sessionState(Array.from({ length: 5 }, (_, index) => summary(`beta-${index}`, index)))
    mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([
        workspace('alpha', []),
        workspace('beta', sessions.ids),
        workspace('tail', []),
      ])),
      insertWorkspaceBefore,
    })
    fireEvent.click(screen.getByText('beta'))
    const source = screen.getByText('tail').closest('[role="treeitem"]') as HTMLElement
    let targetSection = screen.getByText('beta').closest('[role="treeitem"]')?.parentElement as HTMLElement
    while (targetSection.parentElement?.getAttribute('role') !== 'tree') {
      targetSection = targetSection.parentElement as HTMLElement
    }
    targetSection.getBoundingClientRect = () => ({
      top: 100, bottom: 300, left: 0, right: 200, width: 200, height: 200, x: 0, y: 100, toJSON: () => ({}),
    })
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    // y=190 is below the header row but still in the top half of the whole
    // expanded section, so the target is before beta rather than after it.
    fireDrag(targetSection, 'drop', 190)
    expect(insertWorkspaceBefore).toHaveBeenCalledWith(wid('tail'), wid('beta'))
  })

  it('draws the first Workspace insertion boundary on the scroll container', () => {
    mount({
      useWorkspaces: hook(workspaceState([
        workspace('alpha', []),
        workspace('beta', []),
      ])),
    })
    const source = screen.getByText('beta').closest('[role="treeitem"]') as HTMLElement
    let firstSection = screen.getByText('alpha').closest('[role="treeitem"]')?.parentElement as HTMLElement
    while (firstSection.parentElement?.getAttribute('role') !== 'tree') {
      firstSection = firstSection.parentElement as HTMLElement
    }
    firstSection.getBoundingClientRect = () => ({
      top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
    })
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(firstSection, 'dragOver', 105)
    expect(firstSection.parentElement?.className).toContain('listTopDropActive')
    const marker = firstSection.parentElement?.previousElementSibling
    expect(marker?.className).toContain('listTopDropIndicator')
  })

  it('accepts a document-level drop and commits the last Workspace marker on drag end', () => {
    const insertWorkspaceBefore = vi.fn(async () => {})
    mount({
      useWorkspaces: hook(workspaceState([
        workspace('alpha', []),
        workspace('beta', []),
        workspace('tail', []),
      ])),
      insertWorkspaceBefore,
    })
    const source = screen.getByText('tail').closest('[role="treeitem"]') as HTMLElement
    let target = screen.getByText('beta').closest('[role="treeitem"]')?.parentElement as HTMLElement
    while (target.parentElement?.getAttribute('role') !== 'tree') {
      target = target.parentElement as HTMLElement
    }
    target.getBoundingClientRect = () => ({
      top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
    })
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(target, 'dragOver', 105)
    const outsideDrop = createEvent.drop(document.body)
    Object.defineProperty(outsideDrop, 'dataTransfer', { value: dragData() })
    fireEvent(document.body, outsideDrop)
    expect(outsideDrop.defaultPrevented).toBe(true)
    dragEnd(source)
    expect(insertWorkspaceBefore).toHaveBeenCalledWith(wid('tail'), wid('beta'))
  })

  it('persists a grouped drag locally and skips no-op drops', () => {
    const sessions = sessionState([summary('one', 3), summary('two', 2), summary('three', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two', 'three'])])),
    })
    fireEvent.click(screen.getByText('alpha'))
    const rows = screen.getAllByRole('treeitem').slice(1) // drop the group header
    const [one, , three] = rows as [HTMLElement, HTMLElement, HTMLElement]
    three.getBoundingClientRect = () => ({
      top: 200, bottom: 234, left: 0, right: 200, width: 200, height: 34, x: 0, y: 200, toJSON: () => ({}),
    })
    const dataTransfer = dragData()
    fireEvent.dragStart(one, { dataTransfer })
    // Drop on the top half of "three": insert one before three.
    fireDrag(three, 'dragOver', 205)
    fireDrag(three, 'drop', 205)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one', 'three'])

    // Dropping right back onto its own position is a no-op — top half
    // (anchor = itself) and bottom half (anchor = the next root) alike.
    fireEvent.dragStart(one, { dataTransfer })
    one.getBoundingClientRect = () => ({
      top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
    })
    fireDrag(one, 'dragOver', 105)
    fireDrag(one, 'drop', 105)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one', 'three'])
    fireEvent.dragStart(one, { dataTransfer })
    fireDrag(one, 'drop', 130)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one', 'three'])
  })

  it('drags a pinned row by moving its position in the complete Session sequence', () => {
    const sessions = sessionState([
      summary('one', 4), summary('two', 3), summary('three', 2), summary('four', 1),
    ])
    createWorkspaceViewStore().create().actions.setSessionOrder('alpha', ['three', 'one', 'four', 'two'], {})
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState(
        [workspace('alpha', ['one', 'two', 'three', 'four'])], [], [sid('one'), sid('two')],
      )),
    })
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.getAllByRole('treeitem').slice(1).map(row => row.textContent)).toEqual([
      expect.stringContaining('one'), expect.stringContaining('two'),
      expect.stringContaining('three'), expect.stringContaining('four'),
    ])
    const one = screen.getByText('one').closest('[role="treeitem"]') as HTMLElement
    const two = screen.getByText('two').closest('[role="treeitem"]') as HTMLElement
    one.getBoundingClientRect = () => ({
      top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
    })
    fireEvent.dragStart(two, { dataTransfer: dragData() })
    fireDrag(one, 'dragOver', 105)
    fireDrag(one, 'drop', 105)
    dragEnd(two)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['three', 'two', 'one', 'four'])
    expect(screen.getAllByRole('treeitem').slice(1).map(row => row.textContent)).toEqual([
      expect.stringContaining('two'), expect.stringContaining('one'),
      expect.stringContaining('three'), expect.stringContaining('four'),
    ])

    // Dropping the trailing pinned row after the leading one restates the
    // current block: a no-op that writes nothing.
    const oneAgain = screen.getByText('one').closest('[role="treeitem"]') as HTMLElement
    const twoAgain = screen.getByText('two').closest('[role="treeitem"]') as HTMLElement
    twoAgain.getBoundingClientRect = () => ({
      top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
    })
    fireEvent.dragStart(oneAgain, { dataTransfer: dragData() })
    fireDrag(twoAgain, 'drop', 130)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['three', 'two', 'one', 'four'])
  })

  it('keeps pinned and unpinned rows in separate drag domains', () => {
    const sessions = sessionState([summary('one', 2), summary('two', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two'])], [], [sid('one')])),
    })
    fireEvent.click(screen.getByText('alpha'))
    const one = screen.getByText('one').closest('[role="treeitem"]') as HTMLElement
    const two = screen.getByText('two').closest('[role="treeitem"]') as HTMLElement
    for (const row of [one, two]) {
      row.getBoundingClientRect = () => ({
        top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
      })
    }
    const before = b.store.getSnapshot().sessionOrderByAccount.alpha

    // A pinned source ignores unpinned targets…
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(two, 'dragOver', 105)
    fireDrag(two, 'drop', 105)
    dragEnd(one)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(before)

    // …and an unpinned source ignores pinned targets.
    fireEvent.dragStart(two, { dataTransfer: dragData() })
    fireDrag(one, 'dragOver', 105)
    fireDrag(one, 'drop', 105)
    dragEnd(two)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(before)
  })

  it('ignores a pinned drop whose pin state moved in flight', () => {
    const sessions = sessionState([summary('one', 3), summary('two', 2), summary('three', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState(
        [workspace('alpha', ['one', 'two', 'three'])], [], [sid('one'), sid('two')],
      )),
    })
    fireEvent.click(screen.getByText('alpha'))
    const before = b.store.getSnapshot().sessionOrderByAccount.alpha
    const markTarget = (): HTMLElement => {
      const two = screen.getByText('two').closest('[role="treeitem"]') as HTMLElement
      two.getBoundingClientRect = () => ({
        top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
      })
      return two
    }

    // The target unpins in flight: its id left the pinned block.
    let one = screen.getByText('one').closest('[role="treeitem"]') as HTMLElement
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(markTarget(), 'dragOver', 105)
    rerender(b, {
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two', 'three'])], [], [sid('one')])),
    })
    dragEnd(within(b.view.container).getByText('one').closest('[role="treeitem"]') as HTMLElement)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(before)

    // The source unpins in flight.
    rerender(b, {
      useWorkspaces: hook(workspaceState(
        [workspace('alpha', ['one', 'two', 'three'])], [], [sid('one'), sid('two')],
      )),
    })
    one = screen.getByText('one').closest('[role="treeitem"]') as HTMLElement
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(markTarget(), 'dragOver', 105)
    rerender(b, {
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two', 'three'])], [], [sid('two')])),
    })
    dragEnd(within(b.view.container).getByText('one').closest('[role="treeitem"]') as HTMLElement)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(before)
  })

  it('drags pinned rows within the flat pinned block and keeps cross-block targets inert', () => {
    const sessions = sessionState([summary('one', 3), summary('two', 2), summary('three', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([], [], [sid('one'), sid('two')])),
    })
    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '单列表' }))
    expect(b.store.getSnapshot().sessionOrderByAccount[FLAT_SESSION_ORDER_KEY]).toBeUndefined()
    const one = screen.getByText('one').closest('[role="treeitem"]') as HTMLElement
    const two = screen.getByText('two').closest('[role="treeitem"]') as HTMLElement
    for (const row of [one, two]) {
      row.getBoundingClientRect = () => ({
        top: 100, bottom: 134, left: 0, right: 200, width: 200, height: 34, x: 0, y: 100, toJSON: () => ({}),
      })
    }
    fireEvent.dragStart(two, { dataTransfer: dragData() })
    fireDrag(one, 'dragOver', 105)
    fireDrag(one, 'drop', 105)
    expect(b.store.getSnapshot().sessionOrderByAccount[FLAT_SESSION_ORDER_KEY])
      .toEqual(['two', 'one', 'three'])

    // An unpinned source ignores pinned targets.
    const three = screen.getByText('three').closest('[role="treeitem"]') as HTMLElement
    fireEvent.dragStart(three, { dataTransfer: dragData() })
    fireDrag(one, 'dragOver', 105)
    fireDrag(one, 'drop', 105)
    dragEnd(three)
    expect(b.store.getSnapshot().sessionOrderByAccount[FLAT_SESSION_ORDER_KEY])
      .toEqual(['two', 'one', 'three'])
  })

  it('persists Ungrouped drag order in both modes', async () => {
    const sessions = sessionState([summary('one', 3), summary('two', 2), summary('three', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([])),
    })
    fireEvent.click(screen.getByText('未分组'))

    const dragAfter = (sourceTitle: string, targetTitle: string): void => {
      const source = screen.getByText(sourceTitle).closest('[role="treeitem"]') as HTMLElement
      const target = screen.getByText(targetTitle).closest('[role="treeitem"]') as HTMLElement
      target.getBoundingClientRect = () => ({
        top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34, x: 0, y: 150, toJSON: () => ({}),
      })
      fireEvent.dragStart(source, { dataTransfer: dragData() })
      fireDrag(target, 'drop', 180)
      dragEnd(source)
    }

    dragAfter('one', 'three')
    expect(b.store.getSnapshot().sessionOrderByAccount[UNGROUPED_KEY]).toEqual(['two', 'three', 'one'])
    dragAfter('two', 'one')
    expect(b.store.getSnapshot().sessionOrderByAccount[UNGROUPED_KEY]).toEqual(['three', 'one', 'two'])

    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '最近更新' }))
    await waitFor(() => {
      expect(screen.getAllByRole('treeitem').slice(1).map(row => row.textContent)).toEqual([
        expect.stringContaining('one'), expect.stringContaining('two'), expect.stringContaining('three'),
      ])
      expect(b.store.getSnapshot().sessionOrderByAccount).toEqual({})
    })
    dragAfter('one', 'three')
    expect(b.store.getSnapshot().sessionOrderByAccount[UNGROUPED_KEY]).toEqual(['two', 'three', 'one'])

    b.view.unmount()
    const restored = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([])),
    })
    expect(restored.store.getSnapshot().sessionOrderByAccount[UNGROUPED_KEY]).toEqual(['two', 'three', 'one'])
    expect(screen.getAllByRole('treeitem').slice(1).map(row => row.textContent)).toEqual([
      expect.stringContaining('two'),
      expect.stringContaining('three'),
      expect.stringContaining('one'),
    ])
  })

  it('ignores a drag whose source left the group in flight', () => {
    const sessions = sessionState([summary('one', 2), summary('two', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two'])])),
    })
    fireEvent.click(screen.getByText('alpha'))
    const one = screen.getByText('one').closest('[role="treeitem"]') as HTMLElement
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    // The host dropped "one" from the workspace account while the drag is in
    // flight: the source index is gone but the drop still resolves its anchor.
    rerender(b, { useWorkspaces: hook(workspaceState([workspace('alpha', ['two'])])) })
    const two = screen.getByText('two').closest('[role="treeitem"]') as HTMLElement
    two.getBoundingClientRect = () => ({
      top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34, x: 0, y: 150, toJSON: () => ({}),
    })
    fireDrag(two, 'drop', 155)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toBeUndefined()
  })

  it('drag end without a drop clears markers; bottom-half drop appends past the last row', () => {
    const sessions = sessionState([summary('one', 2), summary('two', 1)])
    const b = mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two'])])),
    })
    fireEvent.click(screen.getByText('alpha'))
    const [one, two] = screen.getAllByRole('treeitem').slice(1) as [HTMLElement, HTMLElement]
    two.getBoundingClientRect = () => ({
      top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34, x: 0, y: 150, toJSON: () => ({}),
    })
    const dataTransfer = dragData()
    fireEvent.dragStart(one, { dataTransfer })
    dragEnd(one)
    // The drag ended: rows no longer accept drops.
    fireDrag(two, 'drop', 180)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toBeUndefined()

    // Bottom half of the last row: append (anchor omitted).
    fireEvent.dragStart(one, { dataTransfer })
    fireDrag(two, 'dragOver', 180)
    fireDrag(two, 'drop', 180)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one'])
  })

  it('accepts a document-level drop and commits the last Session marker on drag end', () => {
    const b = mount({
      useSessions: hook(sessionState([summary('one', 2), summary('two', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two'])])),
    })
    fireEvent.click(screen.getByText('alpha'))
    const [one, two] = screen.getAllByRole('treeitem').slice(1) as [HTMLElement, HTMLElement]
    two.getBoundingClientRect = () => ({
      top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34, x: 0, y: 150, toJSON: () => ({}),
    })
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(two, 'dragOver', 180)
    const outsideDrop = createEvent.drop(document.body)
    Object.defineProperty(outsideDrop, 'dataTransfer', { value: dragData() })
    fireEvent(document.body, outsideDrop)
    expect(outsideDrop.defaultPrevented).toBe(true)
    dragEnd(one)
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toEqual(['two', 'one'])
  })

  it('discards the last Session marker when another drop target claims the Session as a copy', () => {
    const b = mount({
      useSessions: hook(sessionState([summary('one', 2), summary('two', 1)])),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['one', 'two'])])),
    })
    fireEvent.click(screen.getByText('alpha'))
    const [one, two] = screen.getAllByRole('treeitem').slice(1) as [HTMLElement, HTMLElement]
    const rect = () => ({
      top: 150, bottom: 184, left: 0, right: 200, width: 200, height: 34, x: 0, y: 150, toJSON: () => ({}),
    })
    two.getBoundingClientRect = rect
    fireEvent.dragStart(one, { dataTransfer: dragData() })
    fireDrag(two, 'dragOver', 180)
    dragEnd(one, 'copy')
    expect(b.store.getSnapshot().sessionOrderByAccount.alpha).toBeUndefined()

    fireEvent.click(screen.getByRole('button', { name: '视图选项' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '单列表' }))
    const flatOne = screen.getByText('one').closest('[role="treeitem"]') as HTMLElement
    const flatTwo = screen.getByText('two').closest('[role="treeitem"]') as HTMLElement
    flatTwo.getBoundingClientRect = rect
    fireEvent.dragStart(flatOne, { dataTransfer: dragData() })
    fireDrag(flatTwo, 'dragOver', 180)
    dragEnd(flatOne, 'copy')
    expect(b.store.getSnapshot().sessionOrderByAccount[FLAT_SESSION_ORDER_KEY]).toBeUndefined()
    // The marker is gone: an ordinary drag end afterwards commits nothing.
    dragEnd(flatOne)
    expect(b.store.getSnapshot().sessionOrderByAccount[FLAT_SESSION_ORDER_KEY]).toBeUndefined()
  })

  it('labels an unrenamed default Workspace in the reader’s language and every other title verbatim', () => {
    mount({
      useWorkspaces: hook(workspaceState([
        workspace('alpha', [], 'default-workspace'),
        workspace('beta', [], 'default-workspace backup'),
      ])),
    })
    expect(screen.getByRole('button', { name: '工作区“默认工作区”的操作' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '工作区“default-workspace backup”的操作' })).toBeTruthy()
  })

  it('confirms Workspace deletion, explains retention, and blocks duplicate submission', async () => {
    let resolveDelete!: () => void
    const deleteWorkspace = vi.fn(() => new Promise<void>((resolve) => { resolveDelete = resolve }))
    const browser = mount({
      useWorkspaces: hook(workspaceState([workspace('alpha', ['session'], 'Alpha')])),
      deleteWorkspace,
    })
    browser.openDeleteDialog(wid('alpha'), 'Alpha')
    const dialog = screen.getByRole('dialog', { name: '删除工作区' })
    // The removal is a warning: its title carries the warning mark.
    expect(within(dialog).getByRole('heading', { name: '删除工作区' }).querySelector('svg')).not.toBeNull()
    expect(dialog.textContent).toContain('将把“Alpha”从工作区列表中移除')
    expect(dialog.textContent).toContain('文件夹与会话记录会保留')
    expect(dialog.textContent).toContain('其会话将显示在“未分组”下')

    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: '删除' })
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    expect(deleteWorkspace).toHaveBeenCalledOnce()
    expect(deleteWorkspace).toHaveBeenCalledWith(wid('alpha'))
    expect(confirm.disabled).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '取消' }).disabled).toBe(true)
    expect(screen.getByRole('status').textContent).toBe('正在删除工作区…')
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(screen.getByRole('dialog', { name: '删除工作区' })).toBeTruthy()
    await act(async () => { resolveDelete() })
    // RPC success alone does not close: the component waits until its
    // useWorkspaces projection has committed the removal, preventing a stale
    // Workspace frame from leaking into the next gesture.
    expect(screen.getByRole('dialog', { name: '删除工作区' })).toBeTruthy()
    rerender(browser, { useWorkspaces: hook(workspaceState([])) })
    expect(screen.queryByRole('dialog', { name: '删除工作区' })).toBeNull()
  })

  it('keeps the delete dialog open on failure and allows retry or cancellation', async () => {
    const deleteWorkspace = vi.fn()
      .mockRejectedValueOnce(new Error('storage unavailable'))
      .mockRejectedValueOnce('denied')
    const browser = mount({
      useWorkspaces: hook(workspaceState([workspace('alpha', [], 'Alpha')])),
      deleteWorkspace,
    })
    browser.openDeleteDialog(wid('alpha'), 'Alpha')
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('storage unavailable') })
    expect(screen.getByRole('dialog', { name: '删除工作区' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('denied') })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog', { name: '删除工作区' })).toBeNull()
  })

  it('Cancel, Escape, and Close dismiss deletion without calling the action', () => {
    const deleteWorkspace = vi.fn(async () => {})
    const browser = mount({
      useWorkspaces: hook(workspaceState([workspace('alpha', [], 'Alpha')])),
      deleteWorkspace,
    })
    const open = () => {
      browser.openDeleteDialog(wid('alpha'), 'Alpha')
    }
    open()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    open()
    fireEvent.keyDown(document, { key: 'Escape' })
    open()
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(deleteWorkspace).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: '删除工作区' })).toBeNull()
  })

  it('search hides drag affordances (rows are not draggable during search)', () => {
    const sessions = sessionState([summary('needle-a', 2, { displayTitle: 'Needle A' })])
    mount({
      useSessions: hook(sessions),
      useWorkspaces: hook(workspaceState([workspace('alpha', ['needle-a'])])),
    })
    fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: 'needle' } })
    const row = screen.getByText(shown('Needle A')).closest('[role="treeitem"]') as HTMLElement
    expect(row.hasAttribute('draggable')).toBe(false)
  })
})


describe('Workspace tree grouping', () => {
  beforeEach(() => {
    createWorkspaceViewStore().create().actions.setGroupBy('workspace-tree')
  })
  const root = { ...workspace('root', ['root-session'], 'Projects'), path: '/projects' }
  const team = workspace('team', ['team-session'], 'Team')
  const child = { ...workspace('child', ['child-session'], 'Child'), path: '/projects/team/child' }
  const section = (title: string) => screen.getByText(title).closest<HTMLElement>('[class*="groupSection"]')!

  it('adopts a parent directory and preserves its existing draft without confirmation', async () => {
    const b = mount({
      useWorkspaces: hook(workspaceState([child])),
      createWorkspace: vi.fn(async () => root),
      renderSlot: ((_name: string, owner: DirectoryFlowOwnerProps) => owner.open
        ? <button onClick={() => { owner.onPicked('/projects') }}>Pick directory</button> : null) as WorkspaceBrowserProps['renderSlot'],
    })
    fireEvent.click(screen.getByRole('button', { name: '添加工作区' }))
    fireEvent.click(screen.getByRole('button', { name: 'Pick directory' }))
    await waitFor(() => { expect(b.props.startSession).toHaveBeenCalledWith(wid('root'), { clearPreviousDraft: false }) })
    expect(b.props.createWorkspace).toHaveBeenCalledWith({ path: '/projects' })
    expect(screen.queryByRole('dialog')).toBeNull()
    rerender(b, { useWorkspaces: hook(workspaceState([child, root])) })
    expect(within(section('Projects')).getByText('Child')).toBeTruthy()
  })

  it('folding a parent Workspace resets descendant watermarks', () => {
    const rootItems = Array.from({ length: 7 }, (_, index) => summary(`root-${index + 1}`, 30 - index))
    const childItems = Array.from({ length: 7 }, (_, index) => summary(`child-${index + 1}`, 20 - index))
    mount({
      useSessions: hook(sessionState([...rootItems, ...childItems])),
      useWorkspaces: hook(workspaceState([
        { ...root, sessionIds: rootItems.map(item => item.id) },
        { ...child, sessionIds: childItems.map(item => item.id) },
      ])),
    })
    fireEvent.click(screen.getByText('Child'))
    fireEvent.click(within(section('Child')).getByRole('button', { name: '展开其余 2 个会话' }))
    fireEvent.click(within(section('Projects')).getAllByRole('button', { name: '展开其余 2 个会话' })[0]!)
    expect(screen.getByText('child-7')).toBeTruthy()
    expect(screen.getByText('root-7')).toBeTruthy()
    fireEvent.click(screen.getByText('Child'))
    fireEvent.click(screen.getByText('Child'))
    expect(screen.queryByText('child-6')).toBeNull()
    expect(screen.getByText('root-7')).toBeTruthy()
    fireEvent.click(within(section('Child')).getByRole('button', { name: '展开其余 2 个会话' }))
    fireEvent.click(screen.getByText('Projects'))
    fireEvent.click(screen.getByText('Projects'))
    expect(screen.queryByText('root-6')).toBeNull()
    expect(screen.queryByText('child-6')).toBeNull()
  })

  it('does not raise a nested watermark while a folded ancestor hides it', () => {
    const rootItems = [summary('root-1', 30)]
    const childItems = Array.from({ length: 8 }, (_, index) => summary(`child-${index + 1}`, 20 - index))
    const b = mount({
      useSessions: hook(sessionState([...rootItems, ...childItems])),
      useWorkspaces: hook(workspaceState([
        { ...root, sessionIds: rootItems.map(item => item.id) },
        { ...child, sessionIds: childItems.map(item => item.id) },
      ])),
    })
    fireEvent.click(screen.getByText('Child'))
    fireEvent.click(screen.getByText('Projects'))
    const status = (running: boolean) => hook<SessionStatusSnapshot>(new Map([[sid('child-8'), {
      running, pendingInteraction: undefined, completionUnread: false, completionFailed: false,
    }]]))
    rerender(b, { useSessionStatus: status(true) })
    rerender(b, { useSessionStatus: status(false) })
    fireEvent.click(screen.getByText('Projects'))
    expect(screen.getByText('child-5')).toBeTruthy()
    expect(screen.queryByText('child-6')).toBeNull()
    expect(screen.queryByText('child-8')).toBeNull()
  })

  it('nests newly registered ancestors and children while retaining each Workspace session', () => {
    const b = mount({
      useSessions: hook(sessionState([summary('root-session', 1), summary('team-session', 2), summary('child-session', 3)])),
      useWorkspaces: hook(workspaceState([child, root])),
    })
    expect(within(section('Projects')).getByText('Child')).toBeTruthy()
    rerender(b, { useWorkspaces: hook(workspaceState([child, team, root])) })
    expect(within(section('Projects')).getByText('Team')).toBeTruthy()
    expect(within(section('Team')).getByText('Child')).toBeTruthy()
    expect(within(section('Team')).queryByText('root-session')).toBeNull()
    expect(within(section('Projects')).getByText('root-session')).toBeTruthy()
    expect(within(section('Team')).getByText('team-session')).toBeTruthy()
    expect(screen.getAllByText('Child')).toHaveLength(1)
    fireEvent.click(screen.getByText('Child'))
    expect(within(section('Child')).getByText('child-session')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '在“Projects”中新建会话' }))
    expect(b.props.startSession).toHaveBeenCalledWith(root.workspaceId)
    rerender(b, { useWorkspaces: hook(workspaceState([child, root])) })
    expect(screen.queryByText('Team')).toBeNull()
    expect(within(section('Projects')).getByText('Child')).toBeTruthy()
  })

  it('restores collapsed ancestors and keeps the flat view independent', () => {
    const b = mount({ useWorkspaces: hook(workspaceState([root, team, child])) })
    fireEvent.click(screen.getByText('Projects'))
    expect(screen.queryByText('Team')).toBeNull()
    b.view.unmount()
    const restored = mount({ useWorkspaces: b.props.useWorkspaces })
    expect(screen.queryByText('Child')).toBeNull()
    fireEvent.click(screen.getByText('Projects'))
    expect(screen.getByText('Child')).toBeTruthy()
    act(() => { restored.store.actions.setGroupBy('flat') })
    expect(screen.queryByText('Projects')).toBeNull()
    act(() => { restored.store.actions.setGroupBy('workspace-tree') })
    expect(screen.getByText('Child')).toBeTruthy()
  })

  it('drops after an expanded parent through its last descendant', () => {
    const outside = { ...workspace('outside', []), path: '/outside' }
    const tail = { ...workspace('tail', []), path: '/tail' }
    const b = mount({ useWorkspaces: hook(workspaceState([outside, root, team, child, tail])) })
    section('Projects').getBoundingClientRect = () => ({
      top: 0, bottom: 200, left: 0, right: 200, width: 200, height: 200,
      x: 0, y: 0, toJSON: () => ({}),
    })
    const source = screen.getByText('outside').closest('[role="treeitem"]')!
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(section('Child'), 'dragOver', 190)
    fireDrag(section('Child'), 'drop', 190)
    dragEnd(source)
    expect(b.props.insertWorkspaceBefore).toHaveBeenCalledExactlyOnceWith(wid('outside'), wid('tail'))
  })

  it('avoids a Host reorder when only descendants separate adjacent siblings', () => {
    const outside = { ...workspace('outside', []), path: '/outside' }
    const b = mount({ useWorkspaces: hook(workspaceState([root, child, outside])) })
    section('outside').getBoundingClientRect = () => ({
      top: 0, bottom: 200, left: 0, right: 200, width: 200, height: 200,
      x: 0, y: 0, toJSON: () => ({}),
    })
    const source = screen.getByText('Projects').closest('[role="treeitem"]')!
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(section('outside'), 'drop', 10)
    dragEnd(source)
    expect(b.props.insertWorkspaceBefore).not.toHaveBeenCalled()
  })

  it('moves a parent with its descendants while preserving their order', () => {
    const outside = { ...workspace('outside', []), path: '/outside' }
    const other = workspace('other', [])
    const b = mount({ useWorkspaces: hook(workspaceState([root, team, child, other, outside])) })
    const source = screen.getByText('Projects').closest('[role="treeitem"]')!
    fireEvent.dragStart(source, { dataTransfer: dragData() })
    fireDrag(section('outside'), 'drop', 100)
    dragEnd(source)
    expect(b.props.insertWorkspaceBefore).toHaveBeenCalledExactlyOnceWith(root.workspaceId, undefined)
    rerender(b, { useWorkspaces: hook(workspaceState([team, child, other, outside, root])) })
    expect(screen.getAllByRole('treeitem').map(row => row.textContent)).toEqual([
      'outside', 'Projects', 'Team', 'Child', 'other',
    ])
    expect(within(section('Team')).getByText('Child')).toBeTruthy()
  })

  it('keeps a saved ancestor collapse and highlights the current descendant', () => {
    const b = mount({ useWorkspaces: hook(workspaceState([root, team, child])) })
    fireEvent.click(screen.getByText('Projects'))
    rerender(b, {
      useSessions: hook(sessionState([summary('child-session', 1)], { main: sid('child-session') })),
    })
    expect(screen.queryByText('Child')).toBeNull()
    expect(b.store.getSnapshot().groupExpansion.root).toBe(false)
    expect(section('Projects').querySelector('[class*="folderActive"]')).not.toBeNull()
  })

  it('reveals a search hit without persisting default-expanded ancestors', () => {
    const b = mount({
      useWorkspaces: hook(workspaceState([root, team, child])),
      useSessions: hook(sessionState([summary('child-session', 1)])),
    })
    fireEvent.change(screen.getByPlaceholderText('搜索会话'), { target: { value: 'child-session' } })
    fireEvent.click(screen.getByRole('treeitem'))
    expect(b.store.getSnapshot().groupExpansion).toEqual({ child: true })
    expect(screen.getByText('child-session')).toBeTruthy()
  })

  it('keeps Workspace drag within its parent and uses the next displayed sibling as anchor', () => {
    const b = mount({ useWorkspaces: hook(workspaceState([
      workspace('alpha', []), { ...workspace('outside', []), path: '/elsewhere/outside' },
      workspace('beta', []), workspace('gamma', []), root,
    ])) })
    const alpha = screen.getByText('alpha').closest('[role="treeitem"]') as HTMLElement
    const beta = screen.getByText('beta').closest('[role="treeitem"]') as HTMLElement
    const outside = screen.getByText('outside').closest('[role="treeitem"]') as HTMLElement
    fireEvent.dragStart(alpha, { dataTransfer: dragData() })
    fireDrag(beta.parentElement as HTMLElement, 'dragOver', 100)
    fireDrag(outside.parentElement as HTMLElement, 'dragOver', 100)
    fireDrag(outside.parentElement as HTMLElement, 'drop', 100)
    dragEnd(alpha)
    expect(b.props.insertWorkspaceBefore).not.toHaveBeenCalled()
    fireEvent.dragStart(beta, { dataTransfer: dragData() })
    fireDrag(alpha.parentElement as HTMLElement, 'drop', 100)
    dragEnd(beta)
    expect(b.props.insertWorkspaceBefore).not.toHaveBeenCalled()
    fireEvent.dragStart(alpha, { dataTransfer: dragData() })
    fireDrag(beta.parentElement as HTMLElement, 'drop', 100)
    dragEnd(alpha)
    expect(b.props.insertWorkspaceBefore).toHaveBeenCalledOnce()
    expect(b.props.insertWorkspaceBefore).toHaveBeenCalledWith(wid('alpha'), wid('gamma'))
  })
})

describe('Sidebar header actions', () => {
  const header = (): HTMLElement => document.querySelector<HTMLElement>('[data-sidebar-workspace-header]')!
  const cluster = (): HTMLElement => screen.getByRole('button', { name: '视图选项' }).closest<HTMLElement>('[class*="headerActions"]')!
  const tags = (): string[] => [...header().children].map(child => child.tagName.toLowerCase())
  const buttons = (): string[] => [...header().querySelectorAll('button')].map(button => button.getAttribute('aria-label') ?? button.textContent)
  /** The header's markup without the ids React generates for each mount. */
  const markup = (): string => header().outerHTML.replace(/_r_[0-9a-z]+_/gu, '_r_')

  /**
   * The slots as a composition with one header action renders them: the action is a button that adds a fixed
   * directory, and the directory flow shows a way to pick and a way to fail while it is open.
   */
  function withAction() {
    const owners: WorkspaceHeaderActionOwnerProps[] = []
    const outcomes: boolean[] = []
    const rendered: string[] = []
    const renderSlot = ((name: string, owner: object) => {
      rendered.push(name)
      if (name === 'sidebar.workspaces.header.action') {
        const action = owner as WorkspaceHeaderActionOwnerProps
        owners.push(action)
        return (
          <button
            type="button"
            aria-label="Add from elsewhere"
            disabled={action.busy}
            onClick={() => { void action.addWorkspace('/elsewhere/project').then((added) => { outcomes.push(added) }) }}
          />
        )
      }
      const flow = owner as DirectoryFlowOwnerProps
      if (name !== 'sidebar.workspaces.directoryFlow' || !flow.open) return null
      return (
        <div data-testid="directory-flow">
          <button onClick={() => { flow.onPicked('/projects/picked') }}>Pick directory</button>
          <button onClick={() => { flow.onError('the chooser is missing') }}>Fail flow</button>
        </div>
      )
    }) as WorkspaceBrowserProps['renderSlot']
    return { owners, outcomes, rendered, renderSlot, action: () => screen.getByRole<HTMLButtonElement>('button', { name: 'Add from elsewhere' }) }
  }
  const counted = (count: number): WorkspaceBrowserProps['useHeaderActionCount'] => select => select(count)

  it('leaves the header as it is while no action is registered: the list is not rendered and nothing makes room for it', () => {
    const slots = withAction()
    mount({ renderSlot: slots.renderSlot })
    expect(slots.rendered).not.toContain('sidebar.workspaces.header.action')
    // The label, the search seat, the cluster of the two buttons the header always had, and the add menu's root.
    expect(tags()).toEqual(['span', 'div', 'div', 'span'])
    expect(buttons()).toEqual(['搜索会话', '视图选项', '添加工作区'])
    expect(cluster().childElementCount).toBe(2)
    expect(header().querySelector('[style*="workspace-header-action-count"]')).toBeNull()
    // An entry that registers adds one element to the header; when it unregisters, the header is as it was.
    const before = markup()
    cleanup()
    const b = mount({ renderSlot: slots.renderSlot, useHeaderActionCount: counted(1) })
    expect(tags()).toEqual(['span', 'div', 'div', 'div', 'span'])
    rerender(b, { useHeaderActionCount: counted(0) })
    expect(markup()).toBe(before)
  })

  it('renders the actions immediately after the add button, and makes room for each in the cluster', () => {
    const slots = withAction()
    mount({ renderSlot: slots.renderSlot, useHeaderActionCount: counted(2) })
    // The actions follow the add button in the layout and in the focus order.
    expect(buttons()).toEqual(['搜索会话', '视图选项', '添加工作区', 'Add from elsewhere'])
    // They have a cluster of their own, the element after the one that ends with the add button, which is told
    // how many buttons it holds.
    const list = slots.action().parentElement!
    expect(list.previousElementSibling).toBe(cluster())
    expect(cluster().lastElementChild).toBe(screen.getByRole('button', { name: '添加工作区' }))
    expect(list.style.getPropertyValue('--workspace-header-action-count')).toBe('2')
    expect(slots.owners.at(-1)).toMatchObject({ busy: false })
    // The expanded search hides both clusters, which takes their controls out of the focus order.
    const hidden = (element: Element): boolean => element.className.includes('headerActionsHidden')
    expect([hidden(cluster()), hidden(list)]).toEqual([false, false])
    fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
    expect([hidden(cluster()), hidden(list)]).toEqual([true, true])
  })

  it('adds a workspace for the directory an action obtained, as for a picked one, and is busy meanwhile', async () => {
    let answer!: (workspace: WorkspaceView) => void
    const created = workspace('elsewhere', [], 'Elsewhere')
    const slots = withAction()
    const b = mount({
      renderSlot: slots.renderSlot, useHeaderActionCount: counted(1),
      createWorkspace: vi.fn(() => new Promise<WorkspaceView>((resolve) => { answer = resolve })),
    })
    fireEvent.click(slots.action())
    expect(b.props.createWorkspace).toHaveBeenCalledWith({ path: '/elsewhere/project' })
    // The region is busy as while it adopts a pick of its own: the action is disabled, and so is the add command.
    await waitFor(() => { expect(slots.action().disabled).toBe(true) })
    expect(b.controls.state.getSnapshot().directoryBusy).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '添加工作区' }))
    expect(screen.queryByTestId('directory-flow')).toBeNull()

    await act(async () => { answer(created); await Promise.resolve() })
    await waitFor(() => { expect(slots.outcomes).toEqual([true]) })
    // The Workspace opens with a new Session, and its draft stays, as after a picked directory.
    expect(b.props.startSession).toHaveBeenCalledWith(created.workspaceId, { clearPreviousDraft: false })
    await waitFor(() => { expect(slots.action().disabled).toBe(false) })
    expect(b.controls.state.getSnapshot().directoryBusy).toBe(false)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('disables an action while the directory flow is open', async () => {
    const slots = withAction()
    mount({ renderSlot: slots.renderSlot, useHeaderActionCount: counted(1) })
    fireEvent.click(screen.getByRole('button', { name: '添加工作区' }))
    expect(screen.getByTestId('directory-flow')).toBeTruthy()
    // One interaction that adds a workspace at a time: the flow may be a system chooser, which leaves the page usable.
    await waitFor(() => { expect(slots.action().disabled).toBe(true) })
  })

  it('refuses a second request before the first is answered, so one request adds one workspace', async () => {
    let answer!: (workspace: WorkspaceView) => void
    const slots = withAction()
    const b = mount({
      renderSlot: slots.renderSlot, useHeaderActionCount: counted(1),
      createWorkspace: vi.fn(() => new Promise<WorkspaceView>((resolve) => { answer = resolve })),
    })
    const { addWorkspace } = slots.owners.at(-1)!
    // Both requests arrive in one step, before the header has rendered the first as busy.
    let first!: Promise<boolean>
    let second!: Promise<boolean>
    act(() => {
      first = addWorkspace('/elsewhere/one')
      second = addWorkspace('/elsewhere/two')
    })
    await expect(second).resolves.toBe(false)
    expect(b.props.createWorkspace).toHaveBeenCalledTimes(1)
    expect(b.props.createWorkspace).toHaveBeenCalledWith({ path: '/elsewhere/one' })
    await act(async () => {
      answer(workspace('one', []))
      await first
    })
    await expect(first).resolves.toBe(true)
    expect(b.props.startSession).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()

    // Once the first is answered, the next request is taken.
    let third!: Promise<boolean>
    act(() => { third = addWorkspace('/elsewhere/three') })
    expect(b.props.createWorkspace).toHaveBeenLastCalledWith({ path: '/elsewhere/three' })
    await act(async () => {
      answer(workspace('three', []))
      await third
    })
    expect(b.props.startSession).toHaveBeenCalledTimes(2)
  })

  it('refuses a request while the directory flow is open, and leaves the flow open', async () => {
    const slots = withAction()
    const b = mount({ renderSlot: slots.renderSlot, useHeaderActionCount: counted(1) })
    fireEvent.click(screen.getByRole('button', { name: '添加工作区' }))
    expect(screen.getByTestId('directory-flow')).toBeTruthy()
    // An action's own dialog can ask although the action's button is disabled.
    let outcome!: Promise<boolean>
    act(() => { outcome = slots.owners.at(-1)!.addWorkspace('/elsewhere/project') })
    await expect(outcome).resolves.toBe(false)
    expect(b.props.createWorkspace).not.toHaveBeenCalled()
    expect(b.props.startSession).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
    // The flow is still open, and its own pick is adopted.
    fireEvent.click(within(screen.getByTestId('directory-flow')).getByRole('button', { name: 'Pick directory' }))
    await waitFor(() => { expect(b.props.startSession).toHaveBeenCalledWith(wid('created'), { clearPreviousDraft: false }) })
    expect(b.props.createWorkspace).toHaveBeenCalledWith({ path: '/projects/picked' })
  })

  it('shows an action\'s failure in the folder-error dialog without the retry, which only the directory flow can serve', async () => {
    const slots = withAction()
    const b = mount({
      renderSlot: slots.renderSlot, useHeaderActionCount: counted(1),
      createWorkspace: vi.fn(async () => { throw new Error('the directory is gone') }),
    })
    fireEvent.click(slots.action())
    await waitFor(() => { expect(slots.outcomes).toEqual([false]) })
    const dialog = screen.getByRole('dialog', { name: '无法打开文件夹' })
    expect(within(dialog).getByRole('alert').textContent).toBe('the directory is gone')
    expect(within(dialog).queryByRole('button', { name: '重新选择' })).toBeNull()
    expect(b.props.startSession).not.toHaveBeenCalled()
    // The outcome and the busy state settle in separate updates, so wait for the button rather than race the render.
    await waitFor(() => { expect(slots.action().disabled).toBe(false) })
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    // A failure of the directory flow, of its interaction or of the adoption of its pick, still offers the retry.
    fireEvent.click(screen.getByRole('button', { name: '添加工作区' }))
    fireEvent.click(screen.getByRole('button', { name: 'Fail flow' }))
    expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toBe('the chooser is missing')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '重新选择' }))
    fireEvent.click(screen.getByRole('button', { name: 'Pick directory' }))
    await waitFor(() => { expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toBe('the directory is gone') })
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: '重新选择' })).toBeTruthy()
  })

  it('asks before an action adds a workspace inside the installation directory, and reports the answer as the outcome', async () => {
    const slots = withAction()
    const refusal = Object.assign(new Error('withheld'), {
      name: 'WorkspaceCreateError',
      rpcError: { code: 'workspace/installation-directory', message: 'withheld', details: { path: '/elsewhere/project' } },
    })
    const createWorkspace = vi.fn(async (input: { acceptInstallationDirectory?: boolean }) => {
      if (input.acceptInstallationDirectory !== true) throw refusal
      return workspace('created', [])
    })
    const b = mount({ renderSlot: slots.renderSlot, useHeaderActionCount: counted(1), createWorkspace })
    fireEvent.click(slots.action())
    // No directory flow picked this directory, so the dialog offers Cancel where the flow's retry would be.
    const dialog = await screen.findByRole('dialog', { name: '建议在其他位置添加工作区' })
    expect(within(dialog).queryByRole('button', { name: '重新选择' })).toBeNull()
    expect(slots.outcomes).toEqual([])
    expect(slots.action().disabled).toBe(true)
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '取消' })) })
    await waitFor(() => { expect(slots.outcomes).toEqual([false]) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(b.props.startSession).not.toHaveBeenCalled()

    await waitFor(() => { expect(slots.action().disabled).toBe(false) })
    fireEvent.click(slots.action())
    const proceed = await screen.findByRole('button', { name: '仍要添加' })
    await act(async () => { fireEvent.click(proceed) })
    await waitFor(() => { expect(slots.outcomes).toEqual([false, true]) })
    expect(createWorkspace).toHaveBeenLastCalledWith({ path: '/elsewhere/project', acceptInstallationDirectory: true })
    expect(b.props.startSession).toHaveBeenCalledWith(wid('created'), { clearPreviousDraft: false })

    // A region that goes away under the open dialog still answers the action.
    await waitFor(() => { expect(slots.action().disabled).toBe(false) })
    createWorkspace.mockRejectedValueOnce(refusal)
    fireEvent.click(slots.action())
    await screen.findByRole('dialog', { name: '建议在其他位置添加工作区' })
    b.view.unmount()
    await waitFor(() => { expect(slots.outcomes).toEqual([false, true, false]) })
  })

  it('keeps an action where the page has no directory flow, so the header offers it alone', async () => {
    const slots = withAction()
    const b = mount({
      renderSlot: slots.renderSlot, useHeaderActionCount: counted(1),
      useDirectoryFlow: bindSnapshotSelector({ getSnapshot: () => false, subscribe: () => () => {} }),
    })
    expect(buttons()).toEqual(['搜索会话', '视图选项', 'Add from elsewhere'])
    fireEvent.click(slots.action())
    await waitFor(() => { expect(slots.outcomes).toEqual([true]) })
    expect(b.props.startSession).toHaveBeenCalledWith(wid('created'), { clearPreviousDraft: false })
  })

  it('adds nothing for an action that answers after the region is gone', async () => {
    const slots = withAction()
    const b = mount({ renderSlot: slots.renderSlot, useHeaderActionCount: counted(1) })
    const { addWorkspace } = slots.owners.at(-1)!
    b.view.unmount()
    await expect(addWorkspace('/elsewhere/project')).resolves.toBe(false)
    expect(b.props.createWorkspace).not.toHaveBeenCalled()
  })

  it('renders no action in the collapsed rail, whose header keeps the add button alone', () => {
    const slots = withAction()
    const plain = mount({ renderSlot: slots.renderSlot, wide: false })
    const before = markup()
    plain.view.unmount()
    mount({ renderSlot: slots.renderSlot, wide: false, useHeaderActionCount: counted(1) })
    expect(slots.rendered).not.toContain('sidebar.workspaces.header.action')
    expect(markup()).toBe(before)
    expect(buttons()).toEqual(['添加工作区'])
  })
})
