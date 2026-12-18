/** The worktree a Session requests before it starts: its record, its projection, and its creation. */

import { isAbsolute, relative, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'
import { WorktreeError } from './error.ts'
import { generatedWorktreeName } from './name.ts'
import { CREATED_RECORD, createdWorktreeSchema } from './projection.ts'
import type {
  CreatedWorktree, CreateWorktreePhase, CreateWorktreeRequest, MissingSessionWorktree, RestoredWorktree, RestoreWorktreeRequest,
  SessionWorktree, SessionWorktreeCreation, SessionWorktreeFailure, SessionWorktreeRecord, SessionWorktreeRequest,
  SessionWorktreeRestoration, SessionWorktreeWaiting,
} from './types.ts'

/** Plugin record type of worktree requests, withdrawals, and restoration steps. */
export const REQUEST_RECORD = 'plugin:worktree/request'

/**
 * Plugin record type under which earlier releases wrote the same payloads, and the creations of requested
 * worktrees. It is read and never written.
 */
const EARLIER_REQUEST_RECORD = 'plugin:client-ui-forge/worktree'

/** Prefix of the full names of remote-tracking branches, which a creation fetches first. */
const REMOTE_REF_PREFIX = 'refs/remotes/'

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** A request or withdrawal of the worktree a Session starts in, or a step of that worktree's restoration. */
    'plugin:worktree/request': SessionWorktreeRecord
  }
}

/** Host-only state of the `sessionWorktree` projection. */
export interface SessionWorktreeProjectionState {
  /** Open request, or null without one. */
  readonly request: SessionWorktreeRequest | null
  /** Created worktree, or null before creation. */
  readonly created: SessionWorktree | null
  /** Whether a turn has started; requests and withdrawals recorded afterwards are ignored. */
  readonly locked: boolean
  /** Whether a step has started; no worktree is created afterwards. */
  readonly stepped: boolean
  /** The Session's working directory as its log last recorded it, or null when none is recorded. */
  readonly cwd: string | null
  /** Whether a restoration started without a successful completion, including across reloads. */
  readonly restoring: boolean
}

const EMPTY: Omit<SessionWorktreeProjectionState, 'cwd'> = { request: null, created: null, locked: false, stepped: false, restoring: false }

const worktreeSchema: z.ZodType<SessionWorktree> = z.object({
  path: z.string().min(1),
  branch: z.string().min(1),
  from: z.string().min(1).nullable(),
  baseCommit: z.string().min(1),
  repositoryRoot: z.string().min(1),
}).strict()

const recordSchema: z.ZodType<SessionWorktreeRecord> = z.discriminatedUnion('action', [
  z.object({ action: z.literal('request'), from: z.string().min(1).nullable(), name: z.string().min(1).exactOptional() }).strict(),
  z.object({ action: z.literal('cancel') }).strict(),
  z.object({ action: z.literal('created'), worktree: worktreeSchema }).strict(),
  z.object({ action: z.literal('restoring') }).strict(),
  z.object({ action: z.literal('restored') }).strict(),
])

const stateSchema: z.ZodType<SessionWorktreeProjectionState> = z.object({
  request: z.object({ from: z.string().min(1).nullable(), name: z.string().min(1).nullable() }).strict().nullable(),
  created: worktreeSchema.nullable(),
  locked: z.boolean(),
  stepped: z.boolean(),
  restoring: z.boolean(),
  cwd: z.string().min(1).nullable(),
}).strict()

/**
 * The `sessionWorktree` unit. `request` and `cancel` records change the request
 * until the first `turn/start` or creation; the first creation of an open
 * request applies until the first `step/start`, read from the
 * `plugin:worktree/created` record, or from the `created` record that earlier
 * releases wrote. Records under the name earlier releases used fold as the
 * current ones. Records outside those periods leave the state
 * unchanged. The unit also follows the Session's working directory, so
 * clients, including the Session summary, see the created worktree only while
 * that directory is the worktree or lies below it. Restoration records retain
 * incomplete checkout recovery across reloads.
 */
