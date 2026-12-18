import { access, mkdir, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import WorktreeService from '../src/index.ts'
import type { SessionWorktree, SessionWorktreeState } from '../src/index.ts'
import { REQUEST_RECORD } from '../src/session-worktree.ts'
import { git, repository } from './harness.ts'
import {
  branches, commitAt, EARLIER_REQUEST_RECORD, hold, notice, occupy, open, prompt, queued, rejectionOf, scratch, sendPrompt, settle,
  startInWorktree, watch,
} from './session-harness.ts'
import type { Opened } from './session-harness.ts'

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const signal = new AbortController().signal

async function directory(): Promise<string> {
  const { path, remove } = await scratch('dsh-worktree-restoration-')
  cleanups.push(remove)
  return path
}

async function opening(): Promise<Opened & { readonly repo: string }> {
  const repo = await repository(await directory())
  const opened = await open(repo)
  cleanups.push(() => opened.ctx.fiber.dispose())
  return { ...opened, repo }
}

/** Text of a notice a plugin queues for the next step, as the approval service does after a policy change. */
const POLICY_NOTICE = 'The user changed the approval policy from "ask the user for approval" to "never ask the user for approval".'

function stateOf(opened: Opened): SessionWorktreeState {
  return opened.ctx.worktrees.sessionState(opened.session)
}

/** What a Session that started in `created` reports while nothing runs, waits, or is missing. */
function startedIn(created: SessionWorktree): SessionWorktreeState {
  return {
    editable: false, namePrefix: 'dsh-', request: { from: null, name: null }, created, creation: null, failure: null, missing: null,
    restoration: null, waiting: null,
  }
}

/** The actions of the Session's request records, in log order. */
function actions(opened: Opened): unknown[] {
  return opened.records.map(record => typeof record === 'object' && record !== null && 'action' in record ? record.action : undefined)
}

describe('checking whether the worktree a Session started in is gone', () => {
  it('reports no missing worktree for a Session without a worktree, in a valid worktree, or working outside its worktree', async () => {
    const opened = await opening()
    await expect(opened.ctx.worktrees.checkMissing(opened.session, signal)).resolves.toBeNull()
    const created = await startInWorktree(opened)
    await expect(opened.ctx.worktrees.checkMissing(opened.session, signal)).resolves.toBeNull()
    await opened.ctx.workingDirectory.set(opened.agent, opened.repo)
    await rm(created.path, { recursive: true, force: true })

    await expect(opened.ctx.worktrees.checkMissing(opened.session, signal)).resolves.toBeNull()
    expect(stateOf(opened)).toEqual(startedIn(created))
  })

  it('reports a removed worktree with whether its branch remains, announcing only a changed answer', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    const watcher = watch(opened.ctx, opened.session)
    await rm(created.path, { recursive: true, force: true })

    await expect(opened.ctx.worktrees.checkMissing(opened.session, signal)).resolves.toEqual({ branchExists: true })
    await expect(opened.ctx.worktrees.checkMissing(opened.session, signal)).resolves.toEqual({ branchExists: true })
    const remaining = watcher.states.length
    await git(opened.repo, 'worktree', 'prune')
    await git(opened.repo, 'branch', '-D', created.branch)
    await expect(opened.ctx.worktrees.checkMissing(opened.session, signal)).resolves.toEqual({ branchExists: false })

    expect(remaining).toBe(2)
    expect(watcher.states).toEqual([
      startedIn(created),
      { ...startedIn(created), missing: { branchExists: true } },
      { ...startedIn(created), missing: { branchExists: false } },
    ])
  })

  it('reads the branch under the source checkout\'s boundary with the Session\'s grants', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    const granted = await directory()
    opened.ctx.sandboxPolicy.registerWritableRoot(opened.session, granted)
    await rm(created.path, { recursive: true, force: true })

    await opened.ctx.worktrees.checkMissing(opened.session, signal)

    // The Session's own root is the removed directory. The worktree service's linked-worktree grant registered the
    // repository's Git directory when the Session entered the worktree, except on Windows.
    const probe = opened.sandbox.calls.findLast(call => call.argv.includes('show-ref'))
    const grants = process.platform === 'win32' ? [granted] : [join(opened.repo, '.git'), granted]
    expect(probe?.policy).toMatchObject({ mode: 'workspace-write', workspaceRoot: opened.repo, additionalWritableRoots: grants })
  })

  it('stops reporting a missing worktree once the Session leaves it', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    await opened.ctx.worktrees.checkMissing(opened.session, signal)
    const inside = stateOf(opened).missing

    await opened.ctx.workingDirectory.set(opened.agent, opened.repo)

    expect(inside).toEqual({ branchExists: true })
    expect(stateOf(opened).missing).toBeNull()
  })

  it('reports no missing worktree after a check that Git could not answer', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    await opened.ctx.worktrees.checkMissing(opened.session, signal)
    const failure = new Error('sandbox unavailable')
    opened.sandbox.failure = failure

    expect(await rejectionOf(opened.ctx.worktrees.checkMissing(opened.session, signal))).toBe(failure)
    expect(stateOf(opened).missing).toBeNull()
  })

  it('keeps the last answer when its caller aborts a check', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    await opened.ctx.worktrees.checkMissing(opened.session, signal)
    const checking = hold(opened.sandbox, 'show-ref')
    const caller = new AbortController()
    const reason = new Error('closed')

    const aborted = rejectionOf(opened.ctx.worktrees.checkMissing(opened.session, caller.signal))
    await checking.reached
    caller.abort(reason)
    checking.release()

    expect(await aborted).toBe(reason)
    expect(stateOf(opened).missing).toEqual({ branchExists: true })
    await expect(opened.ctx.worktrees.checkMissing(opened.session, caller.signal)).rejects.toBe(reason)
  })

  it.each(['empty', 'foreign'] as const)('keeps a recorded worktree unavailable when its directory is %s', async (kind) => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    await mkdir(created.path)
    if (kind === 'foreign') await git(created.path, 'init', '-b', 'other')

    await expect(opened.ctx.worktrees.checkMissing(opened.session, signal)).resolves.toEqual({ branchExists: true })
  })

  it('keeps a worktree unavailable when the directory an earlier release recorded lies in no checkout', async () => {
    const opened = await opening()
    const plain = await directory()
    const recorded = await createLiveSession(opened.ctx, { id: brandString<SessionId>('worktree-session-recorded'), meta: { cwd: plain } })
    const worktree: SessionWorktree = {
      path: plain, branch: 'main', from: null, baseCommit: await git(opened.repo, 'rev-parse', 'HEAD'), repositoryRoot: opened.repo,
    }
    appendPluginRecord(recorded, EARLIER_REQUEST_RECORD, { action: 'request', from: null })
    appendPluginRecord(recorded, EARLIER_REQUEST_RECORD, { action: 'created', worktree })

    await expect(opened.ctx.worktrees.checkMissing(recorded, signal)).resolves.toEqual({ branchExists: true })
    expect(opened.ctx.worktrees.sessionState(recorded)).toMatchObject({ created: worktree, missing: { branchExists: true } })
  })
})

