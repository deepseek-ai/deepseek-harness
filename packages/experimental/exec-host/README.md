---
description: "Run self-contained functions on provider-contributed execution hosts, with typed origin callbacks."
kind: "package-reference"
---

# @deepseek-ai/dsh-exec-host

English | [中文](README.zh.md)

## Summary

Run a tool's file and process operations on a selected execution host while its state and result formatting stay in the originating dsh. Functions receive filesystem and process APIs plus typed callbacks to the origin. A run may carry a sandbox policy. Trusted host plugins can also copy one file to or from an execution host without running a function. SSH, SSH config discovery and local providers are available separately. This capability is experimental and requires explicit composition; existing tools keep their current execution providers.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the registry and one or more providers, then define each function once and run it with a provider-owned handle. Execution-host handles are opaque identifiers; display names are user-facing labels and may repeat.

### Configuration

```yaml
- name: '@deepseek-ai/dsh-exec-host'
- name: '@deepseek-ai/dsh-exec-host-ssh'
  config:
    handle: ssh-build
    displayName: Build machine
    host: build-box
```

The dependency-free `lib/daemon.js` bundle is exported as `./daemon.js` and requires Node `^24.22.3 || >=26.13.1`. The [single SSH provider](../exec-host-ssh/README.md) installs a missing daemon at remote `~/.cache/dsh/daemon/daemon-<protocol major>.js` by default, which is `daemon-2.js` for protocol major 2; optional `daemonPath` selects another absolute path. Its documentation defines verification, reuse and replacement rules, and how it uses the `rg` on the destination's `PATH` or installs the pinned ripgrep beside the daemon. The [SSH config provider](../exec-host-ssh-config/README.md) and [local provider](../exec-host-local/README.md) contribute execution hosts independently. Providers that install binaries on a destination share `BOOTSTRAP_RELEASES` from the `@deepseek-ai/dsh-exec-host/bootstrap-releases` export: the pinned Node and ripgrep releases, with the artifact and checksums of each target's build. Mirror and registry base URLs stay in each provider's configuration.

| Registry field | Default | Meaning |
|---|---|---|
| `maxFrameBytes` | 1 MiB | Largest frame; a larger message travels as several frames, which interleave with other messages' frames |
| `maxMessageBytes` | 64 MiB | Largest encoded message: a run's source, arguments and method names, its result, or one origin call or result; also sizes the output tails `exec` keeps |
| `maxPending` | 64 | Outstanding runs and outstanding origin calls per connection; a connection's runs occupy at most this many daemon worker threads |
| `cancelGraceMs` | 10000 | Time to answer a cancelled run before closing its connection; the daemon terminates a cancelled run still running after half of it, and its answer also waits up to `killGraceMs` for the run's `exec` process groups; a value not above `killGraceMs` closes the connection first and reports the run's outcome as unknown |
| `killGraceMs` | 2000 | Time between SIGTERM and SIGKILL for remaining execution-process groups |
| `connectTimeoutMs` | 60000 | Connection and handshake deadline, excluding human trust confirmation |

Both byte limits are at least 1024, and `maxFrameBytes` is at most `maxMessageBytes`. The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-exec-host) owns the exhaustive field reference.

<a id="registry-and-execution"></a>
### Registry and execution

A provider registers `{ handle, displayName }` together with an `ExecHostTransport`, using `ctx.effect(() => ctx.execHosts.register(info, transport))`. `ctx.execHosts.handle(value)` admits a non-empty identifier without interpreting its format. Duplicate handles fail; display names need not be unique. `list()` returns public metadata snapshots, and `get(handle)` returns the current registration's metadata. Connection details stay with the provider.

The payload-free `exec-hosts/change` event fires once per registration and once per effective unregistration, after `list()` and `get(handle)` reflect the change. Consumers that show execution hosts, such as a host picker, re-read `list()` when it fires. A listener runs synchronously and may register or run execution hosts; a failing listener is logged and does not undo the change.