export const sessionWorktreeProjection = {
  key: 'sessionWorktree',
  stateVersion: 1,
  stateSchema,
  init: header => ({ ...EMPTY, cwd: header.cwd ?? null }),
  apply,
  wire: {
    viewSchema: worktreeSchema.nullable(),
    view: state => state.cwd === null ? null : occupiedWorktree(state, state.cwd),
  },
} satisfies ProjectionDefinition<'sessionWorktree', SessionWorktreeProjectionState>

/**
 * The worktree a Session started in while the Session works in it.
 * @param state - recorded worktree.
 * @param directory - the Session's working directory.
 * @returns the worktree while `directory` is its directory or lies below it, else null.
 */
export function occupiedWorktree(state: SessionWorktreeProjectionState, directory: string): SessionWorktree | null {
  return state.created !== null && within(state.created.path, directory) ? state.created : null
}

/**
 * Whether a committed Session event can change the `sessionWorktree` state that `WorktreeService.sessionState` reports.
 * @param event - committed Session event.
 * @returns whether it is a turn start, a step start, a request record, or a worktree creation. A directory change is
 * none of these: `workspace-root/change` itself reports that the Session left its worktree.
 */
export function changesSessionWorktree(event: SessionEvent): boolean {
  if (event.type === 'turn/start' || event.type === 'step/start') return true
  const type = pluginRecordOf(event)?.type
  return type === REQUEST_RECORD || type === EARLIER_REQUEST_RECORD || type === CREATED_RECORD
}

/**
 * Whether `path` is `root` or lies below it.
 * @param root - absolute directory.
 * @param path - absolute path.
 * @returns whether `root` contains `path`.
 */
export function within(root: string, path: string): boolean {
  const rest = relative(root, path)
  return rest === '' || (rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest))
}

/**
 * The text of a failure: an Error's message, or else the thrown value as a string.
 * @param error - what was thrown.
 * @returns the text.
 */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function apply(state: SessionWorktreeProjectionState, event: SessionEvent): SessionWorktreeProjectionState {
  switch (event.type) {
    case 'turn/start':
      return state.locked ? state : { ...state, locked: true }
    case 'step/start':
      return state.stepped ? state : { ...state, stepped: true }
    case 'workspace-root/change':
      return state.cwd === event.data.cwd ? state : { ...state, cwd: event.data.cwd }
    // Every other event type, including plugin records, which sit outside SessionEventMap.
    default:
      return applyRecord(state, event)
  }
}

function applyRecord(state: SessionWorktreeProjectionState, event: SessionEvent): SessionWorktreeProjectionState {
  const record = pluginRecordOf(event)
  if (record?.type === CREATED_RECORD) {
    const created = createdWorktreeSchema.safeParse(record.data)
    return !created.success || state.created !== null || state.stepped || state.request === null
      ? state
      : { ...state, created: { ...created.data, from: state.request.from } }
  }
  if (record?.type !== REQUEST_RECORD && record?.type !== EARLIER_REQUEST_RECORD) return state
  const parsed = recordSchema.safeParse(record.data)
  if (!parsed.success) return state
  const data = parsed.data
  const settled = state.created !== null
  switch (data.action) {
    case 'request':
      return state.locked || settled ? state : { ...state, request: { from: data.from, name: data.name ?? null } }
    case 'cancel':
      return state.locked || settled || state.request === null ? state : { ...state, request: null }
    case 'created':
      return settled || state.stepped || state.request === null ? state : { ...state, created: data.worktree }
    case 'restoring':
      return !settled || state.restoring ? state : { ...state, restoring: true }
    case 'restored':
      return !state.restoring ? state : { ...state, restoring: false }
    /* v8 ignore next -- closed WorktreeRecord action union exhaustiveness guard */
    default: return assertNever(data, 'SessionWorktreeRecord.action')
  }
}

/**
 * A failed attempt to create a requested worktree; `cause` holds the creation's error. It keeps the code of a
 * worktree service failure, and reports any other failure, such as one of the working-directory or filesystem
 * service, as `WORKTREE_COMMAND_FAILED`.
 */
