/**
 * Per-Session state of the switch, parameter, and prefix styles that the working-directory service does not own:
 * the hosts the Session may use, the last directory used on each host, and whether the Session has used the
 * worktree plugin. The current selection itself is read from `ctx.workingDirectory.host()`.
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { ToolHostId, ToolHostTarget } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import type { WorkingDirectoryService } from '@deepseek-ai/dsh-working-directory'

/** One machine a Session's tool calls may run on. */
export type AllowedHost =
  /** The machine dsh runs on, where calls use the Session's working directory. */
  | { readonly kind: 'local' }
  /** An execution host, by its registry handle, and the directory there that relative paths resolve against. */
  | { readonly kind: 'exec-host'; readonly id: string; readonly cwd: string }

/** Payload of one allowed-hosts record: the complete list, which replaces the list of every earlier record. */
export interface AllowedHostsRecord {
  /** The machines the Session's tool calls may run on, in the order their writer gave. */
  hosts: AllowedHost[]
}

/** Plugin record type that carries a Session's allowed hosts. */
export const ALLOWED_HOSTS_RECORD = 'plugin:exec-host-policy/allowed-hosts'

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** The machines a Session's tool calls may run on; the last record of a log decides. */
    'plugin:exec-host-policy/allowed-hosts': AllowedHostsRecord
  }
}

/** A tool call or a directory move would use a machine its Session may not use. */
export class HostNotAllowedError extends HarnessError {
  /** @param message - the refused machine and the ones the Session may use. */
  constructor(message: string) {
    super(message, 'HOST_NOT_ALLOWED')
    this.name = 'HostNotAllowedError'
  }
}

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
  /** The list of the log's last allowed-hosts record, or null while the log holds none. */
  readonly allowed: readonly AllowedHost[] | null
}

/**
 * Plugin record types the worktree plugin writes when a Session creates or enters a checkout. They are matched by
 * their persisted names, so this package does not depend on the worktree plugin.
 */
const WORKTREE_RECORDS: ReadonlySet<string> = new Set(['plugin:worktree/created', 'plugin:worktree/entered'])

const allowedHostSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local') }).strict(),
  z.object({ kind: z.literal('exec-host'), id: z.string().min(1), cwd: z.string() }).strict(),
])

/** A list as `setAllowedHosts` accepts it: at least one machine, each listed once. */
const allowedHostsSchema = z.array(allowedHostSchema).min(1)
  .refine(hosts => hosts.every((host, index) => hosts.findIndex(other => sameMachine(other, host)) === index))

const recordSchema = z.object({ hosts: allowedHostsSchema }).strict()

const stateSchema = z.object({
  cwds: z.record(z.string(), z.string()),
  worktreeUsed: z.boolean(),
  allowed: allowedHostsSchema.readonly().nullable(),
})

const INITIAL: SelectionState = { cwds: {}, worktreeUsed: false, allowed: null }

/** The allowed hosts of a Session whose log holds no allowed-hosts record, and of a call without a Session. */
export const LOCAL_ONLY: readonly AllowedHost[] = Object.freeze([Object.freeze({ kind: 'local' })])

/**
 * Whether two entries name one machine, whatever the directory of an execution host.
 * @param left - one entry.
 * @param right - the entry compared with it.
 * @returns whether both are the local machine or execution hosts with one `id`.
 */
export function sameMachine(left: AllowedHost, right: AllowedHost): boolean {
  if (left.kind === 'local') return right.kind === 'local'
  return right.kind === 'exec-host' && left.id === right.id
}

/**
 * Whether a list holds one machine, whatever the directory of an execution host.
 * @param allowed - the machines of a Session or of a call.
 * @param host - execution host handle, or undefined for the local machine.
 * @returns whether the list holds the machine.
 */
export function holdsMachine(allowed: readonly AllowedHost[], host: string | undefined): boolean {
  return allowed.some((entry) => {
    if (host === undefined) return entry.kind === 'local'
    return entry.kind === 'exec-host' && entry.id === host
  })
}

/** One entry with its declared fields alone, so a wider object a caller passes is recorded as the reader accepts it. */
function entryOf(host: AllowedHost): AllowedHost {
  if (host.kind === 'local') return { kind: 'local' }
  return { kind: 'exec-host', id: host.id, cwd: host.cwd }
}

/**
 * The hosts each Session may use, the directory it last used on each host, whether it used the worktree plugin,
 * and its selection.
 */
export class ExecHostSelection {
  private constructor(
    private readonly handle: ProjectionHandle<SelectionState>,
    private readonly workingDirectory: Pick<WorkingDirectoryService, 'host'>,
  ) {}

