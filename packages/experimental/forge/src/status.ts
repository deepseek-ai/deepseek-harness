/** Status polling of watched change requests: the `forge:status` service. */

import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { deadline } from '@deepseek-ai/dsh-timeout'
import { waitOf } from './core.ts'
import type { ForgeCore, WatchTiming } from './core.ts'
import { changeRequestKey } from './keys.ts'
import { nextPollDelay } from './schedule.ts'
import type {
  ChangeRequestBriefListener, ChangeRequestKnownState, ChangeRequestListener, ChangeRequestRef, ChangeRequestSnapshot,
  ChangeRequestUpdate, ChangeRequestWatchOptions, ForgeFailure,
} from './types.ts'

/**
 * Status polling of watched change requests, provided as `forge:status`; a plugin that lists `forge` and `forge:status`
 * in `inject` reads it as `ctx.forge.status`. Watchers of one change request share a single polling loop, which reads
 * its snapshot while a snapshot watcher remains and its brief otherwise. Each forge has at most one snapshot fetch and
 * one brief fetch in flight; each batches every due change request of that forge at its level, and those past the
 * midpoint of the wait after a status, so change requests that became due at different times come to share one fetch. A
 * fetch calls a provider that names a batch size once per that many change requests of a host, and settles the results
 * of each call when it returns.
 */
export class ForgeStatusService extends Service {
  /**
   * @param ctx - context of the forge plugin, which owns this service.
   * @param core - state and provider calls shared with the other forge services.
   */
  constructor(ctx: Context, private readonly core: ForgeCore) {
    super(ctx, 'forge:status')
  }

  /**
   * Watch the snapshot of one change request as an effect on the calling fiber. Its first snapshot watcher polls it at
   * once, and a later one does when `options.maxAgeMs` is given and the latest result is older. Listeners receive every
   * later snapshot poll result, and `latest` returns the current one. While a snapshot watcher remains, polls read the
   * snapshot; polling stops when the last watcher of the snapshot and the brief leaves. Listeners must not throw; a
   * thrown error is logged and skipped.
   * @param ref - change request to poll.
   * @param listener - receives each snapshot poll result.
   * @param options - when the watcher needs a status newer than the latest one.
   * @returns the disposer that stops this watch.
   */
  watch(ref: ChangeRequestRef, listener: ChangeRequestListener, options: ChangeRequestWatchOptions = {}): () => void {
    const dispose = this.ctx.effect(() => {
      const now = Date.now()
      const watch = this.core.open(ref, { dueAt: now, joinAt: undefined, polledAt: undefined, unknownMergeability: false })
      const { latest } = watch
      const outdated = latest === undefined ? watch.listeners.size === 0
        : options.maxAgeMs !== undefined && now - latest.fetchedAt > options.maxAgeMs
      watch.listeners.add(listener)
      // A snapshot poll in flight answers a watcher that joins it.
      if (outdated && watch.reading !== 'snapshot') watch.dueAt = now
      this.core.schedule()
      return () => {
        watch.listeners.delete(listener)
        this.core.close(watch)
      }
    }, 'forge.watch()')
    return () => void dispose()
  }

  /**
   * Watch the brief of one change request as an effect on the calling fiber. Listeners receive the brief of every
   * later poll result: of a brief read while only brief watchers remain, and of a snapshot read otherwise. The first
   * watcher of a change request polls it at once, or as `known` times it. Polling stops when the last watcher of the
   * snapshot and the brief leaves. Listeners must not throw; a thrown error is logged and skipped.
   * @param ref - change request to poll.
   * @param listener - receives the brief of each poll result.
   * @param known - the state the caller last saw, which times the first poll of a change request without a watcher.
   * @returns the disposer that stops this watch.
   */
  watchBrief(ref: ChangeRequestRef, listener: ChangeRequestBriefListener, known?: ChangeRequestKnownState): () => void {
    const dispose = this.ctx.effect(() => {
      let timing: WatchTiming = { dueAt: Date.now(), joinAt: undefined, polledAt: undefined, unknownMergeability: false }
      if (known !== undefined) {
        timing = {
          ...waitOf(known.fetchedAt, nextPollDelay(known, this.core.config, false)),
          polledAt: known.fetchedAt,
          unknownMergeability: known.mergeability === 'unknown',
        }
      }
      const watch = this.core.open(ref, timing)
      watch.briefListeners.add(listener)
      this.core.schedule()
      return () => {
        watch.briefListeners.delete(listener)
        this.core.close(watch)
      }
    }, 'forge.watchBrief()')
    return () => void dispose()
  }

  /**
   * Read the latest snapshot poll result of a watched change request.
   * @param ref - change request to read.
   * @returns the latest result, or undefined before the first snapshot poll settled or without a watch.
   */
  latest(ref: ChangeRequestRef): ChangeRequestUpdate | undefined {
    return this.core.watches.get(changeRequestKey(ref))?.latest
  }

  /**
   * Poll a watched change request at once, including after a terminal state.
   * A fetch already in flight is followed immediately by another fetch; an
   * unwatched change request is unchanged. With `options.maxAgeMs`, the caller
   * needs a status no older than that many milliseconds: a change request
   * whose latest poll at either level, in flight or settled, started within
   * them is left alone, and so is a merged one, whose status is final.
   * @param ref - change request to poll.
   * @param options - when the caller needs a status newer than the latest one.
   */
  refresh(ref: ChangeRequestRef, options: ChangeRequestWatchOptions = {}): void {
    this.core.refresh(ref, options)
  }

  /**
   * Announce that a watched change request is about to change, as after a push to its head branch. It is polled at
   * once and then every `activeIntervalMs`, until a status reports running checks or a closed or merged change
   * request, and for at most `idleIntervalMs`; after that the regular cadence applies. A fetch already in flight is
   * followed immediately by another fetch; an unwatched change request is unchanged.
   * @param ref - change request the caller expects to change.
   */
  expectChange(ref: ChangeRequestRef): void {
    const watch = this.core.watches.get(changeRequestKey(ref))
    if (watch === undefined) return
    const now = Date.now()
    watch.expectingUntil = now + this.core.config.idleIntervalMs
    watch.dueAt = now
    this.core.schedule()
  }

  /**
   * Read complete check details independently of periodic polling.
   * @param ref - change request served by a registered provider.
   * @param signal - cancellation of the detail view.
   * @returns a complete snapshot or the provider's failure; unsupported providers return unavailable.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge; also on
   * cancellation, provider disposal, or expiry of this read's own `fetchTimeoutMs` deadline.
   */
  async fetchChecks(ref: ChangeRequestRef, signal: AbortSignal): Promise<ChangeRequestSnapshot | ForgeFailure> {
    using timeout = deadline(signal, this.core.config.fetchTimeoutMs, 'FORGE_FETCH_TIMEOUT')
    return await this.core.invoke(this.core.registration(ref.repository.forge), timeout.signal,
      (provider, operation) => provider.status.fetchChecks?.(ref, operation)
        ?? Promise.resolve({ code: 'unavailable', message: 'This provider does not support complete check reads' } as const))
  }
}
