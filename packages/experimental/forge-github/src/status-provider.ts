/** Status reads of the GitHub provider. */

import { changeRequestKey } from '@deepseek-ai/dsh-experimental-forge'
import type {
  ChangeRequestBrief, ChangeRequestKey, ChangeRequestRef, ChangeRequestSnapshot, ForgeBriefsProvider, ForgeFailure, ForgeStatusProvider,
} from '@deepseek-ai/dsh-experimental-forge'
import { GitHubClient, parseJson, responseFailure, startFailure } from './client.ts'
import { GhOutputLimitError, GhTimeoutError, GhUnavailableError, graphqlCall } from './gh.ts'
import type { GhOutput } from './gh.ts'
import {
  briefQuery, CHECKS_QUERY, hasGraphqlFields, mapBriefResponse, mapCheckPageResponse, mapSnapshotResponse, mapThreadPageResponse,
  snapshotQuery, THREADS_QUERY,
} from './graphql.ts'
import type { PageResult, SnapshotPages, SnapshotQuery, StatusQuery } from './graphql.ts'
import type { GitHubLimits } from './limits.ts'

/** Status reads of GitHub pull requests: snapshots, briefs, and complete checks. */
export class GitHubStatus implements ForgeStatusProvider {
  readonly snapshotBatchSize: number
  readonly briefs: ForgeBriefsProvider

  /**
   * @param client - host check and `gh` access of the provider.
   * @param limits - bounds on retained check bytes, counted review threads, and pull requests per query.
   */
  constructor(private readonly client: GitHubClient, private readonly limits: GitHubLimits) {
    // One polling call of the registry then holds one query, which has the call's deadline to itself.
    this.snapshotBatchSize = limits.snapshotBatchSize
    this.briefs = { fetchBriefs: this.fetchBriefs.bind(this), briefBatchSize: limits.briefBatchSize }
  }

  /**
   * Read snapshots through GraphQL, at most `snapshotBatchSize` pull requests of one host per query, one query after
   * another. Every query is built before the first request. A query whose `gh` run cannot start, times out, or prints
   * over its limit, and one GitHub refuses, fails only its own pull requests.
   * @param refs - pull requests to read.
   * @param signal - cancellation of the whole read.
   * @returns one result for each pull request in `refs`.
   * @throws with `signal.reason` once cancelled, without another request, and before any request when a reference
   * cannot be inlined.
   */
  async fetch(
    refs: readonly ChangeRequestRef[],
    signal: AbortSignal,
  ): Promise<ReadonlyMap<ChangeRequestKey, ChangeRequestSnapshot | ForgeFailure>> {
    const results = new Map<ChangeRequestKey, ChangeRequestSnapshot | ForgeFailure>()
    const { snapshotBatchSize, maxReviewThreads } = this.limits
    const queries = this.statusQueries(refs, results, snapshotBatchSize, chunk => snapshotQuery(chunk, maxReviewThreads))
    for (const { host, query } of queries) {
      for (const [key, result] of await this.fetchSnapshots(host, query, signal, false)) results.set(key, result)
    }
    return results
  }

  /**
   * Read briefs through GraphQL, at most `briefBatchSize` pull requests of one host per query, one query after
   * another. Every query is built before the first request. A query whose `gh` run cannot start, times out, or prints
   * over its limit, and one GitHub refuses, fails only its own pull requests.
   * @param refs - pull requests to read.
   * @param signal - cancellation of the whole read.
   * @returns one result for each pull request in `refs`.
   * @throws with `signal.reason` once cancelled, without another request, and before any request when a reference
   * cannot be inlined.
   */
  private async fetchBriefs(
    refs: readonly ChangeRequestRef[],
    signal: AbortSignal,
  ): Promise<ReadonlyMap<ChangeRequestKey, ChangeRequestBrief | ForgeFailure>> {
    const results = new Map<ChangeRequestKey, ChangeRequestBrief | ForgeFailure>()
    for (const { host, query } of this.statusQueries(refs, results, this.limits.briefBatchSize, briefQuery)) {
      const output = await this.statusOutput(host, query.document, {}, signal)
      let briefs: ReadonlyMap<ChangeRequestKey, ChangeRequestBrief | ForgeFailure>
      if ('stdout' in output) {
        const body = parseJson(output.stdout)
        briefs = hasGraphqlFields(body) ? mapBriefResponse(body, query) : failAll(query, responseFailure(output, body))
      } else briefs = failAll(query, output)
      for (const [key, result] of briefs) results.set(key, result)
    }
    return results
  }

  async fetchChecks(ref: ChangeRequestRef, signal: AbortSignal): Promise<ChangeRequestSnapshot | ForgeFailure> {
    const failure = this.client.hostFailure(ref.repository.host)
    if (failure !== undefined) return failure
    const query = snapshotQuery([ref], this.limits.maxReviewThreads)
    const [result] = (await this.fetchSnapshots(ref.repository.host, query, signal, true)).values()
    // oxlint-disable-next-line typescript/no-non-null-assertion -- a query returns one result for each of its pull requests.
    return result!
  }

