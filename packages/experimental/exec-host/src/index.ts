/**
 * Execution host service: runs tool-owned functions inside a long-lived
 * daemon on another machine. A tool body splits into daemon-side I/O (the
 * remote function), host-side state changes (handlers the function reaches
 * through `env.origin`, or ordinary code after a call returns) and model-facing
 * formatting (the tool's `output.render`). Transport providers register named
 * execution hosts; each run of a definition names the handle it runs in.
 */

import { Context, Service } from '@deepseek-ai/cordis'
import schema from '@deepseek-ai/schemastery'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import { ExecHostError, SANDBOX_UNAVAILABLE } from './errors.ts'
import { ExecHostHandle } from './handle.ts'
import { copyOnPeer } from './copy.ts'
import {
  asError, definitionHash, EXEC_HOST_PROTOCOL_UNSUPPORTED,
  EXEC_HOST_PROTOCOL_VERSION, EXEC_HOST_REQUIRED_CAPABILITIES, MIN_LIMIT_BYTES, RemoteRequestError, RpcNotSentError,
  RpcPeer, missingCapabilities, protocolUnsupportedMessage,
  type RunDefinition,
} from './protocol.ts'
import { packageVersion } from './version.ts'
import type {
  ExecHostAuthMechanism, ExecHostCapabilities, ExecHostChannel, ExecHostChannelSecurity, ExecHostConfirmation,
  ExecHostCopyOptions, ExecHostCopyRequest, ExecHostCopyResult, ExecHostFunction, ExecHostHandler, ExecHostHandlers,
  ExecHostInfo, ExecHostLimits, ExecHostOpenProgressReporter, ExecHostOpenStage, ExecHostTransport, ExecHostValue,
} from './types.ts'

export { ExecHostError, SANDBOX_DENIED, SANDBOX_UNAVAILABLE, type ExecHostErrorCode } from './errors.ts'
export { EXEC_HOST_DAEMON_UPGRADE_REQUIRED } from './protocol.ts'
export type { ExecHostHandle } from './handle.ts'
export type {
  ExecHostAuthMechanism, ExecHostCapabilities, ExecHostChannel, ExecHostChannelSecurity,
  ExecHostConfirmation, ExecHostContext, ExecHostContextFiles, ExecHostCopyOptions, ExecHostCopyRequest, ExecHostCopyResult,
  ExecHostExecResult, ExecHostExecSandbox, ExecHostFunction,
  ExecHostHandler, ExecHostHandlers, ExecHostInfo, ExecHostKey, ExecHostLimits, ExecHostOpenContext,
  ExecHostOpenLogLevel, ExecHostOpenProgressReporter, ExecHostOpenStage,
  ExecHostRemoteFailure, ExecHostSandbox, ExecHostSandboxCapability, ExecHostSandboxEnforcement,
  ExecHostSandboxRunner, ExecHostTransport, ExecHostValue,
} from './types.ts'

/** Connection and execution bounds shared by registered execution hosts. */
export interface Config {
  /** Largest frame in either direction; a larger message travels as several frames. At least 1024 and at most `maxMessageBytes`. */
  maxFrameBytes: number
  /**
   * Largest encoded message in either direction: a run's source, arguments and method names, its result, or one origin
   * call or result. It also sizes the output tails `exec` keeps. At least 1024.
   */
  maxMessageBytes: number
  /** Largest number of outstanding runs, and of outstanding host calls from the daemon. */
  maxPending: number
  /**
   * Time the daemon has to answer a cancelled run before the connection closes and the next run reconnects. The daemon
   * terminates the worker thread of a run that has not stopped within half of it, and answers only once the run's
   * `exec` process groups have ended, which takes up to `killGraceMs` while a command still runs; below `killGraceMs`
   * the connection closes before such a run's answer arrives, and the run is reported as an unknown outcome.
   */
  cancelGraceMs: number
  /** Time between SIGTERM and SIGKILL for the process groups of a run's remaining `exec` calls. */
  killGraceMs: number
  /** Time to open a channel and complete the handshake, excluding time a person spends confirming trust. */
  connectTimeoutMs: number
}

const positive = z.number().int().positive().max(2_147_483_647)
const configSchema = z.object({
  maxFrameBytes: positive.min(MIN_LIMIT_BYTES), maxMessageBytes: positive.min(MIN_LIMIT_BYTES),
  maxPending: positive, cancelGraceMs: positive, killGraceMs: positive, connectTimeoutMs: positive,
}).strict().refine(({ maxFrameBytes, maxMessageBytes }) => maxFrameBytes <= maxMessageBytes, {
  message: 'maxFrameBytes must not exceed maxMessageBytes', path: ['maxFrameBytes'],
})

