/**
 * Execution host daemon connection: authenticates one host connection, then serves its `run` and `copy` requests over a
 * byte stream pair. Each run occupies one worker thread of the connection's pool, which evaluates the function source
 * in a fresh `node:vm` context; `exec` processes and origin calls stay on the main thread. The connection keeps the
 * definitions it receives, function sources with their origin method names, by hash until it closes; nothing survives
 * the connection.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, existsSync, openSync, readSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { z } from 'zod'
import {
  asError, definitionHash, HANDSHAKE_LIMITS, EXEC_HOST_CAPABILITIES, EXEC_HOST_PROTOCOL_UNSUPPORTED,
  EXEC_HOST_PROTOCOL_VERSION, MIN_LIMIT_BYTES, RpcPeer, missingCapabilities, protocolUnsupportedMessage,
  type ExecHostDaemonIdentity, type RunDefinition, type ThrownFields,
} from './protocol.ts'
import {
  confinedExec, daemonCapability, execFacts, runSandbox, runnerFailure, spawnFailure, type RunSandbox,
} from './sandbox.ts'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import type { ExecHostAuthMechanism, ExecHostExecResult, ExecHostSandboxCapability } from './types.ts'
import type { FromWorker, ToWorker, WorkerError } from './worker-loop.ts'
import { serveCopy } from './copy.ts'

const positive = z.number().int().positive().max(2_147_483_647)
const versionSchema = z.object({ major: z.number().int().nonnegative(), minor: z.number().int().nonnegative() })

/**
 * The `auth` request: the host's protocol, the capabilities it requires of this daemon, its own version for refusal
 * messages, the accepted mechanisms and the limits for this connection. A field this schema does not
 * know is dropped rather than refused, so a release that adds one still authenticates against this daemon.
 */
const authRequestSchema = z.object({
  protocol: versionSchema,
  requires: z.array(z.string().min(1)),
  host: z.object({ version: z.string().min(1) }),
  mechanisms: z.array(z.string()),
  limits: z.object({
    maxFrameBytes: positive.min(MIN_LIMIT_BYTES), maxMessageBytes: positive.min(MIN_LIMIT_BYTES),
    maxPending: positive, cancelGraceMs: positive, killGraceMs: positive,
  }).refine(({ maxFrameBytes, maxMessageBytes }) => maxFrameBytes <= maxMessageBytes, {
    message: 'maxFrameBytes must not exceed maxMessageBytes', path: ['maxFrameBytes'],
  }),
})
/** The host's `auth` request as this daemon reads it. */
type AuthRequest = z.infer<typeof authRequestSchema>
/**
 * The sandbox policy of one run: absolute paths on the daemon machine, and a mode from the sandbox vocabulary. A field
 * this schema does not know is a protocol error, so a host's state never travels where the daemon cannot honour it.
 */
const policySchema = z.object({
  mode: z.enum(['read-only', 'workspace-write', 'danger-full-access']),
  workspaceRoot: z.string().min(1).refine(root => path.isAbsolute(root), { message: 'workspaceRoot must be absolute' }),
  additionalWritableRoots: z.array(z.string().min(1).refine(root => path.isAbsolute(root), {
    message: 'additionalWritableRoots must be absolute',
  })).optional(),
}).strict().transform(({ mode, workspaceRoot, additionalWritableRoots }): SandboxExecutionPolicy => ({
  mode, workspaceRoot, ...additionalWritableRoots === undefined ? {} : { additionalWritableRoots },
}))
/** A `run` request names its definition by hash and carries the definition until the connection holds it. */
const runSchema = z.object({
  run: z.number().int().positive(), hash: z.string().regex(/^[0-9a-f]{64}$/),
  definition: z.object({ source: z.string(), methods: z.array(z.string()) }).strict().optional(), args: z.unknown(),
  sandbox: policySchema.optional(),
}).strict()

/* v8 ignore start -- source tests always run from .ts; built-daemon.e2e.ts exercises the artifact branch. */
/**
 * Start one daemon worker thread. Built bundles re-enter themselves (`daemon-entry.ts` runs the worker loop when
 * `!isMainThread`); TypeScript source runs install the tsx ESM hook with `tsconfig.base.json` and import `worker-entry.ts`.
 */
