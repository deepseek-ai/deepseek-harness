/** Client-side Workspace state model shared by Remote transport and UI projection. */

import { notifySubscribers } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/remote'
import { isRemoteFailure } from '@deepseek-ai/dsh-api-gateway/client'
import type { RemoteFailure, RemoteResult, TypertClientRemote } from '@deepseek-ai/dsh-typert-protocol'
import type {
  EnvironmentId,
  EnvironmentResourcesCheckRequest,
  EnvironmentResourcesCheckValue,
  EnvironmentUpdateRequest,
  EnvironmentValue,
  EnvironmentView,
  WorkspaceArchiveSessionRequest,
  WorkspaceArchiveValue,
  WorkspaceArchiveAllSessionsRequest,
  WorkspaceArchiveAllSessionsValue,
  WorkspaceBaseline,
  WorkspaceCreateRequest,
  WorkspaceCapabilities,
  WorkspaceCreateValue,
  WorkspaceDeleteSessionRequest,
  WorkspaceDeleteSessionValue,
  WorkspaceDeleteValue,
  WorkspaceInsertSessionBeforeRequest,
  WorkspaceOrderValue,
  WorkspacePinSessionRequest,
  WorkspacePinValue,
  WorkspaceUnarchiveSessionRequest,
  WorkspaceUnpinSessionRequest,
  WorkspaceValue,
  WorkspaceId,
  WorkspaceView,
} from '../types.ts'

/** Complete generated `ctx.remote.workspace` namespace. */
export type WorkspaceRemote = TypertClientRemote['workspace']

/** Monotone Workspace-list arrival lifecycle. */
export type WorkspaceListPhase = 'pending' | 'ready'

/** Immutable Client Workspace state. */
export interface WorkspaceSnapshot {
  readonly items: readonly WorkspaceView[]
  /** Complete registry-global archive set in Host order. */
  readonly archivedSessionIds: WorkspaceArchiveValue['archivedSessionIds']
  /** Complete registry-global pin set, most recently pinned first. */
  readonly pinnedSessionIds: WorkspacePinValue['pinnedSessionIds']
  /**
   * Sessions this Client deleted: each requested root while its deletion runs,
   * then every Session a completed deletion removed. Grouping surfaces hide them.
   */
  readonly deletingSessionIds: readonly WorkspaceDeleteSessionRequest['sessionId'][]
  /** Workspace operations the Host supports; nothing is supported before the first baseline. */
  readonly capabilities: WorkspaceCapabilities
  readonly state: 'idle' | 'loading' | 'error'
  readonly phase: WorkspaceListPhase
  readonly error: RemoteFailure | null
}

/** State operations emitted by a decoded Workspace follow generation. */
export interface WorkspaceFollowSink {
  /** Replace all state from the generation baseline. */
  replaceBaseline(value: WorkspaceBaseline): void
  /** Merge one Workspace row. */
  upsertView(workspace: WorkspaceView): void
  /** Remove one Workspace row. */
  removeView(workspaceId: WorkspaceId): void
  /** Replace the Host-confirmed Workspace order. */
  replaceOrder(workspaceIds: readonly WorkspaceId[]): void
  /** Replace the complete archived Session set. */
  replaceArchived(sessionIds: WorkspaceArchiveValue['archivedSessionIds']): void
  /** Replace the complete pinned Session set. */
  replacePinned(pinnedSessionIds: WorkspacePinValue['pinnedSessionIds']): void
  /** Merge one saved environment. */
  upsertEnvironment(environment: EnvironmentView): void
  /** Remove one saved environment. */
  removeEnvironment(environmentId: EnvironmentId): void
}

/**
 * Owns the Client Workspace projection, mutation echoes, and stream/unary race resolution.
 */
