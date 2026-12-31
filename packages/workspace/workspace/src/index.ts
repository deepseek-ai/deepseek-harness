/**
 * Workspace entity registry (`ctx.workspaceRegistry`): durable workspace
 * records, stable registry order, session membership by id, and the
 * environment each workspace owns, over the domain data form.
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
import { currentWorkspaceRecord, WorkspaceEntity } from './entity.ts'
import type { WorkspaceEntityHost } from './entity.ts'
import { Environments, mainDirectoryOf } from './environments.ts'

export { WorkspaceMoveInvalidError, WorkspaceSessionOwnedError } from './entity.ts'
export { EnvironmentResourcesInvalidError, EnvironmentUnknownError } from './environments.ts'
import { defaultWorkspaceTitle, fullyQualifiedWorkspacePath, realpathNormalize } from './paths.ts'
import { workspaceDomainSpec } from './spec.ts'
import type { EnvironmentRecord, StoredWorkspaceRecord, WorkspaceDomainState, WorkspaceRecord } from './spec.ts'
import type {
  Environment, EnvironmentId, EnvironmentStore, SessionActivity, Workspace, WorkspaceId as WorkspaceIdBrand,
} from './types.ts'

export type {
  DirectoryResource, Environment, EnvironmentId, EnvironmentStore, EnvironmentResource,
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
 * A deleteSession request waited `deleteReleaseTimeoutMs` for the
 * `workspace/session-stop` listeners to release the deletion set's live
 * holders. Nothing was written; the release keeps running in the background,
 * so a retry can succeed once it finishes.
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
 * removed from session persistence stay removed. Work that
 * `workspace/session-stop` listeners stopped is not restarted.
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
   * Last check before removal, run after every refusal check once the
   * members' holders are released and their write locks are held, so no
   * process can append to a member while it is pending. Other registry
   * writes, such as archiving a member, can still run. Resolving false
   * removes nothing, releases the locks, dispatches no
   * `workspace/session-deleted`, and resolves the deletion with no ids; a rejection
   * rejects the deletion with that error before anything is removed.
   */
  readonly precondition?: () => Promise<boolean>
}

/** The Sessions one `workspace/session-stop` dispatch stops. */
export interface SessionStopRequest {
  /** The archived Session, or every member of a deletion set, root first. */
  readonly sessionIds: readonly SessionId[]
}

/** The members of one permanent deletion that are gone. */
export interface SessionDeletionRequest {
  /** Members gone from session persistence and from the registry, root first. */
  readonly sessionIds: readonly SessionId[]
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
     * Stop the work of Sessions and release their holders. Dispatched for the
     * Session that an archive with `stopActivity` made durable, and for every
     * member of a permanent deletion before any write lock is taken; a
     * listener handles both the same way. Each provider stops its own
     * families: cancelling a turn, disposing subagent descendants, killing
     * owned jobs, or removing active schedules. A holder of an Agent for a
     * Session disposes it, which closes the write handle, and an owner that
     * needs a Session's log for later clean-up reads it now. An archive logs
     * a rejection without undoing the archive and does not bound the wait; a
     * deletion waits up to `deleteReleaseTimeoutMs`, logs a rejection, and
     * fails when a holder is still open.
     * @param request - the Sessions to stop.
     * @mode parallel
     */
    'workspace/session-stop'(request: SessionStopRequest): Promise<void> | void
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
     * Announce the members of a permanent deletion that are gone from session
     * persistence and from the registry, so owners remove their data about
     * them. Dispatched once per deletion with that subset; not dispatched when
     * no member is gone, including a deletion refused before removal. A
     * deletion interrupted by a process exit announces nothing. The registry
     * does not await listeners; a rejection is logged.
     * @param request - the deleted Sessions.
     * @mode parallel
     */
    'workspace/session-deleted'(request: SessionDeletionRequest): Promise<void> | void
  }
}

/** Default maximum Session cwd resolutions in flight during the history bootstrap. */
const DEFAULT_INDEX_CONCURRENCY = 4

/** Default wait for `workspace/session-stop` listeners during a deletion. */
const DEFAULT_DELETE_RELEASE_TIMEOUT_MS = 3_000

