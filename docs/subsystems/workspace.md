# Workspaces

English | [中文](workspace.zh.md)

A workspace is a persistent group of sessions: a stable id, a display title, the ordered account of sessions that belong to it, and the saved environment its new sessions start in. A saved environment is an ordered list of resources, each a directory on this machine; every workspace owns exactly one, which its record names as the default environment, and the record itself names no directory. The subsystem is one package ([dsh-workspace](../../packages/workspace/workspace), `ctx.workspaceRegistry`) — an optional host-side capability, not part of the agent-loop spine, and adds no model-visible surface of its own (no tools, no prompt text, no session events); the optional [listing tools](../../packages/session-query/tool-session-list) expose Workspace IDs, titles, and main directories to models that are granted them. It stores its records through the [storage domain form](storage.md) and lists only accounted sessions that exist, so `storageDomain` and `sessionPersistence` are mandatory startup dependencies: an unavailable persistence peer leaves the plugin pending rather than being mistaken for an empty history. Design records: [domain KV storage Agent Note](../../.agents/notes/implemented/architecture/2026-07-24-domain-kv-storage-and-workspace.md); environments and membership by id: [Session environment decision](../../.agents/notes/implemented/architecture/2026-12-07-session-environment-profiles.md); bootstrap and GUI ordering: [Workspace UI product-flow Agent Note](../../.agents/notes/archived/feature/2026-07-25-workspace-ui-product-flow.md).

Source: [`packages/workspace/workspace/src/types.ts`](../../packages/workspace/workspace/src/types.ts)

## Identity

```ts type-equiv
/**
 * Identifies one workspace record. A generated uuid, never a directory: the
 * record names no directory of its own, and a reference anchor must stay stable.
 */
type WorkspaceId = Branded<'WorkspaceId'>
```

