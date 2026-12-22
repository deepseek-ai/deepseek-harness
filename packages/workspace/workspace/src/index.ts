/**
 * Workspace entity registry (`ctx.workspaceRegistry`): durable workspace records,
 * stable registry order, and header-validated session membership over the
 * domain data form.
 * @module @deepseek-ai/dsh-workspace
 */

import { randomUUID } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import { mkdir, stat } from 'node:fs/promises'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import pLimit, { type LimitFunction } from 'p-limit'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionDeletionReservation } from '@deepseek-ai/dsh-session-persistence'
import type { DomainGlobal, KvTable } from '@deepseek-ai/dsh-storage-domain'
import { collectDeletionSet } from './deletion.ts'
import { WorkspaceEntity } from './entity.ts'
import type { WorkspaceEntityHost } from './entity.ts'

export { WorkspaceMoveInvalidError } from './entity.ts'
import { defaultWorkspaceTitle, fullyQualifiedWorkspacePath, realpathNormalize } from './paths.ts'
import { workspaceDomainSpec } from './spec.ts'
import type { WorkspaceDomainState, WorkspaceRecord } from './spec.ts'
import type { SessionActivity, Workspace, WorkspaceId as WorkspaceIdBrand } from './types.ts'

export type {
  SessionActivity, SessionActivityItem, SessionActivityKind, SessionActivityKindMap, Workspace,
} from './types.ts'
export { workspaceDomainState, workspaceRecord, workspaceDomainSpec } from './spec.ts'
export type { WorkspaceDomainState, WorkspaceRecord } from './spec.ts'
export { realpathNormalize } from './paths.ts'

/** Identifies one workspace record (see `src/types.ts` for the brand rationale). */
export type WorkspaceId = WorkspaceIdBrand

/**
 * Brand a string as a {@link WorkspaceId}.
 * @param id - Raw workspace id string.
 * @returns the same string, branded at compile time.
 */
export function WorkspaceId(id: string): WorkspaceId {
  return id as WorkspaceId
}

/**
 * An archiveSession, pinSession, or deleteSession request named a session
 * neither live nor in session persistence — a definite miss only; storage
 * faults propagate as themselves.
 */
export class WorkspaceUnknownSessionError extends /* plain-error: Routed by class like the archive errors. */ Error {
  /**
   * @param sessionId - The unknown session id.
   * @param verb - The registry operation that named the session.
   */
  constructor(readonly sessionId: SessionId, verb: 'archive' | 'pin' | 'delete') {
    super(`cannot ${verb} session '${sessionId}': live sessions and session persistence hold no such session`)
    this.name = 'WorkspaceUnknownSessionError'
  }
}

/**
 * An archiveSession request named a session that at least one
 * `workspace/session-activity` listener reported active. Nothing was written;
 * `activity` names what must stop before the session can be archived.
 */
export class WorkspaceActiveSessionError extends Error {
  /**
   * @param sessionId - The active session id.
   * @param activity - The reported activity, in listener order.
   */
  constructor(readonly sessionId: SessionId, readonly activity: readonly SessionActivity[]) {
    super(`cannot archive session '${sessionId}': the session is active (${activity.map(entry => entry.kind).join(', ')})`)
    this.name = 'WorkspaceActiveSessionError'
  }
}

/** A pinSession request named a session currently in the archive set; pinning and archival are mutually exclusive. */
export class WorkspaceArchivedSessionPinError extends Error {
  /**
   * @param sessionId - The archived session id.
   */
  constructor(readonly sessionId: SessionId) {
    super(`cannot pin session '${sessionId}': the session is archived`)
    this.name = 'WorkspaceArchivedSessionPinError'
  }
}

/**
 * A deleteSession request named a subagent Session. A subagent is deleted
 * only together with the Session that created it. Nothing was written.
 */
export class WorkspaceSessionDeleteOriginError extends /* plain-error: Routed by class like the archive errors. */ Error {
  /**
   * @param sessionId - The subagent Session id.
   */
  constructor(readonly sessionId: SessionId) {
    super(`cannot delete session '${sessionId}': a subagent session is deleted only with the session that created it`)
    this.name = 'WorkspaceSessionDeleteOriginError'
  }
}

/**
 * A deleteSession request found that session persistence cannot delete
 * Sessions (`capabilities().delete` is false). Nothing was written.
 */
export class WorkspaceSessionDeleteUnsupportedError extends /* plain-error: Routed by class like the archive errors. */ Error {
  /**
   * @param sessionId - The Session the caller asked to delete.
   */
  constructor(readonly sessionId: SessionId) {
    super(`cannot delete session '${sessionId}': the session persistence backend does not support deletion`)
    this.name = 'WorkspaceSessionDeleteUnsupportedError'
  }
}

/**
 * A deleteSession request could not release every live holder of the
 * deletion set within `deleteReleaseTimeoutMs`. Nothing was written; the
 * release keeps running in the background, so a retry can succeed once it
 * finishes.
 */
export class WorkspaceSessionReleaseTimeoutError extends /* plain-error: Routed by class like the archive errors. */ Error {
  /**
   * @param sessionId - The Session the caller asked to delete.
   * @param sessionIds - The deletion set whose release did not finish.
   * @param timeoutMs - The release wait that elapsed.
   */
  constructor(readonly sessionId: SessionId, readonly sessionIds: readonly SessionId[], readonly timeoutMs: number) {
    super(`cannot delete session '${sessionId}': releasing session(s) ${sessionIds.join(', ')} did not finish within ${String(timeoutMs)} ms`)
    this.name = 'WorkspaceSessionReleaseTimeoutError'
  }
}

/**
 * A deletion failed after it held every member's write lock: stored history
 * could not be removed, or removing the deleted members from the registry
 * failed. Members that still exist keep their registry state; members already
 * removed from session persistence stay removed. Work stopped by the release
 * and owner clean-up already performed are not undone.
 */
export class WorkspaceSessionDeleteFailedError extends /* plain-error: Routed by class like the archive errors. */ Error {
  /**
   * @param sessionId - The Session the caller asked to delete.
   * @param remainingSessionIds - Members of the deletion set that still exist;
   *   the whole set when removing members from the registry failed.
   * @param cause - The failure that stopped the deletion.
   */
  constructor(readonly sessionId: SessionId, readonly remainingSessionIds: readonly SessionId[], cause: unknown) {
    super(`deleting session '${sessionId}' failed; session(s) ${remainingSessionIds.join(', ')} still exist`, { cause })
    this.name = 'WorkspaceSessionDeleteFailedError'
  }
}

/** One active member that refused {@link WorkspaceRegistry.archiveAllSessions}. */
export interface ActiveWorkspaceSession {
  readonly sessionId: SessionId
  /** Activity the `workspace/session-activity` providers reported, in listener order. */
  readonly activity: readonly SessionActivity[]
}

/**
 * An archiveAllSessions request found at least one member that a
 * `workspace/session-activity` listener reported active. Nothing was written;
 * `sessions` lists every active member with what must stop first.
 */
export class WorkspaceActiveSessionsError extends Error {
  /**
   * @param workspaceId - The Workspace whose Sessions were requested.
   * @param sessions - Every active member, in Workspace order.
   */
  constructor(readonly workspaceId: WorkspaceId, readonly sessions: readonly ActiveWorkspaceSession[]) {
    super(`cannot archive the sessions of workspace '${workspaceId}': `
      + `${String(sessions.length)} session(s) are active (${sessions.map(entry => entry.sessionId).join(', ')})`)
    this.name = 'WorkspaceActiveSessionsError'
  }
}