const versionSchema = z.object({ major: z.number().int().nonnegative(), minor: z.number().int().nonnegative() })
const capabilitySchema = z.object({
  runners: z.array(z.enum(['bwrap', 'landlock'])), enforcement: z.enum(['full', 'none']),
})
const daemonSchema = z.object({
  version: z.string().min(1), node: z.string().min(1), platform: z.string().min(1), path: z.string().min(1),
})
/**
 * The `auth` reply: the protocol and capabilities the daemon fixed for this connection, what it can enforce, and the
 * identity a refusal names. A field this schema does not know is dropped rather than refused, so a release that adds one
 * still authenticates against this host.
 */
const authResponseSchema = z.object({
  mechanism: z.literal('transport'), protocol: versionSchema, capabilities: z.array(z.string().min(1)),
  platform: z.string(), cwd: z.string(), home: z.string().min(1), sandbox: capabilitySchema, daemon: daemonSchema,
})
type AuthResponse = z.infer<typeof authResponseSchema>
const callSchema = z.object({ run: z.number().int().positive(), method: z.string(), params: z.unknown().optional() }).strict()

/** Result validation and origin handlers of one {@link ExecHostRegistry.define}. */
export type ExecHostDefineOptions<T, H extends ExecHostHandlers = Record<never, never>> = {
  /** Validation of the remote function's result. */
  readonly result: z.ZodType<T>
  /**
   * Host-side handlers the remote function reaches through `env.origin`, by name. `define` fixes the names from the
   * object's own property names; every origin call looks its handler up on this object and passes only the
   * parameters the function sends.
   */
  readonly handlers?: H
} & (keyof H extends never ? unknown : { readonly handlers: H })

/**
 * A function defined by {@link ExecHostRegistry.define}. Each call runs the function at most once with its
 * arguments, in the registration that holds `handle` when the call starts.
 * @param handle - provider-owned identifier selecting the execution host of this run.
 * @param args - arguments, copied by structured clone.
 * @param options - cancellation, how a cancellation settles, trust confirmation and the sandbox policy of this run.
 * @returns the validated result. Rejects with a {@link ExecHostError} whose code names the failure class,
 * a transport's own `HarnessError`, or, without `awaitStop`, the caller's abort reason.
 */
export type ExecHostRunner<A extends ExecHostValue, T> = (handle: ExecHostHandle, args: A, options: {
  /** Cancellation; aborts `env.signal` in the daemon and the run's host handler calls, and never rolls back completed remote effects. */
  readonly signal: AbortSignal
  /**
   * After `signal` aborts, wait for the daemon to report the run stopped instead of rejecting at once. The call then
   * rejects with `EXEC_HOST_RUN_STOPPED` once every process the run started has ended, resolves with the result when
   * the run finished before the cancellation reached it, and rejects with `EXEC_HOST_OUTCOME_UNKNOWN` when the
   * connection ends before the daemon answers; the registry ends it when the daemon has not answered within
   * `cancelGraceMs`. A cancellation before the run was sent, while connecting or before its request left, also rejects
   * with `EXEC_HOST_RUN_STOPPED`, because nothing ran.
   */
  readonly awaitStop?: boolean
  /**
   * Ask a person to agree to a trust decision the transport needs, such as an unknown SSH host key, while the run
   * waits for the connection. Any waiting run that supplies it may be asked; without one such decisions fail with instructions.
   * @param question - the decision and the facts to verify.
   * @returns whether the person agreed.
   */
  readonly confirm?: (question: ExecHostConfirmation) => Promise<boolean>
  /**
   * The file-effect policy this run executes under, with absolute paths on the target machine. Absent means
   * `danger-full-access`. The daemon fences the run's file writes itself; where it has no usable runner, a command the
   * run starts rejects with `SANDBOX_UNAVAILABLE` before it spawns. `sessionId` is host-side backend state and is not
   * sent.
   */
  readonly sandbox?: SandboxExecutionPolicy
}) => Promise<T>

/** Options of one run. */
type CallOptions = Parameters<ExecHostRunner<ExecHostValue, unknown>>[2]

/** What every call of one definition sends and validates; `methods` lists the handler names fixed when defining. */
interface Definition<T> extends RunDefinition {
  /** {@link definitionHash} of `source` and `methods`, which names them on a connection that already holds them. */
  readonly hash: string
  readonly result: z.ZodType<T>
  /** The handlers object passed to `define`; origin calls look up only names in `methods`. */
  readonly handlers: ExecHostHandlers
}

interface Connection {
  readonly peer: RpcPeer
  readonly channel: ExecHostChannel
  /** What the daemon reported in its `auth` reply: its platform, working directory, canonical home directory, and sandbox capability. */
  readonly capabilities: ExecHostCapabilities
  /** Hashes of the definitions the daemon holds: it has answered a run that carried each of them. */
  readonly definitions: Set<string>
}

/** One run waiting for a connection to open. */
interface Waiter {
  readonly confirm: CallOptions['confirm']
  readonly signal: AbortSignal
  /** Receives the stages and diagnostic lines of the open while this run waits for it. */
  readonly progress: ExecHostOpenProgressReporter | undefined
}