  /**
   * Build the queries of a status read: pull requests grouped by host in the order given, at most `size` per query.
   * @param refs - pull requests to read.
   * @param results - receives the failure of each pull request on a host this provider does not serve.
   * @param size - most pull requests in one query.
   * @param build - builds the query of consecutive pull requests on one host.
   * @returns every query with its host, in request order.
   * @throws what `build` throws for a reference that cannot be inlined.
   */
  private statusQueries<Query extends StatusQuery, Status>(
    refs: readonly ChangeRequestRef[],
    results: Map<ChangeRequestKey, Status | ForgeFailure>,
    size: number,
    build: (refs: readonly ChangeRequestRef[]) => Query,
  ): { readonly host: string; readonly query: Query }[] {
    const byHost = new Map<string, ChangeRequestRef[]>()
    for (const ref of refs) {
      const failure = this.client.hostFailure(ref.repository.host)
      if (failure !== undefined) {
        results.set(changeRequestKey(ref), failure)
        continue
      }
      const group = byHost.get(ref.repository.host)
      if (group === undefined) byHost.set(ref.repository.host, [ref])
      else group.push(ref)
    }
    const queries: { readonly host: string; readonly query: Query }[] = []
    for (const [host, group] of byHost) {
      for (let start = 0; start < group.length; start += size) queries.push({ host, query: build(group.slice(start, start + size)) })
    }
    return queries
  }

  /**
   * Read one snapshot query and the continuation pages of its pull requests.
   * @param host - host the query reads from.
   * @param query - the query and its alias targets.
   * @param signal - cancellation of the read.
   * @param completeChecks - whether to follow every check page within one `maxOutputBytes` budget.
   * @returns one result for each alias target: the same failure for all of them when the `gh` run of the query cannot
   * start, times out, or prints over its limit, and when GitHub refuses the query.
   * @throws with `signal.reason` when the read is cancelled.
   */
  private async fetchSnapshots(
    host: string,
    query: SnapshotQuery,
    signal: AbortSignal,
    completeChecks: boolean,
  ): Promise<ReadonlyMap<ChangeRequestKey, ChangeRequestSnapshot | ForgeFailure>> {
    const output = await this.statusOutput(host, query.document, {}, signal)
    if (!('stdout' in output)) return failAll(query, output)
    const body = parseJson(output.stdout)
    // A complete check read retains every response it reads, so all of them share one byte budget.
    let bytes = Buffer.byteLength(output.stdout)
    const tooLarge: ForgeFailure = { code: 'too-large', message: 'GitHub check details exceed the output size limit' }
    const overBudget = (page: GhOutput): boolean => {
      if (!completeChecks) return false
      bytes += Buffer.byteLength(page.stdout)
      return bytes > this.limits.maxOutputBytes
    }
    const continuation = async <T>(
      document: string, variables: Readonly<Record<string, unknown>>, map: (value: unknown) => PageResult<T>,
    ): Promise<PageResult<T>> => {
      const page = await this.statusOutput(host, document, variables, signal)
      if (!('stdout' in page)) return { ok: false, failure: page }
      if (overBudget(page)) return { ok: false, failure: tooLarge }
      const value = parseJson(page.stdout)
      return hasGraphqlFields(value) ? map(value) : { ok: false, failure: responseFailure(page, value) }
    }
    const threads: SnapshotPages['threads'] = async (id, cursor, first) => await continuation(
      THREADS_QUERY, { id, cursor, first }, mapThreadPageResponse)
    if (!completeChecks && hasGraphqlFields(body)) return await mapSnapshotResponse(body, query, { threads })
    if (bytes > this.limits.maxOutputBytes) return failAll(query, tooLarge)
    if (hasGraphqlFields(body)) {
      return await mapSnapshotResponse(body, query, { threads, checks: async (id, cursor) => await continuation(
        CHECKS_QUERY, { id, cursor }, mapCheckPageResponse) })
    }
    return failAll(query, responseFailure(output, body))
  }

  /**
   * Run one GraphQL request of a status read: a snapshot query, a brief query, or a continuation page.
   * @param host - host the status is read from.
   * @param document - GraphQL document of the request.
   * @param variables - variables of the document; a snapshot or brief query inlines its values and has none.
   * @param signal - cancellation of the status read.
   * @returns the output, or the failure of a `gh` that cannot start, times out, or prints over its limit.
   * @throws with `signal.reason` when the read is cancelled.
   */
  private async statusOutput(
    host: string, document: string, variables: Readonly<Record<string, unknown>>, signal: AbortSignal,
  ): Promise<GhOutput | ForgeFailure> {
    signal.throwIfAborted()
    const { args, input } = graphqlCall(host, document, variables)
    try {
      return await this.client.gh(args, signal, input)
    } catch (error) {
      if (signal.aborted) throw signal.reason
      return processFailure(error)
    }
  }
}

/** The same failure for every pull request of a status query. */
function failAll(query: StatusQuery, failure: ForgeFailure): Map<ChangeRequestKey, ForgeFailure> {
  return new Map([...query.targets.values()].map(ref => [changeRequestKey(ref), failure] as const))
}

/**
 * Report a `gh` invocation that did not run to an exit code.
 * @param error - what the runner threw.
 * @returns `too-large` for output over its limit, `unavailable` for a `gh` that cannot start or times out.
 * @throws `error` when it is any other failure.
 */
function processFailure(error: unknown): ForgeFailure {
  if (error instanceof GhOutputLimitError) return { code: 'too-large', message: error.message }
  if (error instanceof GhUnavailableError) return startFailure(error)
  if (error instanceof GhTimeoutError) return { code: 'unavailable', message: error.message }
  throw error
}
