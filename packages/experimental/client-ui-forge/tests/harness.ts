import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { chmod, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import { createLiveSession, createUnpublishedSession, MemorySessionDataService, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import ForgeService, { changeRequestKey } from '@deepseek-ai/dsh-experimental-forge'
import type {
  ChangeRequestKey, ChangeRequestRef, ChangeRequestSnapshot, ChangeRequestStateChange, ForgeActionFailure, ForgeCommitList, ForgeFailure,
  ForgeProvider,
  ForgeReadiness, ForgeRepository, MergeRequest,
} from '@deepseek-ai/dsh-experimental-forge'
import { GH_COMMANDS } from '@deepseek-ai/dsh-experimental-forge-github/src/commands.ts'
import ForgeSessionService from '@deepseek-ai/dsh-experimental-forge-session'
import WorktreeService from '@deepseek-ai/dsh-experimental-worktree'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { createAssistantMessage, createToolResultMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import { SESSION_FORMAT_VERSION, type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { Session } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import WorkingDirectoryService from '@deepseek-ai/dsh-working-directory'
import ForgePanelController from '../src/index.ts'
import type { Config, ForgePanelState } from '../src/index.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import { RecordingSandbox, sessionAgent, turnHolder } from '../../worktree/tests/session-harness.ts'
import type { SandboxRecord, TestAgent } from '../../worktree/tests/session-harness.ts'

export { commitAt, hold, rejectionOf, scratch, sendPrompt, startTurn } from '../../worktree/tests/session-harness.ts'
export type { SandboxRecord } from '../../worktree/tests/session-harness.ts'

const execute = promisify(execFile)

function executableFile(path: string): boolean {
  let stats: Stats
  try {
    stats = statSync(path)
  } catch {
    return false // A missing or unreadable candidate moves the search to the next PATH entry.
  }
  return stats.isFile() && (process.platform === 'win32' || (stats.mode & 0o111) !== 0)
}

/**
 * The first Git executable on PATH. Spawning the bare name makes macOS try every PATH entry
 * in turn, which costs tens of milliseconds per fixture command under the long PATH of a test run.
 */
const GIT = (process.env.PATH ?? '').split(delimiter)
  .map(directory => join(directory, process.platform === 'win32' ? 'git.exe' : 'git'))
  .find(executableFile) ?? 'git'

/** Run the real Git CLI for fixtures, isolated from the developer's configuration. */
export async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await execute(GIT, ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '', GIT_CONFIG_PARAMETERS: '', GIT_CONFIG_COUNT: '0',
      GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined,
    },
  })
  return result.stdout.trim()
}

/**
 * Create a repository with one commit on `main` inside `parent`.
 * @param parent - directory that receives `name`.
 * @param name - repository directory name.
 * @returns the repository path.
 */
export async function repository(parent: string, name = 'repo'): Promise<string> {
  const path = join(parent, name)
  await git(parent, 'init', '-b', 'main', name)
  await git(path, 'config', 'core.autocrlf', 'false')
  await git(path, 'config', 'user.name', 'Forge fixture')
  await git(path, 'config', 'user.email', 'forge@example.invalid')
  await git(path, 'config', 'commit.gpgSign', 'false')
  await writeFile(join(path, 'tracked.txt'), 'initial\n')
  await git(path, 'add', 'tracked.txt')
  await git(path, 'commit', '-m', 'initial')
  return path
}

/**
 * A Session outside any store whose current directory is `cwd`.
 * @param cwd - the Session's directory.
 * @returns the Session.
 */
export async function plainSession(cwd: string): Promise<Session> {
  const id = brandString<SessionId>('forge-git')
  const ctx = new Context()
  try {
    await ctx.plugin(MemorySessionDataService)
    return await createUnpublishedSession(ctx, {
      id,
      header: { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false, cwd },
    })
  } finally {
    await ctx.fiber.dispose()
  }
}

/**
 * A context with projections, the local filesystem, the local subprocess runtime, a sandbox, and a
 * workspace-write policy rooted at `root`; the caller disposes its fiber.
 * @param record - confinements of the recording sandbox.
 * @param root - workspace root of the policy and default directory of the filesystem.
 * @param real - use the platform sandbox instead of the recording one.
 * @returns the context.
 */
export async function gitContext(record: SandboxRecord, root: string, real = false): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(LocalFileSystem, { cwd: root })
  await ctx.plugin(LocalSubprocessRuntime)
  if (real) await ctx.plugin(LocalSandbox)
  else await ctx.plugin(RecordingSandbox, record)
  await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: root })
  return ctx
}

/**
 * Write an executable POSIX script.
 * @param path - script file.
 * @param body - shell commands after the shebang.
 * @returns `path`.
 */
