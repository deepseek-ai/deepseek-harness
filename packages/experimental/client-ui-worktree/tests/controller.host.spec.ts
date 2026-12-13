import { access, mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import WorktreeService, { WorktreeError } from '@deepseek-ai/dsh-experimental-worktree'
import type { SessionWorktree, SessionWorktreeState } from '@deepseek-ai/dsh-experimental-worktree'
import type { SessionId } from '@deepseek-ai/dsh-session'
import WorktreeUiController from '../src/index.ts'
import type { WorktreeUiState } from '../src/index.ts'
import {
  branches, commitAt, fixtures, git, hold, notice, prompt, recordWorktree, rejectionOf, repository, sendPrompt, startTurn,
} from './harness.ts'
import type { Bench } from './harness.ts'

const { cleanup, project, plain, open, reader } = fixtures()

afterEach(cleanup)

const signal = new AbortController().signal

const pending = (state: WorktreeUiState): boolean => state.checkout.state === 'pending'
const ready = (state: WorktreeUiState): boolean => state.checkout.state === 'ready'

/** Abbreviated commit object name Git prints for HEAD. */
const COMMIT: unknown = expect.stringMatching(/^[0-9a-f]{7,}$/)
/** Matches a generated branch name with the default prefix. */
const GENERATED_BRANCH: unknown = expect.stringMatching(/^dsh-[0-9a-f]{8}$/)
/** Matches the failure of an attempt whose base branch does not exist. */
const MISSING_BASE: unknown = expect.stringMatching(/^worktree command failed \(128\): fatal: /)

/** Matches the worktree service's refusal while the Session's Agent has other work. */
const AGENT_BUSY: unknown = expect.stringMatching(/^The Session is busy: agent ".+" /)
/** Matches a failure the worktree service raised. */
const SERVICE_FAILURE: unknown = expect.any(WorktreeError)

/** Text of a notice a plugin queues for the next step, as the approval service does after a policy change. */
const POLICY_NOTICE = 'The user changed the approval policy from "ask the user for approval" to "never ask the user for approval".'

/** Worktree facts of a Session that has not started, without a request, whose checkout can host a worktree. */
const EDITABLE = {
  editable: true, namePrefix: 'dsh-', request: null, created: null, creation: null, failure: null, missing: null, restoration: null,
  waiting: null, blocker: null,
}

/** The request a Session without a named branch or base records. */
const FROM_HEAD = { from: null, name: null }

/** Settle after every queued microtask, so a pending stream read would have received any published state. */
async function settle(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve))
}

