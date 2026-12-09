/**
 * The selection of the host a Session's tool calls run on, exposed to other Host plugins. The switch style
 * reads the same selection, whether the model recorded it with `change_host` or a Host plugin recorded it here.
 * @module
 */

import { isAbsolute } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { ExecHostRegistry } from '@deepseek-ai/dsh-exec-host'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type { WorkingDirectoryService } from '@deepseek-ai/dsh-working-directory'
import type { ExecHostAliases } from './aliases.ts'
import type { DirectoryRunner } from './change-host.ts'
import type { ExecHostSelection } from './selection.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    toolExecHosts: ToolExecHostService
  }
}

/** One host a Session's tool calls can run on. */
export interface ToolExecHost {
  /** Name to pass to {@link ToolExecHostService.set}: a registered execution host's handle, or the local alias. */
  readonly handle: string
  /** User-facing name. */
  readonly displayName: string
  /** Whether this is the machine dsh runs on, which always uses the Session's working directory. */
  readonly local: boolean
  /**
   * Platform of the host, such as `darwin`; given for the local host only, because another host's platform
   * would need a connection.
   */
  readonly platform?: string
}

/** The host a Session's tool calls run on. */
export interface ToolExecHostSelection {
  /** Execution host handle, as {@link ToolExecHost.handle} gives it. */
  readonly host: string
  /** Absolute directory on that execution host that relative paths resolve against. */
  readonly cwd: string
}

/** A caller named a host or directory a Session's tool calls cannot use. */
export class ToolExecHostSelectionError extends HarnessError {
  /** @param message - the refused host or directory and how to correct it. */
  constructor(message: string) {
    super(message, 'TOOL_EXEC_HOST_SELECTION_INVALID')
    this.name = 'ToolExecHostSelectionError'
  }
}

/** Reads and records the host a Session's tool calls run on, and reports whether the model switches hosts. */
export class ToolExecHostService extends Service {
  private readonly lifetime = new AbortController()

  /**
   * @param ctx - context owning the service registration.
   * @param execHosts - registry of the non-local hosts.
   * @param aliases - names of the hosts.
   * @param store - the per-Session selection every switch-style call reads.
   * @param workingDirectory - the Session's local directory, which a selection keeps.
   * @param resolve - remote directory check of the host a selection names.
   * @param allowHostSwitch - whether the model switches hosts with `change_host`.
   */
  constructor(
    ctx: Context,
    private readonly execHosts: Pick<ExecHostRegistry, 'handle'>,
    private readonly aliases: ExecHostAliases,
    private readonly store: ExecHostSelection,
    private readonly workingDirectory: Pick<WorkingDirectoryService, 'get'>,
    private readonly resolve: DirectoryRunner,
    /**
     * Whether the model switches hosts with `change_host`, so workspace instructions and skills name the host of their
     * paths. Otherwise they treat a selected execution host as the agent's only machine and leave out this machine's files.
     */
    readonly allowHostSwitch: boolean,
  ) {
    super(ctx, 'toolExecHosts')
    ctx.effect(() => () => { this.lifetime.abort(new Error('tool exec host service disposed')) })
  }

  /** Name the model uses for the local host. */
  get localAlias(): string {
    return this.aliases.localAlias
  }

  /**
   * List the hosts a Session's tool calls can run on, as configured right now.
   * @returns the local host first, then the registered execution hosts in registration order.
   * @throws ExecHostAliasConflictError when a registered execution host handle equals the local alias.
   */
  hosts(): readonly ToolExecHost[] {
    return this.aliases.list().map(({ alias, displayName, host }) => host === undefined
      ? { handle: alias, displayName, local: true, platform: process.platform }
      : { handle: alias, displayName, local: false })
  }

  /**
   * Read the host one Session's following tool calls run on.
   * @param session - Session whose selection is read.
   * @returns the selected host and directory, or undefined while the local host is selected.
   */
  selectionOf(session: Session): ToolExecHostSelection | undefined {
    const selected = this.store.selected(session)
    return selected === undefined ? undefined : { host: selected.id, cwd: selected.cwd }
  }

  /**
   * Record the host one Session's following tool calls run on. The switch style reads it for every call prepared
   * afterwards, so a Host plugin can select a host for a new Session; the Session's local working directory is kept.
   * @param session - Session whose selection changes.
   * @param target - host and absolute directory in it, or undefined to select the local host.
   * @returns the committed selection, or undefined for the local host.
   * @throws WorktreeSessionError when the Session has used the worktree plugin, whose checkouts are local directories.
   * @throws ToolExecHostSelectionError when the host is the local one, the directory is not absolute, or the
   *   host reports no such directory.
   * @throws ExecHostAliasConflictError when a registered execution host handle equals the local alias.
   * @throws the caller's abort reason.
   */
  async set(session: Session, target: ToolExecHostSelection | undefined): Promise<ToolExecHostSelection | undefined> {
    this.store.assertSelectable(session)
    if (target === undefined) {
      if (this.store.selected(session) !== undefined) this.store.select(session, this.workingDirectory.get(session), undefined)
      return undefined
    }
    if (!isAbsolute(target.cwd)) {
      throw new ToolExecHostSelectionError(`directory ${JSON.stringify(target.cwd)} of host ${JSON.stringify(target.host)} must be absolute`)
    }
    const found = this.aliases.find(target.host)
    if (found === undefined) {
      throw new ToolExecHostSelectionError(`unknown host ${JSON.stringify(target.host)}; available hosts: ${this.aliases.names()}`)
    }
    if (found.host === undefined) {
      throw new ToolExecHostSelectionError(`host ${JSON.stringify(target.host)} is the local machine, which keeps the Session working directory; select undefined instead`)
    }
    const directory = await this.resolve(
      this.execHosts.handle(found.host), { base: null, path: target.cwd }, { signal: this.lifetime.signal },
    )
    if (directory.kind !== 'directory') {
      throw new ToolExecHostSelectionError(`${JSON.stringify(directory.path)} ${directory.kind === 'missing' ? 'does not exist' : 'is not a directory'} on host ${JSON.stringify(target.host)}`)
    }
    this.store.select(session, this.workingDirectory.get(session), { host: found.alias, cwd: directory.path })
    return { host: found.alias, cwd: directory.path }
  }
}
