import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import WorktreeService, { WorktreeError } from '@deepseek-ai/dsh-experimental-worktree'
import type { SessionWorktreeState, WorktreeErrorCode } from '@deepseek-ai/dsh-experimental-worktree'
import type { SessionId } from '@deepseek-ai/dsh-session'
import WorktreeUiController from '../src/index.ts'
import type { WorktreeUiState } from '../src/index.ts'
import { commitAt, fixtures, git, queued, rejectionOf, sendPrompt, settle, startTurn } from './harness.ts'
import type { Bench } from './harness.ts'

const { cleanup, project, plain, open, reader } = fixtures()

afterEach(cleanup)

const signal = new AbortController().signal

const pending = (state: WorktreeUiState): boolean => state.checkout.state === 'pending'
const ready = (state: WorktreeUiState): boolean => state.checkout.state === 'ready'

/** Abbreviated commit object name Git prints for HEAD. */
const COMMIT: unknown = expect.stringMatching(/^[0-9a-f]{7,}$/)

/** Worktree facts of a Session that has not started, without a request, whose checkout can host a worktree. */
const EDITABLE = {
  editable: true, namePrefix: 'dsh-', request: null, created: null, creation: null, failure: null, missing: null, restoration: null,
  waiting: null, blocker: null,
}

/** What the worktree service reports for the composition's Session. */
function facts(opened: Bench): SessionWorktreeState {
  return opened.ctx.worktrees.sessionState(opened.session)
}

/** Whether the Agent runs maintenance, such as the wait of a message. */
function held(opened: Bench): boolean {
  try {
    void opened.agent.runMaintenance(() => Promise.resolve())
  } catch (_busy) {
    // The Agent refuses a second maintenance task while one runs.
    return true
  }
  return false
}

/** A failure the worktree service raises with `code`. */
function refusal(code: WorktreeErrorCode): WorktreeError {
  return new WorktreeError(`refused with ${code}`, code)
}

describe('worktreeUi worktree requests', () => {
  it('publishes worktree requests and withdrawals until the first turn starts', async () => {
    const opened = await open(await project())
    const follower = reader(opened)
    await follower.until(ready)

    await opened.ctx.worktreeUi.requestWorktree(opened.session, null, null, signal)
    const requested = await follower.next(() => true)
    await opened.ctx.worktreeUi.requestWorktree(opened.session, 'main', null, signal)
    const replaced = await follower.next(() => true)
    await opened.ctx.worktreeUi.cancelWorktree(opened.session, signal)
    const withdrawn = await follower.next(() => true)
    startTurn(opened.session, 1)
    const started = await follower.next(() => true)

    expect(requested.worktree).toEqual({ ...EDITABLE, request: { from: null, name: null } })
    expect(replaced.worktree).toEqual({ ...EDITABLE, request: { from: 'main', name: null } })
    expect(withdrawn.worktree).toEqual(EDITABLE)
    expect(started.worktree).toEqual({ ...EDITABLE, editable: false })
    expect(opened.records).toEqual([{ action: 'request', from: null }, { action: 'request', from: 'main' }, { action: 'cancel' }])
  })

  it('rejects an empty base branch without asking the worktree service', async () => {
    const opened = await open(await plain())
    const request = vi.spyOn(opened.ctx.worktrees, 'request')

    await expect(opened.ctx.worktreeUi.requestWorktree(opened.session, '', null, signal))
      .rejects.toMatchObject({ code: 'worktreeUi/invalid-branch', details: {} })
    expect(request).not.toHaveBeenCalled()
  })

  it('holds the first message for the requested worktree when it is sent before the request call returns, and streams the Session inside it', async () => {
    const repo = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)
    const maintenance = vi.spyOn(opened.agent, 'runMaintenance')

    const requested = opened.ctx.worktreeUi.requestWorktree(opened.session, 'refs/heads/main', null, signal)
    sendPrompt(opened.agent, 'first')
    await requested
    await opened.agent.whenIdle()
    const created = facts(opened).created
    if (created === null) throw new Error('the requested worktree was not recorded')
    // The inspection that the move into the worktree started ends after the creation does.
    const moved = await follower.until(state => state.directory === created.path && ready(state) && state.worktree.waiting === null)

    expect(maintenance).toHaveBeenCalledOnce()
    expect(created).toMatchObject({ from: 'refs/heads/main', repositoryRoot: repo })
    expect(moved.checkout).toEqual({ state: 'ready', checkout: { branch: created.branch, commit: COMMIT } })
    expect(moved.worktree).toMatchObject({ editable: false, request: { from: 'refs/heads/main', name: null }, created, creation: null, failure: null })
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(created.path)
    expect(opened.agent.wakes).toBe(1)
    expect(queued(opened.agent)).toEqual(['first'])
    expect(opened.records).toEqual([{ action: 'request', from: 'refs/heads/main' }])
  })
})

