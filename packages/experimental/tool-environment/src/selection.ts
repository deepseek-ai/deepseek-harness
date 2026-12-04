/**
 * Per-Session state of the switch, parameter, and prefix styles that the working-directory service does not own:
 * the last directory used on each host, and whether the Session has used the worktree plugin. The current
 * selection itself is read from `ctx.workingDirectory.environment()`.
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { ToolEnvironmentId, ToolEnvironmentTarget } from '@deepseek-ai/dsh-tools'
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
  /** Last selected directory of each environment, by handle; one entry per environment ever selected. */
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
export class EnvironmentSelection {
  private constructor(
    private readonly handle: ProjectionHandle<SelectionState>,
    private readonly workingDirectory: Pick<WorkingDirectoryService, 'environment'>,
  ) {}

  /**
   * Register the host-only `toolEnvironment` projection in the calling fiber.
   * @param ctx - context owning the projection registration.
   * @returns the selection, once the projection is registered.
   */
  static async register(ctx: Context): Promise<EnvironmentSelection> {
    const handle = await ctx.sessionProjections.register({
      key: 'toolEnvironment',
      stateVersion: 1,
      stateSchema,
      init: () => INITIAL,
      apply: (state, event) => {
        if (event.type !== 'workspace-root/change') {
          const record = pluginRecordOf(event)
          return record === undefined || state.worktreeUsed || !WORKTREE_RECORDS.has(record.type) ? state : { ...state, worktreeUsed: true }
        }
        const { environment } = event.data
        if (environment === undefined || state.cwds[environment.id] === environment.cwd) return state
        return { ...state, cwds: { ...state.cwds, [environment.id]: environment.cwd } }
      },
    })
    return new EnvironmentSelection(handle, ctx.workingDirectory)
  }

  /**
   * Read the environment a Session selected.
   * @param session - Session whose selection is read.
   * @returns the selected environment, or undefined for the local environment.
   */
  current(session: Session): ToolEnvironmentId | undefined {
    return this.selected(session)?.id
  }

  /**
   * Read the environment a Session selected with its directory there.
   * @param session - Session whose selection is read.
   * @returns the selected environment and directory, or undefined for the local environment.
   */
  selected(session: Session): ToolEnvironmentTarget & { readonly cwd: string } | undefined {
    const selected = this.workingDirectory.environment(session)
    return selected === undefined ? undefined : { id: brandString<ToolEnvironmentId>(selected.id), cwd: selected.cwd }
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
   * Read the directory a Session last selected in an environment. The selected environment's directory comes from
   * the working-directory projection, which owns the selection; the map covers the other environments.
   * @param session - Session whose selection is read.
   * @param environment - environment handle.
   * @returns the directory last selected in the environment, or undefined when it was never selected.
   */
  cwd(session: Session, environment: string): string | undefined {
    const selected = this.selected(session)
    if (selected?.id === environment) return selected.cwd
    const { cwds } = this.handle.stateOf(session)
    return Object.hasOwn(cwds, environment) ? cwds[environment] : undefined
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
   * directory and select the local environment. Read `localCwd` from the service in the same synchronous
   * step as this call, so a directory move it commits meanwhile is never undone.
   * @param session - Session whose selection changes.
   * @param localCwd - the Session's current local directory, which the event keeps.
   * @param target - environment handle and absolute directory in it, or undefined for the local environment.
   * @throws WorktreeSessionError when the Session's log records worktree use.
   */
  select(session: Session, localCwd: string, target: { readonly environment: string; readonly cwd: string } | undefined): void {
    this.assertSelectable(session)
    session.append('workspace-root/change', target === undefined
      ? { cwd: localCwd }
      : { cwd: localCwd, environment: { id: target.environment, cwd: target.cwd } })
  }
}
