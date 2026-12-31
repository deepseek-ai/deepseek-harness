/**
 * Public type vocabulary of the workspace registry: the `WorkspaceId` and
 * `EnvironmentId` brands, the `Workspace` consumer interface, and the
 * environment a project owns. Types only — the `WorkspaceId` factory lives
 * in `index.ts` (this file carries no runtime code).
 * @module @deepseek-ai/dsh-workspace/src/types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertResource } from '@deepseek-ai/dsh-typert-protocol'

/**
 * Identifies one workspace record. A generated uuid, never a directory: the
 * record names no directory of its own, and a reference anchor must stay stable.
 */
export type WorkspaceId = Branded<'WorkspaceId'>

/** Identifies one environment. A generated uuid; a Session log stores it as a plain string. */
export type EnvironmentId = Branded<'EnvironmentId'>

/**
 * A directory of an environment. Every directory is on this machine, and
 * the record stores no host.
 */
export interface DirectoryResource {
  /** Discriminant of a directory among the kinds of {@link EnvironmentResource}. */
  readonly kind: 'dir'
  /** Physical absolute directory: the `fs.realpath` of the path given when the resource was added. */
  readonly path: string
}

/**
 * One resource of an environment, a union discriminated by `kind`. The only
 * kind is a directory; a further kind joins the union as a member with its
 * own `kind` and members, and stored directory records keep their meaning.
 */
export type EnvironmentResource = DirectoryResource

/**
 * One environment: an ordered list of resources. Exactly one workspace
 * names it as its default environment; the registry creates it with that
 * workspace and deletes it with that workspace. A Session that follows it
 * names it by id in its own log and reads its directories from the
 * registry. The value is an immutable snapshot; a write returns the next
 * one.
 */
export interface Environment {
  /** Stable record id (generated uuid). */
  readonly id: EnvironmentId

  /**
   * The resources, at least one. The first is the main directory, where a
   * new Session starts; a later change of the order moves no existing
   * Session. Directories may contain each other.
   */
  readonly resources: readonly [EnvironmentResource, ...EnvironmentResource[]]

  /** ISO-8601 creation instant, stamped at create and never rewritten. */
  readonly createdAt: string

  /** ISO-8601 instant of the last durable change (create counts as one). */
  readonly updatedAt: string
}

/**
 * The environments of the registry (`ctx.workspaceRegistry.environments`).
 * Reads are synchronous; a write resolves after durability and is ordered
 * with the registry's workspace writes.
 */
export interface EnvironmentStore {
  /**
   * Look up an environment by id.
   * @param id - Environment id.
   * @returns the current snapshot, or `undefined` when no record has the id.
   */
  get(id: EnvironmentId): Environment | undefined

  /**
   * Read an environment that must exist, such as the default environment of a workspace.
   * @param id - Environment id.
   * @returns the current snapshot.
   * @throws `EnvironmentUnknownError` when no record has the id.
   */
  require(id: EnvironmentId): Environment

  /**
   * Read the main directory of an environment: the directory a new Session
   * that follows it starts in. For where a workspace starts its Sessions,
   * pass its `defaultEnvironmentId`. Readers that need this directory call this
   * method and do not interpret the order of `resources` themselves.
   * @param id - Environment id.
   * @returns the physical absolute path of the main directory.
   * @throws `EnvironmentUnknownError` when no record has the id.
   */
  mainDirectory(id: EnvironmentId): string

  /**
   * Replace the resource list of an environment. The write changes no
   * Session log: one that follows the environment takes the new directories
   * when its next turn starts. A directory the record already stores keeps
   * its stored path without a filesystem check, so a list that still names a
   * deleted directory stays valid; any other directory is resolved through
   * `fs.realpath` and stored as that physical path, because the sandbox
   * refuses a write root that passes through a symlink.
   * @param id - Environment to change.
   * @param resources - The complete new list, the main directory first. The `path` of a directory may be any
   *   fully qualified spelling of it.
   * @returns the stored environment after the change.
   * @throws `EnvironmentUnknownError` when no record has the id.
   * @throws `EnvironmentResourcesInvalidError` when the list is empty, repeats a directory, or names a new entry
   *   that is not an existing directory. Nothing is written.
   */
  setResources(id: EnvironmentId, resources: readonly EnvironmentResource[]): Promise<Environment>

  /**
   * Report which of the given resources are unavailable on this Host now: a
   * directory whose path does not resolve to an existing directory, by the
   * rule {@link setResources} applies to a new entry. The check reads the
   * filesystem alone and no record, so it also answers for a list that is
   * not stored. A stored directory can be among them, because a write does
   * not check the directories a record already holds.
   * @param resources - Resources to check.
   * @returns the unavailable ones, in the given order.
   */
  unavailable(resources: readonly EnvironmentResource[]): Promise<EnvironmentResource[]>
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertResourceMap {
    /** One Workspace; the Workspace Controller registers its default `workspaceId` wire field. */
    workspace: TypertResource<WorkspaceId>
  }

