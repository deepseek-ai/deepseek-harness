/**
 * Host half of the execution-host option: the `execHostOption` Remote that lists the registered execution
 * hosts, browses one host's directories, and records the host and directory a Session's tool calls
 * run on. It checks the directory a browser names on the host, and records nothing itself: `ctx.execHostPolicy`
 * owns the Session's allowed hosts and its `workspace-root/change`, so the model's `change_host` and this option
 * commit the same selection.
 * @module @deepseek-ai/dsh-client-ui-exec-host
 */

import { posix, win32 } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { ExecHostRegistry } from '@deepseek-ai/dsh-exec-host'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ExecHostFiles } from '@deepseek-ai/dsh-fs-exec-host'
import type { Session } from '@deepseek-ai/dsh-session'
import type { AllowedHost, ExecHostPolicyService } from '@deepseek-ai/dsh-exec-host-policy'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {
  ExecHostOptionConnectProgress, ExecHostOptionDirectory, ExecHostOptionHost, ExecHostOptionListing,
  ExecHostOptionSelection, ExecHostOptionState, ExecHostOptionUnavailableReason,
} from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host half of the execution-host option; present while this bundle is enabled. */
    execHostOption: ExecHostOptionService
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const UNAVAILABLE_REASONS: ReadonlyMap<string, ExecHostOptionUnavailableReason> = new Map([
  ['EXEC_HOST_UNREACHABLE', 'unreachable'],
  ['EXEC_HOST_SSH_NODE_NOT_FOUND', 'nodeNotFound'],
  ['EXEC_HOST_SSH_NODE_UNSUPPORTED', 'nodeUnsupported'],
  ['EXEC_HOST_SSH_NODE_BOOTSTRAP_FAILED', 'nodeBootstrapFailed'],
  ['EXEC_HOST_SSH_DEPENDENCY_MISSING', 'sshDependencyMissing'],
  ['EXEC_HOST_SSH_HOST_KEY_UNTRUSTED', 'sshHostKeyUntrusted'],
  ['EXEC_HOST_SSH_DAEMON_INCOMPATIBLE', 'daemonIncompatible'],
  ['EXEC_HOST_DAEMON_UPGRADE_REQUIRED', 'daemonIncompatible'],
  ['EXEC_HOST_PROTOCOL_UNSUPPORTED', 'daemonIncompatible'],
  ['EXEC_HOST_SSH_BOOTSTRAP_FAILED', 'bootstrapFailed'],
])

/** Preserve a known setup failure across Remote calls, including when the filesystem adapter wraps it. */
function unavailableFailure(host: string | null, error: unknown): RemoteError<'execHostOption/unavailable'> {
  const seen = new Set<Error>()
  for (let cause = error; cause instanceof Error && !seen.has(cause); cause = cause.cause) {
    seen.add(cause)
    const reason = cause instanceof HarnessError ? UNAVAILABLE_REASONS.get(cause.code) : undefined
    if (reason !== undefined) {
      return new RemoteError('execHostOption/unavailable', messageOf(error), { host, reason }, { cause: error })
    }
  }
  return new RemoteError('execHostOption/unavailable', messageOf(error), { host }, { cause: error })
}

/**
 * The ancestors of one path, from its root to the path itself, in the syntax the path shows.
 * @param path - canonical absolute path on an execution host.
 * @returns one crumb per level, the root carrying its own absolute path as its name.
 */
