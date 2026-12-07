/**
 * Host half of the execution-environment option: the `environmentOption` Remote that lists the registered execution
 * environments, browses one environment's directories, and records the environment and directory a Session's tool calls
 * run in. It records no `workspace-root/change` itself: `ctx.toolEnvironments` owns that event, so the model's
 * `change_host` and this option commit the same record.
 * @module @deepseek-ai/dsh-client-ui-environment
 */

import { posix, win32 } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { EnvironmentRegistry } from '@deepseek-ai/dsh-environment'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { EnvironmentFiles } from '@deepseek-ai/dsh-fs-env'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ToolEnvironmentService } from '@deepseek-ai/dsh-tool-environment'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {
  EnvironmentDirectory, EnvironmentHost, EnvironmentListing, EnvironmentRefusedReason, EnvironmentSelection, EnvironmentState,
  EnvironmentUnavailableReason,
} from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host half of the execution-environment option; present while this bundle is enabled. */
    environmentOption: EnvironmentOptionService
  }
}

const SELECTION_REFUSALS: ReadonlyMap<string, EnvironmentRefusedReason> = new Map([
  ['HOST_SWITCH_AFTER_WORKTREE', 'sessionLocked'],
  ['TOOL_ENVIRONMENT_SELECTION_INVALID', 'invalidSelection'],
  ['ENVIRONMENT_ALIAS_CONFLICT', 'aliasConflict'],
])

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const UNAVAILABLE_REASONS: ReadonlyMap<string, EnvironmentUnavailableReason> = new Map([
  ['ENVIRONMENT_UNREACHABLE', 'unreachable'],
  ['ENVIRONMENT_SSH_NODE_NOT_FOUND', 'nodeNotFound'],
  ['ENVIRONMENT_SSH_NODE_UNSUPPORTED', 'nodeUnsupported'],
  ['ENVIRONMENT_SSH_DEPENDENCY_MISSING', 'sshDependencyMissing'],
  ['ENVIRONMENT_SSH_HOST_KEY_UNTRUSTED', 'sshHostKeyUntrusted'],
  ['ENVIRONMENT_SSH_DAEMON_INCOMPATIBLE', 'daemonIncompatible'],
  ['ENVIRONMENT_DAEMON_UPGRADE_REQUIRED', 'daemonIncompatible'],
  ['ENVIRONMENT_PROTOCOL_UNSUPPORTED', 'daemonIncompatible'],
  ['ENVIRONMENT_SSH_BOOTSTRAP_FAILED', 'bootstrapFailed'],
])

/** Preserve a known setup failure across Remote calls, including when the filesystem adapter wraps it. */
function unavailableFailure(host: string | null, error: unknown): RemoteError<'environmentOption/unavailable'> {
  const seen = new Set<Error>()
  for (let cause = error; cause instanceof Error && !seen.has(cause); cause = cause.cause) {
    seen.add(cause)
    const reason = cause instanceof HarnessError ? UNAVAILABLE_REASONS.get(cause.code) : undefined
    if (reason !== undefined) {
      return new RemoteError('environmentOption/unavailable', messageOf(error), { host, reason }, { cause: error })
    }
  }
  return new RemoteError('environmentOption/unavailable', messageOf(error), { host }, { cause: error })
}

/**
 * The ancestors of one path, from its root to the path itself, in the syntax the path shows.
 * @param path - canonical absolute path in an execution environment.
 * @returns one crumb per level, the root carrying its own absolute path as its name.
 */
function crumbsOf(path: string): { root: string; crumbs: EnvironmentDirectory[] } {
  /* v8 ignore next -- the syntax follows the host platform, which one lane cannot stage both halves of. */
  const syntax = path.includes('\\') ? win32 : posix
  const crumbs: EnvironmentDirectory[] = []
  let rootPath = path
  let current = path
  for (;;) {
    const parent = syntax.dirname(current)
    const root = parent === current
    if (root) rootPath = current
    crumbs.unshift({ name: root ? current : syntax.basename(current), path: current, hidden: !root && syntax.basename(current).startsWith('.') })
    if (root) return { root: rootPath, crumbs }
    current = parent
  }
}

/**
 * The directory above one path, read in the syntax the path itself shows. A failed read has no canonical path to ask the
 * environment about, so the menu needs the parent of the path it requested; a path holding a backslash is read as a
 * Windows path and every other path as a POSIX one.
 * @param path - the absolute path a read requested.
 * @returns the absolute parent, or null at the root of either syntax.
 */