describe('worktreeUi calls of the worktree service', () => {
  it('passes each action on with the Session, or with its Agent for a restoration and for leaving', async () => {
    const opened = await open(await plain())
    const { worktrees, worktreeUi: ui } = opened.ctx
    const request = vi.spyOn(worktrees, 'request').mockResolvedValue(undefined)
    const cancel = vi.spyOn(worktrees, 'cancel').mockReturnValue(undefined)
    const stop = vi.spyOn(worktrees, 'stopCreation').mockReturnValue(undefined)
    const retry = vi.spyOn(worktrees, 'retry').mockReturnValue(undefined)
    const restore = vi.spyOn(worktrees, 'restoreMissing').mockResolvedValue(undefined)
    const leave = vi.spyOn(worktrees, 'continueInProject').mockResolvedValue(undefined)

    await ui.requestWorktree(opened.session, 'refs/heads/main', 'fix/login', signal)
    await ui.cancelWorktree(opened.session, signal)
    await ui.stopCreation(opened.session, signal)
    await ui.retryWorktree(opened.session, false, signal)
    await ui.restoreWorktree(opened.session, signal)
    await ui.continueInProject(opened.session, signal)

    // Ids stand for the Session and the Agent: a failed comparison of either would print a Cordis context.
    expect(request.mock.calls.map(([session, ...rest]) => [session.id, ...rest])).toEqual([[opened.session.id, 'refs/heads/main', 'fix/login', signal]])
    expect(cancel.mock.calls.map(([session]) => session.id)).toEqual([opened.session.id])
    expect(stop.mock.calls.map(([session]) => session.id)).toEqual([opened.session.id])
    expect(retry.mock.calls.map(([session, fetch]) => [session.id, fetch])).toEqual([[opened.session.id, false]])
    expect(restore.mock.calls.map(([agent, given]) => [agent.id, given])).toEqual([[opened.agent.id, signal]])
    expect(leave.mock.calls.map(([agent, given]) => [agent.id, given])).toEqual([[opened.agent.id, signal]])
  })

  it.each([
    ['WORKTREE_ALREADY_EXISTS', 'worktreeUi/branch-exists'],
    ['WORKTREE_NOT_A_CHECKOUT', 'worktreeUi/not-a-checkout'],
    ['WORKTREE_SESSION_STARTED', 'worktreeUi/session-started'],
    ['WORKTREE_SESSION_BUSY', 'worktreeUi/session-busy'],
    ['WORKTREE_NOT_WAITING', 'worktreeUi/not-waiting'],
    ['WORKTREE_NO_SESSION_WORKTREE', 'worktreeUi/no-worktree'],
    // With a base that is not empty, the branch name is the only argument of a request the service refuses as invalid.
    ['WORKTREE_INVALID_ARGUMENT', 'worktreeUi/invalid-name'],
  ] as const)('reports a request the worktree service refuses with %s as %s', async (code, remote) => {
    const opened = await open(await plain())
    const refused = refusal(code)
    vi.spyOn(opened.ctx.worktrees, 'request').mockRejectedValue(refused)

    await expect(opened.ctx.worktreeUi.requestWorktree(opened.session, 'refs/heads/main', 'fix/login', signal))
      .rejects.toMatchObject({ code: remote, message: refused.message, details: {}, cause: refused })
  })

  it('reports a refused withdrawal and a refused attempt with their codes, and passes on a failure that is not the worktree service\'s', async () => {
    const opened = await open(await plain())
    const { worktrees, worktreeUi: ui } = opened.ctx
    const foreign = new Error('sandbox unavailable')
    vi.spyOn(worktrees, 'cancel')
      .mockImplementationOnce(() => { throw refusal('WORKTREE_SESSION_STARTED') })
      .mockImplementationOnce(() => { throw foreign })
    vi.spyOn(worktrees, 'retry').mockImplementationOnce(() => { throw refusal('WORKTREE_NOT_WAITING') })

    await expect(ui.cancelWorktree(opened.session, signal)).rejects.toMatchObject({ code: 'worktreeUi/session-started', details: {} })
    expect(await rejectionOf(ui.cancelWorktree(opened.session, signal))).toBe(foreign)
    await expect(ui.retryWorktree(opened.session, true, signal)).rejects.toMatchObject({ code: 'worktreeUi/not-waiting', details: {} })
  })

  it('refuses to restore or leave the worktree of a Session that is not loaded', async () => {
    const cwd = await plain()
    const opened = await open(cwd)
    const { worktrees, worktreeUi: ui } = opened.ctx
    const stranger = await createLiveSession(opened.ctx, { id: brandString<SessionId>('worktree-ui-unloaded'), meta: { cwd } })
    const restore = vi.spyOn(worktrees, 'restoreMissing')
    const leave = vi.spyOn(worktrees, 'continueInProject')
    const unloaded = { code: 'worktreeUi/session-busy', message: 'The Session is not loaded', details: {} }

    await expect(ui.restoreWorktree(stranger, signal)).rejects.toMatchObject(unloaded)
    await expect(ui.continueInProject(stranger, signal)).rejects.toMatchObject(unloaded)
    expect(restore).not.toHaveBeenCalled()
    expect(leave).not.toHaveBeenCalled()
  })
})