function crumbsOf(path: string): { root: string; crumbs: ExecHostOptionDirectory[] } {
  /* v8 ignore next -- the syntax follows the host platform, which one lane cannot stage both halves of. */
  const syntax = path.includes('\\') ? win32 : posix
  const crumbs: ExecHostOptionDirectory[] = []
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
 * execution host about, so the menu needs the parent of the path it requested; a path holding a backslash is read as a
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
 * `execHostOption/not-a-directory`, and any other failure, such as an unreachable daemon, is
 * `execHostOption/unavailable`.
 * @param host - execution host handle the read named.
 * @param path - directory the read named.
 * @param error - the failure the read raised.
 * @returns the coded failure to report.
 */
function readFailure(host: string, path: string, error: unknown): RemoteError {
  const code = error instanceof HarnessError ? error.code : undefined
  if (code === 'FS_NOT_FOUND' || code === 'FS_NOT_DIRECTORY') {
    return new RemoteError('execHostOption/not-a-directory', messageOf(error), { path, parent: parentPath(path) }, { cause: error })
  }
  return unavailableFailure(host, error)
}

/**
 * The failure a refused selection reports: the exec-host-policy service's refusal for a Session that has used the
 * worktree plugin is `execHostOption/refused`, and every other failure is unavailable.
 * @param host - execution host the selection named, or null for the local machine.
 * @param error - the failure the service raised.
 * @returns the coded failure to report.
 */
function selectionFailure(host: string | null, error: unknown): RemoteError {
  if (error instanceof HarnessError && error.code === 'HOST_SWITCH_AFTER_WORKTREE') {
    return new RemoteError('execHostOption/refused', messageOf(error), { host, reason: 'sessionLocked' }, { cause: error })
  }
  return unavailableFailure(host, error)
}

/**
 * Serves the New Session execution-host option. The hosts it offers are the registered execution hosts, and the
 * Session's selection is the machine `ctx.execHostPolicy` reports. A choice reads its directory on the host through
 * {@link ExecHostFiles}, then replaces the Session's allowed hosts and selects the host through
 * `ctx.execHostPolicy`, which contacts no host.
 */
export class ExecHostOptionService extends TypertRemoteService {
  /** A service method's `this.ctx` is the caller's context, so the methods reach other services through this one. */
  private readonly host: Context
  private files: { readonly registry: ExecHostRegistry; readonly files: ExecHostFiles } | undefined

  /** @param ctx - the Host plugin context. */
  constructor(ctx: Context) {
    super(ctx, 'execHostOption')
    this.host = ctx
  }

  /**
   * Read what the option shows for one Session: the execution hosts its tool calls can run on and its current
   * selection. A Host without the exec-host-policy service answers no execution hosts, which leaves the option hidden.
   * @param session - Session whose tool execution the option describes.
   * @param signal - request cancellation.
   * @returns the execution hosts and the selection.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- async keeps a refused or cancelled request a rejection, as Remote callers expect
  async state(session: Session, signal: AbortSignal): Promise<ExecHostOptionState> {
    signal.throwIfAborted()
    const service = this.host.get('execHostPolicy')
    // Without the exec-host-policy service no call leaves this machine, whatever selection the log still holds.
    if (service === undefined) return { hosts: [], selection: null }
    const current = service.currentHost(session)
    return {
      hosts: this.listedHosts(service),
      selection: current.kind === 'local' ? null : { host: current.id, cwd: current.cwd },
    }
  }

  /**
   * Open or reuse one execution host's connection, so the directory browser that follows it reads an already
   * connected host. The stream ends once the connection is open, at once when it already is, and carries what the open
   * reports from the moment this call joins it.
   * @param handle - execution host handle from {@link ExecHostOptionState.hosts}.
   * @param signal - abort while connecting.
   * @returns the stages the open enters and the lines of its diagnostic log, in order.
   * @throws RemoteError `execHostOption/unknown-host` when no execution host has the handle, or
   *   `execHostOption/unavailable` when the host cannot be reached or the Host runs no execution-host registry.
   */
  @Remote({ mode: 'stream' })
  async* connect(handle: string, signal: AbortSignal): AsyncIterable<ExecHostOptionConnectProgress> {
    signal.throwIfAborted()
    const { execHosts, execHostHandle } = this.registered(handle)
    const reported: ExecHostOptionConnectProgress[] = []
    const open = { settled: false }
    let wake = (): void => {}
    const report = (progress: ExecHostOptionConnectProgress): void => {
      reported.push(progress)
      wake()
    }
    const failure = execHosts.capabilities(execHostHandle, {
      signal,
      progress: {
        stage: (stage) => { report({ kind: 'stage', stage }) },
        log: (level, message) => { report({ kind: 'log', line: level === 'info' ? message : `${level}: ${message}` }) },
      },
    }).then(() => undefined, (error: unknown) => ({ error })).finally(() => {
      open.settled = true
      wake()
    })
    for (;;) {
      const next = reported.shift()
      if (next !== undefined) yield next
      else if (open.settled) break
      else await new Promise<void>((resolve) => { wake = resolve })
    }
    const failed = await failure
    if (failed === undefined) return
    if (signal.aborted) throw signal.reason
    throw unavailableFailure(handle, failed.error)
  }

  /**
   * List one directory of an execution host, as the browser dialog lists it. Omitting `path` lists the execution host's
   * home directory.
   * @param handle - execution host handle from {@link ExecHostOptionState.hosts}.
   * @param path - absolute directory to list, or undefined for the execution host's home directory.
   * @param signal - aborts the read.
   * @returns the canonical directory, the execution host's home anchor, its breadcrumb ancestry, and its
   *   direct subdirectories in name order.
   * @throws RemoteError `execHostOption/unknown-host` when no execution host has the handle,
   *   `execHostOption/not-a-directory` when the path is missing or is not a directory, or
   *   `execHostOption/unavailable` when the execution host cannot be reached or the Host runs no execution-host registry.
   */
  @Remote
  async listDirectories(handle: string, path: string | undefined, signal: AbortSignal): Promise<ExecHostOptionListing> {
    const { execHosts, execHostHandle } = this.registered(handle)
    const files = this.filesOf(execHosts).files(execHostHandle)
    let requested = path
    try {
      const capabilities = await execHosts.capabilities(execHostHandle, { signal })
      requested = path ?? capabilities.home
      const target = await files.resolve(requested, { signal })
      const entries = await files.listDir(target, signal)
      const directory = files.processPath(target)
      const trail = crumbsOf(directory)
      return {
        path: directory,
        root: trail.root,
        home: capabilities.home,
        crumbs: trail.crumbs,
        directories: entries.flatMap(entry => entry.type === 'directory'
          ? [{ name: entry.name, path: entry.target.displayPath, hidden: entry.name.startsWith('.') }]
          : []),
        // The filesystem adapter reports its own bound rather than shortening the answer silently.
        truncated: false,
      }
    } catch (error) {
      if (signal.aborted) throw signal.reason
      throw requested === undefined ? unavailableFailure(handle, error) : readFailure(handle, requested, error)
    }
  }

  /**
   * Make one execution host the only machine one Session's tool calls may run on, and run its following calls in
   * a directory there. The directory is checked on the host, without listing it, before anything is recorded. When
   * the Host refuses the selection, the Session's earlier allowed hosts are recorded again. The Session's local
   * directory does not move: relative tool paths resolve against `cwd` on that host instead.
   * @param session - Session whose tool calls move.
   * @param handle - execution host handle from {@link ExecHostOptionState.hosts}.
   * @param cwd - absolute directory on that execution host.
   * @param signal - request cancellation.
   * @returns the committed selection, with the canonical directory the execution host reported.
   * @throws RemoteError `execHostOption/unknown-host` when no execution host has the handle,
   *   `execHostOption/not-a-directory` when the path is missing or is not a directory on the host,
   *   `execHostOption/refused` when the Host refuses the selection, such as for a Session that has used the worktree
   *   plugin, or `execHostOption/unavailable` when the execution host cannot be reached or the Host runs no
   *   exec-host-policy service or execution-host registry.
   */
  @Remote
  async setSelection(session: Session, handle: string, cwd: string, signal: AbortSignal): Promise<ExecHostOptionSelection> {
    signal.throwIfAborted()
    const service = this.service(handle)
    const execHosts = this.registry(handle)
    if (!this.listedHosts(service).some(host => host.handle === handle)) {
      throw new RemoteError('execHostOption/unknown-host', `unknown host ${JSON.stringify(handle)}`, { handle })
    }
    const directory = await this.locate(execHosts, handle, cwd, signal)
    signal.throwIfAborted()
    // The service is read again: one unloaded during the check would record a selection that no tool call follows.
    this.select(session, this.service(handle), { kind: 'exec-host', id: handle, cwd: directory }, handle)
    return { host: handle, cwd: directory }
  }

  /**
   * Make the local machine the only machine one Session's tool calls may run on, which keeps the Session's local
   * directory. A Session that may use the local machine alone and whose calls run there records nothing. When the
   * Host refuses the change, the Session's earlier allowed hosts are recorded again.
   * @param session - Session whose tool calls return to the local machine.
   * @param signal - request cancellation.
   * @throws RemoteError `execHostOption/refused` when the Host refuses the change, such as for a Session that has
   *   used the worktree plugin, or `execHostOption/unavailable` when the Host runs no exec-host-policy service.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- async keeps a refused or cancelled request a rejection, as Remote callers expect
  async clearSelection(session: Session, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    this.select(session, this.service(null), { kind: 'local' }, null)
  }

  /**
   * Make one machine the only one a Session's tool calls may run on, and run its following calls there. When the
   * service refuses, the Session's allowed hosts are recorded again as they were.
   * @throws RemoteError the coded failure of the refusal the service raised.
   */
  private select(session: Session, service: ExecHostPolicyService, host: AllowedHost, handle: string | null): void {
    const previous = service.allowedHosts(session)
    try {
      service.setAllowedHosts(session, [host])
      service.setCurrentHost(session, host)
    } catch (error) {
      service.setAllowedHosts(session, previous)
      throw selectionFailure(handle, error)
    }
  }

  /**
   * Check one directory of an execution host without listing it, so a directory whose entries cannot be read, or are
   * too many to report, can still be named.
   * @param execHosts - registry that holds the execution host.
   * @param handle - execution host handle.
   * @param path - absolute directory to check.
   * @param signal - aborts the check.
   * @returns the canonical directory.
   * @throws RemoteError `execHostOption/not-a-directory` when the path is missing or is not a directory, or
   *   `execHostOption/unavailable` when the execution host cannot be reached; the abort reason once `signal` aborted.
   */
  private async locate(execHosts: ExecHostRegistry, handle: string, path: string, signal: AbortSignal): Promise<string> {
    const files = this.filesOf(execHosts).files(execHosts.handle(handle))
    let found: { readonly directory: string; readonly type: string | undefined }
    try {
      const target = await files.resolve(path, { signal })
      found = { directory: files.processPath(target), type: (await files.stat(target, signal))?.type }
    } catch (error) {
      if (signal.aborted) throw signal.reason
      throw readFailure(handle, path, error)
    }
    if (found.type !== 'directory') {
      const message = `${JSON.stringify(path)} is not a directory on host ${JSON.stringify(handle)}`
      throw new RemoteError('execHostOption/not-a-directory', message, { path, parent: parentPath(path) })
    }
    return found.directory
  }


  /** The registered execution hosts a person can choose, without one that carries the local host's name. */
  private listedHosts(service: ExecHostPolicyService): ExecHostOptionHost[] {
    const registered = this.host.get('execHosts')?.list() ?? []
    return registered.flatMap(({ handle, displayName }) => handle === service.localAlias ? [] : [{ handle, displayName }])
  }

  /** The execution-host registry and the handle it brands for one listed execution host. */
  private registered(handle: string): { execHosts: ExecHostRegistry; execHostHandle: ReturnType<ExecHostRegistry['handle']> } {
    const execHosts = this.host.get('execHosts')
    if (execHosts === undefined) {
      throw new RemoteError('execHostOption/unavailable', 'this Host runs no execution-host registry', { host: handle })
    }
    if (!execHosts.list().some(info => info.handle === handle)) {
      throw new RemoteError('execHostOption/unknown-host', `unknown host ${JSON.stringify(handle)}`, { handle })
    }
    return { execHosts, execHostHandle: execHosts.handle(handle) }
  }

  /** The exec-host-policy service, or the failure that the Host runs none. */
  private service(host: string | null): ExecHostPolicyService {
    const service = this.host.get('execHostPolicy')
    if (service === undefined) throw new RemoteError('execHostOption/unavailable', 'this Host runs no exec-host-policy service', { host })
    return service
  }

  /** The execution-host registry, or the failure that the Host runs none. */
  private registry(host: string): ExecHostRegistry {
    const execHosts = this.host.get('execHosts')
    if (execHosts === undefined) {
      throw new RemoteError('execHostOption/unavailable', 'this Host runs no execution-host registry', { host })
    }
    return execHosts
  }

  /** File operations of one registry, defined once for each registry instance. */
  private filesOf(execHosts: ExecHostRegistry): ExecHostFiles {
    if (this.files?.registry !== execHosts) this.files = { registry: execHosts, files: new ExecHostFiles(execHosts) }
    return this.files.files
  }
}

export default ExecHostOptionService
