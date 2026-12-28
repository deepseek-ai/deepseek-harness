/** Test-owned workspaces face: the renderer standard-kit observable plus recorded actions. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {
  EnvironmentId, EnvironmentResource, EnvironmentView, IWorkspaces, WorkspaceId, WorkspaceSnapshot, WorkspaceView,
} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { workspaceSnapshot } from './fixtures.ts'
import type { FixtureSnapshot, Stabilizer } from './fixtures.ts'

/** Writable test representation of the immutable Workspace Controller snapshot. */
type WorkspaceFixtureSnapshot = FixtureSnapshot<WorkspaceSnapshot>

/** Callable command names on the production Workspace Controller face. */
type WorkspaceAction = {
  [Key in keyof IWorkspaces]: IWorkspaces[Key] extends (...args: never[]) => unknown ? Key : never
}[keyof IWorkspaces]

/** Test replacement retaining one Controller command's parameters and result. */
type WorkspaceStub<Key extends WorkspaceAction> = (
  ...args: Parameters<IWorkspaces[Key]>
) => ReturnType<IWorkspaces[Key]>

/**
 * Workspaces test double. Implements the same IWorkspaces face features
 * receive as `ctx.workspaces`, so a production face change breaks this
 * double at compile time. Every action records into {@link
 * TestWorkspaces.calls}; defaults are inert echoes — feature tests needing
 * richer behavior replace them via {@link TestWorkspaces.stub}.
 */
export class TestWorkspaces implements IWorkspaces {
  /** The useWorkspaces standard feed. */
  readonly list: SnapshotStore<WorkspaceFixtureSnapshot>

  /** The saved environments feed; empty until a test sets it. */
  readonly environments: SnapshotStore<readonly EnvironmentView[]>

  /** The unavailable directories feed; empty until a test sets it. */
  readonly unavailableDirectories: SnapshotStore<ReadonlySet<string>>

  /** Calls observed on the action face, newest last. */
  readonly calls: { method: string; args: unknown[] }[] = []

  /** Replaceable action seat: feature tests may stub richer behavior. */
  private readonly stubs = new Map<WorkspaceAction, (...args: unknown[]) => unknown>()

  /**
   * @param stabilize - the owning runtime's act wrapper.
   */
  constructor(private readonly stabilize: Stabilizer) {
    this.list = createSnapshotStore<WorkspaceFixtureSnapshot>({ ...workspaceSnapshot() })
    this.environments = createSnapshotStore<readonly EnvironmentView[]>([])
    this.unavailableDirectories = createSnapshotStore<ReadonlySet<string>>(new Set())
  }

  /**
   * Replace the directories the Host last reported unavailable, as the answer to a check does.
   * @param paths - the complete set of unavailable directories.
   */
  async setUnavailableDirectories(paths: readonly string[]): Promise<void> {
    await this.stabilize(() => { this.unavailableDirectories.set(new Set(paths)) })
  }

  /**
   * Replace the saved environments.
   * @param environments - the complete list.
   */
  async setEnvironments(environments: readonly EnvironmentView[]): Promise<void> {
    await this.stabilize(() => { this.environments.set(environments) })
  }

  /**
   * Update the workspace list state through an immer draft.
   * @param mutate - draft mutator.
   */
  async update(mutate: (draft: WorkspaceFixtureSnapshot) => void): Promise<void> {
    await this.stabilize(() => { this.list.update(mutate) })
  }

  /**
   * Replace an action's behavior (the recorded call is still appended first).
   * @param method - Controller action name (e.g. 'create').
   * @param impl - replacement behavior.
   */
  stub<Key extends WorkspaceAction>(method: Key, impl: WorkspaceStub<Key>): void {
    this.stubs.set(method, impl as (...args: unknown[]) => unknown)
  }

  /**
   * Create a Workspace (recorded). The default echoes a view derived from
   * the input; stub for failure or list-coupled flows.
   * @param input - the Host create payload.
   * @returns the created Workspace view.
   */
  async create(input: { path: string }): Promise<WorkspaceView> {
    this.calls.push({ method: 'create', args: [input] })
    const stub = this.stubs.get('create')
    if (stub !== undefined) return await (stub(input) as Promise<WorkspaceView>)
    return {
      workspaceId: `ws-${input.path}` as WorkspaceId,
      title: input.path,
      path: input.path,
      sessionIds: [],
    } as unknown as WorkspaceView
  }