function spawnWorker(): Worker {
  if (!import.meta.url.endsWith('.ts')) return new Worker(new URL(import.meta.url), { stdout: true, execArgv: [] })
  const entry = new URL('./worker-entry.ts', import.meta.url)
  let directory = path.dirname(fileURLToPath(entry))
  let tsconfig: string | undefined
  for (;;) {
    const candidate = path.join(directory, 'tsconfig.base.json')
    if (existsSync(candidate)) {
      tsconfig = candidate
      break
    }
    const parent = path.dirname(directory)
    if (parent === directory) break
    directory = parent
  }
  const loader = tsconfig === undefined
    ? ''
    : `import { register } from ${JSON.stringify(import.meta.resolve('tsx/esm/api'))};\nregister({ tsconfig: ${JSON.stringify(tsconfig)} });\n`
  return new Worker(`${loader}await import(${JSON.stringify(entry.href)});\n`, { eval: true, stdout: true, execArgv: [] })
}
/* v8 ignore stop */

const bannerPrefix = '// dsh-exec-host-daemon '

/**
 * Read this daemon's own identity. The version comes from the artifact banner this process runs, which is the only
 * source available to a standalone copy outside any package tree.
 * @param artifact - path of the artifact the daemon was started from, `process.argv[1]` in a served connection.
 * @returns the artifact's path, the version its banner states, and this process's Node.js version and platform; the
 * version is `unknown` when the path states none, as for an unbundled source entry.
 */
export function daemonIdentity(artifact: string | undefined): ExecHostDaemonIdentity {
  const facts = { node: process.versions.node, platform: process.platform }
  if (artifact === undefined) return { ...facts, version: 'unknown', path: 'unknown' }
  return { ...facts, version: bannerVersion(artifact), path: path.resolve(artifact) }
}

/**
 * Read the daemon user's canonical home directory, falling back to `fallback()` when the platform reports none.
 * Resolves symbolic links so the path matches canonical directory listings, and falls back to the raw home path when
 * canonicalization fails.
 * @param readHome - home-directory lookup; defaults to `node:os` `homedir`.
 * @param fallback - fallback directory when the platform reports no home; defaults to `process.cwd`.
 * @returns the canonical home path, the raw home path if it cannot be canonicalized, or `fallback()`.
 */
export function daemonHome(
  readHome: () => string = homedir,
  fallback: () => string = () => process.cwd(),
): string {
  let raw: string
  try {
    raw = readHome()
  } catch {
    // A minimal container or unmapped UID without a resolvable home still authenticates with `cwd` as its home.
    return fallback()
  }
  if (raw === '') return fallback()
  try {
    return realpathSync(raw)
  } catch {
    // A missing or unreadable home directory keeps its raw spelling so callers still know which path failed.
    return raw
  }
}

/** Read the package version out of one artifact's first line. */
function bannerVersion(artifact: string): string {
  let descriptor: number | undefined
  try {
    descriptor = openSync(artifact, 'r')
    const first = Buffer.alloc(4096)
    const count = readSync(descriptor, first, 0, first.length, 0)
    const newline = first.subarray(0, count).indexOf(10)
    const line = first.subarray(0, newline < 0 ? count : newline).toString('utf8')
    if (!line.startsWith(bannerPrefix)) return 'unknown'
    const metadata = JSON.parse(line.slice(bannerPrefix.length)) as { readonly version?: unknown }
    return typeof metadata.version === 'string' && metadata.version !== '' ? metadata.version : 'unknown'
  } catch {
    // An unreadable or unbannered artifact cannot name its release; the refusal still names its path.
    return 'unknown'
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
  }
}

/**
 * Decide whether this daemon serves a host's handshake.
 * @param request - the host's parsed `auth` request.
 * @param identity - this daemon's identity.
 * @returns the refusal, coded `EXEC_HOST_PROTOCOL_UNSUPPORTED`, or undefined when the connection may proceed.
 */
function handshakeRefusal(request: AuthRequest, identity: ExecHostDaemonIdentity): Error | undefined {
  const missing = missingCapabilities(request.requires, EXEC_HOST_CAPABILITIES)
  if (request.protocol.major === EXEC_HOST_PROTOCOL_VERSION.major && missing.length === 0) return undefined
  return Object.assign(new Error(protocolUnsupportedMessage({
    host: { version: request.host.version, protocol: request.protocol, requires: request.requires },
    daemon: { ...identity, protocol: EXEC_HOST_PROTOCOL_VERSION, capabilities: EXEC_HOST_CAPABILITIES },
  })), { code: EXEC_HOST_PROTOCOL_UNSUPPORTED })
}

