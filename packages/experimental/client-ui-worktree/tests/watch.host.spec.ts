import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorktreeSource } from '@deepseek-ai/dsh-experimental-worktree'
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import type { WorktreeUiState } from '../src/index.ts'
import { fixtures, git, inspections, sendPrompt, startTurn, toolResult } from './harness.ts'
import type { Bench, Follower } from './harness.ts'

const { cleanup, project, plain, open, reader } = fixtures()

afterEach(cleanup)

const signal = new AbortController().signal

const pending = (state: WorktreeUiState): boolean => state.checkout.state === 'pending'
const ready = (state: WorktreeUiState): boolean => state.checkout.state === 'ready'

/** Whether the checkout was inspected on `branch`. */
function on(branch: string): (state: WorktreeUiState) => boolean {
  return state => state.checkout.state === 'ready' && state.checkout.checkout.branch === branch
}

/** Abbreviated commit object name Git prints for HEAD. */
const COMMIT: unknown = expect.stringMatching(/^[0-9a-f]{7,}$/)

/** Worktree facts of a Session that has not started, without a request, whose checkout can host a worktree. */
const EDITABLE = {
  editable: true, namePrefix: 'dsh-', request: null, created: null, creation: null, failure: null, missing: null, restoration: null,
  waiting: null, blocker: null,
}

/** Settle after every queued microtask, so a pending stream read would have received any published state. */
async function settle(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve))
}

/**
 * Watch for a state the stream must not publish.
 * @param follower - reader whose next state is awaited.
 * @returns whether a state arrived since the call.
 */
function publication(follower: Follower): () => boolean {
  let published = false
  // The stream's end at teardown rejects the read.
  void follower.next(() => true).then(() => { published = true }, () => undefined)
  return () => published
}

/** Request a worktree and send the first message, which waits until the worktree exists; returns its directory. */
async function startInWorktree(opened: Bench): Promise<string> {
  await opened.ctx.worktreeUi.requestWorktree(opened.session, null, null, signal)
  sendPrompt(opened.agent, 'first')
  await opened.agent.whenIdle()
  const created = opened.ctx.worktrees.sessionState(opened.session).created
  if (created === null) throw new Error('the requested worktree was not recorded')
  return created.path
}

describe('worktreeUi.follow checkout inspection', () => {
  it('streams a pending state, then the checkout of the Session\'s directory', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)

    const settled = await follower.until(ready)

    expect(follower.states[0]).toEqual({ directory: repo, checkout: { state: 'pending' }, worktree: EDITABLE })
    expect(settled).toEqual({ directory: repo, checkout: { state: 'ready', checkout: { branch: 'main', commit: COMMIT } }, worktree: EDITABLE })
  })

  it('names no branch while HEAD is detached', async () => {
    const { repo } = await project()
    await git(repo, 'checkout', '--detach')
    const opened = await open(repo)

    await expect(reader(opened).until(ready)).resolves.toMatchObject({ checkout: { state: 'ready', checkout: { branch: null, commit: COMMIT } } })
  })

  it('reports a directory outside a checkout, where no worktree can start', async () => {
    const directory = await plain()
    const opened = await open(directory)

    const outside = await reader(opened).until(state => !pending(state))

    expect(outside).toEqual({ directory, checkout: { state: 'none' }, worktree: { ...EDITABLE, blocker: 'not-git' } })
  })

  it.each([
    ['an Error', new Error('sandbox unavailable'), 'sandbox unavailable'],
    ['another value', 'denied', 'denied'],
  ])('reports an inspection that fails with %s, and inspects again after the next tool result', async (_label, failure, message) => {
    const { repo } = await project()
    const opened = await open(repo)
    opened.sandbox.failure = failure
    const follower = reader(opened)

    const failed = await follower.until(state => !pending(state))
    opened.sandbox.failure = undefined
    toolResult(opened.session, 'retry')
    const recovered = await follower.next(() => true)

    expect(failed).toEqual({ directory: repo, checkout: { state: 'failed', message }, worktree: EDITABLE })
    expect(recovered.checkout).toEqual({ state: 'ready', checkout: { branch: 'main', commit: COMMIT } })
  })

  it('shows no blocker after an inspection fails', async () => {
    const opened = await open(await plain())
    const follower = reader(opened)
    await follower.until(state => state.worktree.blocker === 'not-git')

    opened.sandbox.failure = new Error('sandbox unavailable')
    toolResult(opened.session, 'retry')

    await expect(follower.next(() => true)).resolves.toMatchObject({ checkout: { state: 'failed' }, worktree: { blocker: null } })
  })

  it('inspects again after a tool result, because the tool may have changed the checkout', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)

    await git(repo, 'checkout', '-b', 'feat')
    toolResult(opened.session, 'switch')

    await expect(follower.next(() => true)).resolves.toEqual({
      directory: repo, checkout: { state: 'ready', checkout: { branch: 'feat', commit: COMMIT } }, worktree: EDITABLE,
    })
  })

  it('publishes a state only when its facts changed', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)

    toolResult(opened.session, 'unchanged')
    opened.ctx.emit('worktree/session-changed', opened.session)
    await vi.waitFor(() => { expect(inspections(opened.sandbox)).toBe(2) })
    // The inspection of the next tool result runs after the one that found nothing new.
    await git(repo, 'checkout', '-b', 'feat')
    toolResult(opened.session, 'switch')
    const switched = await follower.next(() => true)

    expect(switched.checkout).toEqual({ state: 'ready', checkout: { branch: 'feat', commit: COMMIT } })
    expect(follower.states).toHaveLength(3)
  })
})

