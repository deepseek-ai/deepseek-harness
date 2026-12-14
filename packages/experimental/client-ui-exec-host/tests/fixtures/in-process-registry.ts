/** An `execHosts` registry that runs each registered execution-host function in this process over the local filesystem. */
import * as nodeFs from 'node:fs/promises'
import { homedir } from 'node:os'
import * as nodePath from 'node:path'
import {
  type ExecHostCapabilities, type ExecHostContext, type ExecHostDefineOptions, type ExecHostFunction,
  type ExecHostHandlers, type ExecHostInfo, type ExecHostRunner, type ExecHostValue,
} from '@deepseek-ai/dsh-exec-host'
import { HarnessError } from '@deepseek-ai/dsh-error'

/** Message limits of the stand-in connection. */
const LIMITS = { maxMessageBytes: 64 * 1024 }

/**
 * The failure a daemon connection reports for an execution-host function that threw: a harness error whose `remote` field names
 * the thrown error, which the execution-host file operations map back to a file-system code.
 * @param remote - name, message, and code of the error the execution-host function threw.
 * @returns the run failure the connection raises.
 */
export function runFailure(remote: { readonly name: string; readonly message: string; readonly code?: string }): HarnessError {
  return Object.assign(new HarnessError(remote.message, 'EXEC_HOST_RUN_FAILED'), { remote })
}

/** A run confined by nothing: the stand-in runs a directory read, which only reads. */
const SANDBOX = {
  mode: 'danger-full-access',
  enforcement: 'none',
  workspaceRoot: process.cwd(),
  additionalWritableRoots: [],
  canWrite: async () => await Promise.resolve(true),
} as const

/** The `execHosts` surface the Remote reads and its file operations are defined on. */
export interface InProcessRegistry {
  /** Bounds of the stand-in connection. */
  readonly limits: { readonly maxMessageBytes: number }
  /**
   * List the registered execution hosts.
   * @returns the execution hosts this registry was built with.
   */
  list(): readonly ExecHostInfo[]
  /**
   * Admit a handle.
   * @param value - execution host handle.
   * @returns the same handle, which the runs ignore.
   */
  handle(value: string): string
  /**
   * Report the execution host's platform, working directory, optional home directory, and sandbox capability.
   * @param handle - execution host handle.
   * @param options - request cancellation.
   * @returns the capabilities configured for this registry.
   */
  capabilities(handle: string, options: { readonly signal: AbortSignal }): Promise<ExecHostCapabilities>
  /** Run one execution-host function in this process instead of sending it to a daemon. */
  readonly define: <A extends ExecHostValue, T, H extends ExecHostHandlers = Record<never, never>>(
    fn: ExecHostFunction<A, NoInfer<H>>, options: ExecHostDefineOptions<T, H>,
  ) => ExecHostRunner<A, T>
}

/**
 * Run one registered function against this machine's filesystem. A failure keeps the code its function reported, as a
 * daemon connection reports it, so the caller's failure mapping sees the same classes.
 * @param fn - the execution-host function.
 * @param options - validation of its result.
 * @returns a runner that executes the function here.
 */
function inProcess<
  A extends ExecHostValue,
  T,
  H extends ExecHostHandlers = Record<never, never>,
>(fn: ExecHostFunction<A, NoInfer<H>>, options: ExecHostDefineOptions<T, H>): ExecHostRunner<A, T> {
  return async (_handle, args, { signal }) => {
    const env: ExecHostContext<H> = {
      fs: nodeFs,
      files: undefined as never,
      path: nodePath,
      cwd: process.cwd(),
      platform: process.platform,
      sandbox: SANDBOX,
      signal,
      limits: LIMITS,
      exec: () => Promise.reject(new Error('the directory read runs no program')),
      origin: {} as ExecHostContext<H>['origin'],
    }
    signal.throwIfAborted()
    let value: unknown
    try {
      value = await fn(structuredClone(args), env)
    } catch (error) {
      const { name, message } = error as Error
      const code: unknown = (error as { code?: unknown }).code
      throw runFailure(typeof code === 'string' ? { name, message, code } : { name, message })
    }
    return options.result.parse(structuredClone(value))
  }
}

/**
 * Build a registry whose runs execute the shipped execution-host function against this machine's filesystem, so a directory
 * read needs no daemon.
 * @param execHosts - execution hosts the registry lists.
 * @param capabilities - optional working directory and home directory reported by `capabilities()`.
 * @returns the registry.
 */
export function inProcessRegistry(
  execHosts: readonly ExecHostInfo[],
  capabilities: { readonly cwd?: string; readonly home?: string } = {},
): InProcessRegistry {
  const reported: ExecHostCapabilities = {
    platform: process.platform,
    cwd: capabilities.cwd ?? process.cwd(),
    home: capabilities.home ?? homedir(),
    sandbox: { runners: [], enforcement: 'none' },
  }
  return {
    limits: LIMITS,
    list: () => execHosts,
    handle: value => value,
    capabilities: async (_handle, { signal }) => {
      signal.throwIfAborted()
      return await Promise.resolve(reported)
    },
    define: inProcess,
  }
}
