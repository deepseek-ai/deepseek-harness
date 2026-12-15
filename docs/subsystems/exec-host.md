# Execution hosts

English | [中文](exec-host.zh.md)

The [`dsh-exec-host`](../../packages/experimental/exec-host/README.md) service exposes `ctx.execHosts`: a registry of provider-contributed execution hosts that runs defined functions in them.

## Registry

`ExecHostInfo` contains a provider-owned `ExecHostHandle` and a user-facing `displayName`. Handles are non-empty opaque strings and must be unique in one registry; display names may repeat. Providers register metadata together with an `ExecHostTransport`, retaining connection configuration privately. `list()` returns metadata snapshots; `get(handle)` reads the current registration. The payload-free `exec-hosts/change` event fires after each registration and each effective unregistration, so consumers re-read `list()`. Removing a provider withdraws its execution hosts and closes their connections.

A call that waits for a connection can pass `capabilities()` a progress reporter. The registry delivers what the open reports to every call waiting for it: a stage when the open enters `connect`, `platform`, `node`, `daemon`, `ripgrep` or `start`, and diagnostic log lines, each clipped to 2000 UTF-16 code units, the last of which states why a failed open failed. A transport reports its stages and lines through `ExecHostOpenContext.progress`, and the registry reports `start`. The [execution-host option](../../packages/experimental/client-ui-exec-host/README.md) streams these reports to its connection dialog.

The [single SSH](../../packages/experimental/exec-host-ssh/README.md), [SSH configuration](../../packages/experimental/exec-host-ssh-config/README.md) and [local](../../packages/experimental/exec-host-local/README.md) providers use the same function-execution protocol. SSH configuration discovery composes the single-SSH provider for concrete aliases and follows changes to the configuration files while it is loaded. Both SSH and local transports start a fresh `daemon.js serve --stdio` process for each new connection; reusing a live channel keeps that process.

## Definitions and runs

`define(fn, options)` binds a self-contained function, its result validation and its origin handlers and returns an `ExecHostRunner`. Each call of the runner with an execution host handle, arguments and a signal runs the function at most once: it resolves the handle's current registration, sends the arguments with the hash of the definition's function source and origin method names, adding the definition itself until the connection's daemon holds it, and validates the returned value through the definition's `result`. Defining contacts no execution host. The registry and origin handlers run in dsh. Each run occupies a worker thread of the target execution process, so a function that blocks delays no other run. `ExecHostContext` belongs to that process and supplies its `fs`, `FileSystem`-aligned `files` (`ExecHostContextFiles`), paths, working directory, platform, process execution, signal, limits and typed `origin` methods, and the path of the ripgrep executable its provider supplies, when there is one. Origin calls are restricted to the active run and its owning connection.

Arguments, results and origin values are `ExecHostValue`s copied by structured clone, so they may carry binary data as `Uint8Array`, `undefined`, dates, maps and sets. `limits.maxMessageBytes`, on the registry and in `ExecHostContext`, bounds each encoded message; the registry splits messages larger than a frame automatically. A run whose function throws fails with `EXEC_HOST_RUN_FAILED`, and its `ExecHostError.remote` holds the thrown error's name, message and string code.

## File copies

