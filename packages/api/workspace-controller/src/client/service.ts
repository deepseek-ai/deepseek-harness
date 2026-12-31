/** React-free Client Workspace service and command facade. */

import { Service, type Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteFailure } from '@deepseek-ai/dsh-typert-protocol'
import type { EnvironmentId, EnvironmentResource, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { EnvironmentView, WorkspaceCreateRequest, WorkspaceView } from '../types.ts'
import type { ClientWorkspaceModel, WorkspaceSnapshot } from './model.ts'

/** Structured create failure for callers that distinguish Host business errors. */
export class WorkspaceCreateError extends Error {
  override readonly name = 'WorkspaceCreateError'

  /** @param rpcError - Host business or folded carrier failure. */
  constructor(readonly rpcError: RemoteFailure) {
    super(`workspace create failed: ${rpcError.code}: ${rpcError.message}`)
  }
}

/**
 * Archive failed on the Host. `rpcError.code` distinguishes the active-session
 * refusals (`workspace/session-active` for one Session and
 * `workspace/sessions-active` for a Workspace's Sessions, whose details name
 * what still runs) from a missing Session or Workspace and a carrier fault.
 */
export class WorkspaceArchiveError extends Error {
  override readonly name = 'WorkspaceArchiveError'

  /** @param rpcError - Host business or folded carrier failure. */
  constructor(readonly rpcError: RemoteFailure) {
    super(`workspace session archive failed: ${rpcError.code}: ${rpcError.message}`)
  }
}

/**
 * Permanent Session deletion failed on the Host. `rpcError.code` distinguishes
 * `session/not-found` (already gone), `session/delete-unsupported`,
 * `workspace/session-delete-busy` (a member is still held; retry later),
 * `workspace/session-delete-failed` (details name the Sessions that remain),
 * and a carrier fault.
 */
export class WorkspaceSessionDeleteError extends /* plain-error: Client carrier of a Remote failure whose code is rpcError.code. */ Error {
  override readonly name = 'WorkspaceSessionDeleteError'

  /** @param rpcError - Host business or folded carrier failure. */
  constructor(readonly rpcError: RemoteFailure) {
    super(`workspace session delete failed: ${rpcError.code}: ${rpcError.message}`)
  }
}

/**
 * A Workspace command the Host refused. `rpcError.code` is the Host's business
 * code or a folded carrier failure, so a surface can explain the refusal in its
 * own words instead of showing the message.
 */
export class WorkspaceCommandError extends HarnessError {
  /**
   * @param operation - the refused command, in the words of the message.
   * @param rpcError - Host business or folded carrier failure.
   */
  constructor(operation: string, readonly rpcError: RemoteFailure) {
    super(`workspace ${operation} failed: ${rpcError.code}: ${rpcError.message}`, 'WORKSPACE_COMMAND_REFUSED')
  }
}

/** Bare observable source for the Workspace Controller snapshot. */
export interface WorkspaceSource {
  /** Read the identity-stable current snapshot. */
  getSnapshot(): WorkspaceSnapshot
  /**
   * Subscribe to snapshot changes.
   * @param listener - invalidation callback.
   * @returns unsubscribe function.
   */
  subscribe(listener: () => void): () => void
}

/** Bare observable source for the saved environments the Host delivered. */
export interface EnvironmentSource {
  /** Read the current environments in delivery order; the array keeps its identity between changes. */
  getSnapshot(): readonly EnvironmentView[]
  /**
   * Subscribe to environment changes.
   * @param listener - invalidation callback.
   * @returns unsubscribe function.
   */
  subscribe(listener: () => void): () => void
}

/** Bare observable source for the directory resources the Host last reported unavailable. */
export interface UnavailableDirectorySource {
  /** Read the paths the latest checks found unavailable; the set keeps its identity between changes. */
  getSnapshot(): ReadonlySet<string>
  /**
   * Subscribe to changes of the set.
   * @param listener - invalidation callback.
   * @returns unsubscribe function.
   */
  subscribe(listener: () => void): () => void
}

/** Workspace Controller's Client service face. */
export interface IWorkspaces {
  /** Host-authoritative Workspace rows, order, archive set, and follow lifecycle. */
  readonly list: WorkspaceSource
  /**
   * Host-authoritative saved environments, joined to a Workspace by its `defaultEnvironmentId`; empty until the
   * follow stream's baseline arrives.
   */
  readonly environments: EnvironmentSource
  /**
   * Register an existing path as a Workspace.
   * @param input - Host create payload.
   * @returns the created or idempotently resolved Workspace.
   * @throws {WorkspaceCreateError} when the Host refuses. `rpcError.code` is `workspace/installation-directory`
   * for a directory inside the Host's installation directory; a call that sets `acceptInstallationDirectory`
   * creates that Workspace.
   */
  create(input: WorkspaceCreateRequest): Promise<WorkspaceView>
  /**
   * Replace the resources of a saved environment.
   * @param environmentId - environment to change.
   * @param resources - the complete new list of resources, the main directory first.
   * @param options - `acceptInstallationDirectory` stores a list that adds a directory inside the Host's installation directory.
   * @returns the stored environment after the change.
   * @throws {WorkspaceCommandError} when the Host refuses. `rpcError.code` is `workspace/installation-directory`
   * for a list that adds a directory inside the Host's installation directory without accepting it.
   */
  updateEnvironment(
    environmentId: EnvironmentId,
    resources: readonly EnvironmentResource[],
    options?: { readonly acceptInstallationDirectory?: boolean },
  ): Promise<EnvironmentView>
  /**
   * Paths of the directory resources that {@link checkResources} last found unavailable on the Host: missing, or
   * not a directory. Empty until a check answers; the Host watches no directory, so a path leaves or joins the set
   * only when a check names it.
   */
  readonly unavailableDirectories: UnavailableDirectorySource
  /**
   * Ask the Host which of the given resources are unavailable now, and record the answer in
   * {@link unavailableDirectories} for every checked path. The list need not be stored in an environment.
   * @param resources - resources to check.
   * @returns whether the Host answered; a refused or failed check leaves the recorded state as it was.
   */
  checkResources(resources: readonly EnvironmentResource[]): Promise<boolean>
  /**
   * Ask the Host whether a directory is its installation directory or below it, where an application update
   * replaces every file. The check also records the directory's availability in {@link unavailableDirectories}.
   * @param path - directory to ask about.
   * @returns true when the Host says so; false when it is outside, when the Host has no installation directory,
   * and when the Host did not answer.
   */
  insideInstallationDirectory(path: string): Promise<boolean>
  /**
   * Initialize or reuse the default Workspace.
   * @param signal - caller lifetime.
   * @returns the prepared Workspace, or undefined when first-use initialization is ineligible; rejects on preparation failure.
   */
  initializeDefault(signal?: AbortSignal): Promise<WorkspaceView | undefined>
  /**
   * Rename a Workspace.
   * @param workspaceId - target Workspace.
   * @param title - new display title.
   * @returns the renamed Workspace.
   */
  rename(workspaceId: WorkspaceId, title: string): Promise<WorkspaceView>
  /**
   * Delete a Workspace registration without deleting Sessions or files.
   * @param workspaceId - target Workspace.
   */
  delete(workspaceId: WorkspaceId): Promise<void>
  /**
   * Move a Workspace within the Host registry order.
   * @param workspaceId - Workspace to move.
   * @param beforeWorkspaceId - anchor Workspace; omitted appends.
   */
  insertBefore(workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId): Promise<void>
  /**
   * Archive a Session from Workspace grouping surfaces.
   * @param sessionId - Session to archive.
   * @param options - `stopActivity` asks the Host to stop the Session's running work instead of refusing.
   * @throws {WorkspaceArchiveError} when the Host refuses; without `stopActivity` a Session with
   *   running work fails as `workspace/session-active`, its details naming what runs.
   */
  archiveSession(sessionId: SessionId, options?: { readonly stopActivity?: boolean }): Promise<void>
  /**
   * Unarchive a Session from the archived Session list.
   * @param sessionId - Session to unarchive.
   */
  unarchiveSession(sessionId: SessionId): Promise<void>
  /**
   * Archive every unarchived Session of one Workspace, keeping the Workspace.
   * @param workspaceId - Workspace whose Sessions are archived.
   * @returns the Sessions this call archived, in Workspace order.
   * @throws {WorkspaceArchiveError} when the Host refuses; while any of those Sessions has running
   *   work the call fails as `workspace/sessions-active` without archiving any of them.
   */
  archiveAllSessions(workspaceId: WorkspaceId): Promise<readonly SessionId[]>
  /**
   * Permanently delete a Session together with its subagents and side conversations.
   * @param sessionId - Session to delete.
   * @returns every Session the deletion removed.
   * @throws {WorkspaceSessionDeleteError} when the Host refuses or the deletion fails.
   */
  deleteSession(sessionId: SessionId): Promise<readonly SessionId[]>
  /**
   * Pin a Session ahead of unpinned Sessions on Workspace grouping surfaces.
   * @param sessionId - Session to pin.
   */
  pinSession(sessionId: SessionId): Promise<void>
  /**
   * Remove a Session's pin without changing its saved Session order.
   * @param sessionId - Session to unpin.
   */
  unpinSession(sessionId: SessionId): Promise<void>
  /**
   * Move a Session within one Workspace account.
   * @param workspaceId - owning Workspace.
   * @param sessionId - Session to move.
   * @param beforeSessionId - anchor Session; omitted appends.
   * @returns the changed Workspace.
   */
  insertSessionBefore(
    workspaceId: WorkspaceId,
    sessionId: SessionId,
    beforeSessionId?: SessionId,
  ): Promise<WorkspaceView>
}

/** Owns the bare Workspace snapshot and Workspace-only commands. */
export class WorkspaceController extends Service implements IWorkspaces {
  readonly list: WorkspaceSource
  readonly environments: EnvironmentSource
  readonly unavailableDirectories: UnavailableDirectorySource

  /**
   * @param ctx - Client root Context.
   * @param model - Remote-backed Workspace state model.
   */
  constructor(ctx: Context, private readonly model: ClientWorkspaceModel) {
    super(ctx, 'workspaces')
    this.list = model
    this.environments = {
      getSnapshot: () => model.getEnvironments(),
      subscribe: listener => model.subscribe(listener),
    }
    this.unavailableDirectories = {
      getSnapshot: () => model.getUnavailableDirectories(),
      subscribe: listener => model.subscribeUnavailableDirectories(listener),
    }
  }

  async create(input: WorkspaceCreateRequest): Promise<WorkspaceView> {
    const result = await this.model.create(input)
    if (!result.ok) throw new WorkspaceCreateError(result.error)
    return result.value.workspace
  }

  async updateEnvironment(
    environmentId: EnvironmentId,
    resources: readonly EnvironmentResource[],
    options: { readonly acceptInstallationDirectory?: boolean } = {},
  ): Promise<EnvironmentView> {
    const result = await this.model.updateEnvironment({
      environmentId, resources, ...options.acceptInstallationDirectory === true ? { acceptInstallationDirectory: true } : {},
    })
    if (!result.ok) throw commandError('environment update', result.error)
    return result.value.environment
  }

  async checkResources(resources: readonly EnvironmentResource[]): Promise<boolean> {
    return (await this.model.checkResources({ resources })).ok
  }

  async insideInstallationDirectory(path: string): Promise<boolean> {
    const result = await this.model.checkResources({ resources: [{ kind: 'dir', path }] })
    return result.ok && result.value.insideInstallationDirectory?.some(resource => resource.path === path) === true
  }

  async initializeDefault(signal?: AbortSignal): Promise<WorkspaceView | undefined> {
    const result = await this.model.initializeDefault(signal)
    if (!result.ok) throw new WorkspaceCreateError(result.error)
    return result.value?.workspace
  }

  async rename(workspaceId: WorkspaceId, title: string): Promise<WorkspaceView> {
    const result = await this.model.rename(workspaceId, title)
    if (!result.ok) throw commandError('rename', result.error)
    return result.value.workspace
  }

  async delete(workspaceId: WorkspaceId): Promise<void> {
    const result = await this.model.delete(workspaceId)
    if (!result.ok) throw commandError('delete', result.error)
  }

  async insertBefore(workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId): Promise<void> {
    const result = await this.model.insertBefore(workspaceId, beforeWorkspaceId)
    if (!result.ok) throw commandError('reorder', result.error)
  }

  async archiveSession(sessionId: SessionId, options: { readonly stopActivity?: boolean } = {}): Promise<void> {
    const result = await this.model.archiveSession(sessionId, options)
    if (!result.ok) throw new WorkspaceArchiveError(result.error)
  }

  async unarchiveSession(sessionId: SessionId): Promise<void> {
    const result = await this.model.unarchiveSession(sessionId)
    if (!result.ok) throw commandError('session unarchive', result.error)
  }

  async archiveAllSessions(workspaceId: WorkspaceId): Promise<readonly SessionId[]> {
    const result = await this.model.archiveAllSessions(workspaceId)
    if (!result.ok) throw new WorkspaceArchiveError(result.error)
    return result.value.newlyArchivedSessionIds
  }

  async deleteSession(sessionId: SessionId): Promise<readonly SessionId[]> {
    const result = await this.model.deleteSession(sessionId)
    if (!result.ok) throw new WorkspaceSessionDeleteError(result.error)
    return result.value.deletedSessionIds
  }

  async pinSession(sessionId: SessionId): Promise<void> {
    const result = await this.model.pinSession(sessionId)
    if (!result.ok) throw commandError('session pin', result.error)
  }

  async unpinSession(sessionId: SessionId): Promise<void> {
    const result = await this.model.unpinSession(sessionId)
    if (!result.ok) throw commandError('session unpin', result.error)
  }

  async insertSessionBefore(
    workspaceId: WorkspaceId,
    sessionId: SessionId,
    beforeSessionId?: SessionId,
  ): Promise<WorkspaceView> {
    const result = await this.model.insertSessionBefore(workspaceId, sessionId, beforeSessionId)
    if (!result.ok) throw commandError('move', result.error)
    return result.value.workspace
  }
}

function commandError(operation: string, failure: RemoteFailure): WorkspaceCommandError {
  return new WorkspaceCommandError(operation, failure)
}