A call that waits for a connection can observe its open: `capabilities(handle, { signal, progress })` accepts a reporter with `stage(stage)` and `log(level, message)`. The registry hands each transport the same kind of reporter as `ExecHostOpenContext.progress` and delivers every report to the calls waiting for that open; a call that joins an open in flight first receives the stage the open is in, and a call that joins a connection already open receives nothing. A stage is one of `connect`, `platform`, `node`, `daemon`, `ripgrep` or `start`, reported when the open enters it: the transport reports its own stages and may omit one, and the registry reports `start` before it authenticates the daemon. A log line has the level `info`, `warn` or `error` and is clipped to 2000 UTF-16 code units without splitting a surrogate pair; a failed open reports its error message as the last line. A call that reconnects after the daemon hung up before its handshake reports the second open as well. A reporter that throws is logged and does not affect the open.

`ctx.execHosts.define(fn, options)` binds a function, its result validation and its origin handlers and returns an `ExecHostRunner`. The origin method names are the own property names of `options.handlers` when defining; names added to that object later are neither exposed nor served, while each origin call looks its handler up on the object when the call arrives. Calling the runner with an execution-host handle, arguments and `{ signal }` runs the function at most once on that execution host. Defining contacts no execution host and requires no registration, so a definition made when a plugin loads serves every later call on every execution host. The registry reuses one connection per registration and opens different execution hosts independently. Unregistering a provider removes its metadata and closes its connection. A later call of the same definition with the same handle resolves the handle's new registration; a run already in progress never switches to a replacement registration.

```ts
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-exec-host'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'

export const inject = ['execHosts', 'tools']

export function apply(ctx: Context): void {
  const readPaths = new Set<string>()
  const readFile = ctx.execHosts.define(async ({ path }: { path: string }, host) => {
    const text = await host.fs.readFile(path, 'utf8')
    const first = await host.origin.markRead(path)
    return { text, first }
  }, {
    result: z.object({ text: z.string(), first: z.boolean() }),
    handlers: {
      markRead: (path: string) => {
        const first = !readPaths.has(path)
        readPaths.add(path)
        return first
      },
    },
  })
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'read_exec_host',
    description: 'Read a file on the build execution host.',
    parameters: { path: { type: 'string', required: true } },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true }, first: { type: 'boolean', required: true } } },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    execute: (args, exec) => readFile(ctx.execHosts.handle('ssh-build'), { path: args.path }, { signal: exec.signal }),
  })))
}
```

A run may carry a `SandboxExecutionPolicy` from `@deepseek-ai/dsh-sandbox` as its `sandbox` option, with absolute paths on the target machine; absent means `danger-full-access`, and `sessionId` stays on this host. `ctx.execHosts.capabilities(handle, { signal })` opens or reuses the execution host's connection and reports what its daemon provides: the daemon's `platform`, its `cwd`, which is the workspace root a call that names no directory should use, its canonical `home` directory, and its `ExecHostSandboxCapability`, whose `runners` list the usable `bwrap` or `landlock` runners in preference order and whose `enforcement` is `full` exactly when one of them is usable. A daemon that reports `none` still runs a confined mode: its file guard fences the run's writes, and each command the run starts fails with `SANDBOX_UNAVAILABLE`, naming the mode and the platform, instead of running unconfined.

