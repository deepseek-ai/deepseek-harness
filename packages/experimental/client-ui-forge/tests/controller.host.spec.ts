import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ForgeFailure, ForgeProvider, ForgeReadiness, ForgeReviewData, ForgeViewedFiles } from '@deepseek-ai/dsh-experimental-forge'
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import { type SessionId } from '@deepseek-ai/dsh-session'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import type { Session } from '@deepseek-ai/dsh-session'
import WorktreeService from '@deepseek-ai/dsh-experimental-worktree'
import ForgePanelController from '../src/index.ts'
import type { Config, ForgeLocalDiff, ForgeLocalWriteFile, ForgePanelState, ForgeSessionWorktree, ForgeWorktreeState } from '../src/index.ts'
import { GitOutputTooLarge } from '../src/git.ts'
import { WORKTREE_RECORD } from '../src/worktree.ts'
import { missingWorktree } from '../src/panel.ts'
import {
  bench, branches, commitAt, demo, follow, git, hold, notice, prompt, proposeStep, pullUrl,
  rejectionOf, repository, scratch, sendPrompt, shellTurn, snapshot, startStep, startTurn,
} from './harness.ts'
import type { Bench, BenchOptions, Follower } from './harness.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import { checkpointRowsOf, createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const signal = new AbortController().signal

async function project(): Promise<{ root: string; repo: string }> {
  const { path, remove } = await scratch('dsh-forge-panel-')
  cleanups.push(remove)
  const repo = await repository(path)
  await git(repo, 'remote', 'add', 'origin', 'https://fake.test/octo/demo.git')
  return { root: path, repo }
}

/** Point `origin/HEAD` at the current `main`, as a clone of the code host would, so the branch scope has a fork point. */
async function withDefaultBranch(repo: string): Promise<void> {
  await git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  await git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
}

async function plain(): Promise<string> {
  const { path, remove } = await scratch('dsh-forge-plain-')
  cleanups.push(remove)
  return path
}

async function open(cwd: string, config: Config = {}, options: BenchOptions = {}): Promise<Bench> {
  const opened = await bench(cwd, config, options)
  cleanups.push(() => opened.ctx.fiber.dispose())
  return opened
}

function reader(opened: Bench): Follower {
  const follower = follow(opened.ctx, opened.session)
  cleanups.push(follower.stop)
  return follower
}

const ready = (state: ForgePanelState): boolean => state.checkout.state === 'ready' && state.readiness !== null

/** Text of a notice a plugin queues for the next step, as the approval service does after a policy change. */
const POLICY_NOTICE = 'The user changed the approval policy from "ask the user for approval" to "never ask the user for approval".'

/** Worktree facts of a Session without a worktree service, request, or creation, whose checkout can host a worktree. */
const UNAVAILABLE = {
  editable: false, blocker: null, namePrefix: 'dsh-', request: null, created: null, creation: null, failure: null, missing: null,
  restoration: null, waiting: null,
}

/**
 * The same facts once the Session works in its worktree. Its root no longer contains the repository's Git
 * directory, which another worktree would have to write; the worktree service's linked-worktree grant covers that
 * directory except on Windows. The option that shows the blocker is hidden by then.
 */
const IN_WORKTREE = { ...UNAVAILABLE, blocker: process.platform === 'win32' ? 'outside-writable-root' as const : null }

/** Matches a generated branch name with the default prefix. */
const GENERATED_BRANCH: unknown = expect.stringMatching(/^dsh-[0-9a-f]{8}$/)
/** Abbreviated commit object name Git prints for HEAD. */
const COMMIT: unknown = expect.stringMatching(/^[0-9a-f]{7,}$/)

/** Matches the failure of an attempt whose base branch does not exist. */
const MISSING_BASE: unknown = expect.stringMatching(/^worktree command failed \(128\): fatal: /)

/** Whether the change request at `url` holds a snapshot. */
function polled(state: ForgePanelState, url: string): boolean {
  return (state.changeRequests.find(entry => entry.url === url)?.snapshot ?? null) !== null
}

/** Whether the latest polling result of the change request at `url` is a failure. */
function failing(state: ForgePanelState, url: string): boolean {
  const update = state.changeRequests.find(entry => entry.url === url)?.update ?? null
  return update !== null && 'failure' in update
}

/** Settle after every queued microtask, so a pending stream read would have received any published state. */
async function settle(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve))
}

/** Texts of the prompts queued for the Agent's next turn, in order. */
function queued(opened: Bench): string[] {
  return opened.agent.inbox.nextTurn.map(message => message.content.map(block => block.type === 'text' ? block.text : '').join(''))
}

function worktreeState(opened: Bench, session: Session = opened.session): ForgeWorktreeState {
  return opened.worktreeStates.stateOf(session)
}

/**
 * Request a worktree and send the first message, which waits until the worktree exists, as the Web Session Remote does.
 * @param opened - composition with the worktree service.
 * @param from - base branch, or null for HEAD.
 * @returns the created worktree.
 */
async function startInWorktree(opened: Bench, from: string | null = null): Promise<ForgeSessionWorktree> {
  await opened.ctx.forgePanel.requestWorktree(opened.session, from, null, signal)
  sendPrompt(opened.agent, 'first')
  await opened.agent.whenIdle()
  const created = worktreeState(opened)?.created ?? null
  if (created === null) throw new Error('the requested worktree was not recorded')
  return created
}

/** Record a created worktree for a Session without creating it. */
function recordWorktree(session: Session, worktree: ForgeSessionWorktree): void {
  appendPluginRecord(session, WORKTREE_RECORD, { action: 'request', from: null })
  appendPluginRecord(session, WORKTREE_RECORD, { action: 'created', worktree })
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

describe('forgePanel.follow', () => {
  it('streams a pending state, then the checkout, recognized repository, and sign-in state', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)

    const settled = await follower.until(ready)

    expect(follower.states[0]).toEqual({
      directory: repo,
      checkout: { state: 'pending' },
      repository: null,
      readiness: null,
      changeRequests: [],
      worktree: UNAVAILABLE,
      local: null,
    })
    expect(settled).toEqual({
      directory: repo,
      checkout: { state: 'ready', checkout: { root: repo, branch: 'main', linked: false, commit: COMMIT } },
      repository: demo,
      readiness: { state: 'ready', message: null, signIn: null },
      changeRequests: [],
      worktree: UNAVAILABLE,
      // The remote was never fetched, so it names no default branch to fork from.
      local: null,
    })
    expect(opened.provider.probes).toEqual(['fake.test'])
  })

  it('reinspects after tool results and lists bound change requests with their polling results', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)

    await git(repo, 'checkout', '-b', 'feat')
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])

    const bound = await follower.until(state => state.checkout.state === 'ready' && state.checkout.checkout.branch === 'feat'
      && polled(state, pullUrl(7)))
    const ref = { repository: demo, number: 7 }
    expect(bound.changeRequests).toMatchObject([{ url: pullUrl(7), origin: 'created', ref, update: { snapshot: snapshot(ref) }, snapshot: snapshot(ref) }])
    expect(opened.provider.probes).toEqual(['fake.test'])
  })

  it.each([
    ['at once when its latest status is older than statusMaxAgeMs', { statusMaxAgeMs: 1 }, [[7], [7]]],
    ['with the regular poll when its latest status is younger', {}, [[7]]],
  ])('reads a bound change request that another watcher already read %s, when the panel starts', async (_, config, fetches) => {
    const { repo } = await project()
    const opened = await open(repo, config)
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    // Another watcher, as the review page is, read the status before the panel starts; it ends with the context.
    opened.ctx.forge.watch({ repository: demo, number: 7 }, () => {})
    await vi.waitFor(() => { expect(opened.provider.fetches).toEqual([[7]]) })
    await new Promise(resolve => setTimeout(resolve, 5))

    const follower = reader(opened)
    await follower.until(state => polled(state, pullUrl(7)))
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(opened.provider.fetches).toEqual(fetches)
  })

  it('binds the open change requests of the upstream branch once per remote and branch, and looks again on refresh', async () => {
    const { repo } = await project()
    await git(repo, 'checkout', '-b', 'feat')
    await git(repo, 'update-ref', 'refs/remotes/origin/feat', 'HEAD')
    await git(repo, 'branch', '--set-upstream-to=origin/feat')
    const opened = await open(repo)
    opened.provider.heads.set('feat', [7])
    const follower = reader(opened)
    const on = (name: string) => (state: ForgePanelState): boolean => state.checkout.state === 'ready' && state.checkout.checkout.branch === name

    const bound = await follower.until(state => state.changeRequests.some(entry => entry.url === pullUrl(7)))
    expect(bound.changeRequests).toMatchObject([{ url: pullUrl(7), origin: 'discovered' }])
    expect(opened.provider.lookups).toEqual(['octo/demo feat'])

    // Leaving for a branch without an upstream and coming back looks up nothing more.
    await git(repo, 'checkout', '-b', 'other')
    shellTurn(opened.session, 1, [{ callId: 'leave', command: 'git checkout -b other', output: '' }])
    await follower.next(on('other'))
    await git(repo, 'checkout', 'feat')
    shellTurn(opened.session, 2, [{ callId: 'back', command: 'git checkout feat', output: '' }])
    await follower.next(on('feat'))
    expect(opened.provider.lookups).toEqual(['octo/demo feat'])

    await opened.ctx.forgePanel.refresh(opened.session.id, signal)
    await vi.waitFor(() => { expect(opened.provider.lookups).toEqual(['octo/demo feat', 'octo/demo feat']) })
    // A refresh names its Session by id and leaves the panels of other Sessions alone.
    await opened.ctx.forgePanel.refresh(brandString<SessionId>('session-unfollowed'), signal)
    expect(opened.provider.lookups).toEqual(['octo/demo feat', 'octo/demo feat'])
  })

  it('looks up nothing for an upstream on a remote that no provider recognizes', async () => {
    const { repo } = await project()
    await git(repo, 'remote', 'add', 'mirror', 'https://example.invalid/octo/demo.git')
    await git(repo, 'update-ref', 'refs/remotes/mirror/main', 'HEAD')
    await git(repo, 'branch', '--set-upstream-to=mirror/main')
    const opened = await open(repo)
    opened.provider.heads.set('main', [7])

    await reader(opened).until(ready)
    expect(opened.provider.lookups).toEqual([])
  })

  it('keeps the latest snapshot of a change request while later polls fail', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    opened.provider.failures.set(8, { code: 'not-found', message: 'gone' })
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    await opened.ctx.forgePanel.track(opened.session, pullUrl(8), signal)
    const follower = reader(opened)
    const seven = { repository: demo, number: 7 }

    const first = await follower.until(state => polled(state, pullUrl(7)) && failing(state, pullUrl(8)))
    opened.provider.failures.set(7, { code: 'unavailable', message: 'offline' })
    await opened.ctx.forgePanel.refresh(opened.session.id, signal)
    const later = await follower.until(state => failing(state, pullUrl(7)))

    expect(first.changeRequests).toMatchObject([
      { url: pullUrl(7), update: { snapshot: snapshot(seven) }, snapshot: snapshot(seven) },
      { url: pullUrl(8), update: { failure: { code: 'not-found', message: 'gone' } }, snapshot: null },
    ])
    expect(later.changeRequests).toMatchObject([
      { url: pullUrl(7), update: { failure: { code: 'unavailable', message: 'offline' } }, snapshot: snapshot(seven) },
      { url: pullUrl(8), update: { failure: { code: 'not-found', message: 'gone' } }, snapshot: null },
    ])
  })

  it('reports a directory outside a checkout without a repository or sign-in probe, where no worktree can start', async () => {
    const opened = await open(await plain())
    const follower = reader(opened)

    const state = await follower.until(next => next.checkout.state !== 'pending')

    expect(state).toMatchObject({ checkout: { state: 'none' }, repository: null, readiness: null, worktree: { blocker: 'not-git' } })
    expect(opened.provider.probes).toEqual([])
  })

  it.each([
    ['an Error', new Error('sandbox unavailable'), 'sandbox unavailable'],
    ['another value', 'denied', 'denied'],
  ])('reports a failed inspection from %s', async (_label, failure, message) => {
    const { repo } = await project()
    const opened = await open(repo)
    opened.sandbox.failure = failure
    const follower = reader(opened)

    await expect(follower.until(next => next.checkout.state !== 'pending')).resolves.toMatchObject({ checkout: { state: 'failed', message } })
  })

  it.each([
    ['an Error', () => Promise.reject(new Error('gh missing')), 'gh missing'],
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- the probe must report a rejection that is not an Error
    ['another value', () => Promise.reject('offline'), 'offline'],
  ])('reports a failed sign-in probe from %s as unavailable', async (_label, impl: () => Promise<ForgeReadiness>, message) => {
    const { repo } = await project()
    const opened = await open(repo)
    opened.provider.readinessImpl = impl
    const follower = reader(opened)

    await expect(follower.until(ready)).resolves.toMatchObject({ readiness: { state: 'unavailable', message } })
  })

  it('times out a sign-in probe', async () => {
    const { repo } = await project()
    const opened = await open(repo, { readinessTimeoutMs: 50 })
    opened.provider.readinessImpl = (_host, abort) => new Promise((_resolve, reject) => {
      abort.addEventListener('abort', () => { reject(abort.reason as Error) })
    })
    const follower = reader(opened)

    await expect(follower.until(ready)).resolves.toMatchObject({
      readiness: { state: 'unavailable', message: 'FORGE_PANEL_READINESS_TIMEOUT after 50ms' },
    })
  })

  it('probes again when the recognized host changes and drops a probe for a host it left', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const held = Promise.withResolvers<ForgeReadiness>()
    opened.provider.readinessImpl = host => host === 'fake.test' ? held.promise : Promise.resolve({ state: 'unauthenticated', message: 'sign in', signIn: null })
    const follower = reader(opened)
    await follower.until(state => state.repository?.host === 'fake.test')

    await git(repo, 'remote', 'set-url', 'origin', 'https://other.test/octo/demo.git')
    shellTurn(opened.session, 1, [{ callId: 'list', command: 'ls', output: '' }])
    const moved = await follower.until(state => state.repository?.host === 'other.test' && state.readiness !== null)
    held.resolve({ state: 'ready', message: null, signIn: null })
    await Promise.resolve()

    expect(moved.readiness).toEqual({ state: 'unauthenticated', message: 'sign in', signIn: null })
    expect(opened.provider.probes).toEqual(['fake.test', 'other.test'])
    // A new commit gives the next inspection a state of its own to publish.
    await git(repo, 'commit', '--allow-empty', '-m', 'again')
    shellTurn(opened.session, 2, [{ callId: 'again', command: 'ls', output: '' }])
    await follower.next(state => state.checkout.state === 'ready')
    expect(follower.states.at(-1)?.readiness).toEqual({ state: 'unauthenticated', message: 'sign in', signIn: null })
    expect(opened.provider.probes).toEqual(['fake.test', 'other.test'])
  })

  it('drops a probe result after the directory leaves every repository', async () => {
    const { root, repo } = await project()
    const outside = join(root, 'plain')
    await mkdir(outside)
    const opened = await open(repo)
    const held = Promise.withResolvers<ForgeReadiness>()
    opened.provider.readinessImpl = () => held.promise
    const follower = reader(opened)
    await follower.until(state => state.repository !== null)

    await opened.ctx.workingDirectory.set(opened.agent, outside)
    await follower.until(state => state.directory === outside && state.checkout.state === 'none')
    held.resolve({ state: 'ready', message: null, signIn: null })
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(follower.states.at(-1)).toMatchObject({ directory: outside, repository: null, readiness: null })
  })

  it('drops an inspection for a directory the Session left and inspects the new one', async () => {
    const { repo } = await project()
    const linked = join(repo, '.agents', 'worktrees', 'feat')
    await git(repo, 'worktree', 'add', '-b', 'feat', linked)
    const opened = await open(repo)
    const gate: PromiseWithResolvers<void> = Promise.withResolvers()
    opened.sandbox.gate = () => gate.promise
    const follower = reader(opened)
    await follower.until(state => state.checkout.state === 'pending')
    await vi.waitFor(() => { expect(opened.sandbox.calls).toHaveLength(1) })

    await opened.ctx.workingDirectory.set(opened.agent, linked)
    opened.sandbox.gate = undefined
    gate.resolve()
    const moved = await follower.until(state => state.checkout.state === 'ready')

    expect(moved.directory).toBe(linked)
    expect(moved.checkout).toEqual({ state: 'ready', checkout: { root: linked, branch: 'feat', linked: true, commit: COMMIT } })
    expect(follower.states.every(state => state.checkout.state !== 'ready' || state.directory === linked)).toBe(true)
  })

  it('keeps its state and inspects nothing after a directory event that keeps the directory', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)
    await new Promise(resolve => setTimeout(resolve, 50))
    const inspected = opened.sandbox.calls.length
    const published = follower.states.length

    // The event also records the environment a Session follows and its execution host, for the same directory.
    opened.ctx.workingDirectory.setEnvironment(opened.session, { id: 'env', additionalRoots: [join(repo, '..', 'other')] })
    opened.ctx.workingDirectory.setHost(opened.session, { id: 'remote', cwd: '/srv/demo' })
    await new Promise(resolve => setTimeout(resolve, 50))

    expect(opened.session.snapshotEvents().filter(event => event.type === 'workspace-root/change').length).toBeGreaterThanOrEqual(2)
    expect(opened.sandbox.calls).toHaveLength(inspected)
    expect(follower.states).toHaveLength(published)
  })

  it('shares one panel among followers and starts the next one from the kept state after the last leaves', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    const first = reader(opened)
    const second = reader(opened)
    await first.until(state => polled(state, pullUrl(7)))
    await second.until(ready)
    const ref = { repository: demo, number: 7 }

    await first.stop()
    expect(opened.ctx.forge.latest(ref)).toBeDefined()
    await second.stop()
    expect(opened.ctx.forge.latest(ref)).toBeUndefined()

    const third = reader(opened)
    await expect(third.until(() => true)).resolves.toMatchObject({
      checkout: { state: 'ready' }, changeRequests: [{ url: pullUrl(7), update: null, snapshot: snapshot(ref) }],
    })
  })

  it('ends followers whose signal aborts while waiting and when the Remote stops', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const controller = new AbortController()
    const iterator = opened.ctx.forgePanel.follow(opened.session, controller.signal)[Symbol.asyncIterator]()
    let state = await iterator.next()
    while (state.done !== true && !ready(state.value)) state = await iterator.next()
    const waiting = iterator.next()
    controller.abort()
    await expect(waiting).resolves.toEqual({ done: true, value: undefined })

    const follower = reader(opened)
    await follower.until(ready)
    const ending = expect(follower.until(() => false)).rejects.toThrow('panel stream ended')
    await opened.panel.dispose()
    await ending
  })

  it('waits for an in-flight sign-in probe when the Remote stops, then drops its result', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const held = Promise.withResolvers<ForgeReadiness>()
    opened.provider.readinessImpl = () => held.promise
    const follower = reader(opened)
    await follower.until(state => state.repository !== null)
    const ending = expect(follower.next(() => true)).rejects.toThrow('panel stream ended')
    let stopped = false

    const stopping = opened.panel.dispose().then(() => { stopped = true })
    await settle()
    expect(stopped).toBe(false)
    held.resolve({ state: 'ready', message: null, signIn: null })
    await stopping

    await ending
    expect(follower.states.at(-1)).toMatchObject({ repository: demo, readiness: null })
  })

  it('ends at once for a signal aborted before reading', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const controller = new AbortController()
    controller.abort()

    const iterator = opened.ctx.forgePanel.follow(opened.session, controller.signal)[Symbol.asyncIterator]()

    await expect(iterator.next()).resolves.toEqual({ done: true, value: undefined })
  })

  it('shows no repository when no provider serves the remotes', async () => {
    const { repo } = await project()
    await git(repo, 'remote', 'set-url', 'origin', 'https://unknown.example/octo/demo.git')
    const opened = await open(repo)
    const follower = reader(opened)

    await expect(follower.until(state => state.checkout.state === 'ready')).resolves.toMatchObject({ repository: null, readiness: null })
    expect(opened.provider.probes).toEqual([])
  })

  it('skips a queued inspection once the last follower has left', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const gate: PromiseWithResolvers<void> = Promise.withResolvers()
    opened.sandbox.gate = () => gate.promise
    const follower = reader(opened)
    await follower.until(state => state.checkout.state === 'pending')
    await vi.waitFor(() => { expect(opened.sandbox.calls).toHaveLength(1) })
    shellTurn(opened.session, 1, [{ callId: 'list', command: 'ls', output: '' }])

    await follower.stop()
    opened.sandbox.gate = undefined
    gate.resolve()
    await new Promise(resolve => setTimeout(resolve, 50))

    expect(opened.sandbox.calls).toHaveLength(1)
  })
})

