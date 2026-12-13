/** Registry of code-host providers with provider-neutral change requests and shared status polling. */

import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { ForgeActionService } from './actions.ts'
import { ForgeCodeService } from './code.ts'
import { ForgeCore, levelOf } from './core.ts'
import type { Registration } from './core.ts'
import { ForgeDiscussionService } from './discussion.ts'
import { ForgeReviewService } from './review.ts'
import { ForgeStatusService } from './status.ts'
import { ForgeViewerService } from './viewer.ts'
import type {
  ChangeRequestRef, Config, ForgeDescription, ForgeFailure, ForgeProvider, ForgeReadiness, ForgeRegistrationHandle, ForgeRepository,
  ForgeReviewChange,
} from './types.ts'

export { ForgeActionService } from './actions.ts'
export { ForgeCodeService } from './code.ts'
export { ForgeDiscussionService } from './discussion.ts'
export { FORGE_ERROR_CODES, ForgeError } from './errors.ts'
export type { ForgeErrorCode } from './errors.ts'
export { changeRequestKey } from './keys.ts'
export { ForgeReviewService } from './review.ts'
export { ForgeStatusService } from './status.ts'
export type * from './types.ts'
export { ForgeViewerService } from './viewer.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    forge: ForgeServices
    'forge.status': ForgeStatusService
    'forge.actions': ForgeActionService
    'forge.code': ForgeCodeService
    'forge.review': ForgeReviewService
    'forge.discussion': ForgeDiscussionService
    'forge.viewer': ForgeViewerService
  }
  interface Events {
    /**
     * Announces a provider registration, replacement, or withdrawal after the registry changes.
     * Listener failures are logged without preventing other listeners from running.
     * @param forge - family whose provider changed.
     * @mode parallel
     */
    'forge/providers-changed'(forge: string): void | Promise<void>
    /**
     * Announces a review change the host accepted through this service: a thread or pending-review write, a submitted
     * review, or a viewed mark. Changes whose outcome is unknown, refused, stale, or unsupported are not announced.
     * Listener failures are logged without preventing other listeners from running.
     * @param ref - change request the change went to.
     * @param change - what changed and the head commit it was made against.
     * @mode parallel
     */
    'forge/review-changed'(ref: ChangeRequestRef, change: ForgeReviewChange): void | Promise<void>
  }
}

/**
 * Type of `ctx.forge`: the {@link ForgeService} registry plus the domain services the forge plugin provides beneath
 * it. A plugin injects `forge` and each domain service it reads, such as `forge.status`.
 */
export interface ForgeServices extends ForgeService {
  /** Status polling of watched change requests. */
  readonly status: ForgeStatusService
  /** Changes to a change request itself. */
  readonly actions: ForgeActionService
  /** Reads of a change request's code. */
  readonly code: ForgeCodeService
  /** Review threads, submitted reviews, and viewed marks. */
  readonly review: ForgeReviewService
  /** Description, activity, and conversation comments. */
  readonly discussion: ForgeDiscussionService
  /** Lists of the signed-in user's change requests. */
  readonly viewer: ForgeViewerService
}

/**
 * Registry of forge providers, with the mapping between URLs and change requests and the probes of a host. One
 * provider serves one forge family on the hosts it lists. The operations on a change request are on the domain
 * services {@link ForgeServices} names.
 */
export class ForgeService extends Service {
  static Config: z<Config> = z.object({
    activeIntervalMs: z.number().default(15_000),
    idleIntervalMs: z.number().default(60_000),
    maxBackoffMs: z.number().default(600_000),
    fetchTimeoutMs: z.number().default(30_000),
  })

  private readonly core: ForgeCore

