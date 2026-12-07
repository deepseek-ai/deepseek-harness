# Working Directory

English | [中文](working-directory.zh.md)

A Session's active directory is owned by [`dsh-working-directory`](../../packages/session/working-directory/README.md). The immutable header identifies the original project; `workspace-root/change` records each move of the directory used by later directory-based operations. The generated [persistence catalog](../persistence-catalog.md) owns the event declaration.

## Directory selection

`ctx.workingDirectory.get(session)` reads the logged value. `ensure(agent)` validates it and restores the original project when the directory disappeared. `set(agent, path)` validates and records a move that a Host operation chose, such as worktree creation, the forge panel, or an SDK request; the model has no tool that moves the directory. Sessions without a header directory use the configured runtime fallback; an unavailable fallback produces an error.

`get` is the one read of a Session's directory: relative paths resolve from it, and it is the workspace root for everything that follows the Session's checkout. Every change the service records is a `workspace-root/change`. A log written while the model could move the directory holds `working-directory/change` events, which have no writer now. The service ignores them: such a Session resumes in its original project, or in the directory of its last `workspace-root/change`, and the next request's context reports the directory.

`environment(session)` reads the tool environment that the last `workspace-root/change` selected, or nothing while calls run on the host; the record selects a checkout, not a directory. Plugins that must read the same files the Agent's tool calls touch, such as project instruction and skill discovery, take the checkout from it and keep host-wide files, such as the user-global instruction chain and installed skills, on the host. `setEnvironment(session, selection)` records a selection and keeps the Session's directory.

Changes are local to one Session. Relative filesystem operations, newly started processes, instruction discovery, skills, and file completion use the active directory. The sandbox `workspace-write` boundary, the Files tree and directory listings, and the change summaries follow it too. Existing terminals and persistent shells retain their own directories. Project membership remains anchored to the original project.

## One event, one writer

`workspace-root/change` states three things at once: the Session's local directory, the tool environment its calls target, and the saved environment it follows with the other directories copied from it. Every event is the complete state, so the last one answers all three. The service is the only writer: `set` and the recovery of `ensure` change the directory and select the local tool environment, `setEnvironment` changes the tool environment, `setEnvProfile` changes the followed environment, and each write repeats what it does not change.

```ts type-equiv
/** The non-local tool environment a Session's following tool calls target, and the directory they run in there. */
interface WorkingDirectoryEnvironment {
  /** Handle of the execution environment. */
  readonly id: string
  /** Absolute directory in that environment. */
  readonly cwd: string
}
```

```ts type-equiv
/** The saved environment a Session follows, with the other directories the Session copied from it. */
interface WorkingDirectoryEnvProfile {
  /** Identity of the saved environment; the registry that stores environments owns its meaning. */
  readonly id: string
  /**
   * Absolute local directories of the environment besides the Session's own, as the environment listed them
   * when the Session last copied them. The list is complete: a directory absent from it left the environment.
   */
  readonly additionalRoots: readonly string[]
}
```

`envProfile(session)` reads the followed environment; an event without the field follows none. The record is a fact about the Session, not a permission: the [session environment plugin](../../packages/session/session-env-profile/README.md) decides which recorded directories become writable, and registers the ones in effect through `registerOtherDirectory(session, directory)` so that the model context lists them. Those registrations are runtime-only and never restored from the log. A fork inherits the record with the copied events, and a child Agent receives its parent's record at creation.

## Model context

The initial value and subsequent current values reach the model as required user-context snapshots, even when optional runtime context is disabled. The sentence is `Current working directory: "<path>".`, followed by `Other directories of this session: [...]` while a plugin has registered other directories for the Session. Each committed change of the directory attempts to queue a notice through the ordinary Agent inbox; cancellation or disposal can discard notices before request admission. The directory event survives, and the next admitted request receives the current value. A change of the other directories queues no notice: the next request's snapshot carries it. Directory context never enters the system prompt.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxworkingdirectory--workingdirectoryservice"></a>

### `ctx.workingDirectory` — `WorkingDirectoryService`

One owner for each Session's directory and its model-visible changes.

A Session works in one directory. Relative paths resolve from it, and it is the workspace root that the write boundary, file views, and discovery follow. Only Host operations move it, through set or the recovery of ensure. The `working-directory/change` events of a log written while the model could move the directory do not move it. The service is the only writer of `workspace-root/change`: each of its writes changes one of the directory, the tool environment, and the followed saved environment, and repeats the other two as the Session's log last recorded them.

