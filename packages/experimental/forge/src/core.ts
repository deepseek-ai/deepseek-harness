/** Providers, watches, and the polling loop shared by the forge registry and its domain services. */

import type { Context } from '@deepseek-ai/cordis'
import { deadline } from '@deepseek-ai/dsh-timeout'
import { ForgeError } from './errors.ts'
import { changeRequestKey } from './keys.ts'
import { backoffDelay, nextPollDelay } from './schedule.ts'
import type {
  ChangeRequestBrief, ChangeRequestBriefListener, ChangeRequestBriefUpdate, ChangeRequestKey, ChangeRequestListener, ChangeRequestRef,
  ChangeRequestSnapshot, ChangeRequestUpdate, ChangeRequestWatchOptions, Config, ForgeActionFailure, ForgeFailure, ForgeProvider,
  ForgeReviewChange,
} from './types.ts'

/** What a poll reads: the brief of a change request, or the snapshot that holds it. */
export type StatusLevel = 'brief' | 'snapshot'

/** The results of one provider read, by what the provider returned. */
type Reading =
  | { readonly kind: 'snapshot'; readonly results: ReadonlyMap<ChangeRequestKey, ChangeRequestSnapshot | ForgeFailure> }
  | { readonly kind: 'brief'; readonly results: ReadonlyMap<ChangeRequestKey, ChangeRequestBrief | ForgeFailure> }

/** The settled result of one poll of a watch; a failure names the level the poll read at. */
export type Outcome =
  | { readonly snapshot: ChangeRequestSnapshot }
  | { readonly brief: ChangeRequestBrief }
  | { readonly failure: ForgeFailure; readonly level: StatusLevel }

/** One registered provider, the cancellation of its registration, and its calls in flight. */
export interface Registration {
  readonly provider: ForgeProvider
  readonly lifetime: AbortController
  readonly pending: Set<Promise<void>>
}

/** Polling state of one watched change request. */
export interface Watch {
  readonly key: ChangeRequestKey
  readonly ref: ChangeRequestRef
  /** Watchers of the snapshot; polls read the snapshot while there is one, and the brief otherwise. */
  readonly listeners: Set<ChangeRequestListener>
  /** Watchers of the brief, which every poll result reaches. */
  readonly briefListeners: Set<ChangeRequestBriefListener>
  /** Result of the latest snapshot poll; it stays while only brief watchers remain. */
  latest: ChangeRequestUpdate | undefined
  /** Epoch milliseconds of the next poll; undefined while in flight or after a terminal state. */
  dueAt: number | undefined
  /**
   * Epoch milliseconds from which a poll of the same lane also reads this change request: the midpoint of the wait
   * after a status. Undefined after a failure, whose backoff the change request waits out in full.
   */
  joinAt: number | undefined
  /** Level of the poll in flight, when there is one. */
  reading: StatusLevel | undefined
  /** Epoch milliseconds when the latest poll at either level started, or when the state a brief watcher knew was read. */
  polledAt: number | undefined
  /** Whether the latest status reported an unknown mergeability. */
  unknownMergeability: boolean
  /** Epoch milliseconds until which an announced change keeps polls at the active interval; undefined without one. */
  expectingUntil: number | undefined
  failures: number
  /** Head commit whose `stale` diff or review read last polled at once, so further stale reads at it wait for the regular poll. */
  staleHead: string | undefined
}

/**
 * Providers, watches, and the polling loop behind the forge services. The registry and every domain service of one
 * forge plugin share one instance; it is not a Cordis service, so its methods always run on the instance itself.
 */
export class ForgeCore {
  /** Registrations by forge family. */
  readonly providers = new Map<string, Registration>()
  /** Watches by change request. */
  readonly watches = new Map<ChangeRequestKey, Watch>()
  /** Lanes with a fetch in flight, as {@link laneOf} names them. */
  private readonly fetching = new Set<string>()
  private readonly pending = new Set<Promise<void>>()
  private readonly lifetime = new AbortController()
  private timer: ReturnType<typeof setTimeout> | undefined
  /** Poll what is due; a field, so the timer calls it on this instance. */
  private readonly tick = (): void => {
    this.timer = undefined
    this.poll()
  }

  /**
   * @param ctx - context of the forge plugin, on which polls announce and log.
   * @param config - validated poll cadence and fetch deadline.
   */
  constructor(private readonly ctx: Context, readonly config: Required<Config>) {}