/** An execution host's connection, open or opening, with the runs waiting for it. */
interface Entry {
  /** Settles once the channel is open and authenticated. */
  readonly connection: Promise<Connection>
  /** Aborts the open: on unregistration, disposal, timeout, or when every waiting run has left. */
  readonly controller: AbortController
  readonly waiters: Set<Waiter>
  /** Whether the open has settled; only an unsettled open is aborted when its last waiter leaves. */
  settled: boolean
  /** Stage the open entered last, which a run that joins the open receives first. */
  stage: ExecHostOpenStage | undefined
  /** Remove this entry from the service if it is still the execution host's current one. */
  readonly release: () => void
}

interface Registration extends ExecHostInfo {
  readonly transport: ExecHostTransport
  readonly lifetime: AbortController
}

interface ActiveRun {
  readonly peer: RpcPeer
  readonly handlers: ExecHostHandlers
  /** The handler names fixed when defining; no other name is served. */
  readonly methods: readonly string[]
  readonly signal: AbortSignal
}

declare module '@deepseek-ai/cordis' {
  interface Context { execHosts: ExecHostRegistry }

  interface Events {
    /**
     * The set of registered execution hosts changed. Fires once per registration and once per effective
     * unregistration, after `list()` and `get()` reflect the change; a removed registration's connection is
     * already detached and closing. Payload-free: listeners re-read `list()`. Listener failures are logged
     * and do not undo the change.
     * @mode emit
     */
    'exec-hosts/change'(): void
  }
}

/**
 * Owner of execution host registrations and of each execution host's daemon connections: one for runs, and one for
 * copies that need the daemon. A connection opens on the first call and reopens on the next call after it closes; runs
 * in flight when it closes fail and are never replayed.
 * Providers contribute metadata and transports; the registry uses one common execution protocol for all of them.
 */
export class ExecHostRegistry extends Service {
  static Config: schema<Config> = schema.object({
    maxFrameBytes: schema.natural().min(MIN_LIMIT_BYTES).default(1024 * 1024),
    maxMessageBytes: schema.natural().min(MIN_LIMIT_BYTES).default(64 * 1024 * 1024),
    maxPending: schema.natural().min(1).default(64),
    cancelGraceMs: schema.natural().min(1).default(10_000),
    killGraceMs: schema.natural().min(1).default(2000),
    connectTimeoutMs: schema.natural().min(1).default(60_000),
  })

  /** Bounds of every connection, for sizing arguments, results and origin values; functions read them as `env.limits`. */
  readonly limits: ExecHostLimits

  private readonly config: Config
  private readonly registrations = new Map<ExecHostHandle, Registration>()
  private readonly connections = new Map<ExecHostHandle, Entry>()
  /** Each execution host's second connection, opened by its first copy that needs the daemon and reused by later ones. */
  private readonly copyConnections = new Map<ExecHostHandle, Entry>()
  private readonly channels = new Set<ExecHostChannel>()
  private readonly copies = new Set<Promise<void>>()
  private readonly runs = new Map<number, ActiveRun>()
  private readonly lifetime = new AbortController()
  private nextRun = 1
  private disposal: ExecHostError | undefined

  constructor(ctx: Context, config: Config) {
    super(ctx, 'execHosts')
    this.config = configSchema.parse(config)
    this.limits = { maxMessageBytes: this.config.maxMessageBytes }
    ctx.effect(() => () => this.dispose(), 'exec-host.connections')
  }

  /**
   * Admit a provider identifier without interpreting its format.
   * @param value - non-empty stable identifier chosen by the provider.
   * @returns the branded registry key.
   */
  handle(value: string): ExecHostHandle {
    return ExecHostHandle(value)
  }

  /**
   * Contribute an execution host and its connection capability. Emits `exec-hosts/change` once registered.
   * @param info - provider-owned handle and user-facing display name.
   * @param transport - opens channels to this execution host's execution process.
   * @returns a disposer that removes this registration, closes its connection and emits `exec-hosts/change`;
   * later calls do nothing.
   */
  register(info: ExecHostInfo, transport: ExecHostTransport): () => void {
    const { handle, displayName } = info
    if (this.registrations.has(handle)) throw new Error(`Execution host "${handle}" is already registered`)
    const registration: Registration = { handle, displayName, transport, lifetime: new AbortController() }
    this.registrations.set(handle, registration)
    this.changed()
    return () => {
      if (this.registrations.get(handle) !== registration) return
      this.registrations.delete(handle)
      const reason = new ExecHostError(`Execution host "${handle}" was unregistered`, 'EXEC_HOST_UNREACHABLE')
      registration.lifetime.abort(reason)
      for (const connections of [this.connections, this.copyConnections]) {
        const entry = connections.get(handle)
        if (entry === undefined) continue
        connections.delete(handle)
        entry.controller.abort(reason)
        void entry.connection.then(({ peer }) => { peer.close(reason) }, () => {
          // The aborted open is reported to the runs that waited for it.
        })
      }
      this.changed()
    }
  }