export class ClientWorkspaceModel implements WorkspaceFollowSink {
  private items: readonly WorkspaceView[] = []
  private environments: readonly EnvironmentView[] = []
  /** Host environment ids are never reused, so delayed data cannot resurrect a deleted environment. */
  private readonly removedEnvironmentIds = new Set<EnvironmentId>()
  private archivedSessionIds: WorkspaceArchiveValue['archivedSessionIds'] = []
  private pinnedSessionIds: WorkspacePinValue['pinnedSessionIds'] = []
  private deletingSessionIds: WorkspaceSnapshot['deletingSessionIds'] = []
  /** Requested deletion roots still awaiting their reply, with the number of pending requests for each. */
  private readonly pendingDeletions = new Map<WorkspaceDeleteSessionRequest['sessionId'], number>()
  /** Session ids are never reused, so a deleted Session stays hidden until the Session list drops it. */
  private readonly deletedSessionIds = new Set<WorkspaceDeleteSessionRequest['sessionId']>()
  private capabilities: WorkspaceCapabilities = { sessionDelete: false }
  private state: WorkspaceSnapshot['state'] = 'loading'
  private phase: WorkspaceListPhase = 'pending'
  private error: RemoteFailure | null = null
  /** Latest local reorder request; only its unary echo may install order. */
  private orderRequestGeneration = 0
  /** Increments on stream orders so a later remote commit outranks an older unary echo. */
  private orderFrameGeneration = 0
  /** Last complete order accepted from a baseline, increment, or current unary echo. */
  private committedOrder: WorkspaceId[] = []
  /** Latest archive-set request; a later request or a pushed set supersedes it. */
  private archiveRequestSeq = 0
  /** Latest pin-set request; a later request or a pushed set supersedes it. */
  private pinRequestSeq = 0
  /** Host Workspace ids are never reused, so delayed data cannot resurrect a removed row. */
  private readonly removedIds = new Set<WorkspaceId>()
  private readonly listeners = new Set<() => void>()
  /** Paths of the directory resources the latest check of each path found unavailable. */
  private unavailableDirectories: ReadonlySet<string> = new Set()
  /** Sequence of the check that last answered for a path, so an older answer that arrives late is not applied. */
  private readonly directoryCheckedBy = new Map<string, number>()
  private directoryCheckSeq = 0
  private readonly unavailableListeners = new Set<() => void>()
  private snapshotCache: WorkspaceSnapshot
  private snapshotDirty = false
  private notificationPending = false
  private notificationScheduled = false
  private notificationGeneration = 0

  /** @param remote - generated Workspace Remote namespace. */
  constructor(private readonly remote: WorkspaceRemote) {
    this.snapshotCache = this.buildSnapshot()
  }

  /**
   * Create or resolve a Workspace and merge the unary result immediately.
   * @param input - existing absolute path to adopt.
   * @returns generated Remote result.
   */
  async create(input: WorkspaceCreateRequest): Promise<RemoteResult<WorkspaceCreateValue>> {
    const result = await this.remote.create(input)
    if (result.ok) this.upsert(result.value.workspace)
    return result
  }

  /**
   * Initialize the default Workspace and merge its authoritative row.
   * @param signal - caller lifetime.
   * @returns generated Remote result.
   */
  async initializeDefault(signal?: AbortSignal): Promise<RemoteResult<WorkspaceValue | undefined>> {
    const result = await this.remote.initializeDefault(signal)
    if (result.ok && result.value !== undefined) this.upsert(result.value.workspace)
    return result
  }

  /**
   * Rename a Workspace and merge the unary result immediately.
   * @param workspaceId - target Workspace.
   * @param title - new display title.
   * @returns generated Remote result.
   */
  async rename(workspaceId: WorkspaceId, title: string): Promise<RemoteResult<WorkspaceValue>> {
    const result = await this.remote.rename({ workspaceId, title })
    if (result.ok) this.upsert(result.value.workspace)
    return result
  }

