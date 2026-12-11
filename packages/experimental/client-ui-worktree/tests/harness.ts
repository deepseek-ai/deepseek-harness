import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import { expect } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { agentEvents } from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createInboxStub, createLiveSession, registerTestAgent, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import WorktreeService from '@deepseek-ai/dsh-experimental-worktree'
import type { SessionWorktree } from '@deepseek-ai/dsh-experimental-worktree'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { createToolResultMessage, createUserMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import SandboxProvider from '@deepseek-ai/dsh-sandbox'
import type { ConfinedArgv, SandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import type { Session, SessionEvent, SessionId, UserMessage } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore, { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import WorkingDirectoryService from '@deepseek-ai/dsh-working-directory'
import WorktreeUiController from '../src/index.ts'
import type { WorktreeUiState } from '../src/index.ts'

const execute = promisify(execFile)

/** Plugin record type of the worktree service's requests, withdrawals, and restoration steps. */
const REQUEST_RECORD = 'plugin:worktree/request'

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

async function runGit(cwd: string, args: readonly string[], env: NodeJS.ProcessEnv = {}): Promise<string> {
  const result = await execute(GIT, ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '', GIT_CONFIG_PARAMETERS: '', GIT_CONFIG_COUNT: '0',
      GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined,
      ...env,
    },
  })
  return result.stdout.trim()
}

/** Run the real Git CLI for fixtures, isolated from the developer's configuration. */
export async function git(cwd: string, ...args: string[]): Promise<string> {
  return await runGit(cwd, args)
}

/**
 * Commit one new file on the checked-out branch with a fixed author and committer date.
 * @param repo - repository path.
 * @param file - new file name inside `repo`; its content is its name.
 * @param date - ISO 8601 author and committer date.
 * @returns the new commit's object name.
 */
export async function commitAt(repo: string, file: string, date: string): Promise<string> {
  await writeFile(join(repo, file), `${file}\n`)
  await git(repo, 'add', file)
  await runGit(repo, ['commit', '-m', file], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date })
  return await git(repo, 'rev-parse', 'HEAD')
}

/**
 * List the local branches of a repository.
 * @param repo - repository path.
 * @returns short branch names in ref name order.
 */
