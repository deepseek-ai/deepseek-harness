// @vitest-environment jsdom
/** The Session panel section lists the Session's side conversations, opens one in the right Sidebar and folds a long list. */
import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { createSidechatSectionStore, SidechatSection } from '../src/client/section.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
const t = makeTranslate(en)
type Props = Parameters<typeof SidechatSection>[0]

interface Summary { id: string; displayTitle: string; origin?: string; parentId?: string; running: boolean; updatedAt: number }

function side(id: string, updatedAt: number, extra: Partial<Summary> = {}): Summary {
  return { id, displayTitle: `Title ${id}`, origin: 'side', parentId: 'main', running: false, updatedAt, ...extra }
}

function renderSection(
  summaries: readonly Summary[], statuses = new Map<string, { running: boolean }>(), sessionId = 'main',
  group?: readonly string[],
) {
  const store = createSidechatSectionStore().create()
  const open = vi.fn()
  const dismissOverlay = vi.fn()
  const factories: { name: string; input: Record<string, unknown> }[] = []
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
    useStore: selector => selector(store.getSnapshot()),
    actions: store.actions,
    open,
    renderFactorySlot: ((name: string, input: Record<string, unknown>): ReactNode => {
      factories.push({ name, input })
      return name === 'conversation.session.panel.fold'
        ? <button type="button" onClick={input.onToggle as () => void}>{input.label as string}</button>
        : null
    }) as never,
    t,
  }
  const view = render(<SidechatSection {...props as Props} />)
  const rerender = () => { view.rerender(<SidechatSection {...props as Props} />) }
  return { view, open, dismissOverlay, factories, rerender }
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

it('lists only the side conversations of this Session, skipping other groups and members without a row', () => {
  const { view } = renderSection([
    side('first', 3),
    side('second', 2),
    // A side conversation recorded under another source belongs to that source's group.
    side('elsewhere-side', 4, { parentId: 'elsewhere' }),
    { id: 'unrecorded', displayTitle: 'Title unrecorded', origin: 'side', running: false, updatedAt: 6 },
  ], new Map(), 'main', ['first', 'missing', 'second'])
  expect(view.getAllByRole('button').map(row => row.textContent)).toEqual(['Title first', 'Title second'])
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
  expect(view.container.querySelectorAll('[data-state="ongoing"]')).toHaveLength(1)
  expect(factories.filter(entry => entry.name === 'conversation.session.panel.details').map(entry => entry.input)).toContainEqual({
    title: 'Title status', status: { state: 'ongoing', label: 'running' },
  })
  fireEvent.click(rows[1]!)
  expect(open).toHaveBeenCalledExactlyOnceWith('new')
  expect(dismissOverlay).toHaveBeenCalledOnce()
})

it('folds a list that would hold back two rows or more and unfolds it on request', () => {
  const six = Array.from({ length: 6 }, (_, index) => side(`s${String(index)}`, index))
  expect(renderSection(six).view.getAllByRole('button')).toHaveLength(6)
  cleanup()
  const seven = [...six, side('s6', 6)]
  const { view, factories, rerender } = renderSection(seven)
  expect(view.getAllByRole('button').map(row => row.textContent)).toEqual([
    'Title s6', 'Title s5', 'Title s4', 'Title s3', 'Title s2', 'Show 2 more',
  ])
  expect(factories.at(-1)!.input).toMatchObject({ expanded: false, name: 'Show 2 more (side conversations)' })
  fireEvent.click(view.getByText('Show 2 more'))
  rerender()
  expect(view.getAllByRole('button')).toHaveLength(8)
  expect(view.getByText('Show less')).toBeDefined()
})

it('re-renders only when its own rows change, not on updates elsewhere in the list', () => {
  const projection = (sideConversations: readonly string[]) => ({ main: { state: 'ready', error: null, values: { sideConversations } } })
  const list = createSnapshotStore<{ byId: Record<string, Summary>; projectionsBySession: ReturnType<typeof projection> }>({
    byId: {
      main: { id: 'main', displayTitle: 'Main', running: false, updatedAt: 0 },
      other: { id: 'other', displayTitle: 'Other', running: false, updatedAt: 0 },
      mine: side('mine', 1),
    },
    projectionsBySession: projection(['mine']),
  })
  const statuses = createSnapshotStore(new Map<string, { running: boolean }>())
  const store = createSidechatSectionStore().create()
  let renders = 0
  const props: Partial<Props> = {
    sessionId: 'main' as never,
    dismissOverlay: vi.fn(),
    useSessions: bindSnapshotSelector(list) as never,
    useSessionStatus: bindSnapshotSelector(statuses) as never,
    useStore: selector => selector(store.getSnapshot()),
    actions: store.actions,
    open: vi.fn(),
    renderFactorySlot: ((): ReactNode => { renders += 1; return null }) as never,
    t,
  }
  const view = render(<SidechatSection {...props as Props} />)
  expect(renders).toBe(1)

  // Another row's title, running state, and status, and the projection republished with the same ids: the list
  // publishes new objects, the section stays as rendered.
  act(() => {
    list.set({ byId: { ...list.getSnapshot().byId, other: { id: 'other', displayTitle: 'Renamed', running: true, updatedAt: 9 } }, projectionsBySession: projection(['mine']) })
    statuses.set(new Map([['other', { running: true }]]))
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