export class CreationFailure extends WorktreeError {
  /** Whether the branch or the checkout directory of that name already existed. */
  readonly exists: boolean

  /**
   * @param branch - branch the attempt created.
   * @param phase - step that failed.
   * @param reason - the creation's failure text.
   * @param cause - the creation's error.
   */
  constructor(readonly branch: string, readonly phase: CreateWorktreePhase, readonly reason: string, cause: unknown) {
    super(`The requested worktree ${branch} could not be created`, cause instanceof WorktreeError ? cause.code : 'WORKTREE_COMMAND_FAILED', { cause })
    this.name = 'CreationFailure'
    this.exists = this.code === 'WORKTREE_ALREADY_EXISTS'
  }
}

/**
 * The failure a waiting message shows for an attempt.
 * @param error - what the attempt threw.
 * @param from - base of the attempt, or null for HEAD.
 * @param fetch - whether the attempt fetched its remote base branch first.
 * @returns the failure.
 */
function failureOf(error: unknown, from: string | null, fetch: boolean): SessionWorktreeFailure {
  return error instanceof CreationFailure
    ? { branch: error.branch, from, fetch, phase: error.phase, message: error.reason, exists: error.exists }
    : { branch: null, from, fetch, phase: fetch ? 'fetch' : 'prepare', message: messageOf(error), exists: false }
}

/** The next decision on a message that waits after a failed or stopped attempt. */
type CreationDecision =
  /** Make another attempt; `fetch` false skips fetching a remote base branch for it. */
  | { readonly kind: 'retry'; readonly fetch: boolean }
  /** The request no longer asks for a worktree, so the message goes on. */
  | { readonly kind: 'recheck' }

/** Work on a Session's checkout that runs as maintenance of its Agent. */
export type HeldWork = (agent: Agent, signal: AbortSignal) => Promise<void>

/** A message's wait for the creation of the requested worktree. */
interface CreationHold {
  readonly kind: 'creation'
  /** Stops the running attempt. */
  stop: AbortController | undefined
  /** The wait for the next decision: another attempt, or reading the request again. */
  next: PromiseWithResolvers<CreationDecision> | undefined
}

/** A message's wait for the restoration or leaving of the removed worktree the Session works in. */
interface RestorationHold {
  readonly kind: 'restoration'
  /** Whether the check found the worktree gone. */
  waiting: boolean
  /** The wait for the work that restores or leaves the worktree, with its outcome. */
  next: PromiseWithResolvers<{ readonly work: HeldWork; readonly done: PromiseWithResolvers<void> }> | undefined
}

type Hold = CreationHold | RestorationHold

/** The service operations the creations run; kept narrow so this module never reaches Git directly. */
export interface CreationsHost {
  /** Create a branch and checkout and enter it, as `WorktreeService.create` does. */
  create(
    agent: Agent, request: CreateWorktreeRequest, signal: AbortSignal, onPhase: (phase: CreateWorktreePhase) => void,
  ): Promise<CreatedWorktree>
  /** Check a removed worktree out again, as `WorktreeService.restore` does. */
  restore(
    agent: Agent, request: RestoreWorktreeRequest, signal: AbortSignal, onPhase: (phase: Exclude<CreateWorktreePhase, 'fetch'>) => void,
  ): Promise<RestoredWorktree>
}

/**
 * Whether a revision is the full name of a remote-tracking branch, which a worktree creation fetches first.
 * @param ref - branch or revision, or null for HEAD.
 * @returns whether `ref` lies under `refs/remotes/`.
 */
function isRemoteRef(ref: string | null): boolean {
  return ref !== null && ref.startsWith(REMOTE_REF_PREFIX) && ref.length > REMOTE_REF_PREFIX.length
}

