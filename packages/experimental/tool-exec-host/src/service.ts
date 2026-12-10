/**
 * The hosts a Session's tool calls may run on, exposed to other Host plugins. A Host plugin records the list on
 * behalf of a person; the switch style then runs the Session's calls on the list's first host until the model or a
 * later list selects another.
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
import type { AllowedHost, ExecHostSelection } from './selection.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    toolExecHosts: ToolExecHostService
  }
}

/** What a delegated child Session copies from its parent when the delegation starts. */
export interface ToolExecHostDelegation {
  /** The machines the parent's tool calls may run on. */
  readonly hosts: readonly AllowedHost[]
  /** The machine the parent's tool calls run on. */
  readonly current: AllowedHost
}

/** A caller named a host or directory a Session's tool calls cannot use. */
export class ToolExecHostSelectionError extends HarnessError {
  /** @param message - the refused host or directory and how to correct it. */
  constructor(message: string) {
    super(message, 'TOOL_EXEC_HOST_SELECTION_INVALID')
    this.name = 'ToolExecHostSelectionError'
  }
}

/** Reads and records the hosts a Session's tool calls may run on, and reports whether the model can switch hosts. */
export class ToolExecHostService extends Service {
  private readonly lifetime = new AbortController()

  /**
   * @param ctx - context owning the service registration.
   * @param execHosts - registry of the non-local hosts.
   * @param aliases - names of the hosts.
   * @param store - the per-Session list and the selection every switch-style call reads.
   * @param workingDirectory - the Session's local directory, which a selection keeps.
   * @param resolve - remote directory check of each execution host a list names.
   * @param allowHostSwitch - whether the model can switch hosts with `change_host`.
   */
  constructor(
    ctx: Context,
    private readonly execHosts: Pick<ExecHostRegistry, 'handle'>,
    private readonly aliases: ExecHostAliases,
    private readonly store: ExecHostSelection,
    private readonly workingDirectory: Pick<WorkingDirectoryService, 'get'>,
    private readonly resolve: DirectoryRunner,
    /**
     * Whether the model can switch hosts with `change_host`. Plugins that build model context read it: when it can,
     * they name the host of each path; when it cannot, a selected execution host is the agent's only machine.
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
   * Read the machines one Session's tool calls may run on.
   * @param session - Session whose list is read.
   * @returns the list {@link setAllowedHosts} or a delegation last recorded; the local machine alone before any.
   */
  allowedHosts(session: Session): readonly AllowedHost[] {
    return this.store.allowed(session)
  }

  /**
   * Replace the machines one Session's tool calls may run on, and run its following calls on the first of them. The
   * Session's local working directory is kept. Every execution host is checked before anything is recorded, so a
   * refused list changes nothing; a list and a current host that both equal the recorded ones record nothing.
   * @param session - Session whose list changes.
   * @param hosts - the complete list, with the host of the following calls first. Each execution host appears once,
   *   with an absolute directory on it.
   * @returns the recorded list, with the canonical directory each execution host reported.
   * @throws WorktreeSessionError when the Session has used the worktree plugin, whose checkouts are local directories.
   * @throws ToolExecHostSelectionError when the list is empty or repeats a host, or when an entry names an
   *   unregistered host, the local host as an execution host, a relative directory, or a directory its host
   *   does not have.
   * @throws ExecHostAliasConflictError when a registered execution host handle equals the local alias.
   * @throws the failure of an execution host that could not check its directory, or this service's disposal.
   */
  async setAllowedHosts(session: Session, hosts: readonly AllowedHost[]): Promise<readonly AllowedHost[]> {
    this.store.assertSelectable(session)
    const [first, ...rest] = hosts
    if (first === undefined) throw new ToolExecHostSelectionError('a Session needs at least one host for its tool calls')
    const names = hosts.map(nameOf)
    const repeated = names.find((name, index) => names.indexOf(name) !== index)
    if (repeated !== undefined) throw new ToolExecHostSelectionError(`${repeated} is listed more than once`)
    const current = await this.checked(first)
    const committed = [current]
    for (const host of rest) committed.push(await this.checked(host))
    // The checks above awaited; a Session that entered a worktree meanwhile is refused before either append.
    this.store.assertSelectable(session)
    this.record(session, committed, current)
    return committed
  }

  /**
   * Read what a child Session copies when one Session delegates to it. Call synchronously when the delegation
   * starts, so a later change of the parent does not reach the child.
   * @param session - the delegating parent Session.
   * @returns the parent's allowed hosts and the host its tool calls run on.
   */
  delegationOf(session: Session): ToolExecHostDelegation {
    const selected = this.store.selected(session)
    return {
      hosts: this.store.allowed(session),
      current: selected === undefined ? { kind: 'local' } : { kind: 'exec-host', id: selected.id, cwd: selected.cwd },
    }
  }

  /**
   * Record a parent's allowed hosts and current host on a child Session, without contacting a host: the parent's
   * entries were checked when they were recorded. Call after the child's local directory is set, because a local
   * directory move selects the local host. Values the child's log already holds are not recorded again.
   * @param session - the child Session.
   * @param delegation - what {@link delegationOf} read from the parent.
   * @throws WorktreeSessionError when the child's log records worktree use and the delegation would move its
   *   calls to another machine; nothing is recorded.
   */
  delegate(session: Session, delegation: ToolExecHostDelegation): void {
    if (!this.runsOn(session, delegation.current)) this.store.assertSelectable(session)
    this.record(session, delegation.hosts, delegation.current)
  }

  /** One list entry with its canonical directory, once its execution host confirmed the directory. */
  private async checked(host: AllowedHost): Promise<AllowedHost> {
    if (host.kind === 'local') return host
    if (!isAbsolute(host.cwd)) {
      throw new ToolExecHostSelectionError(`directory ${JSON.stringify(host.cwd)} of host ${JSON.stringify(host.id)} must be absolute`)
    }
    const found = this.aliases.find(host.id)
    if (found === undefined) {
      throw new ToolExecHostSelectionError(`unknown host ${JSON.stringify(host.id)}; available hosts: ${this.aliases.names()}`)
    }
    if (found.host === undefined) {
      throw new ToolExecHostSelectionError(`host ${JSON.stringify(host.id)} is the local machine; list it as { kind: 'local' } instead`)
    }
    const directory = await this.resolve(
      this.execHosts.handle(found.host), { base: null, path: host.cwd }, { signal: this.lifetime.signal },
    )
    if (directory.kind !== 'directory') {
      throw new ToolExecHostSelectionError(`${JSON.stringify(directory.path)} ${directory.kind === 'missing' ? 'does not exist' : 'is not a directory'} on host ${JSON.stringify(host.id)}`)
    }
    return { kind: 'exec-host', id: found.alias, cwd: directory.path }
  }

  /** Record a list and the machine the following calls run on, each only when it differs from what the log holds. */
  private record(session: Session, hosts: readonly AllowedHost[], current: AllowedHost): void {
    if (!sameHosts(hosts, this.store.allowed(session))) this.store.allow(session, hosts)
    if (this.runsOn(session, current)) return
    const target = current.kind === 'local' ? undefined : { host: current.id, cwd: current.cwd }
    this.store.select(session, this.workingDirectory.get(session), target)
  }

  /** Whether the Session's tool calls already run on one machine, in the same directory for an execution host. */
  private runsOn(session: Session, host: AllowedHost): boolean {
    const selected = this.store.selected(session)
    if (host.kind === 'local') return selected === undefined
    return selected?.id === host.id && selected.cwd === host.cwd
  }
}

/** How a diagnostic names one list entry. */
function nameOf(host: AllowedHost): string {
  return host.kind === 'local' ? 'the local machine' : `host ${JSON.stringify(host.id)}`
}

/** Identity of one list entry: its machine and, for an execution host, its directory. */
function keyOf(host: AllowedHost): string {
  return host.kind === 'local' ? 'local' : JSON.stringify([host.id, host.cwd])
}

/** Whether two lists name the same machines and directories in the same order. */
function sameHosts(left: readonly AllowedHost[], right: readonly AllowedHost[]): boolean {
  return left.map(keyOf).join('\n') === right.map(keyOf).join('\n')
}
