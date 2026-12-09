/**
 * Per-Session state of the switch, parameter, and prefix styles that the working-directory service does not own:
 * the last directory used on each host, and whether the Session has used the worktree plugin. The current
 * selection itself is read from `ctx.workingDirectory.host()`.
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { ToolHostId, ToolHostTarget } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import type { WorkingDirectoryService } from '@deepseek-ai/dsh-working-directory'

/** A Session whose log records worktree use may not select a host. */
export class WorktreeSessionError extends HarnessError {
  constructor() {
    super('This Session has used the worktree plugin and cannot switch hosts. Start a new Session to use `change_host`.', 'HOST_SWITCH_AFTER_WORKTREE')
    this.name = 'WorktreeSessionError'
  }
}

/** Recovered state of one Session. */
export interface SelectionState {
  /** Last selected directory of each execution host, by handle; one entry per execution host ever selected. */
  readonly cwds: Readonly<Record<string, string>>
  /** Whether the log holds a record of the worktree plugin creating or entering a checkout. */
  readonly worktreeUsed: boolean
}

/**
 * Plugin record types the worktree plugin writes when a Session creates or enters a checkout. They are matched by
 * their persisted names, so this package does not depend on the worktree plugin.
 */
const WORKTREE_RECORDS: ReadonlySet<string> = new Set(['plugin:worktree/created', 'plugin:worktree/entered'])

const stateSchema = z.object({
  cwds: z.record(z.string(), z.string()),
  worktreeUsed: z.boolean(),
})

const INITIAL: SelectionState = { cwds: {}, worktreeUsed: false }

/** The directory each Session last used on each host, whether it used the worktree plugin, and its selection. */
export class ExecHostSelection {
  private constructor(
    private readonly handle: ProjectionHandle<SelectionState>,
    private readonly workingDirectory: Pick<WorkingDirectoryService, 'host'>,
  ) {}

  /**
   * Register the host-only `toolExecHost` projection in the calling fiber.
   * @param ctx - context owning the projection registration.
   * @returns the selection, once the projection is registered.
   */
  static async register(ctx: Context): Promise<ExecHostSelection> {
    const handle = await ctx.sessionProjections.register({
      key: 'toolExecHost',
      stateVersion: 1,
      stateSchema,
      init: () => INITIAL,
      apply: (state, event) => {
        if (event.type !== 'workspace-root/change') {
          const record = pluginRecordOf(event)
          return record === undefined || state.worktreeUsed || !WORKTREE_RECORDS.has(record.type) ? state : { ...state, worktreeUsed: true }
        }
        const { host } = event.data
        if (host === undefined || state.cwds[host.id] === host.cwd) return state
        return { ...state, cwds: { ...state.cwds, [host.id]: host.cwd } }
      },
    })
    return new ExecHostSelection(handle, ctx.workingDirectory)
  }

  /**
   * Read the execution host a Session selected.
   * @param session - Session whose selection is read.
   * @returns the selected execution host, or undefined for the local machine.
   */
  current(session: Session): ToolHostId | undefined {
    return this.selected(session)?.id
  }

  /**
   * Read the execution host a Session selected with its directory there.
   * @param session - Session whose selection is read.
   * @returns the selected execution host and directory, or undefined for the local machine.
   */
  selected(session: Session): ToolHostTarget & { readonly cwd: string } | undefined {
    const selected = this.workingDirectory.host(session)
    return selected === undefined ? undefined : { id: brandString<ToolHostId>(selected.id), cwd: selected.cwd }
  }

  /**
   * Read whether a Session has used the worktree plugin: its log holds a record of creating or entering a checkout,
   * even when the Session has left the checkout since.
   * @param session - Session whose history is read.
   * @returns whether the worktree plugin created or entered a checkout for the Session.
   */
  worktreeUsed(session: Session): boolean {
    return this.handle.stateOf(session).worktreeUsed
  }

  /**
   * Read the directory a Session last selected on an execution host. The selected host's directory comes from
   * the working-directory projection, which owns the selection; the map covers the other execution hosts.
   * @param session - Session whose selection is read.
   * @param host - execution host handle.
   * @returns the directory last selected on the execution host, or undefined when it was never selected.
   */
  cwd(session: Session, host: string): string | undefined {
    const selected = this.selected(session)
    if (selected?.id === host) return selected.cwd
    const { cwds } = this.handle.stateOf(session)
    return Object.hasOwn(cwds, host) ? cwds[host] : undefined
  }

  /**
   * Refuse a selection when the Session has used the worktree plugin, whose checkouts are local directories. Every
   * writer of the event refuses through this check; a caller that would contact a host reads it first.
   * @param session - Session whose selection would change.
   * @throws WorktreeSessionError when the Session's log records worktree use.
   */
  assertSelectable(session: Session): void {
    if (this.worktreeUsed(session)) throw new WorktreeSessionError()
  }

  /**
   * Record a selection in a `workspace-root/change` that keeps the Session's local directory; calls prepared
   * afterwards use it. The working-directory service has no operation for it: its moves change the local
   * directory and select the local host. Read `localCwd` from the service in the same synchronous
   * step as this call, so a directory move it commits meanwhile is never undone.
   * @param session - Session whose selection changes.
   * @param localCwd - the Session's current local directory, which the event keeps.
   * @param target - execution host handle and absolute directory on it, or undefined for the local machine.
   * @throws WorktreeSessionError when the Session's log records worktree use.
   */
  select(session: Session, localCwd: string, target: { readonly host: string; readonly cwd: string } | undefined): void {
    this.assertSelectable(session)
    session.append('workspace-root/change', target === undefined
      ? { cwd: localCwd }
      : { cwd: localCwd, host: { id: target.host, cwd: target.cwd } })
  }
}
