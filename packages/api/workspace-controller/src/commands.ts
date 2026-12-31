/** Workspace command implementation and stable Remote failure mapping. */

import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { EnvironmentId, EnvironmentResource, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { Workspace } from '@deepseek-ai/dsh-workspace'
import {
  EnvironmentResourcesInvalidError,
  EnvironmentUnknownError,
  WorkspaceActiveSessionError,
  WorkspaceActiveSessionsError,
  WorkspaceArchivedSessionPinError,
  WorkspaceMoveInvalidError,
  WorkspaceOrderInvalidError,
  WorkspaceSessionDeleteFailedError,
  WorkspaceSessionDeleteOriginError,
  WorkspaceSessionDeleteUnsupportedError,
  WorkspaceSessionReleaseTimeoutError,
  WorkspaceUnknownSessionError,
} from '@deepseek-ai/dsh-workspace'
import { SessionAlreadyOwnedError } from '@deepseek-ai/dsh-session-persistence'
import { errorMessage } from '@deepseek-ai/dsh-error'
import { RemoteError, remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import { environmentView, workspaceView } from './feed.ts'
import { insideInstallationDirectory } from './installation-directory.ts'
import type {
  EnvironmentResourcesCheckRequest,
  EnvironmentResourcesCheckValue,
  EnvironmentUpdateRequest,
  EnvironmentValue,
  WorkspaceArchiveSessionRequest,
  WorkspaceArchiveValue,
  WorkspaceArchiveAllSessionsRequest,
  WorkspaceArchiveAllSessionsValue,
  WorkspaceCreateRequest,
  WorkspaceCreateValue,
  WorkspaceDeleteRequest,
  WorkspaceDeleteSessionRequest,
  WorkspaceDeleteSessionValue,
  WorkspaceDeleteValue,
  WorkspaceInsertBeforeRequest,
  WorkspaceInsertSessionBeforeRequest,
  WorkspaceOrderValue,
  WorkspacePinSessionRequest,
  WorkspacePinValue,
  WorkspaceRenameRequest,
  WorkspaceUnarchiveSessionRequest,
  WorkspaceUnpinSessionRequest,
  WorkspaceValue,
} from './types.ts'

/** Implements Workspace mutations against the authoritative registry. */
export class WorkspaceCommands {
  private operationTail = Promise.resolve()

  /**
   * @param ctx - Host context containing the Workspace registry.
   * @param installationDirectory - Windows directory an application update replaces; omitted, no path needs acceptance.
   */
  constructor(private readonly ctx: Context, private readonly installationDirectory?: string) {}

  /**
   * Create or resolve one Workspace over an existing directory. A directory inside the installation directory
   * that is not yet a Workspace is refused as `workspace/installation-directory` unless the request accepts it.
   * @param request - directory path to register, and whether a location inside the installation directory is accepted.
   * @returns the Workspace and whether this call created it.
   */
  create(request: WorkspaceCreateRequest): Promise<WorkspaceCreateValue> {
    return this.enqueue(async () => {
      try {
        const existing = await this.ctx.workspaceRegistry.resolveByPath(request.path)
        if (existing !== undefined) {
          return { workspace: workspaceView(existing, this.ctx.workspaceRegistry.environments), created: false }
        }
        if (request.acceptInstallationDirectory !== true && this.installationDirectory !== undefined
          && insideInstallationDirectory(request.path, this.installationDirectory)) {
          throw new RemoteError(
            'workspace/installation-directory',
            `"${request.path}" is inside the installation directory, which an application update replaces`,
            { path: request.path },
          )
        }
        const workspace = await this.ctx.workspaceRegistry.create(request.path)
        return { workspace: workspaceView(workspace, this.ctx.workspaceRegistry.environments), created: true }
      } catch (error) {
        if (remoteErrorOf(error) !== undefined) throw error
        throw new RemoteError(
          'workspace/invalid-path',
          `cannot create a Workspace at "${request.path}": ${errorMessage(error)}`,
          { path: request.path },
          { cause: error },
        )
      }
    })
  }

  /**
   * Rename one Workspace. Other Workspaces may hold the same title; a Workspace is identified by its id.
   * @param request - Workspace identity and proposed title.
   * @returns the updated Workspace projection.
   */
  rename(request: WorkspaceRenameRequest): Promise<WorkspaceValue> {
    const title = request.title.trim()
    if (title === '') {
      return Promise.reject(new RemoteError('gateway/bad-request', 'Workspace rename requires a non-blank title', {}))
    }
    return this.enqueue(async () => {
      const workspace = this.requireWorkspace(request.workspaceId)
      if (title !== workspace.title) await workspace.setTitle(title)
      return { workspace: workspaceView(workspace, this.ctx.workspaceRegistry.environments) }
    })
  }

  /**
   * Ask the registry which of the given resources are unavailable on this Host now, and name the ones inside the
   * installation directory when one is configured. Reads the filesystem alone; no record changes.
   * @param request - resources to check.
   * @returns the unavailable ones and, with an installation directory, the ones inside it, each in the given order.
   */
  async checkResources(request: EnvironmentResourcesCheckRequest): Promise<EnvironmentResourcesCheckValue> {
    const unavailable = await this.ctx.workspaceRegistry.environments.unavailable(request.resources)
    const { installationDirectory } = this
    if (installationDirectory === undefined) return { unavailable }
    return {
      unavailable,
      insideInstallationDirectory: request.resources
        .filter(resource => insideInstallationDirectory(resource.path, installationDirectory)),
    }
  }

  /**
   * Replace the resources of one saved environment with a complete list. No
   * Session changes: one that follows the environment takes the new
   * directories when its next turn starts. A list that adds a directory inside the installation directory is
   * refused as `workspace/installation-directory` unless the request accepts it; a directory the environment
   * already holds needs no acceptance.
   * @param request - environment identity, the complete new resource list, and whether an added directory inside
   * the installation directory is accepted.
   * @returns the stored environment after the change.
   */
  async updateEnvironment(request: EnvironmentUpdateRequest): Promise<EnvironmentValue> {
    const environmentId = brandString<EnvironmentId>(request.environmentId)
    const added = this.unacceptedAddition(environmentId, request)
    if (added !== undefined) {
      throw new RemoteError(
        'workspace/installation-directory',
        `"${added.path}" is inside the installation directory, which an application update replaces`,
        { path: added.path },
      )
    }
    try {
      const environment = await this.ctx.workspaceRegistry.environments.setResources(environmentId, request.resources)
      return { environment: environmentView(environment) }
    } catch (error) {
      if (error instanceof EnvironmentUnknownError) {
        throw new RemoteError(
          'workspace/environment-not-found',
          `environment "${error.environmentId}" not found`,
          { environmentId: error.environmentId },
          { cause: error },
        )
      }
      if (error instanceof EnvironmentResourcesInvalidError) {
        throw new RemoteError(
          'workspace/environment-resources-invalid',
          error.message,
          { resources: request.resources },
          { cause: error },
        )
      }
      throw error
    }
  }

  /**
   * Delete one Workspace registration without deleting its directory or Sessions.
   * @param request - Workspace identity to remove.
   * @returns deletion confirmation.
   */
  delete(request: WorkspaceDeleteRequest): Promise<WorkspaceDeleteValue> {
    return this.enqueue(async () => {
      if (!await this.ctx.workspaceRegistry.delete(brandString<WorkspaceId>(request.workspaceId))) {
        throw workspaceNotFound(request.workspaceId)
      }
      return { deleted: true }
    })
  }

  /**
   * Move one Workspace within the durable registry order.
   * @param request - moved Workspace and optional anchor.
   * @returns the complete resulting Workspace order.
   */
  async insertBefore(request: WorkspaceInsertBeforeRequest): Promise<WorkspaceOrderValue> {
    try {
      const workspaceIds = await this.ctx.workspaceRegistry.insertBefore(
        brandString<WorkspaceId>(request.workspaceId),
        request.beforeWorkspaceId === undefined
          ? undefined
          : brandString<WorkspaceId>(request.beforeWorkspaceId),
      )
      return { workspaceIds: [...workspaceIds] }
    } catch (error) {
      if (!(error instanceof WorkspaceOrderInvalidError)) throw error
      throw workspaceNotFound(error.workspaceId)
    }
  }

  /**
   * Move one accounted Session within a Workspace's manual order.
   * @param request - Workspace, Session, and optional anchor identities.
   * @returns the updated Workspace projection.
   */
  async insertSessionBefore(request: WorkspaceInsertSessionBeforeRequest): Promise<WorkspaceValue> {
    const workspace = this.requireWorkspace(request.workspaceId)
    try {
      await workspace.insertSessionBefore(request.sessionId, request.beforeSessionId)
    } catch (error) {
      if (!(error instanceof WorkspaceMoveInvalidError)) throw error
      throw new RemoteError(
        'workspace/move-invalid',
        error.message,
        {
          workspaceId: request.workspaceId,
          sessionId: request.sessionId,
          ...request.beforeSessionId === undefined
            ? {}
            : { beforeSessionId: request.beforeSessionId },
        },
        { cause: error },
      )
    }
    return { workspace: workspaceView(workspace, this.ctx.workspaceRegistry.environments) }
  }

  /**
   * Add one known Session to the registry-global archive set. Without
   * `stopActivity` a Session with running work is refused as
   * `workspace/session-active` with the activity the registry's providers
   * reported; with it, the providers stop that work first.
   * @param request - Session identity to archive and whether to stop its work.
   * @returns the complete resulting archive set.
   */
  async archiveSession(request: WorkspaceArchiveSessionRequest): Promise<WorkspaceArchiveValue> {
    try {
      await this.ctx.workspaceRegistry.archiveSession(
        request.sessionId,
        request.stopActivity === true ? { stopActivity: true } : {},
      )
    } catch (error) {
      if (error instanceof WorkspaceUnknownSessionError) {
        throw new RemoteError('session/not-found', error.message, { sessionId: request.sessionId }, { cause: error })
      }
      if (error instanceof WorkspaceActiveSessionError) {
        throw new RemoteError(
          'workspace/session-active',
          error.message,
          { sessionId: request.sessionId, activity: error.activity },
          { cause: error },
        )
      }
      throw error
    }
    return { archivedSessionIds: [...this.ctx.workspaceRegistry.archivedSessionIds] }
  }

  /**
   * Archive every unarchived Session one Workspace accounts. When any of them
   * has running work the call is refused as `workspace/sessions-active`
   * without a write, naming every active Session.
   * @param request - Workspace identity.
   * @returns the complete resulting archive set and the Sessions this call archived.
   */
  async archiveAllSessions(
    request: WorkspaceArchiveAllSessionsRequest,
  ): Promise<WorkspaceArchiveAllSessionsValue> {
    let archived: readonly SessionId[] | undefined
    try {
      archived = await this.ctx.workspaceRegistry.archiveAllSessions(
        brandString<WorkspaceId>(request.workspaceId),
      )
    } catch (error) {
      if (!(error instanceof WorkspaceActiveSessionsError)) throw error
      throw new RemoteError(
        'workspace/sessions-active',
        error.message,
        { workspaceId: request.workspaceId, sessions: error.sessions },
        { cause: error },
      )
    }
    if (archived === undefined) throw workspaceNotFound(request.workspaceId)
    return {
      archivedSessionIds: [...this.ctx.workspaceRegistry.archivedSessionIds],
      newlyArchivedSessionIds: [...archived],
    }
  }

  /**
   * Drop one Session from the registry-global archive set. An id that is not
   * archived is not an error: the call is idempotent, so a lost race with
   * another surface resolves as a no-op.
   * @param request - Session identity to unarchive.
   * @returns the complete resulting archive set.
   */
  async unarchiveSession(request: WorkspaceUnarchiveSessionRequest): Promise<WorkspaceArchiveValue> {
    await this.ctx.workspaceRegistry.unarchiveSession(request.sessionId)
    return { archivedSessionIds: [...this.ctx.workspaceRegistry.archivedSessionIds] }
  }

  /**
   * Permanently delete one Session with its subagents and side conversations.
   * Registry refusals and failures map to stable Remote codes: an unknown
   * Session to `session/not-found`, a subagent to `gateway/bad-request`, an
   * unsupported backend to `session/delete-unsupported`, a release that did
   * not finish in time or a member another process holds to
   * `workspace/session-delete-busy`, and a failure after the stored history
   * removal started to `workspace/session-delete-failed`.
   * @param request - Session identity to delete.
   * @returns the deleted Session ids, the requested Session first.
   */
  async deleteSession(request: WorkspaceDeleteSessionRequest): Promise<WorkspaceDeleteSessionValue> {
    const { sessionId } = request
    try {
      return { deletedSessionIds: [...await this.ctx.workspaceRegistry.deleteSession(sessionId)] }
    } catch (error) {
      if (error instanceof WorkspaceUnknownSessionError) {
        throw new RemoteError('session/not-found', error.message, { sessionId }, { cause: error })
      }
      if (error instanceof WorkspaceSessionDeleteOriginError) {
        throw new RemoteError('gateway/bad-request', error.message, {}, { cause: error })
      }
      if (error instanceof WorkspaceSessionDeleteUnsupportedError) {
        throw new RemoteError('session/delete-unsupported', error.message, { sessionId }, { cause: error })
      }
      if (error instanceof WorkspaceSessionReleaseTimeoutError || error instanceof SessionAlreadyOwnedError) {
        throw new RemoteError('workspace/session-delete-busy', error.message, { sessionId }, { cause: error })
      }
      if (error instanceof WorkspaceSessionDeleteFailedError) {
        throw new RemoteError(
          'workspace/session-delete-failed',
          error.message,
          { sessionId, remainingSessionIds: error.remainingSessionIds },
          { cause: error },
        )
      }
      throw error
    }
  }

  /**
   * Add one known unarchived Session to the registry-global pin set.
   * @param request - Session identity to pin.
   * @returns the complete resulting pin set, most recently pinned first.
   */
  async pinSession(request: WorkspacePinSessionRequest): Promise<WorkspacePinValue> {
    try {
      await this.ctx.workspaceRegistry.pinSession(request.sessionId)
    } catch (error) {
      if (error instanceof WorkspaceUnknownSessionError) {
        throw new RemoteError('session/not-found', error.message, { sessionId: request.sessionId }, { cause: error })
      }
      if (error instanceof WorkspaceArchivedSessionPinError) {
        throw new RemoteError('gateway/bad-request', error.message, {}, { cause: error })
      }
      throw error
    }
    return { pinnedSessionIds: [...this.ctx.workspaceRegistry.pinnedSessionIds] }
  }

  /**
   * Drop one Session from the registry-global pin set. An id that is not
   * pinned is not an error: the call is idempotent, so a lost race with
   * another surface resolves as a no-op.
   * @param request - Session identity to unpin.
   * @returns the complete resulting pin set, most recently pinned first.
   */
  async unpinSession(request: WorkspaceUnpinSessionRequest): Promise<WorkspacePinValue> {
    await this.ctx.workspaceRegistry.unpinSession(request.sessionId)
    return { pinnedSessionIds: [...this.ctx.workspaceRegistry.pinnedSessionIds] }
  }

  /**
   * The first directory a list adds inside the installation directory without the request accepting it. A
   * directory the environment already holds is no addition, and an unknown environment is left to the write.
   */
  private unacceptedAddition(environmentId: EnvironmentId, request: EnvironmentUpdateRequest): EnvironmentResource | undefined {
    const { installationDirectory } = this
    if (installationDirectory === undefined || request.acceptInstallationDirectory === true) return undefined
    const environment = this.ctx.workspaceRegistry.environments.get(environmentId)
    if (environment === undefined) return undefined
    const held = new Set(environment.resources.map(resource => resource.path))
    return request.resources.find(resource =>
      !held.has(resource.path) && insideInstallationDirectory(resource.path, installationDirectory))
  }

  private requireWorkspace(workspaceId: WorkspaceId): Workspace {
    const workspace = this.ctx.workspaceRegistry.get(brandString<WorkspaceId>(workspaceId))
    if (workspace === undefined) throw workspaceNotFound(workspaceId)
    return workspace
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationTail.then(operation)
    this.operationTail = result.then(() => undefined, () => undefined)
    return result
  }
}

function workspaceNotFound(workspaceId: WorkspaceId): RemoteError<'workspace/not-found'> {
  return new RemoteError(
    'workspace/not-found',
    `Workspace "${workspaceId}" not found`,
    { workspaceId },
  )
}