  /** Notify `exec-hosts/change` listeners after a committed change; a failing listener is logged and skipped. */
  private changed(): void {
    for (const listener of this.ctx.events.dispatch('emit', ['exec-hosts/change'])) {
      try {
        const returned: unknown = listener()
        void Promise.resolve(returned).catch((error: unknown) => { this.listenerFailed(error) })
      } catch (error) {
        this.listenerFailed(error)
      }
    }
  }

  private listenerFailed(error: unknown): void {
    this.ctx.logger.warn(`An exec-hosts/change listener failed: ${asError(error).message}`)
  }

  /**
   * Snapshot the public metadata of current provider contributions.
   * @returns metadata without connection settings or execution objects.
   */
  list(): readonly ExecHostInfo[] {
    return [...this.registrations.values()].map(({ handle, displayName }) => ({ handle, displayName }))
  }

  /**
   * Read the current registration's public metadata.
   * @param handle - provider-owned execution host identifier.
   * @returns its handle and display name; throws when the execution host is unavailable.
   */
  get(handle: ExecHostHandle): ExecHostInfo {
    const { displayName } = this.registration(handle)
    return { handle, displayName }
  }

  /**
   * Copy one regular file without an execution run. The provider's native operation, if available, takes precedence
   * over the execution host's reusable copy connection. A failed or cancelled copy is never retried and its destination must not be used.
   * This is for trusted host callers; it does not apply a run's sandbox policy.
   * @param handle - provider-owned execution host identifier.
   * @param request - absolute paths; the destination must be absent in a caller-owned directory.
   * @param options - cancellation, optional transport trust confirmation, bandwidth limit, compression and progress.
   * @returns the file's absolute path on the execution host, once the copy succeeds.
   */
  async copy(handle: ExecHostHandle, request: ExecHostCopyRequest, options: ExecHostCopyOptions): Promise<ExecHostCopyResult> {
    options.signal.throwIfAborted()
    if (this.disposal !== undefined) throw this.disposal
    if (!isAbsolute(request.localPath) || request.localPath.includes('\0') || request.remotePath.includes('\0')) {
      throw new ExecHostError('File copy requires absolute paths without NUL bytes', 'EXEC_HOST_COPY_FAILED')
    }
    const rate = options.maxBytesPerSecond
    if (rate !== undefined && (!Number.isSafeInteger(rate) || rate <= 0)) {
      throw new ExecHostError('File-copy maxBytesPerSecond must be a positive integer', 'EXEC_HOST_COPY_FAILED')
    }
    const { transport, lifetime } = this.registration(handle)
    if (this.copies.size >= this.config.maxPending) {
      throw new ExecHostError('Execution host file-copy limit reached', 'EXEC_HOST_COPY_FAILED')
    }
    const signal = AbortSignal.any([options.signal, lifetime.signal, this.lifetime.signal])
    const { confirm } = options
    const copying = this.copyFile(handle, transport, request, {
      ...options, signal, ...confirm === undefined ? {} : { confirm: (question) => {
        signal.throwIfAborted()
        return abortable(confirm(question), signal)
      } },
    })
    this.copies.add(copying)
    try {
      await copying
      return { remotePath: request.remotePath }
    } catch (cause) {
      signal.throwIfAborted()
      if (cause instanceof HarnessError) throw cause
      throw new ExecHostError(`File copy for execution host "${handle}" failed: ${asError(cause).message}`, 'EXEC_HOST_COPY_FAILED', { cause })
    } finally {
      this.copies.delete(copying)
    }
  }

  private async copyFile(
    handle: ExecHostHandle, transport: ExecHostTransport, request: ExecHostCopyRequest, options: ExecHostCopyOptions,
  ): Promise<void> {
    if (transport.copy !== undefined && await transport.copy(request, options) === 'copied') return
    options.signal.throwIfAborted()
    // One reconnect covers a connection that closed during its handshake; a copy that was sent is never sent again.
    for (let attempt = 0; ; attempt++) {
      const connection = await this.connected(handle, options, attempt === 0, this.copyConnections)
      if (connection === undefined) continue
      await copyOnPeer(connection.peer, request, options)
      return
    }
  }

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
  async capabilities(
    handle: ExecHostHandle, options: { readonly signal: AbortSignal; readonly progress?: ExecHostOpenProgressReporter },
  ): Promise<ExecHostCapabilities> {
    options.signal.throwIfAborted()
    if (this.disposal !== undefined) throw this.disposal
    // Opening the connection resolves the registration, which refuses a handle nobody registered; one reconnect covers a
    // daemon that hung up before it answered the handshake.
    for (let attempt = 0; ; attempt++) {
      const connection = await this.connected(handle, { signal: options.signal }, attempt === 0, this.connections, options.progress)
      if (connection !== undefined) return connection.capabilities
    }
  }

