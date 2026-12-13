/**
 * Host half of the worktree surfaces: the `worktreeUi` Remote that streams a Session's worktree state, records and
 * withdraws its worktree request, drives the creation and restoration the worktree service runs, lists base
 * branches, and reads the archive cleanup of a Session's checkout.
 * @module @deepseek-ai/dsh-client-ui-worktree
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { WorktreeError } from '@deepseek-ai/dsh-experimental-worktree'
import type { WorktreeCleanup, WorktreeErrorCode } from '@deepseek-ai/dsh-experimental-worktree'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { RemoteErrorCode } from '@deepseek-ai/dsh-typert-protocol'
import type { WorktreeUiBases, WorktreeUiState } from './types.ts'
import { SessionWatch } from './watch.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Remote that serves the worktree surfaces of the GUI; present while the worktree service is mounted. */
    worktreeUi: WorktreeUiController
  }
}

/** The Remote code of each worktree service failure a surface tells apart. */
const CODES: Partial<Record<WorktreeErrorCode, Extract<RemoteErrorCode, `worktreeUi/${string}`>>> = {
  WORKTREE_INVALID_ARGUMENT: 'worktreeUi/invalid-name',
  WORKTREE_ALREADY_EXISTS: 'worktreeUi/branch-exists',
  WORKTREE_NOT_A_CHECKOUT: 'worktreeUi/not-a-checkout',
  WORKTREE_SESSION_STARTED: 'worktreeUi/session-started',
  WORKTREE_SESSION_BUSY: 'worktreeUi/session-busy',
  WORKTREE_NOT_WAITING: 'worktreeUi/not-waiting',
  WORKTREE_NOT_REQUESTED: 'worktreeUi/no-worktree',
}

/**
 * Give a worktree service failure the Remote code its surfaces route on.
 * @param error - what a worktree service call threw.
 * @returns the Remote error for a failure with a code of its own, else `error`.
 */
function remoteFailure(error: unknown): unknown {
  if (!(error instanceof WorktreeError)) return error
  const code = CODES[error.code]
  return code === undefined ? error : new RemoteError(code, error.message, {}, { cause: error })
}

/** Prefix of the full names of local branches. */
const LOCAL_REFS = 'refs/heads/'

/** A network remote URL: `scheme://[user@]host[:port]/path`, or the scp-like `[user@]host:path` that is no Windows drive path. */
const NETWORK_URL = /^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/]+\/|(?![A-Za-z]:[\\/])[^/:]+:(?!\/))(?<path>.+)$/