/** A workspace reorder named a source or anchor absent from the durable registry order. */
export class WorkspaceOrderInvalidError extends Error {
  /**
   * @param workspaceId - Missing source or anchor id.
   */
  constructor(readonly workspaceId: WorkspaceId) {
    super(`cannot reorder unknown workspace '${workspaceId}'`)
    this.name = 'WorkspaceOrderInvalidError'
  }
}


/** The session an archive request is about to write into the archive set. */
export interface SessionActivityRequest {
  readonly sessionId: SessionId
}

/** Caller choices for {@link WorkspaceRegistry.archiveSession}. */
export interface ArchiveSessionOptions {
  /**
   * Ask the composed providers to stop the session's running work instead of
   * refusing the archive because of it. The archive is written first, then
   * the stops are requested; running work is never awaited to settlement, and
   * a provider failure is logged without undoing the archive.
   */
  readonly stopActivity?: boolean
}

/** Caller choices for {@link WorkspaceRegistry.deleteSession}. */
export interface DeleteSessionOptions {
  /**
   * Last check before owner clean-up and removal, run after every refusal
   * check once the members' holders are released and their write locks are
   * held, so no process can append to a member while it is pending. Other
   * registry writes, such as archiving a member, can still run. Resolving
   * false removes nothing, releases the locks, dispatches
   * `workspace/session-delete-failed` for the set, and resolves the deletion
   * with no ids; a rejection rejects the deletion with that error before
   * anything is removed.
   */
  readonly precondition?: () => Promise<boolean>
}

/** The Sessions one permanent deletion removes, root first. */
export interface SessionDeletionRequest {
  readonly sessionIds: readonly SessionId[]
}

/** One `workspace/session-deleting` dispatch. */
export interface SessionCleanupRequest extends SessionDeletionRequest {
  /**
   * Aborted when the registry stops waiting for this dispatch, which is the
   * deletion's cleanup timeout. A listener that observes the abort must not
   * start new writes: the deletion goes on to remove the stored history, and
   * a member that survives a later failure must not lose owner data written
   * after the registry stopped waiting.
   */
  readonly signal: AbortSignal
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    workspaceRegistry: WorkspaceRegistry
  }

  interface Events {
    /**
     * Ask the composed providers what still runs for a session before it is
     * archived. A listener prepends its own {@link SessionActivity} entries to
     * the result of `next()`; the registry's innermost callback returns an
     * empty list, so a composition without providers archives freely. Any
     * non-empty result refuses the archive without a write.
     * @param request - the session about to be archived.
     * @param next - delegate to the remaining providers.
     * @mode waterfall
     */
    'workspace/session-activity'(
      request: SessionActivityRequest,
      next: () => Promise<readonly SessionActivity[]>,
    ): Promise<readonly SessionActivity[]>
    /**
     * Stop a session's running work because the caller archived it with
     * `stopActivity`; the archive set is durable when this dispatches. Each
     * provider stops its own families — cancelling a turn, its subagent
     * descendants, owned jobs, or active schedules — through the same cancel
     * paths the user's own stop actions use, so the session log ends every
     * open turn regularly and a later unarchive can continue the
     * conversation. Listeners issue their stop requests without waiting for
     * running work to settle; a listener may await its own durability
     * barrier. A rejection is logged by the registry and does not undo the
     * archive.
     * @param request - the session being archived.
     * @mode parallel
     */
    'workspace/session-stop'(request: SessionActivityRequest): Promise<void> | void
    /**
     * Admit optional follow-up work after durable archival and any stop requests.
     * Dispatched inside the registry's write queue: a listener registers its work
     * and returns, and runs the work and any unbounded I/O afterwards. Listener
     * failures are logged without undoing archival. Listeners own and drain their background work.
     * @param request - newly archived Session; repeated archive requests do not dispatch.
     * @mode parallel
     */
    'workspace/session-archived'(request: SessionActivityRequest): Promise<void> | void
    /**
     * Cancel or settle archive follow-up work before making a Session available again.
     * A rejection retains the archived state.
     * @param request - Session about to leave the archive set.
     * @mode parallel
     */
    'workspace/session-unarchiving'(request: SessionActivityRequest): Promise<void> | void
    /**
     * Release every live holder of the Sessions being deleted. Dispatched
     * before their write locks are taken and before any registry state is
     * written; the registry does not block admission of the members, so work
     * started for a member after its release can make the deletion fail. A
     * listener that holds an Agent for a member drains its subagent
     * descendants and disposes it, which stops the turn, cancels owned
     * background work, and closes the write handle. The registry waits for the
     * listeners up to `deleteReleaseTimeoutMs`; after the timeout the deletion
     * fails with `WorkspaceSessionReleaseTimeoutError` without changing
     * registry state, and the release continues in the background. A rejection is logged and does not fail
     * the deletion by itself; a holder that is still open makes taking the
     * write lock fail.
     * @param request - the deletion set.
     * @mode parallel
     */
    'workspace/session-release'(request: SessionDeletionRequest): Promise<void> | void
    /**
     * Remove owner data that refers to the Sessions being deleted, such as
     * scheduled tasks or cached projections. Dispatched while the registry
     * holds every member's write lock and before stored history is removed,
     * so listeners can still read the Session logs. The registry waits up to
     * `deleteCleanupTimeoutMs` and then aborts `request.signal`; a cleanup
     * that outlives the timeout keeps running while the deletion removes the
     * stored history, so a listener that observes the abort must not start
     * new writes and a later result must stay idempotent against an
     * already-removed Session. A deletion that fails later may be retried,
     * so listeners must be idempotent. A rejection is logged and does not
     * fail the deletion.
     * @param request - the deletion set and its cancellation signal.
     * @mode parallel
     */
    'workspace/session-deleting'(request: SessionCleanupRequest): Promise<void> | void
    /**
     * Announce the members of a deletion set that are gone from session
     * persistence and from the registry. Dispatched once per deletion with
     * that subset, so a deletion that leaves members behind still announces
     * the members it did remove; not dispatched when no member is gone. A
     * deletion interrupted by a process exit announces nothing. The registry
     * does not await listeners before resolving the deletion; a rejection is
     * logged.
     * @param request - the deleted Sessions.
     * @mode parallel
     */
    'workspace/session-deleted'(request: SessionDeletionRequest): Promise<void> | void
    /**
     * Report a deletion that failed, or whose precondition declined, after
     * `workspace/session-release` was dispatched, so holders can make the
     * released members available again.
     * `request.sessionIds` lists the members the deletion did not confirm
     * gone; a member can still be absent when it existed only in memory or
     * when updating the registry failed after its removal, so listeners check
     * that a member exists before restoring it. Dispatched after the write
     * locks are released and before the deletion settles; a rejection is
     * logged and does not change the deletion's outcome.
     * @param request - the members that may still exist.
     * @mode parallel
     */
    'workspace/session-delete-failed'(request: SessionDeletionRequest): Promise<void> | void
  }
}

/** Default maximum Session cwd resolutions in flight while indexing headers. */
const DEFAULT_INDEX_CONCURRENCY = 4

/** Default wait for `workspace/session-release` listeners during a deletion. */
const DEFAULT_DELETE_RELEASE_TIMEOUT_MS = 3_000

/** Default wait for `workspace/session-deleting` listeners during a deletion. */
const DEFAULT_DELETE_CLEANUP_TIMEOUT_MS = 10_000

/** Workspace registry deployment policy. */
export interface Config {
  /**
   * Maximum Session cwd resolutions (`realpath` and `stat`) in flight while the
   * registry indexes Session headers. Defaults to 4.
   */
  readonly indexConcurrency?: number
  /**
   * Milliseconds a Session deletion waits for the `workspace/session-release`
   * listeners before it fails. Defaults to 3000.
   */
  readonly deleteReleaseTimeoutMs?: number
  /**
   * Milliseconds a Session deletion waits for the `workspace/session-deleting`
   * listeners before it removes the stored history without them. Defaults to
   * 10000.
   */
  readonly deleteCleanupTimeoutMs?: number
}