  private registration(handle: ExecHostHandle): Registration {
    const registration = this.registrations.get(handle)
    if (registration !== undefined) return registration
    // The message can reach a model as a tool failure, so it names no other registered host.
    throw new ExecHostError(`Execution host "${handle}" is not registered`, 'EXEC_HOST_UNREACHABLE')
  }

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
  define<A extends ExecHostValue, T, H extends ExecHostHandlers = Record<never, never>>(
    fn: ExecHostFunction<A, NoInfer<H>>, options: ExecHostDefineOptions<T, H>,
  ): ExecHostRunner<A, T> {
    const source = fn.toString()
    const handlers: ExecHostHandlers = options.handlers ?? {}
    const methods = Object.freeze(Object.getOwnPropertyNames(handlers))
    const definition: Definition<T> = {
      source, methods, hash: definitionHash({ source, methods }), result: options.result, handlers,
    }
    return (handle, args, call) => this.call(definition, handle, args, call)
  }

  private async call<T>(definition: Definition<T>, handle: ExecHostHandle, args: ExecHostValue, options: CallOptions): Promise<T> {
    if (options.awaitStop === true && options.signal.aborted) throw runStopped(handle, false, options.signal.reason)
    options.signal.throwIfAborted()
    if (this.disposal !== undefined) throw this.disposal
    const registration = this.registration(handle)
    // One reconnect covers a connection that closed before this run was sent, such as a daemon that just went idle.
    for (let attempt = 0; ; attempt++) {
      if (this.registrations.get(handle) !== registration) throw unreachable(new Error(`Execution host "${handle}" was unregistered`))
      const connection = await this.connected(handle, options, attempt === 0)
      if (connection === undefined) continue
      try {
        return await this.send(connection, handle, definition, args, options)
      } catch (error) {
        // The connection closed between opening and sending; nothing ran, so reconnect once.
        /* v8 ignore start -- needs the channel to end between the handshake reply and the run request. */
        if (attempt === 0 && error instanceof ConnectionLostError) continue
        if (error instanceof ConnectionLostError) throw unreachable(error)
        /* v8 ignore stop */
        throw error
      }
    }
  }

  /**
   * Wait for an open, authenticated connection. Failures here precede sending, so nothing ran remotely.
   * @returns the connection, or undefined when it closed before use and one retry remains.
   */
  private async connected(
    id: ExecHostHandle, options: CallOptions, retry: boolean, connections = this.connections,
    progress?: ExecHostOpenProgressReporter,
  ): Promise<Connection | undefined> {
    const waiter: Waiter = { confirm: options.confirm, signal: options.signal, progress }
    const entry = this.connect(connections, id, waiter)
    let connection: Connection
    try {
      connection = await abortable(entry.connection, options.signal)
    } catch (error) {
      if (retry && error instanceof ConnectionLostError) return undefined
      if (options.signal.aborted) throw options.awaitStop === true ? runStopped(id, false, error) : error
      if (error instanceof HarnessError) throw error
      throw unreachable(error)
    } finally {
      this.leave(entry, waiter)
    }
    return connection
  }

  private async send<T>(
    connection: Connection, handle: ExecHostHandle, definition: Definition<T>, args: ExecHostValue, options: CallOptions,
  ): Promise<T> {
    const run = this.nextRun++
    const { source, methods, hash, handlers } = definition
    const { definitions } = connection
    const policy = runPolicy(options.sandbox)
    const awaitStop = options.awaitStop === true
    // Host handlers stop with the host-side run, whether or not the daemon observes the cancellation.
    const finished = new AbortController()
    this.runs.set(run, { peer: connection.peer, handlers, methods, signal: AbortSignal.any([options.signal, finished.signal]) })
    let value: unknown
    try {
      // Runs carry the definition until the daemon has answered one that carried it; concurrent first runs all carry it.
      value = await connection.peer.request('run', {
        run,
        hash,
        ...definitions.has(hash) ? {} : { definition: { source, methods } },
        args,
        ...policy === undefined ? {} : { sandbox: policy },
      }, options.signal, { awaitStop })
    } catch (error) {
      /* v8 ignore next -- needs the channel to end between the handshake reply and the run request. */
      if (error instanceof RpcNotSentError) throw new ConnectionLostError(error.message, { cause: error })
      if (awaitStop && options.signal.aborted) throw await this.stopFailure(connection, handle, error)
      if (options.signal.aborted || error === this.disposal) throw error
      if (error instanceof RemoteRequestError) {
        definitions.add(hash)
        const { name, message, code } = error
        const remote = code === undefined ? { name, message } : { name, message, code }
        // A command the daemon could not confine did not run; the refusal keeps its code rather than reading as a run
        // failure.
        if (code === SANDBOX_UNAVAILABLE) throw new ExecHostError(message, SANDBOX_UNAVAILABLE, { cause: error, remote })
        throw new ExecHostError(message, 'EXEC_HOST_RUN_FAILED', { cause: error, remote })
      }
      if (!connection.peer.failed) throw new ExecHostError(asError(error).message, 'EXEC_HOST_REQUEST_REFUSED', { cause: error })
      const reason = await withEnd(connection.channel, error, options.signal)
      throw new ExecHostError(reason.message, 'EXEC_HOST_OUTCOME_UNKNOWN', { cause: error })
    } finally {
      this.runs.delete(run)
      finished.abort(new Error('Execution host run finished'))
    }
    definitions.add(hash)
    const parsed = definition.result.safeParse(value)
    if (!parsed.success) {
      throw new ExecHostError(`Execution host result failed validation: ${parsed.error.message}`, 'EXEC_HOST_INVALID_RESULT', { cause: parsed.error })
    }
    return parsed.data
  }

