// @vitest-environment jsdom
/** Session list marks of a Session that works in the worktree it started in: the row icon and the hover card section. */
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionWorktree } from '@deepseek-ai/dsh-experimental-worktree/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { en } from '../src/client/locales.ts'
import {
  SessionHoverWorktree, SessionRowWorktree, type SessionHoverWorktreeProps, type SessionRowWorktreeProps,
} from '../src/client/SessionListWorktree.tsx'
import { created } from './fixtures.client.ts'

afterEach(cleanup)

const t = makeTranslate(en)
const S1 = brandString<SessionId>('s1')
const S2 = brandString<SessionId>('s2')

/** A Session list with `S1`, which carries `worktree` when one is given, and `S2`, which has no listed values. */
function listed(worktree?: SessionWorktree | null): SessionListState {
  const row = { displayTitle: 'Session', running: false, blank: false, updatedAt: 0, retainedBy: {} }
  return {
    ids: [S1, S2],
    byId: {
      [S1]: { ...row, id: S1, ...(worktree === undefined ? {} : { projectionValues: { forgeWorktree: worktree } }) },
      [S2]: { ...row, id: S2 },
    },
    phase: 'ready',
    projectionsBySession: {},
  }
}

/** The Session list store behind one entry's hook, and the props the slot passes it. */
function entry(worktree?: SessionWorktree | null, sessionId: SessionId = S1) {
  const sessions = createSnapshotStore<SessionListState>(listed(worktree))
  return { sessions, props: { sessionId, useSessions: bindSnapshotSelector(sessions), t } }
}

describe('SessionRowWorktree', () => {
  it('marks a Session that works in the worktree it started in', () => {
    const { props } = entry(created())
    render(<SessionRowWorktree {...props as SessionRowWorktreeProps} />)

    expect(screen.getByRole('img', { name: 'In its own worktree' }).getAttribute('data-forge-row-worktree')).toBe('')
  })

  it.each([
    ['whose summary names no worktree', null, S1],
    ['without listed values', undefined, S1],
    ['beside a Session that has one', created(), S2],
  ] as const)('shows nothing for a Session %s', (_case, worktree, sessionId) => {
    const { props } = entry(worktree, sessionId)

    expect(render(<SessionRowWorktree {...props as SessionRowWorktreeProps} />).container.innerHTML).toBe('')
  })

  it('follows the listed value as the Session leaves its worktree and returns to it', () => {
    const { sessions, props } = entry(created())
    render(<SessionRowWorktree {...props as SessionRowWorktreeProps} />)

    act(() => { sessions.set(listed(null)) })
    expect(screen.queryByRole('img')).toBeNull()

    act(() => { sessions.set(listed(created())) })
    screen.getByRole('img', { name: 'In its own worktree' })
  })
})

describe('SessionHoverWorktree', () => {
  it.each([
    ['a short branch name an earlier release recorded', 'main', 'main'],
    ['a local branch', 'refs/heads/release/2.0', 'release/2.0'],
    ['a remote-tracking branch', 'refs/remotes/origin/main', 'origin/main'],
  ])('names the worktree branch and the base it started from: %s', (_case, from, shown) => {
    const { props } = entry(created({ from }))
    const { container } = render(<SessionHoverWorktree {...props as SessionHoverWorktreeProps} />)

    expect(container.querySelector('[data-forge-session-hover-worktree]')).not.toBeNull()
    screen.getByText('dsh/0a1b2c3d')
    screen.getByText(`Worktree · from ${shown}`)
  })

  it('names the abbreviated commit a worktree started from when it started from a detached HEAD', () => {
    const { props } = entry(created({ from: null, baseCommit: '0123456789abcdef' }))
    render(<SessionHoverWorktree {...props as SessionHoverWorktreeProps} />)

    screen.getByText('Worktree · from 0123456')
  })

  it.each([
    ['whose summary names no worktree', null],
    ['without listed values', undefined],
  ] as const)('shows nothing for a Session %s', (_case, worktree) => {
    const { props } = entry(worktree)

    expect(render(<SessionHoverWorktree {...props as SessionHoverWorktreeProps} />).container.innerHTML).toBe('')
  })
})
