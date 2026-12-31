/**
 * Browser-safe request, result, and state-stream vocabulary for the Workspace
 * and directory-picking Remote namespaces this package owns. The picking seam
 * declares its own listing types, so they are re-exported here rather than
 * restated: a browser consumer reads the very declaration the backend answers.
 */

import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { EnvironmentId, EnvironmentResource, SessionActivity, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'

export type { DirectoryResource, EnvironmentId, EnvironmentResource, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
export type {
  SessionActivity, SessionActivityItem, SessionActivityKind, SessionActivityKindMap,
} from '@deepseek-ai/dsh-workspace/types'
export type { DirectoryEntry, DirectoryListing } from '@deepseek-ai/dsh-host-directory-picker/types'

/** One saved environment projected for browser consumers. */
export interface EnvironmentView {
  readonly environmentId: EnvironmentId
  /** The resources as the registry stores them, at least one; the first is the main directory, where a new Session starts. */
  readonly resources: readonly EnvironmentResource[]
  /** ISO-8601 creation instant. */
  readonly createdAt: string
  /** ISO-8601 last-mutation instant. */
  readonly updatedAt: string
}

/** One durable Workspace projected for browser consumers. */
export interface WorkspaceView {
  readonly workspaceId: WorkspaceId
  /** The saved environment the Workspace owns; new Sessions of the Workspace start in its main directory. */
  readonly defaultEnvironmentId: EnvironmentId
  /**
   * Main folder of the Workspace's default environment: the physical host directory its new Sessions start in.
   * It changes when the environment's resources change, and several Workspaces can have the same one;
   * `workspaceId` is what identifies a Workspace.
   */
  readonly path: string
  /** User-visible title. */
  readonly title: string
  /** Sessions accounted to this Workspace in manual order. */
  readonly sessionIds: readonly SessionId[]
  /** ISO-8601 creation instant. */
  readonly createdAt: string
  /** ISO-8601 instant of the last change to the Workspace record or to its default environment, whichever is later. */
  readonly updatedAt: string
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The requested directory cannot back a Workspace. */
    'workspace/invalid-path': { readonly path: string }
    /**
     * The directory at `path` is the Host's configured installation directory or below it, where an application
     * update replaces every file, so `create` created no Workspace or `updateEnvironment` stored no list. The same
     * request with `acceptInstallationDirectory` set is carried out.
     */
    'workspace/installation-directory': { readonly path: string }
    /**
     * The Session still has running work — its own turn, a subagent, a
     * background job, or an active schedule — so archiving was refused
     * without a write; `activity` names what must stop first.
     */
    'workspace/session-active': {
      readonly sessionId: SessionId
      readonly activity: readonly SessionActivity[]
    }
    /**
     * At least one of the Workspace's unarchived Sessions still has running
     * work, so archiving its Sessions was refused without a write; `sessions`
     * names every active Session and what must stop first.
     */
    'workspace/sessions-active': {
      readonly workspaceId: WorkspaceId
      readonly sessions: readonly {
        readonly sessionId: SessionId
        readonly activity: readonly SessionActivity[]
      }[]
    }
    /** The Host's session persistence backend cannot delete Sessions; nothing changed. */
    'session/delete-unsupported': { readonly sessionId: SessionId }
    /**
     * Work in this Host did not release a member in time, or another process
     * holds one; nothing was removed, and the request can be retried once the
     * holder lets go.
     */
    'workspace/session-delete-busy': { readonly sessionId: SessionId }
    /**
     * The deletion failed after removing stored history started: Sessions in
     * `remainingSessionIds` still exist and keep their archive and pin state.
     * Work the deletion stopped stays stopped.
     */
    'workspace/session-delete-failed': {
      readonly sessionId: SessionId
      readonly remainingSessionIds: readonly SessionId[]
    }
    /** The Session or its anchor is not in the Workspace's manual order. */
    'workspace/move-invalid': {
      readonly workspaceId: WorkspaceId
      readonly sessionId: SessionId
      readonly beforeSessionId?: SessionId
    }
    /** No saved environment has that identity. */
    'workspace/environment-not-found': { readonly environmentId: EnvironmentId }
    /** The resource list is empty, repeats a directory, or names a new entry that is not an existing directory. */
    'workspace/environment-resources-invalid': { readonly resources: readonly EnvironmentResource[] }
    /** The verb needs an interaction the composed backend does not serve. */
    'directory-picker/unavailable': { readonly capability: string }
    /** The target is not fully qualified, or the backend cannot list it. */
    'directory-picker/unreadable': { readonly path: string }
    /** A child of that name is already there. */
    'directory-picker/exists': { readonly path: string }
    /** The parent is not fully qualified, the name is not one segment, or creation failed. */
    'directory-picker/create-failed': { readonly path: string }
  }
}

/** Existing directory requested for Workspace adoption. */
export interface WorkspaceCreateRequest {
  readonly path: string
  /**
   * Create the Workspace although its directory is inside the Host's configured installation directory, instead of
   * refusing the request as `workspace/installation-directory`.
   */
  readonly acceptInstallationDirectory?: boolean
}

/** Created or previously registered Workspace. */
export interface WorkspaceCreateValue {
  readonly workspace: WorkspaceView
  readonly created: boolean
}

/** Workspace title mutation. */
export interface WorkspaceRenameRequest {
  readonly workspaceId: WorkspaceId
  readonly title: string
}

/** Workspace mutation returning the complete changed row. */
export interface WorkspaceValue {
  readonly workspace: WorkspaceView
}

/** Replacement resource list of one saved environment. */
export interface EnvironmentUpdateRequest {
  readonly environmentId: EnvironmentId
  /**
   * The complete new list of resources, at least one, the main directory first. A directory's `path` is any
   * fully qualified spelling of it; the stored record holds the physical path.
   */
  readonly resources: readonly EnvironmentResource[]
  /**
   * Store the list although it adds a directory inside the Host's configured installation directory, instead of
   * refusing the request as `workspace/installation-directory`.
   */
  readonly acceptInstallationDirectory?: boolean
}

/** Environment mutation returning the complete changed record. */
export interface EnvironmentValue {
  readonly environment: EnvironmentView
}

/** Resources whose availability on the Host is asked for; the list need not be stored in any environment. */
export interface EnvironmentResourcesCheckRequest {
  readonly resources: readonly EnvironmentResource[]
}

/** Answer of one availability check. */
export interface EnvironmentResourcesCheckValue {
  /** The checked resources that are unavailable now, in the order they were given. */
  readonly unavailable: readonly EnvironmentResource[]
  /**
   * The checked directories that are the Host's configured installation directory or below it, in the order they
   * were given; omitted while the Host has no installation directory configured.
   */
  readonly insideInstallationDirectory?: readonly EnvironmentResource[]
}

/** Workspace registration deletion. */
export interface WorkspaceDeleteRequest {
  readonly workspaceId: WorkspaceId
}

/** Receipt after one Workspace registration is deleted. */
export interface WorkspaceDeleteValue {
  readonly deleted: true
}

/** DOM-insertBefore-like Workspace order mutation. */
export interface WorkspaceInsertBeforeRequest {
  readonly workspaceId: WorkspaceId
  readonly beforeWorkspaceId?: WorkspaceId
}

/** Complete Workspace registry order after a mutation. */
export interface WorkspaceOrderValue {
  readonly workspaceIds: readonly WorkspaceId[]
}

/** DOM-insertBefore-like Session membership order mutation. */
export interface WorkspaceInsertSessionBeforeRequest {
  readonly workspaceId: WorkspaceId
  readonly sessionId: SessionId
  readonly beforeSessionId?: SessionId
}

/** Session requested for archival from Workspace grouping surfaces. */
export interface WorkspaceArchiveSessionRequest {
  readonly sessionId: SessionId
  /**
   * Stop the Session's running work — its turn, subagent descendants, owned
   * background jobs, and active schedules — instead of refusing the archive
   * as `workspace/session-active`. The stops are requested before the
   * archive write and are not awaited; the response arrives once the archive
   * set is durable.
   */
  readonly stopActivity?: boolean
}

/** Session requested for restoration from the archived Session list. */
export interface WorkspaceUnarchiveSessionRequest {
  readonly sessionId: SessionId
}

/** Complete archived Session set after a mutation. */
export interface WorkspaceArchiveValue {
  readonly archivedSessionIds: readonly SessionId[]
}

/** Workspace whose unarchived Sessions are requested for archival. */
export interface WorkspaceArchiveAllSessionsRequest {
  readonly workspaceId: WorkspaceId
}

/** Archive result for one Workspace's Sessions. */
export interface WorkspaceArchiveAllSessionsValue extends WorkspaceArchiveValue {
  /** Sessions this call archived, in Workspace order; empty when every member was already archived. */
  readonly newlyArchivedSessionIds: readonly SessionId[]
}

/** Session requested for permanent deletion together with its subagents and side conversations. */
export interface WorkspaceDeleteSessionRequest {
  readonly sessionId: SessionId
}

/** Sessions a completed permanent deletion removed. */
export interface WorkspaceDeleteSessionValue {
  /** The requested Session first, then its subagent and side-conversation descendants. */
  readonly deletedSessionIds: readonly SessionId[]
}

/** Session requested for pinning ahead of unpinned Sessions on grouping surfaces. */
export interface WorkspacePinSessionRequest {
  readonly sessionId: SessionId
}

/** Session requested for removal from the pin set. */
export interface WorkspaceUnpinSessionRequest {
  readonly sessionId: SessionId
}

/** Complete pinned Session set after a mutation, most recently pinned first. */
export interface WorkspacePinValue {
  readonly pinnedSessionIds: readonly SessionId[]
}

/** Complete reconnect baseline for Workspace browser state. */
export interface WorkspaceBaseline {
  readonly items: readonly WorkspaceView[]
  /** The default environment of each Workspace in `items`, in the same order. */
  readonly environments: readonly EnvironmentView[]
  readonly archivedSessionIds: readonly SessionId[]
  /** Registry-global pin set, most recently pinned first. */
  readonly pinnedSessionIds: readonly SessionId[]
  /** Workspace operations the Host supports. */
  readonly capabilities: WorkspaceCapabilities
}

/** Workspace operations whose support depends on the Host composition. */
export interface WorkspaceCapabilities {
  /** Whether `deleteSession` can delete Sessions with the composed session persistence backend. */
  readonly sessionDelete: boolean
}

/**
 * One ordered Workspace change after a generation's baseline. `replace`
 * carries the complete state that supersedes everything delivered before it
 * in the generation; it is a change, not a new generation's opening frame.
 */
export type WorkspaceFollowIncrement =
  | { readonly type: 'replace'; readonly value: WorkspaceBaseline }
  | { readonly type: 'upsert'; readonly workspace: WorkspaceView }
  | { readonly type: 'remove'; readonly workspaceId: WorkspaceId }
  | { readonly type: 'order'; readonly workspaceIds: readonly WorkspaceId[] }
  | { readonly type: 'archived'; readonly archivedSessionIds: readonly SessionId[] }
  | { readonly type: 'pinned'; readonly pinnedSessionIds: readonly SessionId[] }
  | { readonly type: 'environment'; readonly environment: EnvironmentView }
  | { readonly type: 'environmentRemoved'; readonly environmentId: EnvironmentId }

/** Workspace state stream; every generation starts with exactly one baseline. */
export type WorkspaceFollowFrame =
  | { readonly type: 'baseline'; readonly value: WorkspaceBaseline }
  | WorkspaceFollowIncrement
