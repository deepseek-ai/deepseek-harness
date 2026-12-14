// @vitest-environment jsdom
/** Session row icon and hover card section: the Session's visible change requests ordered by urgency. */
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { BindingState } from '@deepseek-ai/dsh-experimental-forge-session/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionProjectionSummaryValues } from '@deepseek-ai/dsh-session-projection/types'
import { en } from '../src/client/locales.ts'
import { sessionForgeFacts, type ChangeRequestStates } from '../src/client/session-list.ts'
import { HOVER_CHANGE_REQUEST_LIMIT, SessionHoverForge, type SessionHoverForgeProps } from '../src/client/SessionHoverForge.tsx'
import { SessionRowForge, stateLine, type SessionRowForgeProps } from '../src/client/SessionRowForge.tsx'
import css from '../src/client/SessionList.module.css'
import type { ForgeChangeRequestListState } from '../src/types.ts'
import { created, listState as state } from './client-fixtures.client.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

afterEach(cleanup)

const t = makeTranslate(en)
const S1 = brandString<SessionId>('s1')

type Values = Readonly<Partial<SessionProjectionSummaryValues>>

function url(number: number): string {
  return `https://github.com/octo/demo/pull/${number}`
}

function binding(number: number, dismissed = false): BindingState {
  return { url: url(number), origin: 'referenced', dismissed }
}

function statesOf(...values: ForgeChangeRequestListState[]): ReadonlyMap<string, ForgeChangeRequestListState> {
  return new Map(values.map(value => [value.url, value]))
}

function listed(values: Values | undefined): SessionListState {
  return {
    ids: [S1],
    byId: { [S1]: { id: S1, displayTitle: 'S1', running: false, blank: false, updatedAt: 0, retainedBy: {}, ...(values === undefined ? {} : { projectionValues: values }) } },
    phase: 'ready',
    projectionsBySession: {},
  }
}

/** Stores behind one row's hooks, which the test replaces to drive renders. */
function stores(values: Values | undefined, states: ReadonlyMap<string, ForgeChangeRequestListState> = new Map()) {
  const sessions = createSnapshotStore<SessionListState>(listed(values))
  const changeRequests = createSnapshotStore<ChangeRequestStates>({ state: states, disconnected: false })
  const props = { sessionId: S1, useSessions: bindSnapshotSelector(sessions), useStates: bindSnapshotSelector(changeRequests), t }
  return { sessions, changeRequests, props }
}

function renderRow(values: Values | undefined, states?: ReadonlyMap<string, ForgeChangeRequestListState>) {
  const { sessions, changeRequests, props } = stores(values, states)
  const view = render(<SessionRowForge {...props as SessionRowForgeProps} />)
  return { view, sessions, changeRequests }
}

function renderHover(values: Values | undefined, states?: ReadonlyMap<string, ForgeChangeRequestListState>) {
  const { props } = stores(values, states)
  return render(<SessionHoverForge {...props as SessionHoverForgeProps} />)
}

describe('sessionForgeFacts', () => {
  it('shares one empty value for every Session without a visible change request, whether or not it works in a worktree', () => {
    const empty = sessionForgeFacts(undefined, new Map())

    expect(empty).toEqual({ changeRequests: [] })
    expect(sessionForgeFacts({ forgeChangeRequests: [binding(1, true)] }, statesOf(state(1)))).toBe(empty)
    expect(sessionForgeFacts({ sessionWorktree: created(), forgeChangeRequests: [] }, new Map())).toBe(empty)
  })

  it('orders visible change requests by urgency, keeping their binding order among equally urgent ones', () => {
    const facts = sessionForgeFacts({
      forgeChangeRequests: [1, 2, 3, 4, 5, 6, 7, 8].map(number => binding(number, number === 8)),
    }, statesOf(
      state(1, { state: 'merged' }),
      state(2),
      state(4, { checksRollup: 'failure' }),
      state(5, { draft: true }),
      state(6, { state: 'closed' }),
      state(7, { checksRollup: 'pending' }),
      state(8),
    ))

    expect(facts.changeRequests.map(entry => [entry.url, entry.tone])).toEqual([
      [url(4), 'blocked'], [url(2), 'open'], [url(7), 'open'], [url(5), 'draft'], [url(3), 'unknown'], [url(1), 'merged'], [url(6), 'closed'],
    ])
    expect(facts.changeRequests[4]?.state).toBeUndefined()
    expect(facts.changeRequests[0]?.state).toEqual(state(4, { checksRollup: 'failure' }))
  })
})

