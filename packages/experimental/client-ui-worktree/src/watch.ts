/** Live worktree state of one followed Session, shared by all of its followers. */

import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-experimental-worktree'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-working-directory'
import type { WorktreeUiBlocker, WorktreeUiCheckout, WorktreeUiState, WorktreeUiWorktree } from './types.ts'

/** What one inspection found about the checkout a new worktree would start from. */
interface Source {
  readonly checkout: WorktreeUiCheckout
  readonly blocker: WorktreeUiBlocker | null
}

/**
 * Worktree state of one Session. Construction starts the first inspection. A watch given the state the previous
 * watch of the Session kept publishes that state first, with the current worktree facts, unless the Session has
 * moved to another directory. Inspections run one at a time; requests that arrive during one are answered by one
 * more inspection after it, and a result for a directory the Session has since left is dropped. Each inspection asks the worktree
 * service whether the worktree the Session started in is gone and, while the Session's request can still change,
 * reads the checkout and whether the Session's sandbox lets a worktree be created there; a Session whose request
 * can no longer change keeps the checkout it last showed. The worktree facts follow
 * `ctx.worktrees.sessionState`.
 */
export class SessionWatch {
  private current: WorktreeUiState
  /** Settles when the next state is published. */
  private published = Promise.withResolvers<void>()
  private followers = 0
  private readonly lifetime = new AbortController()
  private blocker: WorktreeUiBlocker | null
  /** The inspection pass in progress, or null while none runs. */
  private inspecting: Promise<void> | null = null
  /** Whether something asked for an inspection that no pass has started yet. */
  private stale = false

  /**
   * @param ctx - service context that provides the worktree and directory services.
   * @param session - Session the watch describes.
   * @param kept - the last state the previous watch of the Session published, when there was one.
   * @param onIdle - called when the last follower leaves.
   */
  constructor(
    private readonly ctx: Context,
    readonly session: Session,
    kept: WorktreeUiState | undefined,
    private readonly onIdle: () => void,
  ) {
    const directory = ctx.workingDirectory.get(session)
    const start = kept?.directory === directory ? kept : undefined
    this.blocker = start?.worktree.blocker ?? null
    this.current = { directory, checkout: start?.checkout ?? { state: 'pending' }, worktree: this.worktree() }
    this.inspect()
  }

  /**
   * Name what the next watch of the Session starts from.
   * @returns the last published state.
   */
  keep(): WorktreeUiState {
    return this.current
  }

  /**
   * Yield the current state, then each later state, until `signal` aborts or the watch stops.
   * @param signal - ends this follower.
   * @returns the states in publication order; intermediate states may be skipped.
   */
  async *follow(signal: AbortSignal): AsyncGenerator<WorktreeUiState> {
    const ended = AbortSignal.any([signal, this.lifetime.signal])
    const stopped = Promise.withResolvers<void>()
    const stop = (): void => { stopped.resolve() }
    ended.addEventListener('abort', stop)
    this.followers += 1
    try {
      while (!ended.aborted) {
        // Taken before the state is handed out, so a state published while the reader holds this one is not missed.
        const next = this.published.promise
        yield this.current
        await Promise.race([next, stopped.promise])
      }
    } finally {
      ended.removeEventListener('abort', stop)
      this.followers -= 1
      if (this.followers === 0) this.onIdle()
    }
  }

  /**
   * React to one committed event of the Session: a directory change moves the watch and inspects again; a tool
   * result inspects again, because the tool may have removed the worktree; a sandbox mode change inspects again,
   * because it decides whether a worktree can be created.
   * @param event - committed Session event.
   */
  observe(event: SessionEvent): void {
    switch (event.type) {
      case 'workspace-root/change':
        this.publish({ ...this.current, directory: event.data.cwd, checkout: { state: 'pending' } })
        break
      case 'tool/result':
      case 'sandbox/mode':
        break
      // Session events are a merge-extensible union; no other event changes what an inspection finds.
      default:
        return
    }
    this.inspect()
  }

  /** Republish the worktree facts after the worktree service announced that they may have changed. */
  refresh(): void {
    this.publish({ ...this.current, worktree: this.worktree() })
  }

  /**
   * Inspect again after something outside the Session's events may have changed the checkout, such as a branch
   * switched in a terminal.
   * @returns the state once an inspection that started after the call has ended.
   */
  async revisit(): Promise<WorktreeUiState> {
    this.inspect()
    await this.inspecting
    return this.current
  }

  /**
   * Stop inspections, end every follower, and wait for pending work.
   * @returns settles once pending inspections have ended.
   */
  async dispose(): Promise<void> {
    this.lifetime.abort()
    await Promise.allSettled([this.inspecting])
  }

  private worktree(): WorktreeUiWorktree {
    return { ...this.ctx.worktrees.sessionState(this.session), blocker: this.blocker }
  }

  private publish(next: WorktreeUiState): void {
    // An inspection after a tool result usually finds the same facts; equal states reach no follower.
    if (isDeepStrictEqual(next, this.current)) return
    this.current = next
    const { resolve } = this.published
    this.published = Promise.withResolvers<void>()
    resolve()
  }

  /** Ask for an inspection: at once while none runs, else once more after the running one. */
  private inspect(): void {
    this.stale = true
    this.inspecting ??= this.inspectUntilCurrent()
  }

  /** Inspect until no request is left unanswered; a stopped watch ends after the pass in progress. */
  private async inspectUntilCurrent(): Promise<void> {
    while (this.stale && !this.lifetime.signal.aborted) {
      this.stale = false
      await this.inspectOnce()
    }
    this.inspecting = null
  }

  private async inspectOnce(): Promise<void> {
    const directory = this.current.directory
    const source = await this.sourceOf()
    try {
      await this.ctx.worktrees.checkMissing(this.session, this.lifetime.signal)
    } catch (_worktreeUnreadable) {
      // Without an answer from the filesystem or Git the service reports no missing worktree, so no restoration is offered.
    }
    if (this.lifetime.signal.aborted || this.current.directory !== directory) return
    if (source !== undefined) this.blocker = source.blocker
    this.publish({ ...this.current, checkout: source?.checkout ?? this.current.checkout, worktree: this.worktree() })
  }

  /** Inspect the checkout while the Session's request can still change; undefined keeps the checkout last shown. */
  private async sourceOf(): Promise<Source | undefined> {
    if (!this.ctx.worktrees.sessionState(this.session).editable) return undefined
    try {
      const source = await this.ctx.worktrees.inspectSource(this.session, this.lifetime.signal)
      if (source === undefined) return { checkout: { state: 'none' }, blocker: 'not-git' }
      return { checkout: { state: 'ready', checkout: { branch: source.branch, commit: source.commit } }, blocker: source.blocker }
    } catch (error) {
      return { checkout: { state: 'failed', message: error instanceof Error ? error.message : String(error) }, blocker: null }
    }
  }
}
