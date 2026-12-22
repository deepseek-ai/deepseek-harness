import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  checkpointRowsOf, createLiveSession, createUnpublishedSession, MemorySessionDataService, restoreCheckpoint, type CheckpointRows,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SESSION_FORMAT_VERSION, SessionLogOffset, type Session, type SessionEvent, type SessionId } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore, { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import { WorktreeError } from '../src/index.ts'
import type { SessionWorktree, SessionWorktreeRecord } from '../src/index.ts'
import { CREATED_RECORD } from '../src/projection.ts'
import {
  changesSessionWorktree, CreationFailure, messageOf, occupiedWorktree, REQUEST_RECORD, sessionWorktreeProjection, within,
} from '../src/session-worktree.ts'
import type { SessionWorktreeProjectionState } from '../src/session-worktree.ts'
import { EARLIER_REQUEST_RECORD, OTHER_RECORD, startStep, startTurn } from './session-harness.ts'

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const WORKTREE: SessionWorktree = {
  path: '/work/repo/.agents/worktrees/dsh/0a1b2c3d', branch: 'dsh/0a1b2c3d', from: null, baseCommit: 'c'.repeat(40), repositoryRoot: '/work/repo',
}

/** The payload the worktree service records for the creation of {@link WORKTREE}. */
const WORKTREE_CREATION = {
  path: WORKTREE.path, branch: WORKTREE.branch, baseCommit: WORKTREE.baseCommit, repositoryRoot: WORKTREE.repositoryRoot,
}

/** The state before any worktree record, turn, step, or directory change of a Session without a recorded directory. */
const EMPTY: SessionWorktreeProjectionState = { request: null, created: null, locked: false, stepped: false, cwd: null, restoring: false }

/** Append a record under the type earlier releases wrote. */
function appendEarlier(session: Session, data: SessionWorktreeRecord): void {
  appendPluginRecord(session, EARLIER_REQUEST_RECORD, data)
}

/** The last committed event of a Session. */
function lastEvent(session: Session): SessionEvent {
  const event = session.snapshotEvents().at(-1)
  if (event === undefined) throw new Error('the Session has no event')
  return event
}

/**
 * A live Session whose `sessionWorktree` state a registry folds without the worktree service.
 * @param provider - Session data provider; the Memory provider replays a log from checkpoint rows.
 */
async function folded(
  provider: typeof PersistedSessionDataService | typeof MemorySessionDataService = PersistedSessionDataService,
): Promise<{ ctx: Context; session: Session; state: () => SessionWorktreeProjectionState }> {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(provider)
  await ctx.plugin(SessionProjectionRegistry)
  const states = await ctx.sessionProjections.register(sessionWorktreeProjection)
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('worktree-session-projection') })
  return { ctx, session, state: () => states.stateOf(session) }
}

/** A Session outside any store whose header records `cwd`. */
async function plainSession(cwd: string): Promise<Session> {
  const id = brandString<SessionId>('worktree-session-plain')
  const ctx = new Context()
  try {
    await ctx.plugin(MemorySessionDataService)
    return await createUnpublishedSession(ctx, { id, header: { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false, cwd } })
  } finally {
    await ctx.fiber.dispose()
  }
}

