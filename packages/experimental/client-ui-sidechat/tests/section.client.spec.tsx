// @vitest-environment jsdom
/**
 * The Session panel section lists the Session's unarchived side conversations, opens one in the right Sidebar, offers
 * each row's `sidechat` menu without stealing focus from the row button, and folds a long list.
 */
import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createSidechatSectionStore, sidechatActivities, SidechatActivityIcon, SidechatSection } from '../src/client/section.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
const t = makeTranslate(en)
type Props = Parameters<typeof SidechatSection>[0]

interface Summary {
  id: string
  title?: string
  displayTitle: string
  origin?: string
  parentId?: string
  running: boolean
  updatedAt: number
}

function side(id: string, updatedAt: number, extra: Partial<Summary> = {}): Summary {
  return { id, displayTitle: `Title ${id}`, origin: 'side', parentId: 'main', running: false, updatedAt, ...extra }
}

/** Section seats the rows read beside the Session list: the archive set, the open menu's opener, and the menu gesture. */
function rowSeats(archived: readonly string[] = []) {
  const workspaces = createSnapshotStore<{ archivedSessionIds: readonly string[] }>({ archivedSessionIds: archived })
  const menuOpener = createSnapshotStore<string | null>(null)
  const onRowContextMenu = vi.fn()
  const onRowKeyDown = vi.fn((event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === 'F10' && event.shiftKey) event.currentTarget.focus()
  })
  const getTriggerProps = vi.fn((_target: unknown, handlers?: { tabIndex?: number }, _opener?: string) =>
    ({ ...handlers, onContextMenu: onRowContextMenu, onKeyDown: onRowKeyDown }))
  const seats: Partial<Props> = {
    useWorkspaces: bindSnapshotSelector(workspaces) as never,
    useMenuOpener: bindSnapshotSelector(menuOpener),
    useContextMenu: (() => ({ getTriggerProps })) as never,
  }
  return { seats, workspaces, menuOpener, onRowContextMenu, onRowKeyDown, getTriggerProps }
}

/** The status service's facts for one Session, as far as the rows read them. */
interface Status {
  running?: boolean
  pendingInteraction?: { kind: string }
  completionUnread?: boolean
  completionFailed?: boolean
}

function renderSection(
  summaries: readonly Summary[], statuses = new Map<string, Status>(), sessionId = 'main',
  group?: readonly string[], archived: readonly string[] = [],
) {
  const store = createSidechatSectionStore().create()
  const open = vi.fn()
  const dismissOverlay = vi.fn()
  const factories: { name: string; input: Record<string, unknown> }[] = []
  const { seats, ...sources } = rowSeats(archived)
  const byId = Object.fromEntries(summaries.map(summary => [summary.id, summary]))
  // The Session's projection lists its side conversations; the section reads that list.
  const sideConversations = group ?? summaries.filter(summary => summary.origin === 'side' && summary.parentId === sessionId).map(summary => summary.id)
  // A Session whose projection has not arrived has no side conversations; one that arrived without any lists none.
  const projectionsBySession = sessionId === 'unprojected'
    ? {}
    : { [sessionId]: { state: 'ready', error: null, values: sideConversations.length === 0 ? {} : { sideConversations } } }
  const props: Partial<Props> = {
    sessionId: sessionId as never,
    dismissOverlay,
    useSessions: selector => selector({ byId, projectionsBySession } as never),
    useSessionStatus: selector => selector(statuses as never),
    ...seats,
    useStore: selector => selector(store.getSnapshot()),
    actions: store.actions,
    open,
    renderFactorySlot: ((name: string, input: Record<string, unknown>): ReactNode => {
      factories.push({ name, input })
      if (name === 'conversation.session.panel.fold') {
        return <button type="button" onClick={input.onToggle as () => void}>{input.label as string}</button>
      }
      // The hover card's content, which shows only once the card opens.
      return name === 'conversation.session.panel.details' ? <span>{`details: ${input.title as string}`}</span> : null
    }) as never,
    t,
  }
  const view = render(<SidechatSection {...props as Props} />)
  const rerender = () => { view.rerender(<SidechatSection {...props as Props} />) }
  return { view, open, dismissOverlay, factories, rerender, ...sources }
}