  /**
   * Ask the Host which of the given resources are unavailable now and record the answer for each checked
   * path. An answer changes nothing for a path that a later check already answered.
   * @param input - resources to check.
   * @returns generated Remote result; a failure leaves the recorded state as it was.
   */
  async checkResources(input: EnvironmentResourcesCheckRequest): Promise<RemoteResult<EnvironmentResourcesCheckValue>> {
    const seq = ++this.directoryCheckSeq
    const result = await this.remote.checkResources(input)
    if (!result.ok) return result
    const gone = new Set(result.value.unavailable.map(resource => resource.path))
    const next = new Set(this.unavailableDirectories)
    for (const { path } of input.resources) {
      if ((this.directoryCheckedBy.get(path) ?? 0) > seq) continue
      this.directoryCheckedBy.set(path, seq)
      if (gone.has(path)) next.add(path)
      else next.delete(path)
    }
    if (next.size === this.unavailableDirectories.size && [...next].every(path => this.unavailableDirectories.has(path))) return result
    this.unavailableDirectories = next
    notifySubscribers(this.unavailableListeners, '[workspace-controller]')
    return result
  }

  /**
   * Replace a saved environment's resources and merge the unary result immediately.
   * @param input - environment identity and the complete new directory list, the main directory first.
   * @returns generated Remote result.
   */
  async updateEnvironment(input: EnvironmentUpdateRequest): Promise<RemoteResult<EnvironmentValue>> {
    const result = await this.remote.updateEnvironment(input)
    if (result.ok) this.upsertEnvironment(result.value.environment)
    return result
  }

  /**
   * Delete a Workspace and remove it from the local projection immediately.
   * @param workspaceId - target Workspace.
   * @returns generated Remote result.
   */
  async delete(workspaceId: WorkspaceId): Promise<RemoteResult<WorkspaceDeleteValue>> {
    const result = await this.remote.delete({ workspaceId })
    if (result.ok) this.remove(workspaceId, true)
    return result
  }

  /**
   * Optimistically move a Workspace and reconcile the returned complete order.
   * @param workspaceId - Workspace to move.
   * @param beforeWorkspaceId - anchor Workspace; omitted appends.
   * @returns generated Remote result.
   */
  async insertBefore(
    workspaceId: WorkspaceId,
    beforeWorkspaceId?: WorkspaceId,
  ): Promise<RemoteResult<WorkspaceOrderValue>> {
    const requestGeneration = ++this.orderRequestGeneration
    const frameGeneration = this.orderFrameGeneration
    const localOrder = this.items.map(workspace => workspace.workspaceId)
    this.installOrder(insertIdBefore(localOrder, workspaceId, beforeWorkspaceId))
    const result = await this.remote.insertBefore({
      workspaceId,
      ...beforeWorkspaceId === undefined ? {} : { beforeWorkspaceId },
    })
    if (requestGeneration === this.orderRequestGeneration
      && frameGeneration === this.orderFrameGeneration) {
      this.installOrder(result.ok ? result.value.workspaceIds : this.committedOrder, result.ok)
    }
    return result
  }

  /**
   * Move a Session within its Workspace and merge the returned row.
   * @param workspaceId - owning Workspace.
   * @param sessionId - accounted Session to move.
   * @param beforeSessionId - accounted anchor; omitted appends.
   * @returns generated Remote result.
   */
  async insertSessionBefore(
    workspaceId: WorkspaceInsertSessionBeforeRequest['workspaceId'],
    sessionId: WorkspaceInsertSessionBeforeRequest['sessionId'],
    beforeSessionId?: WorkspaceInsertSessionBeforeRequest['beforeSessionId'],
  ): Promise<RemoteResult<WorkspaceValue>> {
    const result = await this.remote.insertSessionBefore({
      workspaceId,
      sessionId,
      ...beforeSessionId === undefined ? {} : { beforeSessionId },
    })
    if (result.ok) this.upsert(result.value.workspace)
    return result
  }