describe('worktreeUi.restoreWorktree', () => {
  it.each([
    ['WORKTREE_NO_SESSION_WORKTREE', 'worktreeUi/no-worktree'],
    ['WORKTREE_SESSION_BUSY', 'worktreeUi/session-busy'],
  ] as const)('keeps the code of a restoration the worktree service refuses to start with %s', async (code, remote) => {
    const opened = await open(await plain())
    const refused = refusal(code)
    vi.spyOn(opened.ctx.worktrees, 'restoreMissing').mockRejectedValue(refused)

    await expect(opened.ctx.worktreeUi.restoreWorktree(opened.session, signal))
      .rejects.toMatchObject({ code: remote, message: refused.message, details: {}, cause: refused })
  })

  it.each([
    // The code a request routes on for a taken branch name must not reach a restoration's caller.
    ['another directory at the worktree\'s path', refusal('WORKTREE_ALREADY_EXISTS'), 'refused with WORKTREE_ALREADY_EXISTS'],
    ['an Error', new Error('sandbox unavailable'), 'sandbox unavailable'],
    ['another value', 'denied', 'denied'],
  ])('reports a restoration that fails with %s as a failed restoration', async (_label, failure, message) => {
    const opened = await open(await plain())
    vi.spyOn(opened.ctx.worktrees, 'restoreMissing').mockRejectedValue(failure)

    await expect(opened.ctx.worktreeUi.restoreWorktree(opened.session, signal))
      .rejects.toMatchObject({ code: 'worktreeUi/restore-failed', message, details: {}, cause: failure })
  })

  it('passes on the caller\'s reason when the caller aborts a running restoration', async () => {
    const opened = await open(await plain())
    const caller = new AbortController()
    const reason = new Error('closed')
    vi.spyOn(opened.ctx.worktrees, 'restoreMissing').mockImplementation(() => {
      caller.abort(reason)
      return Promise.reject(refusal('WORKTREE_COMMAND_FAILED'))
    })

    expect(await rejectionOf(opened.ctx.worktreeUi.restoreWorktree(opened.session, caller.signal))).toBe(reason)
  })
})

describe('worktreeUi.continueInProject', () => {
  it('reports a refusal to leave with its code, and passes on the working-directory service\'s failure', async () => {
    const opened = await open(await plain())
    const gone = Object.assign(new Error('The source checkout no longer exists'), { code: 'WORKING_DIRECTORY_NOT_FOUND' })
    vi.spyOn(opened.ctx.worktrees, 'continueInProject')
      .mockRejectedValueOnce(refusal('WORKTREE_NO_SESSION_WORKTREE'))
      .mockRejectedValueOnce(gone)

    await expect(opened.ctx.worktreeUi.continueInProject(opened.session, signal)).rejects.toMatchObject({ code: 'worktreeUi/no-worktree', details: {} })
    expect(await rejectionOf(opened.ctx.worktreeUi.continueInProject(opened.session, signal))).toBe(gone)
  })
})