  /**
   * Report how a call with `awaitStop` ended after its signal aborted.
   * @param connection - the connection the run used.
   * @param handle - the execution host the run targeted.
   * @param error - what ended the run request.
   * @returns `EXEC_HOST_RUN_STOPPED` when the daemon answered, which it does only once every process the run started
   * has ended, or when the request was never sent; `EXEC_HOST_OUTCOME_UNKNOWN` when the connection closed first.
   */
  private async stopFailure(connection: Connection, handle: ExecHostHandle, error: unknown): Promise<ExecHostError> {
    if (error instanceof RemoteRequestError) return runStopped(handle, true, error)
    // A request aborted before any of its frames was sent rejects at once, while its connection stays open.
    if (!connection.peer.failed) return runStopped(handle, false, error)
    const reason = await withEnd(connection.channel, error, this.lifetime.signal).catch(() => asError(error))
    return new ExecHostError(reason.message, 'EXEC_HOST_OUTCOME_UNKNOWN', { cause: error })
  }

  private connect(connections: Map<ExecHostHandle, Entry>, id: ExecHostHandle, waiter: Waiter): Entry {
    const existing = connections.get(id)
    if (existing !== undefined) {
      existing.waiters.add(waiter)
      const { stage } = existing
      if (!existing.settled && stage !== undefined) this.report(waiter, (progress) => { progress.stage(stage) })
      return existing
    }
    const controller = new AbortController()
    const waiters = new Set([waiter])
    const pending = Promise.withResolvers<Connection>()
    const connection = pending.promise
    const release = (): void => { if (connections.get(id) === entry) connections.delete(id) }
    const entry: Entry = { connection, controller, waiters, settled: false, stage: undefined, release }
    const settle = (): void => { entry.settled = true }
    void connection.then(settle, settle)
    connection.then(({ peer }) => peer.closed).then(release, release)
    connections.set(id, entry)
    void this.open(id, controller.signal, entry).then(pending.resolve, pending.reject)
    return entry
  }

  /** Remove a run that stopped waiting; an open nobody waits for any more is aborted. */
  private leave(entry: Entry, waiter: Waiter): void {
    entry.waiters.delete(waiter)
    if (entry.waiters.size > 0 || entry.settled) return
    entry.release()
    entry.controller.abort(new Error('Every run waiting for the execution host connection was cancelled'))
  }

  /** Deliver one progress report to a waiting run; a reporter that throws is logged and the open continues. */
  private report(waiter: Waiter, deliver: (progress: ExecHostOpenProgressReporter) => void): void {
    if (waiter.progress === undefined) return
    try {
      deliver(waiter.progress)
    } catch (error) {
      this.ctx.logger.warn(`An execution-host progress reporter failed: ${asError(error).message}`)
    }
  }

