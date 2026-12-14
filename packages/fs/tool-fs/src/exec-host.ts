/**
 * The files one file-tool call reads and writes: `ctx.fs` in the Session's working directory for a local call, or
 * the exec host's files through `ctx.execHosts` for a call that targets a non-local exec host. A mutation on
 * an exec host passes the call's sandbox policy, mapped onto that machine's own paths, so the daemon enforces
 * exactly what a local call under the same policy leaves to this host.
 * @module @deepseek-ai/dsh-tool-fs/exec-host
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ExecHostRegistry } from '@deepseek-ai/dsh-exec-host'
import type { FileSystem } from '@deepseek-ai/dsh-fs'
import type { EscalationHost, SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import { remoteSandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import { HostUnavailableError, type ToolHostTarget, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { ExecHostFiles, type ExecHostFileOperations } from '@deepseek-ai/dsh-fs-exec-host'
import { sessionResolveOptions } from './session-cwd.ts'

/** The filesystem operations of the file tools. */
export type FileOperations = Pick<FileSystem,
  | 'resolve' | 'processPath' | 'stat' | 'lstat' | 'readText' | 'streamText' | 'readBytes'
  | 'writeText' | 'editText' | 'patchText' | 'deleteFile' | 'moveFile'>
  & Partial<Pick<ExecHostFileOperations, 'readRegular'>>

/** Files of one call's execution host. */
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
 * Selects the files of each call for the file tools of one plugin. While an `execHosts` service is loaded, it
 * holds the exec-host file functions defined once for that service.
 */
export class CallFileSelection {
  private execHost: { readonly execHosts: ExecHostRegistry; readonly files: ExecHostFiles } | undefined

  /**
   * Follow the optional `execHosts` service for the lifetime of `ctx`.
   * @param ctx - plugin context supplying `ctx.fs`, the working directory, and the optional `execHosts` service.
   */
  constructor(private readonly ctx: Context) {
    ctx.inject(['execHosts'], (scope) => {
      this.execHost = { execHosts: scope.execHosts, files: new ExecHostFiles(scope.execHosts) }
      scope.effect(() => () => { this.execHost = undefined }, 'tool-fs exec-host files')
    })
  }

  /**
   * Map the policy this host resolved for one exec-host call onto that machine with `remoteSandboxPolicy`: the
   * workspace root becomes the call's directory there, else the exec host's default directory.
   * @param exec - the call; its cancellation.
   * @param target - the exec host the call's mutations run on.
   * @param policy - the standing or approved policy this host resolved, or undefined under an unsandboxed backend.
   * @returns the policy each mutation of the call passes, or undefined to pass none.
   * @throws HostUnavailableError when no `execHosts` service is loaded.
   */
  async sandbox(
    exec: ToolExecution, target: ToolHostTarget, policy: SandboxExecutionPolicy | undefined,
  ): Promise<SandboxExecutionPolicy | undefined> {
    const execHosts = this.registry(target)
    const handle = execHosts.handle(target.id)
    return remoteSandboxPolicy(policy, target.cwd, async () => (await execHosts.capabilities(handle, { signal: exec.signal })).cwd)
  }

  /**
   * The exec host an escalation prompt names: its display name and the directory the call runs in there, which is
   * the call's own directory, else the exec host's default directory.
   * @param exec - the call; its cancellation.
   * @param target - the exec host the call runs on.
   * @returns the name and directory to show.
   * @throws HostUnavailableError when no `execHosts` service is loaded.
   */
  async escalationHost(exec: ToolExecution, target: ToolHostTarget): Promise<EscalationHost> {
    const execHosts = this.registry(target)
    const handle = execHosts.handle(target.id)
    const directory = target.cwd ?? (await execHosts.capabilities(handle, { signal: exec.signal })).cwd
    return { name: execHosts.get(handle).displayName, directory }
  }

  /**
   * The registry a call bound to `target` runs in.
   * @param target - the exec host the call runs on, which a failure names.
   * @returns the loaded registry.
   * @throws HostUnavailableError when no `execHosts` service is loaded.
   */
  private registry(target: ToolHostTarget): ExecHostRegistry {
    const execHost = this.execHost
    if (execHost === undefined) throw new HostUnavailableError(target.id)
    return execHost.execHosts
  }

  /**
   * Select the files one call reads and writes. Relative paths of an exec-host call resolve against the directory its
   * target names, else the exec host's default directory.
   * @param exec - the call.
   * @returns the local files for a local call; the target exec host's files otherwise.
   * @throws HostUnavailableError when the call targets an exec host and no `execHosts` service is loaded.
   */
  async files(exec: ToolExecution): Promise<CallFiles> {
    const target = exec.host
    if (target === undefined) return localFiles(this.ctx, exec)
    if (this.execHost === undefined) throw new HostUnavailableError(target.id)
    const { execHosts, files } = this.execHost
    return {
      fs: files.files(execHosts.handle(target.id)),
      resolveOptions: { ...target.cwd === undefined ? {} : { cwd: target.cwd }, signal: exec.signal },
    }
  }
}