describe('worktreeUi checkout changes outside the Session', () => {
  /** The branch the stream shows as checked out, or undefined before the checkout is inspected. */
  const shown = (state: WorktreeUiState): string | null | undefined =>
    state.checkout.state === 'ready' ? state.checkout.checkout.branch : undefined

  /** Check out a new branch `other` with one more commit, as a terminal outside the Session does; returns the commit it left. */
  async function switchOutside(repo: string): Promise<string> {
    const before = await git(repo, 'rev-parse', 'HEAD')
    await git(repo, 'checkout', '-b', 'other')
    await commitAt(repo, 'other.txt', '2026-11-30T00:00:00Z')
    return before
  }

  it('reads the checkout again on a revisit and gives followers the branch it finds', async () => {
    const repo = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    expect(shown(await follower.until(ready))).toBe('main')
    await switchOutside(repo)
    await settle()
    expect(follower.states.map(shown)).not.toContain('other')

    const revisited = await opened.ctx.worktreeUi.revisit(opened.session, signal)

    expect(revisited).toMatchObject({ directory: repo, checkout: { state: 'ready', checkout: { branch: 'other', commit: COMMIT } } })
    expect(shown(await follower.until(state => shown(state) === 'other'))).toBe('other')
  })

  it('answers a revisit with nothing and reads nothing while no reader follows the Session', async () => {
    const opened = await open(await project())

    await expect(opened.ctx.worktreeUi.revisit(opened.session, signal)).resolves.toBeNull()
    expect(opened.sandbox.calls).toEqual([])
  })

  it('keeps a base the user chose when the checkout changes afterwards', async () => {
    const repo = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)
    await opened.ctx.worktreeUi.requestWorktree(opened.session, 'refs/heads/main', null, signal)
    const before = await switchOutside(repo)

    await opened.ctx.worktreeUi.revisit(opened.session, signal)

    expect(facts(opened).request).toEqual({ from: 'refs/heads/main', name: null })
    sendPrompt(opened.agent, 'first')
    await opened.agent.whenIdle()
    expect(facts(opened).created).toMatchObject({ from: 'refs/heads/main', baseCommit: before })
    expect(opened.records).toEqual([{ action: 'request', from: 'refs/heads/main' }])
  })
})

describe('worktreeUi.worktreeBases', () => {
  it('answers the listing of the worktree service unchanged', async () => {
    const opened = await open(await plain())
    const listing = {
      current: null, defaults: [], local: [],
      remotes: [{ name: 'origin', repository: null, branches: [{ ref: 'refs/remotes/origin/topic', name: 'origin/topic' }] }],
    }
    const baseBranches = vi.spyOn(opened.ctx.worktrees, 'baseBranches').mockResolvedValue(listing)

    await expect(opened.ctx.worktreeUi.worktreeBases(opened.session, 'topic', signal)).resolves.toBe(listing)
    expect(baseBranches.mock.calls.map(([session, ...rest]) => [session.id, ...rest])).toEqual([[opened.session.id, 'topic', signal]])
  })

  it('reports a listing the worktree service refuses outside a checkout with its code', async () => {
    const opened = await open(await plain())
    const refused = refusal('WORKTREE_NOT_A_CHECKOUT')
    vi.spyOn(opened.ctx.worktrees, 'baseBranches').mockRejectedValue(refused)

    await expect(opened.ctx.worktreeUi.worktreeBases(opened.session, '', signal))
      .rejects.toMatchObject({ code: 'worktreeUi/not-a-checkout', details: {}, cause: refused })
  })

  it.each([
    ['an invalid argument, which only a request reads as an invalid branch name', refusal('WORKTREE_INVALID_ARGUMENT')],
    ['a failure of the worktree service without a code of its own', refusal('WORKTREE_OUTPUT_TOO_LARGE')],
    ['a failure that is not the worktree service\'s', new Error('sandbox unavailable')],
  ])('passes on %s', async (_label, failure) => {
    const opened = await open(await plain())
    vi.spyOn(opened.ctx.worktrees, 'baseBranches').mockRejectedValue(failure)

    expect(await rejectionOf(opened.ctx.worktreeUi.worktreeBases(opened.session, '', signal))).toBe(failure)
  })
})

describe('worktreeUi.worktreeCleanup', () => {
  it('forwards the worktree service\'s cleanup state', async () => {
    const opened = await open(await plain())

    const none = await opened.ctx.worktreeUi.worktreeCleanup(opened.session.id, null)
    const cleanupOf = vi.spyOn(opened.ctx.worktrees, 'cleanupOf').mockResolvedValue({ revision: 3, status: 'removed' })

    expect(none).toBeNull()
    expect(await opened.ctx.worktreeUi.worktreeCleanup(opened.session.id, 3)).toEqual({ revision: 3, status: 'removed' })
    expect(cleanupOf).toHaveBeenCalledWith(opened.session.id, 3)
  })
})