describe('SessionRowForge', () => {
  it('shows nothing for a Session without change requests, also while it works in a worktree', () => {
    expect(renderRow(undefined).view.container.innerHTML).toBe('')
    expect(renderRow({ sessionWorktree: created() }).view.container.innerHTML).toBe('')
  })

  it('shows the state of the most urgent change request with its checks', () => {
    renderRow({ sessionWorktree: created(), forgeChangeRequests: [binding(1), binding(2)] }, statesOf(state(1, { checksRollup: 'pending' }), state(2)))

    expect(screen.getAllByRole('img')).toHaveLength(1)
    const change = screen.getByRole('img', { name: 'Change request state: Open · Checks running' })
    expect(change.getAttribute('data-forge-row-change')).toBe('open')
    expect(change.querySelector('[data-checks]')?.getAttribute('data-checks')).toBe('pending')
  })

  it('names only the state of a finished or unpolled change request, without a checks dot', () => {
    const merged = renderRow({ forgeChangeRequests: [binding(1)] }, statesOf(state(1, { state: 'merged', checksRollup: 'failure' })))
    const glyph = screen.getByRole('img', { name: 'Change request state: Merged' })
    expect(glyph.getAttribute('data-forge-row-change')).toBe('merged')
    expect(glyph.querySelector('[data-checks]')).toBeNull()
    merged.view.unmount()

    renderRow({ forgeChangeRequests: [binding(2)] })
    expect(screen.getByRole('img', { name: 'Change request state: Unknown' }).querySelector('[data-checks]')).toBeNull()
  })

  it('follows the listed values and the polled states as they change', () => {
    const { sessions, changeRequests } = renderRow({ forgeChangeRequests: [binding(1)] })
    screen.getByRole('img', { name: 'Change request state: Unknown' })

    act(() => { changeRequests.set({ state: statesOf(state(1, { mergeability: 'conflicting' })), disconnected: false }) })
    screen.getByRole('img', { name: 'Change request state: Needs attention · Checks passed' })

    act(() => { sessions.set(listed({ forgeChangeRequests: [binding(1, true)] })) })
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('joins a change request state and its checks in one line', () => {
    const [entry] = sessionForgeFacts({ forgeChangeRequests: [binding(1)] }, statesOf(state(1, { checksRollup: 'none' }))).changeRequests
    expect(entry).toBeDefined()
    if (entry !== undefined) expect(stateLine(entry, t)).toBe('Open')
  })
})

describe('SessionHoverForge', () => {
  it('shows nothing for a Session without change requests, also while it works in a worktree', () => {
    expect(renderHover({ forgeChangeRequests: [] }).container.innerHTML).toBe('')
    expect(renderHover({ sessionWorktree: created(), forgeChangeRequests: [] }).container.innerHTML).toBe('')
  })

  it('lists the most urgent change requests with their state and checks, and counts the rest', () => {
    const bindings = [1, 2, 3, 4, 5].map(number => binding(number))
    const { container } = renderHover({ forgeChangeRequests: bindings }, statesOf(
      state(1, { checksRollup: 'failure' }),
      state(2, { state: 'merged' }),
      state(3, { checksRollup: 'pending', title: 'Wire the list' }),
      state(5),
    ))

    const items = [...container.querySelectorAll('[data-forge-session-hover-change]')]
    expect(items).toHaveLength(HOVER_CHANGE_REQUEST_LIMIT)
    expect(items.map(item => item.getAttribute('data-forge-session-hover-change'))).toEqual(['blocked', 'open', 'open'])
    expect(items.map(item => item.querySelector(`.${css.hoverTitle}`)?.textContent)).toEqual(['#1 Change 1', '#3 Wire the list', '#5 Change 5'])
    expect(items.map(item => item.querySelector(`.${css.hoverNote} [aria-hidden]`)?.textContent))
      .toEqual(['Needs attention·Checks failed', 'Open·Checks running', 'Open·Checks passed'])
    expect(items.map(item => item.querySelector(`.${css.visuallyHidden}`)?.textContent))
      .toEqual(['Needs attention · Checks failed', 'Open · Checks running', 'Open · Checks passed'])
    expect(items[0]?.querySelector('[data-checks]')?.getAttribute('data-checks')).toBe('failure')
    screen.getByText('2 more change requests')
  })

  it('names an unpolled change request by its URL, and a finished one by its state alone', () => {
    const { container } = renderHover({ forgeChangeRequests: [binding(1), binding(2)] }, statesOf(state(2, { state: 'closed' })))

    const items = [...container.querySelectorAll('[data-forge-session-hover-change]')]
    expect(items.map(item => item.querySelector(`.${css.hoverTitle}`)?.textContent)).toEqual([url(1), '#2 Change 2'])
    expect(items.map(item => item.querySelector(`.${css.visuallyHidden}`)?.textContent)).toEqual(['Unknown', 'Closed'])
    expect(container.querySelector('[data-checks]')).toBeNull()
    expect(screen.queryByText(/more change requests/)).toBeNull()
  })
})