/** Texts of the prompts queued for the Agent's next turn, in order. */
function queued(opened: Bench): string[] {
  return opened.agent.inbox.nextTurn.map(message => message.content.map(block => block.type === 'text' ? block.text : '').join(''))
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

/**
 * Request a worktree and send the first message, which waits until the worktree exists, as the Web Session Remote does.
 * @param opened - composition whose Session starts.
 * @returns the created worktree.
 */
async function startInWorktree(opened: Bench): Promise<SessionWorktree> {
  await opened.ctx.worktreeUi.requestWorktree(opened.session, null, null, signal)
  sendPrompt(opened.agent, 'first')
  await opened.agent.whenIdle()
  const created = facts(opened).created
  if (created === null) throw new Error('the requested worktree was not recorded')
  return created
}

/** Whether the stream shows the Session inside `worktree` with the checkout inspected and no message waiting. */
function inside(worktree: SessionWorktree): (state: WorktreeUiState) => boolean {
  return state => state.directory === worktree.path && ready(state) && state.worktree.waiting === null
}

/**
 * Hold the Agent with other maintenance until the returned release settles it.
 * @param opened - composition whose Agent is held.
 * @returns the release, which waits for the held task to end.
 */
function occupy(opened: Bench): () => Promise<void> {
  const other: PromiseWithResolvers<void> = Promise.withResolvers()
  const running = opened.agent.runMaintenance(() => other.promise)
  return async () => {
    other.resolve()
    await running
  }
}

/** A loaded Session without an Agent that is recorded to have started in `worktree`. */
async function unloaded(opened: Bench, worktree: SessionWorktree): Promise<Bench['session']> {
  const session = await createLiveSession(opened.ctx, { id: brandString<SessionId>('worktree-ui-unloaded'), meta: { cwd: worktree.path } })
  recordWorktree(session, worktree)
  return session
}

describe('worktreeUi worktree requests', () => {
  it('publishes worktree requests and withdrawals until the first turn starts', async () => {
    const { repo } = await project()
    const opened = await open(repo)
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

    expect(requested.worktree).toEqual({ ...EDITABLE, request: FROM_HEAD })
    expect(replaced.worktree).toEqual({ ...EDITABLE, request: { from: 'main', name: null } })
    expect(withdrawn.worktree).toEqual(EDITABLE)
    expect(started.worktree).toEqual({ ...EDITABLE, editable: false })
    expect(opened.records).toEqual([{ action: 'request', from: null }, { action: 'request', from: 'main' }, { action: 'cancel' }])
  })

  it('withdraws only an open request', async () => {
    const { repo } = await project()
    const opened = await open(repo)

    await opened.ctx.worktreeUi.cancelWorktree(opened.session, signal)
    await opened.ctx.worktreeUi.requestWorktree(opened.session, 'main', null, signal)
    await opened.ctx.worktreeUi.cancelWorktree(opened.session, signal)
    await opened.ctx.worktreeUi.cancelWorktree(opened.session, signal)

    expect(opened.records).toEqual([{ action: 'request', from: 'main' }, { action: 'cancel' }])
  })

  it('refuses worktree changes after the first turn starts', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    await opened.ctx.worktreeUi.requestWorktree(opened.session, null, null, signal)
    startTurn(opened.session, 1)

    await expect(opened.ctx.worktreeUi.requestWorktree(opened.session, 'main', null, signal))
      .rejects.toMatchObject({ code: 'worktreeUi/session-started', details: {}, cause: SERVICE_FAILURE })
    await expect(opened.ctx.worktreeUi.cancelWorktree(opened.session, signal)).rejects.toMatchObject({ code: 'worktreeUi/session-started' })
    expect(opened.records).toEqual([{ action: 'request', from: null }])
  })

  it('refuses to change or withdraw the request while the worktree is being created, so the creation is recorded', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    await opened.ctx.worktreeUi.requestWorktree(opened.session, null, null, signal)
    const naming = hold(opened.sandbox, 'check-ref-format')

    sendPrompt(opened.agent, 'first')
    await naming.reached
    await expect(opened.ctx.worktreeUi.cancelWorktree(opened.session, signal)).rejects.toMatchObject({ code: 'worktreeUi/session-busy' })
    await expect(opened.ctx.worktreeUi.requestWorktree(opened.session, 'main', null, signal))
      .rejects.toMatchObject({ code: 'worktreeUi/session-busy' })
    naming.release()
    await opened.agent.whenIdle()

    expect(facts(opened).created).toMatchObject({ from: null, repositoryRoot: repo })
    expect(opened.records).toEqual([{ action: 'request', from: null }])
  })

  it('rejects an empty base branch', async () => {
    const { repo } = await project()
    const opened = await open(repo)

    await expect(opened.ctx.worktreeUi.requestWorktree(opened.session, '', null, signal))
      .rejects.toMatchObject({ code: 'worktreeUi/invalid-branch', details: {} })
    expect(opened.records).toEqual([])
  })

  it('records a request that names its branch, and refuses an invalid or taken name without recording it', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    await git(repo, 'branch', 'taken')

    await expect(opened.ctx.worktreeUi.requestWorktree(opened.session, 'refs/heads/main', 'fix/', signal))
      .rejects.toMatchObject({ code: 'worktreeUi/invalid-name' })
    await expect(opened.ctx.worktreeUi.requestWorktree(opened.session, 'refs/heads/main', 'taken', signal))
      .rejects.toMatchObject({ code: 'worktreeUi/branch-exists' })
    expect(opened.records).toEqual([])
    await opened.ctx.worktreeUi.requestWorktree(opened.session, 'refs/heads/main', 'fix/login', signal)

    expect(opened.records).toEqual([{ action: 'request', from: 'refs/heads/main', name: 'fix/login' }])
    expect(facts(opened).request).toEqual({ from: 'refs/heads/main', name: 'fix/login' })
  })

  it('refuses a named request outside a checkout', async () => {
    const opened = await open(await plain())

    await expect(opened.ctx.worktreeUi.requestWorktree(opened.session, null, 'fix/login', signal))
      .rejects.toMatchObject({ code: 'worktreeUi/not-a-checkout' })
    expect(opened.records).toEqual([])
  })
})