/**
 * Creates requested worktrees, one attempt per call on the requested branch
 * name or on a new generated one, fetching a remote-tracking base branch
 * first unless the attempt skips it, and holds the turn of a message while
 * the Session's worktree is not ready.
 * A hold is maintenance of the Session's Agent that starts while the message
 * enters the inbox, before the delivery wakes the Agent, so the Agent starts
 * the message's turn once the hold ends. A creation hold makes an attempt
 * and, after a failed or stopped one, waits for another attempt or for the
 * request to be withdrawn; a restoration hold checks the worktree the Session
 * works in and, when it is gone, waits until it is restored or left, or until
 * a later check finds it usable again. The
 * Agent's cancellation, the service's stop, and the signal of whoever asked
 * for the hold end it. The first step proposal of a Session whose request is
 * still open also creates the worktree, which covers a message no hold took.
 * The creation enters the created checkout and queues its directory notice;
 * at a step proposal
 * the notice joins the proposed messages so the first request already names
 * the new directory, a proposal without messages leaves it queued, and a
 * failure ends the turn with the request still open. A failed attempt may
 * leave its branch or checkout behind.
 */
export class WorktreeCreations {
  private readonly live = new Map<Session, SessionWorktreeCreation>()
  private readonly restorations = new Map<Session, SessionWorktreeRestoration>()
  private readonly failures = new Map<Session, SessionWorktreeFailure>()
  private readonly holds = new Map<Session, Hold>()
  private readonly lifetime = new AbortController()
  private readonly pending = new Set<Promise<unknown>>()
  /** Stop admission, cancel operations, and wait for their final callbacks. */
  readonly dispose: () => Promise<void>

  /**
   * @param ctx - context of the worktree service, which owns the step listener and the stop.
   * @param host - creates and restores checkouts.
   * @param states - reads the `sessionWorktree` projection of a Session.
   * @param prefix - branch name prefix that `generatedWorktreeName` combines with the Session id and random digits.
   * @param changed - called after the creation or restoration of a Session starts, changes phase, or ends, after its
   * failure changes, and after a wait starts or ends.
   */
  constructor(
    ctx: Context,
    private readonly host: CreationsHost,
    private readonly states: ProjectionHandle<SessionWorktreeProjectionState>,
    private readonly prefix: string,
    private readonly changed: (session: Session) => void,
  ) {
    ctx.on('agent/pre-step', async ({ agent, step, signal }, next): Promise<PreStepDecision> => await this.preStep(agent, step, signal, next))
    this.dispose = ctx.effect(() => async () => {
      this.lifetime.abort(new WorktreeError('worktree service disposed', 'WORKTREE_UNAVAILABLE'))
      await Promise.allSettled(this.pending)
    }, 'worktree: stop Session worktree operations')
  }

  /**
   * Read the running creation of a Session.
   * @param session - Session to read.
   * @returns the running creation, or null.
   */
  of(session: Session): SessionWorktreeCreation | null {
    return this.live.get(session) ?? null
  }

  /**
   * Read the running restoration of a Session.
   * @param session - Session to read.
   * @returns the running restoration, or null.
   */
  restorationOf(session: Session): SessionWorktreeRestoration | null {
    return this.restorations.get(session) ?? null
  }

  /**
   * Read the failed attempt that a waiting message saw last.
   * @param session - Session to read.
   * @returns the failure, or null.
   */
  failureOf(session: Session): SessionWorktreeFailure | null {
    return this.failures.get(session) ?? null
  }

  /**
   * Read what a message of a Session waits for before its turn starts.
   * @param session - Session to read.
   * @returns the creation or restoration the message waits for, or null while none waits.
   */
  waitingOf(session: Session): SessionWorktreeWaiting | null {
    const hold = this.holds.get(session)
    if (hold === undefined || (hold.kind === 'restoration' && !hold.waiting)) return null
    return hold.kind
  }

  /**
   * Forget the failure of a Session whose request changes or is withdrawn; the record of that change announces it.
   * @param session - Session whose failure no longer applies.
   */
  forget(session: Session): void {
    this.failures.delete(session)
  }

