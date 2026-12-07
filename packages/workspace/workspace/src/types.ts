/**
 * Public type vocabulary of the workspace registry: the `WorkspaceId` and
 * `EnvProfileId` brands, the `Workspace` consumer interface, and the saved
 * environment a project starts its Sessions in. Types only — the id factories
 * live in `index.ts` (this file carries no runtime code).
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

/** Identifies one saved environment. A generated uuid; a Session log stores it as a plain string. */
export type EnvProfileId = Branded<'EnvProfileId'>

/** One folder of a saved environment. An object, so that a later release can add per-folder settings. */
export interface EnvProfileFolder {
  /** Physical absolute directory: the `fs.realpath` of the path given when the folder was added. */
  readonly path: string
}

/**
 * One saved environment: a host and an ordered list of folders on it, under
 * a name. Every environment is on this machine, and the record stores no
 * host. Any project may use it as its default environment, and a Session
 * that follows it copies its folders. The value is an immutable snapshot; the
 * registry's `envProfiles` writes return the next one.
 */
export interface EnvProfile {
  /** Stable record id (generated uuid). */
  readonly id: EnvProfileId

  /** Display name; duplicates are allowed. */
  readonly name: string

  /**
   * The folders, at least one. The first is the main folder, where a new
   * Session starts; a later change of the order moves no existing Session.
   * Folders may contain each other.
   */
  readonly folders: readonly [EnvProfileFolder, ...EnvProfileFolder[]]

  /** ISO-8601 creation instant, stamped at create and never rewritten. */
  readonly createdAt: string

  /** ISO-8601 instant of the last durable change (create counts as one). */
  readonly updatedAt: string
}

/** Name and folders of a new environment. */
export interface EnvProfileCreateInput {
  /** Display name; duplicates are allowed. */
  readonly name: string
  /** Existing directories in fully qualified spellings, at least one; the first becomes the main folder. */
  readonly folders: readonly string[]
}

/** Fields of an environment to replace; an omitted field keeps its stored value. */
export interface EnvProfileChange {
  /** New display name. */
  readonly name?: string
  /**
   * The complete new folder list, at least one, the main folder first. A
   * folder the record already stores keeps its stored path without a
   * filesystem check, so a list that still names a deleted directory stays
   * valid; any other entry must be an existing directory.
   */
  readonly folders?: readonly string[]
}

/**
 * The saved environments of the registry (`ctx.workspaceRegistry.envProfiles`).
 * Reads are synchronous; every write resolves after durability and is ordered
 * with the registry's workspace writes.
 */
export interface EnvProfileStore {
  /**
   * Look up an environment by id.
   * @param id - Environment id.
   * @returns the current snapshot, or `undefined` when no record has the id.
   */
  get(id: EnvProfileId): EnvProfile | undefined

  /**
   * List every environment, oldest first; environments created in the same instant order by id.
   * @returns a fresh array of snapshots.
   */
  list(): EnvProfile[]

  /**
   * Save a new environment. Every folder is resolved through `fs.realpath`
   * and stored as that physical path; the sandbox refuses a write root that
   * passes through a symlink.
   * @param input - Name and folders.
   * @returns the stored environment.
   * @throws `EnvProfileFoldersInvalidError` when no folder is given, two entries resolve to one directory, or an
   *   entry is not an existing directory. Nothing is written.
   */
  create(input: EnvProfileCreateInput): Promise<EnvProfile>

  /**
   * Replace the name, the folder list, or both. The write changes no
   * Session: one that follows the environment copies the new folders when
   * its next turn starts.
   * @param id - Environment to change.
   * @param change - The fields to replace.
   * @returns the stored environment after the change.
   * @throws `EnvProfileUnknownError` when no record has the id.
   * @throws `EnvProfileFoldersInvalidError` when the new list is empty, repeats a directory, or names a new
   *   entry that is not an existing directory. Nothing is written.
   */
  update(id: EnvProfileId, change: EnvProfileChange): Promise<EnvProfile>

  /**
   * Delete one environment. A Session that followed it keeps the folders its
   * log records and stops copying changes; no directory is touched.
   * @param id - Environment to delete.
   * @returns `true` when a record was deleted, `false` when the id was unknown.
   * @throws `EnvProfileInUseError` when a workspace uses it as its default environment. Nothing is written.
   */
  delete(id: EnvProfileId): Promise<boolean>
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
  /** Display label when the family carries one (a job label, a subagent label). */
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
 * Sessions, and the saved environment new Sessions of the group start in. The
 * record names no directory: a Session belongs to the workspace that accounts
 * its id, whatever directory it works in. Consumers only see this interface;
 * the implementation stays private.
 */
export interface Workspace {
  /** Stable record id (generated uuid). */
  readonly id: WorkspaceId

  /** Identity of the default environment. It always names a stored environment: the registry refuses to delete one a workspace names. */
  readonly defaultEnvId: EnvProfileId

  /** Current snapshot of the default environment; its first folder is the directory a new Session of this workspace starts in. */
  readonly defaultEnv: EnvProfile

  /**
   * Display title. Defaults to the final path segment of the folder the workspace was created for, or a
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
   * Replace the default environment durably. Sessions already created keep
   * the environment they follow; only Sessions created afterwards start in
   * the new one.
   * @param envProfileId - A stored environment; an unknown id rejects without writing.
   * @returns resolution after durability.
   */
  setDefaultEnv(envProfileId: EnvProfileId): Promise<void>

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