  /**
   * End the service's lifetime: cancel every call in flight, stop the timer, and wait for the calls to settle.
   * @param reason - abort reason the calls in flight reject with.
   */
  async stop(reason: Error): Promise<void> {
    this.lifetime.abort(reason)
    clearTimeout(this.timer)
    this.timer = undefined
    await Promise.allSettled(this.pending)
  }

  /**
   * Poll a watched change request at once, as `ctx.forge.status.refresh` documents.
   * @param ref - change request to poll.
   * @param options - when the caller needs a status newer than the latest one.
   */
  refresh(ref: ChangeRequestRef, options: ChangeRequestWatchOptions = {}): void {
    const watch = this.watches.get(changeRequestKey(ref))
    if (watch === undefined) return
    const now = Date.now()
    if (options.maxAgeMs !== undefined) {
      // Only a merged change request has no poll scheduled while none is in flight.
      if (watch.dueAt === undefined && watch.reading === undefined) return
      if (watch.polledAt !== undefined && now - watch.polledAt <= options.maxAgeMs) return
    }
    watch.dueAt = now
    this.schedule()
  }

  /**
   * The watch of a change request, created with `timing` when it has none.
   * @param ref - change request to watch.
   * @param timing - first poll and known state of a new watch.
   * @returns the existing or new watch.
   */
  open(ref: ChangeRequestRef, timing: WatchTiming): Watch {
    const key = changeRequestKey(ref)
    let watch = this.watches.get(key)
    if (watch === undefined) {
      watch = {
        key, ref, listeners: new Set(), briefListeners: new Set(), latest: undefined, reading: undefined, failures: 0, staleHead: undefined,
        expectingUntil: undefined, ...timing,
      }
      this.watches.set(key, watch)
    }
    return watch
  }

  /**
   * Stop polling a change request once its last watcher left.
   * @param watch - watch a listener was removed from.
   */
  close(watch: Watch): void {
    if (watch.listeners.size > 0 || watch.briefListeners.size > 0) return
    this.watches.delete(watch.key)
    this.schedule()
  }

  /**
   * Poll a watched change request at once after the first `stale` read or write at `headSha`; later ones wait for the
   * regular poll.
   * @param ref - change request the read or write named.
   * @param headSha - head commit the read or write named.
   * @param code - failure code of the read or write; every code but `stale` is ignored.
   */
  staleRead(ref: ChangeRequestRef, headSha: string, code: ForgeFailure['code']): void {
    const watch = this.watches.get(changeRequestKey(ref))
    if (code !== 'stale' || watch === undefined || watch.staleHead === headSha) return
    watch.staleHead = headSha
    this.refresh(ref)
  }

  /**
   * Run one optional provider action, then poll the change request at once when it is watched and the provider has the
   * action.
   * @param ref - change request served by a registered provider.
   * @param signal - cancellation of the action.
   * @param pick - the provider's action, or undefined when it lacks the capability.
   * @param missing - what a provider without the action does not do, for its failure.
   * @param run - calls the action.
   * @returns the action's failure, or undefined once the host accepted it.
   */
  async act<A>(
    ref: ChangeRequestRef,
    signal: AbortSignal,
    pick: (provider: ForgeProvider) => A | undefined,
    missing: string,
    run: (action: A, signal: AbortSignal) => Promise<ForgeActionFailure | undefined>,
  ): Promise<ForgeActionFailure | undefined> {
    // Null stands for a provider without the action, which the host was never asked about.
    const failure = await this.invoke(this.registration(ref.repository.forge), signal, (provider, operation) => {
      const action = pick(provider)
      return action === undefined ? Promise.resolve(null) : run(action, operation)
    })
    if (failure === null) return { code: 'failed', message: `This provider ${missing}` }
    this.refresh(ref)
    return failure
  }

  /**
   * The provider of one forge family.
   * @param forge - forge family name.
   * @returns the registered provider.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the family.
   */
  provider(forge: string): ForgeProvider {
    return this.registration(forge).provider
  }

  /**
   * Announce `forge/providers-changed`.
   * @param ctx - context the dispatch and its failure log run on.
   * @param forge - family whose provider changed.
   */
  providersChanged(ctx: Context, forge: string): void {
    this.announce(ctx, 'provider change', () => ctx.parallel('forge/providers-changed', forge))
  }

