/** Lists of the signed-in user's change requests: the `forge.viewer` service. */

import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { ForgeCore } from './core.ts'
import type {
  ForgeFailure, ForgeProvider, ForgeViewerFilter, ForgeViewerList, ForgeViewerQuery, ForgeViewerSource,
} from './types.ts'

/**
 * Lists of the signed-in user's change requests across repositories, provided as `forge.viewer` and read as
 * `ctx.forge.viewer`.
 */
export class ForgeViewerService extends Service {
  /**
   * @param ctx - context of the forge plugin, which owns this service.
   * @param core - state and provider calls shared with the other forge services.
   */
  constructor(ctx: Context, private readonly core: ForgeCore) {
    super(ctx, 'forge.viewer')
  }

  /**
   * List the viewer lists every registered provider offers; `forge/providers-changed` announces a change.
   * @returns one source per provider that declares viewer lists and reads them, in registration order.
   */
  viewerSources(): ForgeViewerSource[] {
    const sources: ForgeViewerSource[] = []
    for (const { provider } of this.core.providers.values()) {
      const { viewer } = provider
      if (viewer !== undefined && provider.listForViewer !== undefined && provider.countForViewer !== undefined) {
        sources.push({ forge: provider.forge, hosts: viewer.hosts, filters: viewer.filters, maxItems: viewer.maxItems })
      }
    }
    return sources
  }

  /**
   * Read the change requests of one list, in one state, that involve the signed-in user.
   * @param forge - forge family of a registered provider.
   * @param query - host, list, state, order, repository, author, and limit of the read.
   * @param signal - cancellation of the read.
   * @returns the list, or why the host did not provide it; `unsupported` when the provider does not offer the host or list.
   * @throws when no provider serves `forge`, or with `signal.reason` when it aborts.
   */
  async listForViewer(forge: string, query: ForgeViewerQuery, signal: AbortSignal): Promise<ForgeViewerList | ForgeFailure> {
    return await this.core.invoke(this.core.registration(forge), signal, (provider, operation) => {
      const reads = viewerReads(provider, query.host, query.filter)
      return 'code' in reads ? Promise.resolve(reads) : reads.list(query, operation)
    })
  }

  /**
   * Count the change requests in each viewer list a provider offers on one host.
   * @param forge - forge family of a registered provider.
   * @param host - lowercase host name the provider lists on.
   * @param signal - cancellation of the read.
   * @returns the count of each list, or why the host did not provide them; `unsupported` when the provider does not list on `host`.
   * @throws when no provider serves `forge`, or with `signal.reason` when it aborts.
   */
  async countForViewer(forge: string, host: string, signal: AbortSignal): Promise<ReadonlyMap<ForgeViewerFilter, number> | ForgeFailure> {
    return await this.core.invoke(this.core.registration(forge), signal, (provider, operation) => {
      const reads = viewerReads(provider, host, undefined)
      return 'code' in reads ? Promise.resolve(reads) : reads.count(host, operation)
    })
  }
}

const UNSUPPORTED_VIEWER: ForgeFailure = { code: 'unsupported', message: 'This provider does not read viewer lists' }

/** The viewer reads of one provider, bound to it. */
interface ViewerReads {
  readonly list: NonNullable<ForgeProvider['listForViewer']>
  readonly count: NonNullable<ForgeProvider['countForViewer']>
}

/**
 * The viewer reads a provider offers on a host.
 * @param provider - registered provider.
 * @param host - host the read names.
 * @param filter - list the read names, or undefined for the counts of every list.
 * @returns the bound reads, or an `unsupported` failure naming the missing host or list.
 */
function viewerReads(provider: ForgeProvider, host: string, filter: ForgeViewerFilter | undefined): ViewerReads | ForgeFailure {
  const { viewer } = provider
  const list = provider.listForViewer?.bind(provider)
  const count = provider.countForViewer?.bind(provider)
  if (viewer === undefined || list === undefined || count === undefined) return UNSUPPORTED_VIEWER
  if (!viewer.hosts.includes(host)) return { code: 'unsupported', message: `This provider does not list change requests on ${host}` }
  if (filter !== undefined && !viewer.filters.has(filter)) return { code: 'unsupported', message: `This provider does not read the ${filter} list` }
  return { list, count }
}