  private async open(id: ExecHostHandle, signal: AbortSignal, entry: Pick<Entry, 'waiters' | 'stage'>): Promise<Connection> {
    const { transport } = this.registration(id)
    const { maxFrameBytes, maxMessageBytes, maxPending, cancelGraceMs, killGraceMs, connectTimeoutMs } = this.config
    const { waiters } = entry
    // Every run waiting for this open receives its progress, including one that joined after it started.
    const progress: ExecHostOpenProgressReporter = {
      stage: (stage) => {
        entry.stage = stage
        for (const waiter of waiters) this.report(waiter, (to) => { to.stage(stage) })
      },
      log: (level, message) => {
        const line = progressText(message)
        for (const waiter of waiters) this.report(waiter, (to) => { to.log(level, line) })
      },
    }
    // The deadline pauses while a person is asked to confirm trust.
    const deadline = new Deadline(connectTimeoutMs, () => new Error(`Execution host "${id}" did not connect within ${connectTimeoutMs} ms`))
    const aborted = AbortSignal.any([this.lifetime.signal, signal, deadline.signal])
    const confirm = async (question: ExecHostConfirmation): Promise<boolean> => {
      const asked = [...waiters].find(waiter => waiter.confirm !== undefined && !waiter.signal.aborted)?.confirm
      if (asked === undefined) return false
      deadline.pause()
      try {
        return await asked(question)
      } finally {
        deadline.resume()
      }
    }
    try {
      const opening = transport.open({ signal: aborted, killGraceMs, confirm, progress })
      const channel = await abortable(opening, aborted).catch((error: unknown) => {
        // A transport that finishes opening after the abort still hands over a channel, which is closed here.
        void opening.then((late) => { late.close() }, () => {
          // The transport's own failure is superseded by the abort already reported.
        })
        throw error
      })
      this.channels.add(channel)
      void channel.ended.finally(() => { this.channels.delete(channel) })
      const serve = (method: string, params: unknown, served: AbortSignal): Promise<unknown> => this.serve(peer, method, params, served)
      const peer = new RpcPeer(channel.input, channel.output, { maxFrameBytes, maxMessageBytes, maxPending, cancelGraceMs }, serve)
      void channel.ended.then((error) => { peer.close(error) })
      void peer.closed.then(() => { channel.close() })
      progress.stage('start')
      let connection: Connection
      try {
        const reply = authResponseSchema.parse(await peer.request('auth', {
          protocol: EXEC_HOST_PROTOCOL_VERSION,
          requires: EXEC_HOST_REQUIRED_CAPABILITIES,
          host: { version: packageVersion() },
          mechanisms: MECHANISMS[channel.security.kind],
          limits: { maxFrameBytes, maxMessageBytes, maxPending, cancelGraceMs, killGraceMs },
        }, aborted))
        // The daemon refuses an incompatible handshake itself; a reply is checked here too, so a daemon that does not
        // enforce the verdict cannot serve this host.
        const refusal = handshakeRefusal(reply)
        if (refusal !== undefined) throw refusal
        const capabilities: ExecHostCapabilities = {
          platform: reply.platform,
          cwd: reply.cwd,
          home: reply.home,
          sandbox: reply.sandbox,
        }
        connection = { peer, channel, capabilities, definitions: new Set() }
        progress.log('info', `Execution daemon ${reply.daemon.version} started on ${reply.platform}`)
      } catch (error) {
        if (peer.failed) {
          // The channel ended during the handshake; this is retryable because nothing was sent.
          /* v8 ignore next -- an abort while waiting for the channel's end reports the original error instead. */
          const reason = await withEnd(channel, error, aborted).catch(() => asError(error))
          throw new ConnectionLostError(reason.message, { cause: error })
        }
        peer.close(asError(error))
        throw unsupportedHandshake(error) ?? error
      }
      return connection
    } catch (error) {
      progress.log('error', asError(error).message)
      throw error
    } finally {
      deadline.clear()
    }
  }

  private async serve(peer: RpcPeer, method: string, params: unknown, signal: AbortSignal): Promise<unknown> {
    if (method !== 'call') throw new Error(`Unknown execution host method: ${method}`)
    const call = callSchema.parse(params)
    const run = this.runs.get(call.run)
    if (run === undefined || run.peer !== peer) throw new Error('Execution host run is no longer active')
    const handler = run.methods.includes(call.method) && Object.hasOwn(run.handlers, call.method) ? run.handlers[call.method] : undefined
    if (handler === undefined) throw new Error(`Unknown host handler: ${call.method}`)
    // Handler parameter types are erased on the wire; handlers validate untrusted daemon input.
    return await (handler as ExecHostHandler)(call.params, AbortSignal.any([signal, run.signal]))
  }

  private async dispose(): Promise<void> {
    const disposal = new ExecHostError('Execution host is disposed', 'EXEC_HOST_DISPOSED')
    this.disposal = disposal
    this.lifetime.abort(disposal)
    const entries = [...this.connections.values(), ...this.copyConnections.values()]
    this.connections.clear()
    this.copyConnections.clear()
    for (const entry of entries) entry.controller.abort(disposal)
    await Promise.allSettled(entries.map(entry => entry.connection.then(({ peer }) => { peer.close(disposal) })))
    const channels = [...this.channels]
    for (const channel of channels) channel.close()
    await Promise.allSettled([...channels.map(channel => channel.ended), ...this.copies])
  }
}

export default ExecHostRegistry

/** The mechanisms a host offers on each kind of channel; only authenticated transports offer `transport`. */
const MECHANISMS: { readonly [K in ExecHostChannelSecurity['kind']]: readonly ExecHostAuthMechanism[] } = {
  'authenticated-transport': ['transport'],
}

/**
 * The sandbox policy to send for one run. A daemon without a usable runner still admits a confined policy: it fences
 * the run's file writes and refuses each command.
 * @param policy - the policy the caller passed, or undefined when it named none.
 * @returns the policy the run request carries, without `sessionId`, which stays on the host.
 */
function runPolicy(policy: SandboxExecutionPolicy | undefined): SandboxExecutionPolicy | undefined {
  if (policy === undefined) return undefined
  const { mode, workspaceRoot, additionalWritableRoots } = policy
  return { mode, workspaceRoot, ...additionalWritableRoots === undefined ? {} : { additionalWritableRoots } }
}

