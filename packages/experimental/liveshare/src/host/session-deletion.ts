/**
 * LiveShare clean-up for permanently deleted Sessions: the shares that serve them and the fork records that name them.
 * @module
 */
import type { ForkRegistry } from './fork-registry.ts'
import type { OwnerShare } from './owner-types.ts'
import type { OwnerShareOperations } from './share-operations.ts'

/** The share state and operations that deletion clean-up runs through. */
export interface SessionDeletionDeps {
  /** Shares this host publishes, keyed by share id. */
  readonly ownerShares: ReadonlyMap<string, OwnerShare>
  /** Owner operations; their owner-state gate refuses while another host holds the share state. */
  readonly operations: Pick<OwnerShareOperations, 'stop' | 'removeSessions'>
  /** Fork registry whose entries for the deleted children are removed. */
  readonly forks: Pick<ForkRegistry, 'forget'>
}

/**
 * Remove deleted Sessions from LiveShare state. A share whose every source Session is deleted stops, which revokes
 * its forks; a share that keeps another source Session drops only the deleted ones. Fork records and served
 * operations of deleted children are removed. Shares are changed one at a time, and every step runs even when an
 * earlier one fails.
 * Once `signal` is aborted the clean-up starts no new step.
 * @param deps - Share state, owner operations, and the fork registry.
 * @param sessionIds - Sessions being deleted.
 * @param signal - Aborted when the registry stops waiting for `workspace/session-deleting` listeners.
 * @returns A promise that rejects with an `AggregateError` of every failed step.
 */
export async function forgetDeletedSessions(
  deps: SessionDeletionDeps,
  sessionIds: readonly string[],
  signal: AbortSignal,
): Promise<void> {
  const deleted = new Set(sessionIds)
  const failures: unknown[] = []
  const attempt = async (step: () => Promise<unknown>): Promise<void> => {
    try {
      await step()
    } catch (error: unknown) {
      failures.push(error)
    }
  }
  for (const share of [...deps.ownerShares.values()]) {
    if (signal.aborted) break
    const served = share.sessionIds.filter(sessionId => deleted.has(sessionId))
    if (served.length === 0) continue
    await attempt(served.length === share.sessionIds.length
      ? () => deps.operations.stop({ shareId: share.shareId })
      : () => deps.operations.removeSessions({ shareId: share.shareId, sessionIds: served }))
  }
  if (!signal.aborted) await attempt(() => deps.forks.forget(sessionIds))
  if (failures.length > 0) {
    throw /* plain-error: Groups independent clean-up failures; the Workspace registry only logs them. */ new AggregateError(
      failures, 'liveshare: deleted Session clean-up failed',
    )
  }
}