  interface RemoteErrorDetailsMap {
    /** No registration carries that Workspace identity. */
    'workspace/not-found': { readonly workspaceId: WorkspaceId }
  }
}

/**
 * Activity families a `workspace/session-activity` listener may report. This
 * package declares none: each provider merges its own key from a module both
 * its Host and Client faces import, so a consumer that renders the families
 * sees exactly the keys its program compiled and falls through to a generic
 * description for any other. The shipped providers merge `turn` (the Agent
 * registry), `job` (the job registry seam), `subagent` (the Subagent
 * runtime), and `schedule` (the Schedule plugin).
 */
export interface SessionActivityKindMap {}

/** One activity family key. */
export type SessionActivityKind = keyof SessionActivityKindMap

/** One active item of a family that has per-item identity. */
export interface SessionActivityItem {
  /** Family-specific identity: a session id, a job id, or a schedule id. */
  readonly id: string
  /** Display label when the family carries one (a job's description or label, a subagent label). */
  readonly label?: string
}

/**
 * One reason a session counts as active for archive admission. Families with
 * per-item identity list their items so a caller can name what must stop.
 */
export interface SessionActivity {
  readonly kind: SessionActivityKind
  /** Active items of the family; absent for a family without per-item identity (`turn`). */
  readonly items?: readonly SessionActivityItem[]
}

/**
 * One workspace: a stable id, a display title, an ordered account of
 * Sessions, and the default environment new Sessions of the group start in. The
 * record names no directory: a Session belongs to the workspace that accounts
 * its id, whatever directory it works in. Consumers only see this interface;
 * the implementation stays private.
 */
export interface Workspace {
  /** Stable record id (generated uuid). */
  readonly id: WorkspaceId

  /**
   * Identity of the default environment: the one this workspace owns and its
   * new Sessions follow. It always names a stored environment, which
   * `environments.require` reads; `environments.mainDirectory` gives the
   * directory a new Session of this workspace starts in.
   */
  readonly defaultEnvironmentId: EnvironmentId

  /**
   * Display title. Defaults to the final path segment of the directory the workspace was created for, or a
   * filesystem root's own spelling; duplicates are allowed.
   */
  readonly title: string

  /** ISO-8601 creation instant, stamped at create and never rewritten. */
  readonly createdAt: string

  /** ISO-8601 instant of the last durable mutation (create counts as one). */
  readonly updatedAt: string

  /**
   * Accounted Sessions in manually owned order: a new Session is prepended at
   * attach, explicit reordering goes through `insertSessionBefore`, and
   * activity never reorders. The durable account is filtered synchronously:
   * an id whose Session header the registry has not indexed is never
   * returned, and a subsequent mutation prunes it. A Session's directory
   * decides nothing here.
   */
  readonly sessionIds: readonly SessionId[]

  /**
   * List the stored headers of the current members.
   * @returns a new array with one header per entry of {@link sessionIds}, in the same order.
   */
  getSessionHeaders(): readonly SessionHeader[]

  /**
   * Replace the display title durably.
   * @param title - New title; any string, duplicates across workspaces allowed.
   * @returns resolution after durability.
   */
  setTitle(title: string): Promise<void>

  /**
   * Prepend a session to this workspace's account. An already accounted id
   * resolves without writing, aside from the durable filtered-candidate prune
   * every accepted mutation performs. A new id must name a live or persisted
   * Session that no other workspace accounts; an unknown id and an id another
   * workspace accounts reject without writing. The Session's directory is not
   * compared with anything.
   * @param sessionId - The session to record.
   * @returns resolution after durability.
   */
  attachSession(sessionId: SessionId): Promise<void>

  /**
   * Move an accounted session within the manual order, DOM-insertBefore-like:
   * with an anchor the session lands before it, without one it appends to the
   * end. Only the moved id changes position. A session or anchor absent from
   * the account rejects without writing; a move to the current position
   * resolves without writing, aside from the durable filtered-candidate
   * prune every accepted mutation performs; decided on the domain write
   * chain.
   * @param sessionId - The accounted session to move.
   * @param beforeSessionId - Accounted anchor to insert before; omitted appends.
   * @returns resolution after durability.
   */
  insertSessionBefore(sessionId: SessionId, beforeSessionId?: SessionId): Promise<void>

  /**
   * Remove a session from this workspace's account. Idempotent: an id not on
   * the account resolves without writing, aside from the durable
   * filtered-candidate prune every accepted mutation performs; decided on
   * the domain write chain like attach. Never touches the session's own stored log.
   * @param sessionId - The session to remove.
   * @returns resolution after durability.
   */
  detachSession(sessionId: SessionId): Promise<void>
}