  /**
   * Hold the turn of a message entering the inbox of a Session whose
   * requested worktree does not exist yet, and create the worktree. Call it
   * while the message enters, before the delivery wakes the Agent. A Session
   * already held, or an Agent with other work, gets no new hold.
   * @param agent - Agent of the Session.
   * @param signal - ends the hold with its caller.
   */
  holdCreation(agent: Agent, signal: AbortSignal): void {
    this.hold(agent, signal, { kind: 'creation', stop: undefined, next: undefined }, (hold, held) => this.runCreation(agent, hold, held))
  }

  /**
   * Hold the turn of a message entering the inbox of a Session that works in
   * its created worktree while `check` decides whether that worktree is gone,
   * and until it is restored or left when it is. Call it while the message
   * enters, before the delivery wakes the Agent. A Session already held, or an
   * Agent with other work, gets no new hold.
   * @param agent - Agent of the Session.
   * @param signal - ends the hold with its caller.
   * @param check - answers whether the worktree is gone; a rejection lets the message go on.
   */
  holdRestoration(agent: Agent, signal: AbortSignal, check: (signal: AbortSignal) => Promise<MissingSessionWorktree | null>): void {
    this.hold(agent, signal, { kind: 'restoration', waiting: false, next: undefined },
      (hold, held) => this.runRestoration(agent, hold, check, held))
  }

  /**
   * Make another attempt for the message that waits after a failed or stopped one.
   * @param session - Session whose message waits.
   * @param fetch - false skips fetching a remote-tracking base branch for this attempt, which then starts from the
   * commit last fetched.
   * @returns whether a waiting message without a running attempt took the decision.
   */
  retry(session: Session, fetch: boolean): boolean {
    const hold = this.holds.get(session)
    if (hold?.kind !== 'creation' || hold.next === undefined) return false
    hold.next.resolve({ kind: 'retry', fetch })
    return true
  }

  /**
   * Read the request again after it changed: a request that no longer asks for a worktree lets the waiting message
   * go on, and a request that still does keeps it waiting for another attempt.
   * @param session - Session whose request changed.
   */
  recheck(session: Session): void {
    const hold = this.holds.get(session)
    if (hold?.kind !== 'creation') return
    const state = this.states.stateOf(session)
    if (state.request === null || state.created !== null || state.locked) hold.next?.resolve({ kind: 'recheck' })
  }

  /**
   * Run work on the removed worktree a message waits for, inside the wait; its success lets the message go on.
   * @param session - Session whose message waits.
   * @param work - restores or leaves the worktree.
   * @returns the work's outcome, or undefined when no message waits for the removed worktree.
   */
  within(session: Session, work: HeldWork): Promise<void> | undefined {
    const hold = this.holds.get(session)
    if (hold?.kind !== 'restoration' || hold.next === undefined) return undefined
    const done = Promise.withResolvers<void>()
    hold.next.resolve({ work, done })
    return done.promise
  }

  /**
   * Let the message that waits for the removed worktree of a Session go on without restoring or leaving the
   * worktree, as after a check that found it usable again. Without such a message the Session is unchanged.
   * @param session - Session whose worktree needs no restoration.
   */
  release(session: Session): void {
    void this.within(session, () => Promise.resolve())
  }

  /**
   * Stop the running attempt a message waits for; the message keeps waiting
   * with the request still open. Without such an attempt the Session is unchanged.
   * @param session - Session whose attempt stops.
   */
  stop(session: Session): void {
    const hold = this.holds.get(session)
    if (hold?.kind === 'creation') hold.stop?.abort()
  }

  /**
   * Check the removed worktree of a Session out again; the running
   * restoration is readable through {@link WorktreeCreations.restorationOf}
   * until it ends.
   * @param agent - Agent of the Session.
   * @param created - the worktree the Session created.
   * @param signal - cancellation of the restoration.
   * @param restored - runs once the checkout is usable: at once when it already is, else after the restoration and
   * before it ends, so both changes publish together.
   * @param available - checks whether the recorded checkout is already usable, within this operation's lifetime.
   * @throws the restoration's error when it fails; the cancellation reason once `signal` aborts.
   */
  async restore(
    agent: Agent,
    created: SessionWorktree,
    signal: AbortSignal,
    restored: () => void,
    available: (signal: AbortSignal) => Promise<boolean>,
  ): Promise<void> {
    await this.run(signal, async (operation) => {
      const usable = await available(operation)
      operation.throwIfAborted()
      if (usable) restored()
      else await this.restoreCheckout(agent, created, operation, restored)
    })
  }

