# Working Directory

English | [中文](working-directory.zh.md)

A Session's active directory is owned by [`dsh-working-directory`](../../packages/session/working-directory/README.md). The immutable header identifies the original project; `workspace-root/change` records each move of the directory used by later directory-based operations. The generated [persistence catalog](../persistence-catalog.md) owns the event declaration.

## Directory selection

`ctx.workingDirectory.get(session)` reads the logged value. `ensure(agent)` validates it and restores the original project when the directory disappeared; the restore keeps the execution host the Session selected. `set(agent, path, signal?, host?)` validates and records a move that a Host operation chose, such as worktree creation, the forge panel, or an SDK request, and the execution host selection that operation made. `setHost(agent, host, signal?)` records a selection alone and keeps the directory. Both record the host as given, without checking that it is registered or that the Session may use it; the model has no tool that moves the directory. `ensure`, `set`, and `setHost` of one Session run one at a time in call order, and each passes through `working-directory/access`, whose request names the execution host the access would select, so a listener can refuse the access. Sessions without a header directory use the configured runtime fallback; an unavailable fallback produces an error.

`get` is the one read of a Session's directory: relative paths resolve from it, and it is the workspace root for everything that follows the Session's checkout. Every change the service records is a `workspace-root/change`, and the service is that event's only writer. A log written while the model could move the directory holds `working-directory/change` events, which have no writer now. The service ignores them: such a Session resumes in its original project, or in the directory of its last `workspace-root/change`.

`host(session)` reads the execution host that the last `workspace-root/change` selected, or nothing while calls run on the local host; the record selects a checkout, not a directory. Plugins that must read the same files the Agent's tool calls touch, such as project instruction and skill discovery, take the checkout from it. Host-wide files, such as the user-global instruction chain and installed skills, stay on the local host, except that the files of the selected host's home join or replace them while `ctx.execHostPolicy` reports that the model cannot switch hosts.

Changes are local to one Session. Relative filesystem operations, newly started processes, instruction discovery, skills, and file completion use the active directory. The sandbox `workspace-write` boundary, the Files tree and directory listings, and the change summaries follow it too. Existing terminals and persistent shells retain their own directories. Project membership remains anchored to the original project.

## Model context

[`dsh-working-directory-context`](../../packages/context/working-directory-context/README.md) validates the directory through `ensure` before each prompt assembly. By default, the model sees the directory in user-context snapshots even when optional runtime context is disabled. A preset can mark the directory optional to omit it when that context is disabled. While `ctx.execHostPolicy` reports that the model cannot switch hosts and the Session selected an execution host, the snapshot names that host's directory instead. A committed change of the directory attempts to queue a notice through the ordinary Agent inbox unless it leaves the Session's tool calls on an execution host, and a change of the selection alone queues none; cancellation or disposal can discard notices before request admission. The directory event survives even when the snapshot omits the directory. Directory context never enters the system prompt.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxworkingdirectory--workingdirectoryservice"></a>

### `ctx.workingDirectory` — `WorkingDirectoryService`

One owner for each Session's directory and its model-visible changes.

A Session works in one directory. Relative paths resolve from it, and it is the workspace root that the write boundary, file views, and discovery follow. Only Host operations move it, through set or the recovery of ensure. The `working-directory/change` events of a log written while the model could move the directory do not move it. The service also records the execution host a Session's tool calls run on, which set and setHost select.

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
 * Read the execution host the Session's last `workspace-root/change` selected, without I/O. Project
 * discovery that follows the Agent's tool calls reads its files there instead of in {@link get}.
 * @param session - Session whose selection is requested.
 * @returns the execution host handle and its absolute directory, or undefined while the local host is
 *   selected.
 */
host(session: Session): { readonly id: string; readonly cwd: string } | undefined