interface BootstrapGroup {
  readonly path: string
  readonly headers: SessionHeader[]
  readonly newestAt: number
}

/** How a header's cwd enters the header index. */
type SessionCwd =
  | { readonly status: 'directory'; readonly path: string }
  | { readonly status: 'invalid'; readonly reason: string; readonly missing: boolean }

/** The index entry of a header without a cwd. */
const NO_CWD: SessionCwd = { status: 'invalid', reason: 'header has no cwd', missing: false }

/**
 * Canonicalize one Session cwd. Resolution never rejects: a fully qualified
 * cwd that fails with `ENOENT` is `missing`, which keeps an existing account.
 */
async function resolveSessionCwd(cwd: string): Promise<SessionCwd> {
  try {
    const path = await realpathNormalize(cwd)
    if (!(await stat(path)).isDirectory()) {
      return { status: 'invalid', reason: `cwd '${cwd}' is not a directory`, missing: false }
    }
    return { status: 'directory', path }
  } catch (error) {
    return {
      status: 'invalid',
      reason: `cwd '${cwd}' does not resolve`,
      missing: fullyQualifiedWorkspacePath(cwd)
        && error instanceof Error && 'code' in error && error.code === 'ENOENT',
    }
  }
}

const sameIds = (left: readonly WorkspaceId[], right: readonly WorkspaceId[]): boolean =>
  left.length === right.length && left.every((id, index) => id === right[index])

const compareHeaders = (left: SessionHeader, right: SessionHeader): number =>
  right.createdAt - left.createdAt || String(left.id).localeCompare(String(right.id))

/**
 * Durable workspace registry. Startup waits for `sessionPersistence`, builds
 * one canonical-cwd header index, and completes the one-time history
 * bootstrap before the service becomes active. The persistence dependency is
 * mandatory so an unavailable peer can never be mistaken for an empty
 * history and commit the initialized marker.
 */
export class WorkspaceRegistry extends Service {
  static inject = ['storageDomain', 'sessionPersistence']

  static Config: z<Config, Required<Config>> = z.object({
    indexConcurrency: z.natural().min(1).default(DEFAULT_INDEX_CONCURRENCY),
    deleteReleaseTimeoutMs: z.natural().min(1).default(DEFAULT_DELETE_RELEASE_TIMEOUT_MS),
    deleteCleanupTimeoutMs: z.natural().min(1).default(DEFAULT_DELETE_CLEANUP_TIMEOUT_MS),
  })

  private table?: KvTable<WorkspaceId, WorkspaceRecord>
  private global?: DomainGlobal<WorkspaceDomainState>
  private state?: WorkspaceDomainState
  /** Bounds Session cwd resolutions across concurrent header indexing. */
  private readonly indexLimit: LimitFunction
  private readonly deleteReleaseTimeoutMs: number
  private readonly deleteCleanupTimeoutMs: number
  private readonly entities = new Map<WorkspaceId, WorkspaceEntity>()
  private readonly headers = new Map<SessionId, SessionHeader>()
  private readonly sessionPaths = new Map<SessionId, string>()
  private readonly missingSessionPaths = new Set<SessionId>()
  private readonly invalidSessionPaths = new Map<SessionId, string>()
  private operationTail: Promise<void> = Promise.resolve()
  /** Serializes Session deletions so their release and removal steps never interleave. */
  private deletionTail: Promise<void> = Promise.resolve()

  private readonly host: WorkspaceEntityHost = {
    table: () => this.requireTable(),
    candidateMatches: (id, path) => this.sessionPaths.get(id) === path || this.missingSessionPaths.has(id),
    readSessionHeader: id => this.readSessionHeader(id),
    sessionHeader: (id) => {
      const header = this.headers.get(id)
      /* v8 ignore next 3 -- every path that admits a candidate indexes its header first. */
      if (header === undefined) {
        throw new Error(`workspace member '${id}' has no indexed session header`)
      }
      return header
    },
    rememberSessionPath: (id, path) => {
      this.sessionPaths.set(id, path)
      this.missingSessionPaths.delete(id)
      this.invalidSessionPaths.delete(id)
    },
  }