Trusted host plugins can call `ctx.execHosts.copy()` to upload or download one regular file without defining or running a function. A provider can copy the file directly; otherwise the registry uses a second authenticated daemon connection per execution host, which later copies reuse, not the execution RPC connection. See [file copy requirements](../../packages/experimental/exec-host/README.md#copy-one-file) for paths, cancellation and failure handling.

## Handshake

Every connection starts with an `auth` request the registry sends and the daemon answers. The request carries the host's `protocol` (`{ major, minor }`), the capabilities it requires of the daemon, its own package version, the accepted authentication mechanisms and the connection's limits. The reply carries the daemon's protocol, its capability list and `ExecHostCapabilities`. This release speaks protocol 1.0, which defines no capability names, so both lists are empty. Each message drops a field the receiving release does not know, so a `minor` addition never breaks a connection. The verdict is fixed for the connection: an unequal protocol `major`, or a daemon missing a capability the host requires, closes it with `EXEC_HOST_PROTOCOL_UNSUPPORTED`, whose message names both versions and protocols, the missing capabilities, the daemon's absolute path and the action.

## Sandbox policy

A run carries a `SandboxExecutionPolicy` from `@deepseek-ai/dsh-sandbox` as its `sandbox` option, with absolute paths on the target machine; absent means `danger-full-access`. `capabilities(handle, { signal })` reports `ExecHostCapabilities`, negotiated in the handshake and cached per connection: the daemon's `platform`, its `cwd`, its canonical `home` directory, and its `ExecHostSandboxCapability`, whose `runners` list the usable `bwrap` or `landlock` runners in preference order and whose `enforcement` is `full` exactly when one is usable and `none` otherwise. A daemon that reports `none` still runs a confined mode: its file guard fences the run's writes, and each command the run starts fails with `SANDBOX_UNAVAILABLE`, naming the mode and the platform, instead of running unconfined.

`ExecHostSandbox` reports the run's policy read-only — `mode`, `enforcement`, `workspaceRoot`, `additionalWritableRoots` and `canWrite(absolutePath)` — so a run cannot widen it. `host.fs` resolves the real path of every write-class operation and refuses a target outside the policy's writable roots with `SANDBOX_DENIED`, so a path that escapes through `..`, a symlink or a hard link is refused by where it really is; reads stay unrestricted, as locally. Each `exec` result carries `ExecHostExecSandbox`: the run's `mode`, the runner's `enforcement` when it wrapped the command, and `denied` when that command's own failure was a refused file effect. A runner that cannot start the command rejects the exec with `SANDBOX_UNAVAILABLE` rather than running it unconfined.

The registry owns the execution protocol and caches one RPC connection per registration; transports own execution-process startup and shutdown. Unsent work can reconnect once; sent runs are never replayed. Cancellation and connection failures do not roll back completed effects. A run in progress never switches to a replacement registration sharing its handle. The [package reference](../../packages/experimental/exec-host/README.md) owns execution restrictions, trust mechanisms, cancellation and error semantics.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxexechosts--exechostregistry"></a>

### `ctx.execHosts` — `ExecHostRegistry`

Owner of execution host registrations and of each execution host's daemon connections: one for runs, and one for copies that need the daemon. A connection opens on the first call and reopens on the next call after it closes; runs in flight when it closes fail and are never replayed. Providers contribute metadata and transports; the registry uses one common execution protocol for all of them.

```ts cordis-catalog
/**
 * Admit a provider identifier without interpreting its format.
 * @param value - non-empty stable identifier chosen by the provider.
 * @returns the branded registry key.
 */
handle(value: string): ExecHostHandle

/**
 * Contribute an execution host and its connection capability. Emits `exec-hosts/change` once registered.
 * @param info - provider-owned handle and user-facing display name.
 * @param transport - opens channels to this execution host's execution process.
 * @returns a disposer that removes this registration, closes its connection and emits `exec-hosts/change`;
 * later calls do nothing.
 */
register(info: ExecHostInfo, transport: ExecHostTransport): () => void

/**
 * Snapshot the public metadata of current provider contributions.
 * @returns metadata without connection settings or execution objects.
 */
list(): readonly ExecHostInfo[]

/**
 * Read the current registration's public metadata.
 * @param handle - provider-owned execution host identifier.
 * @returns its handle and display name; throws when the execution host is unavailable.
 */
get(handle: ExecHostHandle): ExecHostInfo

/**
 * Copy one regular file without an execution run. The provider's native operation, if available, takes precedence
 * over the execution host's reusable copy connection. A failed or cancelled copy is never retried and its destination must not be used.
 * This is for trusted host callers; it does not apply a run's sandbox policy.
 * @param handle - provider-owned execution host identifier.
 * @param request - absolute paths; the destination must be absent in a caller-owned directory.
 * @param options - cancellation, optional transport trust confirmation, bandwidth limit, compression and progress.
 * @returns the file's absolute path on the execution host, once the copy succeeds.
 */
async copy(handle: ExecHostHandle, request: ExecHostCopyRequest, options: ExecHostCopyOptions): Promise<ExecHostCopyResult>

/**
 * Read what one execution host's daemon reports about itself: its platform, its working directory, its canonical home
 * directory, and its sandbox capability. Opens or reuses the execution host's connection, so the facts are those of
 * the daemon serving this registration; a daemon that goes idle and restarts reports the facts of its replacement.
 * @param handle - provider-owned execution host identifier.
 * @param options - cancellation while the connection opens, and an optional reporter that receives the open's
 * progress while this call waits for it: first the stage an open already in flight is in, then every stage and
 * diagnostic line. A call that reconnects after the daemon hung up reports the second open as well, and a reporter
 * that throws is logged without affecting the open.
 * @returns the daemon's platform, working directory, canonical home directory, and sandbox capability.
 * @throws {ExecHostError} `EXEC_HOST_UNREACHABLE` when the daemon cannot be reached, `EXEC_HOST_DISPOSED`
 * after disposal, and a transport's own `HarnessError`.
 */
async capabilities( handle: ExecHostHandle, options: { readonly signal: AbortSignal; readonly progress?: ExecHostOpenProgressReporter }, ): Promise<ExecHostCapabilities>

/**
 * Define `fn` for execution processes; each run names its execution host. Only its source text and the names of its origin
 * handlers are sent, so `fn` must be a self-contained function or arrow expression without host closures. The type
 * of `fn`'s first parameter determines the arguments of each call. Arguments, results and origin values are copied
 * by structured clone; values it cannot copy, such as functions, fail their run. The own property names of
 * `options.handlers`, read here once, are the `env.origin` methods; names added to the object later are neither
 * exposed nor served, while an origin call looks its handler up on the object when it arrives. The handlers' types
 * determine `env.origin` parameter types and awaited result types. Handlers serve every call and receive only
 * parameters from the function, so host state that belongs to one call, such as a tool call's background job,
 * needs a definition made for that call. Defining neither contacts an execution host nor requires a registration.
 * @param fn - daemon-side code receiving each call's arguments and the daemon context.
 * @param options - result validation and host handlers.
 * @returns a function that runs `fn` at most once per call.
 */
define<A extends ExecHostValue, T, H extends ExecHostHandlers = Record<never, never>>( fn: ExecHostFunction<A, NoInfer<H>>, options: ExecHostDefineOptions<T, H>, ): ExecHostRunner<A, T>
```

Source: [`packages/experimental/exec-host/src/index.ts`](../../packages/experimental/exec-host/src/index.ts)

<a id="exec-hosts-events"></a>

### `exec-hosts/*` events

<a id="exec-hostschange--emit"></a>

#### `exec-hosts/change` — emit

The set of registered execution hosts changed. Fires once per registration and once per effective unregistration, after `list()` and `get()` reflect the change; a removed registration's connection is already detached and closing. Payload-free: listeners re-read `list()`. Listener failures are logged and do not undo the change.

```ts cordis-catalog
/**
 * The set of registered execution hosts changed. Fires once per registration and once per effective
 * unregistration, after `list()` and `get()` reflect the change; a removed registration's connection is
 * already detached and closing. Payload-free: listeners re-read `list()`. Listener failures are logged
 * and do not undo the change.
 * @mode emit
 */
'exec-hosts/change'(): void
```

Source: [`packages/experimental/exec-host/src/index.ts`](../../packages/experimental/exec-host/src/index.ts)
<!-- END GENERATED cordis-surface -->
