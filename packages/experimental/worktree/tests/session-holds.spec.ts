import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionWorktreeState } from '../src/index.ts'
import { git, repository } from './harness.ts'
import {
  branches, commitAt, hold, notice, occupy, open, prompt, proposeStep, queued, rejectionOf, scratch, sendPrompt, settle, startTurn, watch,
} from './session-harness.ts'
import type { Opened, OpenOptions } from './session-harness.ts'

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const signal = new AbortController().signal

async function directory(): Promise<string> {
  const { path, remove } = await scratch('dsh-worktree-holds-')
  cleanups.push(remove)
  return path
}

async function project(): Promise<string> {
  return await repository(await directory())
}

/** A clone of a fresh repository, which then gains a commit the clone has not fetched. */
async function behind(): Promise<{ repo: string; fetched: string }> {
  const parent = await directory()
  const upstream = await repository(parent)
  const repo = join(parent, 'clone')
  await git(parent, 'clone', '--quiet', upstream, repo)
  return { repo, fetched: await commitAt(upstream, 'remote.txt', '2026-02-01T00:00:00Z') }
}

async function opening(cwd: string, options: OpenOptions = {}): Promise<Opened> {
  const opened = await open(cwd, options)
  cleanups.push(() => opened.ctx.fiber.dispose())
  return opened
}

/** What a Session reports before any request, creation, or turn. */
const UNREQUESTED: SessionWorktreeState = {
  editable: true, namePrefix: 'dsh-', request: null, created: null, creation: null, failure: null, missing: null, restoration: null,
  waiting: null,
}

/** Matches a generated branch name with the default prefix. */
const GENERATED_BRANCH: unknown = expect.stringMatching(/^dsh-[0-9a-f]{8}$/)

/** Matches the failure of an attempt whose base branch does not exist. */
const MISSING_BASE: unknown = expect.stringMatching(/^worktree command failed \(128\): fatal: /)

/** Text of a notice a plugin queues for the next step, as the approval service does after a policy change. */
const POLICY_NOTICE = 'The user changed the approval policy from "ask the user for approval" to "never ask the user for approval".'

function stateOf(opened: Opened): SessionWorktreeState {
  return opened.ctx.worktrees.sessionState(opened.session)
}

/** Whether a failed attempt is shown and no attempt runs. */
const failed = (state: SessionWorktreeState): boolean => state.failure !== null && state.creation === null