/** Streams of one host connection and the authentication its execution endpoint accepts. */
export interface ConnectionOptions {
  /** Frames from the host. */
  readonly input: Readable
  /** Frames to the host. */
  readonly output: Writable
  /** Mechanisms the endpoint accepts, in preference order; a channel that does not authenticate never lists `transport`. */
  readonly mechanisms: readonly ExecHostAuthMechanism[]
  /** Time the host has to complete `auth` before the connection closes. */
  readonly authTimeoutMs: number
  /**
   * The confinement this endpoint can enforce, when the caller knows it better than the endpoint's own probe. Omit to
   * probe this process's platform; a test pins the verdicts it exercises this way.
   */
  readonly sandbox?: ExecHostSandboxCapability
  /** Closes the connection and aborts its runs when aborted. */
  readonly signal?: AbortSignal
  /**
   * What this daemon reports about itself in the `auth` reply and in refusals. Omit to read this process's own artifact
   * banner and process facts; a test that spawned no artifact names the identity it exercises.
   */
  readonly identity?: ExecHostDaemonIdentity
  /** Absolute path of the ripgrep executable this connection's runs read as `env.ripgrep`; omit when there is none. */
  readonly ripgrep?: string
}

/** What the host's `auth` fixed for this connection. */
interface Session {
  readonly maxMessageBytes: number
  readonly killGraceMs: number
  readonly cancelGraceMs: number
  /** The confinement this daemon enforces for the connection's runs. */
  readonly sandbox: ExecHostSandboxCapability
}

/** One worker thread of a connection's pool. */
interface PooledWorker {
  readonly thread: Worker
  /** Resolves once the thread has exited. */
  readonly exited: Promise<void>
  /** Whether the worker failed, exited or is terminating; a retired worker takes no further run. */
  retired: boolean
}

/**
 * Serve one host connection until it closes. Until an `auth` request succeeds, any frame other than that request, its
 * parts or a cancellation closes the connection.
 * @param options - streams and accepted mechanisms.
 * @returns the close reason once the host disconnects or the protocol fails, after the connection's workers and
 * `exec` process groups have ended.
 */
