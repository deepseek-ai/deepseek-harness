/** Types shared by tool authors, the host service and the daemon. */

import type * as fs from 'node:fs/promises'
import type * as path from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { FileSystem } from '@deepseek-ai/dsh-fs'
import type { SandboxMode } from '@deepseek-ai/dsh-sandbox'
import type { ExecHostHandle } from './handle.ts'

/**
 * A value that crosses the connection as a `node:v8` structured clone, and the daemon's thread boundary as a
 * `postMessage` structured clone: primitives other than symbols, plain objects and arrays, `Date`, `RegExp`, `Map`,
 * `Set`, `ArrayBuffer`, typed arrays such as `Uint8Array`, and errors, which keep only their message, stack, cause and a
 * standard name such as `TypeError`. `undefined` is preserved, also as a property value. Class instances arrive as plain
 * objects of their own enumerable properties, and a `Buffer` arrives as a `Uint8Array`. Functions, symbols, promises and
 * other values the algorithm cannot clone pass this type but fail their message at run time, before anything is sent.
 */
export type ExecHostValue = undefined | null | boolean | number | bigint | string | object

/** Bounds that apply to every connection of one registry. */
export interface ExecHostLimits {
  /**
   * Largest `node:v8` encoding of one message: a run's source, arguments and method names, a run's result, or one
   * `origin` call or its result. Larger messages are refused before sending. Binary data counts its byte length;
   * strings count at most two bytes per UTF-16 code unit.
   */
  readonly maxMessageBytes: number
}

/** What a remote function threw: its error's name and message, and its `code` when that is a string. */
export interface ExecHostRemoteFailure {
  /** The error's `name`, such as `TypeError`. */
  readonly name: string
  /** The error's `message`. */
  readonly message: string
  /** A string `code`, such as an errno name like `ENOENT` or a `HarnessError` code. */
  readonly code?: string
}

/** Public execution host metadata; providers keep connection settings private. */
export interface ExecHostInfo {
  /** Stable identifier chosen by the contributing provider. */
  readonly handle: ExecHostHandle
  /** User-facing name; it need not be unique. */
  readonly displayName: string
}

/**
 * A runner a daemon can select to confine a run's commands, in the same vocabulary as the local sandbox backends.
 * This version ships `bwrap` only; a daemon on a host with no usable runner reports none.
 */
export type ExecHostSandboxRunner = 'bwrap' | 'landlock'

/**
 * Whether a daemon can wrap a confined run's commands: `full` when a usable runner covers every promised file effect of
 * a command, `none` when none is usable there. A runner that covers them only partly is not usable, so there is no
 * intermediate state. The run's own file writes are fenced by the daemon's file guard either way.
 */
export type ExecHostSandboxEnforcement = 'full' | 'none'

/** What one daemon can enforce for a confined run, negotiated by the handshake that opens its connection. */
export interface ExecHostSandboxCapability {
  /** Runners usable on the daemon machine, in preference order; empty when none is usable there. */
  readonly runners: readonly ExecHostSandboxRunner[]
  /** Whether a confined run's commands can run wrapped: `full` with a usable runner, otherwise `none`. */
  readonly enforcement: ExecHostSandboxEnforcement
}

/** What a daemon reports about itself: its platform, working directory, canonical home directory, and sandbox capability. */
export interface ExecHostCapabilities {
  /** The daemon machine's `process.platform`. */
  readonly platform: string
  /** The daemon's working directory, as the workspace root of a call that names no directory. */
  readonly cwd: string
  /** The daemon user's canonical home directory, falling back to the daemon's working directory when the platform reports none. */
  readonly home: string
  /** The confinement the daemon can enforce. */
  readonly sandbox: ExecHostSandboxCapability
}

/**
 * The sandbox facts of one `exec` call: the mode the run holds, how completely a runner enforced this command, and
 * whether this command's own failure was a refused file effect.
 */
export interface ExecHostExecSandbox {
  /** The mode the run's commands execute under. */
  readonly mode: SandboxMode
  /**
   * The selected runner's enforcement of this command's file effects; absent when the command ran unwrapped under
   * `danger-full-access`.
   */
  readonly enforcement?: ExecHostSandboxEnforcement
  /** Whether this command exited non-zero having reported a file effect the runner's policy refused. */
  readonly denied: boolean
}

/**
 * The sandbox policy of one run, as the daemon enforces it. Read-only: a run reads its own facts and cannot widen them.
 * Every `exec` call is wrapped by a runner that agrees with the file guard, or refused with `SANDBOX_UNAVAILABLE`
 * before it spawns where no runner is usable.
 */