  /**
   * Archive one Session and install the returned complete archive set.
   * A reply superseded by a later archive request or a pushed set installs nothing.
   * @param sessionId - Session to archive.
   * @param options - Whether the Host stops the Session's running work instead of refusing.
   * @returns generated Remote result.
   */
  async archiveSession(
    sessionId: WorkspaceArchiveSessionRequest['sessionId'],
    options: Pick<WorkspaceArchiveSessionRequest, 'stopActivity'> = {},
  ): Promise<RemoteResult<WorkspaceArchiveValue>> {
    const requestSeq = ++this.archiveRequestSeq
    const result = await this.remote.archiveSession({
      sessionId,
      ...(options.stopActivity === true ? { stopActivity: true } : {}),
    })
    if (result.ok && requestSeq === this.archiveRequestSeq) {
      this.installArchived(result.value.archivedSessionIds)
      // The Host drops an archived session's pin in the same durable write;
      // mirror that locally so no frame shows the row both archived and pinned.
      this.installPinned(this.pinnedSessionIds.filter(id => id !== sessionId))
    }
    return result
  }

  /**
   * Unarchive one Session and install the returned complete archive set.
   * A reply superseded by a later archive request or a pushed set installs nothing.
   * @param sessionId - Session to unarchive.
   * @returns generated Remote result.
   */
  async unarchiveSession(
    sessionId: WorkspaceUnarchiveSessionRequest['sessionId'],
  ): Promise<RemoteResult<WorkspaceArchiveValue>> {
    const requestSeq = ++this.archiveRequestSeq
    const result = await this.remote.unarchiveSession({ sessionId })
    if (result.ok && requestSeq === this.archiveRequestSeq) {
      this.installArchived(result.value.archivedSessionIds)
    }
    return result
  }

  /**
   * Archive every unarchived Session of one Workspace and install the returned
   * complete archive set. A reply superseded by a later archive request or a
   * pushed set installs nothing.
   * @param workspaceId - Workspace whose Sessions are archived.
   * @returns generated Remote result.
   */
  async archiveAllSessions(
    workspaceId: WorkspaceArchiveAllSessionsRequest['workspaceId'],
  ): Promise<RemoteResult<WorkspaceArchiveAllSessionsValue>> {
    const requestSeq = ++this.archiveRequestSeq
    const result = await this.remote.archiveAllSessions({ workspaceId })
    if (result.ok && requestSeq === this.archiveRequestSeq) {
      this.installArchived(result.value.archivedSessionIds)
      // The Host drops the archived Sessions' pins in the same durable write.
      const archived = new Set(result.value.newlyArchivedSessionIds)
      this.installPinned(this.pinnedSessionIds.filter(id => !archived.has(id)))
    }
    return result
  }

  /**
   * Permanently delete one Session with its subagents and side conversations.
   * The requested Session joins `deletingSessionIds` before the request is
   * sent and leaves it when the deletion fails; a completed deletion, or a
   * Session the Host reports as already gone, keeps every removed id there.
   * @param sessionId - Session to delete.
   * @returns generated Remote result.
   */
  async deleteSession(
    sessionId: WorkspaceDeleteSessionRequest['sessionId'],
  ): Promise<RemoteResult<WorkspaceDeleteSessionValue>> {
    this.pendingDeletions.set(sessionId, (this.pendingDeletions.get(sessionId) ?? 0) + 1)
    this.installDeleting()
    let result: RemoteResult<WorkspaceDeleteSessionValue>
    try {
      result = await this.remote.deleteSession({ sessionId })
    } catch (error: unknown) {
      this.settleDeletion(sessionId, [])
      throw error
    }
    if (result.ok) this.settleDeletion(sessionId, result.value.deletedSessionIds)
    else this.settleDeletion(sessionId, result.error.code === 'session/not-found' ? [sessionId] : [])
    return result
  }