describe('holding the first message until the requested worktree exists', () => {
  it('creates the worktree as Agent maintenance while the message waits in the inbox, announcing each step, then starts its turn', async () => {
    const repo = await project()
    const opened = await opening(repo)
    const watcher = watch(opened.ctx, opened.session)
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    const preparing = hold(opened.sandbox, 'check-ref-format')
    const checkingOut = hold(opened.sandbox, 'reset')

    sendPrompt(opened.agent, 'first')
    const prepare = await watcher.until(state => state.creation?.phase === 'prepare')
    expect(() => opened.agent.runMaintenance(() => Promise.resolve())).toThrow('already has active work')
    expect(queued(opened.agent)).toEqual(['first'])
    expect(opened.agent.wakes).toBe(0)
    preparing.release()
    const checkout = await watcher.until(state => state.creation?.phase === 'checkout')
    checkingOut.release()
    await opened.agent.whenIdle()

    const created = stateOf(opened).created
    const branch = created?.branch ?? ''
    const running = { branch, from: null, fetch: false, held: true }
    const waiting: SessionWorktreeState = { ...UNREQUESTED, request: { from: null, name: null }, waiting: 'creation' }
    expect(prepare).toEqual({ ...waiting, creation: { ...running, phase: 'prepare' } })
    expect(checkout).toEqual({ ...waiting, creation: { ...running, phase: 'checkout' } })
    expect(watcher.states.at(-1)).toEqual({ ...UNREQUESTED, editable: false, request: { from: null, name: null }, created })
    expect(created).toEqual({
      path: join(repo, '.agents', 'worktrees', ...branch.split('/')),
      branch: GENERATED_BRANCH,
      from: null,
      baseCommit: await git(repo, 'rev-parse', 'HEAD'),
      repositoryRoot: repo,
    })
    expect(opened.agent.wakes).toBe(1)
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(created?.path)
    expect(opened.agent.inbox.nextStep).toEqual([notice(created?.path ?? '')])
    expect(queued(opened.agent)).toEqual(['first'])
    expect(opened.records).toEqual([{ action: 'request', from: null }])
    expect(opened.created).toEqual([
      { path: created?.path, branch: created?.branch, baseCommit: created?.baseCommit, repositoryRoot: created?.repositoryRoot },
    ])
  })

  it('creates no worktree for a notice queued for the next step, and creates it when the first message arrives', async () => {
    const repo = await project()
    const opened = await opening(repo)
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    const maintenance = vi.spyOn(opened.agent, 'runMaintenance')
    const policy = prompt(POLICY_NOTICE)

    opened.agent.inject(policy)
    const afterNotice = maintenance.mock.calls.length
    const untouched = stateOf(opened).created
    sendPrompt(opened.agent, 'first')
    await opened.agent.whenIdle()

    const created = stateOf(opened).created
    expect(afterNotice).toBe(0)
    expect(untouched).toBeNull()
    expect(maintenance).toHaveBeenCalledTimes(1)
    expect(created?.repositoryRoot).toBe(repo)
    expect(opened.agent.wakes).toBe(1)
    expect(opened.agent.inbox.nextStep).toEqual([policy, notice(created?.path ?? '')])
    expect(queued(opened.agent)).toEqual(['first'])
  })

  it('keeps the message waiting with the failed attempt, and tries again on a new branch when asked', async () => {
    const repo = await project()
    const opened = await opening(repo)
    const watcher = watch(opened.ctx, opened.session)
    await opened.ctx.worktrees.request(opened.session, 'later', null, signal)

    sendPrompt(opened.agent, 'first')
    const failure = await watcher.until(failed)
    expect(opened.agent.wakes).toBe(0)
    // Nothing runs while the message waits for a decision, so there is nothing to stop.
    opened.ctx.worktrees.stopCreation(opened.session)
    await git(repo, 'branch', 'later')
    const retrying = watcher.next(state => state.creation !== null)
    opened.ctx.worktrees.retry(opened.session, true)
    const retried = await retrying
    await opened.agent.whenIdle()

    expect(failure).toEqual({
      ...UNREQUESTED, request: { from: 'later', name: null }, waiting: 'creation',
      failure: { branch: GENERATED_BRANCH, from: 'later', fetch: false, phase: 'prepare', message: MISSING_BASE, exists: false },
    })
    expect(retried.failure).toBeNull()
    const created = stateOf(opened).created
    expect(created).toMatchObject({ from: 'later', baseCommit: await git(repo, 'rev-parse', 'later') })
    expect(created?.branch).not.toBe(failure.failure?.branch)
    expect(opened.agent.wakes).toBe(1)
    expect(queued(opened.agent)).toEqual(['first'])
    expect(opened.records).toEqual([{ action: 'request', from: 'later' }])
    expect(opened.created).toHaveLength(1)
  })

  it('keeps the message waiting when the request changes, and lets it go on in the current checkout once the request is withdrawn', async () => {
    const repo = await project()
    const opened = await opening(repo)
    const watcher = watch(opened.ctx, opened.session)
    await opened.ctx.worktrees.request(opened.session, 'later', null, signal)
    sendPrompt(opened.agent, 'first')
    await watcher.until(failed)

    const changing = watcher.next(state => state.request?.from === 'gone')
    await opened.ctx.worktrees.request(opened.session, 'gone', null, signal)
    const changed = await changing
    const failing = watcher.next(failed)
    opened.ctx.worktrees.retry(opened.session, true)
    const failedAgain = await failing
    opened.ctx.worktrees.cancel(opened.session)
    await opened.agent.whenIdle()

    expect(changed).toEqual({ ...UNREQUESTED, request: { from: 'gone', name: null }, waiting: 'creation' })
    expect(failedAgain.failure).toMatchObject({ from: 'gone' })
    expect(watcher.states.at(-1)).toEqual(UNREQUESTED)
    expect(opened.agent.wakes).toBe(1)
    expect(queued(opened.agent)).toEqual(['first'])
    expect(opened.agent.inbox.nextStep).toEqual([])
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(repo)
    expect(opened.records).toEqual([{ action: 'request', from: 'later' }, { action: 'request', from: 'gone' }, { action: 'cancel' }])
  })

  it('lets the message go on when the request is withdrawn before the first attempt starts', async () => {
    const repo = await project()
    const opened = await opening(repo)
    await opened.ctx.worktrees.request(opened.session, null, null, signal)

    sendPrompt(opened.agent, 'first')
    opened.ctx.worktrees.cancel(opened.session)
    await opened.agent.whenIdle()

    expect(opened.agent.wakes).toBe(1)
    expect(stateOf(opened)).toEqual(UNREQUESTED)
    expect(await branches(repo)).toEqual(['main'])
  })

  it('stops the running attempt, and the message keeps waiting with the request open until another attempt', async () => {
    const repo = await project()
    const opened = await opening(repo)
    const watcher = watch(opened.ctx, opened.session)
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    opened.ctx.worktrees.stopCreation(opened.session)
    const held = hold(opened.sandbox, 'check-ref-format')

    sendPrompt(opened.agent, 'first')
    await held.reached
    const stopping = watcher.next(state => state.waiting === 'creation' && state.creation === null)
    opened.ctx.worktrees.stopCreation(opened.session)
    held.release()
    const stopped = await stopping
    // The attempt's end is announced before the message starts waiting for the next decision.
    await settle()
    const before = { wakes: opened.agent.wakes, records: [...opened.records], cwd: opened.ctx.workingDirectory.get(opened.session) }
    opened.ctx.worktrees.retry(opened.session, true)
    await opened.agent.whenIdle()

    expect(stopped).toEqual({ ...UNREQUESTED, request: { from: null, name: null }, waiting: 'creation' })
    expect(before).toEqual({ wakes: 0, records: [{ action: 'request', from: null }], cwd: repo })
    expect(stateOf(opened).created).toMatchObject({ from: null, repositoryRoot: repo })
    expect(opened.agent.wakes).toBe(1)
  })

  it('makes no attempt when the request is withdrawn right after another attempt was asked for', async () => {
    const repo = await project()
    const opened = await opening(repo)
    const watcher = watch(opened.ctx, opened.session)
    await opened.ctx.worktrees.request(opened.session, 'later', null, signal)
    sendPrompt(opened.agent, 'first')
    await watcher.until(failed)
    await git(repo, 'branch', 'later')

    // Both decisions arrive before the wait resumes, so the next attempt reads the withdrawn request.
    opened.ctx.worktrees.retry(opened.session, true)
    opened.ctx.worktrees.cancel(opened.session)
    await opened.agent.whenIdle()

    expect(opened.agent.wakes).toBe(1)
    expect(opened.records).toEqual([{ action: 'request', from: 'later' }, { action: 'cancel' }])
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(repo)
  })

  it('refuses another attempt while no message waits or an attempt runs', async () => {
    const opened = await opening(await project())
    const notWaiting: unknown = expect.objectContaining({ name: 'WorktreeError', code: 'WORKTREE_NOT_WAITING' })
    expect(() => { opened.ctx.worktrees.retry(opened.session, true) }).toThrow(notWaiting)
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    const held = hold(opened.sandbox, 'check-ref-format')

    sendPrompt(opened.agent, 'first')
    await held.reached
    expect(() => { opened.ctx.worktrees.retry(opened.session, true) }).toThrow(notWaiting)
    held.release()
    await opened.agent.whenIdle()

    expect(stateOf(opened).created).not.toBeNull()
    expect(opened.agent.wakes).toBe(1)
  })

  it('refuses to change or withdraw the request while the worktree is being created, so the creation is recorded', async () => {
    const repo = await project()
    const opened = await opening(repo)
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    const held = hold(opened.sandbox, 'check-ref-format')

    sendPrompt(opened.agent, 'first')
    await held.reached
    expect(() => { opened.ctx.worktrees.cancel(opened.session) }).toThrow(expect.objectContaining({ code: 'WORKTREE_SESSION_BUSY' }))
    await expect(opened.ctx.worktrees.request(opened.session, 'main', null, signal)).rejects.toMatchObject({
      code: 'WORKTREE_SESSION_BUSY', message: 'The worktree is being created',
    })
    held.release()
    await opened.agent.whenIdle()

    const created = stateOf(opened).created
    expect(created).toMatchObject({ from: null, repositoryRoot: repo })
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(created?.path)
    expect(opened.records).toEqual([{ action: 'request', from: null }])
    expect(opened.created).toHaveLength(1)
  })

  it('ends the wait and drops the waiting messages when the Agent is cancelled', async () => {
    const opened = await opening(await project())
    const watcher = watch(opened.ctx, opened.session)
    await opened.ctx.worktrees.request(opened.session, 'later', null, signal)
    sendPrompt(opened.agent, 'first')
    await watcher.until(failed)

    opened.agent.cancel({ kind: 'user' })
    await opened.agent.whenIdle()

    expect(watcher.states.at(-1)).toEqual({ ...UNREQUESTED, request: { from: 'later', name: null } })
    expect(opened.agent.wakes).toBe(0)
    expect(queued(opened.agent)).toEqual([])
  })

  it('ends the wait when the Agent is cancelled during an attempt', async () => {
    const repo = await project()
    const opened = await opening(repo)
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    const held = hold(opened.sandbox, 'check-ref-format')

    sendPrompt(opened.agent, 'first')
    await held.reached
    opened.agent.cancel({ kind: 'user' })
    held.release()
    await opened.agent.whenIdle()

    expect(stateOf(opened)).toEqual({ ...UNREQUESTED, request: { from: null, name: null } })
    expect(opened.agent.wakes).toBe(0)
    expect(await branches(repo)).toEqual(['main'])
  })

  it('lets the waiting message go on when the plugin that holds turns stops', async () => {
    const opened = await opening(await project())
    const watcher = watch(opened.ctx, opened.session)
    await opened.ctx.worktrees.request(opened.session, 'later', null, signal)
    sendPrompt(opened.agent, 'first')
    await watcher.until(failed)

    await opened.holder?.dispose()
    await opened.agent.whenIdle()

    expect(opened.agent.wakes).toBe(1)
    expect(queued(opened.agent)).toEqual(['first'])
    expect(stateOf(opened)).toEqual({ ...UNREQUESTED, request: { from: 'later', name: null } })
  })

  it('lets the waiting message go on when the worktree service stops', async () => {
    const opened = await opening(await project())
    const watcher = watch(opened.ctx, opened.session)
    await opened.ctx.worktrees.request(opened.session, 'later', null, signal)
    sendPrompt(opened.agent, 'first')
    await watcher.until(failed)

    await opened.service.dispose()
    await opened.agent.whenIdle()

    expect(opened.agent.wakes).toBe(1)
    expect(queued(opened.agent)).toEqual(['first'])
    expect(opened.ctx.get('worktrees')).toBeUndefined()
  })

  it('holds one wait for every message that arrives during it', async () => {
    const opened = await opening(await project())
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    const held = hold(opened.sandbox, 'check-ref-format')

    sendPrompt(opened.agent, 'first')
    await held.reached
    sendPrompt(opened.agent, 'second')
    held.release()
    await opened.agent.whenIdle()

    expect(opened.agent.wakes).toBe(1)
    expect(queued(opened.agent)).toEqual(['first', 'second'])
    expect(opened.records).toEqual([{ action: 'request', from: null }])
    expect(opened.created).toHaveLength(1)
  })

  it('leaves a message that arrives while the Agent has other work to the first step', async () => {
    const repo = await project()
    const opened = await opening(repo)
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    const release = occupy(opened.agent)

    sendPrompt(opened.agent, 'first')
    await settle()
    const busy = stateOf(opened)
    await release()

    expect(busy).toEqual({ ...UNREQUESTED, request: { from: null, name: null } })
    expect(opened.agent.wakes).toBe(1)
    expect(stateOf(opened)).toEqual(busy)
    expect(await branches(repo)).toEqual(['main'])
  })

  it('lets a message go on without a wait once the first turn started, leaving the worktree to the first step', async () => {
    const repo = await project()
    const opened = await opening(repo)
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    startTurn(opened.session, 1)
    const maintenance = vi.spyOn(opened.agent, 'runMaintenance')

    sendPrompt(opened.agent, 'steer')

    expect(maintenance).not.toHaveBeenCalled()
    expect(opened.agent.wakes).toBe(1)
    expect(queued(opened.agent)).toEqual(['steer'])
    expect(stateOf(opened)).toEqual({ ...UNREQUESTED, editable: false, request: { from: null, name: null } })
    expect(await branches(repo)).toEqual(['main'])
  })

  it('holds no message for a caller whose signal has aborted', async () => {
    const opened = await opening(await project(), { holds: false })
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    const maintenance = vi.spyOn(opened.agent, 'runMaintenance')
    const stopped = new AbortController()
    stopped.abort()
    const first = prompt('first')
    opened.agent.inbox.append('next-turn', first)

    opened.ctx.worktrees.holdTurn(opened.agent, first, stopped.signal)
    const refused = maintenance.mock.calls.length
    opened.ctx.worktrees.holdTurn(opened.agent, first, signal)
    await opened.agent.whenIdle()

    expect(refused).toBe(0)
    expect(maintenance).toHaveBeenCalledOnce()
    expect(stateOf(opened).created).not.toBeNull()
  })
})