describe('worktreeUi.follow worktree blockers', () => {
  it('recovers checkout inspection when the Session switches to full access on a host without a sandbox', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    opened.sandbox.failure = new Error('sandbox unavailable')
    const follower = reader(opened)
    await follower.until(state => state.checkout.state === 'failed')

    setSandboxMode(opened.session, 'danger-full-access')
    const full = await follower.next(() => true)
    setSandboxMode(opened.session, 'workspace-write')
    const confined = await follower.next(() => true)

    expect(full).toMatchObject({ checkout: { state: 'ready', checkout: { branch: 'main' } }, worktree: { blocker: null } })
    expect(confined.checkout).toEqual({ state: 'failed', message: 'sandbox unavailable' })
  })

  it('inspects again when the sandbox mode changes, and blocks a worktree while the Session is read-only', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)

    setSandboxMode(opened.session, 'read-only')
    const readOnly = await follower.next(() => true)
    setSandboxMode(opened.session, 'workspace-write')
    const writable = await follower.next(() => true)

    expect(readOnly).toEqual({
      directory: repo, checkout: { state: 'ready', checkout: { branch: 'main', commit: COMMIT } }, worktree: { ...EDITABLE, blocker: 'read-only' },
    })
    expect(writable.worktree).toEqual(EDITABLE)
  })

  it('blocks a worktree for a Session rooted in a subdirectory of its checkout until the Session gets full access', async () => {
    const { repo } = await project()
    const nested = join(repo, 'src')
    await mkdir(nested)
    const opened = await open(nested)
    const follower = reader(opened)

    const blocked = await follower.until(ready)
    setSandboxMode(opened.session, 'danger-full-access')
    const unblocked = await follower.next(() => true)

    expect(blocked).toMatchObject({ directory: nested, checkout: { checkout: { branch: 'main' } }, worktree: { blocker: 'outside-writable-root' } })
    expect(unblocked.worktree.blocker).toBeNull()
  })

  it('offers a worktree from a linked checkout, whose shared Git directory the worktree service lets the Session write', async () => {
    const { root, repo } = await project()
    const linked = join(root, 'linked')
    await git(repo, 'worktree', 'add', '-b', 'feat', linked)
    const opened = await open(linked)

    const state = await reader(opened).until(ready)

    // The grant is registered when the Agent is created, before the first inspection; Windows gets none.
    expect(state.checkout).toEqual({ state: 'ready', checkout: { branch: 'feat', commit: COMMIT } })
    expect(state.worktree.blocker).toBe(process.platform === 'win32' ? 'outside-writable-root' : null)
  })
})

describe('worktreeUi.follow Session directory', () => {
  it('drops an inspection for a directory the Session left and inspects the new one', async () => {
    const { repo } = await project()
    const linked = join(repo, '.agents', 'worktrees', 'feat')
    await git(repo, 'worktree', 'add', '-b', 'feat', linked)
    const opened = await open(repo)
    const gate: PromiseWithResolvers<void> = Promise.withResolvers()
    opened.sandbox.gate = () => gate.promise
    const follower = reader(opened)
    await follower.until(pending)
    await vi.waitFor(() => { expect(opened.sandbox.calls).toHaveLength(1) })

    await opened.ctx.workingDirectory.set(opened.agent, linked)
    opened.sandbox.gate = undefined
    gate.resolve()
    const moved = await follower.until(ready)

    expect(moved.directory).toBe(linked)
    expect(moved.checkout).toEqual({ state: 'ready', checkout: { branch: 'feat', commit: COMMIT } })
    expect(follower.states.every(state => !ready(state) || state.directory === linked)).toBe(true)
    expect(follower.states.filter(pending).map(state => state.directory)).toEqual([repo, linked])
  })

  it('leaves the checkout uninspected for a Session whose request can no longer change', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    startTurn(opened.session, 1)
    const follower = reader(opened)

    const first = await follower.until(() => true)
    const published = publication(follower)
    toolResult(opened.session, 'later')
    await settle()

    expect(first).toEqual({ directory: repo, checkout: { state: 'pending' }, worktree: { ...EDITABLE, editable: false } })
    expect(published()).toBe(false)
    expect(opened.sandbox.calls).toEqual([])
  })

  it('keeps the checkout it last showed once the Session\'s first turn started', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)
    startTurn(opened.session, 1)
    const started = await follower.next(() => true)

    await git(repo, 'checkout', '-b', 'feat')
    const published = publication(follower)
    toolResult(opened.session, 'switch')
    await settle()

    expect(started.checkout).toEqual({ state: 'ready', checkout: { branch: 'main', commit: COMMIT } })
    expect(published()).toBe(false)
    expect(inspections(opened.sandbox)).toBe(1)
  })
})

