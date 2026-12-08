/**
 * Worker-thread half of daemon runs. The daemon ships as one file and starts every worker from the source text of
 * {@link runWorker} and `fileOperation`, so that function uses only its port, `fileOp`, globals and
 * `process.getBuiltinModule`.
 */

import type { Script } from 'node:vm'
import type { MessagePort } from 'node:worker_threads'
import type { FsDirEntry, FsErrorCode, FsInfo, FsTargetKey, FsVersion } from '@deepseek-ai/dsh-fs'
import type { fileOperation, FileOperationRequest, FileOperationResults } from '@deepseek-ai/dsh-util-file-operations/operation'
import type { ThrownFields } from './protocol.ts'
import type { RunSandbox } from './sandbox.ts'
import type {
  ExecHostContext, ExecHostContextFiles, ExecHostExecResult, ExecHostHandler, ExecHostLimits,
  ExecHostSandbox, ExecHostValue,
} from './types.ts'

/** An error crossing the worker boundary; structured cloning alone drops custom names and `code`. */
export interface WorkerError {
  /** Error name, such as `TypeError`. */
  readonly name: string
  /** Error message. */
  readonly message: string
  /** The error's `code` property, when it is a string. */
  readonly code?: string
}

/** How a run, an `exec` or an origin call settled. */
export type WorkerOutcome = { readonly value: unknown } | { readonly error: WorkerError }

/**
 * A message from the daemon's main thread to a worker: start a run, abort the current run's `env.signal`, or settle
 * the worker's `exec` or origin request `id`.
 */
export type ToWorker =
  | {
    readonly type: 'run'
    readonly hash: string
    readonly source: string
    readonly args: unknown
    readonly methods: readonly string[]
    readonly limits: ExecHostLimits
    /** The run's sandbox facts; the worker reads the policy fields and leaves `policy` and `runner` to the daemon. */
    readonly sandbox: RunSandbox
    /** The daemon's `--ripgrep` executable, read as `env.ripgrep`; undefined when the daemon has none. */
    readonly ripgrep: string | undefined
  }
  | { readonly type: 'cancel'; readonly reason: WorkerError }
  | { readonly type: 'settle'; readonly id: number; readonly outcome: WorkerOutcome }

/** A message from a worker to the daemon's main thread: an `exec` or origin request, or the outcome of its run. */
export type FromWorker =
  | {
    readonly type: 'exec'
    readonly id: number
    readonly argv: readonly string[]
    readonly options: { readonly cwd?: string | undefined; readonly input?: string | undefined }
  }
  | { readonly type: 'call'; readonly id: number; readonly method: string; readonly params: unknown }
  | { readonly type: 'settle'; readonly outcome: WorkerOutcome }

/** Handlers for the errors that no code of a worker caught, which the worker's `process` events deliver. */
export interface WorkerErrorHandlers {
  /** Fails the run in progress with the exception; between runs, reports it on standard error and keeps serving. */
  readonly uncaughtException: (error: unknown) => void
  /** Reports the rejection on standard error without ending the run in progress. */
  readonly unhandledRejection: (reason: unknown) => void
}

type RunContext = ExecHostContext<Record<string, ExecHostHandler>>

/** One fenced member of `node:fs/promises`: the parameter indexes whose paths the policy checks, and `open`'s flags. */
interface Fence {
  readonly paths: readonly number[]
  /** The parameter holding `open`'s flags; a call whose flags do not write is not fenced, and its handle's writes are. */
  readonly flags?: number
  /** The parameter holding an options object whose `flag` names the access; a call whose flag does not write is not fenced. */
  readonly option?: number
}


/**
 * Serve the runs posted to `port`, one at a time. Each run evaluates its source in a fresh `node:vm` context; the
 * worker compiles the source of each definition hash once. `exec` and origin calls become requests to the main thread;
 * their ids grow across runs, so a reply arriving after its run finished settles only that run's request.
 * @param port - the channel to the daemon's main thread.
 * @param fileOp - self-contained `@deepseek-ai/dsh-util-file-operations` executor backing `env.files`.
 * @returns the handlers the worker installs for errors that no code caught.
 */