describe('worktreeUi caller cancellation', () => {
  it('checks the caller signal before every action', async () => {
    const opened = await open(await plain())
    const controller = new AbortController()
    controller.abort(new Error('closed'))
    const ui = opened.ctx.worktreeUi

    await expect(ui.revisit(opened.session, controller.signal)).rejects.toThrow('closed')
    await expect(ui.worktreeBases(opened.session, '', controller.signal)).rejects.toThrow('closed')
    await expect(ui.requestWorktree(opened.session, null, null, controller.signal)).rejects.toThrow('closed')
    await expect(ui.cancelWorktree(opened.session, controller.signal)).rejects.toThrow('closed')
    await expect(ui.stopCreation(opened.session, controller.signal)).rejects.toThrow('closed')
    await expect(ui.retryWorktree(opened.session, true, controller.signal)).rejects.toThrow('closed')
    await expect(ui.restoreWorktree(opened.session, controller.signal)).rejects.toThrow('closed')
    await expect(ui.continueInProject(opened.session, controller.signal)).rejects.toThrow('closed')
    expect(opened.records).toEqual([])
    expect(opened.sandbox.calls).toEqual([])
  })
})

describe('worktreeUi lifecycle', () => {
  it('ends its followers, removes its Remote and its inbox listener when stopped, and holds messages again after a restart', async () => {
    const opened = await open(await project())
    const follower = reader(opened)
    await follower.until(ready)
    await opened.ctx.worktreeUi.requestWorktree(opened.session, 'later', null, signal)
    const ending = expect(follower.until(() => false)).rejects.toThrow('worktree stream ended')
    const maintenance = vi.spyOn(opened.agent, 'runMaintenance')

    await opened.ui.dispose()
    await ending
    const absent = opened.ctx.get('worktreeUi') === undefined
    sendPrompt(opened.agent, 'unheld')
    const unheld = { maintenance: maintenance.mock.calls.length, wakes: opened.agent.wakes }
    await opened.ctx.plugin(WorktreeUiController)
    sendPrompt(opened.agent, 'held')
    await expect.poll(() => facts(opened).failure).not.toBeNull()

    expect(absent).toBe(true)
    expect(unheld).toEqual({ maintenance: 0, wakes: 1 })
    expect(opened.ctx.get('worktreeUi') === undefined).toBe(false)
    expect(maintenance).toHaveBeenCalledOnce()
    expect(facts(opened)).toMatchObject({ request: { from: 'later', name: null }, created: null, waiting: 'creation' })
    expect(opened.agent.wakes).toBe(1)
  })

  it('lets the waiting message go on when the Remote stops', async () => {
    const opened = await open(await project())
    await opened.ctx.worktreeUi.requestWorktree(opened.session, 'later', null, signal)
    sendPrompt(opened.agent, 'first')
    await expect.poll(() => facts(opened).failure).not.toBeNull()
    const waiting = { wakes: opened.agent.wakes, held: held(opened) }

    await opened.ui.dispose()
    await opened.agent.whenIdle()

    expect(waiting).toEqual({ wakes: 0, held: true })
    expect(opened.agent.wakes).toBe(1)
    expect(queued(opened.agent)).toEqual(['first'])
    expect(facts(opened)).toMatchObject({ request: { from: 'later', name: null }, created: null, failure: null, waiting: null })
  })

  it('waits for an inspection in flight when the Remote stops, then drops its result', async () => {
    const repo = await project()
    const opened = await open(repo)
    const gate: PromiseWithResolvers<void> = Promise.withResolvers()
    opened.sandbox.gate = () => gate.promise
    const follower = reader(opened)
    await follower.until(pending)
    await expect.poll(() => opened.sandbox.calls.length).toBe(1)
    const ending = expect(follower.next(() => true)).rejects.toThrow('worktree stream ended')
    let stopped = false

    const stopping = opened.ui.dispose().then(() => { stopped = true })
    await settle()
    const early = stopped
    gate.resolve()
    await stopping

    await ending
    expect(early).toBe(false)
    expect(follower.states).toEqual([{ directory: repo, checkout: { state: 'pending' }, worktree: EDITABLE }])
  })

  it('serves its Remote only while the worktree service is mounted', async () => {
    const repo = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    const served = await follower.until(ready)
    const ending = expect(follower.until(() => false)).rejects.toThrow('worktree stream ended')

    await opened.service.dispose()
    await ending
    await vi.waitFor(() => { expect(opened.ctx.get('worktreeUi')).toBeUndefined() })
    await opened.ctx.plugin(WorktreeService, {})
    await vi.waitFor(() => { expect(opened.ctx.get('worktreeUi') === undefined).toBe(false) })

    expect(served).toEqual({ directory: repo, checkout: { state: 'ready', checkout: { branch: 'main', commit: COMMIT } }, worktree: EDITABLE })
  })
})
