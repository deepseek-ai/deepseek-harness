# Workspaces

English | [中文](workspace.zh.md)

A workspace is the persistent record of a directory the user works in: a stable id over a canonical path, a display title, and the ordered account of sessions that belong to it. The subsystem is one package ([dsh-workspace](../../packages/workspace/workspace), `ctx.workspaceRegistry`) — an optional host-side capability, not part of the agent-loop spine, and adds no model-visible surface of its own (no tools, no prompt text, no session events); the optional [listing tools](../../packages/session-query/tool-session-list) expose Workspace IDs, titles, and paths to models that are granted them. It stores its records through the [storage domain form](storage.md) and validates session membership against [`SessionHeader.cwd`](persistence.md#sessionheader--metadata-beside-the-log), so `storageDomain` and `sessionPersistence` are mandatory startup dependencies: an unavailable persistence peer leaves the plugin pending rather than being mistaken for an empty history. Design record: [domain KV storage Agent Note](../../.agents/notes/implemented/architecture/2026-07-24-domain-kv-storage-and-workspace.md); bootstrap and GUI ordering: [Workspace UI product-flow Agent Note](../../.agents/notes/archived/feature/2026-07-25-workspace-ui-product-flow.md).

Source: [`packages/workspace/workspace/src/types.ts`](../../packages/workspace/workspace/src/types.ts)

## Identity

```ts type-equiv
/**
 * Identifies one workspace record. A generated uuid, never the path: path
 * normalization rewrites paths, and a reference anchor must stay stable.
 */
type WorkspaceId = Branded<'WorkspaceId'>
```

`WorkspaceId` is a [branded id](core.md#branded-ids). Path identity is separate: `realpathNormalize` (`fs.realpath`; trailing slashes, `..`, and symlinks resolved) is the one uniqueness canon — workspace paths are stored canonicalized, uniqueness is string equality of canonical paths (a symlink to an owned directory collides), and attach-time session cwd checks go through the same canon.

## The workspace entity

Consumers see only the `Workspace` interface; the implementation stays package-private.

```ts type-equiv
/**
 * One workspace: a stable id over an existing directory, a display title, and
 * an ordered candidate account of sessions. Membership validates header cwd
 * against the workspace path, but preserves an existing account when its
 * fully qualified cwd is missing. Consumers only see this interface; the
 * implementation stays private.
 */
interface Workspace {
  /** Stable record id (generated uuid). */
  readonly id: WorkspaceId

  /**
   * Canonical directory path: the `fs.realpath` of the path given at create
   * time (trailing slashes, `..`, and symlinks all resolved). Never rewritten
   * afterwards, even when the directory disappears (see {@link status}).
   */
  readonly path: string

  /** Display title. Defaults to the final path segment, or a filesystem root's own spelling; duplicates are allowed. */
  readonly title: string

  /** ISO-8601 creation instant, stamped at create and never rewritten. */
  readonly createdAt: string

  /** ISO-8601 instant of the last durable mutation (create counts as one). */
  readonly updatedAt: string

  /**
   * Header-validated sessions in manually owned order: a new session is
   * prepended at attach, explicit reordering goes through
   * `insertSessionBefore`, and activity never reorders. The durable candidate
   * account is filtered synchronously: missing headers, invalid cwd values,
   * and canonical cwd mismatches are never returned. A fully qualified cwd
   * whose realpath or directory stat fails with ENOENT preserves an existing
   * candidate, including a dangling symlink; other filesystem failures do not.
   * A subsequent mutation prunes filtered candidates, not missing-directory
   * candidates. This does not admit new sessions or recreate directories.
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
   * Prepend a session to this workspace's candidate account. An already
   * accounted id resolves without writing, aside from the durable
   * filtered-candidate prune every accepted mutation performs. A new id's
   * live or persisted
   * header cwd must resolve to an existing directory equal to {@link path};
   * unknown ids, missing or invalid cwd values, and mismatches reject without
   * writing.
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

  /**
   * Live directory check, uncached: whether {@link path} currently exists and
   * is a directory. A missing directory never mutates the record — the
   * directory may only be temporarily moved.
   * @returns `'ok'` when the directory exists, `'missing-dir'` otherwise.
   */
  status(): Promise<'ok' | 'missing-dir'>
}
```

Ownership truth is the record's ordered `sessionIds`, never derived from session cwd. Membership validates the recorded header cwd against the workspace path; an existing candidate remains owned when its fully qualified cwd fails resolution or directory stat with `ENOENT`. This preserves missing-directory and dangling-symlink accounts without admitting new sessions. Failed writes reject (`insertSessionBefore` account errors as `WorkspaceMoveInvalidError`, storage failures as plain errors); every accepted mutation stamps `updatedAt` and durably prunes candidates that no longer pass the membership check.

## The registry: `ctx.workspaceRegistry`

`WorkspaceRegistry` ([signatures](#ctxworkspaceregistry--workspaceregistry)) owns registration and resolution. `create(path, title?)` requires a fully qualified path, canonicalizes it, rejects a nonexistent path (the original `ENOENT`) or a non-directory, returns the existing entity unchanged when the canonical path is already owned, and otherwise creates a record with `title ?? defaultWorkspaceTitle(path)` prepended to the durable registry order (different canonical paths may share a display title, and a path with no final segment uses its root spelling). `get(id)` and the ordered `list()` are synchronous cache reads; `resolveByPath(path)` applies the same fully qualified realpath canon without creating. `delete(id)` removes only the registration, order entry, and session account — the directory, user files, live sessions, and persisted logs are never touched, so those sessions become Ungrouped ([reference](../../packages/workspace/workspace/README.md)); unknown ids return `false`. Create and delete persist a pending-mutation marker before their two writes (record + order) can diverge; startup resolves exactly the marked mutation — by deleting the marked table row, which completes an interrupted delete and rolls back an interrupted create (the registration is re-creatable, so rollback is the safe direction) — and an unmarked order/table mismatch fails loud as corruption.

Sessions get their cwd at create time from whoever creates them, not from this registry — the API gateway resolves a new session's cwd from the chosen workspace's `path` (falling back to an explicit or default cwd), creates the session so the cwd lands in its immutable [`SessionHeader`](persistence.md#sessionheader--metadata-beside-the-log), then calls `attachSession`, which re-validates that stored header cwd against the workspace path. On the first successful start, the registry bootstraps history from persisted headers alone (`id`, `cwd`, `createdAt` — never event bodies), grouping sessions with a valid canonical cwd into per-directory workspaces, newest first; the initialized marker is written last so an interrupted bootstrap resumes safely. The bootstrap is one-time: cwd-less legacy sessions stay Ungrouped, and sessions created afterwards join a workspace only through `attachSession`.

## Default Workspace initialization

The controller's `initializeDefault` takes no request: it owns the fixed `default-workspace` directory name, resolves the Documents location, and asks the registry to initialize once. The registry accepts a directory resolver, derives the initial title from the requested directory's final segment rather than the canonical one, and commits the registration with its durable identity. No language reaches the Host — browser consumers label a Workspace still carrying that automatic title through the controller's `workspaceDisplayTitle`, so only the on-screen name follows the reader's language. [First-use behavior and configuration](../../packages/api/workspace-controller/README.md#first-use-workspace) describe reuse and failure handling.

## Session pinning

The controller's [transport types](../../packages/api/workspace-controller/src/types.ts) define `WorkspacePinSessionRequest` and `WorkspaceUnpinSessionRequest`, each carrying one `sessionId`. Both operations return `WorkspacePinValue`: the complete `pinnedSessionIds` array of Session ids, most recently pinned first. Pinning requires a known, unarchived Session; unpinning an id that is not pinned succeeds without changing the set. Archiving removes the Session's pin in the same durable write, and unarchiving does not restore it.

## Archive admission

Archiving is a registry-global durable set, and the registry refuses to hide running work behind it. The rule is a capability seam over two Host events the package declares and dispatches ([events](#workspace-events)): `workspace/session-activity` (waterfall) asks the composed providers what still runs for a Session, and `workspace/session-stop` (parallel) asks them to stop it. Each provider registers on the root like any listener, so the package knows no agent, job, or schedule vocabulary; the families are keys of a merge-extensible map.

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
2. **Release.** `workspace/session-release` (parallel) asks every holder of a live Agent in the set to release it: drain its subagent descendants and dispose it, which stops the turn, cancels owned background work, and closes the write handle. The registry waits up to `deleteReleaseTimeoutMs` (default 3000); a timeout fails the deletion with `WorkspaceSessionReleaseTimeoutError` without changing registry state, while the release continues in the background.
3. **Reservation.** The registry takes a [deletion reservation](persistence.md#session-deletion) for every member and holds it until removal ends. A member that another process still owns, including one this process failed to release or resumed after its release, throws `SessionAlreadyOwnedError`; any reservation already taken is released and the deletion fails without writing registry state.
4. **Owner clean-up.** `workspace/session-deleting` (parallel) lets owners remove their data about the members while the logs are still readable. The registry waits up to `deleteCleanupTimeoutMs` (default 10000) and then aborts the dispatch's `signal`: a cleanup that outlives the timeout keeps running while the deletion removes the history, so a listener that observes the abort starts no further write, and a late result must stay idempotent against an already-removed Session. Listeners must be idempotent because a failed deletion can be retried.
5. **Removal.** Each reservation deletes its stored history, descendants first, so a failed child leaves the root as the retry entry.
6. **Registry update.** Inside the registry queue, after success or a removal failure: members that no longer exist leave the header index, every Workspace account, and the archive and pin sets; members that still exist keep their registry state. `workspace/session-deleted` (parallel, not awaited) announces the gone members; when some member survives, the call then rejects with `WorkspaceSessionDeleteFailedError`, whose `remainingSessionIds` lists the survivors.

Any failure after step 2 releases the reservations and then dispatches `workspace/session-delete-failed` (parallel, awaited) with the members not confirmed gone before the call rejects, so holders can list the released Sessions that still exist again. Listener failures of these events are logged and do not fail the deletion; a holder that did not release makes step 3 fail instead. Deletion dispatches neither `workspace/session-stop` nor `workspace/session-archived`, and asks no `workspace/session-activity` provider: disposal stops the work. A deletion interrupted by a process exit is neither recovered nor announced; Workspace accounts of removed Sessions are then filtered on read. Released Agents, cancelled work, and owner clean-up are not undone when a deletion fails. The [permanent Session deletion Agent Note](../../.agents/notes/implemented/feature/2026-12-03-permanent-session-deletion.md) records the rejected alternatives.

## Consumers

[`dsh-workspace-controller`](../../packages/api/workspace-controller) serves workspace CRUD to GUI clients over `ctx.workspaceRegistry`, and [`dsh-session-controller`](../../packages/api/session-controller) performs the create-session-then-attach flow above. [dsh-agent-instructions](../../packages/context/agent-instructions) is **not** a consumer despite the name: it discovers AGENTS.md-style instruction files under an agent's own cwd and never touches `ctx.workspaceRegistry` — the shared word refers to the user's working directory, not to this registry's entities.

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
 * Create or idempotently resolve one Workspace over an existing directory.
 * @param request - directory path to register.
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
 * Rename one Workspace to a unique non-blank title.
 * @param request - Workspace identity and proposed title.
 * @returns the updated Workspace projection.
 */
@Remote('rename') rename(request: WorkspaceRenameRequest): Promise<WorkspaceValue>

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
 * When a delivered Workspace is no longer admitted at its next change or
 * the next order change, the stream sends a `replace` frame with the
 * complete filtered state instead of a `remove`, because a Client never
 * resurrects a removed Workspace; a `remove` frame reports a deletion and
 * reaches only a Client that received that Workspace.
 * @param signal - generation cancellation.
 * @returns baseline followed by ordered Workspace increments.
 */
@Remote({ mode: 'stream' }) async *follow(signal: AbortSignal): AsyncIterable<WorkspaceFollowFrame>
```

Source: [`packages/api/workspace-controller/src/index.ts`](../../packages/api/workspace-controller/src/index.ts)

<a id="ctxworkspacefiles--workspacefiles"></a>

### `ctx.workspaceFiles` — `WorkspaceFiles`

Host Remote file reads and workspace directory observations over the composed filesystem.

```ts cordis-catalog
/**
 * Resolve the scope other Host services use to open the same `session/<id>/<path>` addresses:
 * a live Session's sandbox workspace root, else a stored Session's cached directory, else its header directory.
 * @param sessionId - Session identity received on the wire.
 * @param signal - cancellation for the persistence read of a stored Session.
 * @returns the scope, or undefined when no live or stored Session has that identity.
 */
scopeOf(sessionId: SessionId, signal?: AbortSignal): Promise<WorkspaceFileScope | undefined>

/**
 * Read one page of lines from a UTF-8 file readable by the filesystem backend.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - absolute path or path relative to the workspace root; files outside it are allowed.
 * @param range - the line window; omitted fields take the page defaults.
 * @param signal - caller cancellation.
 * @returns the page, the file's version at the stat before it, and whether it reaches the last line.
 */
@Remote async read( workspaceFileScope: WorkspaceFileScope, path: string, range: WorkspaceFileRange, signal: AbortSignal, ): Promise<WorkspaceFileText>

/**
 * Read a complete regular file or one byte range without text decoding.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - target path, absolute or workspace-relative; relative to the base file's directory when provided.
 * @param options - optional base file and range; without a range the complete-file cap applies.
 * @param signal - caller cancellation.
 * @returns native bytes with the file's version and size at the preceding stat, byte offset, and EOF marker.
 */
@Remote async readBytes( workspaceFileScope: WorkspaceFileScope, path: string, options: WorkspaceByteReadOptions, signal: AbortSignal, ): Promise<WorkspaceFileBytes>

/**
 * Report one regular file's identity, version, and size without its content.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - absolute path or path relative to the workspace root; files outside it are allowed.
 * @param signal - caller cancellation.
 * @returns the file's absolute path, current version, and byte size.
 */
@Remote async stat(workspaceFileScope: WorkspaceFileScope, path: string, signal: AbortSignal): Promise<WorkspaceFileStat>

/**
 * List the direct children of one directory of the Session's workspace: one
 * that resolves inside the workspace root, or one whose path, as the backend
 * spells it before following links, descends from the root by child names
 * through a link that resolves outside it.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - workspace path, absolute or relative to the workspace root.
 * @param signal - caller cancellation.
 * @returns the directory's children in the backend's stable name order, bounded by the entry cap.
 */
@Remote async list(workspaceFileScope: WorkspaceFileScope, path: string, signal: AbortSignal): Promise<WorkspaceDirectoryListing>

/**
 * Search files and their inferred ancestor directories with packaged ripgrep.
 * Native ignore rules apply unless disabled; VCS metadata, symlinks and empty
 * directories are absent. Within the bounded set of listed files, matches
 * sort by depth, then workspace-relative path.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param request - the query, literal exclusions, and hidden/ignore switches.
 * @param signal - caller cancellation, forwarded to the subprocess; rejection preserves its reason.
 * @returns matches capped by search.maxResults; incomplete marks excess rg files or exit 2.
 * @throws RemoteError `gateway/bad-request`: the query is blank.
 * @throws RemoteError `workspace-file/not-found`: the workspace root does not exist.
 * @throws RemoteError `workspace-file/not-directory`: the workspace root is not a directory.
 * @throws RemoteError `workspace-file/search-failed`: subprocess is missing, rg cannot launch or execute, or the search times out.
 */
@Remote async search( workspaceFileScope: WorkspaceFileScope, request: WorkspaceFileSearchRequest, signal: AbortSignal, ): Promise<WorkspaceFileSearchResult>

/**
 * Watch one file or a directory's direct entries in the Session's filesystem.
 * Files use the backend's read authority; a directory passes the same workspace check as `list`.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - target path; the Host determines its type and applies the workspace check to a directory.
 * @param signal - generation cancellation.
 * @returns `ready` once the target watch is active, then current metadata for queued and live invalidations.
 * @throws RemoteError when watching is unavailable, or a directory neither resolves inside the
 *   workspace root nor has a path that descends from it.
 */
@Remote({ mode: 'stream' }) changes(workspaceFileScope: WorkspaceFileScope, path: string, signal: AbortSignal): AsyncIterable<WorkspaceFileWatchFrame>
```

Types: [SessionId](core.md)

Source: [`packages/api/workspace-files/src/index.ts`](../../packages/api/workspace-files/src/index.ts)

<a id="ctxworkspaceregistry--workspaceregistry"></a>

### `ctx.workspaceRegistry` — `WorkspaceRegistry`

Durable workspace registry. Startup waits for `sessionPersistence`, builds one canonical-cwd header index, and completes the one-time history bootstrap before the service becomes active. The persistence dependency is mandatory so an unavailable peer can never be mistaken for an empty history and commit the initialized marker.

```ts cordis-catalog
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
async create(path: string, title?: string): Promise<Workspace>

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
 * canonical-cwd header index; this method performs no persistence reads.
 * @returns a fresh ordered array of workspace entities.
 */
list(): Workspace[]

/**
 * Delete one workspace registration while retaining its directory and every
 * session log. The durable order is updated before the table deletion; a
 * failed table write restores the prior order and keeps the entity
 * published. Unknown ids are an idempotent no-op for domain callers.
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
deleteSession(sessionId: SessionId, options: DeleteSessionOptions = {}): Promise<readonly SessionId[]>

/**
 * Resolve by canonical directory path without creating or mutating a
 * workspace. A missing path rejects during `realpath`; an existing unowned
 * directory returns `undefined`.
 * @param path - Existing directory path in a fully qualified spelling.
 * @returns the workspace owning the canonical path, when one exists.
 */
async resolveByPath(path: string): Promise<Workspace | undefined>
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

<a id="workspacesession-delete-failed--parallel"></a>

#### `workspace/session-delete-failed` — parallel

Report a deletion that failed, or whose precondition declined, after `workspace/session-release` was dispatched, so holders can make the released members available again. `request.sessionIds` lists the members the deletion did not confirm gone; a member can still be absent when it existed only in memory or when updating the registry failed after its removal, so listeners check that a member exists before restoring it. Dispatched after the write locks are released and before the deletion settles; a rejection is logged and does not change the deletion's outcome.

```ts cordis-catalog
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
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspacesession-deleted--parallel"></a>

#### `workspace/session-deleted` — parallel

Announce the members of a deletion set that are gone from session persistence and from the registry. Dispatched once per deletion with that subset, so a deletion that leaves members behind still announces the members it did remove; not dispatched when no member is gone. A deletion interrupted by a process exit announces nothing. The registry does not await listeners before resolving the deletion; a rejection is logged.

```ts cordis-catalog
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
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspacesession-deleting--parallel"></a>

#### `workspace/session-deleting` — parallel

Remove owner data that refers to the Sessions being deleted, such as scheduled tasks or cached projections. Dispatched while the registry holds every member's write lock and before stored history is removed, so listeners can still read the Session logs. The registry waits up to `deleteCleanupTimeoutMs` and then aborts `request.signal`; a cleanup that outlives the timeout keeps running while the deletion removes the stored history, so a listener that observes the abort must not start new writes and a later result must stay idempotent against an already-removed Session. A deletion that fails later may be retried, so listeners must be idempotent. A rejection is logged and does not fail the deletion.

```ts cordis-catalog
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
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspacesession-release--parallel"></a>

#### `workspace/session-release` — parallel

Release every live holder of the Sessions being deleted. Dispatched before their write locks are taken and before any registry state is written; the registry does not block admission of the members, so work started for a member after its release can make the deletion fail. A listener that holds an Agent for a member drains its subagent descendants and disposes it, which stops the turn, cancels owned background work, and closes the write handle. The registry waits for the listeners up to `deleteReleaseTimeoutMs`; after the timeout the deletion fails with `WorkspaceSessionReleaseTimeoutError` without changing registry state, and the release continues in the background. A rejection is logged and does not fail the deletion by itself; a holder that is still open makes taking the write lock fail.

```ts cordis-catalog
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
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspacesession-stop--parallel"></a>

#### `workspace/session-stop` — parallel

Stop a session's running work because the caller archived it with `stopActivity`; the archive set is durable when this dispatches. Each provider stops its own families — cancelling a turn, its subagent descendants, owned jobs, or active schedules — through the same cancel paths the user's own stop actions use, so the session log ends every open turn regularly and a later unarchive can continue the conversation. Listeners issue their stop requests without waiting for running work to settle; a listener may await its own durability barrier. A rejection is logged by the registry and does not undo the archive.

```ts cordis-catalog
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