  private settleDeletion(
    sessionId: WorkspaceDeleteSessionRequest['sessionId'],
    deletedSessionIds: WorkspaceDeleteSessionValue['deletedSessionIds'],
  ): void {
    const pending = (this.pendingDeletions.get(sessionId) ?? 1) - 1
    if (pending === 0) this.pendingDeletions.delete(sessionId)
    else this.pendingDeletions.set(sessionId, pending)
    for (const id of deletedSessionIds) this.deletedSessionIds.add(id)
    this.installDeleting()
  }

  /**
   * Pin one Session and install the returned complete pin set.
   * A reply superseded by a later pin request or a pushed set installs nothing.
   * @param sessionId - Session to pin.
   * @returns generated Remote result.
   */
  async pinSession(
    sessionId: WorkspacePinSessionRequest['sessionId'],
  ): Promise<RemoteResult<WorkspacePinValue>> {
    const requestSeq = ++this.pinRequestSeq
    const result = await this.remote.pinSession({ sessionId })
    if (result.ok && requestSeq === this.pinRequestSeq) {
      this.installPinned(result.value.pinnedSessionIds)
    }
    return result
  }

  /**
   * Unpin one Session and install the returned complete pin set.
   * A reply superseded by a later pin request or a pushed set installs nothing.
   * @param sessionId - Session to unpin.
   * @returns generated Remote result.
   */
  async unpinSession(
    sessionId: WorkspaceUnpinSessionRequest['sessionId'],
  ): Promise<RemoteResult<WorkspacePinValue>> {
    const requestSeq = ++this.pinRequestSeq
    const result = await this.remote.unpinSession({ sessionId })
    if (result.ok && requestSeq === this.pinRequestSeq) {
      this.installPinned(result.value.pinnedSessionIds)
    }
    return result
  }

  /**
   * Replace the projection from one complete stream-generation baseline.
   * @param baseline - complete Workspace and archive projection.
   */
  replaceBaseline(baseline: WorkspaceBaseline): void {
    this.orderFrameGeneration++
    this.archiveRequestSeq++
    this.pinRequestSeq++
    this.installViews(baseline.items)
    this.environments = baseline.environments.filter(environment => !this.removedEnvironmentIds.has(environment.environmentId))
    this.installArchived(baseline.archivedSessionIds)
    this.installPinned(baseline.pinnedSessionIds)
    if (baseline.capabilities.sessionDelete !== this.capabilities.sessionDelete) {
      this.capabilities = { ...baseline.capabilities }
    }
    this.state = 'idle'
    this.phase = 'ready'
    this.error = null
    this.invalidate()
  }

  /** Merge one decoded Workspace upsert from the current follow generation. */
  upsertView(workspace: WorkspaceView): void {
    this.upsert(workspace)
  }

  /** Apply one decoded Workspace removal from the current follow generation. */
  removeView(workspaceId: WorkspaceId): void {
    this.remove(workspaceId)
  }

  /** Replace Host-confirmed order from the current follow generation. */
  replaceOrder(workspaceIds: readonly WorkspaceId[]): void {
    this.orderFrameGeneration++
    this.installOrder(workspaceIds, true)
  }

  /**
   * Replace the archived Session set from the current follow generation.
   * @param archivedSessionIds - complete Host-confirmed archive set.
   */
  replaceArchived(archivedSessionIds: WorkspaceArchiveValue['archivedSessionIds']): void {
    this.archiveRequestSeq++
    this.installArchived(archivedSessionIds)
  }

  /**
   * Replace the pinned Session set from the current follow generation.
   * @param pinnedSessionIds - complete Host-confirmed pin set, most recently pinned first.
   */
  replacePinned(pinnedSessionIds: WorkspacePinValue['pinnedSessionIds']): void {
    this.pinRequestSeq++
    this.installPinned(pinnedSessionIds)
  }

