/** Host Workspace Remote owner: explicit commands and reconnect-safe state. */

import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-api-remote-access'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { WorkspaceCommands } from './commands.ts'
import { DirectoryPickerController } from './directory-picker.ts'
import { WorkspaceFeed, workspaceView } from './feed.ts'
import { defaultWorkspaceDirectory, validateDocumentsDirectory } from './default-directory.ts'
import { validateInstallationDirectory } from './installation-directory.ts'
import type {
  EnvironmentId,
  EnvironmentResourcesCheckRequest,
  EnvironmentResourcesCheckValue,
  EnvironmentUpdateRequest,
  EnvironmentValue,
  WorkspaceArchiveSessionRequest,
  WorkspaceArchiveValue,
  WorkspaceArchiveAllSessionsRequest,
  WorkspaceArchiveAllSessionsValue,
  WorkspaceBaseline,
  WorkspaceCreateRequest,
  WorkspaceCreateValue,
  WorkspaceDeleteRequest,
  WorkspaceDeleteSessionRequest,
  WorkspaceDeleteSessionValue,
  WorkspaceDeleteValue,
  WorkspaceFollowFrame,
  WorkspaceId,
  WorkspaceInsertBeforeRequest,
  WorkspaceInsertSessionBeforeRequest,
  WorkspaceOrderValue,
  WorkspacePinSessionRequest,
  WorkspacePinValue,
  WorkspaceRenameRequest,
  WorkspaceUnarchiveSessionRequest,
  WorkspaceUnpinSessionRequest,
  WorkspaceValue,
} from './types.ts'

export type * from './types.ts'
export { DirectoryPickerController } from './directory-picker.ts'

/** Workspace directory policy for the Host account. */
export interface Config {
  /** Override the system Documents directory with a fully qualified path. */
  documentsDirectory?: string
  /**
   * Fully qualified Windows path of the directory that an application update replaces as a whole; only the
   * installed Windows application has one. A request to create a Workspace in it or below it, or to add such a
   * directory to an environment, is refused as `workspace/installation-directory` until the request accepts that
   * location; an already registered Workspace still resolves, and a directory an environment already holds
   * stays. Omitted, no path is refused for this reason.
   */
  installationDirectory?: string
  /** Maximum duration of the operating system's Documents lookup. */
  documentsLookupTimeoutMs?: number
}

/** Directory policy after schema defaults have been applied. */
type ResolvedConfig = Config & { documentsLookupTimeoutMs: number }

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host Workspace business API and Remote namespace owner. */
    workspaceController: WorkspaceController
  }
}

/** Host service backing the generated `ctx.remote.workspace` namespace. */
export class WorkspaceController extends TypertRemoteService {
  static inject = ['remoteAccess', 'typert', 'workspaceRegistry']

  static Config: z<Config, ResolvedConfig> = z.object({
    documentsDirectory: z.string(),
    installationDirectory: z.string(),
    documentsLookupTimeoutMs: z.natural().min(1).default(10_000),
  })

  private readonly config: ResolvedConfig
  private readonly commands: WorkspaceCommands
  private readonly feed: WorkspaceFeed

