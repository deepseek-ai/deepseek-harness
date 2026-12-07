/**
 * Package-private workspace entity: the single {@link Workspace}
 * implementation. Holds a record snapshot that is swapped in place after each
 * durable mutation; every write funnels through the private `mutate` so
 * `updatedAt` stamping and invalid-account pruning happen exactly once.
 * Not re-exported from the package entrypoint — consumers see only the
 * `Workspace` interface.
 * @module @deepseek-ai/dsh-workspace/src/entity
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { EnvProfileUnknownError } from './env-profiles.ts'
import type { StoredWorkspaceRecord, WorkspaceRecord } from './spec.ts'
import type { EnvProfile, EnvProfileId, Workspace, WorkspaceId } from './types.ts'

/** An insertSessionBefore request named a session or anchor not on the account (storage failures stay plain errors). */
export class WorkspaceMoveInvalidError extends Error {
  /**
   * @param message - Which id was unaccounted and where.
   */
  constructor(message: string) {
    super(message)
    this.name = 'WorkspaceMoveInvalidError'
  }
}

/**
 * An attachSession request named a session that another workspace already accounts. Nothing was written.
 * Code `WORKSPACE_SESSION_OWNED`.
 */
export class WorkspaceSessionOwnedError extends HarnessError {
  /**
   * @param sessionId - The session that stays where it is.
   * @param ownerId - The workspace that accounts it.
   */
  constructor(readonly sessionId: SessionId, readonly ownerId: WorkspaceId) {
    super(`cannot attach session '${sessionId}': workspace '${ownerId}' already accounts it`, 'WORKSPACE_SESSION_OWNED')
  }
}

/**
 * The registry-owned machinery an entity mutates through. Entities never see
 * the registry itself — only the open table, the header index backing the
 * `sessionIds` projection, attach-time header reads, the stored
 * environments, and the registry's operation queue.
 */
export interface WorkspaceEntityHost {
  /**
   * Resolve the open `workspaces` table.
   * @returns the table; throws while the registry has not started yet.
   */
  table(): KvTable<WorkspaceId, StoredWorkspaceRecord>

  /**
   * Tell whether the registry has indexed a Session's header.
   * @param id - Session present in a workspace's account.
   * @returns whether the account entry names an existing Session.
   */
  sessionIndexed(id: SessionId): boolean

  /**
   * Read one stored session header before a new id is accounted, and index it.
   * @param id - The session whose header to read.
   * @returns the header; rejects when session persistence is absent or holds
   * no session with this id.
   */
  readSessionHeader(id: SessionId): Promise<SessionHeader>

  /**
   * Read the indexed header of a session that {@link sessionIndexed} accepted.
   * @param id - Session currently returned by `sessionIds`.
   * @returns the immutable indexed header.
   */
  sessionHeader(id: SessionId): SessionHeader

  /**
   * Read one stored environment.
   * @param id - Environment id.
   * @returns the current snapshot, or `undefined` when no record has the id.
   */
  envProfile(id: EnvProfileId): EnvProfile | undefined

  /**
   * Run one write in the registry's operation queue, so its checks and its
   * write cannot interleave with an environment write.
   * @param operation - The checks and the write.
   * @returns the operation's result.
   */
  enqueue<T>(operation: () => Promise<T>): Promise<T>
}

/**
 * Narrow a stored record to the current form.
 * @param id - The record's key, for the failure message.
 * @param record - The record as the table stores it.
 * @returns the same record.
 * @throws when the record still has the version 2 form, which the registry rewrites before it builds any entity.
 */
export function currentWorkspaceRecord(id: WorkspaceId, record: StoredWorkspaceRecord): WorkspaceRecord {
  if ('path' in record) {
    throw /* plain-error: a defect; the startup rewrite leaves no version 2 record */ new Error(`workspace '${id}' still has its version 2 record`)
  }
  return record
}

/** Chain-slot abort sentinel thrown by the update fn when the record needs no change; only `mutate` observes it. */
const unchangedSentinel = new Error('workspace record unchanged (internal sentinel)')

/** The single {@link Workspace} implementation; constructed only by the registry. */
export class WorkspaceEntity implements Workspace {
  private record: WorkspaceRecord

  /**
   * @param host - Registry-owned table, header index, environments, and operation queue.
   * @param id - The record's stable id.
   * @param record - The validated record snapshot loaded or just written.
   */
  constructor(
    private readonly host: WorkspaceEntityHost,
    readonly id: WorkspaceId,
    record: WorkspaceRecord,
  ) {
    this.record = record
  }

  get defaultEnvId(): EnvProfileId {
    return this.record.defaultEnvId
  }

  get defaultEnv(): EnvProfile {
    const profile = this.host.envProfile(this.record.defaultEnvId)
    /* v8 ignore next 3 -- the registry validates the reference at startup and refuses to delete a named environment. */
    if (profile === undefined) {
      throw /* plain-error: a defect; the registry keeps every named environment stored */ new Error(
        `workspace '${this.id}' names the missing environment '${this.record.defaultEnvId}'`,
      )
    }
    return profile
  }