  /**
   * Check resources against the fake Host (recorded). The default answers without changing the feed; a test
   * delivers the Host's answer with {@link setUnavailableDirectories}.
   * @param resources - resources to check.
   * @returns true: the fake Host always answers.
   */
  async checkResources(resources: readonly EnvironmentResource[]): Promise<boolean> {
    this.calls.push({ method: 'checkResources', args: [resources] })
    const stub = this.stubs.get('checkResources')
    return stub === undefined ? true : await (stub(resources) as Promise<boolean>)
  }

  /**
   * Ask the fake Host whether a directory is inside its installation directory (recorded).
   * @param path - directory to ask about.
   * @returns false unless a test stub answers otherwise: the fake Host has no installation directory.
   */
  async insideInstallationDirectory(path: string): Promise<boolean> {
    this.calls.push({ method: 'insideInstallationDirectory', args: [path] })
    const stub = this.stubs.get('insideInstallationDirectory')
    return stub === undefined ? false : await (stub(path) as Promise<boolean>)
  }

  /**
   * Replace an environment's resources (recorded). The default replaces them in the environments feed.
   * @param environmentId - environment to change.
   * @param resources - the complete new list of resources, the main directory first.
   * @returns the stored environment after the change.
   */
  async updateEnvironment(environmentId: EnvironmentId, resources: readonly EnvironmentResource[]): Promise<EnvironmentView> {
    this.calls.push({ method: 'updateEnvironment', args: [environmentId, resources] })
    const stub = this.stubs.get('updateEnvironment')
    if (stub !== undefined) return await (stub(environmentId, resources) as Promise<EnvironmentView>)
    const current = this.environments.getSnapshot().find(row => row.environmentId === environmentId)
    if (current === undefined) throw new Error(`TestWorkspaces.updateEnvironment: unknown environment ${environmentId}`)
    const next: EnvironmentView = { ...current, resources }
    await this.setEnvironments(this.environments.getSnapshot().map(row => row.environmentId === environmentId ? next : row))
    return next
  }

  /**
   * Initialize the default Workspace through a test stub; defaults to an ineligible first use.
   * @param signal - caller lifetime.
   * @returns the stubbed Workspace, or undefined when initialization is ineligible.
   */
  async initializeDefault(signal?: AbortSignal): Promise<WorkspaceView | undefined> {
    this.calls.push({ method: 'initializeDefault', args: [signal] })
    const stub = this.stubs.get('initializeDefault')
    return await (stub?.(signal) as Promise<WorkspaceView | undefined> | undefined)
  }

  /**
   * Rename a Workspace (recorded). The default echoes a minimal view.
   * @param workspaceId - target workspace.
   * @param title - new title.
   * @returns the updated view.
   */
  async rename(workspaceId: WorkspaceId, title: string): Promise<WorkspaceView> {
    this.calls.push({ method: 'rename', args: [workspaceId, title] })
    const stub = this.stubs.get('rename')
    if (stub !== undefined) return await (stub(workspaceId, title) as Promise<WorkspaceView>)
    return { workspaceId, title, path: `/${title}`, sessionIds: [] } as unknown as WorkspaceView
  }

  /**
   * Delete a Workspace (recorded; default no-op).
   * @param workspaceId - target workspace.
   */
  async delete(workspaceId: WorkspaceId): Promise<void> {
    this.calls.push({ method: 'delete', args: [workspaceId] })
    await (this.stubs.get('delete')?.(workspaceId) as Promise<void> | undefined)
  }

  /**
   * Move a Workspace in display order (recorded; default no-op).
   * @param workspaceId - Workspace to move.
   * @param beforeWorkspaceId - Anchor; omitted appends.
   */
  async insertBefore(workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId): Promise<void> {
    this.calls.push({ method: 'insertBefore', args: [workspaceId, beforeWorkspaceId] })
    await (this.stubs.get('insertBefore')?.(workspaceId, beforeWorkspaceId) as Promise<void> | undefined)
  }

  /**
   * Move an accounted session (recorded). The default echoes a minimal view.
   * @param workspaceId - target workspace.
   * @param sessionId - session to move.
   * @param beforeSessionId - anchor; omitted appends.
   * @returns the updated view.
   */
  async insertSessionBefore(workspaceId: WorkspaceId, sessionId: SessionId, beforeSessionId?: SessionId): Promise<WorkspaceView> {
    this.calls.push({ method: 'insertSessionBefore', args: [workspaceId, sessionId, beforeSessionId] })
    const stub = this.stubs.get('insertSessionBefore')
    if (stub !== undefined) return await (stub(workspaceId, sessionId, beforeSessionId) as Promise<WorkspaceView>)
    return { workspaceId, title: '', path: '', sessionIds: [sessionId] } as unknown as WorkspaceView
  }