The registry and handlers run in the originating dsh process. Only the function's source and the handler names, which `define` reads and hashes once, and each call's arguments travel to the execution process. `ExecHostContext` provides that process's `fs`, `FileSystem`-aligned `files` (`ExecHostContextFiles`, backed by `@deepseek-ai/dsh-util-file-operations` over the fenced `host.fs` and `host.sandbox`), `path`, `cwd`, `platform`, `sandbox`, shell-free `exec`, `signal`, `limits` and `origin`, and `ripgrep`, the absolute path of the ripgrep executable the daemon was started with, which is absent when its provider supplied none. `host.sandbox` reports the run's policy read-only — its `mode`, `enforcement`, `workspaceRoot`, `additionalWritableRoots` and `canWrite(path)` — and `host.fs` fences every write-class operation by that policy: the guard resolves the target's real path first, so a path outside the writable roots is refused with `SANDBOX_DENIED` even when it escapes through `..`, a symlink or a hard link. Reads stay unrestricted, and `danger-full-access` skips the check. A function must reference only its arguments, `ExecHostContext` and the globals of its `node:vm` context. Each run gets a fresh context in a worker thread, without `require`, `import` or `process`; besides JavaScript built-ins, the context supplies `setTimeout`, `clearTimeout`, `setInterval`, `clearInterval`, `queueMicrotask`, `Buffer`, `TextEncoder`, `TextDecoder`, `URL`, `URLSearchParams`, `structuredClone`, `AbortController`, `AbortSignal`, `atob`, `btoa` and `performance`. These utilities, the function's arguments and the values that `host` returns come from the worker's realm, so `instanceof` checks against the context's own intrinsics, such as `Uint8Array`, can be false for their objects. A worker serves its runs one at a time, and every run on it shares the same worker-realm objects, such as `Buffer`, `URL`, `host.fs` and `host.path`; a function that modifies them, for example by assigning a property, changes them for the worker's later runs. Timers that the run starts with `setTimeout`, `setInterval` or `AbortSignal.timeout` and that are still pending when the run ends never fire. The context also supplies a no-op `__name` for esbuild `keepNames`; other emitted helpers must be self-contained.

The type of the function's first parameter fixes each call's arguments; interfaces work as well as type literals, and an unannotated parameter accepts any `ExecHostValue`. The own methods of `host.origin` come from the definition's `handlers`, which serve every call and receive only the parameters the function sends. Host state that belongs to one call, such as a tool call's background job, therefore needs a definition made for that call; defining per call only reads the handler names and hashes the function source with them, and definitions with identical source and handler names in the same order share a connection's definition cache. The methods' parameter and awaited result types are inferred; detached calls work without a receiver. Annotate every inline handler parameter, including `signal: AbortSignal` when used, so TypeScript can infer handlers before checking the function. A `void` return annotation permits discarded values in TypeScript, so its call result is `ExecHostValue`. Handlers receiving untrusted input accept `unknown` and validate it themselves.

Arguments, results, origin parameters and origin results are `ExecHostValue`s, copied by structured clone over the connection and between the execution process's threads. Besides plain objects, arrays and primitives other than symbols, they may contain `Uint8Array` and other typed arrays, `undefined`, `Date`, `RegExp`, `Map`, `Set`, `bigint` and errors, which keep only their message, stack, cause and a standard name such as `TypeError`. Class instances arrive as plain objects, and a `Buffer` arrives as a `Uint8Array`. Omitted parameters and undefined results remain `undefined`. A value that structured clone cannot copy, such as a function, fails its message before anything is sent: arguments fail the call with `EXEC_HOST_REQUEST_REFUSED`, a result fails it with `EXEC_HOST_RUN_FAILED`, and origin parameters or handler results reject the origin call inside the function.

Each encoded message must fit `maxMessageBytes`; a larger one is refused before sending, with the same failures as a value that cannot be copied, and the connection stays open. Callers split larger data across several runs or origin calls: `ctx.execHosts.limits.maxMessageBytes` reports the limit to callers, and `host.limits.maxMessageBytes` to functions. Binary data counts its byte length; strings count at most two bytes per UTF-16 code unit. The registry sends messages larger than `maxFrameBytes` as several frames, so callers never handle frames.

`pnpm run verify-exec-host-functions` statically checks repository production definitions without running their callbacks. Call `define` directly with an inline function or a named function whose implementation the check can resolve. Pass host values as run arguments or use `env.origin` handlers instead of capturing host bindings.

### Cancellation and failures

Aborting a call's signal aborts its origin handlers immediately and sends cancellation to the execution process, which aborts the function's context signal and terminates its `exec` process groups. Returning or throwing from the function aborts its context signal, ends remaining origin calls and terminates remaining `exec` process groups. Completed effects are never rolled back. If a cancelled function has not stopped within half of `cancelGraceMs`, the execution process terminates its worker thread and answers the cancellation, so the connection and its other runs continue. The daemon answers every run, cancelled or not, only once each `exec` process group the run started has ended; ending a remaining group takes SIGTERM and, `killGraceMs` later, SIGKILL. A daemon that does not answer a cancellation within `cancelGraceMs` loses its connection.