it('renders nothing without side conversations of this Session, or without its projection', () => {
  const { view } = renderSection([
    side('other', 1, { parentId: 'elsewhere' }),
    { id: 'plain', displayTitle: 'Plain', parentId: 'main', running: false, updatedAt: 2 },
    side('agent', 3, { origin: 'subagent' }),
  ])
  expect(view.container.innerHTML).toBe('')
  cleanup()
  expect(renderSection([side('first', 1)], new Map(), 'unprojected').view.container.innerHTML).toBe('')
})

it('lists only the side conversations of this Session behind the chat bubble glyph, skipping other groups and members without a row', () => {
  const { view } = renderSection([
    side('first', 3),
    side('second', 2),
    // A side conversation recorded under another source belongs to that source's group.
    side('elsewhere-side', 4, { parentId: 'elsewhere' }),
    { id: 'unrecorded', displayTitle: 'Title unrecorded', origin: 'side', running: false, updatedAt: 6 },
  ], new Map(), 'main', ['first', 'missing', 'second'])
  expect(view.getAllByRole('button').map(row => row.textContent)).toEqual(['Title first', 'Title second'])
  expect(view.getAllByRole('button').map(row => row.querySelector('[data-row-part="icon"] svg')!.getAttribute('data-icon')))
    .toEqual(['dsw-icon-queue-outline-regular', 'dsw-icon-queue-outline-regular'])
})

it('lists running side conversations first, then the most recently updated, and opens one in the Sidebar', () => {
  const { view, open, dismissOverlay, factories } = renderSection(
    [side('old', 1), side('new', 3), side('busy', 2), side('status', 0)],
    new Map([['status', { running: true }], ['new', { running: false }]]),
  )
  const rows = view.getAllByRole('button')
  expect(rows.map(row => row.textContent)).toEqual(['Title status', 'Title new', 'Title busy', 'Title old'])
  expect(rows[0]!.getAttribute('aria-label')).toBe('Title status, running, open in the right sidebar')
  expect(rows[1]!.getAttribute('aria-label')).toBe('Title new, not running, open in the right sidebar')
  // The running row's icon column holds the spinner instead of the glyph; the idle rows keep the glyph.
  expect(rows[0]!.querySelector('[data-row-part="icon"] [data-state="ongoing"]')).not.toBeNull()
  expect(view.container.querySelectorAll('[data-state]')).toHaveLength(1)
  expect(rows[1]!.querySelector('[data-row-part="icon"] svg')).not.toBeNull()
  expect(factories.filter(entry => entry.name === 'conversation.session.panel.details').map(entry => entry.input)).toContainEqual({
    title: 'Title status', status: { state: 'ongoing', label: 'running' },
  })
  fireEvent.click(rows[1]!)
  expect(open).toHaveBeenCalledExactlyOnceWith('new')
  expect(dismissOverlay).toHaveBeenCalledOnce()
})

it('shows a waiting dot over the running one, and no dot for an unread completion', () => {
  const { view, factories } = renderSection(
    [side('unread', 4), side('waiting', 2), side('busy', 1), side('other-kind', 0, { running: true }), side('listed', -1, { running: true })],
    new Map([
      // Reading a side conversation in its tab does not acknowledge its completion, so the row shows no unread dot.
      ['unread', { running: false, completionUnread: true, completionFailed: true }],
      ['waiting', { running: true, pendingInteraction: { kind: 'approval' }, completionUnread: true }],
      ['busy', { running: true }],
      // A pending interaction of another kind is answered elsewhere, and the list row's running state stands in
      // while the status service has no running answer, or no facts at all.
      ['other-kind', { pendingInteraction: { kind: 'elsewhere' } }],
    ]),
  )
  const rows = view.getAllByRole('button')
  expect(rows.map(row => [row.textContent, row.querySelector('[data-row-part="icon"] [data-state]')?.getAttribute('data-state') ?? 'glyph'])).toEqual([
    ['Title waiting', 'warning'], ['Title busy', 'ongoing'], ['Title other-kind', 'ongoing'], ['Title listed', 'ongoing'], ['Title unread', 'glyph'],
  ])
  expect(rows[0]!.getAttribute('aria-label')).toBe('Title waiting, waiting for your input, open in the right sidebar')
  expect(factories.filter(entry => entry.name === 'conversation.session.panel.details').map(entry => entry.input)).toContainEqual(
    { title: 'Title unread', status: { state: 'idle', label: 'not running' } },
  )
})