  /**
   * Merge one saved environment from a unary echo or the current follow
   * generation; the newer of two projections of one environment stays.
   * @param environment - Host projection of the environment.
   */
  upsertEnvironment(environment: EnvironmentView): void {
    if (this.removedEnvironmentIds.has(environment.environmentId)) return
    const index = this.environments.findIndex(row => row.environmentId === environment.environmentId)
    const installed = this.environments[index]
    if (installed !== undefined && Date.parse(environment.updatedAt) < Date.parse(installed.updatedAt)) return
    this.environments = index === -1
      ? [...this.environments, environment]
      : this.environments.map((row, position) => position === index ? environment : row)
    this.invalidate()
  }

  /**
   * Remove one saved environment the current follow generation reports deleted.
   * @param environmentId - deleted environment.
   */
  removeEnvironment(environmentId: EnvironmentId): void {
    this.removedEnvironmentIds.add(environmentId)
    const environments = this.environments.filter(row => row.environmentId !== environmentId)
    if (environments.length === this.environments.length) return
    this.environments = environments
    this.invalidate()
  }

  /** Keep the last complete projection visible while a lost carrier reconnects. */
  handleCarrierFailure(): void {
    this.state = 'loading'
    this.error = null
    this.invalidate()
  }

  /**
   * Publish a non-retryable stream or protocol failure.
   * @param error - terminal stream failure.
   */
  handleStreamFailure(error: unknown): void {
    if (!isRemoteFailure(error)) throw error
    this.state = 'error'
    this.error = error
    this.invalidate()
  }

  /**
   * Read the saved environments the Host delivered: the last baseline's, in
   * its order, then each environment delivered since. The array keeps its
   * identity until an environment is added, changed, or removed.
   * @returns the current environment list.
   */
  getEnvironments(): readonly EnvironmentView[] {
    return this.environments
  }

  /**
   * Read the paths of the directory resources the latest checks found unavailable.
   * @returns the set, which keeps its identity until a check changes it.
   */
  getUnavailableDirectories(): ReadonlySet<string> {
    return this.unavailableDirectories
  }

  /**
   * Subscribe to changes of the unavailable directories.
   * @param listener - invalidation callback.
   * @returns unsubscribe function.
   */
  subscribeUnavailableDirectories(listener: () => void): () => void {
    this.unavailableListeners.add(listener)
    return () => { this.unavailableListeners.delete(listener) }
  }

  /**
   * Subscribe to Workspace state invalidation.
   * @param listener - invalidation callback.
   * @returns unsubscribe function.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Read the cached state, rebuilding it first when necessary.
   * @returns the current stable Workspace list snapshot.
   */
  getSnapshot(): WorkspaceSnapshot {
    this.refreshSnapshot()
    return this.snapshotCache
  }

  private buildSnapshot(): WorkspaceSnapshot {
    return {
      items: this.items,
      archivedSessionIds: this.archivedSessionIds,
      pinnedSessionIds: this.pinnedSessionIds,
      deletingSessionIds: this.deletingSessionIds,
      capabilities: this.capabilities,
      state: this.state,
      phase: this.phase,
      error: this.error,
    }
  }

  private installArchived(archivedSessionIds: WorkspaceArchiveValue['archivedSessionIds']): void {
    if (archivedSessionIds.length === this.archivedSessionIds.length
      && archivedSessionIds.every((id, index) => id === this.archivedSessionIds[index])) return
    this.archivedSessionIds = [...archivedSessionIds]
    this.invalidate()
  }

  private installPinned(pinnedSessionIds: WorkspacePinValue['pinnedSessionIds']): void {
    if (pinnedSessionIds.length === this.pinnedSessionIds.length
      && pinnedSessionIds.every((id, index) => id === this.pinnedSessionIds[index])) return
    this.pinnedSessionIds = [...pinnedSessionIds]
    this.invalidate()
  }

