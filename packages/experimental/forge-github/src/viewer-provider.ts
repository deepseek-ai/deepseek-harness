/** Viewer lists of the GitHub provider. */

import { ForgeError } from '@deepseek-ai/dsh-experimental-forge'
import type {
  ForgeFailure, ForgeViewerFilter, ForgeViewerList, ForgeViewerProvider, ForgeViewerQuery,
} from '@deepseek-ai/dsh-experimental-forge'
import { GitHubClient } from './client.ts'
import type { GitHubLimits } from './limits.ts'
import { countViewerLists, readViewerList, VIEWER_FILTERS } from './viewer.ts'

/** Lists of the signed-in user's GitHub pull requests on every host the provider serves. */
export class GitHubViewer implements ForgeViewerProvider {
  readonly hosts: readonly string[]
  readonly filters: ReadonlySet<ForgeViewerFilter>
  readonly maxItems: number

  /**
   * @param client - host check and `gh` access of the provider.
   * @param limits - bound on the pull requests one viewer list read returns.
   */
  constructor(private readonly client: GitHubClient, private readonly limits: GitHubLimits) {
    this.hosts = client.hosts
    this.filters = VIEWER_FILTERS
    this.maxItems = limits.maxViewerItems
  }

  /**
   * Read one list of the signed-in user's open pull requests through one GraphQL search.
   * @see readViewerList
   * @throws when the limit is not a positive integer no greater than `maxViewerItems`.
   */
  async listForViewer(query: ForgeViewerQuery, signal: AbortSignal): Promise<ForgeViewerList | ForgeFailure> {
    const failure = this.client.hostFailure(query.host)
    if (failure !== undefined) return failure
    if (!Number.isSafeInteger(query.limit) || query.limit <= 0 || query.limit > this.limits.maxViewerItems) {
      throw new ForgeError(`forge-github: viewer list limit must be a positive integer no greater than ${this.limits.maxViewerItems}`, 'FORGE_INVALID_ARGUMENT')
    }
    return await readViewerList(this.client.graphql, query, signal)
  }

  /**
   * Count the signed-in user's open pull requests in every list through one GraphQL request.
   * @see countViewerLists
   */
  async countForViewer(host: string, signal: AbortSignal): Promise<ReadonlyMap<ForgeViewerFilter, number> | ForgeFailure> {
    const failure = this.client.hostFailure(host)
    if (failure !== undefined) return failure
    return await countViewerLists(this.client.graphql, host, signal)
  }
}