A call rejects with the abort reason as soon as its signal aborts. A call that passes `awaitStop: true` waits for the daemon's answer instead: it rejects with `EXEC_HOST_RUN_STOPPED` once every process the run started has ended, resolves with the result when the run finished before the cancellation reached it, and rejects with `EXEC_HOST_OUTCOME_UNKNOWN` when the connection ends before the daemon answers. Such a call cancelled before its run was sent, while connecting or before its request left, rejects with `EXEC_HOST_RUN_STOPPED`, because nothing ran.

`exec` returns exit code, signal, stdout and stderr, including non-zero exits. It reads a command's output until the command exits: each stream keeps its last `floor((maxMessageBytes - 4096) / 4)` bytes, so a result that returns both streams fits one message, and `stdoutTruncated` or `stderrTruncated` reports that earlier bytes were discarded. Without `input`, a command's standard input is the null device. Only the run's cancellation or end, or the connection closing, ends a command early. The run's result must also fit `maxMessageBytes`. Each call validates the returned value through the definition's `result`. `ExecHostError` codes distinguish unreachable execution hosts, unknown outcomes after disconnection, runs stopped after a cancellation, refused requests, execution failures, invalid results and disposed registries, and `SANDBOX_UNAVAILABLE` reports a command this execution host cannot confine under the run's policy. A file operation the run's policy refuses fails the run with `EXEC_HOST_RUN_FAILED` and `remote.code` set to `SANDBOX_DENIED`, naming the operation, the path, the mode and the writable roots that would have allowed it. A connection lost before sending is reopened once; a sent run is never replayed. Provider `HarnessError`s pass through. A call's `confirm` option lets a waiting caller answer transport trust questions; confirmation time does not count toward the connection deadline.

When the function throws, the run fails with `EXEC_HOST_RUN_FAILED`, the thrown error's message, and `remote` holding its `name`, `message` and string `code`, such as an errno name like `ENOENT` or a `HarnessError` code. A worker thread that fails or exits during the run, and a daemon that cannot send a result, report that failure in `remote` instead. An origin call whose handler throws rejects inside the function with an error carrying the handler error's `name`, `message` and `code`.

<a id="copy-one-file"></a>
### Copy one file

Trusted plugins in the dsh host process can call `ctx.execHosts.copy(handle, { direction, localPath, remotePath }, { signal, confirm?, maxBytesPerSecond?, compression?, onProgress? })`. Use `direction: 'upload'` to copy from the dsh host to the execution host or `direction: 'download'` for the reverse. Use absolute paths in each machine's native syntax. Choose a destination in a directory you own. Verify that the source is a regular file and that the destination does not exist; the provider may not check these preconditions. Copying does not use `define`, apply a run's sandbox policy, or change existing filesystem tools.

A failed or cancelled copy can leave the destination absent, partial, or complete. Use the destination only if the copy succeeds; `copy()` then resolves with `{ remotePath }`, the file's absolute path on the execution host. The registry never retries a failed copy. To retry, choose a fresh destination or remove the file left by the failed copy. The registry limits concurrent copies to `maxPending` across all registrations, separately from the RPC request limits.

Pass `signal` to cancel or set a transfer deadline. A copy can use `confirm` for transport trust questions. If set, `maxBytesPerSecond` must be a positive integer in bytes per second; omit it for no requested rate limit. `compression: true` permits provider-specific compression; the daemon fallback uses Zstandard. Omission or `false` requests an uncompressed transfer. `onProgress(bytesTransferred)` receives the cumulative count of file bytes transferred so far, before compression. Reports are best effort and a provider may send none, so use the destination only after `copy()` succeeds. The callback must not throw.