describe('forgePanel local changes', () => {
  it('reports filter configuration overflow separately and recovers after it is reduced', async () => {
    const { repo } = await project()
    await withDefaultBranch(repo)
    await writeFile(join(repo, 'tracked.txt'), 'changed\n')
    const key = `filter.${'long'.repeat(200)}.clean`
    await git(repo, 'config', key, 'cat')
    const opened = await open(repo, { maxDiffBytes: 512, maxOutputBytes: 512 })
    const follower = reader(opened)

    await expect(follower.until(ready)).resolves.toMatchObject({ checkout: { state: 'ready' }, local: null })
    await expect(opened.ctx.forgePanel.localDiff(opened.session, { kind: 'unstaged' }, signal))
      .rejects.toMatchObject({ code: 'forgePanel/filter-config-failed' })

    await git(repo, 'config', '--unset', key)
    await opened.ctx.forgePanel.refresh(opened.session.id, signal)
    await expect(follower.until(state => state.local !== null)).resolves.toMatchObject({ local: { files: [{ path: 'tracked.txt' }] } })
    await expect(opened.ctx.forgePanel.localDiff(opened.session, { kind: 'unstaged' }, signal))
      .resolves.toMatchObject({ files: [{ path: 'tracked.txt' }] })
  })

  it('measures the branch scope at each inspection', async () => {
    const { repo } = await project()
    await withDefaultBranch(repo)
    const opened = await open(repo)
    const follower = reader(opened)
    expect((await follower.until(ready)).local).toEqual({ base: 'origin/main', files: [] })

    await git(repo, 'checkout', '--quiet', '-b', 'feat')
    await writeFile(join(repo, 'notes.md'), 'hello\n')
    shellTurn(opened.session, 1, [{ callId: 'write', command: 'echo hello > notes.md', output: '' }])

    await expect(follower.until(state => state.local?.files.length === 1)).resolves.toMatchObject({
      local: { base: 'origin/main', files: [{ path: 'notes.md', additions: 1, deletions: 0, binary: false }] },
    })
  })

  it('leaves the size unknown when measuring it fails', async () => {
    const { repo } = await project()
    await withDefaultBranch(repo)
    await writeFile(join(repo, 'notes.md'), 'hello\n')
    const opened = await open(repo, { maxDiffBytes: 1 })

    await expect(reader(opened).until(ready)).resolves.toMatchObject({ checkout: { state: 'ready' }, local: null })
  })

  it('reads the changes of a scope and the new side of a file', async () => {
    const { repo } = await project()
    await withDefaultBranch(repo)
    await writeFile(join(repo, 'tracked.txt'), 'initial\nmore\n')
    await writeFile(join(repo, 'notes.md'), 'hello\n')
    const opened = await open(repo)

    const diff = await opened.ctx.forgePanel.localDiff(opened.session, { kind: 'branch', base: null, commits: null }, signal)
    expect(diff.base).toBe('origin/main')
    expect(diff.files.map(file => [file.path, file.status, file.untracked])).toEqual([['tracked.txt', 'modified', false], ['notes.md', 'added', true]])
    await expect(opened.ctx.forgePanel.localDiff(opened.session, { kind: 'staged' }, signal)).resolves.toEqual({ base: null, files: [], omitted: 0 })
    await expect(opened.ctx.forgePanel.localText(opened.session, { kind: 'unstaged' }, 'tracked.txt', signal)).resolves.toBe('initial\nmore\n')
  })

  it('writes the checkout of a read-only Session, reports a stale write by code, and measures the branch scope again', async () => {
    const { repo } = await project()
    await withDefaultBranch(repo)
    await writeFile(join(repo, 'tracked.txt'), 'initial\nmore\n')
    await writeFile(join(repo, 'notes.md'), 'hello\n')
    const opened = await open(repo)
    // The access mode bounds the Agent; the write is the caller's own.
    setSandboxMode(opened.session, 'read-only')
    const follower = reader(opened)
    await follower.until(state => state.local?.files.length === 2)
    const { files } = await opened.ctx.forgePanel.localDiff(opened.session, { kind: 'unstaged' }, signal)
    const [tracked] = files.map(file => ({ path: file.path, digest: file.digest })) as [ForgeLocalWriteFile]

    await expect(opened.ctx.forgePanel.localWrite(opened.session, { kind: 'stage', files: [{ ...tracked, digest: 'other' }] }, signal))
      .rejects.toMatchObject({ code: 'forgePanel/local-stale', message: 'tracked.txt changed since it was read' })
    await expect(opened.ctx.forgePanel.localWrite(opened.session, { kind: 'unstage', paths: ['../outside'] }, signal))
      .rejects.toThrow('is not a path inside the checkout')

    const { undo } = await opened.ctx.forgePanel.localWrite(opened.session, { kind: 'stage', files: [tracked] }, signal)
    expect(undo).toMatch(/^[0-9a-f]{40}$/)
    await expect(opened.ctx.forgePanel.localDiff(opened.session, { kind: 'staged' }, signal)).resolves.toMatchObject({ files: [{ path: 'tracked.txt' }] })
    await opened.ctx.forgePanel.localWrite(opened.session, { kind: 'unstage', paths: ['tracked.txt'] }, signal)

    // The write is the only cause of the inspection that measures the restored file away.
    await expect(opened.ctx.forgePanel.localWrite(opened.session, { kind: 'restore', files: [tracked] }, signal)).resolves.toEqual({ undo: null })
    await expect(follower.until(state => state.local?.files.length === 1)).resolves.toMatchObject({ local: { files: [{ path: 'notes.md' }] } })
  })

  it('reports a deleted file whose path holds a directory by code', async () => {
    const { repo } = await project()
    await withDefaultBranch(repo)
    await rm(join(repo, 'tracked.txt'))
    await mkdir(join(repo, 'tracked.txt'))
    await writeFile(join(repo, 'tracked.txt', 'inner.md'), 'inner\n')
    const opened = await open(repo)
    const { files } = await opened.ctx.forgePanel.localDiff(opened.session, { kind: 'unstaged' }, signal)
    const deleted = files.filter(file => file.path === 'tracked.txt').map(file => ({ path: file.path, digest: file.digest }))

    await expect(opened.ctx.forgePanel.localWrite(opened.session, { kind: 'restore', files: deleted }, signal))
      .rejects.toMatchObject({ code: 'forgePanel/local-path-replaced', message: 'tracked.txt is a directory now; stage or restore the files in it instead' })
    await expect(access(join(repo, 'tracked.txt', 'inner.md'))).resolves.toBeUndefined()
  })

  it('compares the branch scope with a chosen base branch and lists the branches it can choose', async () => {
    const { repo } = await project()
    await withDefaultBranch(repo)
    await writeFile(join(repo, 'feature.txt'), 'feature\n')
    await git(repo, 'add', 'feature.txt')
    await git(repo, 'commit', '--quiet', '-m', 'feature')
    await git(repo, 'branch', 'topic')
    await writeFile(join(repo, 'notes.md'), 'hello\n')
    const opened = await open(repo)
    const paths = (diff: ForgeLocalDiff): string[] => diff.files.map(file => file.path)

    const automatic = await opened.ctx.forgePanel.localDiff(opened.session, { kind: 'branch', base: null, commits: null }, signal)
    expect([automatic.base, paths(automatic)]).toEqual(['origin/main', ['feature.txt', 'notes.md']])
    const chosen = await opened.ctx.forgePanel.localDiff(opened.session, { kind: 'branch', base: 'refs/heads/topic', commits: null }, signal)
    expect([chosen.base, paths(chosen)]).toEqual(['topic', ['notes.md']])
    await expect(opened.ctx.forgePanel.diffBases(opened.session, null, '', signal)).resolves.toEqual({
      automatic: { name: 'origin/main', worktree: false },
      remote: [{ ref: 'refs/remotes/origin/main', name: 'origin/main' }],
      local: [{ ref: 'refs/heads/topic', name: 'topic' }],
    })
    await expect(opened.ctx.forgePanel.localDiff(opened.session, { kind: 'branch', base: 'refs/heads/gone', commits: null }, signal))
      .rejects.toMatchObject({ code: 'forgePanel/base-missing' })

    const outside = await open(await plain())
    await expect(outside.ctx.forgePanel.diffBases(outside.session, null, '', signal)).rejects.toMatchObject({ code: 'forgePanel/not-a-checkout' })
  })

  it('lists the commits of the branch scope and reads chosen ones', async () => {
    const { repo } = await project()
    await withDefaultBranch(repo)
    for (const name of ['one', 'two', 'three']) {
      await writeFile(join(repo, `${name}.txt`), `${name}\n`)
      await git(repo, 'add', `${name}.txt`)
      await git(repo, 'commit', '--quiet', '-m', name)
    }
    await git(repo, 'branch', 'topic', 'HEAD~1')
    await writeFile(join(repo, 'notes.md'), 'hello\n')
    const opened = await open(repo, { maxCommits: 2 })

    const listed = await opened.ctx.forgePanel.localCommits(opened.session, null, null, signal)
    expect(listed).toMatchObject({ truncated: true, headSha: await git(repo, 'rev-parse', 'HEAD') })
    expect(listed.commits.map(commit => commit.title)).toEqual(['two', 'three'])
    await expect(opened.ctx.forgePanel.localCommits(opened.session, null, 'refs/heads/topic', signal))
      .resolves.toMatchObject({ truncated: false, commits: [{ title: 'three' }] })
    const [two, three] = listed.commits.map(commit => commit.sha)
    const chosen = await opened.ctx.forgePanel.localDiff(opened.session,
      { kind: 'branch', base: null, commits: { from: two ?? '', to: three ?? '' } }, signal)
    expect(chosen.files.map(file => file.path)).toEqual(['three.txt', 'two.txt'])
    await expect(opened.ctx.forgePanel.localText(opened.session,
      { kind: 'branch', base: null, commits: { from: two ?? '', to: two ?? '' } }, 'two.txt', signal)).resolves.toBe('two\n')
    await expect(opened.ctx.forgePanel.localDiff(opened.session,
      { kind: 'branch', base: 'refs/heads/topic', commits: { from: two ?? '', to: three ?? '' } }, signal))
      .rejects.toMatchObject({ code: 'forgePanel/commits-missing' })
    await expect(opened.ctx.forgePanel.localCommits(opened.session, null, 'refs/heads/gone', signal)).rejects.toMatchObject({ code: 'forgePanel/base-missing' })
    // A merged side branch lists its commit beside the branch's own, so a run across them is refused.
    await git(repo, 'checkout', '--quiet', '-b', 'side', 'origin/main')
    await writeFile(join(repo, 'side.txt'), 'side\n')
    await git(repo, 'add', 'side.txt')
    await git(repo, 'commit', '--quiet', '-m', 'side')
    await git(repo, 'checkout', '--quiet', '-')
    await git(repo, 'merge', '--quiet', '--no-ff', '--no-edit', 'side')
    const order = (await git(repo, 'log', '--topo-order', '--reverse', '--format=%H %P', 'origin/main..HEAD')).split('\n').map(line => line.split(' '))
    const leaving = order.findIndex(([, parent], index) => index > 0 && parent !== order[index - 1]?.[0])
    await expect(opened.ctx.forgePanel.localDiff(opened.session,
      { kind: 'branch', base: null, commits: { from: order[leaving - 1]?.[0] ?? '', to: order[leaving]?.[0] ?? '' } }, signal))
      .rejects.toMatchObject({ code: 'forgePanel/commits-not-linear' })

    const unrelated = await project()
    const lonely = await open(unrelated.repo)
    await expect(lonely.ctx.forgePanel.localCommits(lonely.session, null, null, signal)).rejects.toMatchObject({ code: 'forgePanel/no-fork-point' })
    const outside = await open(await plain())
    await expect(outside.ctx.forgePanel.localCommits(outside.session, null, null, signal)).rejects.toMatchObject({ code: 'forgePanel/not-a-checkout' })
  })

  it('lists more refs than other Git output may print, up to maxDiffBytes', async () => {
    const { repo } = await project()
    await withDefaultBranch(repo)
    for (let index = 0; index < 40; index += 1) await git(repo, 'update-ref', `refs/remotes/origin/a-long-branch-name-${index}`, 'HEAD')
    const listing = await git(repo, 'for-each-ref', 'refs/remotes/')
    expect(listing.length).toBeGreaterThan(1024)

    const limited = await open(repo, { maxOutputBytes: 1024, maxBranches: 3 })
    await expect(limited.ctx.forgePanel.diffBases(limited.session, null, '', signal)).resolves.toMatchObject({ remote: { length: 3 } })
    await expect(limited.ctx.forgePanel.diffBases(limited.session, null, 'name-39', signal)).resolves.toMatchObject({
      remote: [{ name: 'origin/a-long-branch-name-39' }],
    })

    const refused = await open(repo, { maxOutputBytes: 1024, maxDiffBytes: 1024 })
    await expect(refused.ctx.forgePanel.diffBases(refused.session, null, '', signal)).rejects.toBeInstanceOf(GitOutputTooLarge)
  })

  it('reports a directory outside a checkout, a branch without a fork point, and a diff over the limit', async () => {
    const outside = await open(await plain())
    await expect(outside.ctx.forgePanel.localDiff(outside.session, { kind: 'unstaged' }, signal)).rejects.toMatchObject({ code: 'forgePanel/not-a-checkout' })
    await expect(outside.ctx.forgePanel.localText(outside.session, { kind: 'unstaged' }, 'a.txt', signal))
      .rejects.toMatchObject({ code: 'forgePanel/not-a-checkout' })

    const { repo } = await project()
    await writeFile(join(repo, 'tracked.txt'), 'x\n'.repeat(2000))
    const opened = await open(repo, { maxDiffBytes: 1024 })
    await expect(opened.ctx.forgePanel.localDiff(opened.session, { kind: 'branch', base: null, commits: null }, signal)).rejects.toMatchObject({ code: 'forgePanel/no-fork-point' })
    await expect(opened.ctx.forgePanel.localDiff(opened.session, { kind: 'unstaged' }, signal)).rejects.toMatchObject({ code: 'forgePanel/diff-too-large' })
    await expect(opened.ctx.forgePanel.localText(opened.session, { kind: 'unstaged' }, 'tracked.txt', signal))
      .rejects.toMatchObject({ code: 'forgePanel/diff-too-large' })
    await expect(opened.ctx.forgePanel.localText(opened.session, { kind: 'unstaged' }, '../outside.txt', signal))
      .rejects.toThrow('is not a path inside the checkout')
  })
})