export interface ExecHostSandbox {
  /** The file-effect mode this run executes under; `danger-full-access` when the caller named no policy. */
  readonly mode: SandboxMode
  /**
   * Whether a runner wraps this run's commands: `full` when one does, `none` when the run is unconfined or each of its
   * commands is refused because no runner is usable. The file guard fences a confined run's writes either way.
   */
  readonly enforcement: ExecHostSandboxEnforcement
  /** Absolute root the run may write under in `workspace-write`; the path the caller named. */
  readonly workspaceRoot: string
  /** Additional absolute roots the run may also write under in `workspace-write`; empty when none were named. */
  readonly additionalWritableRoots: readonly string[]
  /**
   * Tell whether this run may write one path under its own policy, resolving the real path first.
   * @param absolutePath - the path to test; a relative path resolves against the daemon's working directory.
   * @returns whether a write there is permitted; `true` for every path under `danger-full-access`, and `false` for
   * every path under `read-only`.
   */
  canWrite(absolutePath: string): Promise<boolean>
}

/** Outcome of one daemon-side child process; a non-zero exit is not an error. */
export interface ExecHostExecResult {
  /** Exit code; null when a signal ended the process. */
  readonly exitCode: number | null
  /** Terminating signal; null after a normal exit. */
  readonly signal: string | null
  /** Standard output decoded as UTF-8: all of it, or its last bytes when {@link stdoutTruncated}. */
  readonly stdout: string
  /** Standard error decoded as UTF-8: all of it, or its last bytes when {@link stderrTruncated}. */
  readonly stderr: string
  /** Whether earlier standard output was discarded to keep the result within the message limit. */
  readonly stdoutTruncated: boolean
  /** Whether earlier standard error was discarded to keep the result within the message limit. */
  readonly stderrTruncated: boolean
  /**
   * The command's sandbox facts, present on every result this daemon returns: `danger-full-access` with `denied` false
   * and no `enforcement` when no runner confined the command.
   */
  readonly sandbox?: ExecHostExecSandbox
}

/** Structured clone preserves undefined; a void annotation can discard any value. */
type OriginCallResult<T> = T extends undefined ? T : T extends void ? ExecHostValue : T

/** An origin method's parameter: the handler's own parameter type, or any value for a handler accepting `unknown`. */
type OriginParams<P> = unknown extends P ? ExecHostValue : P

/** Host methods supplied to one definition, preserving each handler's parameter and result types. */
export type ExecHostHandlers = Readonly<Record<string, ExecHostHandler<never>>>

/**
 * `FileSystem`-aligned file operations exposed as `env.files` inside a run. Backed by
 * `@deepseek-ai/dsh-util-file-operations` over the run's sandbox-fenced `env.fs`, `env.path`, `env.cwd`, `env.signal`,
 * `env.limits`, and `env.sandbox`:
 * - Mutations enforce the run's fixed `env.sandbox` policy and ignore any per-call `sandboxPolicy` argument.
 * - `streamText` reads and yields the complete text as a single chunk bounded by `limits.maxMessageBytes`.
 * - Filesystem failures reject with `name: 'FsError'` and their `FS_*` error code.
 */
export type ExecHostContextFiles = Pick<
  FileSystem,
  | 'resolve'
  | 'processPath'
  | 'stat'
  | 'lstat'
  | 'listDir'
  | 'readText'
  | 'streamText'
  | 'readBytes'
  | 'writeText'
  | 'writeBytes'
  | 'editText'
  | 'patchText'
  | 'deleteFile'
  | 'moveFile'
>

/**
 * APIs available to a remote function inside the daemon. The function runs in
 * a fresh `node:vm` context on a daemon worker thread, without `require`, `import`,
 * `process` or host closures; this object is its only access to the daemon machine and the host.
 * Besides JavaScript built-ins, the context's globals are timers and web utilities such as
 * `Buffer`, `TextEncoder` and `URL`, created in the worker's realm and shared by the runs on that worker.
 */