An optional provider `copy` method takes precedence. It returns `'copied'` on success or `'unsupported'` only before attempting the transfer. If the method is absent or returns `'unsupported'`, the registry uses a second daemon connection for that execution host, apart from its execution connection. The first such copy opens and authenticates it exactly as a run opens the execution connection, and later copies reuse it until it closes; a failure to open it is reported as `EXEC_HOST_UNREACHABLE`. Each copy starts with one `copy` frame. File bytes do not use the execution connection or count toward `maxMessageBytes`, and a failed or cancelled copy leaves the execution connection usable.

### Execution daemon

The standalone build starts with `// dsh-exec-host-daemon ` followed by the JSON fields `version`, `protocol`, `capabilities` and `node`, taken from the execution-host package version, the protocol version (`{ major, minor }`), the capabilities the daemon implements and the repository Node engine range. A protocol `major` change alters existing messages and both ends must share it; a `minor` change only appends capability names, so a peer ignores the ones it does not know. This release speaks protocol 2.0 and lists no capabilities. Providers can inspect this first line without executing the daemon; the SSH provider also verifies the complete bundle's SHA-256 digest.

`node daemon.js serve --stdio` serves one connection on standard input/output. The entry accepts only `serve --stdio`, with optional `--auth-timeout-ms` and `--ripgrep <absolute path>`, which names the executable that runs read as `host.ripgrep`. Both SSH and local providers start a fresh daemon for each new connection; reusing a live channel keeps the same process. The daemon has no resident listener or state shared across connections.

The daemon runs each connection's functions on a pool of worker threads. A run occupies one worker and returns it when the run settles, so the pool grows to the connection's peak concurrency, which `maxPending` bounds; a terminated worker counts until it exits, so the pool can briefly hold more. Closing the connection ends every worker. A function that blocks its thread therefore delays no other run. An exception that no code catches, such as one thrown in a timer callback, fails the run its worker is serving, which can be a later run when a finished run left code pending on that worker; between runs, the worker reports it on the daemon's standard error and keeps serving. A worker that fails or exits during a run fails only that run and is retired, and a run that finds no idle worker starts a new one. `exec`, its process-group cleanup and origin calls stay on the daemon's main thread. The daemon discards what a worker writes to `process.stdout`, because the daemon's standard output carries the protocol; code that writes to file descriptor 1 directly, for example through `/dev/stdout`, corrupts the connection.

Each run names its definition, which consists of the function source and its origin method names, by the SHA-256 hash of the JSON encoding of `[source, methods]`; equal sources with different handler names are therefore different definitions. The registry includes the definition in a connection's runs until the daemon has answered one of them; the daemon verifies the hash of every definition it receives, keeps the definition until the connection closes, and refuses a run that names an unknown hash. Each worker compiles a definition's source once and evaluates it in a fresh context for every run. A new connection, including one opened after a daemon exits, receives each definition again.

The `auth` request opens every connection. Until it succeeds, a daemon accepts only that request, sent whole or in parts, and its cancellation; any other frame closes the connection. The request names the host's protocol `{ major, minor }`, the capabilities the host requires of the daemon (none in this release), its own package version for refusal messages, and the mechanisms and limits of the connection. The reply names the daemon's protocol and capability list, its identity — package version, Node version, platform and artifact path — and what it can enforce. Each direction drops a field it does not know, so a release that appends one still connects. The verdict is fixed for the connection: both ends require an equal protocol `major` and every required capability, and a capability list is read from the handshake rather than asked for again. A daemon that cannot serve the handshake refuses it with `EXEC_HOST_PROTOCOL_UNSUPPORTED`; the registry reports that code with both versions and protocols, the missing capabilities, the daemon's absolute path and the action.

The reply also reports the daemon's `platform`, its working directory, its canonical home directory, and what it can enforce, and the registry caches those facts for the connection's lifetime. A run's policy resolves on the daemon before its worker exists, and the run's file guard fences every write under `read-only` and `workspace-write` whether or not a runner is usable there. Every `exec` call of a confined run is wrapped by the selected runner — `bwrap` on Linux, from the profile `@deepseek-ai/dsh-util-bwrap` builds for `dsh-sandbox-local` too — so a command runs confined on that machine exactly as it would locally. Each `exec` result reports `sandbox`: the run's `mode`, the runner's `enforcement` when it wrapped the command, and `denied`, which is true when that command's own failure was a file effect the runner refused. On a daemon without a usable runner, and when the runner cannot start the command, the `exec` rejects with `SANDBOX_UNAVAILABLE` and never falls back to running it unconfined.