describe('forgePanel complete checks', () => {
  it('reads only visible bindings and refuses a different head without changing polling state', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    await reader(opened).until(state => ready(state) && polled(state, pullUrl(7)))
    const target = opened.provider.changeRequestFromUrl(pullUrl(7))!
    const original = snapshot(target)
    const complete = vi.fn(async () => original)
    Object.assign(opened.provider, { fetchChecks: complete })
    await expect(opened.ctx.forgePanel.changeRequestChecks(opened.session, pullUrl(7), original.headSha, signal)).resolves.toEqual(original)
    await expect(opened.ctx.forgePanel.changeRequestChecks(opened.session, pullUrl(8), original.headSha, signal))
      .rejects.toMatchObject({ code: 'forgePanel/not-bound' })
    expect(complete).toHaveBeenCalledTimes(1)
    await expect(opened.ctx.forgePanel.changeRequestChecks(opened.session, pullUrl(7), 'b'.repeat(40), signal))
      .rejects.toMatchObject({ code: 'forgePanel/stale-head' })
    Object.assign(opened.provider, { fetchChecks: async () => ({ code: 'too-large', message: 'Checks exceed limit' }) })
    await expect(opened.ctx.forgePanel.changeRequestChecks(opened.session, pullUrl(7), original.headSha, signal))
      .rejects.toMatchObject({ code: 'forgePanel/checks-failed', message: 'Checks exceed limit' })
  })
})