function parentPath(path: string): string | null {
  const syntax = path.includes('\\') ? win32 : posix
  const parent = syntax.dirname(path)
  /* v8 ignore next -- A volume root is not listable in the Windows lane, so that lane cannot reach the no-parent arm. */
  return parent === path ? null : parent
}

/**
 * The failure one directory read reports: a missing directory or a file the menu cannot descend into is
 * `environmentOption/not-a-directory`, and any other failure, such as an unreachable daemon, is
 * `environmentOption/unavailable`.
 * @param host - environment handle the read named.
 * @param path - directory the read named.
 * @param error - the failure the read raised.
 * @returns the coded failure to report.
 */
function readFailure(host: string, path: string, error: unknown): RemoteError {
  const code = error instanceof HarnessError ? error.code : undefined
  if (code === 'FS_NOT_FOUND' || code === 'FS_NOT_DIRECTORY') {
    return new RemoteError('environmentOption/not-a-directory', messageOf(error), { path, parent: parentPath(path) }, { cause: error })
  }
  return unavailableFailure(host, error)
}

/**
 * The failure a refused selection reports: a refusal the tool-environment service raises names why the Session cannot
 * use the environment, and every other failure, such as an environment that answers no directory check, is unavailable.
 * @param host - environment the selection named, or null for the local machine.
 * @param error - the failure the service raised.
 * @returns the coded failure to report.
 */
function selectionFailure(host: string | null, error: unknown): RemoteError {
  const reason = error instanceof HarnessError ? SELECTION_REFUSALS.get(error.code) : undefined
  return reason !== undefined
    ? new RemoteError('environmentOption/refused', messageOf(error), { host, reason }, { cause: error })
    : unavailableFailure(host, error)
}

/**
 * Serves the New Session execution-environment option. The environments and the Session's selection come from
 * `ctx.toolEnvironments`, whose `set()` validates the environment and its directory and appends the Session's
 * `workspace-root/change`; the directory menu reads the environment through {@link EnvironmentFiles}.
 */
export class EnvironmentOptionService extends TypertRemoteService {
  /** A service method's `this.ctx` is the caller's context, so the methods reach other services through this one. */
  private readonly host: Context
  private files: { readonly registry: EnvironmentRegistry; readonly files: EnvironmentFiles } | undefined

  /** @param ctx - the Host plugin context. */
  constructor(ctx: Context) {
    super(ctx, 'environmentOption')
    this.host = ctx
  }

  /**
   * Read what the option shows for one Session: the execution environments its tool calls can run on, its current
   * selection, and the directory its directory menu starts at. A Host without the tool-environment service answers no
   * environments, which leaves the option hidden.
   * @param session - Session whose tool execution the option describes.
   * @param signal - request cancellation.
   * @returns the environments, the selection, and the Session's local directory.
   * @throws RemoteError `environmentOption/unavailable` when the Host runs no working-directory service.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- async keeps a refused or cancelled request a rejection, as Remote callers expect
  async state(session: Session, signal: AbortSignal): Promise<EnvironmentState> {
    signal.throwIfAborted()
    const workingDirectory = this.host.get('workingDirectory')
    if (workingDirectory === undefined) {
      throw new RemoteError('environmentOption/unavailable', 'this Host runs no working-directory service', { host: null })
    }
    const service = this.host.get('toolEnvironments')
    return {
      hosts: service === undefined ? [] : this.listedHosts(service),
      selection: service?.selectionOf(session) ?? null,
      startDirectory: workingDirectory.get(session),
    }
  }

  /**
   * List one directory of an execution environment, as the browser dialog lists it.
   * @param handle - environment handle from {@link EnvironmentState.hosts}.
   * @param path - absolute directory to list.
   * @param signal - aborts the read.
   * @returns the canonical directory, its breadcrumb ancestry, and its direct subdirectories in name order.
   * @throws RemoteError `environmentOption/unknown-host` when no environment has the handle,
   *   `environmentOption/not-a-directory` when the path is missing or is not a directory, or
   *   `environmentOption/unavailable` when the environment cannot be reached or the Host runs no environment registry.
   */
  @Remote
  async listDirectories(handle: string, path: string, signal: AbortSignal): Promise<EnvironmentListing> {
    const environments = this.host.get('environments')
    if (environments === undefined) {
      throw new RemoteError('environmentOption/unavailable', 'this Host runs no environment registry', { host: handle })
    }
    if (!environments.list().some(info => info.handle === handle)) {
      throw new RemoteError('environmentOption/unknown-host', `unknown host ${JSON.stringify(handle)}`, { handle })
    }
    const files = this.filesOf(environments).files(environments.handle(handle))
    try {
      const target = await files.resolve(path, { signal })
      const entries = await files.listDir(target, signal)
      const directory = files.processPath(target)
      const trail = crumbsOf(directory)
      return {
        path: directory,
        root: trail.root,
        crumbs: trail.crumbs,
        directories: entries.flatMap(entry => entry.type === 'directory'
          ? [{ name: entry.name, path: entry.target.displayPath, hidden: entry.name.startsWith('.') }]
          : []),
        // The filesystem adapter reports its own bound rather than shortening the answer silently.
        truncated: false,
      }
    } catch (error) {
      if (signal.aborted) throw signal.reason
      throw readFailure(handle, path, error)
    }
  }