/**
 * Decide whether a daemon's `auth` reply can serve this host.
 * @param reply - the reply, whose protocol, capabilities and identity decide.
 * @returns the refusal, or undefined when this host can use the connection.
 */
function handshakeRefusal({ protocol, capabilities, daemon }: AuthResponse): ExecHostError | undefined {
  const missing = missingCapabilities(EXEC_HOST_REQUIRED_CAPABILITIES, capabilities)
  if (protocol.major === EXEC_HOST_PROTOCOL_VERSION.major && missing.length === 0) return undefined
  return new ExecHostError(protocolUnsupportedMessage({
    host: { version: packageVersion(), protocol: EXEC_HOST_PROTOCOL_VERSION, requires: EXEC_HOST_REQUIRED_CAPABILITIES },
    daemon: { ...daemon, protocol, capabilities },
  }), EXEC_HOST_PROTOCOL_UNSUPPORTED)
}

/** A daemon's own protocol refusal during the handshake, as this host reports it. */
function unsupportedHandshake(error: unknown): ExecHostError | undefined {
  if (!(error instanceof RemoteRequestError) || error.code !== EXEC_HOST_PROTOCOL_UNSUPPORTED) return undefined
  const remote = { name: error.name, message: error.message, code: error.code }
  return new ExecHostError(error.message, EXEC_HOST_PROTOCOL_UNSUPPORTED, { cause: error, remote })
}

function unreachable(error: unknown): ExecHostError {
  return new ExecHostError(asError(error).message, 'EXEC_HOST_UNREACHABLE', { cause: error })
}

/**
 * Bound one progress log line before it reaches the waiting runs, without splitting a surrogate pair.
 * @param text - Host-produced diagnostic.
 * @returns the original text, or at most 2000 UTF-16 code units.
 */
function progressText(text: string): string {
  const clipped = text.slice(0, 2000)
  const last = clipped.charCodeAt(1999)
  return last >= 0xd800 && last <= 0xdbff ? clipped.slice(0, 1999) : clipped
}

/**
 * A cancelled call with `awaitStop` that left nothing running on the daemon.
 * @param handle - the execution host the run targeted.
 * @param answered - whether the daemon answered the run, or the run was never sent.
 * @param cause - the daemon's answer, or what stopped the call before sending.
 * @returns the `EXEC_HOST_RUN_STOPPED` failure.
 */
function runStopped(handle: ExecHostHandle, answered: boolean, cause: unknown): ExecHostError {
  const message = answered
    ? `Execution host "${handle}" stopped the cancelled run; every process it started has ended`
    : `The run was cancelled before it was sent to execution host "${handle}"; nothing ran there`
  return new ExecHostError(message, 'EXEC_HOST_RUN_STOPPED', { cause })
}

/** The channel ended before a run was sent; a retry may reconnect. */
class ConnectionLostError extends Error {
  override name = 'ConnectionLostError'
}

/** Pausable timer that aborts its signal when the remaining time runs out. */
class Deadline {
  private readonly controller = new AbortController()
  private remaining: number
  private closed = false
  private startedAt = Date.now()
  private timer: NodeJS.Timeout | undefined

  /**
   * @param ms - total running time before the deadline fires.
   * @param reason - creates the abort reason.
   */
  constructor(ms: number, private readonly reason: () => Error) {
    this.remaining = ms
    this.resume()
  }

  /** Aborts when the deadline fires. */
  get signal(): AbortSignal {
    return this.controller.signal
  }

  /** Stop counting, as while a person decides. */
  pause(): void {
    clearTimeout(this.timer)
    this.remaining -= Date.now() - this.startedAt
  }

  /** Continue counting the remaining time. */
  resume(): void {
    if (this.closed) return
    this.startedAt = Date.now()
    this.timer = setTimeout(() => { this.controller.abort(this.reason()) }, Math.max(0, this.remaining))
  }

  /** Stop the deadline for good. */
  clear(): void {
    this.closed = true
    clearTimeout(this.timer)
  }
}

/**
 * Add the channel's end reason to a connection failure, once.
 * @param channel - the channel the operation used.
 * @param error - the error the operation received.
 * @param signal - stops waiting for the channel's end.
 * @returns the error to report.
 */
async function withEnd(channel: ExecHostChannel, error: unknown, signal: AbortSignal): Promise<Error> {
  const reason = asError(error)
  const ended = await abortable(channel.ended, signal)
  // The end may itself be the reason when it closed the connection before the input stream ended.
  return new Error([...new Set([reason.message, ended.message])].join('; '), { cause: reason })
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- preserve the caller's arbitrary AbortSignal reason.
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => { reject(asError(signal.reason)) }
    signal.addEventListener('abort', abort, { once: true })
    promise.then(resolve, reject).finally(() => { signal.removeEventListener('abort', abort) })
  })
}