export async function script(path: string, body: string): Promise<string> {
  await writeFile(path, `#!/bin/sh\n${body}\n`)
  await chmod(path, 0o755)
  return path
}

/** A fresh record without failure or gate. */
export function sandboxRecord(): SandboxRecord {
  return { calls: [], failure: undefined, gate: undefined }
}

/** Repository served by {@link FakeProvider}. */
export const demo: ForgeRepository = { forge: 'fake', host: 'fake.test', owner: 'octo', name: 'demo' }

/** Canonical URL of a `demo` change request. */
export function pullUrl(number: number): string {
  return `https://fake.test/octo/demo/pull/${number}`
}

/** Open change request snapshot with settled checks. */
export function snapshot(ref: ChangeRequestRef): ChangeRequestSnapshot {
  return {
    ref,
    url: pullUrl(ref.number),
    title: `Change ${ref.number}`,
    state: 'open',
    draft: false,
    author: 'octo',
    headBranch: 'feat',
    headSha: 'a'.repeat(40),
    baseBranch: 'main',
    additions: 12,
    deletions: 3,
    mergeability: 'mergeable',
    mergeReady: true,
    mergeMethods: ['squash', 'merge', 'rebase'],
    branchUpdates: [],
    reviewDecision: 'none',
    reviewers: [],
    reviewersTruncated: false,
    canRequestReviews: false,
    checks: [],
    checksRollup: 'success',
    checksTruncated: false,
    canRerunChecks: false,
    unresolvedThreads: 0,
    threadsTruncated: false,
    closingIssues: [],
    closingIssuesTruncated: false,
    updatedAt: '2026-10-09T00:00:00Z',
    closedAt: null,
  }
}

/** Provider for `https://fake.test/<owner>/<name>.git` remotes and `https://fake.test/<owner>/<name>/pull/<n>` URLs. */
export class FakeProvider implements ForgeProvider {
  readonly forge = 'fake'
  readonly hosts = ['fake.test', 'other.test']
  readonly label = 'Fake'
  readonly changeRequestNoun = 'pull-request'
  readonly fetches: (readonly number[])[] = []
  readonly probes: string[] = []
  /** Polling failures returned instead of snapshots, by change request number. */
  readonly failures = new Map<number, ForgeFailure>()
  /** Snapshot fields that replace the defaults, by change request number. */
  readonly overrides = new Map<number, Partial<ChangeRequestSnapshot>>()
  readinessImpl: (host: string, signal: AbortSignal) => Promise<ForgeReadiness> = () => Promise.resolve({ state: 'ready', message: null, signIn: null })
  /** Every action in call order, such as `ready 7` or `merge 7 squash <sha>`. */
  readonly actions: string[] = []
  /** Outcome of the next actions; undefined reports success. */
  actionResult: ForgeActionFailure | undefined
  /** Patches or failures the change request diff returns, by number; others return a not-found failure. */
  readonly patches = new Map<number, string | ForgeFailure>()
  /** Change request numbers in the order their diffs were read. */
  readonly diffs: number[] = []
  /** Head commits the diff reads named, in the same order. */
  readonly diffHeads: string[] = []
  /** File texts or failures by `<commit>:<path>`; others return a not-found failure. */
  readonly texts = new Map<string, string | ForgeFailure>()
  /** Open change request numbers that a head lookup returns, by head branch. */
  readonly heads = new Map<string, readonly number[]>()
  /** Head lookups in call order, as `<owner>/<name> <branch>`. */
  readonly lookups: string[] = []
  /** Commit lists or failures by change request number; others return a not-found failure. */
  readonly commitLists = new Map<number, ForgeCommitList | ForgeFailure>()
  /** Patches or failures between two commits by `<base>..<head>`; others return a not-found failure. */
  readonly comparisons = new Map<string, string | ForgeFailure>()
  /** Commit listing; a test deletes it to stand for a provider that does not read commits. */
  commits?: (ref: ChangeRequestRef, signal: AbortSignal) => Promise<ForgeCommitList | ForgeFailure> = (ref: ChangeRequestRef) =>
    Promise.resolve(this.commitLists.get(ref.number) ?? { code: 'not-found', message: `no commits of #${ref.number}` })
  /** Comparison of two commits. */
  compare?: (ref: ChangeRequestRef, base: string, head: string, signal: AbortSignal) => Promise<string | ForgeFailure> =
    (_ref: ChangeRequestRef, base: string, head: string) =>
      Promise.resolve(this.comparisons.get(`${base}..${head}`) ?? { code: 'not-found', message: `no comparison ${base}..${head}` })

