/** Viewer lists of the GitLab provider. */

import { ForgeError } from '@deepseek-ai/dsh-experimental-forge'
import type {
  ForgeFailure, ForgeViewerFilter, ForgeViewerList, ForgeViewerProvider, ForgeViewerQuery,
} from '@deepseek-ai/dsh-experimental-forge'
import { GitLabClient } from './client.ts'
import { countViewerLists, readInvolvedList, readViewerList, readViewerName, VIEWER_FILTERS, VIEWER_PAGE } from './viewer.ts'

/** Lists of the signed-in user's GitLab merge requests on every host the provider serves. */
export class GitLabViewer implements ForgeViewerProvider {
  readonly hosts: readonly string[]
  readonly filters: ReadonlySet<ForgeViewerFilter>
  readonly maxItems: number
  /** Username of the signed-in user by host, as the latest viewer read on the host named it. */
  private readonly viewers = new Map<string, string>()

  /**
   * @param client - host check and GitLab access of the provider.
   */
  constructor(private readonly client: GitLabClient) {
    this.hosts = client.hosts
    this.filters = VIEWER_FILTERS
    this.maxItems = VIEWER_PAGE
  }

  /**
   * Read one list of the signed-in user's open merge requests through one GraphQL request; the `involved` list names
   * the user in its request.
   * @see readViewerList
   * @see readInvolvedList
   * @see GitLabViewer.asViewer
   * @throws when the limit is not a positive integer no greater than {@link VIEWER_PAGE}.
   */
  async listForViewer(query: ForgeViewerQuery, signal: AbortSignal): Promise<ForgeViewerList | ForgeFailure> {
    const { host, filter, limit } = query
    const failure = this.client.hostFailure(host)
    if (failure !== undefined) return failure
    if (!Number.isSafeInteger(limit) || limit <= 0 || limit > VIEWER_PAGE) {
      throw new ForgeError(`forge-gitlab: viewer list limit must be a positive integer no greater than ${VIEWER_PAGE}`, 'FORGE_INVALID_ARGUMENT')
    }
    if (filter === 'involved') return await this.asViewer(host, async me => await readInvolvedList(this.client.api, query, me, signal), signal)
    const list = await readViewerList(this.client.api, filter, query, signal)
    if (!('code' in list)) this.viewers.set(host, list.viewer)
    return list
  }

  /**
   * Count the signed-in user's open merge requests in every list through one GraphQL request, which names the user.
   * @see countViewerLists
   * @see GitLabViewer.asViewer
   */
  async countForViewer(host: string, signal: AbortSignal): Promise<ReadonlyMap<ForgeViewerFilter, number> | ForgeFailure> {
    const failure = this.client.hostFailure(host)
    if (failure !== undefined) return failure
    const counted = await this.asViewer(host, async me => await countViewerLists(this.client.api, host, me, signal), signal)
    return 'code' in counted ? counted : counted.counts
  }

  /**
   * Run a read that names the signed-in user of `host` in its request: with the username the latest viewer read on the
   * host returned, which one request reads first when there is none. An answer that names another user, as after
   * `glab` signed in as someone else, replaces the kept username, and the read runs once more with it.
   * @param host - host the read is on.
   * @param read - the read for one username, whose result names the user GitLab answered as.
   * @param signal - cancellation of the username read.
   * @returns the result of the last read, or why GitLab named no user.
   */
  private async asViewer<Result extends { readonly viewer: string }>(
    host: string, read: (me: string) => Promise<Result | ForgeFailure>, signal: AbortSignal,
  ): Promise<Result | ForgeFailure> {
    let me = this.viewers.get(host)
    if (me === undefined) {
      const named = await readViewerName(this.client.api, host, signal)
      if (typeof named !== 'string') return named
      me = named
      this.viewers.set(host, me)
    }
    const result = await read(me)
    if ('code' in result || result.viewer === me) return result
    this.viewers.set(host, result.viewer)
    return await read(result.viewer)
  }
}