  /**
   * @param ctx - context of the forge plugin, which also owns the domain services this constructor provides.
   * @param config - poll cadence and fetch deadline.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'forge')
    const resolved = config as Required<Config>
    for (const key of ['activeIntervalMs', 'idleIntervalMs', 'maxBackoffMs', 'fetchTimeoutMs'] as const) {
      const value = resolved[key]
      if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_TIMER_DELAY_MS) {
        throw new Error(`forge: ${key} must be a positive integer no greater than ${MAX_TIMER_DELAY_MS}`)
      }
    }
    if (resolved.maxBackoffMs < resolved.activeIntervalMs) {
      throw new Error('forge: maxBackoffMs must be greater than or equal to activeIntervalMs')
    }
    this.core = new ForgeCore(ctx, resolved)
    ctx.effect(() => async () => {
      await this.core.stop(new Error('forge service disposed'))
    }, 'forge: stop polling')
    new ForgeStatusService(ctx, this.core)
    new ForgeActionService(ctx, this.core)
    new ForgeCodeService(ctx, this.core)
    new ForgeReviewService(ctx, this.core)
    new ForgeDiscussionService(ctx, this.core)
    new ForgeViewerService(ctx, this.core)
  }

  /**
   * Register the provider of one forge family as an effect on the calling
   * fiber. Watches of that forge receive an `unavailable` failure when the
   * registration ends. Unregistering cancels and awaits its in-flight calls;
   * results from the withdrawn registration are discarded.
   * @param provider - provider to serve `provider.forge` on `provider.hosts`.
   * @returns the disposer that unregisters the provider and waits for its calls to finish, carrying
   *   {@link ForgeRegistrationHandle.replace}.
   * @throws when another provider already serves the same forge or one of the same hosts, compared without case, and
   * when the provider names a batch size that is not a positive safe integer.
   */
  register(provider: ForgeProvider): ForgeRegistrationHandle {
    const { forge } = provider
    // The registration this handle holds; `replace` swaps it and the disposer clears it.
    let held: Registration | undefined
    // Calls of replaced providers still in flight, which the disposer waits for.
    const retired = new Set<Promise<void>>()
    const dispose = this.ctx.effect(() => {
      if (this.core.providers.has(forge)) throw new Error(`forge: a provider for "${forge}" is already registered`)
      held = this.admit(provider)
      return async () => {
        const registration = held as Registration
        held = undefined
        this.core.providers.delete(forge)
        registration.lifetime.abort(new Error(`forge: provider "${forge}" was unregistered`))
        for (const watch of [...this.core.watches.values()]) {
          if (watch.ref.repository.forge !== forge) continue
          this.core.settle(this.ctx, watch, { failure: this.core.missing(forge), level: levelOf(watch) }, undefined)
        }
        this.core.providersChanged(this.ctx, forge)
        this.core.schedule()
        await Promise.allSettled([...registration.pending, ...retired])
      }
    }, `forge.register(${forge})`)
    const handle = (async () => { await dispose() }) as ForgeRegistrationHandle
    handle.replace = (next) => {
      if (held === undefined) throw new Error(`forge: the withdrawn registration of "${forge}" cannot replace its provider`)
      if (next.forge !== forge) throw new Error(`forge: the registration of "${forge}" cannot serve "${next.forge}"`)
      const previous = held
      held = this.admit(next)
      previous.lifetime.abort(new Error(`forge: provider "${forge}" was replaced`))
      for (const call of previous.pending) {
        retired.add(call)
        void call.then(() => retired.delete(call))
      }
    }
    return handle
  }