  repositoryFromRemote(url: string): ForgeRepository | undefined {
    const [, host = '', owner = '', name = ''] = /^https:\/\/([a-z.]+\.test)\/([^/]+)\/([^/]+?)\.git$/.exec(url) ?? []
    return host.length === 0 ? undefined : { forge: 'fake', host, owner, name }
  }

  changeRequestFromUrl(url: string): ChangeRequestRef | undefined {
    const [, owner = '', name = '', number = ''] = /^https:\/\/fake\.test\/([^/]+)\/([^/]+)\/pull\/(\d+)$/.exec(url) ?? []
    return number.length === 0 ? undefined : { repository: { ...demo, owner, name }, number: Number(number) }
  }

  changeRequestUrl(ref: ChangeRequestRef): string {
    return `https://fake.test/${ref.repository.owner}/${ref.repository.name}/pull/${ref.number}`
  }

  fetch(refs: readonly ChangeRequestRef[]): Promise<ReadonlyMap<ChangeRequestKey, ChangeRequestSnapshot | ForgeFailure>> {
    this.fetches.push(refs.map(ref => ref.number))
    return Promise.resolve(new Map(refs.map(ref => [
      changeRequestKey(ref), this.failures.get(ref.number) ?? { ...snapshot(ref), ...this.overrides.get(ref.number) },
    ])))
  }

  findByHead(repository: ForgeRepository, branch: string): Promise<readonly ChangeRequestRef[]> {
    this.lookups.push(`${repository.owner}/${repository.name} ${branch}`)
    return Promise.resolve((this.heads.get(branch) ?? []).map(number => ({ repository, number })))
  }

  readiness(host: string, signal: AbortSignal): Promise<ForgeReadiness> {
    this.probes.push(host)
    return this.readinessImpl(host, signal)
  }

  markReady(ref: ChangeRequestRef): Promise<ForgeActionFailure | undefined> {
    this.actions.push(`ready ${ref.number}`)
    return Promise.resolve(this.actionResult)
  }

  changeState(ref: ChangeRequestRef, change: ChangeRequestStateChange): Promise<ForgeActionFailure | undefined> {
    this.actions.push(`state ${ref.number} ${change}`)
    return Promise.resolve(this.actionResult)
  }

  merge(ref: ChangeRequestRef, request: MergeRequest): Promise<ForgeActionFailure | undefined> {
    this.actions.push(`merge ${ref.number} ${request.method} ${request.headSha}`)
    return Promise.resolve(this.actionResult)
  }

  diff(ref: ChangeRequestRef, headSha: string, _signal: AbortSignal): Promise<string | ForgeFailure> {
    this.diffs.push(ref.number)
    this.diffHeads.push(headSha)
    return Promise.resolve(this.patches.get(ref.number) ?? { code: 'not-found', message: `no diff of #${ref.number}` })
  }

  fileText(_ref: ChangeRequestRef, commit: string, path: string, _signal: AbortSignal): Promise<string | ForgeFailure> {
    return Promise.resolve(this.texts.get(`${commit}:${path}`) ?? { code: 'not-found', message: `no ${path} at ${commit}` })
  }

  fileUrl(ref: ChangeRequestRef, commit: string, path: string): string {
    return `${pullUrl(ref.number)}/files/${commit}/${path}`
  }
}

/** A booted composition without the panel Remote, with one live Session and its idle Agent. */
export interface Runtime {
  readonly ctx: Context
  readonly provider: FakeProvider
  readonly sandbox: SandboxRecord
  readonly session: Session
  readonly agent: TestAgent
  /** Fiber of the worktree service, or undefined when it is not mounted. */
  readonly worktrees: ReturnType<Context['plugin']> | undefined
}

/** A {@link Runtime} with the panel Remote. */
export interface Bench extends Runtime {
  /** Fiber of the panel Remote. */
  readonly panel: ReturnType<Context['plugin']>
}

/** Optional services of a {@link runtime} or {@link bench}. */
export interface BenchOptions {
  /**
   * Mount the worktree service, and make a message entering the next-turn queue wait for the Session's worktree as
   * the worktree surfaces' Host does, which the panel Remote leaves to that package.
   */
  readonly worktrees?: boolean
}

/**
 * Mount the Session, directory, process, forge, and binding services with a recording sandbox, and open one live Session.
 * @param cwd - Session project directory.
 * @param options - optional services.
 * @returns the composition without the panel Remote.
 */