describe('a composition without a plugin that holds turns', () => {
  it('never makes a message wait, and creates the requested worktree at the first step', async () => {
    const repo = await project()
    const opened = await opening(repo, { holds: false })
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    const maintenance = vi.spyOn(opened.agent, 'runMaintenance')

    sendPrompt(opened.agent, 'first')
    const sent = { wakes: opened.agent.wakes, state: stateOf(opened) }
    startTurn(opened.session, 1)
    const proposed = prompt('first')
    const decision = await proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [proposed] })

    expect(maintenance).not.toHaveBeenCalled()
    expect(sent).toEqual({ wakes: 1, state: { ...UNREQUESTED, request: { from: null, name: null } } })
    const created = stateOf(opened).created
    expect(created).toMatchObject({ from: null, repositoryRoot: repo })
    expect(decision).toEqual({ kind: 'enter', messages: [proposed, notice(created?.path ?? '')] })
  })
})

describe('holding the first message for a named or remote-based worktree', () => {
  it('says a named attempt found its branch taken, and creates the worktree once the request names another branch', async () => {
    const repo = await project()
    const opened = await opening(repo)
    const watcher = watch(opened.ctx, opened.session)
    await opened.ctx.worktrees.request(opened.session, null, 'fix/login', signal)
    // The branch appears after the request was checked, as when another checkout creates it meanwhile.
    await git(repo, 'branch', 'fix/login')

    sendPrompt(opened.agent, 'first')
    const taken = await watcher.until(failed)
    await opened.ctx.worktrees.request(opened.session, null, 'fix/login-2', signal)
    opened.ctx.worktrees.retry(opened.session, true)
    await opened.agent.whenIdle()

    expect(taken.failure).toMatchObject({ branch: 'fix/login', phase: 'prepare', exists: true, fetch: false })
    expect(stateOf(opened).created).toMatchObject({ branch: 'fix/login-2', from: null })
    expect(queued(opened.agent)).toEqual(['first'])
  })

  it('fetches a remote base branch before creating the worktree from the fetched commit', async () => {
    const { repo, fetched } = await behind()
    const opened = await opening(repo)
    const watcher = watch(opened.ctx, opened.session)
    await opened.ctx.worktrees.request(opened.session, 'refs/remotes/origin/main', null, signal)

    sendPrompt(opened.agent, 'first')
    const fetching = await watcher.until(state => state.creation?.phase === 'fetch')
    await opened.agent.whenIdle()

    expect(fetching.creation).toMatchObject({ from: 'refs/remotes/origin/main', fetch: true, held: true })
    expect(stateOf(opened).created).toMatchObject({ from: 'refs/remotes/origin/main', baseCommit: fetched })
  })

  it('keeps the message waiting after a failed fetch, and starts from the last fetched commit when asked to skip the fetch', async () => {
    const { repo } = await behind()
    const last = await git(repo, 'rev-parse', 'refs/remotes/origin/main')
    await git(repo, 'remote', 'set-url', 'origin', join(repo, 'missing.git'))
    const opened = await opening(repo)
    const watcher = watch(opened.ctx, opened.session)
    await opened.ctx.worktrees.request(opened.session, 'refs/remotes/origin/main', null, signal)

    sendPrompt(opened.agent, 'first')
    const unfetched = await watcher.until(failed)
    const retrying = watcher.next(state => state.creation !== null)
    opened.ctx.worktrees.retry(opened.session, false)
    const retried = await retrying
    await opened.agent.whenIdle()

    expect(unfetched.failure).toMatchObject({ phase: 'fetch', fetch: true, exists: false, from: 'refs/remotes/origin/main' })
    expect(retried.creation).toMatchObject({ phase: 'prepare', fetch: false })
    expect(stateOf(opened).created).toMatchObject({ baseCommit: last })
  })
})