export function serveConnection(options: ConnectionOptions): Promise<Error> {
  // Fixed for the connection: the daemon's identity, and with it the facts every refusal and the `auth` reply name.
  const identity = options.identity ?? daemonIdentity(process.argv[1])
  let session: Session | undefined
  const processes = new Set<Promise<void>>()
  const definitions = new Map<string, RunDefinition>()
  const workers = new Set<PooledWorker>()
  const idle = new Set<PooledWorker>()
  let closed = false
  const deadline = setTimeout(() => {
    peer.close(new Error(`Execution host did not authenticate within ${options.authTimeoutMs} ms`))
  }, options.authTimeoutMs)

  /** The definition a run names; a shipped definition is verified and kept for later runs of this connection. */
  const admit = (hash: string, definition: RunDefinition | undefined): RunDefinition => {
    if (definition === undefined) {
      const known = definitions.get(hash)
      if (known === undefined) throw new Error(`Execution host connection holds no definition with hash ${hash}`)
      return known
    }
    if (definitionHash(definition) !== hash) throw new Error(`Execution host definition does not match its hash ${hash}`)
    definitions.set(hash, definition)
    return definition
  }

  const retire = (worker: PooledWorker): void => {
    worker.retired = true
    idle.delete(worker)
  }
  const terminate = (worker: PooledWorker): void => {
    retire(worker)
    void worker.thread.terminate()
  }
  const acquire = (): PooledWorker => {
    const { value: reused } = idle.values().next()
    if (reused !== undefined) {
      idle.delete(reused)
      return reused
    }
    const thread = spawnWorker()
    // Standard output carries the protocol, so worker output is discarded.
    thread.stdout.resume()
    const exited = Promise.withResolvers<void>()
    const worker: PooledWorker = { thread, exited: exited.promise, retired: false }
    // A run in progress fails through its own listeners; an idle worker that fails is only dropped.
    thread.on('error', () => { retire(worker) })
    thread.on('exit', () => {
      retire(worker)
      workers.delete(worker)
      exited.resolve()
    })
    workers.add(worker)
    return worker
  }
  const release = (worker: PooledWorker): void => {
    if (worker.retired) return
    if (closed) terminate(worker)
    else idle.add(worker)
  }

  const execute = async (
    { maxMessageBytes, killGraceMs, cancelGraceMs }: Session, run: number,
    request: Omit<Extract<ToWorker, { type: 'run' }>, 'type' | 'limits' | 'ripgrep'>, signal: AbortSignal,
  ): Promise<unknown> => {
    const { sandbox } = request
    // Ending the run also ends the processes and origin calls it left running.
    const finished = new AbortController()
    const runSignal = AbortSignal.any([signal, finished.signal])
    // The run's `exec` calls, each settling once its process group has ended; the run's answer waits for all of them.
    const runProcesses: Promise<void>[] = []
    const worker = acquire()
    const { thread } = worker
    const outcome = Promise.withResolvers<unknown>()
    const post = (message: ToWorker): void => { thread.postMessage(message) }
    const answer = (id: number, pending: Promise<unknown>): void => {
      void pending.then(value => ({ value }), (error: unknown) => ({ error: describeError(error) })).then((settled) => {
        post({ type: 'settle', id, outcome: settled })
      })
    }
    const onMessage = (message: FromWorker): void => {
      switch (message.type) {
        case 'exec': {
          const pending = exec(message.argv, {
            // Both streams of a result fit one message at two bytes per UTF-16 code unit, beside a margin for the rest.
            ...message.options, tailBytes: Math.max(0, Math.floor((maxMessageBytes - 4096) / 4)), killGraceMs, signal: runSignal,
            sandbox,
          })
          const settled = pending.then(() => {}, () => {
            // The worker receives the failure; the run's answer and shutdown only wait for process cleanup.
          })
          runProcesses.push(settled)
          processes.add(settled)
          void settled.then(() => { processes.delete(settled) })
          answer(message.id, pending)
          return
        }
        case 'call':
          answer(message.id, peer.request('call', { run, method: message.method, params: message.params }, runSignal))
          return
        case 'settle':
          if ('error' in message.outcome) outcome.reject(reviveError(message.outcome.error))
          else outcome.resolve(message.outcome.value)
      }
    }
    const onError = (error: unknown): void => { outcome.reject(reviveError(describeError(error))) }
    const onExit = (code: number): void => {
      outcome.reject(new Error(`Execution host worker exited with code ${code} during the run`))
    }
    // Half of the host's grace leaves the answer time to arrive before the host closes the connection.
    const stopMs = Math.floor(cancelGraceMs / 2)
    let stopping: NodeJS.Timeout | undefined
    const cancel = (): void => {
      post({ type: 'cancel', reason: describeError(signal.reason) })
      stopping = setTimeout(() => {
        outcome.reject(new Error(`Execution host run did not stop within ${stopMs} ms of its cancellation; its worker was terminated`))
        terminate(worker)
      }, stopMs)
    }
    thread.on('message', onMessage).on('error', onError).on('exit', onExit)
    signal.addEventListener('abort', cancel, { once: true })
    try {
      post({ type: 'run', ...request, limits: { maxMessageBytes }, ripgrep: options.ripgrep })
      return await outcome.promise
    } finally {
      signal.removeEventListener('abort', cancel)
      clearTimeout(stopping)
      thread.off('message', onMessage).off('error', onError).off('exit', onExit)
      finished.abort(new Error('Execution host run finished'))
      release(worker)
      // Answering only once every process the run started has ended makes the answer to a cancellation confirm it.
      await Promise.all(runProcesses)
    }
  }

  const copies = new Set<Promise<void>>()
  const peer: RpcPeer = new RpcPeer(options.input, options.output, HANDSHAKE_LIMITS, async (method, params, signal) => {
    if (method === 'auth') {
      if (session !== undefined) throw new Error('Execution host connection is already authenticated')
      const request = authRequestSchema.parse(params)
      const refusal = handshakeRefusal(request, identity)
      if (refusal !== undefined) throw refusal
      const mechanism = options.mechanisms.find(accepted => request.mechanisms.includes(accepted))
      if (mechanism === undefined) {
        throw new Error(`Execution host daemon accepts ${options.mechanisms.join(', ')}; the host offered ${request.mechanisms.join(', ')}`)
      }
      const { killGraceMs, ...limits } = request.limits
      // The probe runs once per connection, at the handshake that first needs its verdict.
      const capability = options.sandbox ?? daemonCapability()
      const reply = {
        mechanism,
        protocol: EXEC_HOST_PROTOCOL_VERSION,
        capabilities: EXEC_HOST_CAPABILITIES,
        platform: identity.platform,
        cwd: process.cwd(),
        home: daemonHome(),
        sandbox: capability,
        daemon: identity,
      }
      // Nothing below throws, so the handshake ends only when `auth` succeeds.
      session = {
        maxMessageBytes: limits.maxMessageBytes, killGraceMs, cancelGraceMs: limits.cancelGraceMs, sandbox: capability,
      }
      peer.endHandshake(limits)
      clearTimeout(deadline)
      return reply
    }
    /* v8 ignore next -- the peer closes on any other request until the handshake ends. */
    if (session === undefined) throw new Error('Execution host connection is not authenticated')
    switch (method) {
      case 'run': {
        const { run, hash, definition, args, sandbox } = runSchema.parse(params)
        // The run's facts fix its file guard and whether its commands can run wrapped, before its worker exists.
        const facts = runSandbox(sandbox, session.sandbox, process.cwd())
        return await execute(session, run, { hash, ...admit(hash, definition), args, sandbox: facts }, signal)
      }
      default: throw new Error(`Unknown execution host method: ${method}`)
    }
  }, { handshake: 'auth', copyHandler: async (path, copyOptions, stream, signal) => {
    const copy = serveCopy(path, copyOptions, stream, signal)
    copies.add(copy)
    try { await copy } finally { copies.delete(copy) }
  } })
  const stop = (): void => { peer.close(asError(options.signal?.reason)) }
  options.signal?.addEventListener('abort', stop, { once: true })
  return peer.closed.then(async (reason) => {
    await Promise.allSettled(copies)
    clearTimeout(deadline)
    options.signal?.removeEventListener('abort', stop)
    closed = true
    for (const worker of idle) terminate(worker)
    // A busy worker ends once its run settles, which cancellation bounds by half of the grace.
    await Promise.all(Array.from(workers, worker => worker.exited))
    await Promise.all(processes)
    return reason
  })
}