  get title(): string {
    return this.record.title
  }

  get createdAt(): string {
    return this.record.createdAt
  }

  get updatedAt(): string {
    return this.record.updatedAt
  }

  get sessionIds(): readonly SessionId[] {
    return this.record.sessionIds.filter(id => this.host.sessionIndexed(id))
  }

  /**
   * Tell whether the durable account names a session, indexed or not.
   * @param sessionId - Session id.
   * @returns whether this workspace owns the id.
   */
  accounts(sessionId: SessionId): boolean {
    return this.record.sessionIds.includes(sessionId)
  }

  /** Reads the registry's startup and attach-time header index without persistence I/O. */
  getSessionHeaders(): readonly SessionHeader[] {
    return this.sessionIds.map(id => this.host.sessionHeader(id))
  }

  async setTitle(title: string): Promise<void> {
    await this.mutate(record => ({ ...record, title }))
  }

  async setDefaultEnv(envProfileId: EnvProfileId): Promise<void> {
    await this.host.enqueue(async () => {
      if (this.host.envProfile(envProfileId) === undefined) throw new EnvProfileUnknownError(envProfileId)
      await this.mutate(record => record.defaultEnvId === envProfileId ? record : { ...record, defaultEnvId: envProfileId })
    })
  }

  async attachSession(sessionId: SessionId): Promise<void> {
    // The read rejects an unknown id and indexes the header, so the new entry
    // passes the `sessionIds` filter. Ownership is decided on the write chain
    // inside `mutate`, never on this snapshot.
    if (!this.record.sessionIds.includes(sessionId)) await this.host.readSessionHeader(sessionId)
    await this.mutate((record) => {
      if (record.sessionIds.includes(sessionId)) return record
      // Every write of the domain passes through one chain, so the other
      // records read here are the ones current at this write's slot.
      for (const [ownerId, other] of this.host.table().entries()) {
        if (ownerId !== this.id && other.sessionIds.includes(sessionId)) {
          throw new WorkspaceSessionOwnedError(sessionId, ownerId)
        }
      }
      return { ...record, sessionIds: [sessionId, ...record.sessionIds] }
    })
  }

  async insertSessionBefore(sessionId: SessionId, beforeSessionId?: SessionId): Promise<void> {
    await this.mutate((record) => {
      if (!record.sessionIds.includes(sessionId)) {
        throw new WorkspaceMoveInvalidError(
          `cannot move session '${sessionId}' in workspace '${this.id}': the session is not accounted`,
        )
      }
      if (beforeSessionId !== undefined && !record.sessionIds.includes(beforeSessionId)) {
        throw new WorkspaceMoveInvalidError(
          `cannot move session '${sessionId}' before '${beforeSessionId}' in workspace '${this.id}': `
          + 'the anchor session is not accounted',
        )
      }
      if (beforeSessionId === sessionId) return record
      const without = record.sessionIds.filter(id => id !== sessionId)
      const at = beforeSessionId === undefined ? without.length : without.indexOf(beforeSessionId)
      const sessionIds = [...without.slice(0, at), sessionId, ...without.slice(at)]
      return sessionIds.every((id, index) => id === record.sessionIds[index])
        ? record
        : { ...record, sessionIds }
    })
  }

  async detachSession(sessionId: SessionId): Promise<void> {
    await this.mutate(record => record.sessionIds.includes(sessionId)
      ? { ...record, sessionIds: record.sessionIds.filter(id => id !== sessionId) }
      : record)
  }

  /**
   * The single write path: run `fn` on the domain write chain via
   * `table.update`, stamping `updatedAt` and pruning account entries whose
   * Session header the registry has not indexed, then swap the snapshot.
   *
   * `fn` sees the value current at its chain slot, so membership decisions
   * (attach/detach idempotence) are race-free against queued writes; a fn
   * signalling no change by returning `current` verbatim aborts the slot
   * through the sentinel when pruning also finds nothing, so a no-op neither
   * rewrites the medium nor emits a change event.
   */
  private async mutate(fn: (record: WorkspaceRecord) => WorkspaceRecord): Promise<void> {
    let next: WorkspaceRecord
    try {
      next = currentWorkspaceRecord(this.id, await this.host.table().update(this.id, (stored) => {
        const current = currentWorkspaceRecord(this.id, stored)
        const changed = fn(current)
        const sessionIds = changed.sessionIds.filter(id => this.host.sessionIndexed(id))
        if (changed === current && sessionIds.length === current.sessionIds.length) {
          throw unchangedSentinel
        }
        return { ...changed, sessionIds, updatedAt: new Date().toISOString() }
      }))
    } catch (error) {
      if (error === unchangedSentinel) return
      throw error
    }
    this.record = next
  }
}