it('binds the sidechat menu target onto the row button and More button under one opener, keeping keyboard focus on the button', () => {
  const { view, factories, getTriggerProps, onRowContextMenu } = renderSection([
    side('named', 2, { title: 'Stored title' }),
    side('untitled', 1),
  ])
  const buttons = factories.filter(entry => entry.name === 'contextMenu.button').map(entry => entry.input)
  const openers = buttons.map(button => button.opener)
  expect(buttons).toEqual([
    {
      target: { kind: 'sidechat', value: { sessionId: 'named', title: 'Stored title', displayTitle: 'Title named' } },
      label: 'Side conversation actions for Title named',
      opener: openers[0],
    },
    {
      target: { kind: 'sidechat', value: { sessionId: 'untitled', title: '', displayTitle: 'Title untitled' } },
      label: 'Side conversation actions for Title untitled',
      opener: openers[1],
    },
  ])
  expect(openers.every(opener => typeof opener === 'string')).toBe(true)
  expect(openers[0]).not.toBe(openers[1])
  expect(getTriggerProps).toHaveBeenCalledWith(buttons[0]!.target, undefined, openers[0])
  const rows = view.container.querySelectorAll('[data-session-panel-row]')
  expect(rows).toHaveLength(2)
  expect(rows[0]!.hasAttribute('tabindex')).toBe(false)
  const bodyButtons = view.getAllByRole('button')
  bodyButtons[0]!.focus()
  fireEvent.keyDown(bodyButtons[0]!, { key: 'F10', shiftKey: true })
  expect(document.activeElement).toBe(bodyButtons[0])
  fireEvent.contextMenu(bodyButtons[1]!)
  expect(onRowContextMenu).toHaveBeenCalledOnce()
})

it('keeps a row’s hover card closed while its own menu is open, not while another one is', () => {
  vi.useFakeTimers()
  try {
    const { view, factories, menuOpener } = renderSection([side('first', 1)])
    const opener = factories.find(entry => entry.name === 'contextMenu.button')!.input.opener as string
    const anchor = view.container.querySelector('[data-session-panel-row]')!.parentElement!
    act(() => { menuOpener.set(opener) })
    fireEvent.pointerEnter(anchor)
    act(() => { vi.advanceTimersByTime(600) })
    expect(view.queryByText('details: Title first')).toBeNull()
    fireEvent.pointerLeave(anchor)
    act(() => { menuOpener.set('elsewhere') })
    fireEvent.pointerEnter(anchor)
    act(() => { vi.advanceTimersByTime(600) })
    expect(view.getByText('details: Title first')).toBeDefined()
  } finally {
    vi.useRealTimers()
  }
})

it('leaves archived side conversations out and lists them again once unarchived', () => {
  const { view, workspaces } = renderSection([side('kept', 2), side('gone', 1)], new Map(), 'main', undefined, ['gone'])
  expect(view.getAllByRole('button').map(row => row.textContent)).toEqual(['Title kept'])
  // The last unarchived one archived: the section renders nothing, title and all.
  act(() => { workspaces.set({ archivedSessionIds: ['gone', 'kept'] }) })
  expect(view.container.innerHTML).toBe('')
  // Undo from the archive notice restores both rows.
  act(() => { workspaces.set({ archivedSessionIds: [] }) })
  expect(view.getAllByRole('button').map(row => row.textContent)).toEqual(['Title kept', 'Title gone'])
})

it('folds a list that would hold back two rows or more and unfolds it on request', () => {
  const six = Array.from({ length: 6 }, (_, index) => side(`s${String(index)}`, index))
  expect(renderSection(six).view.getAllByRole('button')).toHaveLength(6)
  cleanup()
  const seven = [...six, side('s6', 6)]
  // An archived member is out of the list, so it neither shows nor counts toward the fold.
  const { view, factories, rerender } = renderSection([...seven, side('archived', 7)], new Map(), 'main', undefined, ['archived'])
  expect(view.getAllByRole('button').map(row => row.textContent)).toEqual([
    'Title s6', 'Title s5', 'Title s4', 'Title s3', 'Title s2', 'Show 2 more',
  ])
  expect(factories.find(entry => entry.name === 'conversation.session.panel.fold')!.input).toMatchObject({ expanded: false, name: 'Show 2 more (side conversations)' })
  fireEvent.click(view.getByText('Show 2 more'))
  rerender()
  expect(view.getAllByRole('button')).toHaveLength(8)
  expect(view.getByText('Show less')).toBeDefined()
})