The `transport` authentication mechanism trusts the channel supplied by the provider. SSH authenticates the user and destination; the local provider owns the child process and its pipes. Callers must trust the provider, daemon files and execution machine. A network transport must authenticate its channel before using this mechanism.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Providers own discovery, daemon startup and shutdown, and any mechanism that keeps an execution process alive. The registry owns metadata, cached connections and the common symmetric request peer. Every connection authenticates before accepting runs. Every run sends a definition hash, the definition until the connection holds it, and arguments; a definition holds the function source and its origin-method names, and the execution process constructs those methods as RPC calls. Inside the execution process, values cross between the main thread and a worker by `postMessage` structured clone, and errors cross as their `name`, `message` and string `code`. Origin handlers are scoped to both their run and its owning connection.

Each frame is a 4-byte big-endian length followed by a `node:v8` encoding. Before decoding, the receiver reads the encoding's V8 serialization format version and closes the connection with both versions if it is newer than the receiver supports; the decoded frame is then validated. A request, `copy`, result or error whose encoding exceeds `maxFrameBytes` travels as `part` frames carrying its request id, direction, total size and one slice. Every part but a message's last carries at least 1024 bytes minus the part frame's own fields. The sender queues each part after the previous one is written, so other messages' frames interleave; the receiver checks the total size against `maxMessageBytes` and decodes the reassembled message. A peer sends messages as parts only while their sizes together fit `maxMessageBytes`; a further one waits in order until earlier ones leave room, while messages that fit one frame never wait for room and queue only behind one part of each message in flight. The receiver keeps at most `maxMessageBytes` of partially received messages and closes the connection on a peer that sends more at once. Error frames carry the thrown error's `name`, `message` and string `code`.

A `copy` frame of the same format starts a file copy as a request. It carries the request id, the `direction` (`upload` or `download`), the remote `path` and the transfer `options`; no other frame names the copy direction. File bytes then travel in `stream` frames, each carrying its request id, a `reply` flag for bytes the serving peer sends back, and `data`. A sender sizes `data` to at most 64 KiB and so that the whole encoded frame fits `maxFrameBytes`; the receiver consumes each frame as it arrives, so a file can exceed `maxMessageBytes`. Empty `data` ends the stream. The sender can send no more than 32 frames before the receiver returns credit in a `credit` frame. A `stream` or `credit` frame of a copy that has ended is ignored. Copy uses the ordinary `result`, `error` and `cancel` frames. A copy succeeds once its stream has ended, the serving peer has answered with `result`, and the requester's file I/O has completed.

Requests have per-peer identifiers and cancellation accounting. A request cancelled before any of its frames was sent rejects at once and frees its slot. Cancelling a sent request stops sending its remaining parts and retains its pending slot until the peer answers. A peer that receives the cancellation drops the partial request and answers with an error, or stops sending its answer's remaining parts and reports the cancellation instead. The requester drops the answer's parts, unless the request waits for its answer after the cancellation, as an `awaitStop` run does; that answer then settles the request. Closing a connection drops every partially received message. Invalid frames, pending-limit violations or disconnected streams close the peer and reject its pending work. A result that cannot be encoded or exceeds `maxMessageBytes` fails its request visibly. A new connection starts a separate daemon; the registry never replays a sent run.