export interface ExecHostContext<H extends ExecHostHandlers = Record<never, never>> {
  /**
   * The daemon machine's `node:fs/promises`, fenced by this run's sandbox policy: every write-class operation resolves
   * the real path first and refuses a target outside the policy's writable roots with a `SANDBOX_DENIED` error. A path
   * that escapes through `..`, a symlink or a hardlink is refused by its resolved path, and a path given as a string, a
   * file URL or a byte buffer is fenced alike. A handle opened for reading cannot change content, but its metadata
   * members are fenced too. Reads are never refused, and `danger-full-access` skips the check. The resolved path is
   * checked and the caller's path is then mutated, so another run of the same connection that swaps a path for a symlink
   * between the two still writes where that symlink points; a single connection serves one run at a time, and closing
   * that residue needs the mutation itself to use the resolved path.
   */
  readonly fs: typeof fs
  /**
   * `FileSystem`-aligned file operations on the daemon machine, sharing the same UTF-8 decoding, binary rejection,
   * version-guarded atomic publication, and `FS_*` error codes (`name: 'FsError'`) as `ctx.fs`. Writes are fenced by
   * the run's fixed `env.sandbox`, and `streamText` yields one chunk bounded by `limits.maxMessageBytes`.
   */
  readonly files: ExecHostContextFiles
  /** The daemon machine's `node:path`. */
  readonly path: typeof path
  /** The daemon process working directory. */
  readonly cwd: string
  /** The daemon machine's `process.platform`. */
  readonly platform: string
  /**
   * Absolute path on the daemon machine of the ripgrep executable the daemon was started with (`--ripgrep`); absent
   * when its provider supplied none.
   */
  readonly ripgrep?: string
  /** This run's sandbox policy, read-only; a run cannot widen it. */
  readonly sandbox: ExecHostSandbox
  /** Aborts when the host cancels the run or the connection closes. */
  readonly signal: AbortSignal
  /** Bounds of this connection, the registry's {@link ExecHostLimits}. */
  readonly limits: ExecHostLimits
  /**
   * Run one program on the daemon machine without a shell, reading its output until it exits. Each stream keeps
   * its last `floor((limits.maxMessageBytes - 4096) / 4)` bytes, so a result that returns both streams fits one
   * message; earlier bytes are discarded and the stream's truncation flag is set. The run's result must also fit
   * that limit. Only the run's cancellation or end, or the connection closing, ends the process early.
   * @param argv - program and arguments.
   * @param options - working directory and complete standard input; without `input`, standard input is the null
   * device.
   * @returns exit facts and the retained output of each stream.
   */
  exec(argv: readonly string[], options?: { readonly cwd?: string; readonly input?: string }): Promise<ExecHostExecResult>
  /**
   * Host handlers of the definition being run, with {@link ExecHostValue} parameters and awaited results. Omitted
   * parameters and undefined results stay `undefined`. A call rejects with an error carrying the `name`, `message` and
   * string `code` of the error the handler threw.
   */
  readonly origin: {
    readonly [K in keyof H & string]: (
      ...params: Parameters<H[K]> extends []
        ? []
        : undefined extends Parameters<H[K]>[0]
          ? [params?: OriginParams<Parameters<H[K]>[0]> | undefined]
          : [params: OriginParams<Parameters<H[K]>[0]>]
    ) => Promise<OriginCallResult<Awaited<ReturnType<H[K]>>>>
  }
}

/**
 * Daemon-side code. Only the function source is sent: it must not reference
 * host variables or imports, and its {@link ExecHostValue} result is returned.
 */
export type ExecHostFunction<
  A extends ExecHostValue, H extends ExecHostHandlers = Record<never, never>,
> = (args: A, env: ExecHostContext<H>) => unknown

/**
 * Host-side handler a remote function reaches through `env.origin`. Parameter and
 * return annotations determine the remote call's types; input still needs validation when untrusted.
 * @param params - {@link ExecHostValue} parameters from the daemon; `undefined` when omitted.
 * @param signal - aborts with the run.
 * @returns an {@link ExecHostValue} result.
 */
export type ExecHostHandler<P = unknown> = (params: P, signal: AbortSignal) => unknown

/**
 * Connection-authentication mechanisms. `transport` trusts the channel itself: SSH authentication or
 * a provider-owned local process. A future network transport adds a mechanism that proves identity
 * over the channel; the execution endpoint names the mechanisms it accepts and never accepts `transport`
 * on a channel that does not authenticate.
 */
export type ExecHostAuthMechanism = 'transport'

/** Security facts a transport reports about one channel; authentication mechanisms consume them. */
export type ExecHostChannelSecurity = {
  /** The channel only reaches the daemon through an authenticated transport. */
  readonly kind: 'authenticated-transport'
}

/** One open byte channel to a daemon. */
export interface ExecHostChannel {
  /** Frames from the daemon, as bytes; a stream with a text encoding set fails the connection. */
  readonly input: Readable
  /** Frames to the daemon. */
  readonly output: Writable
  /** What the transport guarantees about this channel. */
  readonly security: ExecHostChannelSecurity
  /** Resolves once the channel has ended, with an error describing why, such as an exit status and stderr. */
  readonly ended: Promise<Error>
  /** End the channel; `ended` settles once its resources are released. Idempotent. */
  close(): void
}

/** A host key a server presented, as `ssh-keygen -l` describes it. */
export interface ExecHostKey {
  /** Key type, such as `ED25519`. */
  readonly type: string
  /** `SHA256:` fingerprint. */
  readonly fingerprint: string
}

