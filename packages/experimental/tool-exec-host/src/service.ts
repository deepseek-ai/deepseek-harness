/**
 * The hosts a Session's tool calls may run on and the one they run on, exposed to other Host plugins. A Host plugin
 * records both on behalf of a person; the switch style then runs the Session's calls on the current host until the
 * model or a Host plugin selects another.
 * @module
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type { WorkingDirectoryService } from '@deepseek-ai/dsh-working-directory'
import type { ExecHostAliases } from './aliases.ts'
import type { AllowedHost, ExecHostSelection } from './selection.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    toolExecHosts: ToolExecHostService
  }
}

/** A caller named a list a Session's tool calls cannot use. */
export class ToolExecHostSelectionError extends HarnessError {
  /** @param message - the refused list and what is wrong with it. */
  constructor(message: string) {
    super(message, 'TOOL_EXEC_HOST_SELECTION_INVALID')
    this.name = 'ToolExecHostSelectionError'
  }
}

/**
 * Reads and records the hosts a Session's tool calls may run on and the one they run on, and reports whether the
 * model can switch hosts. No operation contacts a host.
 */
export class ToolExecHostService extends Service {
  /**
   * @param ctx - context owning the service registration.
   * @param aliases - name of the local host.
   * @param store - the per-Session list and the selection every switch-style call reads.
   * @param workingDirectory - the Session's local directory, which a selection keeps.
   * @param allowHostSwitch - whether the model can switch hosts with `change_host`.
   */
  constructor(
    ctx: Context,
    private readonly aliases: Pick<ExecHostAliases, 'localAlias'>,
    private readonly store: ExecHostSelection,
    private readonly workingDirectory: Pick<WorkingDirectoryService, 'get'>,
    /**
     * Whether the model can switch hosts with `change_host`. Plugins that build model context read it: when it can,
     * they name the host of each path; when it cannot, a selected execution host is the agent's only machine.
     */
    readonly allowHostSwitch: boolean,
  ) {
    super(ctx, 'toolExecHosts')
  }

  /** Name the model uses for the local host. */
  get localAlias(): string {
    return this.aliases.localAlias
  }

  /**
   * Read the machines one Session's tool calls may run on.
   * @param session - Session whose list is read.
   * @returns the list {@link setAllowedHosts} last recorded; the local machine alone before any.
   */
  allowedHosts(session: Session): readonly AllowedHost[] {
    return this.store.allowed(session)
  }

  /**
   * Replace the machines one Session's tool calls may run on. The call records the list and nothing else: it
   * contacts no host, checks neither that an execution host is registered nor that its directory exists, and leaves
   * the host the Session's calls run on unchanged. A caller that takes a host or a directory from outside this
   * process checks it before this call. A list equal to the recorded one, with the same machines and directories in
   * the same order, records nothing.
   * @param session - Session whose list changes.
   * @param hosts - the complete list. Each machine appears once: the local machine, or an execution host by handle
   *   with the directory relative paths resolve against there.
   * @throws ToolExecHostSelectionError when the list is empty, or names the local machine or one execution host
   *   more than once; nothing is recorded.
   */
  setAllowedHosts(session: Session, hosts: readonly AllowedHost[]): void {
    if (hosts.length === 0) throw new ToolExecHostSelectionError('a Session needs at least one host for its tool calls')
    const repeated = hosts.find((host, index) => hosts.findIndex(other => sameMachine(other, host)) !== index)
    if (repeated !== undefined) throw new ToolExecHostSelectionError(`${nameOf(repeated)} is listed more than once`)
    if (!sameHosts(hosts, this.store.allowed(session))) this.store.allow(session, hosts)
  }

  /**
   * Read the machine one Session's tool calls run on.
   * @param session - Session whose selection is read.
   * @returns the local machine, or the selected execution host with its directory, as
   *   `ctx.workingDirectory.host(session)` reports it.
   */
  currentHost(session: Session): AllowedHost {
    const selected = this.store.selected(session)
    if (selected === undefined) return { kind: 'local' }
    return { kind: 'exec-host', id: selected.id, cwd: selected.cwd }
  }

  /**
   * Run one Session's following tool calls on one machine. The call contacts no host, checks no directory, and
   * does not consult the Session's allowed hosts; the Session's local working directory is kept. A Session whose
   * calls already run on that machine, in that directory for an execution host, records nothing, also when it has
   * used the worktree plugin.
   * @param session - Session whose selection changes.
   * @param host - the local machine, or an execution host with the absolute directory relative paths resolve
   *   against there, which is recorded as given.
   * @throws WorktreeSessionError when the Session has used the worktree plugin, whose checkouts are local
   *   directories; nothing is recorded.
   */
  setCurrentHost(session: Session, host: AllowedHost): void {
    if (keyOf(host) === keyOf(this.currentHost(session))) return
    let target: { readonly host: string; readonly cwd: string } | undefined
    if (host.kind === 'exec-host') target = { host: host.id, cwd: host.cwd }
    this.store.select(session, this.workingDirectory.get(session), target)
  }
}

/** How a diagnostic names the machine of one entry. */
function nameOf(host: AllowedHost): string {
  if (host.kind === 'local') return 'the local machine'
  return `host ${JSON.stringify(host.id)}`
}

/** Whether two entries name one machine, whatever the directory of an execution host. */
function sameMachine(left: AllowedHost, right: AllowedHost): boolean {
  if (left.kind === 'local') return right.kind === 'local'
  return right.kind === 'exec-host' && left.id === right.id
}

/** Identity of one entry: its machine and, for an execution host, its directory. */
function keyOf(host: AllowedHost): string {
  if (host.kind === 'local') return 'local'
  return JSON.stringify([host.id, host.cwd])
}

/** Whether two lists name the same machines and directories in the same order. */
function sameHosts(left: readonly AllowedHost[], right: readonly AllowedHost[]): boolean {
  return left.map(keyOf).join('\n') === right.map(keyOf).join('\n')
}