describe('forgePanel change request diffs', () => {
  const PATCH = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n'

  it('reads the diff at the head of the latest status, with file pages and the commits the checkout has beyond it', async () => {
    const { repo } = await project()
    await git(repo, 'checkout', '--quiet', '-b', 'feat')
    const head = await git(repo, 'rev-parse', 'HEAD')
    await commitAt(repo, 'later.txt', '2026-03-01T00:00:00Z')
    const opened = await open(repo)
    opened.provider.overrides.set(7, { headSha: head, headBranch: 'feat' })
    opened.provider.patches.set(7, PATCH)
    opened.provider.texts.set(`${head}:src/a.ts`, 'new\n')
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    await reader(opened).until(state => polled(state, pullUrl(7)))

    const diff = await opened.ctx.forgePanel.changeRequestDiff(opened.session, pullUrl(7), null, signal)
    expect(diff).toMatchObject({ headSha: head, localAhead: 1, fileUrls: { 'src/a.ts': `${pullUrl(7)}/files/${head}/src/a.ts` } })
    expect(diff.files.map(file => [file.path, file.additions, file.deletions])).toEqual([['src/a.ts', 1, 1]])
    await expect(opened.ctx.forgePanel.changeRequestText(opened.session, pullUrl(7), head, 'src/a.ts', signal)).resolves.toBe('new\n')
  })

  it('counts no commits beyond the head when Git cannot answer', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    opened.provider.patches.set(7, PATCH)
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    await reader(opened).until(state => polled(state, pullUrl(7)))
    opened.sandbox.failure = new Error('sandbox unavailable')

    await expect(opened.ctx.forgePanel.changeRequestDiff(opened.session, pullUrl(7), null, signal))
      .resolves.toMatchObject({ localAhead: null })
  })

  it('downloads a diff once per head commit and base branch for every Session, keeping no failed read', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    const follower = reader(opened)
    await follower.until(state => polled(state, pullUrl(7)))
    const paths = async (session: Session = opened.session): Promise<string[]> =>
      (await opened.ctx.forgePanel.changeRequestDiff(session, pullUrl(7), null, signal)).files.map(file => file.path)
    const moved = async (snapshot: { headSha: string; baseBranch: string }): Promise<void> => {
      opened.provider.overrides.set(7, snapshot)
      await opened.ctx.forgePanel.refresh(opened.session.id, signal)
      await follower.until(state => state.changeRequests[0]?.snapshot?.baseBranch === snapshot.baseBranch
        && state.changeRequests[0].snapshot.headSha === snapshot.headSha)
    }

    await expect(paths()).rejects.toMatchObject({ code: 'forgePanel/diff-failed', message: 'no diff of #7' })
    opened.provider.patches.set(7, PATCH)
    await expect(paths()).resolves.toEqual(['src/a.ts'])
    opened.provider.patches.set(7, PATCH.replaceAll('src/a.ts', 'src/b.ts'))
    await expect(paths()).resolves.toEqual(['src/a.ts'])
    const other = await createLiveSession(opened.ctx, { id: brandString<SessionId>('forge-panel-other'), meta: { cwd: repo } })
    opened.ctx.forgeSession.track(other, pullUrl(7))
    await expect(paths(other)).resolves.toEqual(['src/a.ts'])
    expect(opened.provider.diffs).toEqual([7, 7])

    await moved({ headSha: 'b'.repeat(40), baseBranch: 'main' })
    await expect(paths()).resolves.toEqual(['src/b.ts'])
    await moved({ headSha: 'b'.repeat(40), baseBranch: 'release' })
    opened.provider.patches.set(7, PATCH)
    await expect(paths()).resolves.toEqual(['src/a.ts'])
    expect(opened.provider.diffs).toEqual([7, 7, 7, 7])
  })

  it('classifies files by the root .gitattributes at the head and refuses attributes the host does not provide', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const head = 'a'.repeat(40)
    opened.provider.patches.set(7, `${PATCH}${PATCH.replaceAll('src/a.ts', 'gen/b.ts')}${PATCH.replaceAll('src/a.ts', 'src/a.spec.ts')}`)
    opened.provider.texts.set(`${head}:.gitattributes`, 'gen/** linguist-generated\n')
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    await reader(opened).until(state => polled(state, pullUrl(7)))

    const diff = await opened.ctx.forgePanel.changeRequestDiff(opened.session, pullUrl(7), null, signal)
    expect(diff.files.map(file => [file.path, file.layer])).toEqual([['src/a.ts', 'implementation'], ['gen/b.ts', 'test'], ['src/a.spec.ts', 'test']])

    const other = await open(repo)
    other.provider.patches.set(7, PATCH)
    other.provider.texts.set(`${head}:.gitattributes`, { code: 'unavailable', message: 'down' })
    shellTurn(other.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    await reader(other).until(state => polled(state, pullUrl(7)))
    await expect(other.ctx.forgePanel.changeRequestDiff(other.session, pullUrl(7), null, signal))
      .rejects.toMatchObject({ code: 'forgePanel/diff-failed', message: 'down' })
  })

  it('reads the patch and the .gitattributes together, and reports the patch\'s failure before the attributes failure', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    await reader(opened).until(state => polled(state, pullUrl(7)))
    const read = async (): Promise<unknown> => await opened.ctx.forgePanel.changeRequestDiff(opened.session, pullUrl(7), null, signal)
    const cancelled: string[] = []
    // The patch read ends only after the attributes read has failed, so the attributes failure always comes first.
    let attributesFailed = Promise.withResolvers<undefined>()
    const later = <T>(value: T) => async (): Promise<T> => {
      await attributesFailed.promise
      return value
    }

    // Failed reads are not kept, so each case reads again.
    const diff = vi.spyOn(opened.provider, 'diff').mockImplementation(later<string | ForgeFailure>({ code: 'too-large', message: 'diff over 300 files' }))
    const text = vi.spyOn(opened.provider, 'fileText').mockImplementation(async () => {
      attributesFailed.resolve(undefined)
      return { code: 'unavailable', message: 'attributes down' }
    })
    await expect(read()).rejects.toMatchObject({ code: 'forgePanel/diff-too-large', message: 'diff over 300 files' })
    attributesFailed = Promise.withResolvers()
    diff.mockImplementation(later<string | ForgeFailure>({ code: 'stale', message: 'head moved' }))
    await expect(read()).rejects.toMatchObject({ code: 'forgePanel/stale-head', message: 'head moved' })
    attributesFailed = Promise.withResolvers()
    diff.mockImplementation(later<string | ForgeFailure>(PATCH))
    await expect(read()).rejects.toMatchObject({ code: 'forgePanel/diff-failed', message: 'attributes down' })

    // A failed patch read cancels the attributes read it no longer needs.
    diff.mockResolvedValue({ code: 'unavailable', message: 'patch down' })
    text.mockImplementation(async (_ref, _commit, _path, operation) => {
      await new Promise((resolve) => { operation.addEventListener('abort', resolve, { once: true }) })
      cancelled.push('attributes')
      throw operation.reason
    })
    await expect(read()).rejects.toMatchObject({ code: 'forgePanel/diff-failed', message: 'patch down' })
    expect(cancelled).toEqual(['attributes'])

    // The patch read finishes only once the attributes read has started, so reading them one after the other never ends.
    const attributesStarted = Promise.withResolvers<undefined>()
    diff.mockImplementation(async () => {
      await attributesStarted.promise
      return PATCH
    })
    text.mockImplementation(async () => {
      attributesStarted.resolve(undefined)
      return 'src/** linguist-generated\n'
    })
    await expect(read()).resolves.toMatchObject({ files: [{ path: 'src/a.ts', layer: 'test' }] })
  })

  it('lists the commits of a change request and reads consecutive ones from the first one\'s parent', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const sha = (n: number): string => String(n).repeat(40)
    const commit = (n: number, parent: string | null) => ({ sha: sha(n), parent, title: `c${n}`, author: 'octo', authoredAt: '2026-10-09T00:00:00Z' })
    const list = { headSha: sha(3), truncated: false, commits: [commit(1, null), commit(2, sha(1)), commit(3, sha(2))] }
    opened.provider.commitLists.set(7, list)
    opened.provider.comparisons.set(`${sha(1)}..${sha(3)}`, PATCH)
    opened.provider.texts.set(`${sha(3)}:.gitattributes`, 'src/** linguist-generated\n')
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    await reader(opened).until(state => polled(state, pullUrl(7)))
    const read = (from: number, to: number) =>
      opened.ctx.forgePanel.changeRequestDiff(opened.session, pullUrl(7), { from: sha(from), to: sha(to) }, signal)

    await expect(opened.ctx.forgePanel.changeRequestCommits(opened.session, pullUrl(7), signal)).resolves.toEqual(list)
    await expect(read(2, 3)).resolves.toEqual({
      headSha: sha(3), localAhead: null, fileUrls: { 'src/a.ts': `${pullUrl(7)}/files/${sha(3)}/src/a.ts` },
      files: [expect.objectContaining({ path: 'src/a.ts', layer: 'test' })],
    })
    expect(opened.provider.diffs).toEqual([])
    await expect(read(1, 1)).rejects.toMatchObject({ code: 'forgePanel/diff-failed', message: 'The first chosen commit has no parent to compare with' })
    await expect(read(3, 2)).rejects.toMatchObject({ code: 'forgePanel/commits-missing' })
    await expect(read(4, 3)).rejects.toMatchObject({ code: 'forgePanel/commits-missing' })
    // A commit of another branch listed between two others leaves the run of first parents.
    opened.provider.commitLists.set(7, { ...list, commits: [commit(1, null), commit(2, sha(1)), commit(5, sha(1)), commit(3, sha(2))] })
    await expect(read(2, 5)).rejects.toMatchObject({ code: 'forgePanel/commits-not-linear' })
    opened.provider.commitLists.set(7, list)
    await expect(read(3, 3)).rejects.toMatchObject({ code: 'forgePanel/diff-failed', message: `no comparison ${sha(2)}..${sha(3)}` })
    opened.provider.comparisons.set(`${sha(2)}..${sha(3)}`, { code: 'too-large', message: 'too many files' })
    await expect(read(3, 3)).rejects.toMatchObject({ code: 'forgePanel/diff-too-large' })

    opened.provider.commitLists.set(7, { code: 'unavailable', message: 'down' })
    await expect(opened.ctx.forgePanel.changeRequestCommits(opened.session, pullUrl(7), signal)).rejects.toMatchObject({ code: 'forgePanel/diff-failed' })
    await expect(read(2, 3)).rejects.toMatchObject({ code: 'forgePanel/diff-failed', message: 'down' })
    delete opened.provider.commits
    await expect(opened.ctx.forgePanel.changeRequestCommits(opened.session, pullUrl(7), signal)).resolves.toBeNull()
    await expect(read(2, 3)).rejects.toMatchObject({ code: 'forgePanel/diff-failed', message: 'The code host provider does not read commits' })
    await expect(opened.ctx.forgePanel.changeRequestCommits(opened.session, pullUrl(9), signal)).rejects.toMatchObject({ code: 'forgePanel/not-bound' })
  })

  it('reads a change request up to a commit from the merge base of its base commit, whether or not it lists the commit', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const sha = (n: number): string => String(n).repeat(40)
    const [BASE, FORK, GONE] = [sha(4), sha(5), sha(6)]
    opened.provider.overrides.set(7, { baseSha: BASE })
    const mergeBase = vi.fn<(ref: unknown, base: string, head: string, signal: AbortSignal) => Promise<string | ForgeFailure>>(
      async () => FORK)
    Object.assign(opened.provider, { mergeBase })
    // No commit list holds the commit: its branch was rewritten after the commit was reviewed.
    opened.provider.comparisons.set(`${FORK}..${GONE}`, PATCH)
    opened.provider.texts.set(`${GONE}:.gitattributes`, 'src/** linguist-generated\n')
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    shellTurn(opened.session, 2, [{ callId: 'other', command: 'gh pr create --fill', output: `${pullUrl(8)}\n` }])
    await reader(opened).until(state => polled(state, pullUrl(7)) && polled(state, pullUrl(8)))
    const read = (upTo: string, number = 7) => opened.ctx.forgePanel.changeRequestDiff(opened.session, pullUrl(number), { upTo }, signal)

    await expect(read(GONE)).resolves.toEqual({
      headSha: GONE, localAhead: null, fileUrls: { 'src/a.ts': `${pullUrl(7)}/files/${GONE}/src/a.ts` },
      files: [expect.objectContaining({ path: 'src/a.ts', layer: 'test' })],
    })
    expect(mergeBase).toHaveBeenCalledWith(expect.objectContaining({ number: 7 }), BASE, GONE, expect.any(AbortSignal))
    expect(opened.provider.diffs).toEqual([])
    // The review page reads the same changes without a Session.
    await expect(opened.ctx.forgePanel.reviewDiff(pullUrl(7), { upTo: GONE }, signal)).resolves.toMatchObject({ headSha: GONE })
    await expect(read('4f0ed34')).rejects.toMatchObject({ code: 'forgePanel/commits-missing' })
    // A host without the commit answers not found to the comparison, or already to the merge base read.
    await expect(read(sha(9))).rejects.toMatchObject({ code: 'forgePanel/commits-missing', message: `no comparison ${FORK}..${sha(9)}` })
    mergeBase.mockResolvedValueOnce({ code: 'not-found', message: 'no such commit' })
    await expect(read(sha(9))).rejects.toMatchObject({ code: 'forgePanel/commits-missing', message: 'no such commit' })
    // Any other refusal of either read may pass, so the commit is not reported missing.
    mergeBase.mockResolvedValueOnce({ code: 'unsupported', message: 'no merge bases' })
    await expect(read(GONE)).rejects.toMatchObject({ code: 'forgePanel/diff-failed', message: 'no merge bases' })
    opened.provider.comparisons.set(`${FORK}..${sha(9)}`, { code: 'unavailable', message: 'down' })
    await expect(read(sha(9))).rejects.toMatchObject({ code: 'forgePanel/diff-failed', message: 'down' })
    // A status without a base commit has nothing to compare the commit with.
    await expect(read(GONE, 8)).rejects.toMatchObject({
      code: 'forgePanel/diff-failed', message: 'The code host provider reports no base commit to compare from',
    })
  })

  it('never labels a diff read after a push with the head of the earlier status', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const [polledHead, pushedHead] = ['a'.repeat(40), 'b'.repeat(40)]
    const patches = new Map([[polledHead, PATCH], [pushedHead, PATCH.replaceAll('src/a.ts', 'src/b.ts')]])
    // The host serves the head of the moment it answers, as GitHub's pull request diff does.
    let hostHead = polledHead
    const reads: string[] = []
    Object.assign(opened.provider, {
      diff: async (_ref: unknown, headSha: string): Promise<string | ForgeFailure> => {
        reads.push(headSha)
        return headSha === hostHead ? patches.get(hostHead)! : { code: 'stale', message: `head moved to ${hostHead}` }
      },
    })
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    const follower = reader(opened)
    await follower.until(state => polled(state, pullUrl(7)))
    hostHead = pushedHead
    opened.provider.overrides.set(7, { headSha: pushedHead })
    const fetches = opened.provider.fetches.length

    await expect(opened.ctx.forgePanel.changeRequestDiff(opened.session, pullUrl(7), null, signal))
      .rejects.toMatchObject({ code: 'forgePanel/stale-head', message: `head moved to ${pushedHead}` })
    // The refused read polls again at once, without waiting for the idle interval.
    await follower.until(state => state.changeRequests[0]?.snapshot?.headSha === pushedHead)
    expect(opened.provider.fetches.length).toBe(fetches + 1)
    const diff = await opened.ctx.forgePanel.changeRequestDiff(opened.session, pullUrl(7), null, signal)
    expect([diff.headSha, diff.files.map(file => file.path)]).toEqual([pushedHead, ['src/b.ts']])
    expect(reads).toEqual([polledHead, pushedHead])
  })

  it('reports a diff or file over a size limit as too large', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const head = 'a'.repeat(40)
    opened.provider.patches.set(7, { code: 'too-large', message: 'the diff exceeded the maximum number of files (300)' })
    opened.provider.texts.set(`${head}:big.bin`, { code: 'too-large', message: 'big.bin is too large to fetch' })
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    await reader(opened).until(state => polled(state, pullUrl(7)))

    await expect(opened.ctx.forgePanel.changeRequestDiff(opened.session, pullUrl(7), null, signal))
      .rejects.toMatchObject({ code: 'forgePanel/diff-too-large', message: 'the diff exceeded the maximum number of files (300)' })
    await expect(opened.ctx.forgePanel.changeRequestText(opened.session, pullUrl(7), head, 'big.bin', signal))
      .rejects.toMatchObject({ code: 'forgePanel/diff-too-large', message: 'big.bin is too large to fetch' })
  })

  it('reports an unbound change request, one not read yet, and a diff or file the host does not provide', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    opened.provider.failures.set(8, { code: 'unavailable', message: 'down' })
    shellTurn(opened.session, 1, [
      { callId: 'seven', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` },
      { callId: 'eight', command: 'gh pr create --fill', output: `${pullUrl(8)}\n` },
    ])
    await reader(opened).until(state => polled(state, pullUrl(7)) && failing(state, pullUrl(8)))

    await expect(opened.ctx.forgePanel.changeRequestDiff(opened.session, pullUrl(9), null, signal)).rejects.toMatchObject({ code: 'forgePanel/not-bound' })
    await expect(opened.ctx.forgePanel.changeRequestDiff(opened.session, pullUrl(8), null, signal))
      .rejects.toMatchObject({ code: 'forgePanel/diff-failed', message: 'The change request status has not been read yet' })
    await expect(opened.ctx.forgePanel.changeRequestDiff(opened.session, pullUrl(7), null, signal))
      .rejects.toMatchObject({ code: 'forgePanel/diff-failed', message: 'no diff of #7' })
    await expect(opened.ctx.forgePanel.changeRequestText(opened.session, pullUrl(7), 'a'.repeat(40), 'gone.ts', signal))
      .rejects.toMatchObject({ code: 'forgePanel/diff-failed', message: `no gone.ts at ${'a'.repeat(40)}` })
  })
})

describe('forgePanel worktree blockers', () => {
  it('recovers checkout inspection when the Session switches to full access on a host without a sandbox', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    opened.sandbox.failure = new Error('sandbox unavailable')
    const follower = reader(opened)
    await follower.until(state => state.checkout.state === 'failed')

    setSandboxMode(opened.session, 'danger-full-access')
    const full = await follower.next(ready)
    expect(full.checkout).toMatchObject({ state: 'ready', checkout: { root: repo, branch: 'main' } })

    setSandboxMode(opened.session, 'workspace-write')
    await expect(follower.next(state => state.checkout.state === 'failed')).resolves.toMatchObject({
      checkout: { state: 'failed', message: 'sandbox unavailable' },
    })
  })

  it('reinspects when the sandbox mode changes, and blocks a worktree while the Session is read-only', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)

    setSandboxMode(opened.session, 'read-only')
    const readOnly = await follower.next(state => state.worktree.blocker !== null)
    setSandboxMode(opened.session, 'workspace-write')
    const writable = await follower.next(state => state.worktree.blocker !== 'read-only')

    expect(readOnly.worktree).toEqual({ ...UNAVAILABLE, blocker: 'read-only' })
    expect(readOnly.checkout).toEqual({ state: 'ready', checkout: { root: repo, branch: 'main', linked: false, commit: COMMIT } })
    expect(writable.worktree).toEqual(UNAVAILABLE)
  })

  it.each([
    ['a linked worktree whose shared Git directory lies outside it', async (root: string, repo: string): Promise<string> => {
      const linked = join(root, 'linked')
      await git(repo, 'worktree', 'add', '-b', 'feat', linked)
      return linked
    }],
    ['a subdirectory of its checkout', async (_root: string, repo: string): Promise<string> => {
      const nested = join(repo, 'src')
      await mkdir(nested)
      return nested
    }],
  ])('blocks a worktree for a Session rooted in %s until the Session gets full access', async (_label, place) => {
    const { root, repo } = await project()
    const opened = await open(await place(root, repo))
    const follower = reader(opened)

    const blocked = await follower.until(ready)
    setSandboxMode(opened.session, 'danger-full-access')
    const unblocked = await follower.next(state => state.worktree.blocker !== 'outside-writable-root')

    expect(blocked.repository).toEqual(demo)
    expect(blocked.worktree.blocker).toBe('outside-writable-root')
    expect(unblocked.worktree.blocker).toBeNull()
  })

  it('offers a worktree from a linked checkout while the Session\'s policy grants its shared Git directory', async () => {
    const { root, repo } = await project()
    const linked = join(root, 'linked')
    await git(repo, 'worktree', 'add', '-b', 'feat', linked)
    const opened = await open(linked)
    const follower = reader(opened)
    const blocked = await follower.until(ready)

    const revoke = opened.ctx.sandboxPolicy.registerWritableRoot(opened.session, join(repo, '.git'))
    shellTurn(opened.session, 1, [{ callId: 'first', command: 'true', output: '' }])
    const granted = await follower.next(state => state.worktree.blocker !== 'outside-writable-root')
    revoke()
    shellTurn(opened.session, 2, [{ callId: 'second', command: 'true', output: '' }])
    const revoked = await follower.next(state => state.worktree.blocker !== null)

    expect(blocked.worktree.blocker).toBe('outside-writable-root')
    expect(granted.worktree.blocker).toBeNull()
    expect(revoked.worktree.blocker).toBe('outside-writable-root')
  })

  it('offers a worktree from a linked checkout when the worktree service is mounted, whose linked-worktree grant covers the shared Git directory', async () => {
    const { root, repo } = await project()
    const linked = join(root, 'linked')
    await git(repo, 'worktree', 'add', '-b', 'feat', linked)
    const opened = await open(linked, {}, { worktrees: true })

    const state = await reader(opened).until(ready)

    // The grant is registered at Agent creation, before the panel's first inspection; Windows gets none.
    expect(state.checkout).toMatchObject({ state: 'ready', checkout: { root: linked, branch: 'feat', linked: true } })
    expect(state.worktree.blocker).toBe(process.platform === 'win32' ? 'outside-writable-root' : null)
  })

  it('shows no blocker after an inspection fails', async () => {
    const opened = await open(await plain())
    const follower = reader(opened)
    await follower.until(state => state.worktree.blocker === 'not-git')

    opened.sandbox.failure = new Error('sandbox unavailable')
    await opened.ctx.forgePanel.refresh(opened.session.id, signal)

    await expect(follower.next(state => state.checkout.state === 'failed')).resolves.toMatchObject({ worktree: { blocker: null } })
  })
})

describe('forgePanel worktree requests', () => {
  it('publishes worktree requests and withdrawals until the first turn starts', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const follower = reader(opened)
    await follower.until(ready)

    await opened.ctx.forgePanel.requestWorktree(opened.session, null, null, signal)
    const requested = await follower.next(() => true)
    await opened.ctx.forgePanel.requestWorktree(opened.session, 'main', null, signal)
    const replaced = await follower.next(() => true)
    await opened.ctx.forgePanel.cancelWorktree(opened.session, signal)
    const withdrawn = await follower.next(() => true)
    startTurn(opened.session, 1)
    const started = await follower.next(() => true)

    const editable = { ...UNAVAILABLE, editable: true }
    expect(follower.states[0]?.worktree).toEqual(editable)
    expect(requested.worktree).toEqual({ ...editable, request: { from: null, name: null } })
    expect(replaced.worktree).toEqual({ ...editable, request: { from: 'main', name: null } })
    expect(withdrawn.worktree).toEqual(editable)
    expect(started.worktree).toEqual(UNAVAILABLE)
    expect(opened.records).toEqual([{ action: 'request', from: null }, { action: 'request', from: 'main' }, { action: 'cancel' }])
  })

  it('withdraws only an open request', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })

    await opened.ctx.forgePanel.cancelWorktree(opened.session, signal)
    await opened.ctx.forgePanel.requestWorktree(opened.session, 'main', null, signal)
    await opened.ctx.forgePanel.cancelWorktree(opened.session, signal)
    await opened.ctx.forgePanel.cancelWorktree(opened.session, signal)

    expect(opened.records).toEqual([{ action: 'request', from: 'main' }, { action: 'cancel' }])
  })

  it('refuses worktree changes after the first turn starts', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    await opened.ctx.forgePanel.requestWorktree(opened.session, null, null, signal)
    startTurn(opened.session, 1)

    await expect(opened.ctx.forgePanel.requestWorktree(opened.session, 'main', null, signal)).rejects.toMatchObject({ code: 'forgePanel/session-started' })
    await expect(opened.ctx.forgePanel.cancelWorktree(opened.session, signal)).rejects.toMatchObject({ code: 'forgePanel/session-started' })
    expect(opened.records).toEqual([{ action: 'request', from: null }])
  })

  it('refuses worktree changes once the worktree exists, before any turn starts', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    await opened.ctx.forgePanel.requestWorktree(opened.session, null, null, signal)
    await proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [prompt('go')], decision: { kind: 'reject' } })

    await expect(opened.ctx.forgePanel.requestWorktree(opened.session, 'main', null, signal)).rejects.toMatchObject({ code: 'forgePanel/session-started' })
    await expect(opened.ctx.forgePanel.cancelWorktree(opened.session, signal)).rejects.toMatchObject({ code: 'forgePanel/session-started' })
    expect(worktreeState(opened)).toMatchObject({ request: { from: null, name: null }, locked: false, stepped: false, restoring: false })
    expect(opened.records).toEqual([{ action: 'request', from: null }])
    expect(opened.created).toHaveLength(1)
  })

  it('forwards the worktree service\'s cleanup state and answers null without the service', async () => {
    const { repo } = await project()
    const without = await open(repo)
    expect(await without.ctx.forgePanel.worktreeCleanup(without.session.id, null)).toBeNull()
    const opened = await open(repo, {}, { worktrees: true })
    expect(await opened.ctx.forgePanel.worktreeCleanup(opened.session.id, null)).toBeNull()
    vi.spyOn(opened.ctx.worktrees, 'cleanupOf').mockResolvedValue({ revision: 3, status: 'removed' })
    expect(await opened.ctx.forgePanel.worktreeCleanup(opened.session.id, 3)).toEqual({ revision: 3, status: 'removed' })
  })

  it('refuses worktree requests and restoration without a worktree service, and keeps a waiting message for the withdrawal', async () => {
    const { repo } = await project()
    const opened = await open(repo)

    await expect(opened.ctx.forgePanel.requestWorktree(opened.session, null, null, signal)).rejects.toMatchObject({ code: 'forgePanel/worktrees-unavailable' })
    expect(opened.records).toEqual([])
    appendPluginRecord(opened.session, WORKTREE_RECORD, { action: 'request', from: null })
    const follower = reader(opened)
    sendPrompt(opened.agent, 'first')
    const failed = await follower.until(state => state.worktree.failure !== null)
    expect(failed.worktree.failure).toEqual({ branch: null, from: null, fetch: false, phase: 'prepare', message: 'No worktree service is mounted', exists: false })
    // Withdrawing needs no worktree service, so the waiting message can go on.
    await opened.ctx.forgePanel.cancelWorktree(opened.session, signal)
    await opened.agent.whenIdle()
    expect(opened.agent.wakes).toBe(1)

    const worktree: ForgeSessionWorktree = {
      path: join(repo, '.agents', 'worktrees', 'dsh', '0a1b2c3d'), branch: 'dsh/0a1b2c3d', from: null, baseCommit: 'c'.repeat(40), repositoryRoot: repo,
    }
    recordWorktree(opened.session, worktree)
    await expect(opened.ctx.forgePanel.restoreWorktree(opened.session, signal)).rejects.toMatchObject({ code: 'forgePanel/worktrees-unavailable' })
    await expect(access(worktree.path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects an empty base branch', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })

    await expect(opened.ctx.forgePanel.requestWorktree(opened.session, '', null, signal)).rejects.toMatchObject({ code: 'forgePanel/invalid-branch' })
    expect(opened.records).toEqual([])
  })

  it('follows the Session into the worktree created at its first step', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const follower = reader(opened)
    await follower.until(ready)
    await opened.ctx.forgePanel.requestWorktree(opened.session, null, null, signal)

    startTurn(opened.session, 1)
    await proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [prompt('Fix the bug')] })
    startStep(opened.session, 1)

    const created = worktreeState(opened)?.created ?? null
    expect(created).not.toBeNull()
    const moved = await follower.until(state => state.directory === created?.path && state.checkout.state === 'ready' && state.worktree.created !== null)
    expect(moved).toEqual({
      directory: created?.path,
      checkout: { state: 'ready', checkout: { root: created?.path, branch: created?.branch, linked: true, commit: COMMIT } },
      repository: demo,
      readiness: { state: 'ready', message: null, signIn: null },
      changeRequests: [],
      worktree: { ...IN_WORKTREE, request: { from: null, name: null }, created },
      local: { base: created?.baseCommit.slice(0, 7), files: [] },
    })
    expect(opened.provider.probes).toEqual(['fake.test'])
  })

  it('publishes worktree facts only when they change', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)
    appendPluginRecord(opened.session, WORKTREE_RECORD, { action: 'request', from: null })
    await follower.next(state => state.worktree.request !== null)
    const pending = follower.next(() => true)
    let published = false
    void pending.then(() => { published = true }, () => undefined)

    startTurn(opened.session, 1)
    appendPluginRecord(opened.session, WORKTREE_RECORD, { action: 'request', from: '' })
    appendPluginRecord(opened.session, WORKTREE_RECORD, { action: 'request', from: 'main' })
    await settle()
    expect(published).toBe(false)

    const worktree: ForgeSessionWorktree = { path: join(repo, 'elsewhere'), branch: 'dsh/0a1b2c3d', from: null, baseCommit: 'c'.repeat(40), repositoryRoot: repo }
    appendPluginRecord(opened.session, WORKTREE_RECORD, { action: 'created', worktree })
    await expect(pending).resolves.toMatchObject({ worktree: { ...UNAVAILABLE, request: { from: null, name: null }, created: worktree } })

    const later = follower.next(() => true)
    let republished = false
    void later.then(() => { republished = true }, () => undefined)
    startStep(opened.session, 1)
    appendPluginRecord(opened.session, WORKTREE_RECORD, { action: 'created', worktree: { ...worktree, branch: 'dsh/ffffffff' } })
    await settle()
    expect(republished).toBe(false)
  })
})

describe('forgePanel named and remote-based worktrees', () => {
  /** Whether the checkout was inspected; a clone of a local path names no code host, so no sign-in state follows. */
  const inspected = (state: ForgePanelState): boolean => state.checkout.state === 'ready'

  /** A clone of a fresh repository, which then gains a commit the clone has not fetched. */
  async function behind(): Promise<{ repo: string; fetched: string }> {
    const { path, remove } = await scratch('dsh-forge-remote-')
    cleanups.push(remove)
    const upstream = await repository(path, 'upstream')
    const repo = join(path, 'clone')
    await git(path, 'clone', '--quiet', upstream, repo)
    return { repo, fetched: await commitAt(upstream, 'remote.txt', '2026-02-01T00:00:00Z') }
  }

  it('records a request that names its branch, and refuses an invalid or taken name without recording it', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    await git(repo, 'branch', 'taken')

    await expect(opened.ctx.forgePanel.requestWorktree(opened.session, 'refs/heads/main', 'fix/', signal))
      .rejects.toMatchObject({ code: 'forgePanel/invalid-name' })
    await expect(opened.ctx.forgePanel.requestWorktree(opened.session, 'refs/heads/main', 'taken', signal))
      .rejects.toMatchObject({ code: 'forgePanel/branch-exists' })
    expect(opened.records).toEqual([])
    await opened.ctx.forgePanel.requestWorktree(opened.session, 'refs/heads/main', 'fix/login', signal)

    expect(opened.records).toEqual([{ action: 'request', from: 'refs/heads/main', name: 'fix/login' }])
    expect(worktreeState(opened).request).toEqual({ from: 'refs/heads/main', name: 'fix/login' })
  })

  it('refuses a named request outside a checkout', async () => {
    const opened = await open(await plain(), {}, { worktrees: true })

    await expect(opened.ctx.forgePanel.requestWorktree(opened.session, null, 'fix/login', signal)).rejects.toMatchObject({ code: 'forgePanel/not-a-checkout' })
  })

  it('says a named attempt found its branch taken, and creates the worktree once the request names another branch', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const follower = reader(opened)
    await follower.until(ready)
    await opened.ctx.forgePanel.requestWorktree(opened.session, null, 'fix/login', signal)
    // The branch appears after the request was checked, as when another checkout creates it meanwhile.
    await git(repo, 'branch', 'fix/login')

    sendPrompt(opened.agent, 'first')
    const failed = await follower.until(state => state.worktree.failure !== null && state.worktree.creation === null)
    await opened.ctx.forgePanel.requestWorktree(opened.session, null, 'fix/login-2', signal)
    await opened.ctx.forgePanel.retryWorktree(opened.session, true, signal)
    await opened.agent.whenIdle()

    expect(failed.worktree.failure).toMatchObject({ branch: 'fix/login', phase: 'prepare', exists: true, fetch: false })
    expect(worktreeState(opened).created).toMatchObject({ branch: 'fix/login-2', from: null })
    expect(queued(opened)).toEqual(['first'])
  })

  it('fetches a remote base branch before creating the worktree from the fetched commit', async () => {
    const { repo, fetched } = await behind()
    const opened = await open(repo, {}, { worktrees: true })
    const follower = reader(opened)
    await follower.until(inspected)
    await opened.ctx.forgePanel.requestWorktree(opened.session, 'refs/remotes/origin/main', null, signal)

    sendPrompt(opened.agent, 'first')
    const fetching = await follower.until(state => state.worktree.creation?.phase === 'fetch')
    await opened.agent.whenIdle()

    expect(fetching.worktree.creation).toMatchObject({ from: 'refs/remotes/origin/main', fetch: true, held: true })
    expect(worktreeState(opened).created).toMatchObject({ from: 'refs/remotes/origin/main', baseCommit: fetched })
  })

  it('keeps the message waiting after a failed fetch, and starts from the last fetched commit when asked to skip the fetch', async () => {
    const { repo } = await behind()
    const last = await git(repo, 'rev-parse', 'refs/remotes/origin/main')
    await git(repo, 'remote', 'set-url', 'origin', join(repo, 'missing.git'))
    const opened = await open(repo, {}, { worktrees: true })
    const follower = reader(opened)
    await follower.until(inspected)
    await opened.ctx.forgePanel.requestWorktree(opened.session, 'refs/remotes/origin/main', null, signal)

    sendPrompt(opened.agent, 'first')
    const failed = await follower.until(state => state.worktree.failure !== null && state.worktree.creation === null)
    await opened.ctx.forgePanel.retryWorktree(opened.session, false, signal)
    const retrying = await follower.next(state => state.worktree.creation !== null)
    await opened.agent.whenIdle()

    expect(failed.worktree.failure).toMatchObject({ phase: 'fetch', fetch: true, exists: false, from: 'refs/remotes/origin/main' })
    expect(retrying.worktree.creation).toMatchObject({ phase: 'prepare', fetch: false })
    expect(worktreeState(opened).created).toMatchObject({ baseCommit: last })
  })
})

describe('forgePanel worktree creation while a message waits', () => {
  it('creates the requested worktree as Agent maintenance while the first message waits in the inbox, showing each step, then starts its turn', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const follower = reader(opened)
    await follower.until(ready)
    await opened.ctx.forgePanel.requestWorktree(opened.session, null, null, signal)
    const preparing = hold(opened.sandbox, 'check-ref-format')
    const checkingOut = hold(opened.sandbox, 'reset')

    sendPrompt(opened.agent, 'first')
    const prepare = await follower.until(state => state.worktree.creation?.phase === 'prepare')
    expect(() => opened.agent.runMaintenance(() => Promise.resolve())).toThrow('already has active work')
    expect(queued(opened)).toEqual(['first'])
    expect(opened.agent.wakes).toBe(0)
    preparing.release()
    const checkout = await follower.until(state => state.worktree.creation?.phase === 'checkout')
    checkingOut.release()
    await opened.agent.whenIdle()
    const created = worktreeState(opened)?.created ?? null
    const moved = await follower.until(state => state.directory === created?.path && state.checkout.state === 'ready' && state.worktree.waiting === null)

    const branch = created?.branch ?? ''
    const running = { branch, from: null, fetch: false, held: true }
    const waiting = { ...UNAVAILABLE, editable: true, request: { from: null, name: null }, waiting: 'creation' }
    expect(prepare.worktree).toEqual({ ...waiting, creation: { ...running, phase: 'prepare' } })
    expect(checkout.worktree).toEqual({ ...waiting, creation: { ...running, phase: 'checkout' } })
    expect(moved.worktree).toEqual({ ...IN_WORKTREE, request: { from: null, name: null }, created })
    expect(moved.checkout).toEqual({ state: 'ready', checkout: { root: created?.path, branch, linked: true, commit: COMMIT } })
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
    expect(queued(opened)).toEqual(['first'])
    expect(opened.records).toEqual([{ action: 'request', from: null }])
    expect(opened.created).toEqual([
      { path: created?.path, branch: created?.branch, baseCommit: created?.baseCommit, repositoryRoot: created?.repositoryRoot },
    ])
  })

  it('creates no worktree for a notice queued for the next step, and creates it when the first message arrives', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const follower = reader(opened)
    await follower.until(ready)
    await opened.ctx.forgePanel.requestWorktree(opened.session, null, null, signal)
    const maintenance = vi.spyOn(opened.agent, 'runMaintenance')
    const policy = prompt(POLICY_NOTICE)

    opened.agent.inject(policy)
    const afterNotice = maintenance.mock.calls.length
    const untouched = worktreeState(opened).created
    sendPrompt(opened.agent, 'first')
    await opened.agent.whenIdle()

    const created = worktreeState(opened)?.created ?? null
    expect(afterNotice).toBe(0)
    expect(untouched).toBeNull()
    expect(maintenance).toHaveBeenCalledTimes(1)
    expect(created?.repositoryRoot).toBe(repo)
    expect(opened.agent.wakes).toBe(1)
    expect(opened.agent.inbox.nextStep).toEqual([policy, notice(created?.path ?? '')])
    expect(queued(opened)).toEqual(['first'])
  })

  it('keeps the message waiting with the failure the panel shows, and tries again with a new branch when asked', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const follower = reader(opened)
    await follower.until(ready)
    await opened.ctx.forgePanel.requestWorktree(opened.session, 'later', null, signal)

    sendPrompt(opened.agent, 'first')
    const failed = await follower.until(state => state.worktree.failure !== null && state.worktree.creation === null)
    expect(opened.agent.wakes).toBe(0)
    await git(repo, 'branch', 'later')
    await opened.ctx.forgePanel.retryWorktree(opened.session, true, signal)
    const retrying = await follower.next(state => state.worktree.creation !== null)
    await opened.agent.whenIdle()

    expect(failed.worktree).toEqual({
      ...UNAVAILABLE, editable: true, request: { from: 'later', name: null }, waiting: 'creation',
      failure: { branch: GENERATED_BRANCH, from: 'later', fetch: false, phase: 'prepare', message: MISSING_BASE, exists: false },
    })
    expect(retrying.worktree.failure).toBeNull()
    const created = worktreeState(opened)?.created ?? null
    expect(created).toMatchObject({ from: 'later', baseCommit: await git(repo, 'rev-parse', 'later') })
    expect(created?.branch).not.toBe(failed.worktree.failure?.branch)
    expect(opened.agent.wakes).toBe(1)
    expect(queued(opened)).toEqual(['first'])
    expect(opened.records).toEqual([{ action: 'request', from: 'later' }])
    expect(opened.created).toHaveLength(1)
  })

  it('keeps the message waiting when the request changes, and lets it go on in the current checkout once the request is withdrawn', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const follower = reader(opened)
    await follower.until(ready)
    await opened.ctx.forgePanel.requestWorktree(opened.session, 'later', null, signal)
    sendPrompt(opened.agent, 'first')
    await follower.until(state => state.worktree.failure !== null)

    await opened.ctx.forgePanel.requestWorktree(opened.session, 'gone', null, signal)
    const changed = await follower.next(state => state.worktree.request?.from === 'gone')
    await opened.ctx.forgePanel.retryWorktree(opened.session, true, signal)
    const failedAgain = await follower.next(state => state.worktree.failure !== null)
    const withdrawal = follower.next(state => state.worktree.request === null && state.worktree.waiting === null)
    await opened.ctx.forgePanel.cancelWorktree(opened.session, signal)
    await opened.agent.whenIdle()
    const withdrawn = await withdrawal

    expect(changed.worktree).toEqual({ ...UNAVAILABLE, editable: true, request: { from: 'gone', name: null }, waiting: 'creation' })
    expect(failedAgain.worktree.failure).toMatchObject({ from: 'gone' })
    expect(withdrawn.worktree).toEqual({ ...UNAVAILABLE, editable: true })
    expect(opened.agent.wakes).toBe(1)
    expect(queued(opened)).toEqual(['first'])
    expect(opened.agent.inbox.nextStep).toEqual([])
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(repo)
    expect(opened.records).toEqual([{ action: 'request', from: 'later' }, { action: 'request', from: 'gone' }, { action: 'cancel' }])
  })

  it('stops the running attempt, and the message keeps waiting with the request open until another attempt', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const follower = reader(opened)
    await follower.until(ready)
    await opened.ctx.forgePanel.requestWorktree(opened.session, null, null, signal)
    await opened.ctx.forgePanel.stopCreation(opened.session, signal)
    const held = hold(opened.sandbox, 'check-ref-format')

    sendPrompt(opened.agent, 'first')
    await held.reached
    const stopping = follower.next(state => state.worktree.waiting === 'creation' && state.worktree.creation === null)
    await opened.ctx.forgePanel.stopCreation(opened.session, signal)
    held.release()
    const stopped = await stopping
    const before = { wakes: opened.agent.wakes, records: [...opened.records], cwd: opened.ctx.workingDirectory.get(opened.session) }
    await opened.ctx.forgePanel.retryWorktree(opened.session, true, signal)
    await opened.agent.whenIdle()

    expect(stopped.worktree).toEqual({ ...UNAVAILABLE, editable: true, request: { from: null, name: null }, waiting: 'creation' })
    expect(before).toEqual({ wakes: 0, records: [{ action: 'request', from: null }], cwd: repo })
    expect(worktreeState(opened)?.created).toMatchObject({ from: null, repositoryRoot: repo })
    expect(opened.agent.wakes).toBe(1)
  })

  it('makes no attempt when the request is withdrawn right after another attempt was asked for', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const follower = reader(opened)
    await follower.until(ready)
    await opened.ctx.forgePanel.requestWorktree(opened.session, 'later', null, signal)
    sendPrompt(opened.agent, 'first')
    await follower.until(state => state.worktree.failure !== null)
    await git(repo, 'branch', 'later')

    // Both decisions arrive before the wait resumes, so the next attempt reads the withdrawn request.
    await Promise.all([
      opened.ctx.forgePanel.retryWorktree(opened.session, true, signal),
      opened.ctx.forgePanel.cancelWorktree(opened.session, signal),
    ])
    await opened.agent.whenIdle()

    expect(opened.agent.wakes).toBe(1)
    expect(opened.records).toEqual([{ action: 'request', from: 'later' }, { action: 'cancel' }])
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(repo)
  })

  it('refuses another attempt while no message waits or an attempt runs', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    await expect(opened.ctx.forgePanel.retryWorktree(opened.session, true, signal)).rejects.toMatchObject({ code: 'forgePanel/not-waiting' })
    await opened.ctx.forgePanel.requestWorktree(opened.session, null, null, signal)
    const held = hold(opened.sandbox, 'check-ref-format')

    sendPrompt(opened.agent, 'first')
    await held.reached
    await expect(opened.ctx.forgePanel.retryWorktree(opened.session, true, signal)).rejects.toMatchObject({ code: 'forgePanel/not-waiting' })
    held.release()
    await opened.agent.whenIdle()

    expect(worktreeState(opened)?.created).not.toBeNull()
    expect(opened.agent.wakes).toBe(1)
  })

  it('ends the wait and drops the waiting messages when the Agent is cancelled', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const follower = reader(opened)
    await follower.until(ready)
    await opened.ctx.forgePanel.requestWorktree(opened.session, 'later', null, signal)
    sendPrompt(opened.agent, 'first')
    await follower.until(state => state.worktree.failure !== null)

    const ending = follower.next(state => state.worktree.waiting === null)
    opened.agent.cancel({ kind: 'user' })
    await opened.agent.whenIdle()
    const ended = await ending

    expect(ended.worktree).toEqual({ ...UNAVAILABLE, editable: true, request: { from: 'later', name: null } })
    expect(opened.agent.wakes).toBe(0)
    expect(queued(opened)).toEqual([])
    expect(worktreeState(opened)).toMatchObject({ request: { from: 'later', name: null }, created: null })
  })

  it('lets the waiting message go on when the panel stops', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    await opened.ctx.forgePanel.requestWorktree(opened.session, 'later', null, signal)
    sendPrompt(opened.agent, 'first')
    await vi.waitFor(() => { expect(() => opened.agent.runMaintenance(() => Promise.resolve())).toThrow('already has active work') })

    await opened.panel.dispose()
    await opened.agent.whenIdle()

    expect(opened.agent.wakes).toBe(1)
    expect(queued(opened)).toEqual(['first'])
    expect(worktreeState(opened)).toMatchObject({ request: { from: 'later', name: null }, created: null })
  })

  it('holds one wait for every message that arrives during it', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    await opened.ctx.forgePanel.requestWorktree(opened.session, null, null, signal)
    const held = hold(opened.sandbox, 'check-ref-format')

    sendPrompt(opened.agent, 'first')
    await held.reached
    sendPrompt(opened.agent, 'second')
    held.release()
    await opened.agent.whenIdle()

    expect(opened.agent.wakes).toBe(1)
    expect(queued(opened)).toEqual(['first', 'second'])
    expect(opened.records).toEqual([{ action: 'request', from: null }])
    expect(opened.created).toHaveLength(1)
  })

  it('leaves a message that arrives while the Agent has other work to the first step', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const follower = reader(opened)
    await follower.until(ready)
    await opened.ctx.forgePanel.requestWorktree(opened.session, null, null, signal)
    await follower.until(state => state.worktree.request !== null)
    const release = occupy(opened)

    sendPrompt(opened.agent, 'first')
    await settle()
    const busy = follower.states.at(-1)
    await release()

    expect(busy?.worktree).toEqual({ ...UNAVAILABLE, editable: true, request: { from: null, name: null } })
    expect(opened.agent.wakes).toBe(1)
    expect(worktreeState(opened)).toMatchObject({ request: { from: null, name: null }, created: null })
    expect(await branches(repo)).toEqual(['main'])
  })

  it('lets a message go on without a wait once the first turn started, leaving the worktree to the first step', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    await opened.ctx.forgePanel.requestWorktree(opened.session, null, null, signal)
    startTurn(opened.session, 1)

    sendPrompt(opened.agent, 'steer')
    await opened.agent.whenIdle()

    expect(opened.agent.wakes).toBe(1)
    expect(queued(opened)).toEqual(['steer'])
    expect(worktreeState(opened)).toMatchObject({ request: { from: null, name: null }, created: null, locked: true })
    expect(await branches(repo)).toEqual(['main'])
  })
})

describe('forgePanel worktree requests during a creation', () => {
  it('refuses to change or withdraw the request while the worktree is being created, so the creation is recorded', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    await opened.ctx.forgePanel.requestWorktree(opened.session, null, null, signal)
    const held = hold(opened.sandbox, 'check-ref-format')

    sendPrompt(opened.agent, 'first')
    await held.reached
    await expect(opened.ctx.forgePanel.cancelWorktree(opened.session, signal)).rejects.toMatchObject({ code: 'forgePanel/session-busy' })
    await expect(opened.ctx.forgePanel.requestWorktree(opened.session, 'main', null, signal))
      .rejects.toMatchObject({ code: 'forgePanel/session-busy' })
    held.release()
    await opened.agent.whenIdle()

    const created = worktreeState(opened)?.created ?? null
    expect(created).toMatchObject({ from: null, repositoryRoot: repo })
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(created?.path)
    expect(opened.records).toEqual([{ action: 'request', from: null }])
    expect(opened.created).toHaveLength(1)
  })
})

describe('forgePanel removed worktrees', () => {
  it('shows a removed worktree whose branch remains, and holds the next message until the branch is checked out again', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const follower = reader(opened)
    await follower.until(ready)
    const created = await startInWorktree(opened)
    const tip = await commitAt(created.path, 'later.txt', '2026-05-01T00:00:00Z')
    await follower.until(state => state.directory === created.path && state.checkout.state === 'ready')
    const granted = await plain()
    opened.ctx.sandboxPolicy.registerWritableRoot(opened.session, granted)
    await rm(created.path, { recursive: true, force: true })

    sendPrompt(opened.agent, 'next')
    const missing = await follower.until(state => state.worktree.waiting === 'restoration')
    expect(opened.agent.wakes).toBe(1)
    // The Session's own root is the removed directory; the branch probe runs under the source repository's boundary
    // and keeps the Session's grants. Creation ran an earlier `show-ref`, before the grant.
    const probe = opened.sandbox.calls.findLast(call => call.argv.includes('show-ref'))
    // The worktree service's linked-worktree grant registered the repository's Git directory when the Session entered the worktree.
    const grants = process.platform === 'win32' ? [granted] : [join(repo, '.git'), granted]
    expect(probe?.policy).toMatchObject({ mode: 'workspace-write', workspaceRoot: repo, additionalWritableRoots: grants })
    const pruning = hold(opened.sandbox, 'list')
    const resetting = hold(opened.sandbox, 'reset')
    const restoring = opened.ctx.forgePanel.restoreWorktree(opened.session, signal)
    await pruning.reached
    expect(() => opened.agent.runMaintenance(() => Promise.resolve())).toThrow('already has active work')
    const preparing = await follower.until(state => state.worktree.restoration?.phase === 'prepare')
    pruning.release()
    await resetting.reached
    const checkingOut = await follower.until(state => state.worktree.restoration?.phase === 'checkout')
    const restoration = follower.next(state => state.worktree.missing === null && state.worktree.waiting === null && state.checkout.state === 'ready')
    resetting.release()
    await restoring
    await opened.agent.whenIdle()
    const restored = await restoration

    expect(missing.worktree).toEqual({ ...IN_WORKTREE, request: { from: null, name: null }, created, missing: { branchExists: true }, waiting: 'restoration' })
    expect(preparing.worktree).toMatchObject({ missing: { branchExists: true }, restoration: { phase: 'prepare' }, waiting: 'restoration' })
    expect(checkingOut.worktree.restoration).toEqual({ phase: 'checkout' })
    expect(restored).toMatchObject({ directory: created.path, checkout: { state: 'ready', checkout: { root: created.path, branch: created.branch } } })
    expect(restored.worktree).toEqual({ ...IN_WORKTREE, request: { from: null, name: null }, created })
    expect(await git(created.path, 'rev-parse', 'HEAD')).toBe(tip)
    expect(await readFile(join(created.path, 'later.txt'), 'utf8')).toBe('later.txt\n')
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(created.path)
    expect(opened.agent.wakes).toBe(2)
    expect(queued(opened)).toEqual(['first', 'next'])
  })

  it('shows a removed worktree whose branch is gone, and creates the branch again at its base commit', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const follower = reader(opened)
    await follower.until(ready)
    const created = await startInWorktree(opened)
    await commitAt(created.path, 'later.txt', '2026-05-01T00:00:00Z')
    await follower.until(state => state.directory === created.path && state.checkout.state === 'ready')
    await rm(created.path, { recursive: true, force: true })
    sendPrompt(opened.agent, 'next')
    await follower.until(state => state.worktree.missing?.branchExists === true)
    await git(repo, 'worktree', 'prune')
    await git(repo, 'branch', '-D', created.branch)

    await opened.ctx.forgePanel.refresh(opened.session.id, signal)
    const gone = await follower.until(state => state.worktree.missing?.branchExists === false)
    const restoration = follower.next(state => state.worktree.missing === null && state.checkout.state === 'ready')
    await opened.ctx.forgePanel.restoreWorktree(opened.session, signal)
    await opened.agent.whenIdle()
    const restored = await restoration

    expect(gone.worktree).toEqual({ ...UNAVAILABLE, request: { from: null, name: null }, created, missing: { branchExists: false }, waiting: 'restoration' })
    expect(await git(repo, 'rev-parse', created.branch)).toBe(created.baseCommit)
    expect(restored.checkout).toEqual({ state: 'ready', checkout: { root: created.path, branch: created.branch, linked: true, commit: COMMIT } })
    await expect(access(join(created.path, 'later.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(opened.agent.wakes).toBe(2)
  })

  it('checks once for all the messages that wait, publishing the answer once', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const follower = reader(opened)
    await follower.until(ready)
    const created = await startInWorktree(opened)
    await follower.until(state => state.directory === created.path && state.checkout.state === 'ready')
    await rm(created.path, { recursive: true, force: true })
    sendPrompt(opened.agent, 'next')
    await follower.until(state => state.worktree.waiting === 'restoration')
    const pending = follower.next(() => true)
    let published = false
    void pending.then(() => { published = true }, () => undefined)
    const calls = opened.sandbox.calls.length

    sendPrompt(opened.agent, 'again')
    await settle()

    expect(published).toBe(false)
    expect(opened.sandbox.calls).toHaveLength(calls)
    expect(queued(opened)).toEqual(['first', 'next', 'again'])
    expect(opened.agent.wakes).toBe(1)
  })

  it('finds a removed worktree on inspection, and lets messages go on without offering restoration while Git cannot answer', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const follower = reader(opened)
    await follower.until(ready)
    const created = await startInWorktree(opened)
    await follower.until(state => state.directory === created.path && state.checkout.state === 'ready')
    await rm(created.path, { recursive: true, force: true })

    await opened.ctx.forgePanel.refresh(opened.session.id, signal)
    const inspected = await follower.next(state => state.worktree.missing !== null)
    opened.sandbox.failure = new Error('sandbox unavailable')
    sendPrompt(opened.agent, 'next')
    await opened.agent.whenIdle()
    const answer = follower.next(state => state.worktree.missing === null)
    await opened.ctx.forgePanel.refresh(opened.session.id, signal)
    const unanswered = await answer

    expect(inspected).toMatchObject({ directory: created.path, checkout: { state: 'failed' }, worktree: { missing: { branchExists: true } } })
    expect(unanswered).toMatchObject({ directory: created.path, checkout: { state: 'failed', message: 'sandbox unavailable' }, worktree: { waiting: null } })
    expect(queued(opened)).toEqual(['first', 'next'])
    expect(opened.agent.wakes).toBe(2)
  })

  it('lets the message go on, without publishing the answer, when the Session moved out of the worktree during the check', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const follower = reader(opened)
    await follower.until(ready)
    const created = await startInWorktree(opened)
    await follower.until(state => state.directory === created.path && state.checkout.state === 'ready')
    await rm(created.path, { recursive: true, force: true })
    const branchCheck = hold(opened.sandbox, 'show-ref')
    const inspection = hold(opened.sandbox, '--show-toplevel')

    sendPrompt(opened.agent, 'next')
    await branchCheck.reached
    await opened.ctx.workingDirectory.set(opened.agent, repo)
    await inspection.reached
    branchCheck.release()
    await opened.agent.whenIdle()
    const moved = await follower.next(() => true)
    inspection.release()
    await follower.until(state => state.directory === repo && state.checkout.state === 'ready')

    expect(moved).toMatchObject({ directory: repo, checkout: { state: 'pending' }, worktree: { missing: null, waiting: null } })
    expect(opened.agent.wakes).toBe(2)
  })

  it('holds messages for a removed worktree of a Session that no panel follows, until it is left for the source checkout', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })

    sendPrompt(opened.agent, 'before')
    const created = await startInWorktree(opened)
    sendPrompt(opened.agent, 'inside')
    await opened.agent.whenIdle()
    await rm(created.path, { recursive: true, force: true })
    sendPrompt(opened.agent, 'removed')
    await vi.waitFor(() => { expect(() => opened.agent.runMaintenance(() => Promise.resolve())).toThrow('already has active work') })
    const waiting = opened.agent.wakes
    await vi.waitFor(async () => { await expect(opened.ctx.forgePanel.continueInProject(opened.session, signal)).resolves.toBeUndefined() })
    await opened.agent.whenIdle()
    sendPrompt(opened.agent, 'outside')

    expect(waiting).toBe(3)
    expect(opened.agent.wakes).toBe(5)
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(repo)
    expect(queued(opened)).toEqual(['before', 'first', 'inside', 'removed', 'outside'])
  })

  it('starts no check of a removed worktree for a notice queued for the next step', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    const maintenance = vi.spyOn(opened.agent, 'runMaintenance')

    opened.agent.inject(prompt(POLICY_NOTICE))
    const afterNotice = maintenance.mock.calls.length
    sendPrompt(opened.agent, 'removed')
    await vi.waitFor(async () => { await expect(opened.ctx.forgePanel.continueInProject(opened.session, signal)).resolves.toBeUndefined() })
    await opened.agent.whenIdle()

    expect(afterNotice).toBe(0)
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(repo)
  })

  it('leaves a worktree whose directory exists unchanged', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const created = await startInWorktree(opened)
    const commands = opened.sandbox.calls.length

    await opened.ctx.forgePanel.restoreWorktree(opened.session, signal)

    expect(opened.sandbox.calls.slice(commands).every(call => !call.argv.includes('add'))).toBe(true)
    expect(await git(created.path, 'symbolic-ref', '--short', 'HEAD')).toBe(created.branch)
  })

  it.each([
    ['an Error', new Error('sandbox unavailable'), 'sandbox unavailable'],
    ['another value', 'denied', 'denied'],
  ])('reports a restoration that fails with %s', async (_label, failure, message) => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    opened.sandbox.failure = failure

    await expect(opened.ctx.forgePanel.restoreWorktree(opened.session, signal))
      .rejects.toMatchObject({ code: 'forgePanel/restore-failed', message, details: {}, cause: failure })
    await expect(access(created.path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps the message waiting when a restoration inside its wait fails or is aborted, and lets it go on once one succeeds', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const follower = reader(opened)
    await follower.until(ready)
    const created = await startInWorktree(opened)
    await follower.until(state => state.directory === created.path && state.checkout.state === 'ready')
    await rm(created.path, { recursive: true, force: true })
    sendPrompt(opened.agent, 'next')
    await follower.until(state => state.worktree.waiting === 'restoration')
    const pruning = hold(opened.sandbox, 'list')
    const caller = new AbortController()
    const reason = new Error('closed')

    const aborted = rejectionOf(opened.ctx.forgePanel.restoreWorktree(opened.session, caller.signal))
    await pruning.reached
    caller.abort(reason)
    pruning.release()
    expect(await aborted).toBe(reason)
    opened.sandbox.failure = new Error('sandbox unavailable')
    await expect(opened.ctx.forgePanel.restoreWorktree(opened.session, signal)).rejects.toMatchObject({ code: 'forgePanel/restore-failed' })
    const still = follower.states.at(-1)
    opened.sandbox.failure = undefined
    await opened.ctx.forgePanel.restoreWorktree(opened.session, signal)
    await opened.agent.whenIdle()

    expect(still?.worktree.waiting).toBe('restoration')
    expect(opened.agent.wakes).toBe(2)
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(created.path)
  })

  it('stops a restoration when the caller aborts', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    const pruning = hold(opened.sandbox, 'list')
    const caller = new AbortController()
    const reason = new Error('closed')

    const restoring = rejectionOf(opened.ctx.forgePanel.restoreWorktree(opened.session, caller.signal))
    await pruning.reached
    caller.abort(reason)
    pruning.release()

    expect(await restoring).toBe(reason)
    await expect(access(created.path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses to restore without a created worktree or while the Agent has other work', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })

    await expect(opened.ctx.forgePanel.restoreWorktree(opened.session, signal)).rejects.toMatchObject({ code: 'forgePanel/no-worktree' })
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    const release = occupy(opened)
    await expect(opened.ctx.forgePanel.restoreWorktree(opened.session, signal)).rejects.toMatchObject({ code: 'forgePanel/session-busy' })
    await release()

    await expect(access(created.path)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('forgePanel leaving a worktree', () => {
  it('moves the Session from its removed worktree to the source checkout inside the wait of the message that waits for it', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const follower = reader(opened)
    await follower.until(ready)
    const created = await startInWorktree(opened)
    // The first step would have claimed the first message and the notice of entering the worktree.
    opened.agent.inbox.clear()
    await follower.until(state => state.directory === created.path && state.checkout.state === 'ready')
    await rm(created.path, { recursive: true, force: true })
    const maintenance = vi.spyOn(opened.agent, 'runMaintenance')
    sendPrompt(opened.agent, 'next')
    await follower.until(state => state.worktree.waiting === 'restoration')

    const leaving = follower.next(state => state.directory === repo && state.checkout.state === 'ready' && state.worktree.waiting === null)
    await opened.ctx.forgePanel.continueInProject(opened.session, signal)
    await opened.agent.whenIdle()
    const moved = await leaving

    expect(maintenance).toHaveBeenCalledOnce()
    expect(opened.agent.wakes).toBe(2)
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(repo)
    expect(opened.agent.inbox.nextStep).toEqual([notice(repo)])
    expect(queued(opened)).toEqual(['next'])
    expect(moved.checkout).toEqual({ state: 'ready', checkout: { root: repo, branch: 'main', linked: false, commit: COMMIT } })
    expect(moved.worktree).toEqual({ ...UNAVAILABLE, request: { from: null, name: null }, created })
    expect(await branches(repo)).toEqual([created.branch, 'main'])
  })

  it('moves the Session to the source checkout as Agent maintenance while no message waits', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    await startInWorktree(opened)
    const maintenance = vi.spyOn(opened.agent, 'runMaintenance')

    await opened.ctx.forgePanel.continueInProject(opened.session, signal)

    expect(maintenance).toHaveBeenCalledOnce()
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(repo)
  })

  it('refuses to leave without a created worktree, while the Session is not loaded, or while its Agent has other work', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    await expect(opened.ctx.forgePanel.continueInProject(opened.session, signal)).rejects.toMatchObject({ code: 'forgePanel/no-worktree' })
    const created = await startInWorktree(opened)
    const unloaded = await createLiveSession(opened.ctx, { id: brandString<SessionId>('forge-panel-unloaded'), meta: { cwd: created.path } })
    recordWorktree(unloaded, created)
    const release = occupy(opened)

    await expect(opened.ctx.forgePanel.continueInProject(unloaded, signal))
      .rejects.toMatchObject({ code: 'forgePanel/session-busy', message: 'The Session is not loaded' })
    await expect(opened.ctx.forgePanel.continueInProject(opened.session, signal))
      .rejects.toMatchObject({ code: 'forgePanel/session-busy', message: expect.stringMatching(/^The Session is busy: agent ".+" /) as string })
    await release()

    expect(opened.ctx.workingDirectory.get(unloaded)).toBe(created.path)
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(created.path)
  })
})

describe('forgePanel worktree service changes', () => {
  it('republishes whether a worktree can be requested when the worktree service appears and leaves', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    expect((await follower.until(ready)).worktree.editable).toBe(false)

    const service = opened.ctx.plugin(WorktreeService, {})
    await service
    await follower.until(state => state.worktree.editable)

    await service.dispose()
    await follower.until(state => !state.worktree.editable)
  })

  it('accepts a prefix that Git accepts', async () => {
    const opened = await open(await plain(), { worktreePrefix: 'team/dsh-' })
    expect(opened.ctx.forgePanel).toBeDefined()
  })
})

describe('forgePanel actions', () => {
  it('tracks recognized URLs, rejects others, and dismisses bindings', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)

    await expect(opened.ctx.forgePanel.track(opened.session, 'https://elsewhere.test/a/b/pull/1', signal))
      .rejects.toMatchObject({ code: 'forgePanel/unrecognized-url' })
    await opened.ctx.forgePanel.track(opened.session, pullUrl(9), signal)
    await follower.until(state => state.changeRequests.some(entry => entry.url === pullUrl(9) && entry.origin === 'tracked'))
    await opened.ctx.forgePanel.dismiss(opened.session, pullUrl(9), signal)

    await expect(follower.next(state => state.changeRequests.length === 0)).resolves.toBeDefined()
  })

  it('refreshes the checkout, sign-in state, and change requests of a followed Session only', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    await opened.ctx.forgePanel.refresh(opened.session.id, signal)
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    const follower = reader(opened)
    await follower.until(state => ready(state) && polled(state, pullUrl(7)))
    const inspections = opened.sandbox.calls.length

    await opened.ctx.forgePanel.refresh(opened.session.id, signal)
    await follower.until(() => opened.provider.fetches.length === 2
      && opened.sandbox.calls.length > inspections && opened.provider.probes.length === 2)

    expect(opened.provider.fetches).toEqual([[7], [7]])
  })

  it('settles a refresh once both its inspection and its sign-in probe have ended', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(ready)
    let settled = false

    const inspection = hold(opened.sandbox, '--show-toplevel')
    const inspected = opened.ctx.forgePanel.refresh(opened.session.id, signal).then(() => { settled = true })
    await inspection.reached
    await settle()
    expect(settled).toBe(false)
    inspection.release()
    await inspected

    const probe = Promise.withResolvers<ForgeReadiness>()
    opened.provider.readinessImpl = () => probe.promise
    settled = false
    const probed = opened.ctx.forgePanel.refresh(opened.session.id, signal).then(() => { settled = true })
    await vi.waitFor(() => { expect(opened.provider.probes).toHaveLength(3) })
    await settle()
    expect(settled).toBe(false)
    probe.resolve({ state: 'ready', message: null, signIn: null })
    await probed
    expect(opened.provider.probes).toHaveLength(3)
  })

  it('publishes nothing when a reinspection and a sign-in probe find what the panel already shows', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    const follower = reader(opened)
    await follower.until(state => ready(state) && state.readiness !== null)
    await settle()
    const published = follower.states.length
    const inspections = opened.sandbox.calls.length

    shellTurn(opened.session, 1, [{ callId: 'list', command: 'ls', output: '' }])
    await opened.ctx.forgePanel.refresh(opened.session.id, signal)
    await settle()

    expect(opened.sandbox.calls.length).toBeGreaterThan(inspections)
    expect(opened.provider.probes).toHaveLength(2)
    expect(follower.states).toHaveLength(published)
  })

  it('names the code host of each bound change request, and none once its provider no longer describes it', async () => {
    const opened = await open(await plain())
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    const follower = reader(opened)
    const named = await follower.until(state => state.changeRequests.length === 1)
    expect(named.changeRequests[0]?.forge).toEqual({ forge: 'fake', label: 'Fake', changeRequestNoun: 'pull-request' })

    vi.spyOn(opened.ctx.forge, 'describe').mockReturnValue(undefined)
    shellTurn(opened.session, 2, [{ callId: 'view', command: 'gh pr view', output: `${pullUrl(8)}\n` }])
    const unnamed = await follower.until(state => state.changeRequests.length === 2)
    expect(unnamed.changeRequests.map(entry => entry.forge)).toEqual([null, null])
  })

  it('refreshes a Session outside a checkout without polling change requests that no provider serves', async () => {
    const opened = await open(await plain())
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: 'https://unserved.test/a/b/pull/3\n' }])
    const follower = reader(opened)
    await follower.until(state => state.checkout.state === 'none')
    const inspections = opened.sandbox.calls.length

    await opened.ctx.forgePanel.refresh(opened.session.id, signal)

    // The refresh found the same state, which the panel already published.
    const refreshed = follower.states.at(-1)
    expect(refreshed?.checkout.state).toBe('none')
    expect(refreshed?.changeRequests).toEqual([{ url: 'https://unserved.test/a/b/pull/3', origin: 'created', ref: null, forge: null, update: null, snapshot: null, reviewRevision: 0 }])
    expect(opened.sandbox.calls.length).toBeGreaterThan(inspections)
    expect(opened.provider.fetches).toEqual([])
    expect(opened.provider.probes).toEqual([])
  })

  it('marks a bound change request ready and merges it through its provider, reporting what the host refused', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    const follower = reader(opened)
    await follower.until(state => ready(state) && polled(state, pullUrl(7)))
    const head = 'a'.repeat(40)

    await opened.ctx.forgePanel.markReady(opened.session, pullUrl(7), signal)
    await opened.ctx.forgePanel.merge(opened.session, pullUrl(7), 'squash', head, signal)
    opened.provider.actionResult = { code: 'stale', message: 'Head branch was modified' }
    await expect(opened.ctx.forgePanel.merge(opened.session, pullUrl(7), 'rebase', head, signal))
      .rejects.toMatchObject({ code: 'forgePanel/stale-head', message: 'Head branch was modified' })
    opened.provider.actionResult = { code: 'unauthenticated', message: 'Bad credentials' }
    await expect(opened.ctx.forgePanel.markReady(opened.session, pullUrl(7), signal))
      .rejects.toMatchObject({ code: 'forgePanel/action-failed', message: 'Bad credentials' })
    opened.provider.actionResult = { code: 'failed', message: 'Pull Request is not mergeable' }
    await expect(opened.ctx.forgePanel.merge(opened.session, pullUrl(7), 'merge', head, signal))
      .rejects.toMatchObject({ code: 'forgePanel/action-failed', message: 'Pull Request is not mergeable' })

    expect(opened.provider.actions).toEqual(['ready 7', `merge 7 squash ${head}`, `merge 7 rebase ${head}`, 'ready 7', `merge 7 merge ${head}`])
  })

  it('turns the automatic merge of a bound change request on and off through its provider', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    const follower = reader(opened)
    await follower.until(state => ready(state) && polled(state, pullUrl(7)))
    const on = { enabled: true as const, method: 'merge' as const, headSha: 'a'.repeat(40) }

    await expect(opened.ctx.forgePanel.setAutoMerge(opened.session, pullUrl(7), on, signal))
      .rejects.toMatchObject({ code: 'forgePanel/action-failed', message: 'This provider sets no automatic merge' })
    const setAutoMerge = vi.fn<NonNullable<ForgeProvider['setAutoMerge']>>(() => Promise.resolve(undefined))
    Object.assign(opened.provider, { setAutoMerge })
    await opened.ctx.forgePanel.setAutoMerge(opened.session, pullUrl(7), on, signal)
    await opened.ctx.forgePanel.setAutoMerge(opened.session, pullUrl(7), { enabled: false }, signal)
    expect(setAutoMerge.mock.calls.map(([target, request]) => [target.number, request])).toEqual([[7, on], [7, { enabled: false }]])
    setAutoMerge.mockResolvedValueOnce({ code: 'stale', message: 'Head moved' })
    await expect(opened.ctx.forgePanel.setAutoMerge(opened.session, pullUrl(7), on, signal))
      .rejects.toMatchObject({ code: 'forgePanel/stale-head', message: 'Head moved' })
    // A URL the Session does not bind names no change request to act on.
    await expect(opened.ctx.forgePanel.setAutoMerge(opened.session, pullUrl(8), on, signal)).rejects.toMatchObject({ code: 'forgePanel/not-bound' })
    const aborted = new AbortController()
    aborted.abort(new Error('closed'))
    await expect(opened.ctx.forgePanel.setAutoMerge(opened.session, pullUrl(7), on, aborted.signal)).rejects.toThrow('closed')
    expect(setAutoMerge).toHaveBeenCalledTimes(3)
  })

  it('reads and saves viewed marks of a bound change request through its provider, separating a moved head', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    await reader(opened).until(state => ready(state) && polled(state, pullUrl(7)))
    const head = 'a'.repeat(40)
    const request = { path: 'src/app.ts', viewed: true, headSha: head }

    await expect(opened.ctx.forgePanel.changeRequestViewed(opened.session, pullUrl(7), head, false, signal)).resolves.toBeNull()
    await expect(opened.ctx.forgePanel.setFileViewed(opened.session, pullUrl(7), request, signal))
      .rejects.toMatchObject({ code: 'forgePanel/action-failed', message: 'This provider keeps no viewed marks' })
    const marks = { headSha: head, files: { 'src/app.ts': 'dismissed' as const }, truncated: false }
    const viewedFiles = vi.fn<NonNullable<ForgeProvider['viewedFiles']>>(async () => marks)
    const setViewed = vi.fn<NonNullable<ForgeProvider['setViewed']>>(async () => undefined)
    Object.assign(opened.provider, { viewedFiles, setViewed })
    await expect(opened.ctx.forgePanel.changeRequestViewed(opened.session, pullUrl(7), head, false, signal)).resolves.toEqual(marks)
    await expect(opened.ctx.forgePanel.setFileViewed(opened.session, pullUrl(7), request, signal)).resolves.toBeUndefined()
    expect(setViewed).toHaveBeenCalledWith(expect.objectContaining({ number: 7 }), request, expect.any(AbortSignal))

    // The marks kept from the read above would answer a read that is not fresh.
    viewedFiles.mockResolvedValueOnce({ code: 'stale', message: 'moved' }).mockResolvedValueOnce({ code: 'unavailable', message: 'rate limited' })
    await expect(opened.ctx.forgePanel.changeRequestViewed(opened.session, pullUrl(7), head, true, signal))
      .rejects.toMatchObject({ code: 'forgePanel/stale-head', message: 'moved' })
    await expect(opened.ctx.forgePanel.changeRequestViewed(opened.session, pullUrl(7), head, true, signal))
      .rejects.toMatchObject({ code: 'forgePanel/viewed-failed', message: 'rate limited' })
    setViewed.mockResolvedValueOnce({ code: 'stale', message: 'moved' })
    await expect(opened.ctx.forgePanel.setFileViewed(opened.session, pullUrl(7), request, signal))
      .rejects.toMatchObject({ code: 'forgePanel/stale-head' })
    await expect(opened.ctx.forgePanel.setFileViewed(opened.session, pullUrl(7), { ...request, path: '' }, signal)).rejects.toThrow('Invalid viewed file')
    for (const url of [pullUrl(8), 'https://unserved.test/a/b/pull/3']) {
      await expect(opened.ctx.forgePanel.changeRequestViewed(opened.session, url, head, false, signal)).rejects.toMatchObject({ code: 'forgePanel/not-bound' })
      await expect(opened.ctx.forgePanel.setFileViewed(opened.session, url, request, signal)).rejects.toMatchObject({ code: 'forgePanel/not-bound' })
    }
    expect(setViewed).toHaveBeenCalledTimes(2)
  })

  it('keeps the viewed marks read at a head, amends them after a saved mark, and reads the host again when asked or at another head', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    await reader(opened).until(state => ready(state) && polled(state, pullUrl(7)))
    const head = 'a'.repeat(40)
    const other = 'b'.repeat(40)
    const listed = (headSha: string): ForgeViewedFiles => ({ headSha, files: { 'src/app.ts': 'dismissed', 'docs/notes.txt': 'viewed' }, truncated: false })
    const viewedFiles = vi.fn<NonNullable<ForgeProvider['viewedFiles']>>(async (_ref, headSha) => listed(headSha))
    const setViewed = vi.fn<NonNullable<ForgeProvider['setViewed']>>(async () => undefined)
    const threads: ForgeReviewData = {
      headSha: head, viewer: null, threads: [], truncated: false, pendingReview: null, viewerCanReview: false, reviewEvents: [],
    }
    const readReview = vi.fn<NonNullable<ForgeProvider['readReview']>>(async () => threads)
    Object.assign(opened.provider, { viewedFiles, setViewed, readReview })
    const panel = opened.ctx.forgePanel
    const read = (headSha = head, fresh = false): Promise<ForgeViewedFiles | null> =>
      panel.changeRequestViewed(opened.session, pullUrl(7), headSha, fresh, signal)
    const save = (path: string, viewed: boolean, headSha = head): Promise<void> =>
      panel.setFileViewed(opened.session, pullUrl(7), { path, viewed, headSha }, signal)

    await expect(read()).resolves.toEqual(listed(head))
    await expect(read()).resolves.toEqual(listed(head))
    expect(viewedFiles).toHaveBeenCalledOnce()
    await expect(panel.changeRequestReview(opened.session, pullUrl(7), head, false, signal)).resolves.toEqual(threads)

    // A saved mark replaces the kept state of a listed file and leaves the kept threads.
    await save('src/app.ts', true)
    await save('docs/notes.txt', false)
    await save('unlisted.ts', true)
    await expect(read()).resolves.toEqual({ headSha: head, files: { 'src/app.ts': 'viewed', 'docs/notes.txt': 'unviewed' }, truncated: false })
    await expect(panel.changeRequestReview(opened.session, pullUrl(7), head, false, signal)).resolves.toEqual(threads)
    expect(viewedFiles).toHaveBeenCalledOnce()
    expect(readReview).toHaveBeenCalledOnce()

    // A fresh read replaces the kept marks with what the host lists.
    await expect(read(head, true)).resolves.toEqual(listed(head))
    await expect(read()).resolves.toEqual(listed(head))
    expect(viewedFiles).toHaveBeenCalledTimes(2)

    // A mark saved at another head forgets the kept marks, and a read that the save overtook is not kept.
    const held = Promise.withResolvers<ForgeViewedFiles>()
    await save('src/app.ts', true, other)
    viewedFiles.mockReturnValueOnce(held.promise)
    const overtaken = read()
    await save('src/app.ts', false)
    held.resolve(listed(head))
    await expect(overtaken).resolves.toEqual(listed(head))
    await expect(read()).resolves.toEqual(listed(head))
    expect(viewedFiles).toHaveBeenCalledTimes(4)

    // A review write drops the kept threads and leaves the kept marks.
    await opened.ctx.parallel('forge/review-changed', { repository: demo, number: 7 }, { kind: 'submit', headSha: head })
    await expect(panel.changeRequestReview(opened.session, pullUrl(7), head, false, signal)).resolves.toEqual(threads)
    await expect(read()).resolves.toEqual(listed(head))
    expect(readReview).toHaveBeenCalledTimes(2)
    expect(viewedFiles).toHaveBeenCalledTimes(4)
  })

  it('reruns checks, requests reviews, lists reviewers, and updates the branch of a bound change request', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    await reader(opened).until(state => ready(state) && polled(state, pullUrl(7)))
    const head = 'a'.repeat(40)
    const reviewers = [{ kind: 'user' as const, login: 'mona' }]

    await expect(opened.ctx.forgePanel.rerunChecks(opened.session, pullUrl(7), { headSha: head }, signal))
      .rejects.toMatchObject({ code: 'forgePanel/action-failed', message: 'This provider reruns no checks' })
    await expect(opened.ctx.forgePanel.reviewerCandidates(opened.session, pullUrl(7), '', signal))
      .rejects.toMatchObject({ code: 'forgePanel/reviewers-failed', message: 'This provider requests no reviews' })
    const candidates = [{ login: 'mona', name: 'Mona', avatarUrl: null, suggested: true }]
    const rerunChecks = vi.fn<NonNullable<ForgeProvider['rerunChecks']>>(async () => undefined)
    const requestReviews = vi.fn<NonNullable<ForgeProvider['requestReviews']>>(async () => undefined)
    const reviewerCandidates = vi.fn<NonNullable<ForgeProvider['reviewerCandidates']>>(async () => candidates)
    const updateBranch = vi.fn<NonNullable<ForgeProvider['updateBranch']>>(async () => ({ code: 'stale', message: 'moved' }))
    Object.assign(opened.provider, { rerunChecks, requestReviews, reviewerCandidates, updateBranch })

    await expect(opened.ctx.forgePanel.rerunChecks(opened.session, pullUrl(7), { headSha: head }, signal)).resolves.toBeUndefined()
    await expect(opened.ctx.forgePanel.requestReviews(opened.session, pullUrl(7), reviewers, signal)).resolves.toBeUndefined()
    await expect(opened.ctx.forgePanel.reviewerCandidates(opened.session, pullUrl(7), 'mo', signal)).resolves.toEqual(candidates)
    await expect(opened.ctx.forgePanel.updateBranch(opened.session, pullUrl(7), 'rebase', head, signal))
      .rejects.toMatchObject({ code: 'forgePanel/stale-head', message: 'moved' })
    updateBranch.mockResolvedValueOnce(undefined)
    await expect(opened.ctx.forgePanel.updateBranch(opened.session, pullUrl(7), 'merge', head, signal)).resolves.toBeUndefined()
    expect(requestReviews).toHaveBeenCalledWith(expect.objectContaining({ number: 7 }), { reviewers }, expect.any(AbortSignal))
    expect(updateBranch).toHaveBeenCalledWith(expect.objectContaining({ number: 7 }), { method: 'rebase', headSha: head }, expect.any(AbortSignal))
    for (const invalid of [[], [{ kind: 'user' as const, login: ' ' }]]) {
      await expect(opened.ctx.forgePanel.requestReviews(opened.session, pullUrl(7), invalid, signal)).rejects.toThrow('Invalid reviewers')
    }
    requestReviews.mockResolvedValueOnce({ code: 'failed', message: 'Could not resolve user' })
    await expect(opened.ctx.forgePanel.requestReviews(opened.session, pullUrl(7), reviewers, signal))
      .rejects.toMatchObject({ code: 'forgePanel/action-failed', message: 'Could not resolve user' })
    // An outcome the host did not confirm keeps its own code, so the reader is told to check it there.
    requestReviews.mockResolvedValueOnce({ code: 'unknown', message: 'Something went wrong' })
    await expect(opened.ctx.forgePanel.requestReviews(opened.session, pullUrl(7), reviewers, signal))
      .rejects.toMatchObject({ code: 'forgePanel/action-unknown', message: 'Something went wrong' })
    for (const url of [pullUrl(8), 'https://unserved.test/a/b/pull/3']) {
      await expect(opened.ctx.forgePanel.rerunChecks(opened.session, url, { headSha: head }, signal)).rejects.toMatchObject({ code: 'forgePanel/not-bound' })
      await expect(opened.ctx.forgePanel.requestReviews(opened.session, url, reviewers, signal)).rejects.toMatchObject({ code: 'forgePanel/not-bound' })
      await expect(opened.ctx.forgePanel.reviewerCandidates(opened.session, url, '', signal)).rejects.toMatchObject({ code: 'forgePanel/not-bound' })
      await expect(opened.ctx.forgePanel.updateBranch(opened.session, url, 'merge', head, signal)).rejects.toMatchObject({ code: 'forgePanel/not-bound' })
    }
    expect(rerunChecks).toHaveBeenCalledTimes(1)
  })

  it('publishes a review only for a visible binding and validates wire ranges before calling the provider', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    shellTurn(opened.session, 1, [{ callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` }])
    await reader(opened).until(state => ready(state) && polled(state, pullUrl(7)))
    const request = { kind: 'comment' as const, headSha: 'a'.repeat(40),
      comment: { path: 'src/app.ts', side: 'R' as const, startLine: 3, endLine: 5, body: 'Please check' } }
    expect(await opened.ctx.forgePanel.submitReview(opened.session, pullUrl(7), request, signal))
      .toMatchObject({ ok: false, code: 'unsupported' })
    const submit = vi.fn(async () => ({ ok: true as const, url: pullUrl(7) }))
    Object.assign(opened.provider, { submitReview: submit })
    expect(await opened.ctx.forgePanel.submitReview(opened.session, pullUrl(7), request, signal))
      .toEqual({ ok: true, url: pullUrl(7) })
    expect(submit).toHaveBeenCalledTimes(1)
    await expect(opened.ctx.forgePanel.submitReview(opened.session, pullUrl(8), request, signal))
      .rejects.toMatchObject({ code: 'forgePanel/not-bound' })
    await expect(opened.ctx.forgePanel.submitReview(opened.session, pullUrl(7), { ...request, headSha: 'invalid' }, signal)).rejects.toThrow('Invalid review commit')
    await expect(opened.ctx.forgePanel.submitReview(opened.session, pullUrl(7), { ...request,
      comment: { ...request.comment, startLine: 6 } }, signal)).rejects.toThrow('Invalid review comment')
    await expect(opened.ctx.forgePanel.submitReview(opened.session, pullUrl(7), {
      kind: 'review', headSha: request.headSha, event: 'comment', body: '', comments: [],
    }, signal)).rejects.toThrow('Empty review')
    expect(submit).toHaveBeenCalledTimes(1)
  })

  it('acts only on change requests visibly bound to the Session that a provider serves', async () => {
    const { repo } = await project()
    const opened = await open(repo)
    shellTurn(opened.session, 1, [
      { callId: 'create', command: 'gh pr create --fill', output: `${pullUrl(7)}\n` },
      { callId: 'other', command: 'gh pr create --fill', output: 'https://unserved.test/a/b/pull/3\n' },
    ])
    const follower = reader(opened)
    await follower.until(state => ready(state) && polled(state, pullUrl(7)))
    await opened.ctx.forgePanel.dismiss(opened.session, pullUrl(7), signal)
    const head = 'a'.repeat(40)

    for (const url of [pullUrl(7), pullUrl(8), 'https://unserved.test/a/b/pull/3']) {
      await expect(opened.ctx.forgePanel.markReady(opened.session, url, signal)).rejects.toMatchObject({ code: 'forgePanel/not-bound' })
      await expect(opened.ctx.forgePanel.merge(opened.session, url, 'merge', head, signal)).rejects.toMatchObject({ code: 'forgePanel/not-bound' })
    }
    expect(opened.provider.actions).toEqual([])
  })

  it('lists the bases of a new worktree: the checked-out branch, remote defaults, local branches, and each remote, at most maxBranches each', async () => {
    const { repo } = await project()
    await withDefaultBranch(repo)
    await git(repo, 'remote', 'add', 'fork', '/srv/fork.git')
    await commitAt(repo, 'main.txt', '2026-03-01T00:00:00Z')
    await git(repo, 'checkout', '-b', 'older')
    await commitAt(repo, 'older.txt', '2026-01-01T00:00:00Z')
    await git(repo, 'update-ref', 'refs/remotes/origin/topic', 'HEAD')
    await git(repo, 'update-ref', 'refs/remotes/fork/idea', 'HEAD')
    await git(repo, 'checkout', '-b', 'newer', 'main')
    await commitAt(repo, 'newer.txt', '2026-02-01T00:00:00Z')
    const opened = await open(repo, { maxBranches: 1 })

    await expect(opened.ctx.forgePanel.worktreeBases(opened.session, '', signal)).resolves.toEqual({
      current: { ref: 'refs/heads/newer', name: 'newer' },
      defaults: [{ ref: 'refs/remotes/origin/main', name: 'origin/main', remote: 'origin' }],
      local: [{ ref: 'refs/heads/main', name: 'main' }],
      remotes: [
        { name: 'origin', repository: 'octo/demo', branches: [{ ref: 'refs/remotes/origin/topic', name: 'origin/topic' }] },
        { name: 'fork', repository: '/srv/fork.git', branches: [{ ref: 'refs/remotes/fork/idea', name: 'fork/idea' }] },
      ],
    })
    await expect(opened.ctx.forgePanel.worktreeBases(opened.session, 'IDEA', signal)).resolves.toEqual({
      current: null, defaults: [], local: [], remotes: [{ name: 'fork', repository: '/srv/fork.git', branches: [{ ref: 'refs/remotes/fork/idea', name: 'fork/idea' }] }],
    })
  })

  it('refuses to list worktree bases outside a checkout', async () => {
    const opened = await open(await plain())

    await expect(opened.ctx.forgePanel.worktreeBases(opened.session, '', signal)).rejects.toMatchObject({ code: 'forgePanel/not-a-checkout' })
  })

  it('checks the caller signal before every action', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const controller = new AbortController()
    controller.abort(new Error('closed'))

    await expect(opened.ctx.forgePanel.track(opened.session, pullUrl(1), controller.signal)).rejects.toThrow('closed')
    await expect(opened.ctx.forgePanel.dismiss(opened.session, pullUrl(1), controller.signal)).rejects.toThrow('closed')
    await expect(opened.ctx.forgePanel.refresh(opened.session.id, controller.signal)).rejects.toThrow('closed')
    await expect(opened.ctx.forgePanel.localDiff(opened.session, { kind: 'unstaged' }, controller.signal)).rejects.toThrow('closed')
    await expect(opened.ctx.forgePanel.localText(opened.session, { kind: 'unstaged' }, 'tracked.txt', controller.signal)).rejects.toThrow('closed')
    await expect(opened.ctx.forgePanel.changeRequestDiff(opened.session, pullUrl(1), null, controller.signal)).rejects.toThrow('closed')
    await expect(opened.ctx.forgePanel.changeRequestText(opened.session, pullUrl(1), 'a'.repeat(40), 'x', controller.signal)).rejects.toThrow('closed')
    await expect(opened.ctx.forgePanel.markReady(opened.session, pullUrl(1), controller.signal)).rejects.toThrow('closed')
    await expect(opened.ctx.forgePanel.merge(opened.session, pullUrl(1), 'merge', 'a'.repeat(40), controller.signal)).rejects.toThrow('closed')
    await expect(opened.ctx.forgePanel.worktreeBases(opened.session, '', controller.signal)).rejects.toThrow('closed')
    await expect(opened.ctx.forgePanel.requestWorktree(opened.session, null, null, controller.signal)).rejects.toThrow('closed')
    await expect(opened.ctx.forgePanel.cancelWorktree(opened.session, controller.signal)).rejects.toThrow('closed')
    await expect(opened.ctx.forgePanel.stopCreation(opened.session, controller.signal)).rejects.toThrow('closed')
    await expect(opened.ctx.forgePanel.restoreWorktree(opened.session, controller.signal)).rejects.toThrow('closed')
    await expect(opened.ctx.forgePanel.continueInProject(opened.session, controller.signal)).rejects.toThrow('closed')
    expect(opened.records).toEqual([])
  })
})