describe('worktreeUi worktree creation while a message waits', () => {
  it('creates the requested worktree as Agent maintenance while the first message waits in the inbox, showing each step, then starts its turn', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)
    await opened.ctx.worktreeUi.requestWorktree(opened.session, null, null, signal)
    const naming = hold(opened.sandbox, 'check-ref-format')
    const checkingOut = hold(opened.sandbox, 'reset')

    sendPrompt(opened.agent, 'first')
    const prepare = await follower.until(state => state.worktree.creation?.phase === 'prepare')
    const before = { held: held(opened), queued: queued(opened), wakes: opened.agent.wakes }
    naming.release()
    const checkout = await follower.until(state => state.worktree.creation?.phase === 'checkout')
    checkingOut.release()
    await opened.agent.whenIdle()
    const created = facts(opened).created
    if (created === null) throw new Error('the requested worktree was not recorded')
    const moved = await follower.until(inside(created))

    const running = { branch: created.branch, from: null, fetch: false, held: true }
    const waiting = { ...EDITABLE, request: FROM_HEAD, waiting: 'creation' }
    expect(before).toEqual({ held: true, queued: ['first'], wakes: 0 })
    expect(prepare.worktree).toEqual({ ...waiting, creation: { ...running, phase: 'prepare' } })
    expect(checkout.worktree).toEqual({ ...waiting, creation: { ...running, phase: 'checkout' } })
    expect(moved.checkout).toEqual({ state: 'ready', checkout: { branch: created.branch, commit: COMMIT } })
    expect(moved.worktree).toMatchObject({ editable: false, request: FROM_HEAD, created, creation: null, failure: null, missing: null })
    expect(created).toEqual({
      path: join(repo, '.agents', 'worktrees', created.branch),
      branch: GENERATED_BRANCH,
      from: null,
      baseCommit: await git(repo, 'rev-parse', 'HEAD'),
      repositoryRoot: repo,
    })
    expect(opened.agent.wakes).toBe(1)
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(created.path)
    expect(opened.agent.inbox.nextStep).toEqual([notice(created.path)])
    expect(queued(opened)).toEqual(['first'])
    expect(opened.records).toEqual([{ action: 'request', from: null }])
  })

  it('starts no wait for a notice queued for the next step, and creates the worktree when the first message arrives', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    await opened.ctx.worktreeUi.requestWorktree(opened.session, null, null, signal)
    const maintenance = vi.spyOn(opened.agent, 'runMaintenance')
    const policy = prompt(POLICY_NOTICE)

    opened.agent.inject(policy)
    const afterNotice = maintenance.mock.calls.length
    sendPrompt(opened.agent, 'first')
    await opened.agent.whenIdle()

    const created = facts(opened).created
    expect(afterNotice).toBe(0)
    expect(maintenance).toHaveBeenCalledTimes(1)
    expect(created?.repositoryRoot).toBe(repo)
    expect(opened.agent.wakes).toBe(1)
    expect(opened.agent.inbox.nextStep).toEqual([policy, notice(created?.path ?? '')])
  })

  it('keeps the message waiting with the failure the stream shows, and tries again with a new branch when asked', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)
    await opened.ctx.worktreeUi.requestWorktree(opened.session, 'later', null, signal)

    sendPrompt(opened.agent, 'first')
    const failed = await follower.until(state => state.worktree.failure !== null && state.worktree.creation === null)
    const wakes = opened.agent.wakes
    await git(repo, 'branch', 'later')
    await opened.ctx.worktreeUi.retryWorktree(opened.session, true, signal)
    const retrying = await follower.next(state => state.worktree.creation !== null)
    await opened.agent.whenIdle()

    expect(failed.worktree).toEqual({
      ...EDITABLE, request: { from: 'later', name: null }, waiting: 'creation',
      failure: { branch: GENERATED_BRANCH, from: 'later', fetch: false, phase: 'prepare', message: MISSING_BASE, exists: false },
    })
    expect(wakes).toBe(0)
    expect(retrying.worktree.failure).toBeNull()
    const created = facts(opened).created
    expect(created).toMatchObject({ from: 'later', baseCommit: await git(repo, 'rev-parse', 'later') })
    expect(created?.branch).not.toBe(failed.worktree.failure?.branch)
    expect(opened.agent.wakes).toBe(1)
    expect(queued(opened)).toEqual(['first'])
  })

  it('lets the waiting message go on in the current checkout once the request is withdrawn', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)
    await opened.ctx.worktreeUi.requestWorktree(opened.session, 'later', null, signal)
    sendPrompt(opened.agent, 'first')
    await follower.until(state => state.worktree.failure !== null)

    await opened.ctx.worktreeUi.requestWorktree(opened.session, 'gone', null, signal)
    const changed = await follower.next(state => state.worktree.request?.from === 'gone')
    const withdrawal = follower.next(state => state.worktree.request === null && state.worktree.waiting === null)
    await opened.ctx.worktreeUi.cancelWorktree(opened.session, signal)
    await opened.agent.whenIdle()
    const withdrawn = await withdrawal

    expect(changed.worktree).toEqual({ ...EDITABLE, request: { from: 'gone', name: null }, waiting: 'creation' })
    expect(withdrawn.worktree).toEqual(EDITABLE)
    expect(opened.agent.wakes).toBe(1)
    expect(queued(opened)).toEqual(['first'])
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(repo)
    expect(opened.records).toEqual([{ action: 'request', from: 'later' }, { action: 'request', from: 'gone' }, { action: 'cancel' }])
  })

  it('stops the running attempt, and the message keeps waiting with the request open until another attempt', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)
    await opened.ctx.worktreeUi.requestWorktree(opened.session, null, null, signal)
    await opened.ctx.worktreeUi.stopCreation(opened.session, signal)
    const naming = hold(opened.sandbox, 'check-ref-format')

    sendPrompt(opened.agent, 'first')
    await naming.reached
    const stopping = follower.next(state => state.worktree.waiting === 'creation' && state.worktree.creation === null)
    await opened.ctx.worktreeUi.stopCreation(opened.session, signal)
    naming.release()
    const stopped = await stopping
    const before = { wakes: opened.agent.wakes, records: [...opened.records], cwd: opened.ctx.workingDirectory.get(opened.session) }
    await opened.ctx.worktreeUi.retryWorktree(opened.session, true, signal)
    await opened.agent.whenIdle()

    expect(stopped.worktree).toEqual({ ...EDITABLE, request: FROM_HEAD, waiting: 'creation' })
    expect(before).toEqual({ wakes: 0, records: [{ action: 'request', from: null }], cwd: repo })
    expect(facts(opened).created).toMatchObject({ from: null, repositoryRoot: repo })
    expect(opened.agent.wakes).toBe(1)
  })

  it('skips fetching the remote base branch for another attempt when asked, which then starts from the commit last fetched', async () => {
    const root = await plain()
    const upstream = await repository(root, 'upstream')
    const repo = join(root, 'clone')
    await git(root, 'clone', '--quiet', upstream, repo)
    await commitAt(upstream, 'remote.txt', '2026-02-01T00:00:00Z')
    const last = await git(repo, 'rev-parse', 'refs/remotes/origin/main')
    await git(repo, 'remote', 'set-url', 'origin', join(repo, 'missing.git'))
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)
    await opened.ctx.worktreeUi.requestWorktree(opened.session, 'refs/remotes/origin/main', null, signal)

    sendPrompt(opened.agent, 'first')
    const failed = await follower.until(state => state.worktree.failure !== null && state.worktree.creation === null)
    await opened.ctx.worktreeUi.retryWorktree(opened.session, false, signal)
    const retrying = await follower.next(state => state.worktree.creation !== null)
    await opened.agent.whenIdle()

    expect(failed.worktree.failure).toMatchObject({ phase: 'fetch', fetch: true, exists: false, from: 'refs/remotes/origin/main' })
    expect(retrying.worktree.creation).toMatchObject({ phase: 'prepare', fetch: false })
    expect(facts(opened).created).toMatchObject({ from: 'refs/remotes/origin/main', baseCommit: last })
  })

  it('refuses another attempt while no message waits or an attempt runs', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    await expect(opened.ctx.worktreeUi.retryWorktree(opened.session, true, signal))
      .rejects.toMatchObject({ code: 'worktreeUi/not-waiting', details: {} })
    await opened.ctx.worktreeUi.requestWorktree(opened.session, null, null, signal)
    const naming = hold(opened.sandbox, 'check-ref-format')

    sendPrompt(opened.agent, 'first')
    await naming.reached
    await expect(opened.ctx.worktreeUi.retryWorktree(opened.session, true, signal)).rejects.toMatchObject({ code: 'worktreeUi/not-waiting' })
    naming.release()
    await opened.agent.whenIdle()

    expect(facts(opened).created).not.toBeNull()
    expect(opened.agent.wakes).toBe(1)
  })
})