  /**
   * Make `provider` the provider of its forge family, in place of the family's current one when there is one: its
   * watches poll at once and `forge/providers-changed` announces the change.
   * @throws when the provider names a batch size that is not a positive safe integer, or another family's provider
   * serves one of `provider.hosts`, compared without case; the registry is unchanged.
   */
  private admit(provider: ForgeProvider): Registration {
    const sizes = { snapshotBatchSize: provider.status.snapshotBatchSize, briefBatchSize: provider.status.briefs?.briefBatchSize }
    for (const key of ['snapshotBatchSize', 'briefBatchSize'] as const) {
      const size = sizes[key]
      if (size !== undefined && (!Number.isSafeInteger(size) || size <= 0)) {
        throw new Error(`forge: ${key} of the "${provider.forge}" provider must be a positive safe integer`)
      }
    }
    for (const { provider: other } of this.core.providers.values()) {
      if (other.forge === provider.forge) continue
      const taken = new Set(other.hosts.map(host => host.toLowerCase()))
      const host = provider.hosts.find(candidate => taken.has(candidate.toLowerCase()))
      if (host !== undefined) throw new Error(`forge: host "${host}" is already served by the "${other.forge}" provider`)
    }
    const registration: Registration = { provider, lifetime: new AbortController(), pending: new Set() }
    this.core.providers.set(provider.forge, registration)
    for (const watch of this.core.watches.values()) {
      if (watch.ref.repository.forge === provider.forge) watch.dueAt = Date.now()
    }
    this.core.providersChanged(this.ctx, provider.forge)
    this.core.schedule()
    return registration
  }

  /**
   * Name a forge family and its change requests for readers.
   * @param forge - forge family name, such as `github`.
   * @returns the registered provider's description, or undefined when no provider serves the family.
   */
  describe(forge: string): ForgeDescription | undefined {
    const provider = this.core.providers.get(forge)?.provider
    return provider === undefined ? undefined : { forge, label: provider.label, changeRequestNoun: provider.changeRequestNoun }
  }

  /**
   * Map a Git remote URL to a repository through the provider that serves its host.
   * @param url - fetch or push URL as Git reports it.
   * @returns the repository, or undefined when no provider serves the URL.
   */
  repositoryFromRemote(url: string): ForgeRepository | undefined {
    for (const { provider } of this.core.providers.values()) {
      const repository = provider.repositoryFromRemote(url)
      if (repository !== undefined) return repository
    }
    return undefined
  }

  /**
   * Map a change request web URL through the provider that serves its host.
   * @param url - web URL of a pull or merge request.
   * @returns the change request, or undefined when no provider serves the URL.
   */
  changeRequestFromUrl(url: string): ChangeRequestRef | undefined {
    for (const { provider } of this.core.providers.values()) {
      const ref = provider.changeRequestFromUrl(url)
      if (ref !== undefined) return ref
    }
    return undefined
  }

  /**
   * Build the canonical web URL of a change request.
   * @param ref - change request served by a registered provider.
   * @returns the provider's canonical URL.
   * @throws when no provider serves the change request's forge.
   */
  changeRequestUrl(ref: ChangeRequestRef): string {
    return this.core.provider(ref.repository.forge).changeRequestUrl(ref)
  }

  /**
   * Find open change requests whose head is `branch`, excluding the default branch and forks.
   * @param repository - repository served by a registered provider.
   * @param branch - head branch name on the host.
   * @param signal - cancellation for the lookup.
   * @returns matching change requests, newest first as the provider reports them, or the provider's failure.
   * @throws when no provider serves the repository's forge.
   */
  async findByHead(repository: ForgeRepository, branch: string, signal: AbortSignal): Promise<readonly ChangeRequestRef[] | ForgeFailure> {
    return await this.core.invoke(this.core.registration(repository.forge), signal,
      (provider, operation) => provider.findByHead(repository, branch, operation))
  }

  /**
   * Report whether a provider can reach one host with current credentials. A provider replaced while it is probed gives
   * no answer; its successor is probed instead.
   * @param repository - forge family of a registered provider and the host to probe; a repository names both.
   * @param signal - cancellation for the probe.
   * @returns the provider's readiness for the host.
   * @throws when no provider serves the forge.
   */
  async readiness(repository: Pick<ForgeRepository, 'forge' | 'host'>, signal: AbortSignal): Promise<ForgeReadiness> {
    for (;;) {
      const registration = this.core.registration(repository.forge)
      try {
        return await this.core.invoke(registration, signal, (provider, operation) => provider.readiness(repository.host, operation))
      } catch (error) {
        const successor = this.core.providers.get(repository.forge)
        if (successor === undefined || successor === registration || signal.aborted) throw error
      }
    }
  }
}

export default ForgeService