```ts cordis-catalog
/**
 * Read the committed directory without filesystem I/O: where relative paths resolve, and the workspace
 * root of everything that follows the Session's checkout.
 * @param session - Session whose directory is requested.
 * @returns the directory of the last Host move, the original project before any, or the deployment
 * default when none is recorded.
 */
get(session: Session): string

/**
 * Read the tool environment the Session's last `workspace-root/change` selected, without I/O. Project
 * discovery that follows the Agent's tool calls reads its files there instead of in {@link get}.
 * @param session - Session whose selection is requested.
 * @returns the environment handle and its absolute directory, or undefined while the local environment is
 *   selected.
 */
environment(session: Session): { readonly id: string; readonly cwd: string } | undefined

/**
 * Read the saved environment the Session's last `workspace-root/change` follows, without I/O. The
 * directories are the recorded ones; whether each exists is not checked here.
 * @param session - Session whose record is requested.
 * @returns the environment id and the other directories copied from it, or undefined while the Session
 *   follows no saved environment. The value keeps its identity until a later event records another.
 */
envProfile(session: Session): WorkingDirectoryEnvProfile | undefined

/**
 * Validate the current directory and restore the original project when it disappeared.
 * @param agent - live or unpublished Agent owning the Session.
 * @param signal - cancellation for filesystem inspection.
 * @returns the existing directory; recovery is committed before fulfillment. A notice failure is
 * warned without reverting the committed state.
 * @throws {@link WorkingDirectoryError} `WORKING_DIRECTORY_UNAVAILABLE` when the original project is also
 *   unavailable or the service is disposed, or the rejection of a `working-directory/access` listener.
 */
ensure(agent: Agent, signal?: AbortSignal): Promise<string>

/**
 * Move one Session's directory to `path`. Existing processes keep their directories. Callers are
 * Host operations that chose the directory; a model-supplied path would move the workspace-write
 * boundary with it.
 * @param agent - live or unpublished Agent owning the Session.
 * @param path - absolute path or a path relative to its current directory.
 * @param signal - cancellation before the durable change.
 * @returns the canonical absolute directory, committed before fulfillment.
 * A notice failure is warned; the next request still receives the committed directory.
 * @throws {@link WorkingDirectoryError} `WORKING_DIRECTORY_INVALID` for an empty path and
 *   `WORKING_DIRECTORY_NOT_FOUND` when the path is not an existing directory, or the rejection of a
 *   `working-directory/access` listener.
 */
set(agent: Agent, path: string, signal?: AbortSignal): Promise<string>

/**
 * Record the tool environment one Session's following tool calls target. The event keeps the Session's
 * directory and the saved environment it follows. A call that names the selection already recorded
 * records nothing. The service checks neither the handle nor the directory: the caller that owns the
 * environments does.
 * @param session - Session whose selection changes.
 * @param environment - environment handle and absolute directory in it, or undefined for the local environment.
 */
setEnvironment(session: Session, environment: WorkingDirectoryEnvironment | undefined): void

/**
 * Record the saved environment one Session follows and the complete list of other directories copied
 * from it. The event keeps the Session's directory and its selected tool environment. A call that names
 * the environment and the list already recorded, in the same order, records nothing. The record grants
 * nothing by itself: a plugin that reads {@link envProfile} decides which directories become writable.
 * @param session - Session whose record changes.
 * @param envProfile - environment id and other directories, or undefined to follow no saved environment.
 */
setEnvProfile(session: Session, envProfile: WorkingDirectoryEnvProfile | undefined): void

/**
 * List one more directory of a Session in its model context, after the current directory. The calling
 * context owns the effect; disposal removes only this registration, and a directory stays listed while
 * another registration names it. Registrations are runtime-only: register again after resume or fork.
 * The service does not inspect the directory.
 * @param session - live Session whose context lists the directory.
 * @param directory - absolute directory in the execution world.
 * @returns the exact Cordis effect disposer for this registration.
 */
registerOtherDirectory(session: Session, directory: string): () => void
```

Types: [Agent](core.md) · [Session](session.md)

Source: [`packages/session/working-directory/src/index.ts`](../../packages/session/working-directory/src/index.ts)

<a id="working-directory-events"></a>

### `working-directory/*` events

<a id="working-directoryaccess--waterfall"></a>

#### `working-directory/access` — waterfall

Coordinate directory validation and publication with a resource operation on the directory, such as a checkout being removed. A listener that must wait awaits that operation, then calls `next()`; every other listener calls `next()` at once. A rejection fails this access and leaves the recorded directory unchanged; it is not a fallback.

```ts cordis-catalog
/**
 * Coordinate directory validation and publication with a resource operation
 * on the directory, such as a checkout being removed. A listener that must
 * wait awaits that operation, then calls `next()`; every other listener
 * calls `next()` at once. A rejection fails this access and leaves the
 * recorded directory unchanged; it is not a fallback.
 * @param request - owner, requested path (null validates the current directory), and the access's cancellation.
 * @param next - perform validation and commit.
 * @mode waterfall
 */
'working-directory/access'( request: { agent: Agent; path: string | null; signal: AbortSignal }, next: () => Promise<string>, ): Promise<string>
```

Types: [Agent](core.md)

Source: [`packages/session/working-directory/src/index.ts`](../../packages/session/working-directory/src/index.ts)
<!-- END GENERATED cordis-surface -->