  private installDeleting(): void {
    const deletingSessionIds = [...new Set([...this.deletedSessionIds, ...this.pendingDeletions.keys()])]
    if (deletingSessionIds.length === this.deletingSessionIds.length
      && deletingSessionIds.every((id, index) => id === this.deletingSessionIds[index])) return
    this.deletingSessionIds = deletingSessionIds
    this.invalidate()
  }

  private installOrder(workspaceIds: readonly WorkspaceId[], committed = false): void {
    if (committed) this.committedOrder = [...workspaceIds]
    const rank = new Map(workspaceIds.map((id, index) => [id, index]))
    const items = [...this.items].sort((left, right) =>
      (rank.get(left.workspaceId) ?? Number.MAX_SAFE_INTEGER)
      - (rank.get(right.workspaceId) ?? Number.MAX_SAFE_INTEGER))
    if (items.every((item, index) => item === this.items[index])) return
    this.items = items
    this.invalidate()
  }

  private upsert(view: WorkspaceView): void {
    if (this.removedIds.has(view.workspaceId)) return
    const index = this.items.findIndex(item => item.workspaceId === view.workspaceId)
    const installed = this.items[index]
    // Unary responses and stream increments race on separate requests. Keep
    // the newest Host projection regardless of their arrival order.
    if (installed !== undefined && Date.parse(view.updatedAt) < Date.parse(installed.updatedAt)) return
    if (!this.committedOrder.includes(view.workspaceId)) {
      this.committedOrder = [view.workspaceId, ...this.committedOrder]
    }
    this.items = index === -1
      ? [view, ...this.items]
      : this.items.map((item, position) => position === index ? view : item)
    this.invalidate()
  }

  private remove(workspaceId: WorkspaceId, immediate = false): void {
    this.removedIds.add(workspaceId)
    this.committedOrder = this.committedOrder.filter(id => id !== workspaceId)
    const items = this.items.filter(item => item.workspaceId !== workspaceId)
    if (items.length === this.items.length) {
      // A successful unary echo still publishes an earlier increment's
      // pending removal before the user operation resolves.
      if (immediate) this.invalidate(true)
      return
    }
    this.items = items
    this.invalidate(immediate)
  }

  private installViews(views: readonly WorkspaceView[]): void {
    const installed = new Map<WorkspaceId, WorkspaceView>()
    for (const view of views) {
      if (!this.removedIds.has(view.workspaceId)) installed.set(view.workspaceId, view)
    }
    this.items = [...installed.values()]
    this.committedOrder = views.map(view => view.workspaceId)
  }

  private invalidate(immediate = false): void {
    this.snapshotDirty = true
    this.notificationPending = true
    if (immediate) {
      this.notificationGeneration++
      this.notificationScheduled = false
      this.flush()
      return
    }
    if (this.notificationScheduled) return
    this.notificationScheduled = true
    const generation = ++this.notificationGeneration
    queueMicrotask(() => {
      if (generation !== this.notificationGeneration) return
      this.notificationScheduled = false
      this.flush()
    })
  }

  private flush(): void {
    if (!this.notificationPending || this.listeners.size === 0) return
    this.notificationPending = false
    this.refreshSnapshot()
    notifySubscribers(this.listeners, '[workspace-controller]')
  }

  private refreshSnapshot(): void {
    if (!this.snapshotDirty) return
    this.snapshotDirty = false
    this.snapshotCache = this.buildSnapshot()
  }
}

function insertIdBefore(
  ids: readonly WorkspaceId[],
  id: WorkspaceId,
  beforeId?: WorkspaceId,
): WorkspaceId[] {
  if (!ids.includes(id) || (beforeId !== undefined && !ids.includes(beforeId)) || beforeId === id) {
    return [...ids]
  }
  const without = ids.filter(candidate => candidate !== id)
  const at = beforeId === undefined ? without.length : without.indexOf(beforeId)
  return [...without.slice(0, at), id, ...without.slice(at)]
}
