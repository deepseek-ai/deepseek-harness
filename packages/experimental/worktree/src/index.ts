/**
 * Creates a new Git branch and checkout, then changes the calling Session's working directory; moves the
 * Session into an existing checkout of the pool; returns the Session to the source checkout; restores a
 * removed checkout; and creates the worktree a Session requests before it starts.
 */

import { Context, Service, type Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-fs'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import * as sandboxPolicyGit from '@deepseek-ai/dsh-sandbox-policy-git'
import type {} from '@deepseek-ai/dsh-settings'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import type { Session, SessionEvent, SessionId, UserMessage } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type { WorkingDirectoryHost } from '@deepseek-ai/dsh-working-directory'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { within, WorktreeReclamation } from './archive.ts'
import { inspectSource, listWorktreeBases, missingSessionWorktree, sourceBlocker } from './checkout.ts'
import type { GitQuery, SourceCheckout } from './checkout.ts'
import { WorktreeError } from './error.ts'
import { PREPARE_DIRECTORY } from './directory.ts'
import { generatedWorktreeName } from './name.ts'
import { runCommand, scanCommand } from './process.ts'
import type { ProcessConfig } from './process.ts'
import { CREATED_RECORD, ENTERED_RECORD, worktreeProjection } from './projection.ts'
import type { WorktreeProjectionState } from './projection.ts'
import { checkoutIdentity, registration, removeCheckout } from './removal.ts'
import type { GitScan } from './removal.ts'
import {
  changesSessionWorktree, messageOf, occupiedWorktree, REQUEST_RECORD, sessionWorktreeProjection, WorktreeCreations,
} from './session-worktree.ts'
import type { HeldWork, SessionWorktreeProjectionState } from './session-worktree.ts'
import type {
  CreatedWorktree, CreateWorktreePhase, CreateWorktreeRequest, EnteredWorktree, EnterWorktreeRequest, MissingSessionWorktree,
  RestoredWorktree, RestoreWorktreeRequest, SessionWorktree, SessionWorktreeState, WorktreeBases,
  WorktreeCleanup, WorktreeSource,
} from './types.ts'

export type * from './types.ts'
export { WorktreeError, type WorktreeErrorCode } from './error.ts'

/** Worktree location, generated names, executables, subprocess resource limits, and the archive cleanup switch. */
export interface Config {
  /** Keep every checkout when its Session is archived; editable live from the Plugins page. */
  retainOnArchive: Volatile<boolean>
  /** Relative checkout pool inside the source repository. */
  directory?: string
  /** Prefix for automatically generated branch and checkout names. */
  namePrefix?: string
  /** Executable name or absolute execution-world path of a Git release that honors `GIT_NO_LAZY_FETCH`. */
  gitCommand?: string
  /** Node executable used for sandboxed directory allocation. */
  nodeCommand?: string
  /** Deadline in milliseconds for one command. */
  timeoutMs?: number
  /** Subprocess termination grace in milliseconds. */
  graceMs?: number
  /**
   * Maximum captured bytes per subprocess output stream; archive inspection
   * streams `git status`, and inspection and restoration stream the worktree
   * listing, so it bounds only their stderr.
   */
  maxOutputBytes?: number
  /**
   * Deadline in milliseconds for one Git query of `inspectSource`, `checkMissing`, `request`, and `baseBranches`,
   * which an interface or a waiting message waits on.
   */
  queryTimeoutMs?: number
  /** Most local branches, and most branches of each remote, that `baseBranches` lists. */
  maxBaseBranches?: number
  /** Maximum bytes of the ref listing `baseBranches` reads; a repository's refs can far exceed other Git output. */
  maxBaseListBytes?: number
}

type ResolvedConfig = Required<Config> & ProcessConfig

interface WorktreeSpec {
  branch: string
  revision: string
  /** Whether the remote-tracking branch `revision` is fetched before it is resolved. */
  fetch: boolean
}

/** Prefix of the full names of remote-tracking branches. */
const REMOTE_REFS = 'refs/remotes/'

/** Runs one confined Git command; output with an exit code outside `allowedExitCodes` throws. */
type GitRun = (directory: string, args: string[], allowedExitCodes?: number[], env?: NodeJS.ProcessEnv) => ReturnType<typeof runCommand>

declare module '@deepseek-ai/cordis' {
  interface Context {
    worktrees: WorktreeService
  }
  interface Events {
    /**
     * What `sessionState` reports for a Session may have changed: its request, its created worktree, a creation or
     * restoration and its step, the failure a waiting message saw, the wait itself, or the missing worktree. A
     * directory change that takes the Session out of its worktree is not announced; `workspace-root/change` reports it.
     * @param session - Session whose state to read again.
     * @mode emit
     */
    'worktree/session-changed'(session: Session): void
  }
}

/** Reject path traversal independently of Git's branch-name grammar. */
function relativePath(value: string): boolean {
  return value.length > 0 && !value.includes('\\') && !value.includes(':')
    && value.split('/').every(part => part.length > 0 && part !== '.' && part !== '..')
}

/**
 * Creates retained Git worktrees under the mounted filesystem and sandbox
 * providers, moves Sessions into and out of them, records each creation and
 * entry in the Session log, and reclaims a clean, unreferenced checkout when
 * the Session that created it is archived. It also keeps the worktree a
 * Session requests before it starts: the request is a log record, the
 * worktree is created while the Session's first message waits or at its first
 * step proposal, and a message waits again while that worktree is gone. A
 * worktree is a directory on this machine, so the service refuses with
 * `WORKTREE_HOST_UNSUPPORTED` a creation or entry while the Session's tool
 * calls run on an execution host, and the selection of an execution host
 * while the Session's directory is in a worktree its log records.
 */
export class WorktreeService extends Service {
  static inject = ['workingDirectory', 'fs', 'subprocess', 'sandbox', 'sandboxPolicy', 'sessionProjections']

  static Config = z.object({
    retainOnArchive: z.boolean().default(false).volatile(),
    directory: z.string().default('.agents/worktrees'),
    namePrefix: z.string().default('dsh-'),
    gitCommand: z.string().default('git'),
    nodeCommand: z.string().default('node'),
    timeoutMs: z.number().default(300_000),
    graceMs: z.number().default(3_000),
    maxOutputBytes: z.number().default(65_536),
    queryTimeoutMs: z.number().default(10_000),
    maxBaseBranches: z.number().default(50),
    maxBaseListBytes: z.number().default(8_388_608),
  })

  private readonly config: ResolvedConfig
  private readonly lifetime = new AbortController()
  private readonly pending = new Set<Promise<unknown>>()
  private readonly checkouts = new Map<string, Promise<void>>()
  private projection!: ProjectionHandle<WorktreeProjectionState>
  private reclamation: WorktreeReclamation | undefined
  private sessionStates!: ProjectionHandle<SessionWorktreeProjectionState>
  private creations!: WorktreeCreations
  /** What the last `checkMissing` of each Session found; a Session has an entry only while its worktree is gone. */
  private readonly missing = new WeakMap<Session, MissingSessionWorktree>()

  constructor(ctx: Context, config: Config) {
    super(ctx, 'worktrees')
    this.config = config as ResolvedConfig
    if (!relativePath(this.config.directory)) throw new Error('worktree: directory must be a relative directory without dot segments')
    if (!relativePath(`${this.config.namePrefix}name`) || this.config.namePrefix.startsWith('-')) {
      throw new Error('worktree: namePrefix must produce a relative branch name')
    }
    for (const key of ['gitCommand', 'nodeCommand'] as const) {
      if (this.config[key].trim().length === 0) throw new Error(`worktree: ${key} must not be empty`)
    }
    for (const key of ['timeoutMs', 'graceMs', 'maxOutputBytes', 'queryTimeoutMs', 'maxBaseBranches', 'maxBaseListBytes'] as const) {
      const value = this.config[key]
      if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_TIMER_DELAY_MS) {
        throw new Error(`worktree: ${key} must be a positive integer no greater than ${MAX_TIMER_DELAY_MS}`)
      }
    }
    ctx.effect(() => async () => {
      this.lifetime.abort(new WorktreeError('worktree service disposed', 'WORKTREE_UNAVAILABLE'))
      await Promise.allSettled(this.pending)
    })
    // The worktree surfaces draw the retain switch on this row's Plugins page.
    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    this.projection = await ctx.sessionProjections.register(worktreeProjection)
    ctx.on('working-directory/access', async ({ agent, path, signal, host }, next) => {
      if (host !== undefined && host !== null) await this.refuseHostInWorktree(agent, path, signal, host)
      return await next()
    })
    const stateOwner = ctx.plugin({
      name: 'worktree-session-state',
      inject: ['sessionProjections'],
      apply: async (scope: Context) => {
        this.sessionStates = await scope.sessionProjections.register(sessionWorktreeProjection)
      },
    })
    await stateOwner
    // The step listener and the Session event listener read the Session state, so they start once its reader is ready.
    const changed = (session: Session): void => { ctx.emit('worktree/session-changed', session) }
    const creations = new WorktreeCreations(ctx, {
      create: (agent, request, signal, onPhase) => this.create(agent, request, signal, onPhase),
      restore: (agent, request, signal, onPhase) => this.restore(agent, request, signal, onPhase),
    }, this.sessionStates, this.config.namePrefix, changed)
    this.creations = creations
    const events = ctx.on('session/event', (session: Session, event: SessionEvent) => {
      if (changesSessionWorktree(event)) changed(session)
    })
    ctx.effect(function* () {
      yield stateOwner.dispose
      yield events
      yield creations.dispose
    }, 'worktree: drain Session worktree operations before releasing their state')
    // Git in a worktree writes the repository's Git directory, outside the Session's workspace root.
    await this.ctx.plugin(sandboxPolicyGit)
    // Reclamation needs the Workspace archive events and the Session corpus; without
    // them the service only creates and restores, as a headless profile composes it.
    this.ctx.inject(['workspaceRegistry', 'sessionQuery', 'sessions', 'workingDirectory'], (scope) => {
      const reclamation = new WorktreeReclamation(scope, {
        retainOnArchive: () => this.config.retainOnArchive.get(),
        exclusiveCheckout: (path, body) => this.exclusiveCheckout(path, body),
        removeCheckout: (request, signal, admit) => this.removeCheckout(request, signal, admit),
      }, this.projection)
      this.reclamation = reclamation
      scope.effect(() => () => { this.reclamation = undefined })
    })
  }

  /**
   * Create a fresh branch and checkout at a pinned local revision, then enter it. A request that asks to fetch
   * first fetches its remote-tracking branch, only that branch and without tags, then pins the fetched commit.
   * Existing branches or checkout paths fail. Uncommitted files stay in the source checkout.
   * Checkout disables configured clean, smudge, and process filters without changing Git config.
   * Repository-local replacement refs still apply; baseCommit reports the resolved object name.
   * The new checkout becomes current only after Git setup succeeds. Failures may retain newly
   * allocated Git/filesystem artifacts; no branch or checkout is removed automatically.
   * @param agent - caller whose current directory selects the source repository and file policy.
   * @param request - optional new name, local revision, and fetch switch; defaults are generated name, HEAD, and no fetch.
   * @param signal - cancellation of lookup, creation, and working-directory publication.
   * @param onPhase - receives each stage before it begins; it must not throw.
   * @returns canonical checkout path, branch name, pinned commit, and source repository root.
   * @throws {WorktreeError} for an invalid request, a fetch request whose `from` is not a remote-tracking branch of a
   *   configured remote, an existing branch or path, or a failed, oversized, or timed-out command, including the
   *   fetch; a failure after allocation keeps its `name` and `code` and adds retained-artifact context.
   * @throws {WorktreeError} `WORKTREE_HOST_UNSUPPORTED` before request validation, any command, or any
   *   directory allocation when the Session's tool calls run on an execution host.
   */
  async create(
    agent: Agent,
    request: CreateWorktreeRequest = {},
    signal?: AbortSignal,
    onPhase?: (phase: CreateWorktreePhase) => void,
  ): Promise<CreatedWorktree> {
    const operationSignal = signal === undefined ? this.lifetime.signal : AbortSignal.any([this.lifetime.signal, signal])
    operationSignal.throwIfAborted()
    this.assertLocalMachine(agent)
    const operation = this.createCheckout(agent, this.resolve(agent, request), operationSignal, onPhase)
    this.pending.add(operation)
    try {
      return await operation
    } finally {
      this.pending.delete(operation)
    }
  }

  /**
   * Check out a removed worktree again at its recorded directory: its branch
   * when the branch still exists, otherwise a new branch of the same name at
   * `baseCommit`. Only the missing target's unlocked registration is removed, and an
   * existing directory fails. Changes that were never committed are not
   * recovered. Checkout disables configured clean, smudge, and process filters,
   * as creation does. The calling Session's working directory does not change.
   * Failures may retain newly allocated Git/filesystem artifacts.
   * @param agent - caller whose sandbox policy confines the commands.
   * @param request - recorded directory, branch, base commit, and source repository root.
   * @param signal - cancellation of the restoration.
   * @param onPhase - receives each stage before it begins, never `fetch`; it must not throw.
   * @returns the directory and whether the branch was created again.
   * @throws {WorktreeError} for an invalid request, an existing path, a locked registration, or a failed, oversized,
   *   or timed-out command; a failure after allocation keeps its `name` and `code` and adds retained-artifact context.
   */
  async restore(
    agent: Agent,
    request: RestoreWorktreeRequest,
    signal?: AbortSignal,
    onPhase?: (phase: Exclude<CreateWorktreePhase, 'fetch'>) => void,
  ): Promise<RestoredWorktree> {
    const operationSignal = signal === undefined ? this.lifetime.signal : AbortSignal.any([this.lifetime.signal, signal])
    operationSignal.throwIfAborted()
    const operation = this.exclusiveCheckout(request.path, () => this.restoreCheckout(agent, request, operationSignal, onPhase))
    this.pending.add(operation)
    try {
      return await operation
    } finally {
      this.pending.delete(operation)
    }
  }

  /**
   * Move the calling Session into an existing worktree in the pool of the checkout it works in. The
   * directory `name` selects must lie inside that pool and be a registered worktree of the repository;
   * neither Git state nor files change. The Session's log records the entry, so {@link exit} returns it to
   * the checkout it entered from. Archiving the Session never removes a checkout it only entered.
   * @param agent - caller whose current directory selects the checkout and its pool.
   * @param request - name of the worktree inside the pool.
   * @param signal - cancellation of lookup and of the working-directory change.
   * @returns the entered checkout, its branch, and the checkout the Session entered from.
   * @throws {WorktreeError} `WORKTREE_INVALID_ARGUMENT` for a name that is not a relative path inside the pool,
   *   `WORKTREE_NOT_FOUND` when the pool holds no registered worktree of that name, a command failure, and
   *   `WORKTREE_UNAVAILABLE` after service disposal; or the working-directory service's error when the
   *   registered directory no longer exists.
   * @throws {WorktreeError} `WORKTREE_HOST_UNSUPPORTED` before request validation or any command when the Session's
   *   tool calls run on an execution host.
   */
  async enter(agent: Agent, request: EnterWorktreeRequest, signal?: AbortSignal): Promise<EnteredWorktree> {
    const operationSignal = signal === undefined ? this.lifetime.signal : AbortSignal.any([this.lifetime.signal, signal])
    operationSignal.throwIfAborted()
    this.assertLocalMachine(agent)
    const operation = this.enterCheckout(agent, request, operationSignal)
    this.pending.add(operation)
    try {
      return await operation
    } finally {
      this.pending.delete(operation)
    }
  }

  /**
   * Return the calling Session from the worktree it works in to the checkout it entered that worktree
   * from: the source checkout of a creation, or the checkout whose pool holds an entered worktree. The
   * worktree is the recorded creation or entry, the Session's own or fork-inherited, with the longest
   * directory containing the Session's current directory. Its checkout and branch remain.
   * @param agent - caller whose current directory lies in a recorded worktree.
   * @param signal - cancellation of directory validation and of the working-directory change.
   * @returns the worktree the Session left; the Session now works in its `repositoryRoot`.
   * @throws {WorktreeError} `WORKTREE_NOT_ENTERED` when no recorded worktree contains the current directory and
   *   `WORKTREE_UNAVAILABLE` after service disposal, or the working-directory service's error when the source
   *   checkout no longer exists.
   */
  async exit(agent: Agent, signal?: AbortSignal): Promise<CreatedWorktree | EnteredWorktree> {
    const operationSignal = signal === undefined ? this.lifetime.signal : AbortSignal.any([this.lifetime.signal, signal])
    operationSignal.throwIfAborted()
    const cwd = await this.ctx.workingDirectory.ensure(agent, operationSignal)
    const left = this.recordedWorktree(agent.session, cwd)
    if (left === undefined) {
      throw new WorktreeError(`cannot exit a worktree: no recorded worktree contains the working directory ${JSON.stringify(cwd)}`, 'WORKTREE_NOT_ENTERED')
    }
    await this.ctx.workingDirectory.set(agent, left.repositoryRoot, operationSignal)
    return left
  }

  /**
   * Read the archive cleanup of a Session's created checkout; waiting never
   * starts one. Absent without the Workspace and query providers.
   * @param sessionId - archived or deleted Session whose cleanup is read; reading neither loads nor resumes it.
   * @param revision - null reads at once; a matching revision waits for that attempt to settle.
   * @returns the attempt state, or null when none exists, the revision was superseded, or the service is stopping.
   */
  async cleanupOf(sessionId: SessionId, revision: number | null): Promise<WorktreeCleanup | null> {
    return await this.reclamation?.cleanupOf(sessionId, revision) ?? null
  }

  /**
   * Read the request, creation, and restoration of the worktree a Session starts in. Each
   * `worktree/session-changed` event announces that the answer may have changed.
   * @param session - Session to read.
   * @returns the state; `missing` is what the last {@link WorktreeService.checkMissing} found while the Session
   * still works in its worktree.
   */
  sessionState(session: Session): SessionWorktreeState {
    const state = this.sessionStates.stateOf(session)
    const occupied = occupiedWorktree(state, this.ctx.workingDirectory.get(session))
    return {
      editable: !state.locked && state.created === null,
      namePrefix: this.config.namePrefix,
      request: state.request,
      created: state.created,
      creation: this.creations.of(session),
      failure: this.creations.failureOf(session),
      missing: occupied === null ? null : this.missing.get(session) ?? null,
      restoration: this.creations.restorationOf(session),
      waiting: this.creations.waitingOf(session),
    }
  }

  /**
   * Inspect the checkout a Session works in as the source of a new worktree. Git reads refs and configuration
   * under the Session's sandbox policy, each query within `queryTimeoutMs`.
   * @param session - Session whose current directory is inspected.
   * @param signal - cancellation of the inspection.
   * @returns the checked-out branch, the commit, and why the Session's sandbox blocks a new worktree, or undefined
   * outside a Git checkout.
   * @throws {WorktreeError} for a failed, oversized, or timed-out command, and `WORKTREE_UNAVAILABLE` after service disposal.
   */
  async inspectSource(session: Session, signal: AbortSignal): Promise<WorktreeSource | undefined> {
    return await this.tracked(signal, async (control) => {
      const source = await this.sourceOf(session, control)
      if (source === undefined) return undefined
      return { branch: source.branch, commit: source.commit, blocker: await sourceBlocker(this.ctx, session, source, control) }
    })
  }

  /**
   * Check whether the worktree a Session started in and works in is gone, and whether its branch still exists.
   * {@link WorktreeService.sessionState} reports the answer until the next check or a restoration replaces it;
   * a change is announced with `worktree/session-changed`. A Session that changes directory during the check gets
   * no answer. An answer that the worktree is usable lets a message that waits for its restoration go on, which
   * covers a worktree put back outside the Session.
   * @param session - Session to check.
   * @param signal - cancellation of the check.
   * @returns the unavailable worktree, or null for a valid checkout, a Session working elsewhere, and a Session that
   * moved during the check.
   * @throws when the filesystem or Git cannot answer; `sessionState` then reports no missing worktree, so no surface
   * offers a restoration.
   */
  async checkMissing(session: Session, signal: AbortSignal): Promise<MissingSessionWorktree | null> {
    return await this.tracked(signal, async (control) => {
      const directory = this.ctx.workingDirectory.get(session)
      const stays = (): boolean => !control.aborted && this.ctx.workingDirectory.get(session) === directory
      let missing: MissingSessionWorktree | null
      try {
        missing = await this.readMissing(session, directory, control)
      } catch (error) {
        if (stays()) this.recordMissing(session, null)
        throw error
      }
      if (!stays()) return null
      this.recordMissing(session, missing)
      if (missing === null) this.creations.release(session)
      return missing
    })
  }

  /**
   * List the branches that can start a worktree of the checkout a Session works in: the checked-out branch, each
   * remote's default branch, other local branches, and each remote's other remote-tracking branches, remotes in the
   * order the remote the checked-out branch tracks, `origin`, then the others.
   * @param session - Session whose checkout is read.
   * @param query - text the branch names must contain, ignoring case; empty for every branch.
   * @param signal - cancellation of the listing.
   * @returns the branches, at most `maxBaseBranches` local branches and `maxBaseBranches` per remote, most recently
   * committed first.
   * @throws {WorktreeError} `WORKTREE_NOT_A_CHECKOUT` outside a checkout, `WORKTREE_OUTPUT_TOO_LARGE` when the listed
   *   refs exceed `maxBaseListBytes`, and a failed or timed-out command.
   */
  async baseBranches(session: Session, query: string, signal: AbortSignal): Promise<WorktreeBases> {
    return await this.tracked(signal, async (control) => {
      const policy = this.ctx.sandboxPolicy.resolve({ session })
      const source = await this.checkoutOf(session, control)
      const read = this.queryRunner(policy, control)
      const list = this.queryRunner(policy, control, this.config.maxBaseListBytes)
      return await listWorktreeBases({ read, list }, source, query, this.config.maxBaseBranches)
    })
  }

  /**
   * Request that a Session start in a new worktree, replacing an open request: the worktree is created on the
   * branch `name`, or on a generated branch per attempt when it is null, from `from`, or from HEAD of the current
   * checkout when it is null, while the Session's first message waits ({@link WorktreeService.holdTurn}) or at its
   * first step proposal; a remote-tracking `from` is fetched first. A message that already waits after a failed or
   * stopped attempt keeps waiting for {@link WorktreeService.retry}.
   * @param session - Session without a started turn.
   * @param from - full name of a local or remote-tracking base branch, or null for HEAD.
   * @param name - new branch name, or null to generate one per attempt.
   * @param signal - cancellation of the branch name check.
   * @throws {WorktreeError} `WORKTREE_INVALID_ARGUMENT` when `from` is empty or `name` is no valid branch name;
   *   `WORKTREE_ALREADY_EXISTS` when the checkout has a local branch named `name`; `WORKTREE_NOT_A_CHECKOUT` when a
   *   name is checked outside a checkout; `WORKTREE_SESSION_STARTED` after a turn started or the worktree was
   *   created; `WORKTREE_SESSION_BUSY` while the worktree is being created.
   */
  async request(session: Session, from: string | null, name: string | null, signal: AbortSignal): Promise<void> {
    await this.tracked(signal, async (control) => {
      if (from?.length === 0) throw new WorktreeError('worktree from must name a branch', 'WORKTREE_INVALID_ARGUMENT')
      this.changeable(session)
      if (name !== null) {
        await this.assertNewBranch(session, name, control)
        // The Session may have started or begun a creation while Git answered.
        this.changeable(session)
      }
      this.creations.forget(session)
      appendPluginRecord(session, REQUEST_RECORD, { action: 'request', from, ...name === null ? {} : { name } })
      this.creations.recheck(session)
    })
  }

  /**
   * Withdraw the open worktree request of a Session with its failed attempt, which lets a waiting message go on in
   * the current checkout; without a request the Session is unchanged.
   * @param session - Session without a started turn.
   * @throws {WorktreeError} `WORKTREE_SESSION_STARTED` after a turn started or the worktree was created;
   *   `WORKTREE_SESSION_BUSY` while the worktree is being created.
   */
  cancel(session: Session): void {
    if (this.changeable(session).request === null) return
    this.creations.forget(session)
    appendPluginRecord(session, REQUEST_RECORD, { action: 'cancel' })
    this.creations.recheck(session)
  }

  /**
   * Stop the creation a message of the Session waits for; the message keeps waiting with the request still open.
   * Without such a creation the Session is unchanged.
   * @param session - Session whose creation stops.
   */
  stopCreation(session: Session): void {
    this.creations.stop(session)
  }

  /**
   * Make another attempt, on the requested branch name or a new generated one, at the worktree a message of the
   * Session waits for after a failed or stopped attempt.
   * @param session - Session whose message waits.
   * @param fetch - false skips fetching a remote-tracking base branch for this attempt, which then starts from the
   * commit last fetched.
   * @throws {WorktreeError} `WORKTREE_NOT_WAITING` when no message waits or an attempt is running.
   */
  retry(session: Session, fetch: boolean): void {
    if (!this.creations.retry(session, fetch)) {
      throw new WorktreeError('No message waits for another attempt at the worktree', 'WORKTREE_NOT_WAITING')
    }
  }

  /**
   * Check the worktree a Session started in out again at its recorded directory when that directory is gone: its
   * branch when the branch still exists, otherwise a new branch of the same name at the base commit. Changes that
   * were never committed are not recovered. Runs as Agent maintenance, inside the wait of a message that waits for
   * the restoration, which then goes on; a worktree whose directory is usable is left unchanged and is no longer
   * reported as missing.
   * @param agent - Agent of the Session whose worktree directory is gone.
   * @param signal - cancellation, which aborts the restoration.
   * @throws {WorktreeError} `WORKTREE_NO_SESSION_WORKTREE` without a created worktree; `WORKTREE_SESSION_BUSY` while the
   *   Agent has other work; {@link WorktreeService.restore}'s failures when Git fails.
   */
  async restoreMissing(agent: Agent, signal: AbortSignal): Promise<void> {
    const session = agent.session
    const created = this.startedIn(session)
    await this.maintain(agent, async (held, work) => {
      await this.creations.restore(held, created, AbortSignal.any([signal, work]),
        () => { this.recordMissing(session, null) },
        async check => await this.readMissing(session, created.path, check) === null)
    })
  }

  /**
   * Move a Session from the worktree it started in to the source checkout that worktree came from. Runs as Agent
   * maintenance, inside the wait of a message that waits for the removed worktree, which then goes on.
   * @param agent - Agent of a Session with a created worktree.
   * @param signal - cancellation of the directory change.
   * @throws {WorktreeError} `WORKTREE_NO_SESSION_WORKTREE` without a created worktree; `WORKTREE_SESSION_BUSY` while the
   *   Agent has other work; or the working-directory service's error when the source checkout no longer exists.
   */
  async continueInProject(agent: Agent, signal: AbortSignal): Promise<void> {
    const created = this.startedIn(agent.session)
    await this.maintain(agent, async (held, work) => {
      await this.ctx.workingDirectory.set(held, created.repositoryRoot, AbortSignal.any([this.lifetime.signal, signal, work]))
    })
  }

  /**
   * Hold the turn of a message entering a Session's next-turn queue while the Session's requested worktree does not
   * exist yet, or while the worktree the Session works in is checked and, when gone, until it is restored or left.
   * Call it from an `agent/inbox/inserted` listener: the message is entering, so the delivery has not woken the
   * Agent yet and its wake waits for the hold. The caller offers what ends a wait: {@link WorktreeService.retry},
   * {@link WorktreeService.cancel}, {@link WorktreeService.restoreMissing}, and
   * {@link WorktreeService.continueInProject}; a {@link WorktreeService.checkMissing} that finds the worktree
   * usable again ends the wait for a restoration too. A message for the next step, such as a notice another plugin queues,
   * opens no turn and gets no hold, and neither does a message of an Agent with other work.
   * @param agent - Agent whose inbox receives the message.
   * @param message - the entering message.
   * @param signal - ends the hold when the caller stops, after which the message goes on.
   */
  holdTurn(agent: Agent, message: UserMessage, signal: AbortSignal): void {
    if (!agent.inbox.nextTurn.some(queued => queued.id === message.id)) return
    const session = agent.session
    const state = this.sessionStates.stateOf(session)
    if (state.request !== null && state.created === null && !state.locked) {
      this.creations.holdCreation(agent, signal)
    } else if (occupiedWorktree(state, this.ctx.workingDirectory.get(session)) !== null) {
      this.creations.holdRestoration(agent, signal, check => this.checkMissing(session, check))
    }
  }

  /** Run `body` under the service lifetime and `signal`; service disposal waits for it. */
  private async tracked<T>(signal: AbortSignal, body: (control: AbortSignal) => Promise<T>): Promise<T> {
    const control = AbortSignal.any([this.lifetime.signal, signal])
    control.throwIfAborted()
    const operation = body(control)
    this.pending.add(operation)
    try {
      return await operation
    } finally {
      this.pending.delete(operation)
    }
  }

  /** The checkout around the Session's current directory, or undefined outside one. */
  private async sourceOf(session: Session, signal: AbortSignal): Promise<SourceCheckout | undefined> {
    const git = this.queryRunner(this.ctx.sandboxPolicy.resolve({ session }), signal)
    return await inspectSource(this.ctx, git, this.ctx.workingDirectory.get(session), signal)
  }

  private async checkoutOf(session: Session, signal: AbortSignal): Promise<SourceCheckout> {
    const source = await this.sourceOf(session, signal)
    if (source === undefined) throw new WorktreeError('The Session\'s directory is not inside a Git checkout', 'WORKTREE_NOT_A_CHECKOUT')
    return source
  }

  /** Keep what a check found for `sessionState`, announcing a change. */
  private recordMissing(session: Session, missing: MissingSessionWorktree | null): void {
    const previous = this.missing.get(session)
    if (missing === null) this.missing.delete(session)
    else this.missing.set(session, missing)
    if (previous?.branchExists !== missing?.branchExists) this.ctx.emit('worktree/session-changed', session)
  }

  /** Whether the worktree the Session started in is gone while `directory` lies inside it; nothing is recorded. */
  private async readMissing(session: Session, directory: string, signal: AbortSignal): Promise<MissingSessionWorktree | null> {
    const state = this.sessionStates.stateOf(session)
    const policy = this.ctx.sandboxPolicy.resolve({ session })
    // The source checkout is read while the worktree directory, which can be the Session's own root, may be gone.
    const source = state.created === null ? policy : { ...policy, workspaceRoot: state.created.repositoryRoot }
    const git = { own: this.queryRunner(policy, signal), source: this.queryRunner(source, signal) }
    return await missingSessionWorktree(this.ctx, git, state, directory, signal)
  }

  /** Refuse a new branch name Git does not accept or that names a local branch of the Session's checkout. */
  private async assertNewBranch(session: Session, name: string, signal: AbortSignal): Promise<void> {
    if (!relativePath(name) || name.startsWith('-')) throw new WorktreeError('worktree name must be a relative Git branch name', 'WORKTREE_INVALID_ARGUMENT')
    const { root } = await this.checkoutOf(session, signal)
    const git = this.queryRunner(this.ctx.sandboxPolicy.resolve({ session }), signal)
    await assertBranchName(git, root, name, 'worktree name')
    const existing = await git(root, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`], [0, 1])
    if (existing.exitCode === 0) throw new WorktreeError(`worktree branch already exists: ${name}`, 'WORKTREE_ALREADY_EXISTS')
  }

  /** The request state of a Session whose request may still change: no turn started, nothing created, and no attempt running. */
  private changeable(session: Session): SessionWorktreeProjectionState {
    const state = this.sessionStates.stateOf(session)
    if (state.locked || state.created !== null) {
      throw new WorktreeError('The Session has started, so its worktree can no longer change', 'WORKTREE_SESSION_STARTED')
    }
    // A creation records its worktree only for the request it started from.
    if (this.creations.of(session) !== null) throw new WorktreeError('The worktree is being created', 'WORKTREE_SESSION_BUSY')
    return state
  }

  private startedIn(session: Session): SessionWorktree {
    const created = this.sessionStates.stateOf(session).created
    if (created === null) throw new WorktreeError('The Session has no created worktree', 'WORKTREE_NO_SESSION_WORKTREE')
    return created
  }

  /**
   * Run work as maintenance of the Session's Agent: inside the wait of a message that waits for the removed
   * worktree, else as a task of its own, which the Agent refuses while it has other work.
   */
  private async maintain(agent: Agent, work: HeldWork): Promise<void> {
    const held = this.creations.within(agent.session, work)
    if (held !== undefined) {
      await held
      return
    }
    let running: Promise<void>
    try {
      running = agent.runMaintenance(async (signal) => { await work(agent, signal) })
    } catch (error) {
      throw new WorktreeError(`The Session is busy: ${messageOf(error)}`, 'WORKTREE_SESSION_BUSY', { cause: error })
    }
    await running
  }

  /**
   * Inspect a recorded checkout and, when eligible and admitted, remove it and
   * its registration without force or branch deletion. Archiving is the user's
   * authorization, so Git runs unconfined by any Session's sandbox policy; the
   * inspection bounds it to a clean checkout of the configured pool registered
   * on the recorded branch. A rejection can leave a partial directory; the branch stays.
   */
  private async removeCheckout(request: RestoreWorktreeRequest, signal: AbortSignal, admit: () => boolean): Promise<boolean> {
    const control = AbortSignal.any([this.lifetime.signal, signal])
    control.throwIfAborted()
    const policy: SandboxExecutionPolicy = { mode: 'danger-full-access', workspaceRoot: request.repositoryRoot }
    const git = { read: this.gitRunner(policy, control), scan: this.gitScanner(policy, control) }
    const operation = removeCheckout(this.ctx, this.config.directory, request, git, control, admit)
    this.pending.add(operation)
    try { return await operation } finally { this.pending.delete(operation) }
  }

  private exclusiveCheckout<T>(path: string, body: () => Promise<T>): Promise<T> {
    const operation = (this.checkouts.get(path) ?? Promise.resolve()).then(body)
    const tail = operation.then(() => {}, () => {})
    this.checkouts.set(path, tail)
    void tail.then(() => { if (this.checkouts.get(path) === tail) this.checkouts.delete(path) })
    return operation
  }

  /**
   * Refuse an access that selects an execution host while the directory the Session would work in lies in a
   * worktree its log records: the files of a worktree are on this machine, where its tool calls run.
   * @param agent - Agent whose Session the access changes.
   * @param path - requested path, or null for the Session's current directory.
   * @param signal - cancellation of the path resolution.
   * @param host - execution host the access would select.
   * @throws {WorktreeError} `WORKTREE_HOST_UNSUPPORTED` when a recorded worktree contains the directory. A path that
   *   does not resolve is not refused: the working-directory service resolves it again and reports it.
   */
  private async refuseHostInWorktree(agent: Agent, path: string | null, signal: AbortSignal, host: WorkingDirectoryHost): Promise<void> {
    let directory = this.ctx.workingDirectory.get(agent.session)
    if (path !== null) {
      try {
        directory = this.ctx.fs.processPath(await this.ctx.fs.resolve(path, { cwd: directory, signal }))
      } catch {
        // The working-directory service resolves the path again and reports why it cannot.
        return
      }
    }
    const worktree = this.recordedWorktree(agent.session, directory)
    if (worktree === undefined) return
    throw new WorktreeError(
      `Tool calls of this session cannot run on host ${JSON.stringify(host.id)} while its working directory is in the worktree ${JSON.stringify(worktree.path)}, whose files are on the local machine. Leave the worktree first, then select the host.`,
      'WORKTREE_HOST_UNSUPPORTED',
    )
  }

  /**
   * Find the recorded worktree a directory lies in.
   * @param session - Session whose recorded creations and entries, its own or fork-inherited, are read.
   * @param directory - absolute directory, as the Session records it or as a request resolves.
   * @returns the recorded worktree with the longest directory containing `directory`, or undefined when none
   *   contains it. Among records of one directory the last wins: a creation, which carries the base commit, over an
   *   entry.
   */
  private recordedWorktree(session: Session, directory: string): CreatedWorktree | EnteredWorktree | undefined {
    const state = this.projection.stateOf(session)
    let found: CreatedWorktree | EnteredWorktree | undefined
    for (const worktree of [...state.entered, ...state.created.map(creation => creation.worktree)]) {
      if (within(worktree.path, directory) && (found === undefined || worktree.path.length >= found.path.length)) found = worktree
    }
    return found
  }

  private resolve(agent: Agent, request: CreateWorktreeRequest): WorktreeSpec {
    const branch = request.name ?? generatedWorktreeName(this.config.namePrefix, agent.session.id)
    if (!relativePath(branch) || branch.startsWith('-')) throw new WorktreeError('worktree name must be a relative Git branch name', 'WORKTREE_INVALID_ARGUMENT')
    const revision = request.from ?? 'HEAD'
    if (revision.length === 0) throw new WorktreeError('worktree from must name a local commit, branch, or tag', 'WORKTREE_INVALID_ARGUMENT')
    const fetch = request.fetch === true
    if (fetch && !revision.startsWith(REMOTE_REFS)) {
      throw new WorktreeError('worktree fetch needs from to name a remote-tracking branch under refs/remotes/', 'WORKTREE_INVALID_ARGUMENT')
    }
    return { branch, revision, fetch }
  }

  private async createCheckout(
    agent: Agent,
    { branch, revision, fetch }: WorktreeSpec,
    signal: AbortSignal,
    onPhase: ((phase: CreateWorktreePhase) => void) | undefined,
  ): Promise<CreatedWorktree> {
    onPhase?.(fetch ? 'fetch' : 'prepare')
    const cwd = await this.ctx.workingDirectory.ensure(agent, signal)
    const policy = this.ctx.sandboxPolicy.resolve({ session: agent.session })
    const run = this.gitRunner(policy, signal)
    await assertBranchName(run, cwd, branch, 'worktree name')
    const rootOutput = await run(cwd, ['rev-parse', '--show-toplevel'])
    const rootTarget = await this.ctx.fs.resolve(rootOutput.stdout.replace(/\r?\n$/, ''), { cwd, signal })
    const repositoryRoot = this.ctx.fs.processPath(rootTarget)
    if (fetch) {
      await fetchRemoteBranch(run, repositoryRoot, revision)
      onPhase?.('prepare')
    }
    const base = await run(repositoryRoot, ['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`])
    const baseCommit = base.stdout.trim()
    const existing = await run(repositoryRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], [0, 1])
    if (existing.exitCode === 0) throw new WorktreeError(`worktree branch already exists: ${branch}`, 'WORKTREE_ALREADY_EXISTS')
    const pool = await this.ctx.fs.resolve(this.config.directory, { cwd: repositoryRoot, signal })
    const poolPath = this.ctx.fs.processPath(pool)
    const destination = await this.ctx.fs.resolve(branch, { cwd: poolPath, signal })
    const path = this.ctx.fs.processPath(destination)
    if (await this.ctx.fs.lstat(path, undefined, signal) !== undefined) throw new WorktreeError(`worktree path already exists: ${path}`, 'WORKTREE_ALREADY_EXISTS')
    try {
      await this.prepareDirectory(policy, repositoryRoot, poolPath, path, signal)
      await run(repositoryRoot, ['--work-tree', repositoryRoot, 'worktree', 'add', '--no-checkout', '-b', branch, '--', path, baseCommit])
      const overrides = await filterOverrides(run, path)
      onPhase?.('checkout')
      await run(path, ['--work-tree', path, 'reset', '--hard', '--no-recurse-submodules', baseCommit], undefined, overrides)
      const canonicalPath = await this.ctx.workingDirectory.set(agent, path, signal)
      const created: CreatedWorktree = { path: canonicalPath, branch, baseCommit, repositoryRoot }
      appendPluginRecord(agent.session, CREATED_RECORD, created)
      return created
    } catch (error) {
      throw retainedFailure(`Could not finish worktree ${branch} at ${path}. Any created checkout and branch are retained.`, error, signal)
    }
  }

  private async enterCheckout(agent: Agent, { name }: EnterWorktreeRequest, signal: AbortSignal): Promise<EnteredWorktree> {
    if (!relativePath(name)) throw new WorktreeError('worktree name must be a relative path inside the worktree pool', 'WORKTREE_INVALID_ARGUMENT')
    const cwd = await this.ctx.workingDirectory.ensure(agent, signal)
    const policy = this.ctx.sandboxPolicy.resolve({ session: agent.session })
    const rootOutput = await this.gitRunner(policy, signal)(cwd, ['rev-parse', '--show-toplevel'])
    const rootTarget = await this.ctx.fs.resolve(rootOutput.stdout.replace(/\r?\n$/, ''), { cwd, signal })
    const repositoryRoot = this.ctx.fs.processPath(rootTarget)
    const pool = await this.ctx.fs.resolve(this.config.directory, { cwd: repositoryRoot, signal })
    const poolPath = this.ctx.fs.processPath(pool)
    const target = await this.ctx.fs.resolve(name, { cwd: poolPath, signal })
    // A link that leaves the pool resolves outside it; only a directory inside the pool may become the workspace.
    const fields = this.ctx.fs.contains(pool, target)
      ? await registration(this.ctx, repositoryRoot, target, this.gitScanner(policy, signal), signal)
      : undefined
    if (fields === undefined) {
      throw new WorktreeError(`cannot enter worktree ${JSON.stringify(name)}: ${poolPath} holds no registered worktree of that name`, 'WORKTREE_NOT_FOUND')
    }
    const branch = fields.find(field => field.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length)
    const path = await this.ctx.workingDirectory.set(agent, this.ctx.fs.processPath(target), signal)
    const entered: EnteredWorktree = { path, ...branch === undefined ? {} : { branch }, repositoryRoot }
    appendPluginRecord(agent.session, ENTERED_RECORD, entered)
    return entered
  }

  private async restoreCheckout(
    agent: Agent,
    { path, branch, baseCommit, repositoryRoot }: RestoreWorktreeRequest,
    signal: AbortSignal,
    onPhase: ((phase: Exclude<CreateWorktreePhase, 'fetch'>) => void) | undefined,
  ): Promise<RestoredWorktree> {
    onPhase?.('prepare')
    const policy = this.sourcePolicy(agent.session, repositoryRoot)
    const run = this.gitRunner(policy, signal)
    if (await this.ctx.fs.lstat(path, undefined, signal) !== undefined) throw new WorktreeError(`worktree path already exists: ${path}`, 'WORKTREE_ALREADY_EXISTS')
    if (!relativePath(branch) || branch.startsWith('-')) throw new WorktreeError('worktree branch must be a relative Git branch name', 'WORKTREE_INVALID_ARGUMENT')
    if (!/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(baseCommit)) throw new WorktreeError('worktree baseCommit must be a full commit object name', 'WORKTREE_INVALID_ARGUMENT')
    const identity = await checkoutIdentity(this.ctx, this.config.directory, { path, branch, baseCommit, repositoryRoot }, run, signal)
    if (identity === null) {
      throw new WorktreeError('worktree restoration must use a canonical directory inside the configured pool of the source checkout root', 'WORKTREE_INVALID_ARGUMENT')
    }
    await assertBranchName(run, repositoryRoot, branch, 'worktree branch')
    await run(repositoryRoot, ['rev-parse', '--verify', '--end-of-options', `${baseCommit}^{commit}`])
    const scan = this.gitScanner(policy, signal)
    const fields = await registration(this.ctx, repositoryRoot, identity.target, scan, signal)
    if (fields !== undefined) {
      if (fields.some(field => field === 'locked' || field.startsWith('locked '))) throw new WorktreeError(`worktree is locked: ${path}`, 'WORKTREE_LOCKED')
      if (await this.ctx.fs.lstat(path, undefined, signal) !== undefined) throw new WorktreeError(`worktree path already exists: ${path}`, 'WORKTREE_ALREADY_EXISTS')
      await run(repositoryRoot, ['worktree', 'remove', '--', path])
    }
    const existing = await run(repositoryRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], [0, 1])
    const branchRecreated = existing.exitCode !== 0
    try {
      const pool = await this.ctx.fs.resolve(this.config.directory, { cwd: repositoryRoot, signal })
      await this.prepareDirectory(policy, repositoryRoot, this.ctx.fs.processPath(pool), path, signal)
      await run(repositoryRoot, [
        '--work-tree', repositoryRoot, 'worktree', 'add', '--no-checkout',
        ...branchRecreated ? ['-b', branch, '--', path, baseCommit] : ['--', path, branch],
      ])
      const overrides = await filterOverrides(run, path)
      onPhase?.('checkout')
      await run(path, ['--work-tree', path, 'reset', '--hard', '--no-recurse-submodules', 'HEAD'], undefined, overrides)
      return { path, branchRecreated }
    } catch (error) {
      throw retainedFailure(`Could not restore worktree ${branch} at ${path}. Any created checkout and branch are retained.`, error, signal)
    }
  }

  /**
   * The policy restoration runs under: the Session's mode and grants, bounded by the source
   * checkout of the recorded worktree instead of the Session's own root, which may be the worktree
   * directory, removed or being removed.
   */
  private sourcePolicy(session: Session, repositoryRoot: string): SandboxExecutionPolicy {
    return { ...this.ctx.sandboxPolicy.resolve({ session }), workspaceRoot: repositoryRoot }
  }

  /**
   * Require that the Session's tool calls run on this machine, where a checkout is a directory.
   * @param agent - caller whose Session's tool calls must run here.
   * @throws {WorktreeError} `WORKTREE_HOST_UNSUPPORTED` when they run on an execution host, naming that host.
   */
  private assertLocalMachine(agent: Agent): void {
    const host = this.ctx.workingDirectory.host(agent.session)
    if (host === undefined) return
    throw new WorktreeError(
      `A worktree is a directory on the local machine, and this session's tool calls run on host ${JSON.stringify(host.id)}. Create or enter a worktree while its tool calls run on the local machine.`,
      'WORKTREE_HOST_UNSUPPORTED',
    )
  }

  /** Confine Git commands to the caller's sandbox policy, collecting bounded stdout. */
  private gitRunner(policy: SandboxExecutionPolicy, signal: AbortSignal): GitRun {
    return (directory, args, allowedExitCodes, env) => runCommand(
      this.ctx, this.config, policy, directory, this.gitArgv(args), signal, allowedExitCodes, env,
    )
  }

  /**
   * Confine Git queries that an interface or a waiting message waits on to the caller's sandbox policy, each within
   * `queryTimeoutMs`, collecting at most `maxOutputBytes` of stdout unless a larger limit is given.
   */
  private queryRunner(policy: SandboxExecutionPolicy, signal: AbortSignal, maxOutputBytes = this.config.maxOutputBytes): GitQuery {
    const config = { ...this.config, timeoutMs: this.config.queryTimeoutMs, maxOutputBytes }
    return (directory, args, allowedExitCodes) =>
      runCommand(this.ctx, config, policy, directory, this.gitArgv(args), signal, allowedExitCodes)
  }

  /** Confine Git commands to the caller's sandbox policy, streaming stdout instead of collecting it. */
  private gitScanner(policy: SandboxExecutionPolicy, signal: AbortSignal): GitScan {
    return (directory, args, onField) => scanCommand(this.ctx, this.config, policy, directory, this.gitArgv(args), signal, onField)
  }

  /** The configured Git executable with hooks and the filesystem monitor disabled, followed by `args`. */
  private gitArgv(args: string[]): [string, ...string[]] {
    return [this.config.gitCommand, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args]
  }

  /** Allocate the checkout directory exclusively inside the pool, creating a self-ignoring pool when it is new. */
  private async prepareDirectory(
    policy: SandboxExecutionPolicy,
    repositoryRoot: string,
    poolPath: string,
    path: string,
    signal: AbortSignal,
  ): Promise<void> {
    await runCommand(this.ctx, this.config, policy, repositoryRoot,
      [this.config.nodeCommand, '--input-type=module', '-e', PREPARE_DIRECTORY, poolPath, path], signal)
  }
}