/**
 * Validate the current directory and restore the original project when it disappeared.
 * @param agent - live or unpublished Agent owning the Session.
 * @param signal - cancellation for filesystem inspection.
 * @returns the existing directory; a recovery is committed before fulfillment in one event, which keeps the
 *   execution host the Session selected. A recovery on an execution host queues no notice, because the notice
 *   would report local directories the Session's tool calls do not use. A notice failure is warned without
 *   reverting the committed state.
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
 * @param host - execution host the Session's following tool calls target, recorded as given in the
 *   same `workspace-root/change` as the directory; `null` selects the local host. When omitted, a move
 *   selects the local host and a request for the current directory keeps the selection. The service
 *   checks neither that the host is registered nor that the Session may use it; the caller decides
 *   both. The value applies when the call commits, in call order with the Session's other {@link set},
 *   {@link setHost}, and {@link ensure} calls.
 * @returns the canonical absolute directory, committed before fulfillment. A request that changes
 * neither the directory nor the selection records nothing. One that changes only the selection queues no
 * notice, and neither does a move whose commit leaves the Session's tool calls on an execution host.
 * A notice failure logs a warning and leaves the committed directory available to subsequent requests.
 * @throws {@link WorkingDirectoryError} `WORKING_DIRECTORY_INVALID` for an empty path and
 *   `WORKING_DIRECTORY_NOT_FOUND` when the path is not an existing directory, or the rejection of a
 *   `working-directory/access` listener.
 */
set(agent: Agent, path: string, signal?: AbortSignal, host?: WorkingDirectoryHost | null): Promise<string>

/**
 * Select the machine that one Session's following tool calls run on, and keep its directory. The call is ordered
 * with {@link set} and {@link ensure} of the same Session, reads no file, and queues no notice. It fulfills once
 * the selection is committed in a `workspace-root/change` that carries the Session's directory as recorded; a
 * selection equal to the recorded one records nothing. The call must not be made from a `working-directory/access`
 * listener of the same Session, where it would wait for the access it runs in.
 * @param agent - live or unpublished Agent owning the Session.
 * @param host - execution host the Session's following tool calls target, or `null` for the local host. It is
 *   recorded as given: the service checks neither that the host is registered nor that the Session may use it,
 *   so the caller decides both.
 * @param signal - cancellation before the durable change.
 * @throws the rejection of a `working-directory/access` listener; the reason of `signal` when it aborts before
 *   the change; {@link WorkingDirectoryError} `WORKING_DIRECTORY_UNAVAILABLE` when the service is disposed; or the
 *   inactive-context error of an Agent that was disposed.
 */
async setHost(agent: Agent, host: WorkingDirectoryHost | null, signal?: AbortSignal): Promise<void>
```

Types: [Agent](core.md) · [Session](session.md)

Source: [`packages/session/working-directory/src/index.ts`](../../packages/session/working-directory/src/index.ts)

<a id="working-directory-events"></a>

### `working-directory/*` events

<a id="working-directoryaccess--waterfall"></a>

#### `working-directory/access` — waterfall

Coordinate directory validation and publication with a resource operation on the directory, such as a checkout being removed, and let a listener refuse the execution host an access would select. A listener that must wait awaits that operation, then calls `next()`; every other listener calls `next()` at once. A rejection fails this access and leaves the recorded directory and the selected execution host unchanged; it is not a fallback.

```ts cordis-catalog
/**
 * Coordinate directory validation and publication with a resource operation
 * on the directory, such as a checkout being removed, and let a listener
 * refuse the execution host an access would select. A listener that must
 * wait awaits that operation, then calls `next()`; every other listener
 * calls `next()` at once. A rejection fails this access and leaves the
 * recorded directory and the selected execution host unchanged; it is not
 * a fallback.
 * @param request - owner, requested path (null validates the current directory), the access's cancellation, and
 *   the execution host the access would select.
 * @param next - perform validation and commit.
 * @mode waterfall
 */
'working-directory/access'( request: { agent: Agent path: string | null signal: AbortSignal /** * Execution host the access would select for the Session's following tool calls: `null` for the local * machine, and absent when the access names none. */ host?: WorkingDirectoryHost | null }, next: () => Promise<string>, ): Promise<string>
```

Types: [Agent](core.md) · [Session](session.md)

Source: [`packages/session/working-directory/src/index.ts`](../../packages/session/working-directory/src/index.ts)
<!-- END GENERATED cordis-surface -->