export function runWorker(port: MessagePort, fileOp: typeof fileOperation): WorkerErrorHandlers {
  const vm = process.getBuiltinModule('node:vm')
  const fs = process.getBuiltinModule('node:fs/promises')
  const { constants } = process.getBuiltinModule('node:fs')
  const path = process.getBuiltinModule('node:path')

  /**
   * The path one `node:fs/promises` argument names, in the three forms that face documents. Declared here because the
   * worker evaluates this function's own text, which cannot see module-scope helpers.
   * @param argument - the argument at a path position.
   * @returns the path as a string, or undefined for a form this face does not document.
   */
  const pathFormOf = (argument: unknown): string | undefined => {
    if (typeof argument === 'string') return argument
    if (argument instanceof URL) return process.getBuiltinModule('node:url').fileURLToPath(argument)
    if (Buffer.isBuffer(argument)) return argument.toString()
    return undefined
  }

  /**
   * Write-class members of `node:fs/promises` and the parameters that name what they change. A hard link is fenced on
   * both sides: the new name, and the existing file whose bytes it would expose to a write under a link inside the roots.
   */
  const FENCED: { readonly [member: string]: Fence } = {
    writeFile: { paths: [0] },
    appendFile: { paths: [0] },
    copyFile: { paths: [1] },
    cp: { paths: [1] },
    mkdir: { paths: [0] },
    mkdtemp: { paths: [0] },
    mkdtempDisposable: { paths: [0] },
    rename: { paths: [0, 1] },
    unlink: { paths: [0] },
    rm: { paths: [0] },
    rmdir: { paths: [0] },
    chmod: { paths: [0] },
    chown: { paths: [0] },
    lchown: { paths: [0] },
    lchmod: { paths: [0] },
    truncate: { paths: [0] },
    utimes: { paths: [0] },
    lutimes: { paths: [0] },
    symlink: { paths: [1] },
    link: { paths: [0, 1] },
    open: { paths: [0], flags: 1 },
    readFile: { paths: [0], option: 1 },
  }


  /**
   * `FileHandle` members that change a file through a handle opened without write access: `chmod`, `chown`, `utimes`,
   * `truncate` and the writes need no `O_WRONLY`/`O_RDWR` on POSIX, so a read-only handle would escape the fence.
   */
  const MUTATING_HANDLE: ReadonlySet<string> = new Set([
    'chmod', 'chown', 'utimes', 'truncate', 'write', 'writev', 'writeFile', 'appendFile',
  ])

  const { types } = process.getBuiltinModule('node:util')
  /** `open` flags that reach a file for writing: any of them fences the target path. */
  const WRITE_ACCESS = constants.O_WRONLY | constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | constants.O_TRUNC
  const scripts = new Map<string, Script>()
  const requests = new Map<number, PromiseWithResolvers<unknown>>()
  let nextRequest = 1
  /** The run in progress: its signal's controller and the function that ends it. */
  let current: { readonly controller: AbortController; readonly finish: (outcome: WorkerOutcome) => void } | undefined

  // Errors thrown in a run's context belong to another realm, which `instanceof Error` does not recognize. Code can
  // throw any value, including one whose fields are not strings or cannot be read, so describing never fails.
  const describe = (error: unknown): WorkerError => {
    try {
      if (!types.isNativeError(error)) return { name: 'Error', message: String(error) }
      const { name, message, code }: ThrownFields = error
      const failure = { name: String(name), message: String(message) }
      return typeof code === 'string' ? { ...failure, code } : failure
    } catch {
      return { name: 'Error', message: 'Execution host run threw a value that cannot be described' }
    }
  }
  const revive = ({ name, message, code }: WorkerError): Error =>
    Object.assign(new Error(message), code === undefined ? { name } : { name, code })
  // Values that structured clone cannot copy fail with the text the connection reports for them.
  const unsendable = (error: unknown): string =>
    `Execution host cannot send a value that structured clone does not support: ${describe(error).message}`

  const request = async (message: (id: number) => FromWorker, signal: AbortSignal): Promise<unknown> => {
    // A cancelled or finished run starts no request; code that outlives its run cannot act for a later one.
    signal.throwIfAborted()
    const id = nextRequest++
    const reply = Promise.withResolvers<unknown>()
    requests.set(id, reply)
    try {
      port.postMessage(message(id))
    } catch (error) {
      // Parameters that cannot be cloned never reach the main thread.
      requests.delete(id)
      throw new Error(unsendable(error), { cause: error })
    }
    return await reply.promise
  }

  const run = async ({ hash, source, args, methods, limits, sandbox: facts, ripgrep }: Extract<ToWorker, { type: 'run' }>): Promise<void> => {
    const controller = new AbortController()
    const { signal } = controller
    const timers = new Set<NodeJS.Timeout>()
    let ended = false
    const track = (timer: NodeJS.Timeout): NodeJS.Timeout => {
      // A timer started by code that outlives its run never fires.
      if (ended) clearTimeout(timer)
      else timers.add(timer)
      return timer
    }
    const clear = (timer: NodeJS.Timeout): void => {
      timers.delete(timer)
      clearTimeout(timer)
    }
    /** `AbortSignal.timeout`, with a timer that ends with the run like the run's other timers. */
    const timeout = (delay: number): AbortSignal => {
      if (!Number.isInteger(delay) || delay < 0 || delay > 0xFFFF_FFFF) {
        throw new RangeError(`AbortSignal.timeout requires an integer delay from 0 to 4294967295; received ${String(delay)}`)
      }
      const timed = new AbortController()
      track(setTimeout(() => { timed.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')) }, delay))
      return timed.signal
    }
    /** End the run once, whether its function settled or an uncaught exception failed it, and send its outcome. */
    const finish = (outcome: WorkerOutcome): void => {
      if (ended) return
      ended = true
      current = undefined
      controller.abort(new Error('Execution host run finished'))
      for (const timer of timers) clearTimeout(timer)
      try {
        port.postMessage({ type: 'settle', outcome } satisfies FromWorker)
      } catch (error) {
        // A result that cannot be cloned fails its run instead.
        port.postMessage({ type: 'settle', outcome: { error: { name: 'Error', message: unsendable(error) } } } satisfies FromWorker)
      }
    }
    current = { controller, finish }
    /**
     * Resolve a path to its real location: every existing component followed, the missing suffix kept. A dangling
     * symbolic link resolves to its target, where a write through it would land; `realpath` fails `ELOOP` on a cycle or
     * an over-long chain, which bounds the links followed.
     * @param target - the path to resolve.
     */
    const canonical = async (target: string): Promise<string> => {
      const missing: string[] = []
      for (let current = path.resolve(target);;) {
        try {
          const real = await fs.realpath(current)
          return missing.length === 0 ? real : path.join(real, ...missing)
        } catch (error) {
          // A component that does not exist yet is appended to its nearest existing ancestor; any other failure is the
          // caller's own, such as a directory it may not traverse.
          const code = (error as NodeJS.ErrnoException).code
          if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
          let link: string | undefined
          try {
            link = await fs.readlink(current)
          } catch (_notLink) {
            // Not a symbolic link, or not there at all: the component is missing, as the realpath failure said.
          }
          if (link !== undefined) {
            const resolved = await canonical(path.resolve(path.dirname(current), link))
            return missing.length === 0 ? resolved : path.join(resolved, ...missing)
          }
          const parent = path.dirname(current)
          // The filesystem root resolves on every supported host; the guard keeps a host where it cannot from looping.
          /* v8 ignore next -- depends on the root directory being unreadable. */
          if (parent === current) return path.resolve(target)
          missing.unshift(path.basename(current))
          current = parent
        }
      }
    }
    /** Whether a resolved path is one of the run's writable roots or lies beneath one. */
    const inside = (resolved: string): boolean => facts.writableRoots.some((root) => {
      const relative = path.relative(root, resolved)
      return relative !== '..' && !relative.startsWith(`..${path.sep}`)
    })
    /** The refusal of one write-class operation, naming the path, the mode and the roots that would have allowed it. */
    const denied = (operation: string, target: string, resolved: string): Error => {
      const located = resolved === target ? `"${target}"` : `"${target}" (resolves to "${resolved}")`
      const roots = facts.mode === 'workspace-write' ? [facts.workspaceRoot, ...facts.additionalWritableRoots] : []
      return Object.assign(
        new Error(
          `cannot ${operation} ${located}: file access denied under ${facts.mode} mode`
          + (roots.length === 0 ? '' : `; writable roots: ${roots.join(', ')}`),
        ),
        // Inline: a worker evaluates this function's text and cannot import the daemon's modules.
        { name: 'SandboxError', code: 'SANDBOX_DENIED' },
      )
    }
    /** Whether `open`'s flags reach the file for writing; a read-only handle writes nothing, so it is not fenced. */
    const writesFlags = (flags: unknown): boolean => {
      if (typeof flags === 'string') return flags.startsWith('w') || flags.startsWith('a') || flags.includes('+')
      // A numeric access mode is fenced by its write bits; any other form is Node's own TypeError.
      return typeof flags === 'number' && (flags & WRITE_ACCESS) !== 0
    }
    /** This run's sandbox policy, read-only: a frozen object cannot be widened by the code it governs. */
    const sandbox: ExecHostSandbox = Object.freeze({
      mode: facts.mode,
      enforcement: facts.enforcement,
      workspaceRoot: facts.workspaceRoot,
      additionalWritableRoots: Object.freeze([...facts.additionalWritableRoots]),
      async canWrite(absolutePath: string): Promise<boolean> {
        if (facts.mode === 'danger-full-access') return true
        if (facts.mode === 'read-only') return false
        return inside(await canonical(absolutePath))
      },
    })
    /** `env.fs`: every write-class operation fences its target path by the policy; reads pass through. */
    const fencedFs = (): typeof fs => {
      if (facts.mode === 'danger-full-access') return fs
      const fence = async (operation: string, params: readonly unknown[], paths: readonly number[]): Promise<void> => {
        for (const index of paths) {
          const argument = params[index]
          // `node:fs/promises` takes a path as a string, a file URL or a byte buffer; each names the same target.
          const target = pathFormOf(argument)
          // A path form this face does not document is Node's own TypeError, not a policy decision.
          if (target === undefined) continue
          // `read-only` mutates nothing, whatever the target resolves to.
          if (facts.mode === 'read-only') throw denied(operation, target, target)
          const resolved = await canonical(target)
          if (inside(resolved)) continue
          throw denied(operation, target, resolved)
        }
      }
      return new Proxy(fs, {
        get: (target, key, receiver): unknown => {
          const spec = typeof key === 'string' ? FENCED[key] : undefined
          if (spec === undefined) return Reflect.get(target, key, receiver)
          const operation = Reflect.get(target, key, receiver) as (...params: unknown[]) => Promise<unknown>
          return async (...params: unknown[]): Promise<unknown> => {
            const option: unknown = spec.option === undefined ? undefined : params[spec.option]
            // An encoding string is not a flag; only an options object names the access.
            const flag = typeof option === 'object' && option !== null ? (option as { flag?: unknown }).flag : undefined
            const reading = spec.option !== undefined && !writesFlags(flag)
            if (reading) return await operation.apply(target, params)
            const confined = spec.flags !== undefined && !writesFlags(params[spec.flags])
            if (!confined) await fence(String(key), params, spec.paths)
            const result = await operation.apply(target, params)
            if (!confined) return result
            // A handle opened for reading still changes metadata, so every mutating member checks the same path.
            return new Proxy(result as object, {
              get: (handle, member): unknown => {
                const value: unknown = Reflect.get(handle, member)
                if (typeof member !== 'string' || !MUTATING_HANDLE.has(member) || typeof value !== 'function') return value
                return async (...args: unknown[]): Promise<unknown> => {
                  await fence(`${String(key)}.${member}`, params, spec.paths)
                  return await (value as (...rest: unknown[]) => Promise<unknown>).apply(handle, args)
                }
              },
            })
          }
        },
      })
    }
    try {
      let script = scripts.get(hash)
      if (script === undefined) {
        script = new vm.Script(`(${source})`, { filename: 'exec-host-run.js' })
        scripts.set(hash, script)
      }
      // A fresh context per run gives each run its own global object. The utilities it supplies are this worker's
      // objects, shared by every run the worker serves.
      const fn: unknown = script.runInContext(vm.createContext({
        // esbuild's keepNames output, which the tsx source launch emits, calls `__name` from nested named functions;
        // it only sets `.name`, so a no-op suffices.
        __name: (target: unknown) => target,
        setTimeout: (callback: unknown, delay?: number, ...values: unknown[]): NodeJS.Timeout => {
          if (typeof callback !== 'function') throw new TypeError('setTimeout requires a callback function')
          const fire = callback as (...values: unknown[]) => unknown
          const timer = track(setTimeout(() => {
            timers.delete(timer)
            fire(...values)
          }, delay))
          // Refreshing a timeout that already fired schedules it again, so it is tracked again.
          const refresh = timer.refresh.bind(timer)
          timer.refresh = () => track(refresh())
          return timer
        },
        setInterval: (callback: (...values: unknown[]) => void, delay?: number, ...values: unknown[]) =>
          track(setInterval(callback, delay, ...values)),
        clearTimeout: clear,
        clearInterval: clear,
        queueMicrotask, Buffer, TextEncoder, TextDecoder, URL, URLSearchParams, structuredClone, AbortController,
        AbortSignal: new Proxy(AbortSignal, {
          get: (target, key, receiver): unknown => key === 'timeout' ? timeout : Reflect.get(target, key, receiver),
        }),
        atob, btoa, performance,
      }))
      if (typeof fn !== 'function') throw new TypeError('Execution host source must evaluate to a function')
      const fenced = fencedFs()
      const basisMaxBytes = Math.max(0, Math.floor((limits.maxMessageBytes - 4096) / 2))
      const failFs = (code: FsErrorCode, message: string): Error => revive({ name: 'FsError', message, code })
      const runSignal = (callSignal?: AbortSignal): AbortSignal =>
        callSignal === undefined ? signal : AbortSignal.any([signal, callSignal])
      const callOp = async <R extends FileOperationRequest>(req: R, callSignal?: AbortSignal): Promise<FileOperationResults[R['op']]> => {
        try {
          return await fileOp(req, {
            fs: fenced, path, platform: process.platform, cwd: process.cwd(), signal: runSignal(callSignal), limits, sandbox,
          })
        } catch (error) {
          const { message, code } = describe(error)
          if (code !== undefined && code.startsWith('FS_')) throw failFs(code as FsErrorCode, message)
          throw error
        }
      }
      const checkedOp = async <R extends FileOperationRequest>(
        req: R, verb: string, callSignal?: AbortSignal,
      ): Promise<FileOperationResults[R['op']]> => {
        const sig = runSignal(callSignal)
        const checkAborted = (): void => { if (sig.aborted) throw failFs('FS_ABORTED', `${verb} aborted`) }
        checkAborted()
        const out = await callOp(req, callSignal)
        checkAborted()
        return out
      }
      const readText: ExecHostContextFiles['readText'] = (target, callSignal) =>
        callOp({ op: 'read', path: target.targetKey, display: target.displayPath }, callSignal)
      const files: ExecHostContextFiles = {
        async resolve(filePath, opts) {
          const { display, real } = await checkedOp({ op: 'resolve', path: filePath, cwd: opts?.cwd }, 'resolve', opts?.signal)
          return { targetKey: real as FsTargetKey, displayPath: display }
        },
        processPath: target => target.targetKey,
        async stat(target, callSignal) {
          const info = await checkedOp({ op: 'stat', path: target.targetKey }, 'stat', callSignal)
          return info === null ? undefined : { version: info.version as FsVersion, type: info.type as FsInfo['type'], size: info.size }
        },
        async lstat(filePath, opts, callSignal) {
          const info = await checkedOp({ op: 'lstat', path: filePath, cwd: opts?.cwd }, 'lstat', callSignal)
          return info === null ? undefined : { version: info.version as FsVersion, type: info.type, size: info.size }
        },
        async listDir(target, callSignal): Promise<FsDirEntry[]> {
          const entries = await callOp({ op: 'list', path: target.targetKey, display: target.displayPath }, callSignal)
          return entries.map(({ name, display, real, info }) => ({
            name,
            type: (info?.type ?? 'other') as FsDirEntry['type'],
            target: { targetKey: real as FsTargetKey, displayPath: display },
            ...info === null ? {} : { version: info.version as FsVersion },
            ...info?.type === 'file' ? { size: info.size } : {},
          }))
        },
        readText,
        async streamText(target, callSignal) {
          const text = await readText(target, callSignal)
          return (async function* () { yield await Promise.resolve(text) })()
        },
        readBytes: (target, callSignal, maxBytes) =>
          callOp({ op: 'bytes', path: target.targetKey, display: target.displayPath, maxBytes }, callSignal),
        async writeText(target, content, expected, callSignal) {
          const outcome = await callOp({
            op: 'write', path: target.targetKey, display: target.displayPath, content, expected, basisMaxBytes,
          }, callSignal)
          return { ...outcome, version: outcome.version as FsVersion, after: content.replaceAll('\r\n', '\n') }
        },
        async writeBytes(target, data, expected, callSignal) {
          const outcome = await callOp({
            op: 'write', path: target.targetKey, display: target.displayPath, content: data, expected, basisMaxBytes: 0,
          }, callSignal)
          return { operation: outcome.operation, version: outcome.version as FsVersion }
        },
        async editText(target, edit, expected, callSignal) {
          const outcome = await callOp({
            op: 'edit', path: target.targetKey, display: target.displayPath, edit, expected: expected?.version,
          }, callSignal)
          return { ...outcome, version: outcome.version as FsVersion }
        },
        deleteFile: (target, expected, callSignal) =>
          callOp({ op: 'delete', path: target.targetKey, display: target.displayPath, expected: expected?.version, basisMaxBytes }, callSignal),
        async moveFile(source, destination, moveOptions, callSignal) {
          if (source.targetKey === destination.targetKey) throw failFs('FS_SAME_TARGET', `cannot move "${source.displayPath}" to itself`)
          if (moveOptions.hunks !== undefined) throw failFs('FS_IO_ERROR', `cannot move "${source.displayPath}": patch hunks are not supported in env.files`)
          const loaded = await callOp({
            op: 'load', path: source.targetKey, display: source.displayPath, verb: 'move',
            expected: moveOptions.expectedSource?.version,
            destination: { path: destination.targetKey, display: destination.displayPath, expected: moveOptions.expectedDestination },
          }, callSignal)
          const moved = await callOp({
            op: 'move', source: source.targetKey, sourceDisplay: source.displayPath, sourceVersion: loaded.version,
            destination: destination.targetKey, destinationDisplay: destination.displayPath,
            content: loaded.content, crlf: loaded.crlf, expected: moveOptions.expectedDestination, basisMaxBytes,
          }, callSignal)
          const outcome = { operation: moved.operation, version: moved.version as FsVersion, before: moved.before, after: loaded.content }
          const sourceBefore = Buffer.byteLength(loaded.content, 'utf8') < basisMaxBytes ? loaded.content : null
          if (moved.sourceFailure === null) return { sourceBefore, destination: outcome, sourceDeleted: true }
          return { sourceBefore, destination: outcome, sourceDeleted: false, sourceFailure: moved.sourceFailure }
        },
      }
      const env: RunContext = {
        fs: fenced, files, path, cwd: process.cwd(), platform: process.platform, sandbox, signal, limits,
        ...ripgrep === undefined ? {} : { ripgrep },
        exec: (argv, options) => request(id => ({
          type: 'exec', id, argv, options: { cwd: options?.cwd, input: options?.input },
        }), signal) as Promise<ExecHostExecResult>,
        origin: Object.fromEntries(methods.map(method => [
          method, (params?: ExecHostValue) => request(id => ({ type: 'call', id, method, params }), signal),
        ] as const)),
      }
      finish({ value: await (fn as (args: unknown, env: RunContext) => unknown)(args, env) })
    } catch (error) {
      finish({ error: describe(error) })
    }
  }

  /** Write one line about an error that no code caught to standard error. */
  const report = (kind: string, error: unknown): void => {
    process.stderr.write(`execution host worker: ${kind}: ${describe(error).message}\n`)
  }

  port.on('message', (message: ToWorker) => {
    switch (message.type) {
      case 'run':
        void run(message)
        return
      case 'cancel':
        current?.controller.abort(revive(message.reason))
        return
      case 'settle': {
        const reply = requests.get(message.id)
        if (reply === undefined) return
        requests.delete(message.id)
        if ('error' in message.outcome) reply.reject(revive(message.outcome.error))
        else reply.resolve(message.outcome.value)
      }
    }
  })

  return {
    // Code left over from a finished run, such as an abort listener, can throw between runs.
    uncaughtException: (error) => {
      if (current === undefined) report('uncaught exception outside a run', error)
      else current.finish({ error: describe(error) })
    },
    unhandledRejection: (reason) => { report('unhandled rejection', reason) },
  }
}