/**
 * Reject a name Git does not accept as a branch.
 * @param run - confined Git runner.
 * @param directory - repository directory for the check.
 * @param branch - candidate branch name.
 * @param field - request field named in the failure.
 */
async function assertBranchName(run: GitRun, directory: string, branch: string, field: string): Promise<void> {
  const checked = await run(directory, ['check-ref-format', `refs/heads/${branch}`], [0, 1])
  if (checked.exitCode !== 0) throw new WorktreeError(`${field} must be a valid Git branch name`, 'WORKTREE_INVALID_ARGUMENT')
}

/**
 * Fetch one remote branch into its remote-tracking branch, without tags, submodules, `FETCH_HEAD`, or automatic
 * maintenance.
 * @param run - confined Git runner.
 * @param repositoryRoot - root of the source checkout.
 * @param ref - remote-tracking branch `refs/remotes/<remote>/<branch>`.
 * @throws {WorktreeError} `WORKTREE_INVALID_ARGUMENT` when no configured remote owns `ref`; the command's failure when
 *   listing the remotes or fetching fails.
 */
async function fetchRemoteBranch(run: GitRun, repositoryRoot: string, ref: string): Promise<void> {
  const rest = ref.slice(REMOTE_REFS.length)
  const listed = await run(repositoryRoot, ['remote'])
  // A remote name may contain slashes, so the longest configured name that owns the ref wins.
  const [remote] = listed.stdout.split(/\r?\n/)
    .filter(name => name.length > 0 && rest.startsWith(`${name}/`))
    .sort((left, right) => right.length - left.length)
  const branch = remote === undefined ? '' : rest.slice(remote.length + 1)
  if (remote === undefined || !relativePath(branch)) {
    throw new WorktreeError(`worktree from is not a remote-tracking branch of a configured remote: ${ref}`, 'WORKTREE_INVALID_ARGUMENT')
  }
  await run(repositoryRoot, [
    'fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--no-auto-maintenance',
    '--end-of-options', remote, `+refs/heads/${branch}:${ref}`,
  ])
}