  private async restoreCheckout(agent: Agent, created: SessionWorktree, signal: AbortSignal, restored: () => void): Promise<void> {
    const session = agent.session
    appendPluginRecord(session, REQUEST_RECORD, { action: 'restoring' })
    try {
      await this.host.restore(agent, created, signal, (phase) => {
        this.restorations.set(session, { phase })
        this.changed(session)
      })
      signal.throwIfAborted()
      appendPluginRecord(session, REQUEST_RECORD, { action: 'restored' })
      restored()
    } finally {
      this.restorations.delete(session)
      this.changed(session)
    }
  }

  /**
   * Create a Session's requested worktree on the requested branch name, or on a
   * new generated one, enter it, and record it on the Session. The running
   * creation is readable through {@link WorktreeCreations.of} until the record
   * exists or the attempt fails.
   * @param agent - Agent of the Session.
   * @param request - base, or null for HEAD of the current checkout, and branch name, or null to generate one.
   * @param signal - cancellation of the attempt.
   * @param held - whether a message waits for the creation before its turn starts.
   * @param fetch - whether the attempt fetches its base first; true only for a remote-tracking base branch.
   * @returns the created worktree.
   * @throws {@link CreationFailure} when the attempt fails; the cancellation reason once `signal` aborts.
   */
  async create(
    agent: Agent, request: SessionWorktreeRequest, signal: AbortSignal, held: boolean, fetch: boolean,
  ): Promise<CreatedWorktree> {
    return await this.run(signal, operation => this.createCheckout(agent, request, operation, held, fetch))
  }

  private async createCheckout(
    agent: Agent, { from, name }: SessionWorktreeRequest, signal: AbortSignal, held: boolean, fetch: boolean,
  ): Promise<CreatedWorktree> {
    const session = agent.session
    let status: SessionWorktreeCreation = {
      phase: fetch ? 'fetch' : 'prepare', branch: name ?? generatedWorktreeName(this.prefix, session.id), from, fetch, held,
    }
    this.failures.delete(session)
    this.live.set(session, status)
    this.changed(session)
    try {
      let created: CreatedWorktree
      try {
        const request = { name: status.branch, ...from === null ? {} : { from }, ...fetch ? { fetch } : {} }
        created = await this.host.create(agent, request, signal, (phase) => {
          status = { ...status, phase }
          this.live.set(session, status)
          this.changed(session)
        })
      } catch (error) {
        signal.throwIfAborted()
        throw new CreationFailure(status.branch, status.phase, messageOf(error), error)
      }
      signal.throwIfAborted()
      return created
    } finally {
      // After the `plugin:worktree/created` record, so a follower never sees the creation end without its result.
      this.live.delete(session)
      this.changed(session)
    }
  }

  /**
   * Run a hold as maintenance of the Agent, which latches the delivery's wake until the hold ends.
   * @param agent - Agent of the Session.
   * @param signal - ends the hold with its caller.
   * @param hold - the hold's state.
   * @param body - waits for the worktree; settles once the message may go on.
   */
  private hold<H extends Hold>(agent: Agent, signal: AbortSignal, hold: H, body: (hold: H, signal: AbortSignal) => Promise<void>): void {
    if (this.lifetime.signal.aborted || signal.aborted) return
    const session = agent.session
    if (this.holds.has(session)) return
    let task: Promise<void>
    try {
      task = agent.runMaintenance(async (maintenance) => {
        // Leave the inbox mutation that announced the message before the hold touches the Session.
        await Promise.resolve()
        try {
          await body(hold, AbortSignal.any([maintenance, this.lifetime.signal, signal]))
        } catch (error) {
          // Only the Agent's cancellation or disposal, the service's stop, and the caller's signal reject a hold's waits.
          void error
        } finally {
          this.holds.delete(session)
          this.failures.delete(session)
          this.changed(session)
        }
      })
    } catch (error) {
      void error // A running turn or other maintenance owns the Agent, so the message takes its usual path.
      return
    }
    this.holds.set(session, hold)
    void this.join(task)
  }

