import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { agentEvents } from '@deepseek-ai/dsh-agent'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createInboxStub, createLiveSession, registerTestAgent, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import SandboxProvider from '@deepseek-ai/dsh-sandbox'
import type { ConfinedArgv, SandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import type { Session, SessionEvent, SessionId, UserMessage } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore, { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import WorkingDirectoryService from '@deepseek-ai/dsh-working-directory'
import WorktreeService from '../src/index.ts'
import { CREATED_RECORD } from '../src/projection.ts'
import type { SessionWorktree, SessionWorktreeRecord, SessionWorktreeState } from '../src/index.ts'
import { REQUEST_RECORD } from '../src/session-worktree.ts'
import { git } from './harness.ts'
import type { HarnessConfig } from './harness.ts'

/** Plugin record type under which earlier releases wrote requests, withdrawals, creations, and restoration steps. */
export const EARLIER_REQUEST_RECORD = 'plugin:client-ui-forge/worktree'

/** Plugin record type of another plugin, which the worktree state ignores. */
export const OTHER_RECORD = 'plugin:worktree-test/other'

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** The record that held worktree requests, creations, and restoration steps before `plugin:worktree/request`. */
    'plugin:client-ui-forge/worktree': SessionWorktreeRecord
    /** A record of another plugin, which the worktree state ignores. */
    'plugin:worktree-test/other': { readonly note: string }
  }
}

const execute = promisify(execFile)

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
  await execute('git', ['-c', 'core.hooksPath=/dev/null', 'commit', '-m', file], {
    cwd: repo,
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '', GIT_CONFIG_PARAMETERS: '', GIT_CONFIG_COUNT: '0',
      GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined,
      GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date,
    },
  })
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