/** Workspace registry deployment policy. */
export interface Config {
  /**
   * Maximum Session cwd resolutions (`realpath` and `stat`) in flight while the
   * one-time history bootstrap groups stored Sessions by directory. Defaults to 4.
   */
  readonly indexConcurrency?: number
  /**
   * Milliseconds a Session deletion waits for the `workspace/session-stop`
   * listeners before it fails. Defaults to 3000.
   */
  readonly deleteReleaseTimeoutMs?: number
}

interface BootstrapGroup {
  /** Physical directory the group's Sessions were created in. */
  readonly path: string
  readonly headers: SessionHeader[]
  readonly newestAt: number
}

/**
 * Canonicalize one Session cwd for the history bootstrap. Resolution never rejects.
 * @param cwd - Directory a stored Session header records.
 * @returns the physical directory, or `undefined` when the cwd is relative, does not resolve, or names no directory.
 */
async function resolveSessionCwd(cwd: string): Promise<string | undefined> {
  try {
    const path = await realpathNormalize(cwd)
    return (await stat(path)).isDirectory() ? path : undefined
  } catch {
    // A cwd that does not resolve founds no workspace; its Session stays ungrouped.
    return undefined
  }
}

const sameIds = (left: readonly WorkspaceId[], right: readonly WorkspaceId[]): boolean =>
  left.length === right.length && left.every((id, index) => id === right[index])

const compareHeaders = (left: SessionHeader, right: SessionHeader): number =>
  right.createdAt - left.createdAt || String(left.id).localeCompare(String(right.id))

/**
 * Durable workspace registry. Startup waits for `sessionPersistence`, gives
 * every version 2 record a default environment, indexes the stored Session
 * headers, and completes the one-time history bootstrap before the service
 * becomes active. The persistence dependency is mandatory so an unavailable
 * peer can never be mistaken for an empty history and commit the initialized
 * marker.
 */
export class WorkspaceRegistry extends Service {
  static inject = ['storageDomain', 'sessionPersistence']

  static Config: z<Config, Required<Config>> = z.object({
    indexConcurrency: z.natural().min(1).default(DEFAULT_INDEX_CONCURRENCY),
    deleteReleaseTimeoutMs: z.natural().min(1).default(DEFAULT_DELETE_RELEASE_TIMEOUT_MS),
  })

  private table?: KvTable<WorkspaceId, StoredWorkspaceRecord>
  private environmentTable?: KvTable<EnvironmentId, EnvironmentRecord>
  private global?: DomainGlobal<WorkspaceDomainState>
  private state?: WorkspaceDomainState
  /** Bounds Session cwd resolutions of the history bootstrap. */
  private readonly indexLimit: LimitFunction
  private readonly deleteReleaseTimeoutMs: number
  private readonly entities = new Map<WorkspaceId, WorkspaceEntity>()
  private readonly headers = new Map<SessionId, SessionHeader>()
  private operationTail: Promise<void> = Promise.resolve()
  /** Serializes Session deletions so their release and removal steps never interleave. */
  private deletionTail: Promise<void> = Promise.resolve()

  /**
   * The environments. Each workspace names exactly one as its default
   * environment and no two workspaces name the same one: the registry
   * creates an environment with its workspace and deletes it with its
   * workspace, so this store only reads one and replaces its resources.
   */
  readonly environments: EnvironmentStore

  /** The same store with the record writes that this registry orders with its workspace writes. */
  private readonly environmentRecords: Environments