describe('worktreeUi removed worktrees', () => {
  it('shows a removed worktree whose branch remains, and holds the next message until the branch is checked out again', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)
    const created = await startInWorktree(opened)
    const tip = await commitAt(created.path, 'later.txt', '2026-05-01T00:00:00Z')
    await follower.until(inside(created))
    await rm(created.path, { recursive: true, force: true })

    sendPrompt(opened.agent, 'next')
    const missing = await follower.until(state => state.worktree.waiting === 'restoration')
    const wakes = opened.agent.wakes
    const pruning = hold(opened.sandbox, 'list')
    const resetting = hold(opened.sandbox, 'reset')
    const restoring = opened.ctx.worktreeUi.restoreWorktree(opened.session, signal)
    await pruning.reached
    const preparing = await follower.until(state => state.worktree.restoration?.phase === 'prepare')
    pruning.release()
    await resetting.reached
    const checkingOut = await follower.until(state => state.worktree.restoration?.phase === 'checkout')
    const restoration = follower.next(state => state.worktree.missing === null && state.worktree.waiting === null)
    resetting.release()
    await restoring
    await opened.agent.whenIdle()
    const restored = await restoration

    const started = { editable: false, request: FROM_HEAD, created, creation: null, failure: null }
    expect(missing.worktree).toMatchObject({ ...started, missing: { branchExists: true }, restoration: null, waiting: 'restoration' })
    expect(wakes).toBe(1)
    expect(preparing.worktree).toMatchObject({ missing: { branchExists: true }, restoration: { phase: 'prepare' }, waiting: 'restoration' })
    expect(checkingOut.worktree.restoration).toEqual({ phase: 'checkout' })
    expect(restored).toMatchObject({ directory: created.path, worktree: { ...started, missing: null, restoration: null, waiting: null } })
    expect(await git(created.path, 'rev-parse', 'HEAD')).toBe(tip)
    expect(await readFile(`${created.path}/later.txt`, 'utf8')).toBe('later.txt\n')
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(created.path)
    expect(opened.agent.wakes).toBe(2)
    expect(queued(opened)).toEqual(['first', 'next'])
  })

  it('checks a removed worktree out again as Agent maintenance while no message waits', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    const maintenance = vi.spyOn(opened.agent, 'runMaintenance')

    await opened.ctx.worktreeUi.restoreWorktree(opened.session, signal)

    expect(maintenance).toHaveBeenCalledOnce()
    expect(await git(created.path, 'symbolic-ref', '--short', 'HEAD')).toBe(created.branch)
    expect(facts(opened)).toMatchObject({ created, missing: null, restoration: null, waiting: null })
    expect(opened.agent.wakes).toBe(1)
  })

  it('leaves a worktree whose directory exists unchanged', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const created = await startInWorktree(opened)
    const commands = opened.sandbox.calls.length

    await opened.ctx.worktreeUi.restoreWorktree(opened.session, signal)

    expect(opened.sandbox.calls.slice(commands).every(call => !call.argv.includes('add'))).toBe(true)
    expect(await git(created.path, 'symbolic-ref', '--short', 'HEAD')).toBe(created.branch)
  })

  it.each([
    ['an Error', new Error('sandbox unavailable'), 'sandbox unavailable'],
    ['another value', 'denied', 'denied'],
  ])('reports a restoration that fails with %s', async (_label, failure, message) => {
    const { repo } = await project()
    const opened = await open(repo)
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    opened.sandbox.failure = failure

    await expect(opened.ctx.worktreeUi.restoreWorktree(opened.session, signal))
      .rejects.toMatchObject({ code: 'worktreeUi/restore-failed', message, details: {}, cause: failure })
    await expect(access(created.path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reports a restoration that finds another directory at the worktree\'s path as a failed restoration', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    await mkdir(created.path)

    const refusal = await rejectionOf(opened.ctx.worktreeUi.restoreWorktree(opened.session, signal))

    // The code a request routes on for a taken branch name must not reach a restoration's caller.
    expect(refusal).toMatchObject({
      code: 'worktreeUi/restore-failed', message: `worktree path already exists: ${created.path}`, details: {}, cause: SERVICE_FAILURE,
    })
    expect(refusal).toHaveProperty('cause.code', 'WORKTREE_ALREADY_EXISTS')
  })

  it('stops a restoration when the caller aborts', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    const pruning = hold(opened.sandbox, 'list')
    const caller = new AbortController()
    const reason = new Error('closed')

    const restoring = rejectionOf(opened.ctx.worktreeUi.restoreWorktree(opened.session, caller.signal))
    await pruning.reached
    caller.abort(reason)
    pruning.release()

    expect(await restoring).toBe(reason)
    await expect(access(created.path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses to restore without a created worktree, while the Session is not loaded, or while its Agent has other work', async () => {
    const { repo } = await project()
    const opened = await open(repo)

    await expect(opened.ctx.worktreeUi.restoreWorktree(opened.session, signal))
      .rejects.toMatchObject({ code: 'worktreeUi/no-worktree', details: {} })
    const created = await startInWorktree(opened)
    const stranger = await unloaded(opened, created)
    await rm(created.path, { recursive: true, force: true })
    const release = occupy(opened)
    await expect(opened.ctx.worktreeUi.restoreWorktree(stranger, signal))
      .rejects.toMatchObject({ code: 'worktreeUi/session-busy', message: 'The Session is not loaded' })
    await expect(opened.ctx.worktreeUi.restoreWorktree(opened.session, signal))
      .rejects.toMatchObject({ code: 'worktreeUi/session-busy', message: AGENT_BUSY })
    await release()

    await expect(access(created.path)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('worktreeUi leaving a worktree', () => {
  it('moves the Session from its removed worktree to the source checkout inside the wait of the message that waits for it', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)
    const created = await startInWorktree(opened)
    // The first step would have claimed the first message and the notice of entering the worktree.
    opened.agent.inbox.clear()
    await follower.until(inside(created))
    await rm(created.path, { recursive: true, force: true })
    const maintenance = vi.spyOn(opened.agent, 'runMaintenance')
    sendPrompt(opened.agent, 'next')
    await follower.until(state => state.worktree.waiting === 'restoration')

    const leaving = follower.next(state => state.directory === repo && state.worktree.waiting === null)
    await opened.ctx.worktreeUi.continueInProject(opened.session, signal)
    await opened.agent.whenIdle()
    const moved = await leaving

    expect(maintenance).toHaveBeenCalledOnce()
    expect(opened.agent.wakes).toBe(2)
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(repo)
    expect(opened.agent.inbox.nextStep).toEqual([notice(repo)])
    expect(queued(opened)).toEqual(['next'])
    expect(moved.worktree).toMatchObject({ editable: false, request: FROM_HEAD, created, missing: null, restoration: null })
    expect(await branches(repo)).toEqual([created.branch, 'main'])
  })

  it('moves the Session to the source checkout as Agent maintenance while no message waits', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    await startInWorktree(opened)
    const maintenance = vi.spyOn(opened.agent, 'runMaintenance')

    await opened.ctx.worktreeUi.continueInProject(opened.session, signal)

    expect(maintenance).toHaveBeenCalledOnce()
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(repo)
  })

  it('passes on the working-directory service\'s failure when the source checkout no longer exists', async () => {
    const { root, repo } = await project()
    const opened = await open(repo)
    recordWorktree(opened.session, { path: repo, branch: 'dsh-0a1b2c3d', from: null, baseCommit: 'c'.repeat(40), repositoryRoot: join(root, 'gone') })

    const failure = await rejectionOf(opened.ctx.worktreeUi.continueInProject(opened.session, signal))

    expect(failure).toMatchObject({ name: 'WorkingDirectoryError', code: 'WORKING_DIRECTORY_NOT_FOUND' })
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(repo)
  })

  it('refuses to leave without a created worktree, while the Session is not loaded, or while its Agent has other work', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    await expect(opened.ctx.worktreeUi.continueInProject(opened.session, signal)).rejects.toMatchObject({ code: 'worktreeUi/no-worktree' })
    const created = await startInWorktree(opened)
    const stranger = await unloaded(opened, created)
    const release = occupy(opened)

    await expect(opened.ctx.worktreeUi.continueInProject(stranger, signal))
      .rejects.toMatchObject({ code: 'worktreeUi/session-busy', message: 'The Session is not loaded', details: {} })
    await expect(opened.ctx.worktreeUi.continueInProject(opened.session, signal))
      .rejects.toMatchObject({ code: 'worktreeUi/session-busy', message: AGENT_BUSY })
    await release()

    expect(opened.ctx.workingDirectory.get(stranger)).toBe(created.path)
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(created.path)
  })
})

describe('worktreeUi checkout changes outside the Session', () => {
  /** The branch the stream shows as checked out, or undefined before the checkout is inspected. */
  const shown = (state: WorktreeUiState): string | null | undefined =>
    state.checkout.state === 'ready' ? state.checkout.checkout.branch : undefined

  /** Check out a new branch `other` with one more commit, as a terminal outside the Session does. */
  async function switchOutside(repo: string): Promise<{ before: string; after: string }> {
    const before = await git(repo, 'rev-parse', 'HEAD')
    await git(repo, 'checkout', '-b', 'other')
    return { before, after: await commitAt(repo, 'other.txt', '2026-11-30T00:00:00Z') }
  }

  it('reads the checkout again on a revisit and gives followers the branch it finds', async () => {
    const { repo } = await project()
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
    const { repo } = await project()
    const opened = await open(repo)

    await expect(opened.ctx.worktreeUi.revisit(opened.session, signal)).resolves.toBeNull()
    expect(opened.sandbox.calls).toEqual([])
  })

  it('requests the branch the checkout has when the option is checked, although the stream still shows the earlier one', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)
    const { before, after } = await switchOutside(repo)
    expect(shown(follower.states.at(-1)!)).toBe('main')

    await opened.ctx.worktreeUi.requestFromCheckout(opened.session, signal)

    expect(opened.records).toEqual([{ action: 'request', from: 'refs/heads/other' }])
    expect(shown(await follower.until(state => shown(state) === 'other'))).toBe('other')
    sendPrompt(opened.agent, 'first')
    await opened.agent.whenIdle()
    const created = facts(opened).created
    expect(created).toMatchObject({ from: 'refs/heads/other', baseCommit: after })
    expect(await git(created!.path, 'rev-parse', 'HEAD')).toBe(after)
    expect(after).not.toBe(before)
  })

  it('requests HEAD while the checkout has no branch checked out', async () => {
    const { repo } = await project()
    await git(repo, 'checkout', '--detach')
    const opened = await open(repo)

    await opened.ctx.worktreeUi.requestFromCheckout(opened.session, signal)

    expect(opened.records).toEqual([{ action: 'request', from: null }])
  })

  it('keeps a base the user chose when the checkout changes afterwards', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)
    await opened.ctx.worktreeUi.requestWorktree(opened.session, 'refs/heads/main', null, signal)
    const { before } = await switchOutside(repo)

    await opened.ctx.worktreeUi.revisit(opened.session, signal)

    expect(facts(opened).request).toEqual({ from: 'refs/heads/main', name: null })
    sendPrompt(opened.agent, 'first')
    await opened.agent.whenIdle()
    expect(facts(opened).created).toMatchObject({ from: 'refs/heads/main', baseCommit: before })
    expect(opened.records).toEqual([{ action: 'request', from: 'refs/heads/main' }])
  })

  it('refuses the request outside a checkout and after the first turn started, recording nothing', async () => {
    const outside = await open(await plain())
    const { repo } = await project()
    const started = await open(repo)
    startTurn(started.session, 1)

    await expect(outside.ctx.worktreeUi.requestFromCheckout(outside.session, signal))
      .rejects.toMatchObject({ code: 'worktreeUi/not-a-checkout', details: {} })
    await expect(started.ctx.worktreeUi.requestFromCheckout(started.session, signal))
      .rejects.toMatchObject({ code: 'worktreeUi/session-started', cause: SERVICE_FAILURE })
    expect(outside.records).toEqual([])
    expect(started.records).toEqual([])
  })
})