export async function branches(repo: string): Promise<string[]> {
  return (await git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/')).split('\n')
}

/**
 * Await an operation that must fail.
 * @param operation - operation expected to reject.
 * @returns the rejection reason.
 * @throws when the operation fulfills.
 */
export async function rejectionOf(operation: Promise<unknown>): Promise<unknown> {
  try {
    await operation
  } catch (error: unknown) {
    return error
  }
  throw new Error('the operation fulfilled')
}

/** A private temporary directory removed by the returned disposer. */
export async function scratch(prefix: string): Promise<{ path: string; remove: () => Promise<void> }> {
  const path = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  return { path, remove: () => rm(path, { recursive: true, force: true }) }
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
  await git(path, 'config', 'user.name', 'Worktree fixture')
  await git(path, 'config', 'user.email', 'worktree@example.invalid')
  await git(path, 'config', 'commit.gpgSign', 'false')
  await writeFile(join(path, 'tracked.txt'), 'initial\n')
  await git(path, 'add', 'tracked.txt')
  await git(path, 'commit', '-m', 'initial')
  return path
}

/**
 * Confinements seen by the recording sandbox; a set `failure` is thrown instead of confining, and a set `gate`
 * delays each recorded confinement until the promise it returns for the argv settles.
 */
export interface SandboxRecord {
  readonly calls: { argv: readonly string[]; policy: SandboxPolicy }[]
  failure: unknown
  gate: ((argv: readonly string[]) => Promise<void> | undefined) | undefined
}

/** Sandbox double that records each confinement in its plugin config and returns the argv unchanged. */
class RecordingSandbox extends SandboxProvider {
  constructor(ctx: Context, private readonly record: SandboxRecord) {
    super(ctx)
  }

  async confine(argv: readonly string[], policy: SandboxPolicy): Promise<ConfinedArgv> {
    if (this.record.failure !== undefined) throw this.record.failure
    this.record.calls.push({ argv, policy })
    await this.record.gate?.(argv)
    return { argv: [...argv], enforcement: 'full', denialSignatures: [], runnerFailureRules: [] }
  }
}

/** Confinements held by {@link hold}. */
export interface Hold {
  /** Settles when the first matching command reaches the sandbox. */
  readonly reached: Promise<void>
  /** Let every held and later matching command run. */
  readonly release: () => void
}

/**
 * Hold each confinement whose argv contains `argument` until released; other confinements keep the record's previous gate.
 * @param record - sandbox record whose gate is wrapped.
 * @param argument - exact argv element that selects the held commands, such as a Git subcommand.
 * @returns the arrival signal and the release.
 */
export function hold(record: SandboxRecord, argument: string): Hold {
  const reached: PromiseWithResolvers<void> = Promise.withResolvers()
  const released: PromiseWithResolvers<void> = Promise.withResolvers()
  const previous = record.gate
  record.gate = (argv) => {
    if (!argv.includes(argument)) return previous?.(argv)
    reached.resolve()
    return released.promise
  }
  return { reached: reached.promise, release: () => { released.resolve() } }
}

/**
 * Count the checkout inspections that reached the sandbox: each starts with one `rev-parse --show-toplevel`
 * for a Session that works outside a created worktree.
 * @param record - sandbox record.
 * @returns the number of inspections.
 */
export function inspections(record: SandboxRecord): number {
  return record.calls.filter(call => call.argv.includes('--show-toplevel')).length
}

/** An Agent double that counts the turns it would start. */
export interface TestAgent extends Agent {
  /** Turns the Agent would have started: a wake while idle, or one latched behind maintenance and replayed when it ends. */
  readonly wakes: number
}

/** The maintenance task a {@link testAgent} runs, and the wake it latched. */
interface Maintenance {
  readonly abort: AbortController
  /** Whether a delivery woke the Agent during the task. */
  latched: boolean
  /** Whether the Agent's disposal aborted the task, which drops the latched wake. */
  disposed: boolean
  /** Settles once the task ends, whatever its outcome. */
  done: Promise<void>
}

/**
 * An idle Agent double that delivers like the Agent loop: `followup` queues the message for the next turn, `steer`
 * and `inject` for the next step, each announces it with `agent/inbox/inserted`, and every delivery but `inject`
 * then wakes the Agent. A wake during maintenance waits and replays when the task ends while a message is still
 * pending; it drives no turns and leaves the inbox to the caller. It runs one maintenance task at a time, refusing
 * another synchronously while one runs, and `cancel` clears the inbox unless told to keep it and aborts the running
 * task's signal with its cause.
 * @param ctx - composition that owns the Agent scope.
 * @param session - Session the Agent drives.
 * @returns the Agent, not yet registered.
 */
function testAgent(ctx: Context, session: Session): TestAgent {
  const scope = ctx.plugin(() => {})
  const inbox = createInboxStub()
  let maintenance: Maintenance | undefined
  let wakes = 0
  const wake = (): void => {
    if (maintenance === undefined) wakes++
    else if (!maintenance.disposed) maintenance.latched = true
  }
  const agent: TestAgent = {
    id: session.id, session, options: {}, status: 'idle', ctx: scope.ctx, model: unsupportedModel(), inbox,
    get wakes() { return wakes },
    send(message, target, wakeup) {
      inbox.append(target, message)
      agentEvents(ctx, agent).emit('agent/inbox/inserted', { message })
      if (wakeup) wake()
    },
    followup(message) { agent.send(message, 'next-turn', true) },
    steer(message) { agent.send(message, 'next-step', true) },
    inject(message) { agent.send(message, 'next-step', false) },
    cancel(cause, options = {}) {
      if (options.keepInbox !== true) inbox.clear()
      if (maintenance === undefined) return
      if (cause.kind === 'disposed') maintenance.disposed = true
      maintenance.abort.abort(cause)
    },
    async whenIdle() {
      while (maintenance !== undefined) await maintenance.done
    },
    runMaintenance(task) {
      if (maintenance !== undefined) throw new Error(`agent "${session.id}" already has active work`)
      const current: Maintenance = { abort: new AbortController(), latched: false, disposed: false, done: Promise.resolve() }
      maintenance = current
      const running = task(current.abort.signal).finally(() => {
        maintenance = undefined
        if (current.latched && !current.disposed && inbox.nextTurn.length + inbox.nextStep.length > 0) wakes++
      })
      current.done = running.then(() => undefined, () => undefined)
      return running
    },
  }
  return agent
}

/** A user prompt. */
export function prompt(text: string): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

/**
 * Queue a user prompt for the next turn and wake the Agent, as the Web Session Remote does.
 * @param agent - receiving Agent.
 * @param text - prompt text.
 */
export function sendPrompt(agent: Agent, text: string): void {
  agent.followup(prompt(text))
}

/**
 * Match the directory notice that entering `path` queues.
 * @param path - directory the notice names.
 * @returns an asymmetric matcher for the notice message.
 */
export function notice(path: string): unknown {
  const text: unknown = expect.stringContaining(JSON.stringify(path))
  return expect.objectContaining({ role: 'user', source: { kind: 'working-directory' }, content: [{ type: 'text', text }] })
}

/**
 * Append the start of a turn, as the Agent loop does before it proposes the turn's first step.
 * @param session - live Session receiving the event.
 * @param turn - turn number.
 */
export function startTurn(session: Session, turn: number): void {
  session.append('turn/start', { turn })
}

/**
 * Append one tool result, as the Agent loop does after a tool of the step ran.
 * @param session - live Session receiving the event.
 * @param callId - id of the answered tool call.
 */
export function toolResult(session: Session, callId: string): void {
  session.append('tool/result', {
    turn: 1,
    step: 1,
    message: createToolResultMessage({ callId: brandString<ToolCallId>(callId), content: [{ type: 'text', text: '' }], isError: false }),
  }, { surfaceOp: 'append' })
}

/**
 * Record a created worktree for a Session without creating it.
 * @param session - live Session receiving the records.
 * @param worktree - the worktree the Session is recorded to have started in.
 */
export function recordWorktree(session: Session, worktree: SessionWorktree): void {
  appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from: null })
  appendPluginRecord(session, REQUEST_RECORD, { action: 'created', worktree })
}