  private readonly host: WorkspaceEntityHost = {
    table: () => this.requireTable(),
    sessionIndexed: id => this.headers.has(id),
    readSessionHeader: id => this.readSessionHeader(id),
    sessionHeader: (id) => {
      const header = this.headers.get(id)
      /* v8 ignore next 3 -- `sessionIds` returns indexed ids only. */
      if (header === undefined) {
        throw new Error(`workspace member '${id}' has no indexed session header`)
      }
      return header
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
    this.environmentRecords = new Environments({
      table: () => this.requireEnvironmentTable(),
      enqueue: operation => this.enqueueOperation(operation),
    })
    this.environments = this.environmentRecords
  }

  /** Open the domain, rewrite version 2 records, finish bootstrap when required, and rebuild the ordered cache. */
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
    this.environmentTable = domain.table('environments')
    this.global = domain.global
    this.state = domain.global.get()

    await this.recoverPendingMutation()
    await this.rewriteDirectoryRecords()
    await this.removeUnownedEnvironments()
    this.validateStoredState(this.state)
    if (!this.state.initialized) {
      const headers = await this.listStoredHeaders()
      this.replaceHeaderIndex(headers)
      await this.bootstrap(headers)
    } else if (this.table.size > 0) {
      this.replaceHeaderIndex(await this.listStoredHeaders())
    }

    this.indexLiveSessions()
    this.validateStoredState(this.requireState())
    this.rebuildEntities()
    this.reportFilteredCandidates()
  }