describe('sessionWorktree projection', () => {
  it('ignores a service creation record without an open request and after the first step', async () => {
    const { session, state } = await folded()
    const created = WORKTREE_CREATION
    appendPluginRecord(session, CREATED_RECORD, created)
    expect(state().created).toBeNull()
    appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from: 'main' })
    appendPluginRecord(session, CREATED_RECORD, created)
    expect(state().created).toEqual({ ...created, from: 'main' })
    const settled = state()
    appendPluginRecord(session, CREATED_RECORD, { ...created, branch: 'dsh/ffffffff' })
    expect(state()).toBe(settled)
  })

  it('ignores a malformed service creation record, and one that arrives after the first step started', async () => {
    const { session, state } = await folded()
    appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from: null })
    const requested = state()
    appendPluginRecord(session, CREATED_RECORD, { ...WORKTREE_CREATION, path: '' })
    expect(state()).toBe(requested)

    startTurn(session, 1)
    startStep(session, 1)
    const stepped = state()
    appendPluginRecord(session, CREATED_RECORD, WORKTREE_CREATION)
    expect(state()).toBe(stepped)
  })

  it('shows clients the created worktree in the Session summary while the Session works in it', async () => {
    const { ctx, session, state } = await folded()
    const published: unknown[] = []
    ctx.sessionProjections.onChanged((_session, key, value) => { if (key === 'sessionWorktree') published.push(value) })

    appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from: 'main' })
    session.append('workspace-root/change', { cwd: WORKTREE.path })
    appendPluginRecord(session, REQUEST_RECORD, { action: 'created', worktree: WORKTREE })
    startTurn(session, 1)
    startStep(session, 1)
    session.append('workspace-root/change', { cwd: join(WORKTREE.path, 'packages') })
    const inside = [...published]
    session.append('workspace-root/change', { cwd: WORKTREE.repositoryRoot })
    // Shares the worktree's path as a string prefix without lying below it.
    session.append('workspace-root/change', { cwd: `${WORKTREE.path}-sibling` })
    const outside = [...published]
    session.append('workspace-root/change', { cwd: WORKTREE.path })
    const returned = state()
    session.append('workspace-root/change', { cwd: WORKTREE.path })

    expect(state()).toBe(returned)
    expect(inside.at(-1)).toEqual(WORKTREE)
    expect(inside.filter(value => value !== null)).toEqual([WORKTREE])
    expect(outside.slice(inside.length)).toEqual([null])
    expect(published.slice(outside.length)).toEqual([WORKTREE])
    expect(ctx.sessionProjections.summaryKeys().has('sessionWorktree')).toBe(true)
  })

  it('starts from the directory the Session header records, and shows no worktree without one', async () => {
    expect(sessionWorktreeProjection.init((await plainSession('/work/repo')).header)).toEqual({ ...EMPTY, cwd: '/work/repo' })
    expect(sessionWorktreeProjection.wire.view({ ...EMPTY, created: WORKTREE })).toBeNull()
    expect(sessionWorktreeProjection.wire.view({ ...EMPTY, created: WORKTREE, cwd: WORKTREE.path })).toEqual(WORKTREE)
  })

  it('ignores a directory change an earlier release recorded, as the working-directory service does', async () => {
    const session = await plainSession('/work/repo')
    const state = sessionWorktreeProjection.init(session.header)
    expect(sessionWorktreeProjection.apply(state, session.append('working-directory/change', { cwd: WORKTREE.path }))).toBe(state)
  })

  it('replays incomplete restoration until an explicit successful completion', async () => {
    const { session, state } = await folded()
    appendPluginRecord(session, REQUEST_RECORD, { action: 'restoring' })
    expect(state().restoring).toBe(false)
    appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from: null })
    appendPluginRecord(session, REQUEST_RECORD, { action: 'created', worktree: WORKTREE })
    appendPluginRecord(session, REQUEST_RECORD, { action: 'restoring' })
    expect(state().restoring).toBe(true)
    const checkpoint = state()
    appendPluginRecord(session, REQUEST_RECORD, { action: 'restoring' })
    expect(state()).toBe(checkpoint)
    appendPluginRecord(session, REQUEST_RECORD, { action: 'restored' })
    expect(state().restoring).toBe(false)
    const restored = state()
    appendPluginRecord(session, REQUEST_RECORD, { action: 'restored' })
    expect(state()).toBe(restored)
  })

  it('starts without a request, a created worktree, a started turn, or a started step', async () => {
    const { state } = await folded()

    expect(state()).toEqual(EMPTY)
  })

  it('opens, replaces, and withdraws the request until the first turn starts', async () => {
    const { session, state } = await folded()

    appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from: null })
    expect(state().request).toEqual({ from: null, name: null })
    appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from: 'main' })
    expect(state().request).toEqual({ from: 'main', name: null })
    appendPluginRecord(session, REQUEST_RECORD, { action: 'cancel' })
    const withdrawn = state()
    expect(withdrawn).toEqual(EMPTY)
    appendPluginRecord(session, REQUEST_RECORD, { action: 'cancel' })
    expect(state()).toBe(withdrawn)

    appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from: 'feat' })
    startTurn(session, 1)
    const locked = state()
    expect(locked).toEqual({ ...EMPTY, request: { from: 'feat', name: null }, locked: true })
    appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from: 'main' })
    appendPluginRecord(session, REQUEST_RECORD, { action: 'cancel' })
    expect(state()).toBe(locked)
  })

  it('keeps the branch name a request chooses, and none for a request that names no branch or an empty one', async () => {
    const { session, state } = await folded()

    appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from: 'refs/remotes/origin/main', name: 'fix/login' })
    expect(state().request).toEqual({ from: 'refs/remotes/origin/main', name: 'fix/login' })
    const named = state()
    appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from: null, name: '' })
    expect(state()).toBe(named)
    appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from: null })
    expect(state().request).toEqual({ from: null, name: null })
  })

  it('applies the first created worktree of an open request, after which requests, withdrawals, and creations change nothing', async () => {
    const { session, state } = await folded()
    appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from: 'main' })

    appendPluginRecord(session, REQUEST_RECORD, { action: 'created', worktree: { ...WORKTREE, from: 'main' } })
    const created = state()
    appendPluginRecord(session, REQUEST_RECORD, { action: 'created', worktree: { ...WORKTREE, branch: 'dsh/ffffffff' } })
    appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from: null })
    appendPluginRecord(session, REQUEST_RECORD, { action: 'cancel' })

    expect(created).toEqual({ ...EMPTY, request: { from: 'main', name: null }, created: { ...WORKTREE, from: 'main' } })
    expect(state()).toBe(created)
  })

  it('applies a created worktree after the first turn starts, until the first step starts', async () => {
    const { session, state } = await folded()
    appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from: null })
    startTurn(session, 1)

    appendPluginRecord(session, REQUEST_RECORD, { action: 'created', worktree: WORKTREE })
    const created = state()
    startStep(session, 1)

    expect(created).toEqual({ ...EMPTY, request: { from: null, name: null }, created: WORKTREE, locked: true })
    expect(state()).toEqual({ ...EMPTY, request: { from: null, name: null }, created: WORKTREE, locked: true, stepped: true })
  })

  it('ignores a created worktree without an open request or after the first step starts', async () => {
    const { session, state } = await folded()
    const initial = state()
    appendPluginRecord(session, REQUEST_RECORD, { action: 'created', worktree: WORKTREE })
    expect(state()).toBe(initial)

    appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from: null })
    appendPluginRecord(session, REQUEST_RECORD, { action: 'cancel' })
    const withdrawn = state()
    appendPluginRecord(session, REQUEST_RECORD, { action: 'created', worktree: WORKTREE })
    expect(state()).toBe(withdrawn)

    appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from: null })
    startTurn(session, 1)
    startStep(session, 1)
    const stepped = state()
    appendPluginRecord(session, REQUEST_RECORD, { action: 'created', worktree: WORKTREE })

    expect(stepped).toEqual({ ...EMPTY, request: { from: null, name: null }, locked: true, stepped: true })
    expect(state()).toBe(stepped)
  })

  it('counts only the first turn start and the first step start', async () => {
    const { session, state } = await folded()
    startTurn(session, 1)
    const locked = state()
    startTurn(session, 2)
    expect(state()).toBe(locked)

    startStep(session, 2)
    const stepped = state()
    startStep(session, 2, 2)
    startTurn(session, 3)

    expect(locked).toEqual({ ...EMPTY, locked: true })
    expect(stepped).toEqual({ ...EMPTY, locked: true, stepped: true, restoring: false })
    expect(state()).toBe(stepped)
  })

  it('ignores malformed worktree records, other plugin records, and other events', async () => {
    const { session, state } = await folded()
    appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from: 'main' })
    const requested = state()

    const cancelWithReason = { action: 'cancel' as const, reason: 'stale' }

    appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from: '' })
    appendPluginRecord(session, REQUEST_RECORD, cancelWithReason)
    appendPluginRecord(session, REQUEST_RECORD, { action: 'created', worktree: { ...WORKTREE, path: '' } })
    appendPluginRecord(session, REQUEST_RECORD, { action: 'created', worktree: { ...WORKTREE, repositoryRoot: '' } })
    appendPluginRecord(session, OTHER_RECORD, { note: 'a record of another plugin' })
    session.append('step/end', { turn: 1, step: 1 })

    expect(state()).toBe(requested)
    expect(requested).toEqual({ ...EMPTY, request: { from: 'main', name: null } })
  })

  it('folds the records an earlier release wrote under its own type as the current ones', async () => {
    const { session, state } = await folded()

    appendEarlier(session, { action: 'request', from: 'main', name: 'fix/login' })
    expect(state().request).toEqual({ from: 'main', name: 'fix/login' })
    appendEarlier(session, { action: 'cancel' })
    expect(state().request).toBeNull()
    appendEarlier(session, { action: 'request', from: null })
    appendEarlier(session, { action: 'created', worktree: WORKTREE })
    appendEarlier(session, { action: 'restoring' })
    expect(state()).toEqual({ ...EMPTY, request: { from: null, name: null }, created: WORKTREE, restoring: true })
    appendEarlier(session, { action: 'restored' })
    expect(state().restoring).toBe(false)
  })
})