/** Settle after every queued microtask and immediate, so a pending announcement would have arrived. */
export async function settle(): Promise<void> {
  await new Promise((resolve) => { setImmediate(resolve) })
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
export class RecordingSandbox extends SandboxProvider {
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

/** An Agent double that counts the turns it would start. */
export interface TestAgent extends Agent {
  /** Turns the Agent would have started: a wake while idle, or one latched behind maintenance and replayed when it ends. */
  readonly wakes: number
}

/** The maintenance task a {@link sessionAgent} runs, and the wake it latched. */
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
export function sessionAgent(ctx: Context, session: Session): TestAgent {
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
    wake() { if (inbox.nextTurn.length + inbox.nextStep.length > 0) wake() },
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

/** One step proposal of the Agent loop. */
export interface StepProposal {
  readonly turn: number
  readonly step: number
  /** Messages removed from the inbox for the step; none when omitted. */
  readonly messages?: UserMessage[]
  /** Decision of the listeners after the worktree service's; entering with `messages` when omitted. */
  readonly decision?: PreStepDecision
  /** Turn cancellation; a fresh signal when omitted. */
  readonly signal?: AbortSignal
}

/**
 * Run the `agent/pre-step` waterfall that the Agent loop runs before it enters a step.
 * @param ctx - composition whose listeners decide.
 * @param agent - Agent that proposes the step.
 * @param proposal - turn, step, messages, and the decision after the worktree service's listener.
 * @returns the decision the listeners compose.
 */
export async function proposeStep(ctx: Context, agent: Agent, proposal: StepProposal): Promise<PreStepDecision> {
  const messages = proposal.messages ?? []
  const decision: PreStepDecision = proposal.decision ?? { kind: 'enter', messages }
  return await agentEvents(ctx, agent).waterfall('agent/pre-step', {
    modelSelection: { provider: 'mock', model: 'mock' }, messages, turn: proposal.turn, step: proposal.step,
    signal: proposal.signal ?? new AbortController().signal,
  }, () => Promise.resolve(decision))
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
 * Append the start of a step, as the Agent loop does after an entered proposal.
 * @param session - live Session receiving the event.
 * @param turn - turn number.
 * @param step - step number within the turn.
 */
export function startStep(session: Session, turn: number, step = 1): void {
  session.append('step/start', { turn, step })
}

/**
 * Texts of the prompts queued for an Agent's next turn, in order.
 * @param agent - Agent whose inbox is read.
 * @returns one text per queued message.
 */
export function queued(agent: Agent): string[] {
  return agent.inbox.nextTurn.map(message => message.content.map(block => block.type === 'text' ? block.text : '').join(''))
}

/**
 * Hold the Agent with other maintenance until the returned release settles it.
 * @param agent - Agent to hold.
 * @returns the release, which waits for the held task to end.
 */
export function occupy(agent: Agent): () => Promise<void> {
  const other: PromiseWithResolvers<void> = Promise.withResolvers()
  const running = agent.runMaintenance(() => other.promise)
  return async () => {
    other.resolve()
    await running
  }
}

/** Reads the worktree state of one Session at every `worktree/session-changed` announcement. */
export interface Watcher {
  /** The state read when the watcher started, then the state at each announcement, in order. */
  readonly states: SessionWorktreeState[]
  /** Wait for a state that satisfies `predicate`, checking the states already read first. */
  until: (predicate: (state: SessionWorktreeState) => boolean) => Promise<SessionWorktreeState>
  /** Wait for a state that satisfies `predicate` among the announcements after this call. */
  next: (predicate: (state: SessionWorktreeState) => boolean) => Promise<SessionWorktreeState>
}

/**
 * Start reading `ctx.worktrees.sessionState(session)` at each announcement for the Session.
 * @param ctx - composition that provides `worktrees`.
 * @param session - Session to watch.
 * @returns the reader, which stops with `ctx`.
 */
export function watch(ctx: Context, session: Session): Watcher {
  const states: SessionWorktreeState[] = [ctx.worktrees.sessionState(session)]
  const waiters = new Set<(state: SessionWorktreeState) => void>()
  ctx.on('worktree/session-changed', (target) => {
    if (target !== session) return
    const state = ctx.worktrees.sessionState(session)
    states.push(state)
    for (const waiter of [...waiters]) waiter(state)
  })
  const next: Watcher['next'] = predicate => new Promise((resolve) => {
    const waiter = (state: SessionWorktreeState): void => {
      if (!predicate(state)) return
      waiters.delete(waiter)
      resolve(state)
    }
    waiters.add(waiter)
  })
  return {
    states,
    until: async (predicate) => {
      const seen = states.find(predicate)
      return seen ?? await next(predicate)
    },
    next,
  }
}

/**
 * Holds the turn of each message entering an inbox with `ctx.worktrees.holdTurn`, as the Host of the worktree
 * surfaces does; disposing its fiber ends every hold it asked for.
 */
export const turnHolder = {
  name: 'worktree-turn-holder',
  inject: ['worktrees'],
  apply(scope: Context): void {
    const lifetime = new AbortController()
    scope.on('agent/inbox/inserted', ({ agent, message }) => { scope.worktrees.holdTurn(agent, message, lifetime.signal) })
    scope.effect(() => () => { lifetime.abort() })
  },
}

/** A booted composition with the worktree service, one live Session, and its idle Agent. */
export interface Opened {
  readonly ctx: Context
  readonly sandbox: SandboxRecord
  readonly session: Session
  readonly agent: TestAgent
  /** Data of the Session's worktree request records in log order. */
  readonly records: unknown[]
  /** Data of the worktree service's creation records for the Session, in log order. */
  readonly created: unknown[]
  /** Fiber of the worktree service. */
  readonly service: ReturnType<Context['plugin']>
  /** Fiber of the plugin that holds the turn of entering messages, or undefined in a composition without one. */
  readonly holder: ReturnType<Context['plugin']> | undefined
}

/** What an {@link open} composition mounts beside the worktree service. */
export interface OpenOptions {
  /** Worktree service configuration. */
  readonly config?: HarnessConfig
  /**
   * Hold the turn of each message entering an inbox with `ctx.worktrees.holdTurn`, as the Host of the worktree
   * surfaces does. A composition without it, such as a headless profile, never holds a message. On when omitted.
   */
  readonly holds?: boolean
}

/**
 * Mount the Session, directory, process, and worktree services with a recording sandbox under a workspace-write
 * policy rooted at `cwd`, and open one live Session with an idle Agent.
 * @param cwd - Session project directory.
 * @param options - worktree configuration and whether entering messages are held.
 * @returns the composition; the caller disposes `ctx.fiber`.
 */
export async function open(cwd: string, options: OpenOptions = {}): Promise<Opened> {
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
    const service = ctx.plugin(WorktreeService, options.config ?? {})
    await service
    const holder = options.holds === false ? undefined : ctx.plugin(turnHolder)
    if (holder !== undefined) await holder
    const session = await createLiveSession(ctx, {
      id: brandString<SessionId>(`worktree-session-${Math.random().toString(36).slice(2)}`), meta: { cwd },
    })
    const records: unknown[] = []
    const created: unknown[] = []
    ctx.on('session/event', (target: Session, event: SessionEvent) => {
      const record = pluginRecordOf(event)
      if (target !== session) return
      if (record?.type === REQUEST_RECORD) records.push(record.data)
      if (record?.type === CREATED_RECORD) created.push(record.data)
    })
    const agent = sessionAgent(ctx, session)
    await registerTestAgent(ctx, agent)
    return { ctx, sandbox, session, agent, records, created, service, holder }
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}

/**
 * Request a worktree and send the first message, which waits until the worktree exists.
 * @param opened - composition that holds entering messages.
 * @param from - base branch, or null for HEAD.
 * @returns the created worktree.
 */
export async function startInWorktree(opened: Opened, from: string | null = null): Promise<SessionWorktree> {
  await opened.ctx.worktrees.request(opened.session, from, null, new AbortController().signal)
  sendPrompt(opened.agent, 'first')
  await opened.agent.whenIdle()
  const created = opened.ctx.worktrees.sessionState(opened.session).created
  if (created === null) throw new Error('the requested worktree was not recorded')
  return created
}