  /**
   * Create a workspace for an existing directory, or return the first one in
   * registry order whose default environment has that directory as its main
   * directory. The fully qualified path is canonicalized through
   * `fs.realpath`; a relative, nonexistent, or non-directory path rejects. A
   * returned existing workspace keeps its title. A new workspace gets a new
   * environment of its own whose only resource is the directory, and is
   * prepended to the durable registry order.
   * @param path - Existing directory new Sessions start in, in a fully qualified path spelling.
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
   * symlink at that path does not retitle the Workspace after its target. The
   * directory becomes the only resource of the Workspace's default environment.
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
   * header index; this method performs no persistence reads.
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
   * Delete one workspace registration and its environment while retaining
   * every directory and every session log. A Session that followed the
   * environment keeps its own directory and the record in its log, and has
   * no other directory from then on. The durable order is updated before
   * the table deletion; a failed table write restores the prior order and
   * keeps the entity published. Unknown ids are an idempotent no-op for
   * domain callers.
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
   * deletion. The registry dispatches `workspace/session-stop` for the whole
   * set, waits up to `deleteReleaseTimeoutMs`, and then takes each member's
   * write lock; a stop that does not finish in time or a member still owned
   * by another process refuses the deletion before any state changes. With
   * every lock held it runs the optional precondition, which can end the
   * deletion without removing anything, then removes the stored history,
   * descendants first. It then checks which members are gone and removes
   * those from the header index, their Workspace accounts, and the archive
   * and pin sets; members that still exist keep their registry state.
   * `workspace/session-deleted` announces the gone members, which is a
   * subset of the set when some member survives. The registry writes no state while
   * the deletion runs, so admission is not blocked, and a crash mid-deletion
   * is not recovered. The deletion dispatches no `workspace/session-archived`
   * and asks no `workspace/session-activity` provider.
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
    try {
      reservations = await this.acquireDeletionReservations(rootId, sessionIds)
      // A live-only root can end during its release; nothing is left to delete.
      if (!(await this.sessionKnown(rootId))) throw new WorkspaceUnknownSessionError(rootId, 'delete')
      if (options.precondition !== undefined && !(await options.precondition())) return []
      let failure: { readonly cause: unknown } | undefined
      try {
        // Descendants go first: a failed child leaves the root as the retry entry.
        for (const reservation of [...reservations].reverse()) await reservation.delete()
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
    } finally {
      await this.releaseReservations(reservations)
    }
  }

  /**
   * Stop the deletion set and take every member's write lock. A stop timeout
   * or a lock held by another process throws; every reservation already
   * taken is released first.
   */
  private async acquireDeletionReservations(
    rootId: SessionId,
    sessionIds: readonly SessionId[],
  ): Promise<SessionDeletionReservation[]> {
    await this.stopDeletionSet(rootId, sessionIds)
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

  /**
   * Dispatch `workspace/session-stop` for a deletion set and wait for it up to
   * the configured timeout. A stop that outlives the timeout keeps running;
   * its failures are logged whenever they settle.
   */
  private async stopDeletionSet(rootId: SessionId, sessionIds: readonly SessionId[]): Promise<void> {
    const released = this.ctx.parallel('workspace/session-stop', { sessionIds }).then(() => true, (error: unknown) => {
      this.logListenerFailures(error, `stopping deleted session(s) ${sessionIds.join(', ')} failed`)
      return true
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<false>((resolve) => {
      timer = setTimeout(() => { resolve(false) }, this.deleteReleaseTimeoutMs)
    })
    try {
      if (!(await Promise.race([released, timedOut]))) {
        throw new WorkspaceSessionReleaseTimeoutError(rootId, sessionIds, this.deleteReleaseTimeoutMs)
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
    for (const id of gone) this.headers.delete(id)
    for (const entity of this.entities.values()) {
      const record = currentWorkspaceRecord(entity.id, this.requireTable().get(entity.id) as StoredWorkspaceRecord)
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
    this.indexHeaders(await this.listStoredHeaders())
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
      await this.ctx.parallel('workspace/session-stop', { sessionIds: [sessionId] })
    } catch (error: unknown) {
      this.logListenerFailures(error, `stopping session '${sessionId}' for archive failed`)
    }
  }

  /**
   * Find the workspace new Sessions in a directory belong to, without creating
   * or mutating anything. A missing path rejects during `realpath`.
   * @param path - Existing directory path in a fully qualified spelling.
   * @returns the first workspace in registry order whose default environment has the canonical path as its
   *   main directory, or `undefined` when none has.
   */
  async resolveByPath(path: string): Promise<Workspace | undefined> {
    return this.startingIn(await realpathNormalize(path)).at(0)
  }

  /**
   * Find every workspace that starts in a directory, without creating or mutating anything. Several
   * workspaces may start in one directory, so a caller that needs exactly one decides what several mean.
   * A missing path rejects during `realpath`.
   * @param path - Existing directory path in a fully qualified spelling.
   * @returns the workspaces, in registry order, whose default environment has the canonical path as its
   *   main directory; empty when none has.
   */
  async findByMainDirectory(path: string): Promise<readonly Workspace[]> {
    return this.startingIn(await realpathNormalize(path))
  }

  /**
   * Find the workspace that accounts a Session, without persistence reads.
   * @param sessionId - Session id.
   * @returns the owning workspace, or `undefined` when no workspace accounts the id.
   */
  resolveBySession(sessionId: SessionId): Workspace | undefined {
    for (const entity of this.entities.values()) {
      if (entity.accounts(sessionId)) return entity
    }
    return undefined
  }

  /** The workspaces, in registry order, whose default environment has `canonical` as its main directory. */
  private startingIn(canonical: string): WorkspaceEntity[] {
    const starting: WorkspaceEntity[] = []
    for (const id of this.requireState().workspaceIds) {
      const entity = this.entities.get(id)
      if (entity !== undefined && this.environments.mainDirectory(entity.defaultEnvironmentId) === canonical) starting.push(entity)
    }
    return starting
  }

  private async createCanonical(canonical: string, title?: string, firstUse = false): Promise<WorkspaceEntity> {
    const existing = this.startingIn(canonical).at(0)
    if (existing !== undefined) return existing

    const table = this.requireTable()
    const state = this.requireState()
    const id = brandString<WorkspaceId>(randomUUID())
    const environmentId = this.environmentRecords.newId()
    const now = new Date().toISOString()
    const record: WorkspaceRecord = {
      title: title ?? defaultWorkspaceTitle(canonical),
      defaultEnvironmentId: environmentId,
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
      // The environment is stored first: a listener of the workspace write reads it.
      await this.environmentRecords.create(environmentId, canonical, { createdAt: now, updatedAt: now })
      await table.put(id, record)
    } catch (error) {
      this.entities.delete(id)
      try {
        await this.environmentRecords.delete(environmentId)
        await this.setState(state)
      } catch (rollbackError) {
        throw /* plain-error: two storage failures reported together, like the other rollback failures here */ new AggregateError(
          [error, rollbackError],
          `workspace '${id}' record write and its rollback both failed; the pending marker remains recoverable`,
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
        await this.environmentRecords.delete(environmentId)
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
      await this.environmentRecords.delete(entity.defaultEnvironmentId)
      await this.setState(nextState)
    } catch (error) {
      // The deletion committed at the table write and was already published
      // to Host streams. Keep the durable marker for recovery, which also
      // removes the environment, rather than reporting failure after the
      // requested state became true.
      this.ctx.logger.warn(
        `workspace '${id}' was deleted but its environment or pending marker could not be cleared: ${String(error)}`,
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
    await this.removeUnownedEnvironments()
    await this.setState({ ...state, pendingMutation: undefined })
  }

  /**
   * Delete every environment that no workspace record names. Only a write
   * sequence that stopped halfway leaves one: a creation, a deletion, the
   * version 2 rewrite, or the history bootstrap. No operation of this
   * registry stores an environment without a workspace, so nothing but
   * Session logs can still refer to such a record, and those keep their
   * directories.
   */
  private async removeUnownedEnvironments(): Promise<void> {
    const owned = new Set<EnvironmentId>()
    for (const [, record] of this.requireTable().entries()) {
      if (!('path' in record)) owned.add(record.defaultEnvironmentId)
    }
    await this.environmentRecords.deleteExcept(owned)
  }

  /**
   * Give every version 2 record a default environment: a new environment
   * whose only resource is the record's directory, then the record with
   * that environment's id in place of its directory. A rewrite that stopped
   * between the two writes repeats both at the next start, and
   * {@link removeUnownedEnvironments} deletes the environment the first
   * attempt stored.
   */
  private async rewriteDirectoryRecords(): Promise<void> {
    const table = this.requireTable()
    for (const [id, record] of table.entries()) {
      if (!('path' in record)) continue
      const defaultEnvironmentId = this.environmentRecords.newId()
      await this.environmentRecords.create(defaultEnvironmentId, record.path, { createdAt: record.createdAt, updatedAt: record.createdAt })
      await table.put(id, {
        title: record.title,
        defaultEnvironmentId,
        sessionIds: record.sessionIds,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      })
    }
  }

  /**
   * Resolve the directory of each stored Session once per distinct cwd.
   * @param headers - Stored Session headers.
   * @returns the physical directory of every Session whose cwd names one.
   */
  private async resolveSessionPaths(headers: readonly SessionHeader[]): Promise<Map<SessionId, string>> {
    const resolutions = new Map<string, Promise<string | undefined>>()
    const resolutionOf = (cwd: string): Promise<string | undefined> => {
      let resolution = resolutions.get(cwd)
      if (resolution === undefined) {
        resolution = this.indexLimit(() => resolveSessionCwd(cwd))
        resolutions.set(cwd, resolution)
      }
      return resolution
    }
    const paths = new Map<SessionId, string>()
    await Promise.all(headers.map(async (header) => {
      if (header.cwd === undefined) return
      const path = await resolutionOf(header.cwd)
      if (path !== undefined) paths.set(header.id, path)
    }))
    return paths
  }

  private async bootstrap(headers: readonly SessionHeader[]): Promise<void> {
    const table = this.requireTable()
    const state = this.requireState()
    const sessionPaths = await this.resolveSessionPaths(headers)
    const groupsByPath = new Map<string, SessionHeader[]>()
    for (const header of headers) {
      const path = sessionPaths.get(header.id)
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

    // The directory a workspace starts its Sessions in; the first record of a directory keeps it.
    const pathOf = new Map<WorkspaceId, string>()
    const byPath = new Map<string, WorkspaceId>()
    const accounted = new Map<SessionId, WorkspaceId>()
    for (const [id, stored] of table.entries()) {
      const record = currentWorkspaceRecord(id, stored)
      const path = mainDirectoryOf(this.requireDefaultEnvironment(id, record))
      pathOf.set(id, path)
      if (!byPath.has(path)) byPath.set(path, id)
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
        const defaultEnvironmentId = this.environmentRecords.newId()
        const record: WorkspaceRecord = {
          title: defaultWorkspaceTitle(group.path),
          defaultEnvironmentId,
          sessionIds,
          createdAt,
          updatedAt: createdAt,
        }
        await this.environmentRecords.create(defaultEnvironmentId, group.path, { createdAt, updatedAt: createdAt })
        await table.put(id, record)
        pathOf.set(id, group.path)
        byPath.set(group.path, id)
        for (const sessionId of sessionIds) accounted.set(sessionId, id)
        continue
      }

      const current = currentWorkspaceRecord(id, table.get(id) as StoredWorkspaceRecord)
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
    const rankOf = (id: WorkspaceId, record: StoredWorkspaceRecord): number =>
      groupRank.get(pathOf.get(id) as string) ?? Date.parse(record.createdAt)
    const priorRank = new Map(state.workspaceIds.map((id, index) => [id, index]))
    const workspaceIds = [...table.entries()]
      .sort(([leftId, left], [rightId, right]) => {
        return rankOf(rightId, right) - rankOf(leftId, left)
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

    const accounted = new Map<SessionId, WorkspaceId>()
    const owners = new Map<EnvironmentId, WorkspaceId>()
    for (const [id, stored] of table.entries()) {
      const record = currentWorkspaceRecord(id, stored)
      this.requireDefaultEnvironment(id, record)
      const owner = owners.get(record.defaultEnvironmentId)
      if (owner !== undefined) {
        throw /* plain-error: stored state that contradicts itself, reported like the other consistency failures here */ new Error(
          `workspace domain is inconsistent: environment '${record.defaultEnvironmentId}' is named `
          + `by both workspace '${owner}' and workspace '${id}'`,
        )
      }
      owners.set(record.defaultEnvironmentId, id)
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

  /** The stored default environment of a record; a record that names a missing one is an inconsistent domain. */
  private requireDefaultEnvironment(id: WorkspaceId, record: WorkspaceRecord): Environment {
    const profile = this.environments.get(record.defaultEnvironmentId)
    if (profile === undefined) {
      throw /* plain-error: stored state that contradicts itself, reported like the other consistency failures here */ new Error(
        `workspace domain is inconsistent: workspace '${id}' names the missing environment '${record.defaultEnvironmentId}'`,
      )
    }
    return profile
  }

  private rebuildEntities(): void {
    this.entities.clear()
    for (const id of this.requireState().workspaceIds) {
      const record = currentWorkspaceRecord(id, this.requireTable().get(id) as StoredWorkspaceRecord)
      this.entities.set(id, new WorkspaceEntity(this.host, id, record))
    }
  }

  private replaceHeaderIndex(headers: readonly SessionHeader[]): void {
    this.headers.clear()
    this.indexHeaders(headers)
  }

  /** Index headers by Session id; a later header of one id replaces the earlier one. */
  private indexHeaders(headers: readonly SessionHeader[]): void {
    for (const header of headers) this.headers.set(header.id, header)
  }

  /** Every stored session's header, projected from the persistence snapshot listing. */
  private async listStoredHeaders(): Promise<SessionHeader[]> {
    const snapshots = await this.ctx.sessionPersistence.list()
    return snapshots.map(snapshot => snapshot.header)
  }

  private indexLiveSessions(): void {
    const sessions = this.ctx.get('sessions')
    if (sessions === undefined) return
    this.indexHeaders(sessions.list().map(session => session.header))
  }

  private reportFilteredCandidates(): void {
    for (const entity of this.entities.values()) {
      const record = currentWorkspaceRecord(entity.id, this.requireTable().get(entity.id) as StoredWorkspaceRecord)
      for (const sessionId of record.sessionIds) {
        if (this.headers.has(sessionId)) continue
        this.ctx.logger.warn(
          `workspace '${entity.id}' filtered session '${sessionId}' from membership: session header is missing`,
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

    this.indexHeaders(await this.listStoredHeaders())
    const header = this.headers.get(id)
    if (header === undefined) {
      throw new Error(`cannot validate session '${id}': session persistence holds no such session`)
    }
    return header
  }

  private requireTable(): KvTable<WorkspaceId, StoredWorkspaceRecord> {
    if (this.table === undefined) throw new Error('workspace registry is not started yet')
    return this.table
  }

  private requireEnvironmentTable(): KvTable<EnvironmentId, EnvironmentRecord> {
    if (this.environmentTable === undefined) {
      throw /* plain-error: a defect; the service is unavailable until its tables are open */ new Error('workspace registry is not started yet')
    }
    return this.environmentTable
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