`WorkspaceId` is a [branded id](core.md#branded-ids). A workspace has no path identity: several workspaces may start their sessions in the same directory. `realpathNormalize` (`fs.realpath`; trailing slashes, `..`, and symlinks resolved) is the one canon for every resource path an environment stores and for every path lookup.

## Saved environments

A saved environment is the record of where the sessions of one workspace work: an ordered list of resources under an id of its own, the first resource being the main directory, where a new session of the workspace starts. A resource is a directory on a host; every resource is on this machine, and the record stores no host. Each workspace owns exactly one environment, its default environment, which the workspace names in `defaultEnvironmentId`. The registry's code keeps this ownership one-to-one, without a shared key: it creates a new environment with every workspace and deletes it with the workspace, and it has no operation that shares an environment, points a workspace at another one, or creates, deletes, or lists environments on their own. A session that follows an environment names it by id in its own log; the directories stay in this record.

```ts type-equiv
/** Identifies one environment. A generated uuid; a Session log stores it as a plain string. */
type EnvironmentId = Branded<'EnvironmentId'>
```

```ts type-equiv
/**
 * A directory of an environment. Every directory is on this machine, and
 * the record stores no host.
 */
interface DirectoryResource {
  /** Discriminant of a directory among the kinds of {@link EnvironmentResource}. */
  readonly kind: 'dir'
  /** Physical absolute directory: the `fs.realpath` of the path given when the resource was added. */
  readonly path: string
}
```

```ts type-equiv
/**
 * One resource of an environment, a union discriminated by `kind`. The only
 * kind is a directory; a further kind joins the union as a member with its
 * own `kind` and members, and stored directory records keep their meaning.
 */
type EnvironmentResource = DirectoryResource
```

```ts type-equiv
/**
 * One environment: an ordered list of resources. Exactly one workspace
 * names it as its default environment; the registry creates it with that
 * workspace and deletes it with that workspace. A Session that follows it
 * names it by id in its own log and reads its directories from the
 * registry. The value is an immutable snapshot; a write returns the next
 * one.
 */
interface Environment {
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
```

`ctx.workspaceRegistry.environments` is the store: `get` and `require` read an environment by id, `mainDirectory` reads the directory its Sessions start in, `setResources` replaces its resources, and no operation creates, deletes, or lists environments. Its write runs in the registry's operation queue, so its checks and its write cannot interleave with the creation or deletion of a workspace.

```ts type-equiv
/**
 * The environments of the registry (`ctx.workspaceRegistry.environments`).
 * Reads are synchronous; a write resolves after durability and is ordered
 * with the registry's workspace writes.
 */
interface EnvironmentStore {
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
```

Resources are stored as physical paths because the sandbox refuses a write root reached through a symlink. For an id that has no record, `get` returns `undefined`, `require` and `mainDirectory` throw `EnvironmentUnknownError` (code `ENVIRONMENT_UNKNOWN`), and `setResources` rejects with the same error. `setResources` rejects an empty list, a repeated directory, or a new entry that is not an existing directory with `EnvironmentResourcesInvalidError` (code `ENVIRONMENT_RESOURCES_INVALID`); a rejected call writes nothing. A changed environment writes no session: the [session environment plugin](../../packages/session/session-environment/README.md) lists the environment's directories for each following session when its next turn starts, and leaves out a directory that no longer exists when it grants the session its directories.

## The workspace entity

Consumers see only the `Workspace` interface; the implementation stays package-private.

```ts type-equiv
/**
 * One workspace: a stable id, a display title, an ordered account of
 * Sessions, and the default environment new Sessions of the group start in. The
 * record names no directory: a Session belongs to the workspace that accounts
 * its id, whatever directory it works in. Consumers only see this interface;
 * the implementation stays private.
 */
interface Workspace {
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
```

Ownership truth is the record's ordered `sessionIds`, never derived from a session's directory. `attachSession` accepts any stored or live session, rejects an unknown id, and rejects an id another workspace accounts with `WorkspaceSessionOwnedError`; `sessionIds` lists the accounted ids whose header the registry has indexed. Failed writes reject (`insertSessionBefore` account errors as `WorkspaceMoveInvalidError`, storage failures as plain errors); every accepted mutation stamps `updatedAt` and durably prunes accounted ids that have no indexed header. `defaultEnvironmentId` always names a stored environment, which `ctx.workspaceRegistry.environments.require(workspace.defaultEnvironmentId)` reads and whose first resource is the workspace's main directory: the registry stores a workspace's environment before the workspace record, deletes the environment after it, and fails startup on a workspace that names a missing environment or an environment another workspace names.

## The registry: `ctx.workspaceRegistry`

`WorkspaceRegistry` ([signatures](#ctxworkspaceregistry--workspaceregistry)) owns registration and resolution. `create(path, title?)` requires a fully qualified path, canonicalizes it, rejects a nonexistent path (the original `ENOENT`) or a non-directory, and returns unchanged the first workspace in registry order whose default environment has that directory as its main directory. Otherwise it stores a new environment under a generated id, whose only resource is the directory, and creates a record that names it in `defaultEnvironmentId`, with `title ?? defaultWorkspaceTitle(path)`, prepended to the durable registry order (workspaces may share a display title, and a path with no final segment uses its root spelling). Two workspaces can have the same main directory, because `environments.setResources` accepts any existing directory as the first resource. `get(id)`, the ordered `list()`, and `resolveBySession(sessionId)` are synchronous cache reads; `resolveByPath(path)` applies the same fully qualified realpath canon without creating and returns the first workspace in registry order whose default environment has the directory as its main directory; `findByMainDirectory(path)` returns every such workspace, in registry order. `delete(id)` removes the registration, order entry, session account, and the workspace's default environment — the directories, user files, live sessions, and persisted logs are never touched, so those sessions become Ungrouped ([reference](../../packages/workspace/workspace/README.md)), and a session that followed the environment keeps its own directory and the record in its log, and has no other directory from then on; unknown ids return `false`. Create and delete persist a pending-mutation marker before their writes can diverge: a creation then writes the environment record, the workspace record, and the registry order, and a failed write rolls both records back; a deletion removes the workspace record, then its environment. Startup resolves exactly the marked mutation — by deleting the workspace record of the marked id and then every environment record that no workspace record names, which completes an interrupted delete and rolls back an interrupted create (the registration is re-creatable, so rollback is the safe direction) — and an unmarked order/table mismatch fails loud as corruption, as do a workspace that names a missing environment and an environment that two workspaces name.

Sessions get their cwd at create time from whoever creates them, not from this registry — the API gateway resolves a new session's cwd from the main directory of the chosen workspace's default environment (falling back to an explicit or default cwd), creates the session so the cwd lands in its immutable [`SessionHeader`](persistence.md#sessionheader--metadata-beside-the-log), then calls `attachSession`, which accounts the id without comparing directories. Which environment a session follows afterwards is recorded in its own log by the [session environment plugin](../../packages/session/session-environment/README.md), at the first step of the session's next turn. On start, the registry first rewrites every record of domain version 2, which owned one directory, into a new environment with one resource plus a workspace record that names it in `defaultEnvironmentId` in place of the directory; the first write stamps the domain as version 3, and a rewrite that stopped between the two writes repeats both at the next start. The registry then deletes every environment record that no workspace record names; only a creation, a deletion, the version 2 rewrite, or the history bootstrap that stopped halfway leaves one. On the first successful start, the registry bootstraps history from persisted headers alone (`id`, `cwd`, `createdAt` — never event bodies), grouping sessions whose cwd resolves to a directory into one workspace per directory, newest first, each new workspace with a new environment whose only resource is that directory; the initialized marker is written last so an interrupted bootstrap resumes safely. The bootstrap is one-time and the only place the registry resolves a session directory: cwd-less legacy sessions stay Ungrouped, and sessions created afterwards join a workspace only through `attachSession`.

## Default Workspace initialization

The controller's `initializeDefault` takes no request: it owns the fixed `default-workspace` directory name, resolves the Documents location, and asks the registry to initialize once. The registry accepts a directory resolver, derives the initial title from the requested directory's final segment rather than the canonical one, and commits the registration with its durable identity. No language reaches the Host — browser consumers label a Workspace still carrying that automatic title through the controller's `workspaceDisplayTitle`, so only the on-screen name follows the reader's language. [First-use behavior and configuration](../../packages/api/workspace-controller/README.md#first-use-workspace) describe reuse and failure handling.

## Environments over Remote

The controller's [transport types](../../packages/api/workspace-controller/src/types.ts) project environments for Clients as a collection of their own. `WorkspaceView.defaultEnvironmentId` names the environment the workspace owns, beside `path`, which is that environment's main directory. `EnvironmentView` carries `environmentId`, `resources`, `createdAt`, and `updatedAt`; each resource is the `EnvironmentResource` the registry stores, with its `kind` and physical `path`, and the first is the main directory. `WorkspaceBaseline.environments` lists the default environment of each workspace in `items`, in the same order. The follow stream has two environment increments: `environment` carries one `EnvironmentView`, and `environmentRemoved` carries the `environmentId` of a deleted environment.

A caller of `follow` receives the default environments of the workspaces delivered to it: its baseline and `replace` values keep those, and an `environment` frame passes only for one of them. The owner is delivered every workspace, and so every environment. The environment of a workspace that a stream generation delivers for the first time precedes that workspace's `upsert`. An `environmentRemoved` frame carries the id alone and reaches every caller.

`updateEnvironment` is the one Remote write of an environment. `EnvironmentUpdateRequest` (`environmentId`, `resources`) replaces the resources through `environments.setResources` and returns `EnvironmentValue`; a write carries `EnvironmentResource` values too, so it names each resource's `kind`. The controller maps `EnvironmentUnknownError` to `workspace/environment-not-found` and `EnvironmentResourcesInvalidError` to `workspace/environment-resources-invalid`, whose details repeat the requested `resources`. The request names no workspace, so the Host decides access on the `global` resource. On the Client, `ctx.workspaces.environments` is an observable of the delivered environments, separate from `WorkspaceSnapshot` and joined to a workspace row by `defaultEnvironmentId`, and `ctx.workspaces.updateEnvironment(environmentId, resources)` performs the write and rejects with `WorkspaceCommandError`, which carries the Host's failure. `checkResources` answers which resources of a list `environments.unavailable` reports now: `EnvironmentResourcesCheckRequest` (`resources`) returns `EnvironmentResourcesCheckValue` (`unavailable`) for any list, stored or not, and the Host decides it on the `global` resource too. With an `installationDirectory` configured, `updateEnvironment` refuses a list that adds a directory inside it as `workspace/installation-directory` until the request sets `acceptInstallationDirectory`, and `checkResources` also returns the checked directories inside it as `insideInstallationDirectory`. `ctx.workspaces.checkResources(resources)` records the answer for each checked path in the observable `ctx.workspaces.unavailableDirectories`. The [controller package](../../packages/api/workspace-controller/README.md#environments) documents the frame order and the Client model's merge rules.

## Session pinning

The controller's [transport types](../../packages/api/workspace-controller/src/types.ts) define `WorkspacePinSessionRequest` and `WorkspaceUnpinSessionRequest`, each carrying one `sessionId`. Both operations return `WorkspacePinValue`: the complete `pinnedSessionIds` array of Session ids, most recently pinned first. Pinning requires a known, unarchived Session; unpinning an id that is not pinned succeeds without changing the set. Archiving removes the Session's pin in the same durable write, and unarchiving does not restore it.

## Archive admission

Archiving is a registry-global durable set, and the registry refuses to hide running work behind it. The rule is a capability seam over two Host events the package declares and dispatches ([events](#workspace-events)): `workspace/session-activity` (waterfall) asks the composed providers what still runs for a Session, and `workspace/session-stop` (parallel) asks them to stop that work and release what they hold for the Session. Each provider registers on the root like any listener, so the package knows no agent, job, or schedule vocabulary; the families are keys of a merge-extensible map.

```ts type-equiv
/**
 * Activity families a `workspace/session-activity` listener may report. This
 * package declares none: each provider merges its own key from a module both
 * its Host and Client faces import, so a consumer that renders the families
 * sees exactly the keys its program compiled and falls through to a generic
 * description for any other. The shipped providers merge `turn` (the Agent
 * registry), `job` (the job registry seam), `subagent` (the Subagent
 * runtime), and `schedule` (the Schedule plugin).
 */
interface SessionActivityKindMap {}
```

`SessionActivityKind` is `keyof SessionActivityKindMap`, so a program that compiled no provider sees no key at all. The shipped keys live in client-importable type modules: `turn` in the Agent registry's `types.ts`, `job` in the job registry seam's `view.ts`, `subagent` in the Subagent runtime's `control-types.ts`, `schedule` in the Schedule plugin's `types.ts`; a consumer that renders the families imports those modules for its cases and keeps a generic line for any other key. A provider answers the waterfall by prepending its `SessionActivity` entries to the result of `next()`; the registry's innermost callback returns an empty list, so a composition without providers archives freely.

```ts type-equiv
/**
 * One reason a session counts as active for archive admission. Families with
 * per-item identity list their items so a caller can name what must stop.
 */
interface SessionActivity {
  readonly kind: SessionActivityKind
  /** Active items of the family; absent for a family without per-item identity (`turn`). */
  readonly items?: readonly SessionActivityItem[]
}
```

`SessionActivityItem` carries the family-specific `id` (a session, job, or schedule id) and an optional display `label`. `archiveSession(sessionId)` asks the waterfall once, after the existence check, and rejects a non-empty answer with `WorkspaceActiveSessionError` (`sessionId`, `activity`) without writing; the controller maps it to the `workspace/session-active` error, whose details carry the same two fields. `archiveSession(sessionId, { stopActivity: true })` — the `ArchiveSessionOptions` field the transport request exposes as `stopActivity` — skips the check, writes the archive, then dispatches `workspace/session-stop`; a rejecting provider is logged and the archive stays, and the stopped work is never awaited to settlement. An already archived id neither asks nor stops. The shipped providers, what they stop, and the `agent/pre-step` gate that keeps an archived Session from running a model step are documented with the [registry package](../../packages/workspace/workspace/README.md#api-behavior).

`archiveAllSessions(workspaceId)` archives every unarchived Session a Workspace accounts in one durable write and drops their pins; the Workspace, its accounting slots, and already archived members stay unchanged, so each Session can be restored individually. It asks the waterfall once per candidate and, when any candidate is active, rejects with `WorkspaceActiveSessionsError` (`workspaceId`, `sessions`, each entry carrying `sessionId` and `activity`) without writing; the controller maps it to `workspace/sessions-active`. It never stops work. It resolves the newly archived ids in Workspace order, an empty list when none remained, or `undefined` for an unknown Workspace, which the controller reports as `workspace/not-found`. Deleting the Workspace afterwards leaves the archive set unchanged, so those Sessions stay hidden from the default list under Ungrouped.

<a id="session-deletion"></a>
## Session deletion

`deleteSession(sessionId)` permanently deletes a Session together with its subagent and side-conversation descendants and resolves the deleted ids, root first. The [deletion set](session.md#session-deletion-set) is computed once from the stored and live headers. Deletions run one at a time on a chain of their own; only the final registry update enters the registry write queue, so archive and pin calls for other Sessions do not wait for a deletion. The registry writes no state while a deletion runs, so admission gates do not block its members.

1. **Checks.** The root must be known (`WorkspaceUnknownSessionError`) and must not be a subagent whose creator still exists (`WorkspaceSessionDeleteOriginError`); session persistence must report `capabilities().delete` (`WorkspaceSessionDeleteUnsupportedError`). Nothing is written.
2. **Stop.** `workspace/session-stop` (parallel), the archive stop event, is dispatched once with every member. Each provider stops the members' work, including the Subagent runtime, which disposes the members' subagent activations, and each holder of a live Agent in the set disposes it, which stops the turn, cancels owned background work, and closes the write handle. An owner that needs its data or the Session logs to clean up records them now. The registry waits up to `deleteReleaseTimeoutMs` (default 3000); a timeout fails the deletion with `WorkspaceSessionReleaseTimeoutError` without changing registry state, while the listeners continue in the background.
3. **Reservation.** The registry takes a [deletion reservation](persistence.md#session-deletion) for every member and holds it until removal ends. A member that another process still owns, including one this process failed to release or resumed after its release, throws `SessionAlreadyOwnedError`; any reservation already taken is released and the deletion fails without writing registry state.
4. **Removal.** Each reservation deletes its stored history, descendants first, so a failed child leaves the root as the retry entry.
5. **Registry update.** Inside the registry queue, after success or a removal failure: members that no longer exist leave the header index, every Workspace account, and the archive and pin sets; members that still exist keep their registry state. When some member survives, the call rejects with `WorkspaceSessionDeleteFailedError`, whose `remainingSessionIds` lists the survivors.
6. **Announcement.** After the registry update, `workspace/session-deleted` (parallel) is dispatched once with the members that are gone, and is not awaited. Owners remove their data for those members; the registry logs listener failures. A deletion that removes no member, including one refused in step 2 or 3, dispatches no announcement; a retry that removes the survivors announces them then.

Listener failures in step 2 are logged and do not fail the deletion; a holder that did not release makes step 3 fail instead. Deletion dispatches no `workspace/session-archived` and asks no `workspace/session-activity` provider: the stop event stops the work. A deletion interrupted by a process exit is not recovered and dispatches no announcement, so owner clean-up for it does not run; Workspace accounts of removed Sessions are then filtered on read. Released Agents and cancelled work are not undone when a deletion fails. The [permanent Session deletion Agent Note](../../.agents/notes/implemented/feature/2026-12-03-permanent-session-deletion.md) records the rejected alternatives.

## Consumers

[`dsh-workspace-controller`](../../packages/api/workspace-controller) serves workspace CRUD and the environment resource write to GUI clients over `ctx.workspaceRegistry`, and [`dsh-session-controller`](../../packages/api/session-controller) performs the create-session-then-attach flow above. [dsh-agent-instructions](../../packages/context/agent-instructions) is **not** a consumer despite the name: it discovers AGENTS.md-style instruction files under an agent's own cwd and never touches `ctx.workspaceRegistry` — the shared word refers to the user's working directory, not to this registry's entities.

## Desktop file actions

A Session-aware Client resolves relative paths against its current working directory before sending the Host path to `desktopFiles`. The service verifies the path mapping before opening the file, revealing it in the file manager, or querying its registered applications. See the [workspace files service](../../packages/api/workspace-files/README.md).

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxdesktopfiles--desktopfiles"></a>

### `ctx.desktopFiles` — `DesktopFiles`

Verified open, reveal, and file-association queries on the Host desktop.

```ts cordis-catalog
/**
 * Report whether this deployment can hand a Host path to a native desktop.
 * @returns true when the matching open operation is available.
 */
@Remote canOpen(): boolean

/**
 * Describe the serving desktop for authenticated file-action routes.
 * @returns Host name, configured availability, and platform-specific file-manager behavior.
 */
hostDesktop(): { name: string; available: boolean; fileManager: 'finder' | 'explorer' | 'directory' | null }

/**
 * Verify one path through the composed filesystem and open it on the Host desktop.
 * @param request - Host path, already resolved by a Session-aware caller, and the requested action.
 * @param signal - caller lifetime; abort terminates the native command.
 * @returns confirmation after the native opener accepts the path.
 * @throws RemoteError when the request is invalid, has no verified Host mapping, is cancelled, or the opener fails.
 */
@Remote async open( request: DesktopFileOpenRequest, signal: AbortSignal, ): Promise<DesktopFileOpenValue>

/**
 * Query current file handlers on the serving desktop.
 * @param request - file path in Host filesystem syntax.
 * @param signal - caller lifetime, propagated to filesystem and desktop queries.
 * @returns OS application names, icons, and default selection; empty when desktop opening is unavailable.
 * @throws RemoteError when the path is invalid, the query is cancelled, or native discovery fails.
 */
@Remote async applications( request: { readonly path: string }, signal: AbortSignal, ): Promise<readonly NativeFileApplication[]>
```

Source: [`packages/api/workspace-files/src/desktop-files.ts`](../../packages/api/workspace-files/src/desktop-files.ts)

<a id="ctxdirectorypicker--directorypicker-abstract-seam"></a>

### `ctx.directoryPicker` — `DirectoryPicker` (abstract seam)

Abstract directory-picking service. Subclass, implement `capability()`, and load the subclass as a plugin — it registers as `ctx.directoryPicker` (one implementation per context; loading a second throws, cordis' standard duplicate-service behavior). The capability object must be stable for the service lifetime: consumers may capture it across calls.

```ts cordis-catalog
/**
 * The backend's interaction capability.
 * @returns the discriminated capability consumers switch on.
 */
abstract capability(): DirectoryPickerCapability
```

Source: [`packages/host/directory-picker/src/index.ts`](../../packages/host/directory-picker/src/index.ts)

<a id="ctxdirectorypickercontroller--directorypickercontroller"></a>

### `ctx.directoryPickerController` — `DirectoryPickerController`

Host service backing the generated `ctx.remote.directoryPicker` namespace. The seam it exports is abstract and therefore never a Loader entry of its own, so this controller carries the wire verbs: one composed backend serves either the native chooser or the browse primitives, and a verb the composition cannot serve is refused rather than approximated.

```ts cordis-catalog
/**
 * Open the host's OS chooser for a Remote caller.
 * @param signal - caller lifetime; abort terminates the chooser.
 * @returns the chosen absolute path, or null when the operator cancels.
 */
@Remote('pick') async pick(signal: AbortSignal): Promise<string | null>

/**
 * List one directory level for a Remote caller's in-app browser.
 * @param path - absolute directory to list; absent lists the home directory.
 * @param signal - caller lifetime; abort stops the backend's scan instead of
 *   letting it outlive a disconnected caller.
 * @returns the level's listing with its ancestry.
 */
@Remote('list') async list(path: string | undefined, signal: AbortSignal): Promise<DirectoryListing>

/**
 * Create one child directory for a Remote caller's in-app browser.
 * @param path - absolute existing parent directory.
 * @param name - single non-blank path segment.
 * @returns the created directory's absolute path.
 */
@Remote('createDirectory') async createDirectory(path: string, name: string): Promise<string>
```

Source: [`packages/api/workspace-controller/src/directory-picker.ts`](../../packages/api/workspace-controller/src/directory-picker.ts)

<a id="ctxterminalcontroller--terminalcontroller"></a>

### `ctx.terminalController` — `TerminalController`

Typed Remote control of transient Session-owned terminal processes.

```ts cordis-catalog
/**
 * Read the Session's current directory and terminal limits without filesystem validation or shell lookup.
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - request cancellation.
 * @returns the logged current directory and terminal limits; retained terminals keep their own process directories.
 */
@Remote environment(agent: Agent, signal: AbortSignal): TerminalEnvironment

/**
 * Discover installed shells in the Session's execution environment.
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - request cancellation.
 * @returns verified profiles, with the configured or system default first.
 */
@Remote shells(agent: Agent, signal: AbortSignal): Promise<TerminalShell[]>

/**
 * List retained terminals without resolving or activating an Agent.
 * @param sessionId - displayed Session identity, including offline history.
 * @returns terminals retained for this Host lifetime.
 */
@Remote list(sessionId: SessionId): WebTerminalInfo[]

/**
 * Allocate a user shell once for a caller-generated identity, without Agent sandbox or approval restrictions.
 * @param agent - Session owner supplied by the Gateway.
 * @param request - initial dimensions and idempotency identity.
 * @param signal - allocation cancellation; committed terminals survive disconnection.
 * @returns the existing or newly committed terminal.
 */
@Remote async create(agent: Agent, request: TerminalCreateRequest, signal: AbortSignal): Promise<WebTerminalInfo>

/**
 * Open a terminal for the Session's Agent under a caller-resolved sandbox policy; it appears in every
 * window that watches the Session, passes to the person on the person's first typed input and returns
 * to the Agent when the person hands it back.
 * @param agent - Session owner whose Agent requests the terminal.
 * @param request - title, directory, dimensions, sandbox policy and shell preference.
 * @param signal - allocation cancellation; a committed terminal outlives it.
 * @returns the Agent's handle for the committed terminal.
 * @throws RemoteError `terminal/limit-reached` when the Session or Agent terminal limit is reached.
 * @throws Error when the title is blank or longer than 120 characters.
 */
async openForAgent(agent: Agent, request: AgentTerminalRequest, signal: AbortSignal): Promise<AgentTerminal>

/**
 * Render a page of any terminal in the Agent's Session, including terminals the person opened.
 * @param agent - Session owner.
 * @param id - terminal identity.
 * @param request - page position and byte bound.
 * @returns rendered screen text, including output received before the call.
 * @throws RemoteError `terminal/unavailable` when the terminal is missing or closes before the screen is read.
 */
readScreen(agent: Agent, id: WebTerminalId, request: TerminalScreenRequest): Promise<TerminalScreenPage>

/**
 * Observe whether a Session terminal's shell is running a command.
 * @param agent - Session owner.
 * @param id - terminal identity.
 * @returns idle, busy, or unknown for unsupported shells and sandboxed launches.
 */
inspectActivity(agent: Agent, id: WebTerminalId): Promise<'idle' | 'busy' | 'unknown'>

/**
 * Stream the Session's retained terminals as whole sets, without resolving or activating an Agent.
 * @param sessionId - watched Session identity.
 * @param signal - stream cancellation.
 * @returns the current set, then a new set after creation, removal or any published state change.
 */
@Remote({ mode: 'stream' }) async *watch(sessionId: SessionId, signal: AbortSignal): AsyncIterable<WebTerminalInfo[]>

/**
 * Retain an existing terminal for a window without activating its Agent or taking input control.
 * @param sessionId - owning Session identity, including an inactive saved layout.
 * @param id - retained Host terminal identity.
 * @param signal - physical Remote stream cancellation.
 * @returns a hold acknowledgement followed by an open lifetime stream.
 */
@Remote({ mode: 'stream' }) retain(sessionId: SessionId, id: WebTerminalId, signal: AbortSignal): AsyncIterable<TerminalRetentionFrame>

/**
 * Attach terminal input and output to one physical Remote stream.
 * @param agent - Session owner supplied by the Gateway.
 * @param id - terminal identity.
 * @param signal - attachment cancellation; the process remains alive and input is never replayed.
 * @returns screen recovery, output, writable state and provider-acceptance acknowledgements.
 */
@Remote({ mode: 'stream' }) attach(agent: Agent, id: WebTerminalId, signal: AbortSignal): RemoteStream<TerminalFrame, TerminalInput>

/**
 * Rename a terminal without changing its shell.
 * @param agent - Session owner supplied by the Gateway.
 * @param id - terminal identity.
 * @param title - nonempty display title, at most 120 characters.
 */
@Remote rename(agent: Agent, id: WebTerminalId, title: string): void

/**
 * Return input control of an Agent terminal to its Agent at the person's request.
 * @param agent - Session owner supplied by the Gateway.
 * @param id - terminal identity.
 * @param confirmed - the person accepted that a program other than the shell may receive the Agent's input.
 * @returns `returned` once the Agent controls input; `needs-confirmation` when the shell does not own the
 *   foreground, or the foreground cannot be observed, and `confirmed` is false; `unavailable` for a terminal the
 *   person opened, one its Agent released, or one that is not running.
 * @throws RemoteError `terminal/unavailable` when the terminal is missing or closed.
 */
@Remote handBack(agent: Agent, id: WebTerminalId, confirmed: boolean): Promise<TerminalHandBackOutcome>

/**
 * Close an identity to future creation and kill its process range; repeated closes succeed.
 * @param agent - Session owner supplied by the Gateway.
 * @param id - terminal identity.
 * @returns after provider cleanup succeeds. A failure retains the terminal for retry.
 */
@Remote async close(agent: Agent, id: WebTerminalId): Promise<void>
```

Types: [Agent](core.md) · [RemoteStream](typert.md) · [SessionId](core.md)

Source: [`packages/api/terminal-controller/src/index.ts`](../../packages/api/terminal-controller/src/index.ts)

<a id="ctxworkspacecontroller--workspacecontroller"></a>

### `ctx.workspaceController` — `WorkspaceController`

Host service backing the generated `ctx.remote.workspace` namespace.

```ts cordis-catalog
/**
 * Create or idempotently resolve one Workspace over an existing directory. A directory inside the configured
 * installation directory that is not yet a Workspace is refused as `workspace/installation-directory` unless the
 * request accepts it.
 * @param request - directory path to register, and whether a location inside the installation directory is accepted.
 * @returns the Workspace and whether this call created it.
 */
@Remote('create') create(request: WorkspaceCreateRequest): Promise<WorkspaceCreateValue>

/**
 * Initialize or reuse the default Workspace during first-use startup. The
 * directory name is fixed, so the Host never renames or relocates an
 * existing default; its initial title is that same name, which browser
 * consumers label in the reader's language.
 * @param signal - caller lifetime; cancels native directory lookup.
 * @returns the durable Workspace, or undefined when first-use initialization is ineligible; creates no Session or message.
 */
@Remote('initializeDefault') async initializeDefault(signal: AbortSignal): Promise<WorkspaceValue | undefined>

/**
 * Rename one Workspace to a non-blank title, which other Workspaces may also hold.
 * @param request - Workspace identity and proposed title.
 * @returns the updated Workspace projection.
 */
@Remote('rename') rename(request: WorkspaceRenameRequest): Promise<WorkspaceValue>

/**
 * Replace the resources of one saved environment with a complete list, the
 * main directory first. Each resource names its `kind`; a directory is the
 * only kind. An unknown environment is refused as
 * `workspace/environment-not-found`, and a list that is empty, repeats a
 * directory, or names a new entry that is not an existing directory as
 * `workspace/environment-resources-invalid`. A list that adds a directory
 * inside the configured installation directory is refused as
 * `workspace/installation-directory` unless the request accepts it.
 * @param request - environment identity, the complete new resource list, and whether an added directory inside
 * the installation directory is accepted.
 * @returns the stored environment after the change.
 */
@Remote('updateEnvironment') updateEnvironment(request: EnvironmentUpdateRequest): Promise<EnvironmentValue>

/**
 * Report which of the given resources are unavailable on this Host now: a
 * directory whose path does not resolve to an existing directory, by the
 * rule a write applies to a new entry. The list need not be stored, so a
 * caller can ask about the list a refused write named. The request names
 * no Workspace, so the Host decides access on the `global` resource. The
 * Host watches no directory: the answer describes the moment of the call.
 * With an installation directory configured, the answer also names the
 * checked directories inside it, so a surface can ask the person before it
 * adds one.
 * @param request - resources to check.
 * @returns the unavailable ones and, with an installation directory, the ones inside it, each in the given order.
 */
@Remote('checkResources') checkResources(request: EnvironmentResourcesCheckRequest): Promise<EnvironmentResourcesCheckValue>

/**
 * Remove one Workspace registration while retaining files and Sessions.
 * @param request - Workspace identity to remove.
 * @returns deletion confirmation.
 */
@Remote('delete') delete(request: WorkspaceDeleteRequest): Promise<WorkspaceDeleteValue>

/**
 * Move one Workspace within the registry display order.
 * @param request - moved Workspace and optional anchor.
 * @returns the complete resulting Workspace order.
 */
@Remote('insertBefore') insertBefore(request: WorkspaceInsertBeforeRequest): Promise<WorkspaceOrderValue>

/**
 * Move one accounted Session within a Workspace.
 * @param request - Workspace, Session, and optional anchor identities.
 * @returns the updated Workspace projection.
 */
@Remote('insertSessionBefore') insertSessionBefore(request: WorkspaceInsertSessionBeforeRequest): Promise<WorkspaceValue>

/**
 * Hide one known Session from Workspace grouping surfaces.
 * @param request - Session identity to archive.
 * @returns the complete resulting archive set.
 */
@Remote('archiveSession') archiveSession(request: WorkspaceArchiveSessionRequest): Promise<WorkspaceArchiveValue>

/**
 * Restore one archived Session to Workspace grouping surfaces.
 * @param request - Session identity to unarchive.
 * @returns the complete resulting archive set.
 */
@Remote('unarchiveSession') unarchiveSession(request: WorkspaceUnarchiveSessionRequest): Promise<WorkspaceArchiveValue>

/**
 * Hide every unarchived Session of one Workspace from grouping surfaces,
 * keeping the Workspace. Refused as `workspace/sessions-active` without a
 * write while any of them has running work.
 * @param request - Workspace identity.
 * @returns the complete resulting archive set and the Sessions this call archived.
 */
@Remote('archiveAllSessions') archiveAllSessions( request: WorkspaceArchiveAllSessionsRequest, ): Promise<WorkspaceArchiveAllSessionsValue>

/**
 * Permanently delete one Session together with its subagents and side
 * conversations; ordinary forks stay. Refusals and failures use
 * `session/not-found`, `gateway/bad-request` (a subagent),
 * `session/delete-unsupported`, `workspace/session-delete-busy` (a member
 * is still held), and `workspace/session-delete-failed`.
 * @param request - Session identity to delete.
 * @returns the deleted Session ids, the requested Session first.
 */
@Remote('deleteSession') deleteSession(request: WorkspaceDeleteSessionRequest): Promise<WorkspaceDeleteSessionValue>

/**
 * Surface one known unarchived Session ahead of unpinned Sessions.
 * @param request - Session identity to pin.
 * @returns the complete resulting pin set, most recently pinned first.
 */
@Remote('pinSession') pinSession(request: WorkspacePinSessionRequest): Promise<WorkspacePinValue>

/**
 * Remove one Session's pin without changing its saved Session order.
 * @param request - Session identity to unpin.
 * @returns the complete resulting pin set, most recently pinned first.
 */
@Remote('unpinSession') unpinSession(request: WorkspaceUnpinSessionRequest): Promise<WorkspacePinValue>

/**
 * Stream a complete Workspace baseline followed by ordered increments. A
 * non-owner receives only the Workspaces and Sessions `allows()` admits.
 * When a delivered Workspace is no longer admitted at its next change, the
 * next change of its default environment, or the next order change, the
 * stream sends a `replace` frame with the complete filtered state instead
 * of a `remove`, because a Client never resurrects a removed Workspace; a
 * `remove` frame reports a deletion and reaches only a Client that received
 * that Workspace. A caller receives the default environments of the
 * Workspaces delivered to it, in the baseline and in `replace` values, and
 * an `environment` frame only for those it may still follow, so an
 * environment changed after its Workspace was withdrawn from the caller is
 * not sent; the owner is delivered every Workspace. The default environment
 * of a Workspace this generation delivers for the first time precedes that
 * Workspace's `upsert`, as stored when the Workspace change was committed.
 * An `environmentRemoved` frame carries the id alone and reaches every
 * caller, also one that never received the environment.
 * @param signal - generation cancellation.
 * @returns baseline followed by ordered Workspace increments.
 */
@Remote({ mode: 'stream' }) async *follow(signal: AbortSignal): AsyncIterable<WorkspaceFollowFrame>
```

Source: [`packages/api/workspace-controller/src/index.ts`](../../packages/api/workspace-controller/src/index.ts)

<a id="ctxworkspacefiles--workspacefiles"></a>

### `ctx.workspaceFiles` — `WorkspaceFiles`

Host Remote file reads, conditional writes, and workspace directory observations over local or remote execution hosts.

```ts cordis-catalog
/**
 * Resolve the authorized scope other Host services use to open files of one Session.
 * @param sessionId - Session identity.
 * @param signal - cancellation for cold-Session reads.
 * @returns the authorized scope, or undefined when no live or stored Session has that identity.
 */
scopeOf(sessionId: SessionId, signal?: AbortSignal): Promise<WorkspaceFileScope | undefined>

/**
 * Read one page of lines from a UTF-8 file readable by the authorized host's filesystem.
 * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
 * @param location - target host and absolute file path.
 * @param range - the line window; omitted fields take the page defaults.
 * @param signal - caller cancellation.
 * @returns the page, the file's version at the stat before it, and whether it reaches the last line.
 */
@Remote async read( workspaceFileScope: WorkspaceFileScope, location: WorkspaceLocation, range: WorkspaceFileRange, signal: AbortSignal, ): Promise<WorkspaceFileText>

/**
 * Read a complete regular file or one byte range without text decoding.
 * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
 * @param location - target host and absolute file path, or path relative to `options.baseFile`'s directory.
 * @param options - optional absolute `baseFile` and byte range; without a range the complete-file cap applies.
 * @param signal - caller cancellation.
 * @returns native bytes with the file's version and size at the preceding stat, byte offset, and EOF marker.
 */
@Remote async readBytes( workspaceFileScope: WorkspaceFileScope, location: WorkspaceLocation, options: WorkspaceByteReadOptions, signal: AbortSignal, ): Promise<WorkspaceFileBytes>

/**
 * Read one regular file's complete bytes on the host authorized for `location.hostId`, chunking
 * remote reads to fit the exec-host message limit and rejecting mid-read changes with
 * `workspace-file/changed`. Host services such as Office conversion use this instead of the
 * Remote methods, whose wire caps bound a single response.
 * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
 * @param location - target host and absolute file path.
 * @param maxBytes - inclusive byte cap; exceeding it rejects with `workspace-file/too-large`.
 * @param signal - cancels the active read and prevents subsequent range requests.
 * @returns the file's absolute path, version at the preceding stat, and complete bytes.
 */
async readFileBytes( workspaceFileScope: WorkspaceFileScope, location: WorkspaceLocation, maxBytes: number, signal: AbortSignal, ): Promise<{ readonly absolutePath: string; readonly version: string; readonly data: Uint8Array }>

/**
 * Atomically create or replace one regular file with exact bytes. A `create` write takes place only while nothing
 * exists at the path, and a `replace` write only while the file still has `options.baseVersion`; otherwise it fails
 * with `workspace-file/conflict` and leaves the disk unchanged. Directories, symlinks, and content above
 * `maxFileBytes` are refused. The Session's sandbox mode confines its Agent, not the user, so it does not apply here.
 * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
 * @param location - target host and absolute file path.
 * @param data - canonical base64 encoding of the complete new content.
 * @param options - whether to create a missing file or replace `baseVersion`.
 * @param signal - caller cancellation.
 * @returns the written file's absolute path, version, and byte size.
 */
@Remote async writeBytes( workspaceFileScope: WorkspaceFileScope, location: WorkspaceLocation, data: string, options: WorkspaceByteWriteOptions, signal: AbortSignal, ): Promise<WorkspaceFileStat>

/**
 * Report one regular file's identity, version, and size without its content.
 * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
 * @param location - target host and absolute file path.
 * @param signal - caller cancellation.
 * @returns the file's absolute path, current version, and byte size.
 */
@Remote async stat( workspaceFileScope: WorkspaceFileScope, location: WorkspaceLocation, signal: AbortSignal, ): Promise<WorkspaceFileStat>

/**
 * Watch one file or a directory's direct entries on an authorized host.
 * Files use the backend's read authority; a directory passes the same workspace containment check as `list`.
 * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
 * @param location - target host and absolute path; Host metadata determines whether it is a file or directory.
 * @param signal - generation cancellation.
 * @returns `ready` once the target watch is active, then current metadata for queued and live invalidations.
 * @throws RemoteError when watching is unavailable, the host is not authorized, the path is not absolute,
 *   or a directory neither resolves inside an authorized root nor descends from one.
 */
@Remote({ mode: 'stream' }) async *changes( workspaceFileScope: WorkspaceFileScope, location: WorkspaceLocation, signal: AbortSignal, ): AsyncIterable<WorkspaceFileWatchFrame>

/**
 * List the direct children of one directory confined to the Session's authorized roots on
 * `location.hostId`: one that resolves inside an authorized root, or one whose path, as the
 * backend spells it before following links, descends from a root by child names through a link
 * that resolves outside it.
 * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
 * @param location - target host and absolute directory path.
 * @param signal - caller cancellation.
 * @returns the directory's children in the backend's stable name order, bounded by the entry cap.
 */
@Remote async list( workspaceFileScope: WorkspaceFileScope, location: WorkspaceLocation, signal: AbortSignal, ): Promise<WorkspaceDirectoryListing>

/**
 * Search files and their inferred ancestor directories inside an authorized directory
 * with ripgrep, locally or on the authorized execution host.
 * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
 * @param location - target host and absolute directory path confined to an authorized root.
 * @param request - the query, literal exclusions, and hidden/ignore switches.
 * @param signal - caller cancellation, forwarded to the subprocess or exec host; rejection preserves its reason.
 * @returns matches capped by search.maxResults; incomplete marks excess rg files or exit 2.
 */
@Remote async search( workspaceFileScope: WorkspaceFileScope, location: WorkspaceLocation, request: WorkspaceFileSearchRequest, signal: AbortSignal, ): Promise<WorkspaceFileSearchResult>
```

Types: [SessionId](core.md)

Source: [`packages/api/workspace-files/src/index.ts`](../../packages/api/workspace-files/src/index.ts)

<a id="ctxworkspaceregistry--workspaceregistry"></a>

### `ctx.workspaceRegistry` — `WorkspaceRegistry`

Durable workspace registry. Startup waits for `sessionPersistence`, gives every version 2 record a default environment, indexes the stored Session headers, and completes the one-time history bootstrap before the service becomes active. The persistence dependency is mandatory so an unavailable peer can never be mistaken for an empty history and commit the initialized marker.

```ts cordis-catalog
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
async create(path: string, title?: string): Promise<Workspace>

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
initializeDefault(resolveDirectory: () => Promise<string>): Promise<Workspace | undefined>

/**
 * Look up a workspace by id.
 * @param id - Workspace id.
 * @returns the workspace, or `undefined` when unknown.
 */
get(id: WorkspaceId): Workspace | undefined

/**
 * Synchronous workspace projection in durable registry order. Every
 * entity's `sessionIds` getter is already filtered by the startup/live
 * header index; this method performs no persistence reads.
 * @returns a fresh ordered array of workspace entities.
 */
list(): Workspace[]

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
delete(id: WorkspaceId): Promise<boolean>

/**
 * Move one workspace within the durable display order, DOM-insertBefore-like.
 * With an anchor it lands before that workspace; without one it appends.
 * @param id - Workspace to move.
 * @param beforeId - Workspace anchor; omitted appends.
 * @returns the complete committed workspace order.
 */
insertBefore(id: WorkspaceId, beforeId?: WorkspaceId): Promise<readonly WorkspaceId[]>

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
archiveSession(sessionId: SessionId, options: ArchiveSessionOptions = {}): Promise<void>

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
archiveAllSessions(workspaceId: WorkspaceId): Promise<readonly SessionId[] | undefined>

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
unarchiveSession(sessionId: SessionId): Promise<void>

/**
 * Pin one session durably, prepending it to the registry-global pin set.
 * The session must exist (live or in session persistence) and must not be
 * archived. An already pinned id resolves without writing or reordering.
 * @param sessionId - The session to pin.
 * @returns resolution after durability.
 */
pinSession(sessionId: SessionId): Promise<void>

/**
 * Unpin one session durably by dropping it from the registry-global pin
 * set. Unpinning runs no session-existence check because removing an id
 * cannot introduce an unknown one, so an entry whose session is gone still
 * resolves. An id that is not pinned resolves without writing.
 * @param sessionId - The session to unpin.
 * @returns resolution after durability.
 */
unpinSession(sessionId: SessionId): Promise<void>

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
deleteSession(sessionId: SessionId, options: DeleteSessionOptions = {}): Promise<readonly SessionId[]>

/**
 * Find the workspace new Sessions in a directory belong to, without creating
 * or mutating anything. A missing path rejects during `realpath`.
 * @param path - Existing directory path in a fully qualified spelling.
 * @returns the first workspace in registry order whose default environment has the canonical path as its
 *   main directory, or `undefined` when none has.
 */
async resolveByPath(path: string): Promise<Workspace | undefined>

/**
 * Find every workspace that starts in a directory, without creating or mutating anything. Several
 * workspaces may start in one directory, so a caller that needs exactly one decides what several mean.
 * A missing path rejects during `realpath`.
 * @param path - Existing directory path in a fully qualified spelling.
 * @returns the workspaces, in registry order, whose default environment has the canonical path as its
 *   main directory; empty when none has.
 */
async findByMainDirectory(path: string): Promise<readonly Workspace[]>

/**
 * Find the workspace that accounts a Session, without persistence reads.
 * @param sessionId - Session id.
 * @returns the owning workspace, or `undefined` when no workspace accounts the id.
 */
resolveBySession(sessionId: SessionId): Workspace | undefined
```

Types: [SessionId](core.md)

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspace-events"></a>

### `workspace/*` events

<a id="workspacesession-activity--waterfall"></a>

#### `workspace/session-activity` — waterfall

Ask the composed providers what still runs for a session before it is archived. A listener prepends its own SessionActivity entries to the result of `next()`; the registry's innermost callback returns an empty list, so a composition without providers archives freely. Any non-empty result refuses the archive without a write.

```ts cordis-catalog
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
'workspace/session-activity'( request: SessionActivityRequest, next: () => Promise<readonly SessionActivity[]>, ): Promise<readonly SessionActivity[]>
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspacesession-archived--parallel"></a>

#### `workspace/session-archived` — parallel

Admit optional follow-up work after durable archival and any stop requests. Dispatched inside the registry's write queue: a listener registers its work and returns, and runs the work and any unbounded I/O afterwards. Listener failures are logged without undoing archival. Listeners own and drain their background work.

```ts cordis-catalog
/**
 * Admit optional follow-up work after durable archival and any stop requests.
 * Dispatched inside the registry's write queue: a listener registers its work
 * and returns, and runs the work and any unbounded I/O afterwards. Listener
 * failures are logged without undoing archival. Listeners own and drain their background work.
 * @param request - newly archived Session; repeated archive requests do not dispatch.
 * @mode parallel
 */
'workspace/session-archived'(request: SessionActivityRequest): Promise<void> | void
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspacesession-deleted--parallel"></a>

#### `workspace/session-deleted` — parallel

Announce the members of a permanent deletion that are gone from session persistence and from the registry, so owners remove their data about them. Dispatched once per deletion with that subset; not dispatched when no member is gone, including a deletion refused before removal. A deletion interrupted by a process exit announces nothing. The registry does not await listeners; a rejection is logged.

```ts cordis-catalog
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
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspacesession-stop--parallel"></a>

#### `workspace/session-stop` — parallel

Stop the work of Sessions and release their holders. Dispatched for the Session that an archive with `stopActivity` made durable, and for every member of a permanent deletion before any write lock is taken; a listener handles both the same way. Each provider stops its own families: cancelling a turn, disposing subagent descendants, killing owned jobs, or removing active schedules. A holder of an Agent for a Session disposes it, which closes the write handle, and an owner that needs a Session's log for later clean-up reads it now. An archive logs a rejection without undoing the archive and does not bound the wait; a deletion waits up to `deleteReleaseTimeoutMs`, logs a rejection, and fails when a holder is still open.

```ts cordis-catalog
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
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspacesession-unarchiving--parallel"></a>

#### `workspace/session-unarchiving` — parallel

Cancel or settle archive follow-up work before making a Session available again. A rejection retains the archived state.

```ts cordis-catalog
/**
 * Cancel or settle archive follow-up work before making a Session available again.
 * A rejection retains the archived state.
 * @param request - Session about to leave the archive set.
 * @mode parallel
 */
'workspace/session-unarchiving'(request: SessionActivityRequest): Promise<void> | void
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)
<!-- END GENERATED cordis-surface -->