describe('forgePanel lifecycle', () => {
  it('removes its Remote, worktree projection, and inbox and pre-step listeners when stopped, and folds the recorded request again after a restart', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    await opened.ctx.forgePanel.requestWorktree(opened.session, null, null, signal)
    const proposed = prompt('go')
    const row = checkpointRowsOf(opened.ctx, opened.session).forgeWorktree

    await opened.panel.dispose()

    expect(opened.ctx.get('forgePanel')).toBeUndefined()
    expect(checkpointRowsOf(opened.ctx, opened.session)).toHaveProperty('forgeWorktree', row)
    expect(checkpointRowsOf(opened.ctx, await createLiveSession(opened.ctx, { id: brandString<SessionId>('forge-panel-after-unload') }))).not.toHaveProperty('forgeWorktree')
    sendPrompt(opened.agent, 'go')
    await expect(proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [proposed] })).resolves.toEqual({ kind: 'enter', messages: [proposed] })
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(repo)
    expect(opened.agent.wakes).toBe(1)
    expect(queued(opened)).toEqual(['go'])

    await opened.ctx.plugin(ForgePanelController, {})

    expect(checkpointRowsOf(opened.ctx, opened.session).forgeWorktree?.val)
      .toEqual({ request: { from: null, name: null }, created: null, locked: false, stepped: false, cwd: repo, restoring: false })
  })
})