| File | Owns |
|---|---|
| [`src/index.ts`](src/index.ts) | Registry metadata, definitions, connections and origin dispatch |
| [`src/types.ts`](src/types.ts) | Execution-context and transport interfaces |
| [`src/handle.ts`](src/handle.ts) | Provider-owned branded handles |
| [`src/protocol.ts`](src/protocol.ts) | Symmetric request peer, frame splitting and validation |
| [`src/daemon.ts`](src/daemon.ts) | Worker pool, definition cache, `exec` and process cleanup |
| [`src/sandbox.ts`](src/sandbox.ts) | Runner selection, run-policy resolution, the `exec` wrap and its denial classification |
| [`src/worker-loop.ts`](src/worker-loop.ts) | Run evaluation, timers and base utilities in a worker thread |
| [`src/worker-entry.ts`](src/worker-entry.ts) | Worker-thread entry point for TypeScript source runs |
| [`src/daemon-entry.ts`](src/daemon-entry.ts) | One stdio connection and daemon options |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Execution host subsystem](../../../docs/subsystems/exec-host.md) — public service reference.
- [SSH provider](../exec-host-ssh/README.md) — one configured destination.
- [SSH config provider](../exec-host-ssh-config/README.md) — concrete OpenSSH aliases.
- [Local provider](../exec-host-local/README.md) — a managed local execution process.
- [SSH filesystem/process providers](../../ssh/README.md) — Session-wide execution-provider replacement.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the tools calling defined functions; those tools own model schemas, rendered output and logged results. A refusal this package produces — `SANDBOX_UNAVAILABLE` for a command the execution host cannot confine, or a `SANDBOX_DENIED` write that names the path, the mode and the writable roots — reaches the model only as the failure text a tool renders for the call. This package adds no prompt section, model tool or Session event.

#### KV Cache effect

None; this package neither assembles nor sends model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **`node:vm` separates globals, not permissions.** A function reaches the target machine through `host.fs` and `host.exec` only, and the run's policy fences exactly those two faces; code that found another channel into the daemon would not be fenced.
- **Confinement needs a usable runner on the target.** The daemon artifact carries only runners that are a program plus argv, so it confines commands with `bwrap` on Linux and cannot carry the Landlock launcher, the macOS profile or the Windows ACL runner. Under a confined mode on another platform, or on a Linux host whose bubblewrap cannot create the profile, file operations still run behind the file guard, but every command fails with `SANDBOX_UNAVAILABLE`; `danger-full-access` runs there normally.
- **The file guard and the run's commands grant different temp areas.** Under `workspace-write`, `host.fs` writes only inside the policy's workspace root and additional writable roots, while a confined command also gets the bwrap profile's ephemeral `/tmp`. The guard is a policy check over the paths a run names, not a kernel boundary: a command's own writes are the kernel's to refuse, and reads are never fenced.
- **A confined policy cannot widen at run time.** Escalation stays with the tool that owns the approval: a run's `host.sandbox` is read-only, and a widened retry is a new run with a wider policy.
- **No shipped tool or profile consumes this capability.** Existing tools keep their current filesystem and subprocess services.
- **No remote process supervisor.** The daemon uses Node standard-library APIs and ends its workers and `exec` process groups only after it observes its connection close. A network failure that SSH does not report to the remote daemon leaves them running; a daemon killed with `SIGKILL` leaves its `exec` process groups running.
- **Frames use the `node:v8` serialization format, whose version follows the V8 runtime rather than the Node.js version.** Current stock Node 24 and 26 write format version 15, while Node 27 and Electron 43 and later write 16, and peers with different format versions cannot connect. Each peer checks the version before decoding and closes the connection with an error naming both format versions.
- **Split messages are sent in order.** A message close to `maxMessageBytes` makes every later message larger than one frame in the same direction wait until it is sent.
- **Definitions are cached per connection.** Every new connection receives each definition again, and its daemon keeps every definition it receives until the connection closes. There is no connection heartbeat. Callers supply cancellation for stalled work; completed effects are never rolled back.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Protocol tests launch the daemon's TypeScript source over stdio: `daemonLaunchArgv` starts it through the tsx hook pinned to this repository's tsconfig, because a plain-Node child would resolve a workspace import through package `exports` into an unbuilt `lib/`. The built `lib/daemon.js` artifact starts under plain Node with no hook. Published-path smokes launch the built, standalone `lib/daemon.js` bundle. Vitest coverage does not observe worker threads, so `tests/worker-loop.spec.ts` runs `runWorker` in the test process over a `MessageChannel`, while daemon and composition specs exercise real workers.

</details>
