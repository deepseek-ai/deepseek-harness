/** An `environments` registry that runs each registered environment function in this process over the local filesystem. */
import * as nodeFs from 'node:fs/promises'
import * as nodePath from 'node:path'
import { type EnvironmentContext, type EnvironmentDefineOptions, type EnvironmentFunction, type EnvironmentHandlers,
  type EnvironmentInfo, type EnvironmentRunner, type EnvironmentValue } from '@deepseek-ai/dsh-environment'
import { HarnessError } from '@deepseek-ai/dsh-error'

/** Message limits of the stand-in connection. */
const LIMITS = { maxMessageBytes: 64 * 1024 }

/**
 * The failure a daemon connection reports for an environment function that threw: a harness error whose `remote` field names
 * the thrown error, which the environment file operations map back to a file-system code.
 * @param remote - name, message, and code of the error the environment function threw.
 * @returns the run failure the connection raises.
 */
export function runFailure(remote: { readonly name: string; readonly message: string; readonly code?: string }): HarnessError {
  return Object.assign(new HarnessError(remote.message, 'ENVIRONMENT_RUN_FAILED'), { remote })
}

/** A run confined by nothing: the stand-in runs a directory read, which only reads. */
const SANDBOX = {
  mode: 'danger-full-access',
  enforcement: 'none',
  workspaceRoot: process.cwd(),
  additionalWritableRoots: [],
  canWrite: async () => await Promise.resolve(true),
} as const

/** The `environments` surface the Remote reads and its file operations are defined on. */
export interface InProcessRegistry {
  /** Bounds of the stand-in connection. */
  readonly limits: { readonly maxMessageBytes: number }
  /**
   * List the registered environments.
   * @returns the environments this registry was built with.
   */
  list(): readonly EnvironmentInfo[]
  /**
   * Admit a handle.
   * @param value - environment handle.
   * @returns the same handle, which the runs ignore.
   */
  handle(value: string): string
  /** Run one environment function in this process instead of sending it to a daemon. */
  readonly define: <A extends EnvironmentValue, T, H extends EnvironmentHandlers = Record<never, never>>(
    fn: EnvironmentFunction<A, NoInfer<H>>, options: EnvironmentDefineOptions<T, H>,
  ) => EnvironmentRunner<A, T>
}

/**
 * Run one registered function against this machine's filesystem. A failure keeps the code its function reported, as a
 * daemon connection reports it, so the caller's failure mapping sees the same classes.
 * @param fn - the environment function.
 * @param options - validation of its result.
 * @returns a runner that executes the function here.
 */
function inProcess<
  A extends EnvironmentValue,
  T,
  H extends EnvironmentHandlers = Record<never, never>,
>(fn: EnvironmentFunction<A, NoInfer<H>>, options: EnvironmentDefineOptions<T, H>): EnvironmentRunner<A, T> {
  return async (_handle, args, { signal }) => {
    const env: EnvironmentContext<H> = {
      fs: nodeFs,
      path: nodePath,
      cwd: process.cwd(),
      platform: process.platform,
      sandbox: SANDBOX,
      signal,
      limits: LIMITS,
      exec: () => Promise.reject(new Error('the directory read runs no program')),
      origin: {} as EnvironmentContext<H>['origin'],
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
 * Build a registry whose runs execute the shipped environment function against this machine's filesystem, so a directory
 * read needs no daemon.
 * @param environments - environments the registry lists.
 * @returns the registry.
 */
export function inProcessRegistry(environments: readonly EnvironmentInfo[]): InProcessRegistry {
  return { limits: LIMITS, list: () => environments, handle: value => value, define: inProcess }
}