  private async run<T>(signal: AbortSignal, body: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const operation = AbortSignal.any([signal, this.lifetime.signal])
    operation.throwIfAborted()
    return await this.join(body(operation))
  }

  private async join<T>(task: Promise<T>): Promise<T> {
    this.pending.add(task)
    try {
      return await task
    } finally {
      this.pending.delete(task)
    }
  }

  /**
   * Make attempts until one creates the worktree or the request no longer asks
   * for one, waiting for a decision after each failed or stopped attempt.
   */
  private async runCreation(agent: Agent, hold: CreationHold, signal: AbortSignal): Promise<void> {
    const session = agent.session
    let skipFetch = false
    for (;;) {
      const state = this.states.stateOf(session)
      if (state.request === null || state.created !== null || state.locked) return
      const stop = new AbortController()
      hold.stop = stop
      const fetch = !skipFetch && isRemoteRef(state.request.from)
      try {
        await this.create(agent, state.request, AbortSignal.any([signal, stop.signal]), true, fetch)
        return
      } catch (error) {
        signal.throwIfAborted()
        if (stop.signal.aborted) this.failures.delete(session)
        else this.failures.set(session, failureOf(error, state.request.from, fetch))
        this.changed(session)
      } finally {
        hold.stop = undefined
      }
      const decision = await this.wait(hold, signal)
      // A recheck decides only once the request no longer asks for a worktree.
      if (decision.kind === 'recheck') return
      skipFetch = !decision.fetch
    }
  }

  /** Check the worktree the Session works in and, when it is gone, run the work that restores or leaves it until one succeeds. */
  private async runRestoration(
    agent: Agent,
    hold: RestorationHold,
    check: (signal: AbortSignal) => Promise<MissingSessionWorktree | null>,
    signal: AbortSignal,
  ): Promise<void> {
    let missing: MissingSessionWorktree | null
    try {
      missing = await check(signal)
    } catch (error) {
      // Without an answer from the filesystem or Git no surface offers a restoration, so the message goes on.
      signal.throwIfAborted()
      void error
      return
    }
    if (missing === null) return
    hold.waiting = true
    this.changed(agent.session)
    for (;;) {
      const { work, done } = await this.wait(hold, signal)
      try {
        await work(agent, signal)
      } catch (error) {
        done.reject(error)
        signal.throwIfAborted()
        continue
      }
      done.resolve()
      return
    }
  }

  /** Wait for the next decision on a hold; rejects with the abort reason once `signal` aborts. */
  private async wait<T>(hold: { next: PromiseWithResolvers<T> | undefined }, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted()
    const next = Promise.withResolvers<T>()
    hold.next = next
    const abort = (): void => { next.reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    try {
      return await next.promise
    } finally {
      signal.removeEventListener('abort', abort)
      hold.next = undefined
    }
  }

  private async preStep(agent: Agent, step: number, signal: AbortSignal, next: () => Promise<PreStepDecision>): Promise<PreStepDecision> {
    const state = this.states.stateOf(agent.session)
    if (step !== 1 || state.request === null || state.created !== null || state.stepped) return await next()
    await this.create(agent, state.request, signal, false, isRemoteRef(state.request.from))
    const decision = await next()
    if (decision.kind === 'reject' || decision.messages.length === 0) return decision
    const notices = agent.inbox.nextStep.filter(message => message.source.kind === 'working-directory')
    for (const notice of notices) agent.inbox.remove(notice.id)
    return notices.length === 0 ? decision : { ...decision, messages: [...decision.messages, ...notices] }
  }
}