  /**
   * Record the execution environment and directory one Session's following tool calls run in. The Session's local
   * directory does not move: relative tool paths resolve against `cwd` in that environment instead.
   * @param session - Session whose tool calls move.
   * @param handle - environment handle from {@link EnvironmentState.hosts}.
   * @param cwd - absolute directory in that environment.
   * @param signal - request cancellation.
   * @returns the committed selection, with the canonical directory the environment reported.
   * @throws RemoteError `environmentOption/unknown-host` when no environment has the handle,
   *   `environmentOption/refused` when the Host refuses the selection, such as for a Session that has used the worktree
   *   plugin, or `environmentOption/unavailable` when the environment could not check the directory or the Host runs no
   *   tool-environment service.
   */
  @Remote
  async setSelection(session: Session, handle: string, cwd: string, signal: AbortSignal): Promise<EnvironmentSelection> {
    signal.throwIfAborted()
    const service = this.targeting(handle)
    try {
      const committed = await service.set(session, { host: handle, cwd })
      /* v8 ignore next -- set() answers undefined only for the local target, which this call never names */
      if (committed === undefined) throw new RemoteError('environmentOption/unavailable', `host ${JSON.stringify(handle)} recorded no selection`, { host: handle })
      return { host: committed.host, cwd: committed.cwd }
    } catch (error) {
      if (signal.aborted) throw signal.reason
      throw selectionFailure(handle, error)
    }
  }

  /**
   * Record that one Session's following tool calls run on the local machine, which keeps the Session's local directory.
   * A Session already on the local machine records nothing.
   * @param session - Session whose tool calls return to the local machine.
   * @param signal - request cancellation.
   * @throws RemoteError `environmentOption/refused` when the Host refuses the change, such as for a Session that has
   *   used the worktree plugin, or `environmentOption/unavailable` when the Host runs no tool-environment service.
   */
  @Remote
  async clearSelection(session: Session, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    const service = this.service(null)
    try {
      await service.set(session, undefined)
    } catch (error) {
      if (signal.aborted) throw signal.reason
      throw selectionFailure(null, error)
    }
  }

  /** The execution environments a Session's tool calls can run on, without the local machine. */
  private listedHosts(service: ToolEnvironmentService): EnvironmentHost[] {
    return service.hosts().flatMap(host => host.local ? [] : [{ handle: host.handle, displayName: host.displayName }])
  }

  /** The tool-environment service, or the failure that the Host runs none. */
  private service(host: string | null): ToolEnvironmentService {
    const service = this.host.get('toolEnvironments')
    if (service === undefined) throw new RemoteError('environmentOption/unavailable', 'this Host runs no tool-environment service', { host })
    return service
  }

  /** The tool-environment service, once the handle names an environment it lists. */
  private targeting(handle: string): ToolEnvironmentService {
    const service = this.service(handle)
    if (!service.hosts().some(host => !host.local && host.handle === handle)) {
      throw new RemoteError('environmentOption/unknown-host', `unknown host ${JSON.stringify(handle)}`, { handle })
    }
    return service
  }

  /** File operations of one registry, defined once for each registry instance. */
  private filesOf(environments: EnvironmentRegistry): EnvironmentFiles {
    if (this.files?.registry !== environments) this.files = { registry: environments, files: new EnvironmentFiles(environments) }
    return this.files.files
  }
}

export default EnvironmentOptionService