/** Optional parts of a {@link bench}. */
export interface BenchOptions {
  /** Mount the worktree service; true when omitted. */
  readonly worktrees?: boolean
  /** Most local branches, and most branches of each remote, the worktree service lists as bases. */
  readonly maxBaseBranches?: number
  /** Maximum bytes of the ref listing the worktree service reads for the bases. */
  readonly maxBaseListBytes?: number
}

/** A booted composition with the worktree surfaces' Remote, one live Session, and its idle Agent. */
export interface Bench {
  readonly ctx: Context
  readonly sandbox: SandboxRecord
  readonly session: Session
  readonly agent: TestAgent
  /** Data of the Session's worktree request records in log order. */
  readonly records: unknown[]
  /** Fiber of the worktree service, or undefined when it is not mounted. */
  readonly worktrees: ReturnType<Context['plugin']> | undefined
  /** Fiber of the worktree surfaces' Remote. */
  readonly ui: ReturnType<Context['plugin']>
}

/**
 * Mount the Session, directory, and process services with a recording sandbox, the worktree service, and the
 * worktree surfaces' Remote, and open one live Session with a registered Agent.
 * @param cwd - Session project directory and workspace root of the sandbox policy.
 * @param options - optional parts.
 * @returns the composition; the caller disposes `ctx.fiber`.
 */