  /**
   * Announce `forge/review-changed`.
   * @param ctx - context the dispatch and its failure log run on.
   * @param ref - change request the change went to.
   * @param change - what changed and the head commit it was made against.
   */
  reviewChanged(ctx: Context, ref: ChangeRequestRef, change: ForgeReviewChange): void {
    this.announce(ctx, 'review change', () => ctx.parallel('forge/review-changed', ref, change))
  }

  /**
   * Start one parallel dispatch unless the service stopped, keeping it among the work disposal waits for and logging
   * listener failures.
   */
  private announce(ctx: Context, what: string, dispatch: () => Promise<void>): void {
    if (this.lifetime.signal.aborted) return
    const task = dispatch().catch((error: unknown) => {
      ctx.logger.warn(`forge: ${what} listener failed: ${String(error)}`)
    })
    this.pending.add(task)
    void task.then(() => this.pending.delete(task))
  }

  /**
   * The registration of one forge family.
   * @param forge - forge family name.
   * @returns the family's registration.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the family.
   */
  registration(forge: string): Registration {
    const registration = this.providers.get(forge)
    if (registration === undefined) throw new ForgeError(`forge: ${this.missing(forge).message}`, 'FORGE_PROVIDER_UNAVAILABLE')
    return registration
  }

  /**
   * Run one provider call within the lifetimes of the caller, the service, and the registration, keeping it among the
   * calls that disposal and unregistering wait for.
   * @param registration - registration whose provider is called.
   * @param signal - cancellation of the caller.
   * @param action - the provider call, given the combined cancellation signal.
   * @returns the action's result.
   * @throws with the abort reason when the caller, the service, or the registration ended before or during the call.
   */
  async invoke<T>(
    registration: Registration,
    signal: AbortSignal,
    action: (provider: ForgeProvider, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const operation = AbortSignal.any([signal, this.lifetime.signal, registration.lifetime.signal])
    operation.throwIfAborted()
    const completion = Promise.withResolvers<void>()
    registration.pending.add(completion.promise)
    this.pending.add(completion.promise)
    try {
      const result = await action(registration.provider, operation)
      operation.throwIfAborted()
      return result
    } finally {
      registration.pending.delete(completion.promise)
      this.pending.delete(completion.promise)
      completion.resolve()
    }
  }

  /**
   * The failure of a forge family without a provider.
   * @param forge - forge family name.
   * @returns an `unavailable` failure naming the family.
   */
  missing(forge: string): ForgeFailure {
    return { code: 'unavailable', message: `no provider is registered for "${forge}"` }
  }

  /** Arm the timer for the earliest due watch whose lane has no fetch in flight. */
  schedule(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.lifetime.signal.aborted) return
    let next: number | undefined
    for (const watch of this.watches.values()) {
      if (watch.dueAt === undefined || this.fetching.has(laneOf(watch.ref.repository.forge, levelOf(watch)))) continue
      next = next === undefined ? watch.dueAt : Math.min(next, watch.dueAt)
    }
    if (next === undefined) return
    this.timer = setTimeout(this.tick, Math.max(0, next - Date.now()))
  }

  private poll(): void {
    const now = Date.now()
    const lanes = new Map<string, { readonly forge: string; readonly level: StatusLevel; readonly batch: Watch[]; due: boolean }>()
    for (const watch of this.watches.values()) {
      const forge = watch.ref.repository.forge
      const level = levelOf(watch)
      const lane = laneOf(forge, level)
      if (watch.dueAt === undefined || this.fetching.has(lane)) continue
      const due = watch.dueAt <= now
      if (!due && (watch.joinAt === undefined || watch.joinAt > now)) continue
      let entry = lanes.get(lane)
      if (entry === undefined) lanes.set(lane, entry = { forge, level, batch: [], due: false })
      entry.batch.push(watch)
      entry.due ||= due
    }
    for (const { forge, level, batch, due } of lanes.values()) {
      // Watches past the midpoint of their wait ride along with a due one; alone they wait.
      if (!due) continue
      const task = this.fetch(forge, level, batch)
      this.pending.add(task)
      void task.then(() => this.pending.delete(task))
    }
    this.schedule()
  }