describe('stopping the worktree service', () => {
  it('releases its Session state, its step listener, and its announcements', async () => {
    const repo = await project()
    const opened = await opening(repo)
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    let announcements = 0
    opened.ctx.on('worktree/session-changed', () => { announcements++ })
    const registered = opened.ctx.sessionProjections.summaryKeys().has('sessionWorktree')

    await opened.service.dispose()
    startTurn(opened.session, 1)
    const proposed = prompt('go')
    const decision = await proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [proposed] })

    expect(registered).toBe(true)
    expect(opened.ctx.sessionProjections.summaryKeys().has('sessionWorktree')).toBe(false)
    expect(decision).toEqual({ kind: 'enter', messages: [proposed] })
    expect(announcements).toBe(0)
    expect(await branches(repo)).toEqual(['main'])
  })

  it('waits for the cancelled creation before the service finishes unloading, and records no worktree', async () => {
    const repo = await project()
    const opened = await opening(repo)
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    const held = hold(opened.sandbox, 'check-ref-format')
    const operation = rejectionOf(proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [prompt('go')] }))
    await held.reached

    let unloaded = false
    const unloading = opened.service.dispose().then(() => { unloaded = true })
    await settle()
    const pending = unloaded
    held.release()
    const failure = await operation
    await unloading

    expect(pending).toBe(false)
    expect(failure).toMatchObject({ name: 'WorktreeError', code: 'WORKTREE_UNAVAILABLE', message: 'worktree service disposed' })
    expect(opened.created).toEqual([])
    expect(await branches(repo)).toEqual(['main'])
  })
})
