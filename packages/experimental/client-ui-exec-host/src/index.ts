/**
 * Host half of remote workspaces: the `execHostOption` Remote that follows the registered execution hosts, opens one
 * host's connection with its progress, browses that host's directories, and creates the local placeholder directory
 * of a directory on a host, which the workspace registry adopts as a workspace. Each new Session of such a workspace
 * may use that host alone and runs its tool calls in that directory: the plugin records both through
 * `ctx.execHostPolicy` when the Session's Agent is created.
 * @module @deepseek-ai/dsh-client-ui-exec-host
 */

import { posix, resolve, win32 } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionStartSource } from '@deepseek-ai/dsh-agent'
import type { ExecHostRegistry } from '@deepseek-ai/dsh-exec-host'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ExecHostFiles } from '@deepseek-ai/dsh-fs-exec-host'
import type { Session } from '@deepseek-ai/dsh-session'
import type { AllowedHost } from '@deepseek-ai/dsh-exec-host-policy'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import z from '@deepseek-ai/schemastery'
import type {
  ExecHostOptionConnectProgress, ExecHostOptionDirectory, ExecHostOptionHost, ExecHostOptionListing,
  ExecHostOptionState, ExecHostOptionUnavailableReason, ExecHostOptionWorkspace,
} from './types.ts'
import { ensureRemoteWorkspace, ExecHostWorkspaceError, remoteWorkspaceOf } from './workspaces.ts'

export type * from './types.ts'
export { ExecHostWorkspaceError } from './workspaces.ts'
export type { ExecHostWorkspaceErrorCode } from './workspaces.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host half of remote workspaces; present while this bundle is enabled. */
    execHostOption: ExecHostOptionService
  }
}