  /**
   * Fetch one forge's batch at one level, as briefs when the level is `brief` and the provider reads them. The batch
   * is read in the parts {@link partsOf} names, one provider call after another; each call has its own
   * `fetchTimeoutMs` deadline, and its watches are settled before the next call starts, so a call that fails or
   * outlives its deadline fails only its own change requests. Never rejects.
   */
  private async fetch(forge: string, level: StatusLevel, batch: readonly Watch[]): Promise<void> {
    const lane = laneOf(forge, level)
    this.fetching.add(lane)
    for (const watch of batch) {
      watch.dueAt = undefined
      watch.reading = level
    }
    const registration = this.providers.get(forge)
    try {
      for (const part of partsOf(batch, registration?.provider, level)) {
        const reading = this.claim(part, level)
        if (reading.length === 0) continue
        const read = await this.read(forge, registration, level, reading)
        // The results of a withdrawn registration are discarded; its withdrawal settled the watches.
        if (this.lifetime.signal.aborted || registration !== this.providers.get(forge)) return
        for (const watch of reading) {
          // A watch whose level changed during this call may be in a call of the other lane by now.
          if (watch.reading === level) watch.reading = undefined
          if (this.watches.get(watch.key) !== watch) continue
          this.settle(this.ctx, watch, 'code' in read ? { failure: read, level } : outcomeOf(watch.key, level, read), watch.dueAt)
        }
      }
    } finally {
      this.fetching.delete(lane)
      for (const watch of batch) if (watch.reading === level) watch.reading = undefined
      this.schedule()
    }
  }

  /**
   * Take the watches of one part that its provider call reads: those still watched that no fetch of the other level
   * has read since the fetch started. A watch whose watchers changed its level while it waited is made due for the
   * fetch of that level instead.
   */
  private claim(part: readonly Watch[], level: StatusLevel): Watch[] {
    const startedAt = Date.now()
    const reading: Watch[] = []
    let moved = false
    for (const watch of part) {
      if (this.watches.get(watch.key) !== watch || watch.reading !== level) continue
      if (levelOf(watch) !== level) {
        watch.reading = undefined
        watch.dueAt ??= startedAt
        moved = true
        continue
      }
      // This call answers a refresh that was asked for while the watch waited for it.
      watch.dueAt = undefined
      watch.polledAt = startedAt
      reading.push(watch)
    }
    if (moved) this.schedule()
    return reading
  }

  /** Read one part of a batch within its own `fetchTimeoutMs` deadline; a call that rejects or outlives it is the part's failure. */
  private async read(
    forge: string, registration: Registration | undefined, level: StatusLevel, part: readonly Watch[],
  ): Promise<Reading | ForgeFailure> {
    if (registration === undefined) return this.missing(forge)
    try {
      using timeout = deadline(this.lifetime.signal, this.config.fetchTimeoutMs, 'FORGE_FETCH_TIMEOUT')
      const refs = part.map(watch => watch.ref)
      return await this.invoke(registration, timeout.signal, async (provider, operation): Promise<Reading> =>
        level === 'brief' && provider.status.briefs !== undefined
          ? { kind: 'brief', results: await provider.status.briefs.fetchBriefs(refs, operation) }
          : { kind: 'snapshot', results: await provider.status.fetch(refs, operation) })
    } catch (error) {
      return { code: 'unavailable', message: error instanceof Error ? error.message : String(error) }
    }
  }

