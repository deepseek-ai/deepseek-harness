/**
 * The files one file-tool call reads and writes: `ctx.fs` in the Session's working directory for a local call, or
 * the environment's files through `ctx.environments` for a call that targets a non-local environment. A mutation in
 * an environment passes the call's sandbox policy, mapped onto that machine's own paths, so the daemon enforces
 * exactly what a local call under the same policy leaves to this host.
 * @module @deepseek-ai/dsh-tool-fs/environment
 */

import type { Context } from '@deepseek-ai/cordis'
import type { EnvironmentRegistry } from '@deepseek-ai/dsh-environment'
import type { FileSystem } from '@deepseek-ai/dsh-fs'
import type { EscalationEnvironment, SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import { remoteSandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import { EnvironmentUnavailableError, type ToolEnvironmentTarget, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { EnvironmentFiles } from '@deepseek-ai/dsh-fs-env'
import { sessionResolveOptions } from './session-cwd.ts'

/** The filesystem operations of the file tools. */
export type FileOperations = Pick<FileSystem,
  | 'resolve' | 'processPath' | 'stat' | 'lstat' | 'readText' | 'streamText' | 'readBytes'
  | 'writeText' | 'editText' | 'patchText' | 'deleteFile' | 'moveFile'>

/** Files of one call's environment. */
export interface CallFiles {
  readonly fs: FileOperations
  /** Options for `fs.resolve()` and `fs.lstat()`: the working directory and the call's cancellation. */
  readonly resolveOptions: { readonly cwd?: string; readonly signal?: AbortSignal }
}

/**
 * The files of a local call.
 * @param ctx - plugin context supplying `ctx.fs` and the working directory.
 * @param exec - the call.
 * @returns `ctx.fs` with the Session's working directory.
 */
export async function localFiles(ctx: Context, exec: ToolExecution): Promise<CallFiles> {
  return { fs: ctx.fs, resolveOptions: await sessionResolveOptions(ctx, exec) }
}


/**
 * Selects the files of each call for the file tools of one plugin. While an `environments` service is loaded, it
 * holds the environment file functions defined once for that service.
 */
export class CallFileSelection {
  private environment: { readonly environments: EnvironmentRegistry; readonly files: EnvironmentFiles } | undefined

  /**
   * Follow the optional `environments` service for the lifetime of `ctx`.
   * @param ctx - plugin context supplying `ctx.fs`, the working directory, and the optional `environments` service.
   */
  constructor(private readonly ctx: Context) {
    ctx.inject(['environments'], (scope) => {
      this.environment = { environments: scope.environments, files: new EnvironmentFiles(scope.environments) }
      scope.effect(() => () => { this.environment = undefined }, 'tool-fs environment files')
    })
  }

  /**
   * Map the policy this host resolved for one environment call onto that machine with `remoteSandboxPolicy`: the
   * workspace root becomes the call's directory there, else the environment's default directory.
   * @param exec - the call; its cancellation.
   * @param target - the environment the call's mutations run in.
   * @param policy - the standing or approved policy this host resolved, or undefined under an unsandboxed backend.
   * @returns the policy each mutation of the call passes, or undefined to pass none.
   * @throws EnvironmentUnavailableError when no `environments` service is loaded.
   */
  async sandbox(
    exec: ToolExecution, target: ToolEnvironmentTarget, policy: SandboxExecutionPolicy | undefined,
  ): Promise<SandboxExecutionPolicy | undefined> {
    const environments = this.registry(target)
    const handle = environments.handle(target.id)
    return remoteSandboxPolicy(policy, target.cwd, async () => (await environments.capabilities(handle, { signal: exec.signal })).cwd)
  }

  /**
   * The environment an escalation prompt names: its display name and the directory the call runs in there, which is
   * the call's own directory, else the environment's default directory.
   * @param exec - the call; its cancellation.
   * @param target - the environment the call runs in.
   * @returns the name and directory to show.
   * @throws EnvironmentUnavailableError when no `environments` service is loaded.
   */
  async escalationEnvironment(exec: ToolExecution, target: ToolEnvironmentTarget): Promise<EscalationEnvironment> {
    const environments = this.registry(target)
    const handle = environments.handle(target.id)
    const directory = target.cwd ?? (await environments.capabilities(handle, { signal: exec.signal })).cwd
    return { name: environments.get(handle).displayName, directory }
  }

  /**
   * The registry a call bound to `target` runs in.
   * @param target - the environment the call runs in, which a failure names.
   * @returns the loaded registry.
   * @throws EnvironmentUnavailableError when no `environments` service is loaded.
   */
  private registry(target: ToolEnvironmentTarget): EnvironmentRegistry {
    const environment = this.environment
    if (environment === undefined) throw new EnvironmentUnavailableError(target.id)
    return environment.environments
  }

  /**
   * Select the files one call reads and writes. Relative paths of an environment call resolve against the directory its
   * target names, else the environment's default directory.
   * @param exec - the call.
   * @returns the local files for a local call; the target environment's files otherwise.
   * @throws EnvironmentUnavailableError when the call targets an environment and no `environments` service is loaded.
   */
  async files(exec: ToolExecution): Promise<CallFiles> {
    const target = exec.environment
    if (target === undefined) return localFiles(this.ctx, exec)
    if (this.environment === undefined) throw new EnvironmentUnavailableError(target.id)
    const { environments, files } = this.environment
    return {
      fs: files.files(environments.handle(target.id)),
      resolveOptions: { ...target.cwd === undefined ? {} : { cwd: target.cwd }, signal: exec.signal },
    }
  }
}