/**
 * Add retained-artifact context to a failure without changing its routable identity:
 * a `HarnessError` keeps its `name` and `code`, and caller cancellation stays an `AbortError`.
 * A `HarnessError` subclass other than `WorktreeError` is rebuilt as a plain `HarnessError`, so
 * callers route on `name` and `code` rather than on `instanceof` the original subclass.
 * @param context - operation summary placed before the original message.
 * @param error - failure thrown after allocation began.
 * @param signal - operation cancellation.
 * @returns the error to throw, with `error` as its cause.
 */
function retainedFailure(context: string, error: unknown, signal: AbortSignal): Error {
  const message = `${context} ${error instanceof Error ? error.message : String(error)}`
  if (error instanceof WorktreeError) return new WorktreeError(message, error.code, { cause: error })
  if (error instanceof HarnessError) {
    const wrapped = new HarnessError(message, error.code, { cause: error })
    wrapped.name = error.name
    return wrapped
  }
  const wrapped = new Error(message, { cause: error })
  if (signal.aborted && (error === signal.reason || (error instanceof Error && error.name === 'AbortError'))) wrapped.name = 'AbortError'
  return wrapped
}

/**
 * Build the environment that disables every configured clean, smudge, and
 * process filter of the checkout for one command, without changing Git config.
 * @param run - confined Git runner.
 * @param path - checkout directory.
 * @returns `GIT_CONFIG_*` overrides.
 */
async function filterOverrides(run: GitRun, path: string): Promise<NodeJS.ProcessEnv> {
  const configured = await run(path, ['config', '--null', '--name-only', '--get-regexp', '^filter\\.'], [0, 1])
  const drivers = new Set<string>()
  for (const key of configured.stdout.split('\0')) {
    const separator = key.lastIndexOf('.')
    if (separator > 'filter.'.length && ['clean', 'smudge', 'process', 'required'].includes(key.slice(separator + 1))) {
      drivers.add(key.slice('filter.'.length, separator))
    }
  }
  const overrides: NodeJS.ProcessEnv = { GIT_CONFIG_COUNT: String(drivers.size * 4) }
  let index = 0
  for (const driver of drivers) {
    for (const attribute of ['clean', 'smudge', 'process', 'required']) {
      overrides[`GIT_CONFIG_KEY_${index}`] = `filter.${driver}.${attribute}`
      overrides[`GIT_CONFIG_VALUE_${index}`] = attribute === 'required' ? 'false' : ''
      index++
    }
  }
  return overrides
}

export default WorktreeService