  /**
   * Archive a session (recorded). The default mirrors the production face's
   * observable effect: the id joins the list state's archive set.
   * @param sessionId - session to archive.
   */
  async archiveSession(sessionId: SessionId): Promise<void> {
    this.calls.push({ method: 'archiveSession', args: [sessionId] })
    const stub = this.stubs.get('archiveSession')
    if (stub !== undefined) {
      await (stub(sessionId) as Promise<void>)
      return
    }
    await this.update((draft) => {
      draft.archivedSessionIds = [...draft.archivedSessionIds, sessionId]
    })
  }

  /**
   * Unarchive a session (recorded). The default mirrors the production face's
   * observable effect: the id leaves the list state's archive set.
   * @param sessionId - session to unarchive.
   */
  async unarchiveSession(sessionId: SessionId): Promise<void> {
    this.calls.push({ method: 'unarchiveSession', args: [sessionId] })
    const stub = this.stubs.get('unarchiveSession')
    if (stub !== undefined) {
      await (stub(sessionId) as Promise<void>)
      return
    }
    await this.update((draft) => {
      draft.archivedSessionIds = draft.archivedSessionIds.filter(id => id !== sessionId)
    })
  }

  /**
   * Archive a Workspace's unarchived sessions (recorded). The default mirrors
   * the production face's observable effect: those ids join the archive set
   * and leave the pin set.
   * @param workspaceId - workspace whose sessions are archived.
   * @returns the newly archived session ids.
   */
  async archiveAllSessions(workspaceId: WorkspaceId): Promise<readonly SessionId[]> {
    this.calls.push({ method: 'archiveAllSessions', args: [workspaceId] })
    const stub = this.stubs.get('archiveAllSessions')
    if (stub !== undefined) return await (stub(workspaceId) as Promise<readonly SessionId[]>)
    const snapshot = this.list.getSnapshot()
    const archived = new Set(snapshot.archivedSessionIds)
    const added = (snapshot.items.find(item => item.workspaceId === workspaceId)?.sessionIds ?? [])
      .filter(id => !archived.has(id))
    await this.update((draft) => {
      draft.archivedSessionIds = [...draft.archivedSessionIds, ...added]
      draft.pinnedSessionIds = draft.pinnedSessionIds.filter(id => !added.includes(id))
    })
    return added
  }

  /**
   * Permanently delete a session (recorded). The default resolves with the
   * session alone and changes no list state: in production the Session list,
   * not this snapshot, drops deleted sessions.
   * @param sessionId - session to delete.
   * @returns the deleted session ids.
   */
  async deleteSession(sessionId: SessionId): Promise<readonly SessionId[]> {
    this.calls.push({ method: 'deleteSession', args: [sessionId] })
    const stub = this.stubs.get('deleteSession')
    if (stub !== undefined) return await (stub(sessionId) as Promise<readonly SessionId[]>)
    return [sessionId]
  }

  /**
   * Pin a session (recorded). The default mirrors the production face's
   * observable effect: the id leads the list state's pin set.
   * @param sessionId - session to pin.
   */
  async pinSession(sessionId: SessionId): Promise<void> {
    this.calls.push({ method: 'pinSession', args: [sessionId] })
    const stub = this.stubs.get('pinSession')
    if (stub !== undefined) {
      await (stub(sessionId) as Promise<void>)
      return
    }
    await this.update((draft) => {
      draft.pinnedSessionIds = [
        sessionId,
        ...draft.pinnedSessionIds.filter(id => id !== sessionId),
      ]
    })
  }

  /**
   * Unpin a session (recorded). The default mirrors the production face's
   * observable effect: the id leaves the list state's pin set.
   * @param sessionId - session to unpin.
   */
  async unpinSession(sessionId: SessionId): Promise<void> {
    this.calls.push({ method: 'unpinSession', args: [sessionId] })
    const stub = this.stubs.get('unpinSession')
    if (stub !== undefined) {
      await (stub(sessionId) as Promise<void>)
      return
    }
    await this.update((draft) => {
      draft.pinnedSessionIds = draft.pinnedSessionIds.filter(id => id !== sessionId)
    })
  }
}