describe('forgePanel configuration', () => {
  const prefix = 'forge-panel: worktreePrefix must start a valid Git branch name'

  it.each([
    [{ gitCommand: ' ' }, 'forge-panel: gitCommand must not be empty'],
    [{ gitTimeoutMs: 0 }, 'forge-panel: gitTimeoutMs must be a positive integer no greater than 2147483647'],
    [{ graceMs: 1.5 }, 'forge-panel: graceMs must be a positive integer no greater than 2147483647'],
    [{ maxOutputBytes: -1 }, 'forge-panel: maxOutputBytes must be a positive integer no greater than 2147483647'],
    [{ readinessTimeoutMs: 2_147_483_648 }, 'forge-panel: readinessTimeoutMs must be a positive integer no greater than 2147483647'],
    [{ statusMaxAgeMs: 0 }, 'forge-panel: statusMaxAgeMs must be a positive integer no greater than 2147483647'],
    [{ statusMaxAgeMs: 1.5 }, 'forge-panel: statusMaxAgeMs must be a positive integer no greater than 2147483647'],
    [{ maxBranches: 0 }, 'forge-panel: maxBranches must be a positive integer'],
    [{ maxBranches: 2.5 }, 'forge-panel: maxBranches must be a positive integer'],
    [{ maxCachedDiffBytes: 0 }, 'forge-panel: maxCachedDiffBytes must be a positive integer'],
    [{ maxCommits: 0 }, 'forge-panel: maxCommits must be a positive integer'],
    [{ lensTimeoutMs: 0 }, 'forge-panel: lensTimeoutMs must be a positive integer no greater than 2147483647'],
    [{ maxLensReadBytes: 0 }, 'forge-panel: maxLensReadBytes must be a positive integer'],
    [{ maxCachedLensBytes: -1 }, 'forge-panel: maxCachedLensBytes must be a positive integer'],
    [{ maxAnnotationsPerFile: 1.5 }, 'forge-panel: maxAnnotationsPerFile must be a positive integer'],
    [{ testPaths: ['**/*.spec.*', ' '] }, 'forge-panel: testPaths entries must not be empty'],
    [{ interfacePaths: [''] }, 'forge-panel: interfacePaths entries must not be empty'],
    [{ worktreePrefix: '-dsh/' }, prefix],
    [{ worktreePrefix: 'dsh /' }, prefix],
    [{ worktreePrefix: 'dsh:' }, prefix],
    [{ worktreePrefix: 'dsh\\' }, prefix],
    [{ worktreePrefix: '/dsh/' }, prefix],
    [{ worktreePrefix: 'dsh//' }, prefix],
    [{ worktreePrefix: './' }, prefix],
    [{ worktreePrefix: 'dsh/../' }, prefix],
    [{ worktreePrefix: '.x/' }, prefix],
    [{ worktreePrefix: 'a..b/' }, prefix],
    [{ worktreePrefix: 'x.lock/' }, prefix],
    [{ worktreePrefix: 'x~' }, prefix],
    [{ worktreePrefix: 'x^' }, prefix],
    [{ worktreePrefix: 'x?' }, prefix],
    [{ worktreePrefix: 'x*' }, prefix],
    [{ worktreePrefix: 'x[' }, prefix],
    [{ worktreePrefix: 'x@{' }, prefix],
    [{ worktreePrefix: 'x\u007f' }, prefix],
    [{ worktreePrefix: 'x\t' }, prefix],
  ])('rejects %j at load', async (config, message) => {
    const opened = await open(await plain())
    await opened.panel.dispose()

    await expect(opened.ctx.plugin(ForgePanelController, config)).rejects.toThrow(message)
  })
})