  /**
   * @param ctx - Host context containing the Workspace registry.
   * @param config - Workspace directory policy.
   */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'workspaceController', { namespace: 'workspace' })
    ctx.typert.resources.register('workspace', { field: 'workspaceId' })
    this.config = WorkspaceController.Config(config)
    if (this.config.documentsDirectory !== undefined) validateDocumentsDirectory(this.config.documentsDirectory)
    if (this.config.installationDirectory !== undefined) validateInstallationDirectory(this.config.installationDirectory)
    this.commands = new WorkspaceCommands(ctx, this.config.installationDirectory)
    this.feed = new WorkspaceFeed(ctx)
    // This package is the Loader entry for both Remote owners it hosts: the
    // directory-picking seam is abstract and never an entry itself. The child
    // stays pending until a picking backend is composed, so a host without one
    // registers no picking namespace instead of answering an unservable verb.
    ctx.plugin(DirectoryPickerController)
  }

  /**
   * Create or idempotently resolve one Workspace over an existing directory. A directory inside the configured
   * installation directory that is not yet a Workspace is refused as `workspace/installation-directory` unless the
   * request accepts it.
   * @param request - directory path to register, and whether a location inside the installation directory is accepted.
   * @returns the Workspace and whether this call created it.
   */
  @Remote('create')
  create(request: WorkspaceCreateRequest): Promise<WorkspaceCreateValue> {
    return this.commands.create(request)
  }

  /**
   * Initialize or reuse the default Workspace during first-use startup. The
   * directory name is fixed, so the Host never renames or relocates an
   * existing default; its initial title is that same name, which browser
   * consumers label in the reader's language.
   * @param signal - caller lifetime; cancels native directory lookup.
   * @returns the durable Workspace, or undefined when first-use initialization is ineligible; creates no Session or message.
   */
  @Remote('initializeDefault')
  async initializeDefault(signal: AbortSignal): Promise<WorkspaceValue | undefined> {
    const workspace = await this.ctx.workspaceRegistry.initializeDefault(async () => {
      const timeout = AbortSignal.timeout(this.config.documentsLookupTimeoutMs)
      return await defaultWorkspaceDirectory(
        this.config.documentsDirectory, AbortSignal.any([signal, timeout]),
      )
    })
    return workspace === undefined ? undefined : { workspace: workspaceView(workspace, this.ctx.workspaceRegistry.environments) }
  }

  /**
   * Rename one Workspace to a non-blank title, which other Workspaces may also hold.
   * @param request - Workspace identity and proposed title.
   * @returns the updated Workspace projection.
   */
  @Remote('rename')
  rename(request: WorkspaceRenameRequest): Promise<WorkspaceValue> {
    return this.commands.rename(request)
  }

  /**
   * Replace the resources of one saved environment with a complete list, the
   * main directory first. Each resource names its `kind`; a directory is the
   * only kind. An unknown environment is refused as
   * `workspace/environment-not-found`, and a list that is empty, repeats a
   * directory, or names a new entry that is not an existing directory as
   * `workspace/environment-resources-invalid`. A list that adds a directory
   * inside the configured installation directory is refused as
   * `workspace/installation-directory` unless the request accepts it.
   * @param request - environment identity, the complete new resource list, and whether an added directory inside
   * the installation directory is accepted.
   * @returns the stored environment after the change.
   */
  @Remote('updateEnvironment')
  updateEnvironment(request: EnvironmentUpdateRequest): Promise<EnvironmentValue> {
    return this.commands.updateEnvironment(request)
  }

  /**
   * Report which of the given resources are unavailable on this Host now: a
   * directory whose path does not resolve to an existing directory, by the
   * rule a write applies to a new entry. The list need not be stored, so a
   * caller can ask about the list a refused write named. The request names
   * no Workspace, so the Host decides access on the `global` resource. The
   * Host watches no directory: the answer describes the moment of the call.
   * With an installation directory configured, the answer also names the
   * checked directories inside it, so a surface can ask the person before it
   * adds one.
   * @param request - resources to check.
   * @returns the unavailable ones and, with an installation directory, the ones inside it, each in the given order.
   */
  @Remote('checkResources')
  checkResources(request: EnvironmentResourcesCheckRequest): Promise<EnvironmentResourcesCheckValue> {
    return this.commands.checkResources(request)
  }

  /**
   * Remove one Workspace registration while retaining files and Sessions.
   * @param request - Workspace identity to remove.
   * @returns deletion confirmation.
   */
  @Remote('delete')
  delete(request: WorkspaceDeleteRequest): Promise<WorkspaceDeleteValue> {
    return this.commands.delete(request)
  }

  /**
   * Move one Workspace within the registry display order.
   * @param request - moved Workspace and optional anchor.
   * @returns the complete resulting Workspace order.
   */
  @Remote('insertBefore')
  insertBefore(request: WorkspaceInsertBeforeRequest): Promise<WorkspaceOrderValue> {
    return this.commands.insertBefore(request)
  }

  /**
   * Move one accounted Session within a Workspace.
   * @param request - Workspace, Session, and optional anchor identities.
   * @returns the updated Workspace projection.
   */
  @Remote('insertSessionBefore')
  insertSessionBefore(request: WorkspaceInsertSessionBeforeRequest): Promise<WorkspaceValue> {
    return this.commands.insertSessionBefore(request)
  }

  /**
   * Hide one known Session from Workspace grouping surfaces.
   * @param request - Session identity to archive.
   * @returns the complete resulting archive set.
   */
  @Remote('archiveSession')
  archiveSession(request: WorkspaceArchiveSessionRequest): Promise<WorkspaceArchiveValue> {
    return this.commands.archiveSession(request)
  }

  /**
   * Restore one archived Session to Workspace grouping surfaces.
   * @param request - Session identity to unarchive.
   * @returns the complete resulting archive set.
   */
  @Remote('unarchiveSession')
  unarchiveSession(request: WorkspaceUnarchiveSessionRequest): Promise<WorkspaceArchiveValue> {
    return this.commands.unarchiveSession(request)
  }

  /**
   * Hide every unarchived Session of one Workspace from grouping surfaces,
   * keeping the Workspace. Refused as `workspace/sessions-active` without a
   * write while any of them has running work.
   * @param request - Workspace identity.
   * @returns the complete resulting archive set and the Sessions this call archived.
   */
  @Remote('archiveAllSessions')
  archiveAllSessions(
    request: WorkspaceArchiveAllSessionsRequest,
  ): Promise<WorkspaceArchiveAllSessionsValue> {
    return this.commands.archiveAllSessions(request)
  }

  /**
   * Permanently delete one Session together with its subagents and side
   * conversations; ordinary forks stay. Refusals and failures use
   * `session/not-found`, `gateway/bad-request` (a subagent),
   * `session/delete-unsupported`, `workspace/session-delete-busy` (a member
   * is still held), and `workspace/session-delete-failed`.
   * @param request - Session identity to delete.
   * @returns the deleted Session ids, the requested Session first.
   */
  @Remote('deleteSession')
  deleteSession(request: WorkspaceDeleteSessionRequest): Promise<WorkspaceDeleteSessionValue> {
    return this.commands.deleteSession(request)
  }

  /**
   * Surface one known unarchived Session ahead of unpinned Sessions.
   * @param request - Session identity to pin.
   * @returns the complete resulting pin set, most recently pinned first.
   */
  @Remote('pinSession')
  pinSession(request: WorkspacePinSessionRequest): Promise<WorkspacePinValue> {
    return this.commands.pinSession(request)
  }

  /**
   * Remove one Session's pin without changing its saved Session order.
   * @param request - Session identity to unpin.
   * @returns the complete resulting pin set, most recently pinned first.
   */
  @Remote('unpinSession')
  unpinSession(request: WorkspaceUnpinSessionRequest): Promise<WorkspacePinValue> {
    return this.commands.unpinSession(request)
  }

  /**
   * Stream a complete Workspace baseline followed by ordered increments. A
   * non-owner receives only the Workspaces and Sessions `allows()` admits.
   * When a delivered Workspace is no longer admitted at its next change, the
   * next change of its default environment, or the next order change, the
   * stream sends a `replace` frame with the complete filtered state instead
   * of a `remove`, because a Client never resurrects a removed Workspace; a
   * `remove` frame reports a deletion and reaches only a Client that received
   * that Workspace. A caller receives the default environments of the
   * Workspaces delivered to it, in the baseline and in `replace` values, and
   * an `environment` frame only for those it may still follow, so an
   * environment changed after its Workspace was withdrawn from the caller is
   * not sent; the owner is delivered every Workspace. The default environment
   * of a Workspace this generation delivers for the first time precedes that
   * Workspace's `upsert`, as stored when the Workspace change was committed.
   * An `environmentRemoved` frame carries the id alone and reaches every
   * caller, also one that never received the environment.
   * @param signal - generation cancellation.
   * @returns baseline followed by ordered Workspace increments.
   */
  @Remote({ mode: 'stream' })
  async *follow(signal: AbortSignal): AsyncIterable<WorkspaceFollowFrame> {
    const access = this.ctx.remoteAccess
    const visible = (workspaceId: WorkspaceId): boolean => access.allows({ kind: 'workspace', id: workspaceId })
    const sessions = (sessionIds: readonly SessionId[]): SessionId[] =>
      sessionIds.filter(sessionId => access.allows({ kind: 'session', id: sessionId }))
    /**
     * Workspaces this generation has delivered and not yet removed, each with its default environment;
     * the caller receives only these environments.
     */
    const delivered = new Map<WorkspaceId, EnvironmentId>()
    const environmentDelivered = (environmentId: EnvironmentId): boolean => [...delivered.values()].includes(environmentId)
    /** The admitted part of `value`; it becomes the delivered set. */
    const filtered = (value: WorkspaceBaseline): WorkspaceBaseline => {
      const items = value.items.filter(item => visible(item.workspaceId))
      delivered.clear()
      for (const item of items) delivered.set(item.workspaceId, item.defaultEnvironmentId)
      return {
        items: items.map(item => ({ ...item, sessionIds: sessions(item.sessionIds) })),
        environments: value.environments.filter(environment => environmentDelivered(environment.environmentId)),
        archivedSessionIds: sessions(value.archivedSessionIds),
        pinnedSessionIds: sessions(value.pinnedSessionIds),
        capabilities: value.capabilities,
      }
    }
    for await (const frame of this.feed.follow(signal)) {
      switch (frame.type) {
        case 'baseline':
          yield { type: 'baseline', value: filtered(frame.value) }
          break
        case 'upsert': {
          const workspaceId = frame.workspace.workspaceId
          if (visible(workspaceId)) {
            // The caller has not received the environment of a Workspace this generation delivers for the first time.
            const introduced = !delivered.has(workspaceId)
            delivered.set(workspaceId, frame.workspace.defaultEnvironmentId)
            if (introduced) yield { type: 'environment', environment: frame.defaultEnv }
            yield { type: 'upsert', workspace: { ...frame.workspace, sessionIds: sessions(frame.workspace.sessionIds) } }
          } else if (delivered.has(workspaceId)) {
            yield { type: 'replace', value: filtered(this.feed.baseline()) }
          }
          break
        }
        case 'remove':
          if (delivered.delete(frame.workspaceId)) yield frame
          break
        case 'environment': {
          const holders = [...delivered].filter(([, environmentId]) => environmentId === frame.environment.environmentId)
          if (holders.length === 0) break
          // The new value belongs to the Workspaces that name the environment: one the caller may no longer follow
          // withdraws with the whole state, before its own `upsert` arrives.
          if (holders.every(([workspaceId]) => visible(workspaceId))) yield frame
          else yield { type: 'replace', value: filtered(this.feed.baseline()) }
          break
        }
        case 'environmentRemoved':
          // The frame carries an opaque id only; a Client that never received the environment ignores it.
          yield frame
          break
        case 'order':
          if (frame.workspaceIds.some(workspaceId => delivered.has(workspaceId) && !visible(workspaceId))) {
            yield { type: 'replace', value: filtered(this.feed.baseline()) }
          } else {
            yield { type: 'order', workspaceIds: frame.workspaceIds.filter(visible) }
          }
          break
        case 'archived':
          yield { type: 'archived', archivedSessionIds: sessions(frame.archivedSessionIds) }
          break
        case 'pinned':
          yield { type: 'pinned', pinnedSessionIds: sessions(frame.pinnedSessionIds) }
          break
        /* v8 ignore next -- closed follow-frame union. */
        default:
          assertNever(frame)
      }
    }
  }
}

/* v8 ignore next 3 -- closed-union backstop. */
function assertNever(value: never): never {
  throw new Error(`unreachable Workspace follow frame: ${JSON.stringify(value)}`)
}

export default WorkspaceController