describe('recovering the sessionWorktree state from a checkpoint', () => {
  /** A Session that requested a worktree and started its first turn, then entered the created one; `row` is its checkpoint in between. */
  async function interrupted() {
    const { ctx, session } = await folded(MemorySessionDataService)
    appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from: 'main' })
    startTurn(session, 1)
    const row = checkpointRowsOf(ctx, session).sessionWorktree
    if (row === undefined) throw new Error('the registered state must have a checkpoint row')
    appendPluginRecord(session, CREATED_RECORD, WORKTREE_CREATION)
    session.append('workspace-root/change', { cwd: WORKTREE.path })
    startStep(session, 1)
    const events = session.snapshotEvents()
    const log = { header: session.header, events, inheritedEventCount: SessionLogOffset(0), eventState: 'shared-frozen' as const }
    return { ctx, session, row, log }
  }

  it.each<[string, (row: CheckpointRows[string]) => CheckpointRows]>([
    ['its own row and the events after it', row => ({ sessionWorktree: row })],
    ['the whole log when the row is missing', () => ({})],
    ['the whole log when the row has another state version', row => ({ sessionWorktree: { ...row, ver: row.ver + 1 } })],
    ['the whole log when the row holds a state its schema refuses', row => ({ sessionWorktree: { ...row, val: { request: 'main' } } })],
  ])('reaches the state of the live Session from %s', async (_label, rowsOf) => {
    const { ctx, session, row, log } = await interrupted()

    const restored = restoreCheckpoint(ctx, rowsOf(row), log)

    expect(restored.checkpoint).toEqual(checkpointRowsOf(ctx, session))
    expect(restored.snapshot.values).toEqual({ sessionWorktree: { ...WORKTREE, from: 'main' } })
    expect(restored.checkpoint.sessionWorktree?.val).toEqual({
      request: { from: 'main', name: null }, created: { ...WORKTREE, from: 'main' }, locked: true, stepped: true, cwd: WORKTREE.path, restoring: false,
    })
  })

  it('folds only the events after a usable row', async () => {
    const { ctx, row, log } = await interrupted()
    const other = { ...row, val: { ...EMPTY, request: { from: 'other', name: null }, locked: true } }

    const restored = restoreCheckpoint(ctx, { sessionWorktree: other }, log)

    expect(restored.snapshot.values).toEqual({ sessionWorktree: { ...WORKTREE, from: 'other' } })
  })
})