describe('holding a message while the worktree a Session works in is gone', () => {
  it('holds the next message until the remaining branch is checked out again, announcing each step', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    const watcher = watch(opened.ctx, opened.session)
    const tip = await commitAt(created.path, 'later.txt', '2026-05-01T00:00:00Z')
    await rm(created.path, { recursive: true, force: true })

    sendPrompt(opened.agent, 'next')
    const missing = await watcher.until(state => state.waiting === 'restoration')
    expect(opened.agent.wakes).toBe(1)
    const pruning = hold(opened.sandbox, 'list')
    const resetting = hold(opened.sandbox, 'reset')
    const restoring = opened.ctx.worktrees.restoreMissing(opened.agent, signal)
    await pruning.reached
    expect(() => opened.agent.runMaintenance(() => Promise.resolve())).toThrow('already has active work')
    const preparing = await watcher.until(state => state.restoration?.phase === 'prepare')
    pruning.release()
    await resetting.reached
    const checkingOut = await watcher.until(state => state.restoration?.phase === 'checkout')
    resetting.release()
    await restoring
    await opened.agent.whenIdle()

    expect(missing).toEqual({ ...startedIn(created), missing: { branchExists: true }, waiting: 'restoration' })
    expect(preparing).toEqual({ ...missing, restoration: { phase: 'prepare' } })
    expect(checkingOut).toEqual({ ...missing, restoration: { phase: 'checkout' } })
    expect(watcher.states.at(-1)).toEqual(startedIn(created))
    expect(actions(opened)).toEqual(['request', 'restoring', 'restored'])
    expect(await git(created.path, 'rev-parse', 'HEAD')).toBe(tip)
    expect(await readFile(join(created.path, 'later.txt'), 'utf8')).toBe('later.txt\n')
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(created.path)
    expect(opened.agent.wakes).toBe(2)
    expect(queued(opened.agent)).toEqual(['first', 'next'])
  })

  it('creates a branch that is gone again at its base commit', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    const watcher = watch(opened.ctx, opened.session)
    await commitAt(created.path, 'later.txt', '2026-05-01T00:00:00Z')
    await rm(created.path, { recursive: true, force: true })
    sendPrompt(opened.agent, 'next')
    await watcher.until(state => state.missing?.branchExists === true)
    await git(opened.repo, 'worktree', 'prune')
    await git(opened.repo, 'branch', '-D', created.branch)

    await opened.ctx.worktrees.checkMissing(opened.session, signal)
    const gone = stateOf(opened)
    await opened.ctx.worktrees.restoreMissing(opened.agent, signal)
    await opened.agent.whenIdle()

    expect(gone).toEqual({ ...startedIn(created), missing: { branchExists: false }, waiting: 'restoration' })
    expect(await git(opened.repo, 'rev-parse', created.branch)).toBe(created.baseCommit)
    expect(await git(created.path, 'symbolic-ref', '--short', 'HEAD')).toBe(created.branch)
    await expect(access(join(created.path, 'later.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(stateOf(opened)).toEqual(startedIn(created))
    expect(opened.agent.wakes).toBe(2)
  })

  it('checks once for all the messages that wait, announcing the answer once', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    const watcher = watch(opened.ctx, opened.session)
    await rm(created.path, { recursive: true, force: true })
    sendPrompt(opened.agent, 'next')
    await watcher.until(state => state.waiting === 'restoration')
    const announced = watcher.states.length
    const calls = opened.sandbox.calls.length

    sendPrompt(opened.agent, 'again')
    await settle()

    expect(watcher.states).toHaveLength(announced)
    expect(opened.sandbox.calls).toHaveLength(calls)
    expect(queued(opened.agent)).toEqual(['first', 'next', 'again'])
    expect(opened.agent.wakes).toBe(1)
  })

  it('lets a message go on when the worktree is there, and without offering a restoration while Git cannot answer', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    sendPrompt(opened.agent, 'inside')
    await opened.agent.whenIdle()
    const inside = opened.agent.wakes
    await rm(created.path, { recursive: true, force: true })
    await opened.ctx.worktrees.checkMissing(opened.session, signal)
    opened.sandbox.failure = new Error('sandbox unavailable')

    sendPrompt(opened.agent, 'next')
    await opened.agent.whenIdle()

    expect(inside).toBe(2)
    expect(opened.agent.wakes).toBe(3)
    expect(stateOf(opened)).toEqual(startedIn(created))
    expect(queued(opened.agent)).toEqual(['first', 'inside', 'next'])
  })

  it('lets the message go on, without recording an answer, when the Session moved out of the worktree during the check', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    const watcher = watch(opened.ctx, opened.session)
    await rm(created.path, { recursive: true, force: true })
    const branchCheck = hold(opened.sandbox, 'show-ref')

    sendPrompt(opened.agent, 'next')
    await branchCheck.reached
    const checking = stateOf(opened)
    await opened.ctx.workingDirectory.set(opened.agent, opened.repo)
    branchCheck.release()
    await opened.agent.whenIdle()

    expect(checking).toEqual(startedIn(created))
    expect(watcher.states.every(state => state.missing === null && state.waiting === null)).toBe(true)
    expect(opened.agent.wakes).toBe(2)
  })

  it('ends the check without an answer when the Agent is cancelled during it', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    const branchCheck = hold(opened.sandbox, 'show-ref')

    sendPrompt(opened.agent, 'next')
    await branchCheck.reached
    opened.agent.cancel({ kind: 'user' })
    branchCheck.release()
    await opened.agent.whenIdle()

    expect(stateOf(opened)).toEqual(startedIn(created))
    expect(opened.agent.wakes).toBe(1)
    expect(queued(opened.agent)).toEqual([])
  })

  it('holds messages only while the Session works in its removed worktree, until it leaves for the source checkout', async () => {
    const opened = await opening()
    const watcher = watch(opened.ctx, opened.session)

    sendPrompt(opened.agent, 'before')
    const created = await startInWorktree(opened)
    sendPrompt(opened.agent, 'inside')
    await opened.agent.whenIdle()
    await rm(created.path, { recursive: true, force: true })
    sendPrompt(opened.agent, 'removed')
    await watcher.until(state => state.waiting === 'restoration')
    const waiting = opened.agent.wakes
    await opened.ctx.worktrees.continueInProject(opened.agent, signal)
    await opened.agent.whenIdle()
    sendPrompt(opened.agent, 'outside')

    expect(waiting).toBe(3)
    expect(opened.agent.wakes).toBe(5)
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(opened.repo)
    expect(queued(opened.agent)).toEqual(['before', 'first', 'inside', 'removed', 'outside'])
  })

  it('starts no check of a removed worktree for a notice queued for the next step', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    const maintenance = vi.spyOn(opened.agent, 'runMaintenance')

    opened.agent.inject(prompt(POLICY_NOTICE))

    expect(maintenance).not.toHaveBeenCalled()
    expect(stateOf(opened)).toEqual(startedIn(created))
  })

  it('keeps the message waiting when a restoration inside its wait fails or is aborted, and lets it go on once one succeeds', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    const watcher = watch(opened.ctx, opened.session)
    await rm(created.path, { recursive: true, force: true })
    sendPrompt(opened.agent, 'next')
    await watcher.until(state => state.waiting === 'restoration')
    const pruning = hold(opened.sandbox, 'list')
    const caller = new AbortController()
    const reason = new Error('closed')

    const aborted = rejectionOf(opened.ctx.worktrees.restoreMissing(opened.agent, caller.signal))
    await pruning.reached
    caller.abort(reason)
    pruning.release()
    expect(await aborted).toBe(reason)
    const failure = new Error('sandbox unavailable')
    opened.sandbox.failure = failure
    expect(await rejectionOf(opened.ctx.worktrees.restoreMissing(opened.agent, signal))).toBe(failure)
    const still = stateOf(opened).waiting
    opened.sandbox.failure = undefined
    await opened.ctx.worktrees.restoreMissing(opened.agent, signal)
    await opened.agent.whenIdle()

    expect(still).toBe('restoration')
    expect(opened.agent.wakes).toBe(2)
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(created.path)
    expect(await git(created.path, 'symbolic-ref', '--short', 'HEAD')).toBe(created.branch)
  })

  it('ends the wait when the Agent is cancelled during a restoration inside it', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    const watcher = watch(opened.ctx, opened.session)
    await rm(created.path, { recursive: true, force: true })
    sendPrompt(opened.agent, 'next')
    await watcher.until(state => state.waiting === 'restoration')
    const pruning = hold(opened.sandbox, 'list')
    const cause = { kind: 'user' } as const

    const restoring = rejectionOf(opened.ctx.worktrees.restoreMissing(opened.agent, signal))
    await pruning.reached
    opened.agent.cancel(cause)
    pruning.release()

    expect(await restoring).toBe(cause)
    await opened.agent.whenIdle()
    expect(stateOf(opened).waiting).toBeNull()
    expect(opened.agent.wakes).toBe(1)
    await expect(access(created.path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps the message waiting while a check still finds the worktree gone, and lets it go on once one finds it put back outside the Session', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    const watcher = watch(opened.ctx, opened.session)
    const away = `${created.path}-away`
    await rename(created.path, away)
    sendPrompt(opened.agent, 'next')
    await watcher.until(state => state.waiting === 'restoration')

    await expect(opened.ctx.worktrees.checkMissing(opened.session, signal)).resolves.toEqual({ branchExists: true })
    await settle()
    const gone = { waiting: stateOf(opened).waiting, wakes: opened.agent.wakes }
    await rename(away, created.path)
    await expect(opened.ctx.worktrees.checkMissing(opened.session, signal)).resolves.toBeNull()
    await opened.agent.whenIdle()

    expect(gone).toEqual({ waiting: 'restoration', wakes: 1 })
    expect(stateOf(opened)).toEqual(startedIn(created))
    expect(opened.agent.wakes).toBe(2)
    expect(queued(opened.agent)).toEqual(['first', 'next'])
    // Nothing was restored: the checkout that came back is the one the Session works in.
    expect(actions(opened)).toEqual(['request'])
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(created.path)
  })
})