/** Loader configuration of the Host half. */
export interface Config {
  /**
   * Directory that holds the local directory of each workspace of a folder on an execution host, and the record of
   * the host and folder it stands for. The bundle sets it to a directory of the Harness home.
   */
  workspaces: string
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
function unavailableFailure(host: string, error: unknown): RemoteError<'execHostOption/unavailable'> {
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
 * The path syntax one absolute path of an execution host shows: a path holding a backslash is read as a Windows path
 * and every other path as a POSIX one.
 * @param path - absolute path on an execution host.
 * @returns the matching `node:path` implementation.
 */
function syntaxOf(path: string): typeof posix {
  return path.includes('\\') ? win32 : posix
}

/**
 * The ancestors of one path, from its root to the path itself, in the syntax the path shows.
 * @param path - canonical absolute path on an execution host.
 * @returns one crumb per level, the root carrying its own absolute path as its name.
 */
function crumbsOf(path: string): { root: string; crumbs: ExecHostOptionDirectory[] } {
  const syntax = syntaxOf(path)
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
 * execution host about, so the directory dialog needs the parent of the path it requested.
 * @param path - the absolute path a read requested.
 * @returns the absolute parent, or null at the root of either syntax.
 */
function parentPath(path: string): string | null {
  const parent = syntaxOf(path).dirname(path)
  /* v8 ignore next -- A volume root is not listable in the Windows lane, so that lane cannot reach the no-parent arm. */
  return parent === path ? null : parent
}

/**
 * The failure one directory read reports: a missing directory or a file the dialog cannot descend into is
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
 * Serves remote workspaces. The hosts it offers are the registered execution hosts. Adding a workspace checks its
 * directory on the host through {@link ExecHostFiles} and creates the placeholder directory the workspace registry
 * adopts. A new top-level Session whose header names a placeholder directory may
 * use that workspace's host alone, recorded through `ctx.execHostPolicy`, which contacts no host; a Session that
 * cannot be placed fails to start instead of running on the local machine in an empty directory.
 */
export class ExecHostOptionService extends TypertRemoteService {
  static Config: z<Config> = z.object({
    workspaces: z.string().required(),
  })

  /** A service method's `this.ctx` is the caller's context, so the methods reach other services through this one. */
  private readonly host: Context
  /** Absolute store directory of the remote workspaces. */
  private readonly store: string
  private files: { readonly registry: ExecHostRegistry; readonly files: ExecHostFiles } | undefined
  /** Wakes each open {@link watchHosts} stream. */
  private readonly watchers = new Set<() => void>()
  /** Ends every open stream when the plugin unloads. */
  private readonly lifetime = new AbortController()

  /**
   * @param ctx - the Host plugin context.
   * @param config - the directory that holds the remote workspaces.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'execHostOption')
    this.host = ctx
    this.store = resolve(config.workspaces)
    ctx.effect(() => () => { this.lifetime.abort() }, 'execHostOption: host streams')
    ctx.on('exec-hosts/change', () => { for (const notify of this.watchers) notify() })
    ctx.on('agent/created', async ({ agent, source }) => {
      await this.place(agent.session, source)
      return undefined
    })
  }

  /**
   * Follow the execution hosts a person can choose: the list now, then the list after each registration or removal.
   * A Host without the exec-host-policy service lists none, because no Session could use one. The stream ends when
   * this plugin unloads.
   * @param signal - ends the stream.
   * @returns a stream of the listed execution hosts, each list in registration order.
   */
  @Remote({ mode: 'stream' })
  async* watchHosts(signal: AbortSignal): AsyncIterable<readonly ExecHostOptionHost[]> {
    const ended = AbortSignal.any([signal, this.lifetime.signal])
    let changed = Promise.withResolvers<void>()
    const notify = (): void => { changed.resolve() }
    this.watchers.add(notify)
    ended.addEventListener('abort', notify, { once: true })
    try {
      while (!ended.aborted) {
        yield this.hosts()
        await changed.promise
        changed = Promise.withResolvers<void>()
      }
    } finally {
      this.watchers.delete(notify)
      ended.removeEventListener('abort', notify)
    }
  }

  /**
   * Read where one Session's tool calls run, for the Session panel row: the listed execution hosts, and the
   * Session's execution host with its directory. No host is contacted. A Host without the exec-host-policy service
   * answers no execution hosts and no selection, which leaves the row hidden.
   * @param session - Session whose tool execution is described.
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
      hosts: this.hosts(),
      selection: current.kind === 'local' ? null : { host: current.id, cwd: current.cwd },
    }
  }

  /**
   * Open or reuse one execution host's connection, so the directory browser that follows it reads an already
   * connected host. The stream ends once the connection is open, at once when it already is, and carries what the open
   * reports from the moment this call joins it.
   * @param handle - execution host handle from {@link watchHosts}.
   * @param signal - abort while connecting.
   * @returns the stages the open enters and the lines of its diagnostic log, in order.
   * @throws RemoteError `execHostOption/unknown-host` when no listed execution host has the handle, or
   *   `execHostOption/unavailable` when the host cannot be reached or the Host runs no exec-host-policy service or
   *   execution-host registry.
   */
  @Remote({ mode: 'stream' })
  async* connect(handle: string, signal: AbortSignal): AsyncIterable<ExecHostOptionConnectProgress> {
    signal.throwIfAborted()
    const { execHosts, execHostHandle } = this.listed(handle)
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
   * @param handle - execution host handle from {@link watchHosts}.
   * @param path - absolute directory to list, or undefined for the execution host's home directory.
   * @param signal - aborts the read.
   * @returns the canonical directory, the execution host's home anchor, its breadcrumb ancestry, and its
   *   direct subdirectories in name order.
   * @throws RemoteError `execHostOption/unknown-host` when no listed execution host has the handle,
   *   `execHostOption/not-a-directory` when the path is missing or is not a directory, or
   *   `execHostOption/unavailable` when the execution host cannot be reached or the Host runs no exec-host-policy
   *   service or execution-host registry.
   */
  @Remote
  async listDirectories(handle: string, path: string | undefined, signal: AbortSignal): Promise<ExecHostOptionListing> {
    const { execHosts, execHostHandle } = this.listed(handle)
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
   * Create the workspace directory of one directory on an execution host, or find the one created before. The
   * directory is checked on the host first, without listing it. The returned local directory is empty and stands for
   * the remote one: a caller registers it with the workspace registry like any folder, and each new Session started
   * in it runs its tool calls on that host. It carries the remote directory's name, so the workspace registry titles
   * the workspace like one of a local folder; the root directory of a host, which has no name, carries the host's
   * display name at the time of the first call.
   * @param handle - execution host handle from {@link watchHosts}.
   * @param cwd - absolute directory on that execution host.
   * @param signal - request cancellation.
   * @returns the local directory that stands for the canonical directory the execution host reported.
   * @throws RemoteError `execHostOption/unknown-host` when no listed execution host has the handle,
   *   `execHostOption/not-a-directory` when the path is missing or is not a directory on the host,
   *   `execHostOption/unavailable` when the execution host cannot be reached or the Host runs no exec-host-policy
   *   service or execution-host registry, or `execHostOption/workspace-failed` when the local directory cannot be
   *   created.
   */
  @Remote
  async createWorkspace(handle: string, cwd: string, signal: AbortSignal): Promise<ExecHostOptionWorkspace> {
    signal.throwIfAborted()
    const { execHosts, host } = this.listed(handle)
    const directory = await this.locate(execHosts, handle, cwd, signal)
    const name = syntaxOf(directory).basename(directory)
    try {
      return { path: await ensureRemoteWorkspace(this.store, handle, directory, name === '' ? host.displayName : name, signal) }
    } catch (error) {
      if (signal.aborted) throw signal.reason
      throw new RemoteError('execHostOption/workspace-failed', messageOf(error), { host: handle, cwd: directory }, { cause: error })
    }
  }

  /**
   * Run a new top-level Session of a remote workspace on that workspace's execution host: the host becomes the only
   * machine the Session may use, and its tool calls run in the workspace's directory there. Every Session lifecycle
   * that does not load a stored log is placed, whatever its start source; a resumed Session, a child Session, and a
   * fork are left alone, because their logs already hold their hosts.
   * @throws ExecHostWorkspaceError when the Session's directory is inside the remote workspace store without being a
   *   remote workspace, or when the Host runs no exec-host-policy service.
   */
  private async place(session: Session, source: SessionStartSource): Promise<void> {
    const { cwd, parentSession, isSeeded } = session.header
    if (source === 'resume' || parentSession !== undefined || isSeeded || cwd === undefined) return
    const workspace = await remoteWorkspaceOf(this.store, cwd)
    if (workspace === undefined) return
    const service = this.host.get('execHostPolicy')
    if (service === undefined) {
      throw new ExecHostWorkspaceError(
        `this Host runs no exec-host-policy service, so a Session of the workspace on host ${JSON.stringify(workspace.host)} cannot start. `
        + 'Enable the Execution Host bundle\'s exec-host-policy row and start the Session again.',
        'EXEC_HOST_WORKSPACE_POLICY_UNAVAILABLE',
      )
    }
    const host: AllowedHost = { kind: 'exec-host', id: workspace.host, cwd: workspace.cwd }
    service.setAllowedHosts(session, [host])
    service.setCurrentHost(session, host)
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

  /**
   * One execution host a person can choose, with the registry that holds it and the handle that registry brands.
   * Every method that takes a handle from a browser checks it here, so one handle fails the same way in each.
   * @throws RemoteError `execHostOption/unavailable` when the Host runs no execution-host registry or no
   *   exec-host-policy service, or `execHostOption/unknown-host` when no listed execution host has the handle.
   */
  private listed(handle: string): {
    readonly execHosts: ExecHostRegistry
    readonly execHostHandle: ReturnType<ExecHostRegistry['handle']>
    readonly host: ExecHostOptionHost
  } {
    const execHosts = this.registry(handle)
    if (this.host.get('execHostPolicy') === undefined) {
      throw new RemoteError('execHostOption/unavailable', 'this Host runs no exec-host-policy service', { host: handle })
    }
    const host = this.hosts().find(entry => entry.handle === handle)
    if (host === undefined) {
      throw new RemoteError('execHostOption/unknown-host', `unknown host ${JSON.stringify(handle)}`, { handle })
    }
    return { execHosts, execHostHandle: execHosts.handle(handle), host }
  }

  /**
   * The registered execution hosts a person can choose, without one that carries the local host's name; none while
   * the Host runs no exec-host-policy service.
   */
  private hosts(): ExecHostOptionHost[] {
    const service = this.host.get('execHostPolicy')
    if (service === undefined) return []
    const registered = this.host.get('execHosts')?.list() ?? []
    return registered.flatMap(({ handle, displayName }) => handle === service.localAlias ? [] : [{ handle, displayName }])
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