  /**
   * Record one poll result of a watch, time its next poll, and deliver the result: a snapshot or a snapshot-level
   * failure to both kinds of watchers, a brief or a brief-level failure to brief watchers only.
   * @param ctx - context a listener failure is logged on.
   * @param watch - watch the result belongs to.
   * @param outcome - result of the poll.
   * @param refreshAt - epoch milliseconds of a refresh asked for after the poll started, or undefined without one.
   */
  settle(ctx: Context, watch: Watch, outcome: Outcome, refreshAt: number | undefined): void {
    const fetchedAt = Date.now()
    const { key } = watch
    let update: ChangeRequestUpdate | undefined
    let brief: ChangeRequestBriefUpdate
    let wait: Pick<Watch, 'dueAt' | 'joinAt'>
    if ('failure' in outcome) {
      watch.failures++
      brief = { key, fetchedAt, failure: outcome.failure }
      if (outcome.level === 'snapshot') update = brief
      wait = { dueAt: fetchedAt + backoffDelay(watch.failures, this.config), joinAt: undefined }
    } else {
      watch.failures = 0
      if ('snapshot' in outcome) update = { key, fetchedAt, snapshot: outcome.snapshot }
      const state = 'snapshot' in outcome ? outcome.snapshot : outcome.brief
      brief = { key, fetchedAt, brief: state }
      let delay = nextPollDelay(state, this.config, watch.unknownMergeability)
      if (watch.expectingUntil !== undefined) {
        // Running checks are the announced change, and nothing follows a closed or merged change request.
        if (state.state !== 'open' || state.checksRollup === 'pending' || fetchedAt >= watch.expectingUntil) watch.expectingUntil = undefined
        else delay = this.config.activeIntervalMs
      }
      wait = waitOf(fetchedAt, delay)
      watch.unknownMergeability = state.mergeability === 'unknown'
    }
    if (update !== undefined) watch.latest = update
    // A refresh requested after this fetch started needs a subsequent fetch, even for a terminal result.
    watch.dueAt = refreshAt ?? wait.dueAt
    watch.joinAt = refreshAt === undefined ? wait.joinAt : undefined
    if (update !== undefined) this.deliver(ctx, watch.listeners, update)
    this.deliver(ctx, watch.briefListeners, brief)
  }

  private deliver<U>(ctx: Context, listeners: ReadonlySet<(update: U) => void>, update: U): void {
    for (const listener of [...listeners]) {
      try {
        listener(update)
      } catch (error) {
        ctx.logger.warn(`forge: change request listener failed: ${String(error)}`)
      }
    }
  }
}

/** What a new watch starts with: when it polls first, and what its watcher already knows. */
export type WatchTiming = Pick<Watch, 'dueAt' | 'joinAt' | 'polledAt' | 'unknownMergeability'>

/**
 * Time the poll after a status.
 * @param settledAt - epoch milliseconds when the status was read.
 * @param delay - the wait {@link nextPollDelay} chose, or undefined after a terminal state.
 * @returns when the change request is due, and the midpoint of the wait, from which a poll of its lane reads it too.
 */
export function waitOf(settledAt: number, delay: number | undefined): Pick<Watch, 'dueAt' | 'joinAt'> {
  return delay === undefined ? { dueAt: undefined, joinAt: undefined } : { dueAt: settledAt + delay, joinAt: settledAt + delay / 2 }
}

/**
 * Split the batch of one fetch into the parts that one provider call reads each.
 * @param batch - watches of one forge that are read at `level`.
 * @param provider - the forge's provider, or undefined without one.
 * @param level - what the fetch reads.
 * @returns the whole batch as one part, unless the provider names a batch size for the method that reads `level`:
 * then the watches of each host, compared without case, in parts of at most that size.
 */
function partsOf(batch: readonly Watch[], provider: ForgeProvider | undefined, level: StatusLevel): readonly (readonly Watch[])[] {
  const briefs = provider?.status.briefs
  const size = level === 'brief' && briefs !== undefined ? briefs.briefBatchSize : provider?.status.snapshotBatchSize
  if (size === undefined) return [batch]
  const parts: Watch[][] = []
  for (const hosted of Map.groupBy(batch, watch => watch.ref.repository.host.toLowerCase()).values()) {
    for (let start = 0; start < hosted.length; start += size) parts.push(hosted.slice(start, start + size))
  }
  return parts
}

/**
 * The level polls of a watch read at.
 * @param watch - watched change request.
 * @returns `snapshot` while a snapshot watcher remains, else `brief`.
 */
export function levelOf(watch: Watch): StatusLevel {
  return watch.listeners.size > 0 ? 'snapshot' : 'brief'
}

/** Name the fetch lane of one forge at one level; a level holds no colon, so no two lanes share a name. */
function laneOf(forge: string, level: StatusLevel): string {
  return `${level}:${forge}`
}

/** The outcome of one provider read for one of its change requests, read at `level`. */
function outcomeOf(key: ChangeRequestKey, level: StatusLevel, reading: Reading): Outcome {
  const missing: Outcome = { failure: { code: 'unavailable', message: `provider returned no result for ${key}` }, level }
  if (reading.kind === 'snapshot') {
    const result = reading.results.get(key)
    if (result === undefined) return missing
    return 'code' in result ? { failure: result, level } : { snapshot: result }
  }
  const result = reading.results.get(key)
  if (result === undefined) return missing
  return 'code' in result ? { failure: result, level } : { brief: result }
}
