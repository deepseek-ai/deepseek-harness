/**
 * The hosts a Session's tool calls may run on and the one they run on, exposed to other Host plugins. A Host plugin
 * records both on behalf of a person. Tool calls run on no other machine: the switch style runs them on the current
 * host until the model or a Host plugin selects another, and the other styles let each call name its host. The tool
 * calls of a PTC program run on the machine of its `run_code` call; the program's own code runs in the PTC runtime
 * on the local machine, which the list does not limit.
 * @module
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type { WorkingDirectoryHost, WorkingDirectoryService } from '@deepseek-ai/dsh-working-directory'
import type { ExecHostAliases } from './aliases.ts'
import { sameMachine, type AllowedHost, type ExecHostSelection } from './selection.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    execHostPolicy: ExecHostPolicyService
  }
}

/** A caller named a list or a host a Session's tool calls cannot use. */
export class ExecHostSelectionError extends HarnessError {
  /** @param message - the refused list or host and what is wrong with it. */
  constructor(message: string) {
    super(message, 'EXEC_HOST_SELECTION_INVALID')
    this.name = 'ExecHostSelectionError'
  }
}

/**
 * Reads and records the hosts a Session's tool calls may run on and the one they run on, and reports whether its
 * model can reach more than one of them. No operation contacts a host.
 */
export class ExecHostPolicyService extends Service {
  /**
   * @param ctx - context owning the service registration.
   * @param aliases - name of the local host.
   * @param store - the per-Session list and the selection every switch-style call reads.
   * @param workingDirectory - the service that records a selection and keeps the Session's local directory.
   */
  constructor(
    ctx: Context,
    private readonly aliases: Pick<ExecHostAliases, 'localAlias'>,
    private readonly store: ExecHostSelection,
    private readonly workingDirectory: Pick<WorkingDirectoryService, 'setHost'>,
  ) {
    super(ctx, 'execHostPolicy')
  }

  /** Name the model uses for the local host. */
  get localAlias(): string {
    return this.aliases.localAlias
  }

  /**
   * Read whether the model of one Session can run tool calls on more than one machine: with `change_host` in the
   * switch style, the host argument in the parameter style, or prefixed tools in the prefix style. Plugins that
   * build model context read it: when the model can, they name the host of each path; when it cannot, a selected
   * execution host is the Agent's only machine. The answer is the length of the Session's allowed hosts alone, not
   * the machine its calls run on. With one listed machine the switch style offers neither host tool, so while the
   * selection is outside the list, the calls that follow it are refused until a Host operation selects the listed
   * machine; the parameter and prefix styles decide each call by its host argument or prefixed name.
   * @param session - Session whose allowed hosts decide.
   * @returns whether the Session's allowed hosts hold more than one machine.
   */
  canSwitchHosts(session: Session): boolean {
    return this.store.severalMachines(session)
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
   * the host the Session's calls run on unchanged, so calls on a machine the new list lacks are refused until
   * {@link setCurrentHost} or the model selects a listed one. A caller that takes a host or a directory from outside this
   * process checks it before this call. A list equal to the recorded one, with the same machines and directories in
   * the same order, records nothing.
   * @param session - Session whose list changes.
   * @param hosts - the complete list. Each machine appears once: the local machine, or an execution host by `id`,
   *   which is at least one character, with the directory relative paths resolve against there.
   * @throws ExecHostSelectionError when the list is empty, names the local machine or one execution host more than
   *   once, or carries an execution host with an empty `id`; nothing is recorded.
   */
  setAllowedHosts(session: Session, hosts: readonly AllowedHost[]): void {
    if (hosts.length === 0) throw new ExecHostSelectionError('a Session needs at least one host for its tool calls')
    const unnamed = hosts.find(host => host.kind === 'exec-host' && host.id === '')
    if (unnamed !== undefined) throw new ExecHostSelectionError('an execution host needs an id')
    const repeated = hosts.find((host, index) => hosts.findIndex(other => sameMachine(other, host)) !== index)
    if (repeated !== undefined) throw new ExecHostSelectionError(`${nameOf(repeated)} is listed more than once`)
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
   * Run one Session's following tool calls on one of the machines it may use. The call contacts no host and checks
   * no directory. It records the selection through `ctx.workingDirectory.setHost()`, which keeps the Session's local
   * working directory and orders the call with the Session's directory moves. A Session whose calls already run on
   * that listed machine, in that directory for an execution host, records nothing. The machine must be in the
   * Session's allowed hosts: the call changes the selection and never the list.
   * @param agent - Agent of the Session whose selection changes.
   * @param host - the local machine, or an execution host the Session's allowed hosts hold, with the absolute
   *   directory relative paths resolve against there. The directory is recorded as given and may differ from the
   *   one the list names.
   * @param signal - cancellation before the selection is recorded.
   * @throws ExecHostSelectionError when the Session's allowed hosts do not hold the machine; nothing is recorded.
   * @throws the rejection of a `working-directory/access` listener, for example the worktree plugin's
   *   `WORKTREE_HOST_UNSUPPORTED` while the Session's directory is in a worktree; nothing is recorded.
   */
  async setCurrentHost(agent: Agent, host: AllowedHost, signal?: AbortSignal): Promise<void> {
    const allowed = this.store.allowed(agent.session)
    if (!allowed.some(entry => sameMachine(entry, host))) {
      throw new ExecHostSelectionError(`tool calls of this Session cannot run on ${nameOf(host)}; allowed hosts: ${allowed.map(nameOf).join(', ')}`)
    }
    let target: WorkingDirectoryHost | null = null
    if (host.kind === 'exec-host') target = { id: host.id, cwd: host.cwd }
    await this.workingDirectory.setHost(agent, target, signal)
  }
}

/** How a diagnostic names the machine of one entry. */
function nameOf(host: AllowedHost): string {
  if (host.kind === 'local') return 'the local machine'
  return `host ${JSON.stringify(host.id)}`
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