  /**
   * @param ctx - the owning plugin context.
   * @param config - header indexing deployment policy.
   */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'workspaceRegistry')
    const resolved = WorkspaceRegistry.Config(config)
    this.indexLimit = pLimit(resolved.indexConcurrency)
    this.deleteReleaseTimeoutMs = resolved.deleteReleaseTimeoutMs
    this.deleteCleanupTimeoutMs = resolved.deleteCleanupTimeoutMs
  }

  /** Open the domain, finish bootstrap when required, and rebuild the ordered cache. */
  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(workspaceDomainSpec)
    // One disposer waits for an in-flight deletion before closing the domain
    // it finalizes through; Cordis runs disposers concurrently, so separate
    // effects would let the close race the drain.
    this.ctx.effect(() => async () => {
      await this.deletionTail
      await domain.close()
    }, 'workspace.domainClose')
    this.table = domain.table('workspaces')
    this.global = domain.global
    this.state = domain.global.get()

    await this.recoverPendingMutation()
    this.validateStoredState(this.state)
    if (!this.state.initialized) {
      const headers = await this.listStoredHeaders()
      await this.replaceHeaderIndex(headers)
      await this.bootstrap(headers)
    } else if (this.table.size > 0) {
      await this.replaceHeaderIndex(await this.listStoredHeaders())
    }

    await this.indexLiveSessions()
    this.validateStoredState(this.requireState())
    this.rebuildEntities()
    this.reportFilteredCandidates()
  }

  /**
   * Create or reuse a workspace for an existing directory. The fully qualified
   * path is canonicalized through `fs.realpath`; a relative, nonexistent, or
   * non-directory path rejects. Repeated calls for the same canonical path
   * return the existing entity without changing its title.
   * A newly created workspace is prepended to the durable registry order.
   * Different canonical paths may share a display title.
   * @param path - Existing directory to own, in a fully qualified path spelling.
   * @param title - Display title used only when a new record is created.
   * @returns the existing or newly durable workspace.
   */
  // TODO: `title` lost its last production caller when the gateway's
  // create-by-name branch was deleted
  // (.agents/notes/archived/simplification/2026-07-31-one-route-to-add-a-workspace.md);
  // drop the parameter with its @param clause and the `create(path, title?)`
  // lines in this package's README pair.
  async create(path: string, title?: string): Promise<Workspace> {
    const canonical = await realpathNormalize(path)
    if (!(await stat(canonical)).isDirectory()) {
      throw new Error(`cannot create a workspace at '${canonical}': path is not a directory`)
    }
    return await this.enqueueOperation(() => this.createCanonical(canonical, title))
  }

  /**
   * Initialize the default Workspace only while both the registry and Session
   * history are empty. Repeated requests reuse its durable identity; deleting
   * that registration permanently disables automatic creation.
   * @param resolveDirectory - resolve the absolute directory; called only for
   * eligible creation, inside the registry mutation queue. Missing directories
   * are created recursively before registration, and the initial title is the
   * requested directory's own final segment — not the canonical one, so a
   * symlink at that path does not retitle the Workspace after its target.
   * After resolution, caller cancellation does not roll back creation or registration.
   * @returns the initialized Workspace, or undefined when automatic creation is ineligible.
   */
  initializeDefault(resolveDirectory: () => Promise<string>): Promise<Workspace | undefined> {
    return this.enqueueOperation(async () => {
      const state = this.requireState()
      if (state.defaultWorkspaceId !== undefined) return this.entities.get(state.defaultWorkspaceId)
      const sessions = this.ctx.get('sessions')
      if (sessions === undefined) throw new Error('default Workspace initialization requires the Session store')
      if (state.workspaceIds.length > 0 || state.archivedSessionIds.length > 0
        || sessions.list().length > 0 || (await this.listStoredHeaders()).length > 0) return undefined

      const path = await resolveDirectory()
      if (!fullyQualifiedWorkspacePath(path)) throw new TypeError(`Workspace path is not fully qualified: '${path}'`)
      await mkdir(path, { recursive: true })
      const canonical = await realpathNormalize(path)
      // A Session can start outside the registry queue while directory preparation awaits I/O.
      if ((await this.listStoredHeaders()).length > 0 || sessions.list().length > 0) return undefined
      return this.createCanonical(canonical, defaultWorkspaceTitle(path), true)
    })
  }

  /**
   * Look up a workspace by id.
   * @param id - Workspace id.
   * @returns the workspace, or `undefined` when unknown.
   */
  get(id: WorkspaceId): Workspace | undefined {
    return this.entities.get(id)
  }

  /**
   * Synchronous workspace projection in durable registry order. Every
   * entity's `sessionIds` getter is already filtered by the startup/live
   * canonical-cwd header index; this method performs no persistence reads.
   * @returns a fresh ordered array of workspace entities.
   */
  list(): Workspace[] {
    return this.requireState().workspaceIds.map((id) => {
      const entity = this.entities.get(id)
      if (entity === undefined) {
        throw new Error(`workspace registry order references missing workspace '${id}'`)
      }
      return entity
    })
  }

  /**
   * Delete one workspace registration while retaining its directory and every
   * session log. The durable order is updated before the table deletion; a
   * failed table write restores the prior order and keeps the entity
   * published. Unknown ids are an idempotent no-op for domain callers.
   * @param id - Workspace registration to remove.
   * @returns `true` when a record was deleted, `false` when it was unknown.
   */
  delete(id: WorkspaceId): Promise<boolean> {
    return this.enqueueOperation(() => this.deleteKnown(id))
  }

  /**
   * Move one workspace within the durable display order, DOM-insertBefore-like.
   * With an anchor it lands before that workspace; without one it appends.
   * @param id - Workspace to move.
   * @param beforeId - Workspace anchor; omitted appends.
   * @returns the complete committed workspace order.
   */
  insertBefore(id: WorkspaceId, beforeId?: WorkspaceId): Promise<readonly WorkspaceId[]> {
    return this.enqueueOperation(async () => {
      const state = this.requireState()
      if (!state.workspaceIds.includes(id)) throw new WorkspaceOrderInvalidError(id)
      if (beforeId !== undefined && !state.workspaceIds.includes(beforeId)) {
        throw new WorkspaceOrderInvalidError(beforeId)
      }
      if (beforeId === id) return state.workspaceIds
      const without = state.workspaceIds.filter(workspaceId => workspaceId !== id)
      const at = beforeId === undefined ? without.length : without.indexOf(beforeId)
      const workspaceIds = [...without.slice(0, at), id, ...without.slice(at)]
      if (sameIds(workspaceIds, state.workspaceIds)) return state.workspaceIds
      await this.setState({ ...state, workspaceIds })
      return workspaceIds
    })
  }

  /**
   * The registry-global archive set: sessions hidden from every grouping
   * surface. Archiving never touches workspace accounting — an archived
   * session keeps its `sessionIds` slot so unarchiving restores its position.
   * @returns the archived session ids in archive order.
   */
  get archivedSessionIds(): readonly SessionId[] {
    return this.requireState().archivedSessionIds
  }

  /**
   * Whether the session persistence backend supports permanent deletion.
   * @returns `capabilities().delete` of the composed backend.
   */
  get canDeleteSessions(): boolean {
    return this.ctx.sessionPersistence.capabilities().delete
  }

  /**
   * Archive one session durably. The session must exist (live or in session
   * persistence); its workspace accounting — or lack of one — is irrelevant.
   * Without `stopActivity` the session must also be inactive: the
   * `workspace/session-activity` waterfall is asked once, and any reported
   * activity rejects with {@link WorkspaceActiveSessionError} before anything
   * is written. With `stopActivity` the archive is written without an
   * activity check, and the `workspace/session-stop` providers are then asked
   * to stop the session's work: the durable archive set is what a provider's
   * `agent/pre-step` gate reads, so every wake the stops induce is already
   * blocked. Archiving drops the session's pin in the same durable write
   * (pinning and archival are mutually exclusive). An already archived id
   * resolves without writing, asking, or stopping.
   * @param sessionId - The session to archive.
   * @param options - Whether running work is stopped instead of refusing.
   * @returns resolution after durability, any stop requests, and follow-up admission.
   */
  archiveSession(sessionId: SessionId, options: ArchiveSessionOptions = {}): Promise<void> {
    return this.enqueueOperation(async () => {
      // The chain slot serializes against every other registry write, so this
      // check-then-write pair cannot interleave with another archive.
      if (this.requireState().archivedSessionIds.includes(sessionId)) return
      if (!(await this.sessionKnown(sessionId))) {
        throw new WorkspaceUnknownSessionError(sessionId, 'archive')
      }
      if (options.stopActivity !== true) {
        const activity = await this.ctx.waterfall(
          'workspace/session-activity', { sessionId }, () => Promise.resolve([]),
        )
        if (activity.length > 0) throw new WorkspaceActiveSessionError(sessionId, activity)
      }
      const state = this.requireState()
      await this.setState({
        ...state,
        archivedSessionIds: [...state.archivedSessionIds, sessionId],
        pinnedSessionIds: state.pinnedSessionIds.filter(id => id !== sessionId),
      })
      if (options.stopActivity === true) await this.stopSessionActivity(sessionId)
      await this.admitArchiveFollowUp(sessionId)
    })
  }

  /**
   * Archive every unarchived Session the Workspace accounts, in one durable
   * write that also drops those Sessions' pins. Archived members, the Workspace
   * itself, and every accounting slot stay as they are, so each Session can be
   * unarchived individually back to its position. The
   * `workspace/session-activity` waterfall is asked once per candidate; when
   * any candidate is active the call rejects with
   * {@link WorkspaceActiveSessionsError} and writes nothing. A later Workspace
   * deletion leaves the archive set unchanged.
   * @param workspaceId - The Workspace whose Sessions are archived.
   * @returns the newly archived Session ids in Workspace order (empty when none
   *   remained), or `undefined` when no Workspace has that id.
   */
  archiveAllSessions(workspaceId: WorkspaceId): Promise<readonly SessionId[] | undefined> {
    return this.enqueueOperation(async () => {
      const entity = this.entities.get(workspaceId)
      if (entity === undefined) return undefined
      const archived = new Set(this.requireState().archivedSessionIds)
      const candidates = entity.sessionIds.filter(id => !archived.has(id))
      if (candidates.length === 0) return []
      const active: ActiveWorkspaceSession[] = []
      for (const sessionId of candidates) {
        const activity = await this.ctx.waterfall(
          'workspace/session-activity', { sessionId }, () => Promise.resolve([]),
        )
        if (activity.length > 0) active.push({ sessionId, activity })
      }
      if (active.length > 0) throw new WorkspaceActiveSessionsError(workspaceId, active)
      const state = this.requireState()
      const added = new Set(candidates)
      await this.setState({
        ...state,
        archivedSessionIds: [...state.archivedSessionIds, ...candidates],
        pinnedSessionIds: state.pinnedSessionIds.filter(id => !added.has(id)),
      })
      await Promise.all(candidates.map(sessionId => this.admitArchiveFollowUp(sessionId)))
      return candidates
    })
  }

  /**
   * Unarchive one session durably by dropping it from the registry-global
   * archive set; the accounting slot was never touched, so the session
   * returns to its recorded position. Unarchiving runs no session-existence
   * check because removing an id cannot introduce an unknown one, so an
   * entry whose session is gone still resolves. An id that is not archived
   * resolves without writing.
   * @param sessionId - The session to unarchive.
   * @returns resolution after durability.
   */
  unarchiveSession(sessionId: SessionId): Promise<void> {
    return this.enqueueOperation(async () => {
      // The chain slot serializes against every other registry write, so this
      // check-then-write pair cannot interleave with a concurrent archive.
      const state = this.requireState()
      if (!state.archivedSessionIds.includes(sessionId)) return
      await this.ctx.parallel('workspace/session-unarchiving', { sessionId })
      await this.setState({
        ...state,
        archivedSessionIds: state.archivedSessionIds.filter(id => id !== sessionId),
      })
    })
  }

  /**
   * The registry-global pin set: sessions surfaced ahead of every unpinned
   * session on grouping surfaces. Pinning never touches workspace accounting.
   * @returns Session ids in pin order (most recently pinned first).
   */
  get pinnedSessionIds(): readonly SessionId[] {
    return this.requireState().pinnedSessionIds
  }

  /**
   * Pin one session durably, prepending it to the registry-global pin set.
   * The session must exist (live or in session persistence) and must not be
   * archived. An already pinned id resolves without writing or reordering.
   * @param sessionId - The session to pin.
   * @returns resolution after durability.
   */
  pinSession(sessionId: SessionId): Promise<void> {
    return this.enqueueOperation(async () => {
      // The chain slot serializes against every other registry write, so this
      // check-then-write pair cannot interleave with another pin or archive.
      if (this.requireState().pinnedSessionIds.includes(sessionId)) return
      if (this.requireState().archivedSessionIds.includes(sessionId)) {
        throw new WorkspaceArchivedSessionPinError(sessionId)
      }
      if (!(await this.sessionKnown(sessionId))) {
        throw new WorkspaceUnknownSessionError(sessionId, 'pin')
      }
      const state = this.requireState()
      await this.setState({
        ...state,
        pinnedSessionIds: [sessionId, ...state.pinnedSessionIds],
      })
    })
  }

  /**
   * Unpin one session durably by dropping it from the registry-global pin
   * set. Unpinning runs no session-existence check because removing an id
   * cannot introduce an unknown one, so an entry whose session is gone still
   * resolves. An id that is not pinned resolves without writing.
   * @param sessionId - The session to unpin.
   * @returns resolution after durability.
   */
  unpinSession(sessionId: SessionId): Promise<void> {
    return this.enqueueOperation(async () => {
      // The chain slot serializes against every other registry write, so this
      // check-then-write pair cannot interleave with a concurrent pin.
      const state = this.requireState()
      if (!state.pinnedSessionIds.includes(sessionId)) return
      await this.setState({
        ...state,
        pinnedSessionIds: state.pinnedSessionIds.filter(id => id !== sessionId),
      })
    })
  }

  /**
   * Permanently delete one Session together with its subagent and
   * side-conversation descendants, removing their stored history and every
   * registry reference. Deletions run one at a time, outside the queue of
   * other registry writes.
   *
   * Before anything is written the root must exist and must not be a
   * subagent whose creator still exists and session persistence must support
   * deletion. The registry dispatches `workspace/session-release`, waits up to
   * `deleteReleaseTimeoutMs`, and then takes each member's write lock; a
   * release that does not finish in time or a member still owned by another
   * process refuses the deletion before any state changes. With every lock
   * held it runs the optional precondition, which can end the deletion
   * without removing anything, then dispatches `workspace/session-deleting` and removes the stored
   * history, descendants first. It then checks which members are gone and
   * removes those from the header index, their Workspace accounts, and the
   * archive and pin sets; members that still exist keep their registry state.
   * `workspace/session-deleted` announces the gone members, which is a subset
   * of the set when some member survives. A failure or a declining
   * precondition after the release dispatches `workspace/session-delete-failed`
   * with the members not confirmed gone before the call settles. The registry writes no state while
   * the deletion runs, so admission is not blocked, and a crash mid-deletion
   * is not recovered. The deletion dispatches neither `workspace/session-stop`
   * nor `workspace/session-archived`, and asks no
   * `workspace/session-activity` provider.
   * @param sessionId - The Session to delete.
   * @param options - An optional precondition checked once every write lock is held.
   * @returns the deleted Session ids, root first, or none when the precondition declined.
   * @throws {WorkspaceUnknownSessionError} when the root does not exist.
   * @throws {WorkspaceSessionDeleteOriginError} when the root is a subagent whose creator still exists.
   * @throws {WorkspaceSessionDeleteUnsupportedError} when session persistence cannot delete.
   * @throws {WorkspaceSessionReleaseTimeoutError} when releasing the live holders does not finish in time.
   * @throws {SessionAlreadyOwnedError} when another process holds a member's write lock.
   * @throws {WorkspaceSessionDeleteFailedError} when removing stored history or registry references fails.
   */
  deleteSession(sessionId: SessionId, options: DeleteSessionOptions = {}): Promise<readonly SessionId[]> {
    const result = this.deletionTail.then(() => this.deleteSerialized(sessionId, options))
    this.deletionTail = result.then(() => {}, () => {})
    return result
  }

  private async deleteSerialized(rootId: SessionId, options: DeleteSessionOptions): Promise<readonly SessionId[]> {
    const persistence = this.ctx.sessionPersistence
    const root = await this.knownHeader(rootId)
    if (root === undefined) throw new WorkspaceUnknownSessionError(rootId, 'delete')
    if (root.origin === 'subagent' && root.parentSession !== undefined && await this.sessionKnown(root.parentSession)) {
      throw new WorkspaceSessionDeleteOriginError(rootId)
    }
    if (!persistence.capabilities().delete) throw new WorkspaceSessionDeleteUnsupportedError(rootId)
    const sessionIds = collectDeletionSet(rootId, [
      ...await this.listStoredHeaders(),
      ...(this.ctx.get('sessions')?.list() ?? []).map(session => session.header),
    ])
    let reservations: SessionDeletionReservation[] = []
    let retained: readonly SessionId[] | undefined
    try {
      reservations = await this.acquireDeletionReservations(rootId, sessionIds)
      // A live-only root can end during its release; nothing is left to delete.
      if (!(await this.sessionKnown(rootId))) throw new WorkspaceUnknownSessionError(rootId, 'delete')
      if (options.precondition !== undefined && !(await options.precondition())) {
        retained = sessionIds
        return []
      }
      let failure: { readonly cause: unknown } | undefined
      try {
        await this.removeDeletionSet(reservations, sessionIds)
      } catch (error: unknown) {
        failure = { cause: error }
      }
      let remaining: readonly SessionId[]
      try {
        const forgotten = await this.enqueueOperation(() => this.forgetDeletedSessions(sessionIds))
        remaining = forgotten.remaining
        this.announceDeletion(forgotten.gone)
      } catch (error: unknown) {
        throw new WorkspaceSessionDeleteFailedError(rootId, sessionIds, failure === undefined
          ? error
          : /* plain-error: Groups the removal and registry update failures as the coded failure's cause. */ new AggregateError(
            [failure.cause, error], `deleting session '${rootId}' and updating the registry both failed`,
          ))
      }
      if (failure !== undefined || remaining.length > 0) {
        throw new WorkspaceSessionDeleteFailedError(rootId, remaining, failure?.cause
          ?? /* plain-error: Cause of the coded deletion failure. */ new Error(`session(s) ${remaining.join(', ')} still exist after deletion`))
      }
      return sessionIds
    } catch (error: unknown) {
      retained = error instanceof WorkspaceSessionDeleteFailedError ? error.remainingSessionIds : sessionIds
      throw error
    } finally {
      await this.releaseReservations(reservations)
      if (retained !== undefined) await this.announceDeletionFailure(retained)
    }
  }

  /**
   * Release the live holders and take every member's write lock. A release
   * timeout or a lock held by another process throws; every reservation
   * already taken is released first.
   */
  private async acquireDeletionReservations(
    rootId: SessionId,
    sessionIds: readonly SessionId[],
  ): Promise<SessionDeletionReservation[]> {
    await this.releaseDeletionSet(rootId, { sessionIds })
    const persistence = this.ctx.sessionPersistence
    const reservations: SessionDeletionReservation[] = []
    try {
      for (const id of sessionIds) reservations.push(await persistence.reserveDeletion(id))
      return reservations
    } catch (error: unknown) {
      await this.releaseReservations(reservations)
      throw error
    }
  }

  /** Release reservations, logging failures instead of masking the deletion outcome. */
  private async releaseReservations(reservations: readonly SessionDeletionReservation[]): Promise<void> {
    for (const reservation of reservations) {
      try {
        await reservation.release()
      } catch (error: unknown) {
        this.ctx.logger.warn(`workspace: releasing a session deletion reservation failed: ${String(error)}`)
      }
    }
  }

  /** Dispatch `workspace/session-deleted` for the members confirmed gone. */
  private announceDeletion(gone: readonly SessionId[]): void {
    if (gone.length === 0) return
    this.ctx.parallel('workspace/session-deleted', { sessionIds: gone }).catch((error: unknown) => {
      this.logListenerFailures(error, `announcing the deletion of session(s) ${gone.join(', ')} failed`)
    })
  }

  /** Dispatch `workspace/session-delete-failed` and wait for it, logging listener failures. */
  private async announceDeletionFailure(sessionIds: readonly SessionId[]): Promise<void> {
    if (sessionIds.length === 0) return
    try {
      await this.ctx.parallel('workspace/session-delete-failed', { sessionIds })
    } catch (error: unknown) {
      this.logListenerFailures(error, `announcing the failed deletion of session(s) ${sessionIds.join(', ')} failed`)
    }
  }

  /** Clean owner data under the held reservations and remove stored history. */
  private async removeDeletionSet(
    reservations: readonly SessionDeletionReservation[],
    sessionIds: readonly SessionId[],
  ): Promise<void> {
    await this.cleanDeletionSet(sessionIds)
    // Descendants go first: a failed child leaves the root as the retry entry.
    for (const reservation of [...reservations].reverse()) await reservation.delete()
  }

  /**
   * Dispatch `workspace/session-deleting` and wait for it up to the configured
   * timeout. Listener failures are logged, and a cleanup that outlives the
   * timeout keeps running with its signal aborted: the deletion removes the
   * stored history anyway, so a later result must stay idempotent against an
   * already-removed Session and must not write on behalf of one that survives.
   */
  private async cleanDeletionSet(sessionIds: readonly SessionId[]): Promise<void> {
    const abort = new AbortController()
    const request: SessionCleanupRequest = { sessionIds, signal: abort.signal }
    const cleaned = this.ctx.parallel('workspace/session-deleting', request).then(() => true, (error: unknown) => {
      this.logListenerFailures(error, `cleaning owner data of deleted session(s) ${sessionIds.join(', ')} failed`)
      return true
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<false>((resolve) => {
      timer = setTimeout(() => { resolve(false) }, this.deleteCleanupTimeoutMs)
    })
    try {
      if (!(await Promise.race([cleaned, timedOut]))) {
        abort.abort()
        this.ctx.logger.warn(
          `workspace: cleaning owner data of deleted session(s) ${sessionIds.join(', ')} `
          + `did not finish within ${String(this.deleteCleanupTimeoutMs)} ms; the deletion continues without it`,
        )
      }
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Dispatch `workspace/session-release` and wait for it up to the configured
   * timeout. A release that outlives the timeout keeps running; its failures
   * are logged whenever they settle.
   */
  private async releaseDeletionSet(rootId: SessionId, request: SessionDeletionRequest): Promise<void> {
    const released = this.ctx.parallel('workspace/session-release', request).then(() => true, (error: unknown) => {
      this.logListenerFailures(error, `releasing deleted session(s) ${request.sessionIds.join(', ')} failed`)
      return true
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<false>((resolve) => {
      timer = setTimeout(() => { resolve(false) }, this.deleteReleaseTimeoutMs)
    })
    try {
      if (!(await Promise.race([released, timedOut]))) {
        throw new WorkspaceSessionReleaseTimeoutError(rootId, request.sessionIds, this.deleteReleaseTimeoutMs)
      }
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Remove the members of a deletion set that no longer exist from the header
   * index, every Workspace account, and the archive and pin sets. Members that
   * still exist keep their registry state.
   * @param sessionIds - The deletion set.
   * @returns the members that no longer exist and the members that still exist.
   */
  private async forgetDeletedSessions(sessionIds: readonly SessionId[]): Promise<{
    readonly gone: readonly SessionId[]
    readonly remaining: readonly SessionId[]
  }> {
    const remaining: SessionId[] = []
    const gone = new Set<SessionId>()
    for (const id of sessionIds) {
      const exists = this.ctx.get('sessions')?.get(id) !== undefined
        || await this.ctx.sessionPersistence.stat(id) !== undefined
      if (exists) remaining.push(id)
      else gone.add(id)
    }
    if (gone.size === 0) return { gone: [], remaining }
    for (const id of gone) {
      this.headers.delete(id)
      this.sessionPaths.delete(id)
      this.missingSessionPaths.delete(id)
      this.invalidSessionPaths.delete(id)
    }
    for (const entity of this.entities.values()) {
      const record = this.requireTable().get(entity.id) as WorkspaceRecord
      for (const id of record.sessionIds) {
        if (gone.has(id)) await entity.detachSession(id)
      }
    }
    const state = this.requireState()
    await this.setState({
      ...state,
      archivedSessionIds: state.archivedSessionIds.filter(id => !gone.has(id)),
      pinnedSessionIds: state.pinnedSessionIds.filter(id => !gone.has(id)),
    })
    return { gone: [...gone], remaining }
  }

  /** Log each listener failure that `ctx.parallel` aggregated. */
  private logListenerFailures(error: unknown, message: string): void {
    for (const failure of listenerFailures(error)) {
      this.ctx.logger.warn(`workspace: ${message}: ${String(failure)}`)
    }
  }

  /** The live or stored header of a Session, or `undefined` for a definite miss. */
  private async knownHeader(id: SessionId): Promise<SessionHeader | undefined> {
    const live = this.ctx.get('sessions')?.get(id)
    if (live !== undefined) return live.header
    if (!(await this.sessionKnown(id))) return undefined
    return this.headers.get(id)
  }

  /**
   * Whether a session is live, header-indexed, or present in a fresh
   * persistence listing. Only a definite miss returns false — a failing
   * `sessionPersistence.list()` propagates so storage faults never
   * masquerade as an unknown session.
   */
  private async sessionKnown(id: SessionId): Promise<boolean> {
    if (this.ctx.get('sessions')?.get(id) !== undefined) return true
    if (this.headers.has(id)) return true
    await this.indexHeaders(await this.listStoredHeaders())
    return this.headers.has(id)
  }

  /** Dispatch `workspace/session-archived` for a newly archived Session; a listener failure is logged without undoing archival. */
  private async admitArchiveFollowUp(sessionId: SessionId): Promise<void> {
    try {
      await this.ctx.parallel('workspace/session-archived', { sessionId })
    } catch (error) {
      this.ctx.logger.warn('Session archived, but archive follow-up admission failed: %s', error)
    }
  }

  /** Request every provider's stop; a failing provider is logged, never a reason to keep the session visible. */
  private async stopSessionActivity(sessionId: SessionId): Promise<void> {
    try {
      await this.ctx.parallel('workspace/session-stop', { sessionId })
    } catch (error: unknown) {
      this.logListenerFailures(error, `stopping session '${sessionId}' for archive failed`)
    }
  }

  /**
   * Resolve by canonical directory path without creating or mutating a
   * workspace. A missing path rejects during `realpath`; an existing unowned
   * directory returns `undefined`.
   * @param path - Existing directory path in a fully qualified spelling.
   * @returns the workspace owning the canonical path, when one exists.
   */
  async resolveByPath(path: string): Promise<Workspace | undefined> {
    const canonical = await realpathNormalize(path)
    for (const entity of this.entities.values()) {
      if (entity.path === canonical) return entity
    }
    return undefined
  }

  private async createCanonical(canonical: string, title?: string, firstUse = false): Promise<WorkspaceEntity> {
    for (const entity of this.entities.values()) {
      if (entity.path === canonical) return entity
    }

    const workspaceName = title ?? defaultWorkspaceTitle(canonical)
    const table = this.requireTable()
    const state = this.requireState()
    const id = brandString<WorkspaceId>(randomUUID())
    const now = new Date().toISOString()
    const record: WorkspaceRecord = {
      path: canonical,
      title: workspaceName,
      sessionIds: [],
      createdAt: now,
      updatedAt: now,
    }
    const entity = new WorkspaceEntity(this.host, id, record)
    this.entities.set(id, entity)
    const pendingState: WorkspaceDomainState = {
      ...state,
      pendingMutation: { operation: 'create', workspaceId: id },
    }
    try {
      await this.setState(pendingState)
    } catch (error) {
      this.entities.delete(id)
      throw error
    }
    try {
      await table.put(id, record)
    } catch (error) {
      this.entities.delete(id)
      try {
        await this.setState(state)
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `workspace '${id}' record write and pending-marker rollback both failed`,
        )
      }
      throw error
    }

    try {
      await this.setState({
        ...state,
        pendingMutation: undefined,
        initialized: true,
        ...(firstUse ? { defaultWorkspaceId: id } : {}),
        workspaceIds: [id, ...state.workspaceIds],
      })
    } catch (error) {
      this.entities.delete(id)
      try {
        await table.delete(id)
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `workspace '${id}' order write and record rollback both failed; the pending marker remains recoverable`,
        )
      }
      try {
        await this.setState(state)
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `workspace '${id}' order write and pending-marker rollback both failed`,
        )
      }
      throw error
    }
    return entity
  }

  private async deleteKnown(id: WorkspaceId): Promise<boolean> {
    const entity = this.entities.get(id)
    if (entity === undefined) return false
    const state = this.requireState()
    const nextState = {
      ...state,
      pendingMutation: undefined,
      initialized: true,
      workspaceIds: state.workspaceIds.filter(workspaceId => workspaceId !== id),
    }
    await this.setState({
      ...nextState,
      pendingMutation: { operation: 'delete', workspaceId: id },
    })
    this.entities.delete(id)
    try {
      await this.requireTable().delete(id)
    } catch (error) {
      this.entities.set(id, entity)
      try {
        await this.setState(state)
      } catch (rollbackError) {
        // The durable marker still says to finish deletion, so the cache must
        // agree with that recoverable direction rather than republish a row
        // absent from the persisted order.
        this.entities.delete(id)
        throw new AggregateError(
          [error, rollbackError],
          `workspace '${id}' record deletion and registry-order rollback both failed`,
        )
      }
      throw error
    }
    try {
      await this.setState(nextState)
    } catch (error) {
      // The deletion committed at the table write and was already published
      // to Host streams. Keep the durable marker for startup recovery rather
      // than reporting failure after the requested state became true.
      this.ctx.logger.warn(
        `workspace '${id}' was deleted but its pending marker could not be cleared: ${String(error)}`,
      )
    }
    return true
  }

  /**
   * Complete the one mutation explicitly named by durable state. Unexplained
   * order/table divergence still reaches {@link validateStoredState} and
   * fails loud; this path never guesses which operation created a row from its shape alone.
   */
  private async recoverPendingMutation(): Promise<void> {
    const state = this.requireState()
    const pending = state.pendingMutation
    if (pending === undefined) return
    if (state.workspaceIds.includes(pending.workspaceId)) {
      throw new Error(
        `workspace domain is inconsistent: pending ${pending.operation} workspace `
        + `'${pending.workspaceId}' is still present in registry order`,
      )
    }
    await this.requireTable().delete(pending.workspaceId)
    await this.setState({ ...state, pendingMutation: undefined })
  }

  private async bootstrap(headers: readonly SessionHeader[]): Promise<void> {
    const table = this.requireTable()
    const state = this.requireState()
    const groupsByPath = new Map<string, SessionHeader[]>()
    for (const header of headers) {
      const path = this.sessionPaths.get(header.id)
      if (path === undefined) continue
      const group = groupsByPath.get(path)
      if (group === undefined) groupsByPath.set(path, [header])
      else group.push(header)
    }
    const groups: BootstrapGroup[] = [...groupsByPath].map(([path, groupHeaders]) => {
      groupHeaders.sort(compareHeaders)
      const newest = groupHeaders[0] as SessionHeader
      return { path, headers: groupHeaders, newestAt: newest.createdAt }
    }).sort((left, right) =>
      right.newestAt - left.newestAt || left.path.localeCompare(right.path))

    const byPath = new Map<string, WorkspaceId>()
    const accounted = new Map<SessionId, WorkspaceId>()
    for (const [id, record] of table.entries()) {
      byPath.set(record.path, id)
      for (const sessionId of record.sessionIds) accounted.set(sessionId, id)
    }

    for (const group of groups) {
      let id = byPath.get(group.path)
      if (id === undefined) {
        const sessionIds = group.headers
          .map(header => header.id)
          .filter(sessionId => !accounted.has(sessionId))
        if (sessionIds.length === 0) continue
        id = brandString<WorkspaceId>(randomUUID())
        const createdAt = new Date(group.newestAt).toISOString()
        const record: WorkspaceRecord = {
          path: group.path,
          title: defaultWorkspaceTitle(group.path),
          sessionIds,
          createdAt,
          updatedAt: createdAt,
        }
        await table.put(id, record)
        byPath.set(group.path, id)
        for (const sessionId of sessionIds) accounted.set(sessionId, id)
        continue
      }

      const current = table.get(id) as WorkspaceRecord
      const historical = group.headers
        .map(header => header.id)
        .filter(sessionId => accounted.get(sessionId) === undefined || accounted.get(sessionId) === id)
      const historicalSet = new Set(historical)
      const sessionIds = [
        ...historical,
        ...current.sessionIds.filter(sessionId => !historicalSet.has(sessionId)),
      ]
      if (sameSessionIds(current.sessionIds, sessionIds)) continue
      await table.update(id, record => ({
        ...record,
        sessionIds,
        updatedAt: new Date().toISOString(),
      }))
      for (const sessionId of historical) accounted.set(sessionId, id)
    }

    const groupRank = new Map(groups.map(group => [group.path, group.newestAt]))
    const priorRank = new Map(state.workspaceIds.map((id, index) => [id, index]))
    const workspaceIds = [...table.entries()]
      .sort(([leftId, left], [rightId, right]) => {
        const leftTime = groupRank.get(left.path) ?? Date.parse(left.createdAt)
        const rightTime = groupRank.get(right.path) ?? Date.parse(right.createdAt)
        return rightTime - leftTime
          || (priorRank.get(leftId) ?? Number.MAX_SAFE_INTEGER)
            - (priorRank.get(rightId) ?? Number.MAX_SAFE_INTEGER)
          || String(leftId).localeCompare(String(rightId))
      })
      .map(([id]) => id)

    if (!sameIds(state.workspaceIds, workspaceIds)) {
      await this.setState({
        initialized: false,
        workspaceIds,
        archivedSessionIds: state.archivedSessionIds,
        pinnedSessionIds: state.pinnedSessionIds,
      })
    }
    await this.setState({
      initialized: true,
      workspaceIds,
      archivedSessionIds: state.archivedSessionIds,
      pinnedSessionIds: state.pinnedSessionIds,
    })
  }

  private validateStoredState(state: WorkspaceDomainState): void {
    const table = this.requireTable()
    const order = new Set<WorkspaceId>()
    for (const id of state.workspaceIds) {
      if (order.has(id)) {
        throw new Error(`workspace domain is inconsistent: registry order repeats workspace '${id}'`)
      }
      if (table.get(id) === undefined) {
        throw new Error(`workspace domain is inconsistent: registry order references missing workspace '${id}'`)
      }
      order.add(id)
    }
    if (state.initialized && order.size !== table.size) {
      const orphan = [...table.keys()].find(id => !order.has(id))
      throw new Error(
        `workspace domain is inconsistent: workspace '${orphan as WorkspaceId}' is absent from registry order`,
      )
    }

    const paths = new Map<string, WorkspaceId>()
    const accounted = new Map<SessionId, WorkspaceId>()
    for (const [id, record] of table.entries()) {
      const pathHolder = paths.get(record.path)
      if (pathHolder !== undefined) {
        throw new Error(
          `workspace domain is inconsistent: path '${record.path}' is claimed `
          + `by both workspace '${pathHolder}' and workspace '${id}'`,
        )
      }
      paths.set(record.path, id)
      for (const sessionId of record.sessionIds) {
        const holder = accounted.get(sessionId)
        if (holder !== undefined) {
          throw new Error(
            `workspace domain is inconsistent: session '${sessionId}' is accounted `
            + `by both workspace '${holder}' and workspace '${id}'`,
          )
        }
        accounted.set(sessionId, id)
      }
    }
  }

  private rebuildEntities(): void {
    this.entities.clear()
    for (const id of this.requireState().workspaceIds) {
      const record = this.requireTable().get(id) as WorkspaceRecord
      this.entities.set(id, new WorkspaceEntity(this.host, id, record))
    }
  }

  private async replaceHeaderIndex(headers: readonly SessionHeader[]): Promise<void> {
    this.headers.clear()
    this.sessionPaths.clear()
    this.missingSessionPaths.clear()
    this.invalidSessionPaths.clear()
    await this.indexHeaders(headers)
  }

  /**
   * Index headers in order. Each distinct cwd resolves once per call, so the
   * index observes one filesystem state per directory; nothing is retained
   * after the call.
   */
  private async indexHeaders(headers: readonly SessionHeader[]): Promise<void> {
    const resolutions = new Map<string, Promise<SessionCwd>>()
    const resolutionOf = (cwd: string): Promise<SessionCwd> => {
      let resolution = resolutions.get(cwd)
      if (resolution === undefined) {
        resolution = this.indexLimit(() => resolveSessionCwd(cwd))
        resolutions.set(cwd, resolution)
      }
      return resolution
    }
    const indexed = await Promise.all(headers.map(async header =>
      [header, header.cwd === undefined ? NO_CWD : await resolutionOf(header.cwd)] as const))
    for (const [header, cwd] of indexed) this.indexHeader(header, cwd)
  }

  private indexHeader(header: SessionHeader, cwd: SessionCwd): void {
    this.headers.set(header.id, header)
    this.sessionPaths.delete(header.id)
    this.missingSessionPaths.delete(header.id)
    if (cwd.status === 'directory') {
      this.sessionPaths.set(header.id, cwd.path)
      this.invalidSessionPaths.delete(header.id)
      return
    }
    if (cwd.missing) this.missingSessionPaths.add(header.id)
    this.invalidSessionPaths.set(header.id, cwd.reason)
  }

  /** Every stored session's header, projected from the persistence snapshot listing. */
  private async listStoredHeaders(): Promise<SessionHeader[]> {
    const snapshots = await this.ctx.sessionPersistence.list()
    return snapshots.map(snapshot => snapshot.header)
  }

  private async indexLiveSessions(): Promise<void> {
    const sessions = this.ctx.get('sessions')
    if (sessions === undefined) return
    await this.indexHeaders(sessions.list().map(session => session.header))
  }

  private reportFilteredCandidates(): void {
    for (const entity of this.entities.values()) {
      const record = this.requireTable().get(entity.id) as WorkspaceRecord
      for (const sessionId of record.sessionIds) {
        if (this.host.candidateMatches(sessionId, record.path)) continue
        const path = this.sessionPaths.get(sessionId)
        const reason = this.invalidSessionPaths.get(sessionId)
          ?? (this.headers.has(sessionId)
            ? `canonical cwd '${path}' differs from workspace path '${record.path}'`
            : 'session header is missing')
        this.ctx.logger.warn(
          `workspace '${entity.id}' filtered session '${sessionId}' from membership: ${reason}`,
        )
      }
    }
  }

  private async readSessionHeader(id: SessionId): Promise<SessionHeader> {
    const live = this.ctx.get('sessions')?.get(id)
    if (live !== undefined) {
      this.headers.set(id, live.header)
      return live.header
    }
    const cached = this.headers.get(id)
    if (cached !== undefined) return cached

    const headers = await this.listStoredHeaders()
    await this.indexHeaders(headers)
    const header = this.headers.get(id)
    if (header === undefined) {
      throw new Error(`cannot validate session '${id}': session persistence holds no such session`)
    }
    return header
  }

  private requireTable(): KvTable<WorkspaceId, WorkspaceRecord> {
    if (this.table === undefined) throw new Error('workspace registry is not started yet')
    return this.table
  }

  private requireState(): WorkspaceDomainState {
    if (this.state === undefined) throw new Error('workspace registry is not started yet')
    return this.state
  }

  private async setState(state: WorkspaceDomainState): Promise<void> {
    await (this.global as DomainGlobal<WorkspaceDomainState>).set(state)
    this.state = state
  }

  private enqueueOperation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationTail.then(async () => {
      // A committed delete may leave only its marker cleanup pending. Retry
      // recovery before another create/delete can overwrite that pending operation record.
      await this.recoverPendingMutation()
      return await operation()
    })
    this.operationTail = result.then(() => {}, () => {})
    return result
  }
}

const sameSessionIds = (left: readonly SessionId[], right: readonly SessionId[]): boolean =>
  left.length === right.length && left.every((id, index) => id === right[index])

/**
 * Flatten the listener aggregations `ctx.parallel` nests: it wraps each
 * rejection in its own `AggregateError`, so an owner that already aggregated
 * its failures would otherwise be logged as one summary line.
 */
function listenerFailures(error: unknown): unknown[] {
  if (!(error instanceof AggregateError)) return [error]
  return Array.from(error.errors).flatMap((failure: unknown): unknown[] => listenerFailures(failure))
}

export default WorkspaceRegistry