describe('worktreeUi.follow removed worktrees', () => {
  it('finds a removed worktree after a tool result, and reports none while Git cannot answer', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)
    const path = await startInWorktree(opened)
    // The inspection that the move into the worktree started ends after the creation does.
    await follower.until(state => state.directory === path && ready(state) && state.worktree.waiting === null)
    await rm(path, { recursive: true, force: true })

    toolResult(opened.session, 'removed')
    const missing = await follower.next(() => true)
    opened.sandbox.failure = new Error('sandbox unavailable')
    toolResult(opened.session, 'unreadable')
    const unanswered = await follower.next(() => true)

    expect(missing).toMatchObject({ directory: path, worktree: { editable: false, missing: { branchExists: true }, waiting: null } })
    expect(unanswered).toMatchObject({ directory: path, worktree: { missing: null, waiting: null } })
  })
})

describe('worktreeUi.follow followers', () => {
  it('shares one watch among followers and starts the next one from the kept state after the last leaves', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const first = reader(opened)
    const second = reader(opened)
    const shared = await first.until(ready)
    await second.until(ready)
    const inspected = inspections(opened.sandbox)

    await first.stop()
    toolResult(opened.session, 'still followed')
    await vi.waitFor(() => { expect(inspections(opened.sandbox)).toBe(inspected + 1) })
    await second.stop()
    const third = reader(opened)

    expect(inspected).toBe(1)
    await expect(third.until(() => true)).resolves.toEqual(shared)
  })

  it('starts from the kept blocker of a directory outside a checkout', async () => {
    const opened = await open(await plain())
    const first = reader(opened)
    const outside = await first.until(state => !pending(state))
    await first.stop()

    await expect(reader(opened).until(() => true)).resolves.toEqual(outside)
    expect(outside).toMatchObject({ checkout: { state: 'none' }, worktree: { blocker: 'not-git' } })
  })

  it('starts from a pending checkout without a blocker when the Session moved while nobody followed', async () => {
    const opened = await open(await plain())
    const nested = join(opened.ctx.workingDirectory.get(opened.session), 'nested')
    await mkdir(nested)
    const first = reader(opened)
    await first.until(state => state.worktree.blocker === 'not-git')
    await first.stop()

    await opened.ctx.workingDirectory.set(opened.agent, nested)

    await expect(reader(opened).until(() => true)).resolves.toEqual({ directory: nested, checkout: { state: 'pending' }, worktree: EDITABLE })
  })

  it('ends a follower whose signal aborts while it waits', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const controller = new AbortController()
    const iterator = opened.ctx.worktreeUi.follow(opened.session, controller.signal)[Symbol.asyncIterator]()
    let state = await iterator.next()
    while (state.done !== true && !ready(state.value)) state = await iterator.next()

    const waiting = iterator.next()
    controller.abort()

    await expect(waiting).resolves.toEqual({ done: true, value: undefined })
  })

  it('ends at once for a signal aborted before reading', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const controller = new AbortController()
    controller.abort()

    const iterator = opened.ctx.worktreeUi.follow(opened.session, controller.signal)[Symbol.asyncIterator]()

    await expect(iterator.next()).resolves.toEqual({ done: true, value: undefined })
  })
})

describe('worktreeUi.follow inspection order', () => {
  const MAIN: WorktreeSource = { branch: 'main', commit: 'a1b2c3d', blocker: null }

  it('runs one trailing inspection for all the events that arrive during an inspection', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const running: PromiseWithResolvers<WorktreeSource | undefined> = Promise.withResolvers()
    const inspect = vi.spyOn(opened.ctx.worktrees, 'inspectSource')
      .mockReturnValueOnce(running.promise)
      .mockResolvedValueOnce({ ...MAIN, branch: 'feat' })
    const follower = reader(opened)
    await follower.until(pending)

    toolResult(opened.session, 'first')
    toolResult(opened.session, 'second')
    running.resolve(MAIN)
    await follower.until(on('main'))
    await follower.until(on('feat'))
    await settle()

    expect(inspect).toHaveBeenCalledTimes(2)
  })

  it('skips a queued inspection once the last follower has left', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const running: PromiseWithResolvers<WorktreeSource | undefined> = Promise.withResolvers()
    const inspect = vi.spyOn(opened.ctx.worktrees, 'inspectSource').mockReturnValueOnce(running.promise)
    const follower = reader(opened)
    await follower.until(pending)
    toolResult(opened.session, 'queued')

    await follower.stop()
    running.resolve(MAIN)
    await settle()
    const calls = inspect.mock.calls.length
    inspect.mockRestore()

    expect(calls).toBe(1)
    // The inspection that ended after the last follower left published nothing, so the next watch starts pending.
    await expect(reader(opened).until(() => true)).resolves.toMatchObject({ checkout: { state: 'pending' } })
  })
})