/* jscpd:ignore-start -- the worker loop repeats these conversions because a worker evaluates one self-contained
   function and cannot import them. */
/**
 * Error fields sent to a worker. Errors from a worker's `error` event are not native errors of this realm, and their
 * fields need not be strings.
 */
function describeError(error: unknown): WorkerError {
  if (!(error instanceof Error)) return { name: 'Error', message: String(error) }
  const { name, message, code }: ThrownFields = error
  const failure = { name: String(name), message: String(message) }
  return typeof code === 'string' ? { ...failure, code } : failure
}

/** Re-create an error a worker described, with its name, message and string code. */
function reviveError({ name, message, code }: WorkerError): Error {
  return Object.assign(new Error(message), code === undefined ? { name } : { name, code })
}
/* jscpd:ignore-end */

interface ExecOptions {
  readonly cwd?: string | undefined
  readonly input?: string | undefined
  /** Bytes each output stream keeps; earlier bytes are discarded. */
  readonly tailBytes: number
  readonly killGraceMs: number
  readonly signal: AbortSignal
  /** The facts of the run that asked for this command, which decide whether and how it is confined. */
  readonly sandbox: RunSandbox
}

/* v8 ignore start -- one branch per platform; each platform's CI lane exercises its own. */
/** Signal the child's process group on POSIX, where the child leads its own group, and the child on Windows. */
function signalTree(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (process.platform === 'win32' || child.pid === undefined) child.kill(signal)
    else process.kill(-child.pid, signal)
  } catch (error) {
    // ESRCH: the whole group already exited, which is the outcome the signal asks for.
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
  }
}
/* v8 ignore stop */

/** The last bytes of one output stream, in a ring that grows to its capacity and then overwrites the oldest bytes. */
class OutputTail {
  private ring = Buffer.alloc(0)
  private start = 0
  private size = 0
  /** Whether bytes were discarded. */
  truncated = false

  constructor(private readonly capacity: number) {}