describe('worktreeUi.worktreeBases', () => {
  /** A remote-tracking branch of `origin`, so the remote has a group to name. */
  async function tracked(repo: string): Promise<void> {
    await git(repo, 'update-ref', 'refs/remotes/origin/topic', 'HEAD')
  }

  const TOPIC = { ref: 'refs/remotes/origin/topic', name: 'origin/topic' }

  it('lists the bases of a new worktree: the checked-out branch, remote defaults, local branches, and each remote with its repository', async () => {
    const { repo } = await project()
    await git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    await git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    await git(repo, 'remote', 'add', 'fork', '/srv/fork.git')
    await commitAt(repo, 'main.txt', '2026-03-01T00:00:00Z')
    await git(repo, 'checkout', '-b', 'older')
    await commitAt(repo, 'older.txt', '2026-01-01T00:00:00Z')
    await tracked(repo)
    await git(repo, 'update-ref', 'refs/remotes/fork/idea', 'HEAD')
    await git(repo, 'checkout', '-b', 'newer', 'main')
    await commitAt(repo, 'newer.txt', '2026-02-01T00:00:00Z')
    const opened = await open(repo, { maxBaseBranches: 1 })
    const idea = { name: 'fork', repository: '/srv/fork.git', branches: [{ ref: 'refs/remotes/fork/idea', name: 'fork/idea' }] }

    await expect(opened.ctx.worktreeUi.worktreeBases(opened.session, '', signal)).resolves.toEqual({
      current: { ref: 'refs/heads/newer', name: 'newer' },
      defaults: [{ ref: 'refs/remotes/origin/main', name: 'origin/main', remote: 'origin' }],
      local: [{ ref: 'refs/heads/main', name: 'main' }],
      remotes: [{ name: 'origin', repository: 'octo/demo', branches: [TOPIC] }, idea],
    })
    await expect(opened.ctx.worktreeUi.worktreeBases(opened.session, 'IDEA', signal)).resolves.toEqual({
      current: null, defaults: [], local: [], remotes: [idea],
    })
  })

  it.each([
    ['a user name and token', 'https://oauth2:glpat-secret@gitlab.internal.test/group/repo.git', 'group/repo'],
    ['a token as the user name', 'https://ghp_secret@git.internal.test/acme/demo.git', 'acme/demo'],
    ['an `@` in the password', 'https://user:p@ss@git.internal.test:8443/repo', 'repo'],
    ['an SSH user', 'ssh://git@git.internal.test:2222/acme/demo.git', 'acme/demo'],
    ['an `@` only in the path', 'https://git.internal.test/users/@me/repo.git', 'users/@me/repo'],
    ['the scp-like form', 'git@git.internal.test:acme/demo.git', 'acme/demo'],
    ['a trailing slash after `.git`', 'https://git.internal.test/acme/demo.git/', 'acme/demo'],
  ])('names the repository of a network URL with %s by its path, so no user information reaches the browser', async (_label, url, shown) => {
    const { repo } = await project()
    await git(repo, 'remote', 'set-url', 'origin', url)
    await tracked(repo)
    const opened = await open(repo)

    const bases = await opened.ctx.worktreeUi.worktreeBases(opened.session, '', signal)

    expect(bases.remotes).toEqual([{ name: 'origin', repository: shown, branches: [TOPIC] }])
    expect(JSON.stringify(bases)).not.toContain('internal.test')
  })

  it.each([
    ['a local path', '/srv/demo.git'],
    ['a Windows drive path', 'C:/repos/demo.git'],
    ['a file URL', 'file:///srv/demo.git'],
  ])('names the repository of %s as Git configures it', async (_label, url) => {
    const { repo } = await project()
    await git(repo, 'remote', 'set-url', 'origin', url)
    await tracked(repo)
    const opened = await open(repo)

    await expect(opened.ctx.worktreeUi.worktreeBases(opened.session, '', signal))
      .resolves.toMatchObject({ remotes: [{ name: 'origin', repository: url, branches: [TOPIC] }] })
  })

  it.each([
    ['no path', ''],
    ['only a slash', '/'],
  ])('names the repository of a network URL with %s by the URL without its user information', async (_label, path) => {
    const { repo } = await project()
    await git(repo, 'remote', 'set-url', 'origin', `https://alice:glpat-secret@git.internal.test${path}`)
    await tracked(repo)
    const opened = await open(repo)

    const bases = await opened.ctx.worktreeUi.worktreeBases(opened.session, '', signal)

    expect(bases.remotes).toEqual([{ name: 'origin', repository: `https://git.internal.test${path}`, branches: [TOPIC] }])
    expect(JSON.stringify(bases)).not.toMatch(/alice|glpat-secret/)
  })

  it('names no repository for a remote without a URL', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    vi.spyOn(opened.ctx.worktrees, 'baseBranches')
      .mockResolvedValue({ current: null, defaults: [], local: [], remotes: [{ name: 'origin', urls: [], branches: [TOPIC] }] })

    await expect(opened.ctx.worktreeUi.worktreeBases(opened.session, '', signal))
      .resolves.toEqual({ current: null, defaults: [], local: [], remotes: [{ name: 'origin', repository: null, branches: [TOPIC] }] })
  })

  it('refuses to list worktree bases outside a checkout', async () => {
    const opened = await open(await plain())

    await expect(opened.ctx.worktreeUi.worktreeBases(opened.session, '', signal))
      .rejects.toMatchObject({ code: 'worktreeUi/not-a-checkout', details: {} })
  })

  it('passes on the worktree service\'s own failure when the listed refs exceed its limit', async () => {
    const { repo } = await project()
    const opened = await open(repo, { maxBaseListBytes: 1 })

    const failure = await rejectionOf(opened.ctx.worktreeUi.worktreeBases(opened.session, '', signal))

    expect(failure).toBeInstanceOf(WorktreeError)
    expect(failure).toMatchObject({ code: 'WORKTREE_OUTPUT_TOO_LARGE' })
  })

  it('passes on a failure that is not the worktree service\'s', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const failure = new Error('sandbox unavailable')
    opened.sandbox.failure = failure

    expect(await rejectionOf(opened.ctx.worktreeUi.worktreeBases(opened.session, '', signal))).toBe(failure)
  })
})