  /**
   * Register the host-only `execHostPolicy` projection in the calling fiber.
   * @param ctx - context owning the projection registration.
   * @returns the selection, once the projection is registered.
   */
  static async register(ctx: Context): Promise<ExecHostSelection> {
    const handle = await ctx.sessionProjections.register({
      key: 'execHostPolicy',
      stateVersion: 2,
      stateSchema,
      init: () => INITIAL,
      apply: (state, event) => {
        if (event.type !== 'workspace-root/change') {
          const record = pluginRecordOf(event)
          if (record === undefined) return state
          if (record.type === ALLOWED_HOSTS_RECORD) {
            const parsed = recordSchema.safeParse(record.data)
            // A payload that fails validation is skipped, so a damaged record leaves the earlier list in force.
            return parsed.success ? { ...state, allowed: parsed.data.hosts } : state
          }
          return state.worktreeUsed || !WORKTREE_RECORDS.has(record.type) ? state : { ...state, worktreeUsed: true }
        }
        const { host } = event.data
        if (host === undefined || state.cwds[host.id] === host.cwd) return state
        return { ...state, cwds: { ...state.cwds, [host.id]: host.cwd } }
      },
    })
    return new ExecHostSelection(handle, ctx.workingDirectory)
  }

  /**
   * Read the machines a Session's tool calls may run on.
   * @param session - Session whose list is read.
   * @returns the list of the log's last allowed-hosts record; the local machine alone while the log holds none.
   */
  allowed(session: Session): readonly AllowedHost[] {
    return this.handle.stateOf(session).allowed ?? LOCAL_ONLY
  }

  /**
   * Record the machines a Session's tool calls may run on, replacing its earlier list.
   * @param session - Session whose list changes.
   * @param hosts - the complete list; at least one machine, each listed once.
   */
  allow(session: Session, hosts: readonly AllowedHost[]): void {
    appendPluginRecord(session, ALLOWED_HOSTS_RECORD, { hosts: hosts.map(entryOf) })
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
   * Read the directory a Session's calls use on an execution host. The selected host's directory comes from
   * the working-directory projection, which owns the selection; the map covers the other execution hosts.
   * @param session - Session whose selection is read.
   * @param host - execution host handle.
   * @returns the directory last selected on the execution host; before any selection, the directory its
   *   allowed-hosts entry names, or undefined when the Session may not use the host.
   */
  cwd(session: Session, host: string): string | undefined {
    const selected = this.selected(session)
    if (selected?.id === host) return selected.cwd
    const { cwds } = this.handle.stateOf(session)
    if (Object.hasOwn(cwds, host)) return cwds[host]
    for (const entry of this.allowed(session)) {
      if (entry.kind === 'exec-host' && entry.id === host) return entry.cwd
    }
    return undefined
  }

  /**
   * Read whether a Session may use more than one machine, which decides whether its model can switch hosts.
   * @param session - Session whose list is read.
   * @returns whether the Session's allowed hosts hold more than one machine.
   */
  severalMachines(session: Session): boolean {
    return this.allowed(session).length > 1
  }

  /**
   * Read whether a Session's tool calls may run on one machine.
   * @param session - Session whose list is read.
   * @param host - execution host handle, or undefined for the local machine.
   * @returns whether the Session's allowed hosts hold the machine.
   */
  allows(session: Session, host: string | undefined): boolean {
    return holdsMachine(this.allowed(session), host)
  }

  /**
   * Refuse a selection when the Session has used the worktree plugin, whose checkouts are local directories. Every
   * writer in this plugin refuses through this check; a caller that would contact a host reads it first. A Host
   * operation that passes a host to `ctx.workingDirectory.set()` is not checked.
   * @param session - Session whose selection would change.
   * @throws WorktreeSessionError when the Session's log records worktree use.
   */
  assertSelectable(session: Session): void {
    if (this.worktreeUsed(session)) throw new WorktreeSessionError()
  }

  /**
   * Record a selection in a `workspace-root/change` that keeps the Session's local directory; calls prepared
   * afterwards use it. A Session whose calls already run on that machine, in that directory for an execution
   * host, records nothing, also when it has used the worktree plugin. The working-directory service records a
   * selection only in its asynchronous `set`, which needs the Session's Agent. Read `localCwd` from the service
   * in the same synchronous step as this call, so a directory move it commits meanwhile is never undone.
   * @param session - Session whose selection changes.
   * @param localCwd - the Session's current local directory, which the event keeps.
   * @param target - execution host handle and absolute directory on it, or undefined for the local machine.
   * @throws WorktreeSessionError when the selection would change and the Session's log records worktree use.
   */
  select(session: Session, localCwd: string, target: { readonly host: string; readonly cwd: string } | undefined): void {
    const selected = this.selected(session)
    if (target === undefined && selected === undefined) return
    if (target !== undefined && selected?.id === target.host && selected.cwd === target.cwd) return
    this.assertSelectable(session)
    session.append('workspace-root/change', target === undefined
      ? { cwd: localCwd }
      : { cwd: localCwd, host: { id: target.host, cwd: target.cwd } })
  }
}