/** The user information of a `scheme://` URL: everything up to the last `@` before its path, query, or fragment. */
const USER_INFO = /^([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^/?#]*@/

/**
 * Name the repository a remote's group shows: the path of a network URL without its scheme, user, host, and a
 * trailing `.git`, which reads `owner/name` for a code host; any other URL, such as a local path or a URL without a
 * path, as Git configures it without its user information. The user name and password a URL can carry as a token
 * never reach the browser.
 * @param url - the remote's fetch URL, or undefined for a remote without one.
 * @returns the name, or null without a URL.
 */
function repositoryLabel(url: string | undefined): string | null {
  if (url === undefined) return null
  const path = NETWORK_URL.exec(url)?.groups?.path
  return path === undefined ? url.replace(USER_INFO, '$1') : path.replace(/\.git\/?$/, '')
}

/**
 * Serves the worktree surfaces. Following a Session reads the request, creation, and restoration of the worktree it
 * starts in from `ctx.worktrees`, inspects the checkout of its current directory using the Session's permissions
 * while its request can still change, and checks whether its worktree is gone, until the last follower of that
 * Session leaves. While the Remote is mounted, a message entering a Session's next-turn queue waits for the
 * requested worktree, or for the restoration or leaving of a removed one, as `ctx.worktrees.holdTurn` describes;
 * stopping the Remote lets waiting messages go on.
 */
export class WorktreeUiController extends TypertRemoteService {
  static inject = ['worktrees', 'workingDirectory', 'agents']

  private readonly home: Context
  private readonly watches = new Map<Session, SessionWatch>()
  /** The last state the watch of a Session published before its last follower left. */
  private readonly kept = new WeakMap<Session, WorktreeUiState>()
  private readonly lifetime = new AbortController()

  constructor(ctx: Context) {
    super(ctx, 'worktreeUi')
    this.home = ctx
    ctx.on('agent/inbox/inserted', ({ agent, message }) => {
      ctx.worktrees.holdTurn(agent, message, this.lifetime.signal)
    })
    ctx.on('session/event', (session: Session, event: SessionEvent) => {
      this.watches.get(session)?.observe(event)
    })
    ctx.on('worktree/session-changed', (session) => {
      this.watches.get(session)?.refresh()
    })
    ctx.effect(() => async () => {
      this.lifetime.abort()
      const watches = [...this.watches.values()]
      this.watches.clear()
      await Promise.allSettled(watches.map(watch => watch.dispose()))
    }, 'worktree-ui: stop watches and waits')
  }

  /**
   * Stream the worktree state of a Session: the current state first, then each later state. Intermediate states may
   * be skipped when the reader is slower than the updates. The stream ends when `signal` aborts or the Remote stops.
   * @param session - Session to follow.
   * @param signal - ends the stream.
   * @returns worktree states in publication order.
   */
  @Remote({ mode: 'stream' })
  async *follow(session: Session, signal: AbortSignal): AsyncIterable<WorktreeUiState> {
    yield* this.watchOf(session).follow(signal)
  }

  /**
   * Inspect the checkout of a followed Session again, which picks up a change made outside the Session, such as a
   * branch switched in a terminal. Followers receive the state it finds.
   * @param session - Session whose state a reader follows.
   * @param signal - request cancellation.
   * @returns the state after the inspection, or null while no reader follows the Session.
   */
  @Remote
  async revisit(session: Session, signal: AbortSignal): Promise<WorktreeUiState | null> {
    signal.throwIfAborted()
    return await this.watches.get(session)?.revisit() ?? null
  }

  /**
   * Read or await the worktree service's archive cleanup of the Session's checkout.
   * @param sessionId - Session whose cleanup is visible to the caller; reading neither loads nor resumes it.
   * @param revision - null reads now; a matching revision waits for completion.
   * @returns the cleanup state, or null without an attempt or a current revision.
   */
  @Remote
  async worktreeCleanup(sessionId: SessionId, revision: number | null): Promise<WorktreeCleanup | null> {
    return await this.home.worktrees.cleanupOf(sessionId, revision)
  }

  /**
   * List the branches that can start a worktree of the Session's current checkout: the checked-out branch, each
   * remote's default branch, other local branches, and each remote's other remote-tracking branches. A remote's
   * group names its repository by the path of its fetch URL.
   * @param session - Session whose checkout is read.
   * @param query - text the branch names must contain, ignoring case; empty for every branch.
   * @param signal - request cancellation.
   * @returns the branches, most recently committed first within each group, capped as the worktree service is configured.
   * @throws `worktreeUi/not-a-checkout` outside a checkout; the worktree service's error when Git fails or the listed
   * refs exceed its limit.
   */
  @Remote
  async worktreeBases(session: Session, query: string, signal: AbortSignal): Promise<WorktreeUiBases> {
    signal.throwIfAborted()
    const bases = await this.calling(() => this.home.worktrees.baseBranches(session, query, signal))
    return {
      ...bases,
      remotes: bases.remotes.map(({ name, urls, branches }) => ({ name, repository: repositoryLabel(urls[0]), branches })),
    }
  }

  /**
   * Request that the Session start in a new worktree, replacing an open request, as `ctx.worktrees.request` does.
   * @param session - Session without a started turn.
   * @param from - full name of a local or remote-tracking base branch, or null for HEAD.
   * @param name - new branch name, or null to generate one per attempt.
   * @param signal - request cancellation.
   * @throws `worktreeUi/invalid-branch` when `from` is empty; `worktreeUi/invalid-name` when `name` breaks
   * a branch-name rule; `worktreeUi/branch-exists` when the checkout has a local branch named `name`;
   * `worktreeUi/not-a-checkout` when a name is checked outside a checkout; `worktreeUi/session-started` after a
   * turn started or the worktree was created; `worktreeUi/session-busy` while the worktree is being created.
   */
  @Remote
  async requestWorktree(session: Session, from: string | null, name: string | null, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    if (from?.length === 0) throw new RemoteError('worktreeUi/invalid-branch', 'The base branch name is empty', {})
    await this.calling(() => this.home.worktrees.request(session, from, name, signal))
  }

  /**
   * Request that the Session start in a new worktree from the branch its checkout has checked out, or from HEAD
   * while HEAD is detached, on a generated branch name, replacing an open request. The checkout is read for this
   * request, so a branch switched outside the Session after the last published state is the base. Followers then
   * receive the checkout the request read.
   * @param session - Session without a started turn.
   * @param signal - request cancellation.
   * @throws `worktreeUi/not-a-checkout` outside a checkout; `worktreeUi/session-started` after a turn started or
   * the worktree was created; `worktreeUi/session-busy` while the worktree is being created; the worktree service's
   * error when Git fails.
   */
  @Remote
  async requestFromCheckout(session: Session, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    const source = await this.calling(() => this.home.worktrees.inspectSource(session, signal))
    if (source === undefined) throw new RemoteError('worktreeUi/not-a-checkout', 'The Session directory is not inside a Git checkout', {})
    const from = source.branch === null ? null : `${LOCAL_REFS}${source.branch}`
    await this.calling(() => this.home.worktrees.request(session, from, null, signal))
    void this.watches.get(session)?.revisit()
  }

  /* oxlint-disable typescript/require-await -- async keeps a refused or cancelled request a rejection, as Remote callers expect */
  /**
   * Withdraw the open worktree request of a Session with its failed attempt, which lets a waiting message go on in
   * the current checkout; without a request the Session is unchanged.
   * @param session - Session without a started turn.
   * @param signal - request cancellation.
   * @throws `worktreeUi/session-started` after a turn started or the worktree was created;
   * `worktreeUi/session-busy` while the worktree is being created.
   */
  @Remote
  async cancelWorktree(session: Session, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    this.routing(() => { this.home.worktrees.cancel(session) })
  }

  /**
   * Stop the creation a message of the Session waits for; the message keeps waiting with the request still open.
   * Without such a creation the Session is unchanged.
   * @param session - Session whose creation stops.
   * @param signal - request cancellation.
   */
  @Remote
  async stopCreation(session: Session, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    this.home.worktrees.stopCreation(session)
  }

  /**
   * Make another attempt, on the requested branch name or a new generated one, at the worktree a message of the
   * Session waits for after a failed or stopped attempt.
   * @param session - Session whose message waits.
   * @param fetch - false skips fetching a remote-tracking base branch for this attempt, which then starts from the
   * commit last fetched.
   * @param signal - request cancellation.
   * @throws `worktreeUi/not-waiting` when no message waits or an attempt is running.
   */
  @Remote
  async retryWorktree(session: Session, fetch: boolean, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    this.routing(() => { this.home.worktrees.retry(session, fetch) })
  }
  /* oxlint-enable typescript/require-await */

  /**
   * Check out the created worktree of a Session again at its recorded directory when that directory is gone, as
   * `ctx.worktrees.restoreMissing` does: inside the wait of a message that waits for the restoration, which then
   * goes on, else as Agent maintenance.
   * @param session - Session whose worktree directory is gone.
   * @param signal - request cancellation, which aborts the restoration.
   * @throws `worktreeUi/no-worktree` without a created worktree; `worktreeUi/session-busy` while the Session's
   * Agent is not loaded or has other work; `worktreeUi/restore-failed` when the restoration itself fails, such as a
   * failed Git command or another directory at the worktree's path.
   */
  @Remote
  async restoreWorktree(session: Session, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    const agent = this.agentOf(session)
    try {
      await this.home.worktrees.restoreMissing(agent, signal)
    } catch (error) {
      signal.throwIfAborted()
      // Only the refusals to start keep their code: a restoration can fail with codes that a request routes on.
      const code = error instanceof WorktreeError ? error.code : undefined
      if (code === 'WORKTREE_NOT_REQUESTED' || code === 'WORKTREE_SESSION_BUSY') throw remoteFailure(error)
      throw new RemoteError('worktreeUi/restore-failed', error instanceof Error ? error.message : String(error), {}, { cause: error })
    }
  }

  /**
   * Move a Session from its created worktree to the source checkout the worktree came from, as
   * `ctx.worktrees.continueInProject` does.
   * @param session - Session with a created worktree.
   * @param signal - request cancellation.
   * @throws `worktreeUi/no-worktree` without a created worktree; `worktreeUi/session-busy` while the
   * Session's Agent is not loaded or has other work; the working-directory service's error when the
   * source checkout no longer exists.
   */
  @Remote
  async continueInProject(session: Session, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    const agent = this.agentOf(session)
    await this.calling(() => this.home.worktrees.continueInProject(agent, signal))
  }

  private agentOf(session: Session): Agent {
    const agent = this.home.agents.get(session.id)
    if (agent === undefined) throw new RemoteError('worktreeUi/session-busy', 'The Session is not loaded', {})
    return agent
  }

  /** Await a worktree service call, rethrowing its routable failures as Remote errors. */
  private async calling<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call()
    } catch (error) {
      throw remoteFailure(error)
    }
  }

  /** Run a synchronous worktree service call, rethrowing its routable failures as Remote errors. */
  private routing(call: () => void): void {
    try {
      call()
    } catch (error) {
      throw remoteFailure(error)
    }
  }

  private watchOf(session: Session): SessionWatch {
    let watch = this.watches.get(session)
    if (watch === undefined) {
      const idle = (): void => {
        if (this.watches.get(session) !== created) return
        this.watches.delete(session)
        this.kept.set(session, created.keep())
        void created.dispose()
      }
      const created: SessionWatch = new SessionWatch(this.home, session, this.kept.get(session), idle)
      watch = created
      this.watches.set(session, watch)
    }
    return watch
  }
}

export default WorktreeUiController
