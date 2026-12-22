import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentCancelCause } from '@deepseek-ai/dsh-agent'
import type { SessionWorktreeState } from '../src/index.ts'
import { CreationFailure } from '../src/session-worktree.ts'
import { git, repository } from './harness.ts'
import {
  branches, commitAt, hold, notice, open, prompt, proposeStep, rejectionOf, scratch, startStep, startTurn, watch,
} from './session-harness.ts'
import type { Opened, OpenOptions } from './session-harness.ts'

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const signal = new AbortController().signal

async function directory(): Promise<string> {
  const { path, remove } = await scratch('dsh-worktree-requests-')
  cleanups.push(remove)
  return path
}

async function project(): Promise<string> {
  return await repository(await directory())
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

function stateOf(opened: Opened): SessionWorktreeState {
  return opened.ctx.worktrees.sessionState(opened.session)
}

describe('requesting the worktree a Session starts in', () => {
  it('announces requests and withdrawals until the first turn starts', async () => {
    const opened = await opening(await project())
    const watcher = watch(opened.ctx, opened.session)

    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    await opened.ctx.worktrees.request(opened.session, 'main', null, signal)
    opened.ctx.worktrees.cancel(opened.session)
    startTurn(opened.session, 1)

    expect(watcher.states).toEqual([
      UNREQUESTED,
      { ...UNREQUESTED, request: { from: null, name: null } },
      { ...UNREQUESTED, request: { from: 'main', name: null } },
      UNREQUESTED,
      { ...UNREQUESTED, editable: false },
    ])
    expect(opened.records).toEqual([{ action: 'request', from: null }, { action: 'request', from: 'main' }, { action: 'cancel' }])
  })

  it('withdraws only an open request', async () => {
    const opened = await opening(await project())

    opened.ctx.worktrees.cancel(opened.session)
    await opened.ctx.worktrees.request(opened.session, 'main', null, signal)
    opened.ctx.worktrees.cancel(opened.session)
    opened.ctx.worktrees.cancel(opened.session)

    expect(opened.records).toEqual([{ action: 'request', from: 'main' }, { action: 'cancel' }])
  })

  it('refuses changes after the first turn starts', async () => {
    const opened = await opening(await project())
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    startTurn(opened.session, 1)

    await expect(opened.ctx.worktrees.request(opened.session, 'main', null, signal))
      .rejects.toMatchObject({ name: 'WorktreeError', code: 'WORKTREE_SESSION_STARTED' })
    expect(() => { opened.ctx.worktrees.cancel(opened.session) }).toThrow(expect.objectContaining({ code: 'WORKTREE_SESSION_STARTED' }))
    expect(opened.records).toEqual([{ action: 'request', from: null }])
  })

  it('refuses changes once the worktree exists, before any turn starts', async () => {
    const opened = await opening(await project())
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    await proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [prompt('go')], decision: { kind: 'reject' } })

    await expect(opened.ctx.worktrees.request(opened.session, 'main', null, signal)).rejects.toMatchObject({ code: 'WORKTREE_SESSION_STARTED' })
    expect(() => { opened.ctx.worktrees.cancel(opened.session) }).toThrow(expect.objectContaining({ code: 'WORKTREE_SESSION_STARTED' }))
    expect(stateOf(opened)).toMatchObject({ editable: false, request: { from: null, name: null } })
    expect(opened.records).toEqual([{ action: 'request', from: null }])
    expect(opened.created).toHaveLength(1)
  })

  it('rejects an empty base branch', async () => {
    const opened = await opening(await project())

    await expect(opened.ctx.worktrees.request(opened.session, '', null, signal))
      .rejects.toMatchObject({ code: 'WORKTREE_INVALID_ARGUMENT', message: 'worktree from must name a branch' })
    expect(opened.records).toEqual([])
  })

  it('records a request that names its branch, and refuses an invalid or taken name without recording it', async () => {
    const repo = await project()
    const opened = await opening(repo)
    await git(repo, 'branch', 'taken')

    for (const name of ['fix/', '-fix', 'fix..login', 'fix.lock']) {
      await expect(opened.ctx.worktrees.request(opened.session, 'refs/heads/main', name, signal))
        .rejects.toMatchObject({ code: 'WORKTREE_INVALID_ARGUMENT' })
    }
    await expect(opened.ctx.worktrees.request(opened.session, 'refs/heads/main', 'taken', signal))
      .rejects.toMatchObject({ code: 'WORKTREE_ALREADY_EXISTS', message: 'worktree branch already exists: taken' })
    expect(opened.records).toEqual([])
    await opened.ctx.worktrees.request(opened.session, 'refs/heads/main', 'fix/login', signal)

    expect(opened.records).toEqual([{ action: 'request', from: 'refs/heads/main', name: 'fix/login' }])
    expect(stateOf(opened).request).toEqual({ from: 'refs/heads/main', name: 'fix/login' })
  })

  it('reads the branches of the repository when the Session works in a linked checkout', async () => {
    const root = await directory()
    const repo = await repository(root)
    const linked = join(root, 'linked')
    await git(repo, 'worktree', 'add', '-b', 'feat', linked)
    const opened = await opening(linked)

    await expect(opened.ctx.worktrees.request(opened.session, null, 'main', signal)).rejects.toMatchObject({ code: 'WORKTREE_ALREADY_EXISTS' })
    await opened.ctx.worktrees.request(opened.session, null, 'fix/login', signal)
    expect(opened.records).toEqual([{ action: 'request', from: null, name: 'fix/login' }])
  })

  it('refuses a named request outside a checkout', async () => {
    const opened = await opening(await directory())

    await expect(opened.ctx.worktrees.request(opened.session, null, 'fix/login', signal)).rejects.toMatchObject({
      code: 'WORKTREE_NOT_A_CHECKOUT', message: 'The Session\'s directory is not inside a Git checkout',
    })
    expect(opened.records).toEqual([])
  })

  it('refuses a named request whose Session started while Git checked the name', async () => {
    const opened = await opening(await project())
    const checking = hold(opened.sandbox, 'show-ref')

    const requesting = rejectionOf(opened.ctx.worktrees.request(opened.session, null, 'fix/login', signal))
    await checking.reached
    startTurn(opened.session, 1)
    checking.release()

    expect(await requesting).toMatchObject({ code: 'WORKTREE_SESSION_STARTED' })
    expect(opened.records).toEqual([])
  })

  it('stops a request when its caller aborts', async () => {
    const opened = await opening(await project())
    const caller = new AbortController()
    caller.abort(new Error('closed'))

    await expect(opened.ctx.worktrees.request(opened.session, null, null, caller.signal)).rejects.toThrow('closed')
    expect(opened.records).toEqual([])
  })

  it('reports the configured prefix of generated branch names', async () => {
    const opened = await opening(await project(), { config: { namePrefix: 'team/dsh-' } })

    expect(stateOf(opened)).toEqual({ ...UNREQUESTED, namePrefix: 'team/dsh-' })
  })
})