describe('worktree recovery and unload', () => {
  it('keeps a failed restoration blocked after the panel reloads, despite its leftover directory', async () => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    const occupied = join(repo, '.agents/worktrees/occupied')
    await git(repo, 'worktree', 'add', '--force', occupied, created.branch)
    await expect(opened.ctx.forgePanel.restoreWorktree(opened.session, signal)).rejects.toMatchObject({ code: 'forgePanel/restore-failed' })
    await expect(access(created.path)).resolves.toBeUndefined()
    expect(worktreeState(opened).restoring).toBe(true)
    await opened.panel.dispose()
    await opened.ctx.plugin(ForgePanelController, {})
    const follower = reader(opened)
    await follower.until(state => state.worktree.missing !== null)
    const wakes = opened.agent.wakes
    opened.sandbox.failure = new Error('Git temporarily unavailable')
    sendPrompt(opened.agent, 'after failure')
    await follower.until(state => state.worktree.waiting === 'restoration')
    expect(opened.agent.wakes).toBe(wakes)
    expect(follower.states.at(-1)?.worktree.missing).toEqual({ branchExists: null })
    opened.sandbox.failure = undefined
    await expect(opened.ctx.forgePanel.restoreWorktree(opened.session, signal)).rejects.toMatchObject({ code: 'forgePanel/restore-failed' })
    expect(opened.agent.wakes).toBe(wakes)
    await opened.ctx.forgePanel.continueInProject(opened.session, signal)
    await opened.agent.whenIdle()
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(repo)
  })

  it.each(['creation', 'restoration', 'validation'] as const)('waits for cancelled %s before completing panel unload', async (kind) => {
    const { repo } = await project()
    const opened = await open(repo, {}, { worktrees: true })
    const created = kind !== 'creation' ? await startInWorktree(opened) : undefined
    if (created !== undefined) await rm(created.path, { recursive: true, force: true })
    else await opened.ctx.forgePanel.requestWorktree(opened.session, null, null, signal)
    const entered: PromiseWithResolvers<void> = Promise.withResolvers()
    const released: PromiseWithResolvers<void> = Promise.withResolvers()
    let cancellation: AbortSignal | undefined
    const confine = opened.ctx.sandbox.confine.bind(opened.ctx.sandbox)
    const inspection = vi.spyOn(opened.ctx.sandbox, 'confine').mockImplementation(async (argv, policy, signal) => {
      if (kind === 'validation' && argv.includes('show-ref')) {
        cancellation = signal; entered.resolve(); await released.promise
      }
      return confine(argv, policy, signal)
    })
    const create = vi.spyOn(opened.ctx.worktrees, 'create').mockImplementation(async (_agent, _request, signal) => {
      cancellation = signal; entered.resolve(); await released.promise
      return { path: join(repo, '.agents/worktrees/pending'), branch: 'pending', repositoryRoot: repo, baseCommit: 'a'.repeat(40) }
    })
    const restore = vi.spyOn(opened.ctx.worktrees, 'restore').mockImplementation(async (_agent, request, signal) => {
      cancellation = signal; entered.resolve(); await released.promise
      return { path: request.path, branchRecreated: false }
    })
    const operation = rejectionOf(kind === 'creation'
      ? proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [prompt('go')] })
      : opened.ctx.forgePanel.restoreWorktree(opened.session, signal))
    let disposed = false
    let unloading: Promise<void> | undefined
    try {
      await entered.promise
      unloading = opened.panel.dispose().then(() => { disposed = true })
      await vi.waitFor(() => { expect(cancellation?.aborted).toBe(true) })
      expect(disposed).toBe(false)
      released.resolve()
      expect(await operation).toBeInstanceOf(Error)
      await unloading
      expect(opened.records.filter(record => typeof record === 'object' && record !== null && 'action' in record
        && record.action === (kind === 'creation' ? 'created' : 'restored'))).toEqual([])
    } finally {
      released.resolve()
      await Promise.allSettled([operation, ...unloading === undefined ? [] : [unloading]])
      create.mockRestore(); restore.mockRestore(); inspection.mockRestore()
    }
  })
})


it.each(['empty', 'foreign', 'non-git'] as const)('keeps a recorded worktree unavailable when its directory is %s', async (kind) => {
  const { repo } = await project()
  const opened = await open(repo, {}, { worktrees: true })
  const created = await startInWorktree(opened)
  await rm(created.path, { recursive: true, force: true })
  const path = kind === 'non-git' ? await plain() : created.path
  if (kind !== 'non-git') await mkdir(path)
  if (kind === 'foreign') await git(path, 'init', '-b', 'other')
  const state = { ...worktreeState(opened), created: { ...created, path } }
  expect(await missingWorktree(opened.ctx, { gitCommand: 'git', gitTimeoutMs: 10_000, graceMs: 500, maxOutputBytes: 1_048_576 },
    opened.session, state, path, signal)).toEqual({ branchExists: true })
})