it('re-renders only when its own rows change, not on updates or archives elsewhere in the list', () => {
  const projection = (sideConversations: readonly string[]) => ({ main: { state: 'ready', error: null, values: { sideConversations } } })
  const list = createSnapshotStore<{ byId: Record<string, Summary>; projectionsBySession: ReturnType<typeof projection> }>({
    byId: {
      main: { id: 'main', displayTitle: 'Main', running: false, updatedAt: 0 },
      other: { id: 'other', displayTitle: 'Other', running: false, updatedAt: 0 },
      mine: side('mine', 1),
    },
    projectionsBySession: projection(['mine']),
  })
  const statuses = createSnapshotStore(new Map<string, Status>())
  const store = createSidechatSectionStore().create()
  const { seats, workspaces } = rowSeats()
  let renders = 0
  const props: Partial<Props> = {
    sessionId: 'main' as never,
    dismissOverlay: vi.fn(),
    useSessions: bindSnapshotSelector(list) as never,
    useSessionStatus: bindSnapshotSelector(statuses) as never,
    ...seats,
    useStore: selector => selector(store.getSnapshot()),
    actions: store.actions,
    open: vi.fn(),
    // One row render asks for the hover card's details once.
    renderFactorySlot: ((name: string): ReactNode => { if (name === 'conversation.session.panel.details') renders += 1; return null }) as never,
    t,
  }
  const view = render(<SidechatSection {...props as Props} />)
  expect(renders).toBe(1)

  // Another row's title, running state, status, or archival, and the projection republished with the same ids:
  // the sources publish new objects, while the section stays as rendered.
  act(() => {
    list.set({ byId: { ...list.getSnapshot().byId, other: { id: 'other', displayTitle: 'Renamed', running: true, updatedAt: 9 } }, projectionsBySession: projection(['mine']) })
    statuses.set(new Map([['other', { running: true }]]))
    workspaces.set({ archivedSessionIds: ['other'] })
  })
  expect(renders).toBe(1)

  // The member's own status and a new member re-render.
  act(() => { statuses.set(new Map([['mine', { running: true }]])) })
  expect(renders).toBe(2)
  expect(view.getAllByRole('button')[0]!.getAttribute('aria-label')).toBe('Title mine, running, open in the right sidebar')
  act(() => {
    list.set({ byId: { ...list.getSnapshot().byId, second: side('second', 2) }, projectionsBySession: projection(['mine', 'second']) })
  })
  expect(view.getAllByRole('button').map(row => row.textContent)).toEqual(['Title mine', 'Title second'])
})

it('projects unarchived side conversations as sessionActivities and renders the 16px activity icon', () => {
  const iconView = render(<SidechatActivityIcon />)
  const svg = iconView.container.querySelector('svg')!
  expect(svg.getAttribute('data-icon')).toBe('dsw-icon-queue-outline-regular')
  expect(svg.getAttribute('width')).toBe('16')
  iconView.unmount()

  expect(sidechatActivities({}, {}, new Map(), [], 'main' as SessionId)).toEqual([])

  const byId = {
    busyStatus: side('busyStatus', 1),
    busySummary: side('busySummary', 2, { running: true }),
    waiting: side('waiting', 3, { running: true }),
    idleStatus: side('idleStatus', 4, { running: true }),
    idleSummary: side('idleSummary', 5, { running: false }),
    archivedSide: side('archivedSide', 6, { running: true }),
  }
  const projections = {
    main: {
      state: 'ready' as const,
      error: null,
      values: {
        sideConversations: [
          'missing', 'archivedSide', 'busyStatus', 'busySummary', 'waiting', 'idleStatus', 'idleSummary',
        ] as SessionId[],
      },
    },
  }
  const statuses = new Map<SessionId, Status>([
    ['busyStatus' as SessionId, { running: true }],
    ['waiting' as SessionId, { running: true, pendingInteraction: { kind: 'approval' } }],
    ['idleStatus' as SessionId, { running: false }],
  ])
  expect(sidechatActivities(
    projections as never,
    byId as never,
    statuses as never,
    ['archivedSide' as SessionId],
    'main' as SessionId,
  )).toEqual([
    { id: 'busyStatus', status: 'running' },
    { id: 'busySummary', status: 'running' },
    { id: 'waiting', status: 'inactive' },
    { id: 'idleStatus', status: 'inactive' },
    { id: 'idleSummary', status: 'inactive' },
  ])
})