describe('reading the sessionWorktree state', () => {
  it('names the created worktree only while a directory is the worktree or lies below it', () => {
    const state = { ...EMPTY, created: WORKTREE }

    expect(occupiedWorktree(state, WORKTREE.path)).toBe(WORKTREE)
    expect(occupiedWorktree(state, join(WORKTREE.path, 'packages', 'core'))).toBe(WORKTREE)
    expect(occupiedWorktree(state, WORKTREE.repositoryRoot)).toBeNull()
    expect(occupiedWorktree(state, `${WORKTREE.path}-sibling`)).toBeNull()
    expect(occupiedWorktree(EMPTY, WORKTREE.path)).toBeNull()
    expect(within('/work/repo', '/work/repo')).toBe(true)
    expect(within('/work/repo', '/work')).toBe(false)
  })

  it('tells which committed events can change the state a Session reports', async () => {
    const { session } = await folded()
    const record = (append: () => unknown): SessionEvent => {
      append()
      return lastEvent(session)
    }

    expect(changesSessionWorktree(session.append('turn/start', { turn: 1 }))).toBe(true)
    expect(changesSessionWorktree(session.append('step/start', { turn: 1, step: 1 }))).toBe(true)
    expect(changesSessionWorktree(record(() => appendPluginRecord(session, REQUEST_RECORD, { action: 'cancel' })))).toBe(true)
    expect(changesSessionWorktree(record(() => appendPluginRecord(session, EARLIER_REQUEST_RECORD, { action: 'cancel' })))).toBe(true)
    expect(changesSessionWorktree(record(() => appendPluginRecord(session, CREATED_RECORD, WORKTREE_CREATION)))).toBe(true)
    expect(changesSessionWorktree(record(() => appendPluginRecord(session, OTHER_RECORD, { note: 'unrelated' })))).toBe(false)
    expect(changesSessionWorktree(session.append('step/end', { turn: 1, step: 1 }))).toBe(false)
    expect(changesSessionWorktree(session.append('workspace-root/change', { cwd: WORKTREE.path }))).toBe(false)
  })

  it('reads the text of a failure from an Error, and from any other thrown value as a string', () => {
    expect(messageOf(new Error('checkout refused'))).toBe('checkout refused')
    expect(messageOf('denied')).toBe('denied')
    expect(messageOf(128)).toBe('128')
  })
})

describe('CreationFailure', () => {
  it('keeps the code of a worktree service failure, and says whether the branch or directory already existed', () => {
    const cause = new WorktreeError('worktree branch already exists: main', 'WORKTREE_ALREADY_EXISTS')
    const failure = new CreationFailure('main', 'prepare', cause.message, cause)

    expect(failure).toBeInstanceOf(WorktreeError)
    expect(failure).toMatchObject({
      name: 'CreationFailure', code: 'WORKTREE_ALREADY_EXISTS', message: 'The requested worktree main could not be created',
      branch: 'main', phase: 'prepare', reason: 'worktree branch already exists: main', exists: true, cause,
    })
  })

  it('reports any other failure as a failed command', () => {
    expect(new CreationFailure('dsh-0a1b2c3d', 'checkout', 'confinement denied', 'confinement denied')).toMatchObject({
      code: 'WORKTREE_COMMAND_FAILED', exists: false, phase: 'checkout', cause: 'confinement denied',
    })
    expect(new CreationFailure('dsh-0a1b2c3d', 'fetch', 'timed out', new WorktreeError('timed out', 'WORKTREE_TIMEOUT')))
      .toMatchObject({ code: 'WORKTREE_TIMEOUT', exists: false })
  })
})