export async function runtime(cwd: string, options: BenchOptions = {}): Promise<Runtime> {
  const ctx = new Context()
  const provider = new FakeProvider()
  const sandbox = sandboxRecord()
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(LocalFileSystem, { cwd })
    await ctx.plugin(LocalSubprocessRuntime)
    await ctx.plugin(RecordingSandbox, sandbox)
    await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: cwd })
    await ctx.plugin(WorkingDirectoryService)
    await ctx.plugin(ForgeService, { activeIntervalMs: 60_000, idleIntervalMs: 60_000, maxBackoffMs: 60_000, fetchTimeoutMs: 1_000 })
    await ctx.plugin({ inject: ['forge'], apply(child: Context) { child.forge.register(provider) } })
    await ctx.plugin(ForgeSessionService, {})
    // forge-github registers these commands in a real composition; the projection re-registers with them.
    await ctx.plugin({ inject: ['forgeSession'], apply(child: Context) { child.forgeSession.registerCommands(GH_COMMANDS) } })
    await new Promise((resolve) => { setImmediate(resolve) })
    const worktrees = options.worktrees === true ? ctx.plugin(WorktreeService, {}) : undefined
    if (worktrees !== undefined) {
      await worktrees
      await ctx.plugin(turnHolder)
    }
    const session = await createLiveSession(ctx, { id: brandString<SessionId>(`forge-panel-${Math.random().toString(36).slice(2)}`), meta: { cwd } })
    const agent = sessionAgent(ctx, session)
    await registerTestAgent(ctx, agent)
    return { ctx, provider, sandbox, session, agent, worktrees }
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}

/**
 * Mount a {@link runtime} and the panel Remote.
 * @param cwd - Session project directory.
 * @param config - panel Remote configuration.
 * @param options - optional services.
 * @returns the composition with one live Session.
 */
export async function bench(cwd: string, config: Config = {}, options: BenchOptions = {}): Promise<Bench> {
  const base = await runtime(cwd, options)
  const panel = base.ctx.plugin(ForgePanelController, config)
  try {
    await panel
  } catch (error) {
    await base.ctx.fiber.dispose()
    throw error
  }
  return { ...base, panel }
}

/** A panel stream reader that keeps every state it has pulled. */
export interface Follower {
  readonly states: ForgePanelState[]
  /** Pull states until one satisfies `predicate`, checking the states already pulled first. */
  until: (predicate: (state: ForgePanelState) => boolean) => Promise<ForgePanelState>
  /** Pull states until one that this call pulls satisfies `predicate`. */
  next: (predicate: (state: ForgePanelState) => boolean) => Promise<ForgePanelState>
  /** Abort the stream and wait for it to end. */
  stop: () => Promise<void>
}

/**
 * Start reading `ctx.forgePanel.follow(session)`.
 * @param ctx - composition that provides `forgePanel`.
 * @param session - Session to follow.
 * @returns the reader.
 */
export function follow(ctx: Context, session: Session): Follower {
  const controller = new AbortController()
  const iterator = ctx.forgePanel.follow(session, controller.signal)[Symbol.asyncIterator]()
  const states: ForgePanelState[] = []
  const pull = async (predicate: (state: ForgePanelState) => boolean): Promise<ForgePanelState> => {
    while (true) {
      const next = await iterator.next()
      if (next.done === true) throw new Error('panel stream ended')
      states.push(next.value)
      if (predicate(next.value)) return next.value
    }
  }
  return {
    states,
    async until(predicate) {
      for (const state of states) if (predicate(state)) return state
      return await pull(predicate)
    },
    next: pull,
    async stop() {
      controller.abort()
      await iterator.return?.()
    },
  }
}

/**
 * Append one completed turn in which the model runs `bash` commands.
 * @param session - live Session receiving the events.
 * @param turn - turn number.
 * @param calls - commands with their rendered results.
 */
export function shellTurn(session: Session, turn: number, calls: readonly { callId: string; command: string; output: string }[]): void {
  const step = 1
  const callArguments = (command: string) => JSON.stringify({ command })
  session.append('turn/start', { turn })
  session.append('step/start', { turn, step })
  session.append('assistant/message', {
    turn,
    step,
    stream: [],
    message: createAssistantMessage({
      content: calls.map(call => ({ type: 'tool-call' as const, id: brandString<ToolCallId>(call.callId), name: 'bash', arguments: callArguments(call.command) })),
      source: { provider: 'fixture', model: 'fixture' },
    }),
  }, { surfaceOp: 'append' })
  for (const call of calls) session.append('tool/call', { turn, step, callId: brandString<ToolCallId>(call.callId), name: 'bash', arguments: callArguments(call.command) })
  for (const call of calls) {
    session.append('tool/result', {
      turn,
      step,
      message: createToolResultMessage({ callId: brandString<ToolCallId>(call.callId), content: [{ type: 'text', text: call.output }], isError: false }),
    }, { surfaceOp: 'append' })
  }
  session.append('step/end', { turn, step })
  session.append('turn/end', { turn, reason: { kind: 'completed' } })
}