export async function bench(cwd: string, options: BenchOptions = {}): Promise<Bench> {
  const ctx = new Context()
  const sandbox: SandboxRecord = { calls: [], failure: undefined, gate: undefined }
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
    const { worktrees: mounted = true, ...limits } = options
    const worktrees = mounted ? ctx.plugin(WorktreeService, limits) : undefined
    if (worktrees !== undefined) await worktrees
    const ui = ctx.plugin(WorktreeUiController)
    await ui
    const session = await createLiveSession(ctx, { id: brandString<SessionId>(`worktree-ui-${Math.random().toString(36).slice(2)}`), meta: { cwd } })
    const records: unknown[] = []
    ctx.on('session/event', (target: Session, event: SessionEvent) => {
      const record = pluginRecordOf(event)
      if (target === session && record?.type === REQUEST_RECORD) records.push(record.data)
    })
    const agent = testAgent(ctx, session)
    await registerTestAgent(ctx, agent)
    return { ctx, sandbox, session, agent, records, worktrees, ui }
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}

/** A stream reader of the worktree surfaces' Remote that keeps every state it has pulled. */
export interface Follower {
  readonly states: WorktreeUiState[]
  /** Pull states until one satisfies `predicate`, checking the states already pulled first. */
  until: (predicate: (state: WorktreeUiState) => boolean) => Promise<WorktreeUiState>
  /** Pull states until one that this call pulls satisfies `predicate`. */
  next: (predicate: (state: WorktreeUiState) => boolean) => Promise<WorktreeUiState>
  /** Abort the stream and wait for it to end. */
  stop: () => Promise<void>
}

/**
 * Start reading `ctx.worktreeUi.follow(session)`.
 * @param ctx - composition that provides `worktreeUi`.
 * @param session - Session to follow.
 * @returns the reader.
 */
export function follow(ctx: Context, session: Session): Follower {
  const controller = new AbortController()
  const iterator = ctx.worktreeUi.follow(session, controller.signal)[Symbol.asyncIterator]()
  const states: WorktreeUiState[] = []
  const pull = async (predicate: (state: WorktreeUiState) => boolean): Promise<WorktreeUiState> => {
    while (true) {
      const next = await iterator.next()
      if (next.done === true) throw new Error('worktree stream ended')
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

/** Fixture factories of one spec file; `cleanup` disposes and removes what they made, newest first. */
export interface Fixtures {
  /** Dispose every composition and stream and remove every directory the factories made. */
  readonly cleanup: () => Promise<void>
  /** A repository with one commit on `main` and an `origin` remote, inside a private directory `root`. */
  readonly project: () => Promise<{ root: string; repo: string }>
  /** A private directory outside any checkout. */
  readonly plain: () => Promise<string>
  /** A {@link bench} rooted at `cwd`. */
  readonly open: (cwd: string, options?: BenchOptions) => Promise<Bench>
  /** A {@link follow} reader of the composition's Session. */
  readonly reader: (opened: Bench) => Follower
}

/**
 * Create the fixture factories of one spec file, which runs `cleanup` after each test.
 * @returns the factories.
 */
export function fixtures(): Fixtures {
  const cleanups: (() => Promise<void>)[] = []
  const directory = async (prefix: string): Promise<string> => {
    const { path, remove } = await scratch(prefix)
    cleanups.push(remove)
    return path
  }
  return {
    async cleanup() {
      for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
    },
    async project() {
      const root = await directory('dsh-worktree-ui-')
      const repo = await repository(root)
      await git(repo, 'remote', 'add', 'origin', 'https://fake.test/octo/demo.git')
      return { root, repo }
    },
    plain: () => directory('dsh-worktree-ui-plain-'),
    async open(cwd, options) {
      const opened = await bench(cwd, options)
      cleanups.push(() => opened.ctx.fiber.dispose())
      return opened
    },
    reader(opened) {
      const follower = follow(opened.ctx, opened.session)
      cleanups.push(follower.stop)
      return follower
    },
  }
}