describe('creating the requested worktree at the first step proposal', () => {
  it('creates the worktree from HEAD on a generated branch, enters it, and adds the directory notice to the proposed messages', async () => {
    const repo = await project()
    const opened = await opening(repo)
    const head = await git(repo, 'rev-parse', 'HEAD')
    const steering = prompt('queued steering')
    opened.agent.inbox.append('next-step', steering)
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    startTurn(opened.session, 1)
    const proposed = prompt('Fix the bug')

    const decision = await proposeStep(opened.ctx, opened.agent, {
      turn: 1, step: 1, messages: [proposed], decision: { kind: 'enter', messages: [proposed], startsRequestSeries: true },
    })

    const created = stateOf(opened).created
    const branch = created?.branch ?? ''
    expect(branch).toMatch(/^dsh-[0-9a-f]{8}$/)
    const path = join(repo, '.agents', 'worktrees', ...branch.split('/'))
    expect(created).toEqual({ path, branch, from: null, baseCommit: head, repositoryRoot: repo })
    expect(opened.records).toEqual([{ action: 'request', from: null }])
    expect(opened.created).toEqual([{ path, branch, baseCommit: head, repositoryRoot: repo }])
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(path)
    expect(opened.ctx.sessionProjections.getProjections(opened.session, ['sessionWorktree']).values).toEqual({ sessionWorktree: created })
    expect(await git(path, 'symbolic-ref', '--short', 'HEAD')).toBe(branch)
    expect(await git(path, 'rev-parse', 'HEAD')).toBe(head)
    expect(decision).toEqual({ kind: 'enter', messages: [proposed, notice(path)], startsRequestSeries: true })
    expect(opened.agent.inbox.nextStep).toEqual([steering])
  })

  it('announces the attempt when it starts and before each step, and ends it only after recording the worktree', async () => {
    const opened = await opening(await project())
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    const watcher = watch(opened.ctx, opened.session)

    await proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [prompt('go')] })

    const created = stateOf(opened).created
    const running = { branch: created?.branch, from: null, fetch: false, held: false }
    expect(watcher.states.slice(1).map(state => ({ creation: state.creation, created: state.created }))).toEqual([
      { creation: { ...running, phase: 'prepare' }, created: null },
      { creation: { ...running, phase: 'prepare' }, created: null },
      { creation: { ...running, phase: 'checkout' }, created: null },
      { creation: { ...running, phase: 'checkout' }, created },
      { creation: null, created },
    ])
    expect(created).not.toBeNull()
    expect(watcher.states.every(state => state.waiting === null && state.failure === null)).toBe(true)
  })

  it('starts the branch from the given base branch', async () => {
    const repo = await project()
    await git(repo, 'checkout', '-b', 'base')
    const base = await commitAt(repo, 'base.txt', '2026-01-01T00:00:00Z')
    await git(repo, 'checkout', 'main')
    const opened = await opening(repo)
    await opened.ctx.worktrees.request(opened.session, 'base', null, signal)

    await proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [prompt('go')] })

    const created = stateOf(opened).created
    expect(created).toMatchObject({ from: 'base', baseCommit: base })
    await expect(access(join(created?.path ?? repo, 'base.txt'))).resolves.toBeUndefined()
    expect(await git(repo, 'rev-parse', 'HEAD')).not.toBe(base)
  })

  it('names a generated branch and its checkout with the configured prefix, and uses the branch a request names', async () => {
    const repo = await project()
    const prefixed = await opening(repo, { config: { namePrefix: 'agent/task-' } })
    await prefixed.ctx.worktrees.request(prefixed.session, null, null, signal)
    await proposeStep(prefixed.ctx, prefixed.agent, { turn: 1, step: 1, messages: [prompt('go')] })
    const generated = stateOf(prefixed).created

    const named = await opening(repo)
    await named.ctx.worktrees.request(named.session, null, 'fix/login', signal)
    await proposeStep(named.ctx, named.agent, { turn: 1, step: 1, messages: [prompt('go')] })

    expect(generated?.branch).toMatch(/^agent\/task-[0-9a-f]{8}$/)
    expect(prefixed.ctx.workingDirectory.get(prefixed.session)).toBe(join(repo, '.agents', 'worktrees', ...(generated?.branch ?? '').split('/')))
    expect(stateOf(named).created).toMatchObject({ branch: 'fix/login', path: join(repo, '.agents', 'worktrees', 'fix', 'login') })
  })

  it('fetches a remote base branch first, then starts from the fetched commit', async () => {
    const parent = await directory()
    const upstream = await repository(parent)
    const repo = join(parent, 'clone')
    await git(parent, 'clone', '--quiet', upstream, repo)
    const fetched = await commitAt(upstream, 'remote.txt', '2026-02-01T00:00:00Z')
    const opened = await opening(repo)
    await opened.ctx.worktrees.request(opened.session, 'refs/remotes/origin/main', null, signal)
    const watcher = watch(opened.ctx, opened.session)

    await proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [prompt('go')] })

    const created = stateOf(opened).created
    expect(created).toMatchObject({ from: 'refs/remotes/origin/main', baseCommit: fetched })
    expect(watcher.states.slice(1).map(state => state.creation?.phase ?? null)).toEqual(['fetch', 'fetch', 'prepare', 'checkout', 'checkout', null])
    expect(watcher.states[1]?.creation).toMatchObject({ from: 'refs/remotes/origin/main', fetch: true, held: false })
    await expect(access(join(created?.path ?? repo, 'remote.txt'))).resolves.toBeUndefined()
  })

  it('fetches nothing for a base that names no branch under refs/remotes/', async () => {
    const opened = await opening(await project())
    await opened.ctx.worktrees.request(opened.session, 'refs/remotes/', null, signal)
    const watcher = watch(opened.ctx, opened.session)

    await expect(proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [prompt('go')] }))
      .rejects.toMatchObject({ name: 'CreationFailure', phase: 'prepare' })
    expect(watcher.states[1]?.creation).toMatchObject({ from: 'refs/remotes/', fetch: false, phase: 'prepare' })
  })

  it('leaves the directory notice queued for a proposal without messages', async () => {
    const opened = await opening(await project())
    await opened.ctx.worktrees.request(opened.session, null, null, signal)

    const decision = await proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1 })

    const path = opened.ctx.workingDirectory.get(opened.session)
    expect(path).toBe(stateOf(opened).created?.path)
    expect(decision).toEqual({ kind: 'enter', messages: [] })
    expect(opened.agent.inbox.nextStep).toEqual([notice(path)])
  })

  it('leaves the directory notice queued when a later listener rejects the step, and creates no second worktree', async () => {
    const repo = await project()
    const opened = await opening(repo)
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    const proposed = prompt('go')

    const rejected = await proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [proposed], decision: { kind: 'reject' } })
    const path = opened.ctx.workingDirectory.get(opened.session)
    const entered = await proposeStep(opened.ctx, opened.agent, { turn: 2, step: 1, messages: [proposed] })

    expect(rejected).toEqual({ kind: 'reject' })
    expect(path).toBe(stateOf(opened).created?.path)
    expect(entered).toEqual({ kind: 'enter', messages: [proposed] })
    expect(opened.agent.inbox.nextStep).toEqual([notice(path)])
    expect(opened.records).toEqual([{ action: 'request', from: null }])
    expect(opened.created).toHaveLength(1)
    expect(await branches(repo)).toEqual([stateOf(opened).created?.branch, 'main'])
  })

  it('enters the worktree and keeps the proposal when the directory notice cannot be queued', async () => {
    const opened = await opening(await project())
    vi.spyOn(opened.agent, 'inject').mockImplementation(() => { throw new Error('the inbox is closed') })
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    const proposed = prompt('go')

    const decision = await proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [proposed] })

    expect(decision).toEqual({ kind: 'enter', messages: [proposed] })
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(stateOf(opened).created?.path)
    expect(opened.agent.inbox.nextStep).toEqual([])
  })

  it('passes a proposal through without a request, at a later step, and after a step started', async () => {
    const repo = await project()
    const opened = await opening(repo)
    const proposed = prompt('go')
    const entered = { kind: 'enter', messages: [proposed] }

    await expect(proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [proposed] })).resolves.toEqual(entered)
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    await expect(proposeStep(opened.ctx, opened.agent, { turn: 1, step: 2, messages: [proposed] })).resolves.toEqual(entered)
    startStep(opened.session, 1)
    await expect(proposeStep(opened.ctx, opened.agent, { turn: 2, step: 1, messages: [proposed] })).resolves.toEqual(entered)

    expect(stateOf(opened).created).toBeNull()
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(repo)
    expect(await branches(repo)).toEqual(['main'])
    expect(opened.agent.inbox.nextStep).toEqual([])
  })

  it('passes the first step proposal through once the requested worktree exists', async () => {
    const repo = await project()
    const opened = await opening(repo)
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    await proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1 })
    const created = stateOf(opened).created
    const watcher = watch(opened.ctx, opened.session)
    const proposed = prompt('go')

    const decision = await proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [proposed] })

    expect(decision).toEqual({ kind: 'enter', messages: [proposed] })
    expect(watcher.states).toHaveLength(1)
    expect(opened.created).toHaveLength(1)
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(created?.path)
    expect(await branches(repo)).toEqual([created?.branch, 'main'])
  })

  it('ends the turn with the failure and keeps the request open for the next turn', async () => {
    const repo = await project()
    const opened = await opening(repo)
    await opened.ctx.worktrees.request(opened.session, 'later', null, signal)
    startTurn(opened.session, 1)
    const watcher = watch(opened.ctx, opened.session)

    const failure = await rejectionOf(proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [prompt('go')] }))
    const failed = watcher.states[1]?.creation?.branch
    const cause: unknown = expect.objectContaining({ message: MISSING_BASE })
    expect(failure).toBeInstanceOf(CreationFailure)
    expect(failure).toMatchObject({
      name: 'CreationFailure', code: 'WORKTREE_COMMAND_FAILED', message: `The requested worktree ${failed} could not be created`,
      branch: GENERATED_BRANCH, phase: 'prepare', reason: MISSING_BASE, exists: false, cause,
    })
    expect(stateOf(opened)).toEqual({ ...UNREQUESTED, editable: false, request: { from: 'later', name: null } })
    expect(opened.records).toEqual([{ action: 'request', from: 'later' }])
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(repo)

    await git(repo, 'branch', 'later')
    startTurn(opened.session, 2)
    const proposed = prompt('again')
    const entered = await proposeStep(opened.ctx, opened.agent, { turn: 2, step: 1, messages: [proposed] })

    const created = stateOf(opened).created
    expect(created).toMatchObject({ from: 'later', baseCommit: await git(repo, 'rev-parse', 'later') })
    expect(created?.branch).not.toBe(failed)
    expect(entered).toEqual({ kind: 'enter', messages: [proposed, notice(created?.path ?? '')] })
  })

  it('names the checkout step when writing the files fails, retaining the new branch', async () => {
    const repo = await project()
    const opened = await opening(repo)
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    opened.sandbox.gate = argv => argv.includes('reset') ? Promise.reject(new Error('checkout refused')) : undefined
    const watcher = watch(opened.ctx, opened.session)

    const failure = await rejectionOf(proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [prompt('go')] }))

    const branch = watcher.states[1]?.creation?.branch ?? ''
    expect(failure).toMatchObject({
      branch,
      phase: 'checkout',
      reason: `Could not finish worktree ${branch} at ${join(repo, '.agents', 'worktrees', ...branch.split('/'))}. `
        + 'Any created checkout and branch are retained. checkout refused',
    })
    expect(watcher.states.slice(1).map(state => state.creation?.phase ?? null)).toEqual(['prepare', 'prepare', 'checkout', null])
    expect(opened.created).toEqual([])
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(repo)
    expect(await branches(repo)).toEqual([branch, 'main'])
  })

  it('says when the branch an attempt names already exists, and not for any other failure', async () => {
    const repo = await project()
    const opened = await opening(repo)
    await opened.ctx.worktrees.request(opened.session, null, 'fix/login', signal)
    // The branch appears after the request was checked, as when another checkout creates it meanwhile.
    await git(repo, 'branch', 'fix/login')

    await expect(proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [prompt('go')] }))
      .rejects.toMatchObject({ name: 'CreationFailure', code: 'WORKTREE_ALREADY_EXISTS', branch: 'fix/login', phase: 'prepare', exists: true })
    opened.sandbox.failure = new Error('confinement denied')
    await expect(proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [prompt('go')] }))
      .rejects.toMatchObject({ name: 'CreationFailure', code: 'WORKTREE_COMMAND_FAILED', exists: false, reason: 'confinement denied' })
  })

  it('reports a failure that is not an Error by its text', async () => {
    const opened = await opening(await project())
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    opened.sandbox.failure = 'confinement denied'

    await expect(proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [prompt('go')] }))
      .rejects.toMatchObject({ phase: 'prepare', reason: 'confinement denied', cause: 'confinement denied' })
    expect(stateOf(opened).creation).toBeNull()
  })

  it('ends the turn with its cancellation reason when the turn is cancelled during the attempt', async () => {
    const repo = await project()
    const opened = await opening(repo)
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    const held = hold(opened.sandbox, 'check-ref-format')
    const controller = new AbortController()
    const cause: AgentCancelCause = { kind: 'user' }

    const settled = rejectionOf(proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [prompt('go')], signal: controller.signal }))
    await held.reached
    controller.abort(cause)
    held.release()

    expect(await settled).toBe(cause)
    expect(stateOf(opened)).toEqual({ ...UNREQUESTED, request: { from: null, name: null } })
    expect(opened.records).toEqual([{ action: 'request', from: null }])
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(repo)
    expect(await branches(repo)).toEqual(['main'])
  })

  it('ends the turn with its cancellation reason when the turn is cancelled as the checkout finishes', async () => {
    const repo = await project()
    const opened = await opening(repo)
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    const controller = new AbortController()
    const cause: AgentCancelCause = { kind: 'user' }
    // The creation's last announcement before it returns is its record, which a listener answers with the cancellation.
    opened.ctx.on('worktree/session-changed', () => {
      if (stateOf(opened).created !== null) controller.abort(cause)
    })

    const settled = await rejectionOf(proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [prompt('go')], signal: controller.signal }))

    expect(settled).toBe(cause)
    expect(stateOf(opened)).toMatchObject({ creation: null, created: { repositoryRoot: repo } })
  })
})