  /**
   * Keep `chunk`, discarding the oldest bytes beyond the capacity.
   * @param chunk - the next bytes the stream produced.
   */
  push(chunk: Buffer): void {
    const { capacity } = this
    if (chunk.length === 0) return
    if (chunk.length >= capacity) {
      if (chunk.length > capacity || this.size > 0) this.truncated = true
      this.ring = Buffer.from(chunk.subarray(chunk.length - capacity))
      this.start = 0
      this.size = capacity
      return
    }
    const total = this.size + chunk.length
    if (total > capacity) this.truncated = true
    if (this.ring.length < Math.min(total, capacity)) {
      // Until the ring first fills it holds its bytes from index 0, so growing copies them in order.
      const grown = Buffer.alloc(Math.min(capacity, Math.max(total, this.ring.length * 2)))
      this.ring.copy(grown, 0, 0, this.size)
      this.ring = grown
    }
    const { ring } = this
    const end = (this.start + this.size) % ring.length
    const first = chunk.copy(ring, end)
    chunk.copy(ring, 0, first)
    if (total > capacity) this.start = (this.start + total - capacity) % ring.length
    this.size = Math.min(total, capacity)
  }

  /**
   * The retained bytes as UTF-8, starting at a character boundary when the front was discarded.
   * @returns the retained text.
   */
  text(): string {
    const { ring, start, size } = this
    const bytes = start + size <= ring.length
      ? ring.subarray(start, start + size)
      : Buffer.concat([ring.subarray(start), ring.subarray(0, start + size - ring.length)])
    let skip = 0
    // A discarded front can split a character, which leaves at most three of its continuation bytes.
    while (this.truncated && skip < 3 && skip < bytes.length && ((bytes[skip] as number) & 0xc0) === 0x80) skip++
    return bytes.subarray(skip).toString('utf8')
  }
}

async function exec(
  argv: readonly string[], { cwd, input, tailBytes, killGraceMs, signal, sandbox }: ExecOptions,
): Promise<ExecHostExecResult> {
  // A confined run spawns its runner, which spawns the command; the separator keeps a wrapped argv from reading as
  // runner flags, and the wrap carries the dialect that classifies this mechanism's denials.
  const confinement = confinedExec(argv, sandbox)
  const [command, ...args] = confinement?.wrap.argv ?? argv
  if (command === undefined) return Promise.reject(new TypeError('exec requires a command'))
  let escalation: Promise<void> | undefined
  try {
    return await new Promise<ExecHostExecResult>((resolve, reject) => {
      // An exec started after its run ended rejects instead of leaving an untracked process.
      signal.throwIfAborted()
      // Without input, standard input is the null device, as for a local child whose stdin is ignored: a program such
      // as ripgrep reads a pipe on standard input instead of its working directory.
      const options = { cwd, detached: process.platform !== 'win32' }
      const child = input === undefined
        ? spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] })
        : spawn(command, args, { ...options, stdio: ['pipe', 'pipe', 'pipe'] })
      // Both streams are read until the command exits; each keeps its last `tailBytes` bytes.
      const output = { stdout: new OutputTail(tailBytes), stderr: new OutputTail(tailBytes) }
      let failure: Error | undefined
      for (const stream of ['stdout', 'stderr'] as const) {
        child[stream].on('data', (chunk: Buffer) => { output[stream].push(chunk) })
      }
      const abort = (): void => {
        failure ??= asError(signal.reason)
        signalTree(child, 'SIGTERM')
        // The group may outlive its direct child; shutdown waits until escalation reaches it.
        escalation = new Promise(resolve => setTimeout(() => {
          signalTree(child, 'SIGKILL')
          resolve()
        }, killGraceMs))
      }
      signal.addEventListener('abort', abort, { once: true })
      // Under confinement the runner starts first, so a spawn rejection means the command never ran.
      child.on('error', (error) => { failure ??= spawnFailure(confinement, error) })
      child.on('close', (exitCode, exitSignal) => {
        signal.removeEventListener('abort', abort)
        const stderr = output.stderr.text()
        // An abort outranks the runner's own failure, which outranks the command's.
        const settled = failure ?? runnerFailure(confinement, exitCode, stderr)
        if (settled !== undefined) {
          reject(settled)
          return
        }
        resolve({
          exitCode,
          signal: exitSignal,
          stdout: output.stdout.text(),
          stderr,
          stdoutTruncated: output.stdout.truncated,
          stderrTruncated: output.stderr.truncated,
          sandbox: execFacts(confinement, sandbox, exitCode, stderr),
        })
      })
      // EPIPE from a child that exits without reading stdin is not an exec failure.
      /* v8 ignore next -- depends on the child closing stdin before the write completes. */
      child.stdin?.on('error', () => {})
      child.stdin?.end(input)
    })
  } finally {
    await escalation
  }
}