describe('restoring the removed worktree of a Session', () => {
  it('leaves a worktree whose directory is usable unchanged', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    const commands = opened.sandbox.calls.length

    await opened.ctx.worktrees.restoreMissing(opened.agent, signal)

    expect(opened.sandbox.calls.slice(commands).every(call => !call.argv.includes('add'))).toBe(true)
    expect(actions(opened)).toEqual(['request'])
    expect(await git(created.path, 'symbolic-ref', '--short', 'HEAD')).toBe(created.branch)
  })

  it('stops reporting the worktree as missing when a restoration finds it checked out again outside the Session', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    await git(opened.repo, 'worktree', 'remove', created.path)
    await opened.ctx.worktrees.checkMissing(opened.session, signal)
    await git(opened.repo, 'worktree', 'add', created.path, created.branch)
    const watcher = watch(opened.ctx, opened.session)

    await opened.ctx.worktrees.restoreMissing(opened.agent, signal)

    expect(stateOf(opened)).toEqual(startedIn(created))
    expect(watcher.states).toEqual([{ ...startedIn(created), missing: { branchExists: true } }, startedIn(created)])
    expect(actions(opened)).toEqual(['request'])
  })

  it('restores as Agent maintenance while no message waits', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    await opened.ctx.worktrees.checkMissing(opened.session, signal)
    const maintenance = vi.spyOn(opened.agent, 'runMaintenance')

    await opened.ctx.worktrees.restoreMissing(opened.agent, signal)

    expect(maintenance).toHaveBeenCalledOnce()
    expect(stateOf(opened)).toEqual(startedIn(created))
    expect(actions(opened)).toEqual(['request', 'restoring', 'restored'])
    expect(await git(created.path, 'symbolic-ref', '--short', 'HEAD')).toBe(created.branch)
  })

  it.each([
    ['an Error', new Error('sandbox unavailable')],
    ['another value', 'denied'],
  ])('fails with what Git threw when a restoration fails with %s', async (_label, failure) => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    opened.sandbox.failure = failure

    expect(await rejectionOf(opened.ctx.worktrees.restoreMissing(opened.agent, signal))).toBe(failure)
    await expect(access(created.path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('stops a restoration when the caller aborts', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    const pruning = hold(opened.sandbox, 'list')
    const caller = new AbortController()
    const reason = new Error('closed')

    const restoring = rejectionOf(opened.ctx.worktrees.restoreMissing(opened.agent, caller.signal))
    await pruning.reached
    caller.abort(reason)
    pruning.release()

    expect(await restoring).toBe(reason)
    await expect(access(created.path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(actions(opened)).toEqual(['request', 'restoring'])
  })

  it('refuses to restore without a created worktree or while the Agent has other work', async () => {
    const opened = await opening()

    await expect(opened.ctx.worktrees.restoreMissing(opened.agent, signal)).rejects.toMatchObject({
      name: 'WorktreeError', code: 'WORKTREE_NO_SESSION_WORKTREE', message: 'The Session has no created worktree',
    })
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    const release = occupy(opened.agent)
    await expect(opened.ctx.worktrees.restoreMissing(opened.agent, signal)).rejects.toMatchObject({
      code: 'WORKTREE_SESSION_BUSY', message: expect.stringMatching(/^The Session is busy: agent ".+" already has active work$/) as string,
    })
    await release()

    await expect(access(created.path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps a failed restoration unavailable after the service reloads, despite its leftover directory', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    const occupied = join(opened.repo, '.agents/worktrees/occupied')
    await git(opened.repo, 'worktree', 'add', '--force', occupied, created.branch)
    await expect(opened.ctx.worktrees.restoreMissing(opened.agent, signal)).rejects.toMatchObject({ code: 'WORKTREE_COMMAND_FAILED' })
    await expect(access(created.path)).resolves.toBeUndefined()

    await opened.service.dispose()
    await opened.ctx.plugin(WorktreeService, {})
    const watcher = watch(opened.ctx, opened.session)
    await expect(opened.ctx.worktrees.checkMissing(opened.session, signal)).resolves.toEqual({ branchExists: true })
    const wakes = opened.agent.wakes
    opened.sandbox.failure = new Error('Git temporarily unavailable')
    sendPrompt(opened.agent, 'after failure')
    const waiting = await watcher.until(state => state.waiting === 'restoration')
    opened.sandbox.failure = undefined
    await expect(opened.ctx.worktrees.restoreMissing(opened.agent, signal)).rejects.toMatchObject({ code: 'WORKTREE_ALREADY_EXISTS' })
    const blocked = opened.agent.wakes
    await opened.ctx.worktrees.continueInProject(opened.agent, signal)
    await opened.agent.whenIdle()

    expect(waiting.missing).toEqual({ branchExists: null })
    expect(blocked).toBe(wakes)
    expect(opened.agent.wakes).toBe(wakes + 1)
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(opened.repo)
  })

  it.each([
    ['restoration', 'list'],
    ['check of the recorded checkout', 'show-ref'],
  ] as const)('waits for the cancelled %s before the service finishes unloading, and records no completion', async (_label, command) => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    await rm(created.path, { recursive: true, force: true })
    const held = hold(opened.sandbox, command)
    const operation = rejectionOf(opened.ctx.worktrees.restoreMissing(opened.agent, signal))
    await held.reached

    let unloaded = false
    const unloading = opened.service.dispose().then(() => { unloaded = true })
    await settle()
    const pending = unloaded
    held.release()
    const failure = await operation
    await unloading

    expect(pending).toBe(false)
    expect(failure).toMatchObject({ name: 'WorktreeError', code: 'WORKTREE_UNAVAILABLE' })
    expect(actions(opened)).not.toContain('restored')
  })
})

describe('leaving the worktree a Session started in', () => {
  it('moves the Session from its removed worktree to the source checkout inside the wait of the message that waits for it', async () => {
    const opened = await opening()
    const created = await startInWorktree(opened)
    const watcher = watch(opened.ctx, opened.session)
    // The first step would have claimed the first message and the notice of entering the worktree.
    opened.agent.inbox.clear()
    await rm(created.path, { recursive: true, force: true })
    const maintenance = vi.spyOn(opened.agent, 'runMaintenance')
    sendPrompt(opened.agent, 'next')
    await watcher.until(state => state.waiting === 'restoration')

    await opened.ctx.worktrees.continueInProject(opened.agent, signal)
    await opened.agent.whenIdle()

    expect(maintenance).toHaveBeenCalledOnce()
    expect(opened.agent.wakes).toBe(2)
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(opened.repo)
    expect(opened.agent.inbox.nextStep).toEqual([notice(opened.repo)])
    expect(queued(opened.agent)).toEqual(['next'])
    expect(stateOf(opened)).toEqual(startedIn(created))
    expect(await branches(opened.repo)).toEqual([created.branch, 'main'])
  })

  it('moves the Session to the source checkout as Agent maintenance while no message waits', async () => {
    const opened = await opening()
    await startInWorktree(opened)
    const maintenance = vi.spyOn(opened.agent, 'runMaintenance')

    await opened.ctx.worktrees.continueInProject(opened.agent, signal)

    expect(maintenance).toHaveBeenCalledOnce()
    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(opened.repo)
  })

  it('refuses to leave without a created worktree or while the Agent has other work', async () => {
    const opened = await opening()
    await expect(opened.ctx.worktrees.continueInProject(opened.agent, signal)).rejects.toMatchObject({ code: 'WORKTREE_NO_SESSION_WORKTREE' })
    const created = await startInWorktree(opened)
    const release = occupy(opened.agent)

    await expect(opened.ctx.worktrees.continueInProject(opened.agent, signal)).rejects.toMatchObject({ code: 'WORKTREE_SESSION_BUSY' })
    await release()

    expect(opened.ctx.workingDirectory.get(opened.session)).toBe(created.path)
  })

  it('reads a worktree that the current record type names as created', async () => {
    const opened = await opening()
    const recorded = await createLiveSession(opened.ctx, { id: brandString<SessionId>('worktree-session-current'), meta: { cwd: opened.repo } })
    const worktree: SessionWorktree = {
      path: join(opened.repo, 'elsewhere'), branch: 'dsh/0a1b2c3d', from: null, baseCommit: 'c'.repeat(40), repositoryRoot: opened.repo,
    }
    appendPluginRecord(recorded, REQUEST_RECORD, { action: 'request', from: null })
    appendPluginRecord(recorded, REQUEST_RECORD, { action: 'created', worktree })

    expect(opened.ctx.worktrees.sessionState(recorded)).toMatchObject({ editable: false, created: worktree, missing: null })
  })
})