/**
 * A question a transport asks a person before trusting the host keys a server presented, such as an SSH server that no
 * known-hosts file records. A client renders the fields in the person's language.
 */
export interface ExecHostConfirmation {
  /** Host name the transport connects to. */
  readonly hostname: string
  /** TCP port the transport connects to. */
  readonly port: number
  /** Keys to compare with the host's own key files before agreeing. */
  readonly keys: readonly ExecHostKey[]
  /** The same facts as English text, naming the host and every fingerprint; equal text asks the same question. */
  readonly detail: string
}

/**
 * One stage of opening an execution-host connection. `connect` through `ripgrep` belong to the transport;
 * `start` spans starting the daemon and authenticating its handshake.
 */
export type ExecHostOpenStage = 'connect' | 'platform' | 'node' | 'daemon' | 'ripgrep' | 'start'

/** Severity of one diagnostic line reported while a connection opens. */
export type ExecHostOpenLogLevel = 'info' | 'warn' | 'error'

/** Progress reported while one connection opens. */
export interface ExecHostOpenProgressReporter {
  /**
   * Report that the open entered a stage; stages are entered in their declared order and may be omitted.
   * @param stage - stage whose work starts now.
   */
  stage(stage: ExecHostOpenStage): void
  /**
   * Report one diagnostic line for the opening connection.
   * @param level - severity of the line.
   * @param message - technical text, without secrets.
   */
  log(level: ExecHostOpenLogLevel, message: string): void
}

/** Inputs to one {@link ExecHostTransport.open}. */
export interface ExecHostOpenContext {
  /** Aborts opening; an opened channel is ended with `close`. */
  readonly signal: AbortSignal
  /** Grace negotiated for exec process groups; process supervisors allow this before forcing daemon termination. */
  readonly killGraceMs: number
  /** Reports stages and diagnostics of this open to every run waiting for it. */
  readonly progress: ExecHostOpenProgressReporter
  /**
   * Ask a person to agree, when the run that opens the channel can reach one.
   * @param question - the decision and the facts to verify.
   * @returns whether the person agreed.
   */
  readonly confirm?: (question: ExecHostConfirmation) => Promise<boolean>
}

/** A copy of one regular file between a trusted dsh host caller and the selected execution host. */
export interface ExecHostCopyRequest {
  /** Upload reads the dsh host's file; download reads the execution host's file. */
  readonly direction: 'upload' | 'download'
  /** Absolute path on the dsh host. */
  readonly localPath: string
  /** Absolute path in the execution host's native syntax. */
  readonly remotePath: string
}

/** What a successful file copy reports. */
export interface ExecHostCopyResult {
  /** Absolute path of the file on the execution host: the request's `remotePath`. */
  readonly remotePath: string
}

/** Controls for one file copy. */
export interface ExecHostCopyOptions {
  /** Stops the transfer; the destination may contain incomplete data. */
  readonly signal: AbortSignal
  /** Asks a person to confirm a transport trust decision, if supplied; otherwise unconfirmed hosts are refused. */
  readonly confirm?: NonNullable<ExecHostOpenContext['confirm']>
  /** Positive integer payload bytes per second, or unlimited if omitted. A sender may burst by one chunk. */
  readonly maxBytesPerSecond?: number
  /** Allow transport compression. Omission or false transfers uncompressed. */
  readonly compression?: boolean
  /**
   * Receives the cumulative count of file bytes transferred so far, before compression. Reports are best effort and a
   * provider may send none; only the copy's own success makes the destination usable. It must not throw.
   */
  readonly onProgress?: (bytesTransferred: number) => void
}

/**
 * Supplies authenticated byte channels for one execution host. The provider owns execution-process startup,
 * termination and any persistence across connections; the registry owns the execution protocol.
 */
export interface ExecHostTransport {
  /**
   * Open a channel to the daemon, starting it when the transport can.
   * @param context - cancellation, an optional person to confirm trust decisions, and the open's progress reporter.
   * @returns the open channel.
   */
  open(context: ExecHostOpenContext): Promise<ExecHostChannel>
  /**
   * Copy a regular file without the daemon. Omitting this method selects the daemon protocol.
   * @param request - endpoints; the destination must be an absent path in a caller-owned directory.
   * @param options - cancellation, transport trust and transfer settings.
   * @returns `copied` after success, or `unsupported` only if the provider declined before attempting the transfer.
   * Rejects on failure; the destination may contain incomplete data and the registry does not retry.
   */
  copy?(request: ExecHostCopyRequest, options: ExecHostCopyOptions): Promise<'copied' | 'unsupported'>
}