describe('worktreeUi.worktreeCleanup', () => {
  it('forwards the worktree service\'s cleanup state', async () => {
    const { repo } = await project()
    const opened = await open(repo)

    const none = await opened.ctx.worktreeUi.worktreeCleanup(opened.session.id, null)
    const cleanupOf = vi.spyOn(opened.ctx.worktrees, 'cleanupOf').mockResolvedValue({ revision: 3, status: 'removed' })

    expect(none).toBeNull()
    expect(await opened.ctx.worktreeUi.worktreeCleanup(opened.session.id, 3)).toEqual({ revision: 3, status: 'removed' })
    expect(cleanupOf).toHaveBeenCalledWith(opened.session.id, 3)
  })
})

describe('worktreeUi caller cancellation', () => {
  it('checks the caller signal before every action', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const controller = new AbortController()
    controller.abort(new Error('closed'))
    const ui = opened.ctx.worktreeUi

    await expect(ui.revisit(opened.session, controller.signal)).rejects.toThrow('closed')
    await expect(ui.worktreeBases(opened.session, '', controller.signal)).rejects.toThrow('closed')
    await expect(ui.requestWorktree(opened.session, null, null, controller.signal)).rejects.toThrow('closed')
    await expect(ui.requestFromCheckout(opened.session, controller.signal)).rejects.toThrow('closed')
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
    const { repo } = await project()
    const opened = await open(repo)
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
    await vi.waitFor(() => { expect(facts(opened).failure).not.toBeNull() })

    expect(absent).toBe(true)
    expect(unheld).toEqual({ maintenance: 0, wakes: 1 })
    expect(opened.ctx.get('worktreeUi') === undefined).toBe(false)
    expect(maintenance).toHaveBeenCalledOnce()
    expect(facts(opened)).toMatchObject({ request: { from: 'later', name: null }, created: null, waiting: 'creation' })
    expect(opened.agent.wakes).toBe(1)
  })

  it('lets the waiting message go on when the Remote stops', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    await opened.ctx.worktreeUi.requestWorktree(opened.session, 'later', null, signal)
    sendPrompt(opened.agent, 'first')
    await vi.waitFor(() => { expect(facts(opened).failure).not.toBeNull() })
    const waiting = { wakes: opened.agent.wakes, held: held(opened) }

    await opened.ui.dispose()
    await opened.agent.whenIdle()

    expect(waiting).toEqual({ wakes: 0, held: true })
    expect(opened.agent.wakes).toBe(1)
    expect(queued(opened)).toEqual(['first'])
    expect(facts(opened)).toMatchObject({ request: { from: 'later', name: null }, created: null, failure: null, waiting: null })
  })

  it('waits for an inspection in flight when the Remote stops, then drops its result', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const gate: PromiseWithResolvers<void> = Promise.withResolvers()
    opened.sandbox.gate = () => gate.promise
    const follower = reader(opened)
    await follower.until(pending)
    await vi.waitFor(() => { expect(opened.sandbox.calls).toHaveLength(1) })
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
    const { repo } = await project()
    const opened = await open(repo, { worktrees: false })
    const before = opened.ctx.get('worktreeUi') === undefined

    const service = opened.ctx.plugin(WorktreeService, {})
    await service
    await vi.waitFor(() => { expect(opened.ctx.get('worktreeUi') === undefined).toBe(false) })
    const follower = reader(opened)
    const served = await follower.until(ready)
    const ending = expect(follower.until(() => false)).rejects.toThrow('worktree stream ended')
    await service.dispose()
    await ending

    expect(before).toBe(true)
    expect(served).toEqual({ directory: repo, checkout: { state: 'ready', checkout: { branch: 'main', commit: COMMIT } }, worktree: EDITABLE })
    await vi.waitFor(() => { expect(opened.ctx.get('worktreeUi')).toBeUndefined() })
  })
})
