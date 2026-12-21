/** GitHub implementation of the forge provider contract. */

import { changeRequestKey } from '@deepseek-ai/dsh-experimental-forge'
import type {
  AutoMergeRequest, BranchUpdateRequest, ChangeRequestActivity, ChangeRequestBrief, ChangeRequestDescription, ChangeRequestKey,
  ChangeRequestRef, ChangeRequestSnapshot, ChangeRequestStateChange, ForgeActionFailure,
  ForgeCommitList, ForgeFailure, ForgeViewerCapability, ForgeViewerFilter, ForgeViewerList, ForgeViewerQuery,
  ForgeProvider, ForgeReadiness, ForgeRepository, ForgeRerunRequest, ForgeReviewData, ForgeReviewerCandidate, ForgeReviewersRequest,
  ForgeReviewRequest, ForgeReviewResult, ForgeReviewWrite, ForgeReviewWriteResult, ForgeViewedFiles, ForgeViewedRequest, MergeRequest,
} from '@deepseek-ai/dsh-experimental-forge'
import { listCommits } from './commits.ts'
import type { GraphqlReader } from './commits.ts'
import { REFUSED, sendMutation, type GraphqlWriter } from './mutation.ts'
import { GhMissingError, GhOutputLimitError, GhTimeoutError, GhUnavailableError, graphqlCall } from './gh.ts'
import type { GhOutput, GhRunner } from './gh.ts'
import { readComparison } from './compare.ts'
import {
  actionsRunOf, briefQuery, CHECKS_QUERY, hasGraphqlFields, HEAD_QUERY, mapBriefResponse, mapCheckPageResponse, mapHeadResponse,
  mapPullRequestCommitsResponse, mapSnapshotResponse, mapThreadPageResponse, PULL_REQUEST_COMMITS_QUERY, snapshotQuery, THREADS_QUERY,
} from './graphql.ts'
import type { PageResult, SnapshotPages, SnapshotQuery, StatusQuery } from './graphql.ts'
import { checkedRepository, isCommit, parsePullRequestUrl, parseRemoteUrl } from './urls.ts'
import { submitGitHubReview } from './review.ts'
import { readViewed, writeViewed } from './viewed.ts'
import { gitHubReviewerCandidates, requestGitHubReviews, setGitHubAutoMerge, updateGitHubBranch } from './overview.ts'
import { writeGitHubReview } from './review-writes.ts'
import { readReviewThreads } from './threads.ts'
import { readDescription } from './description.ts'
import { readActivity } from './activity.ts'
import { countViewerLists, readViewerList, VIEWER_FILTERS } from './viewer.ts'

/** The `gh pr` subcommand, with its flag, that makes each change of state. */
const STATE_COMMAND: Record<ChangeRequestStateChange, readonly string[]> = {
  ready: ['ready'],
  draft: ['ready', '--undo'],
  close: ['close'],
  reopen: ['reopen'],
}

const AUTHENTICATION = /gh auth login|authentication|bad credentials|HTTP 401/i

/** GitHub's wording of a primary or secondary rate limit refusal, in a GraphQL error or a REST error body. */
const RATE_LIMIT = /\brate limit\b/i

/** HTTP status GitHub answers when a client sends requests too quickly. */
const TOO_MANY_REQUESTS = '429'

/** Status code `gh api` appends to the message of a failed request. */
const HTTP_STATUS = /\(HTTP (\d{3})\)/

/**
 * GitHub's error code for an answer over its size limits, such as a file over
 * the contents API limit: `gh api` returns it in the JSON error body.
 */
const TOO_LARGE = /\btoo_large\b/

/** HTTP status GitHub answers when it refuses to render a diff over its limits. */
const NOT_ACCEPTABLE = '406'

/** Bounds on what one read retains or counts, and on the pull requests one status query reads. */
export interface GitHubLimits {
  /** Maximum combined JSON bytes retained by an explicit check read or a review read. */
  readonly maxOutputBytes: number
  /** Most review threads counted per pull request in one status read, and read in one review read. */
  readonly maxReviewThreads: number
  /** Most pull requests one snapshot query reads. */
  readonly snapshotBatchSize: number
  /** Most pull requests one brief query reads. */
  readonly briefBatchSize: number
  /** Most commits one commit listing returns. */
  readonly maxCommits: number
  /** Most files whose viewed marks one read lists. */
  readonly maxViewedFiles: number
  /** Most pull requests one viewer list read returns, at most GitHub's search page size of 100. */
  readonly maxViewerItems: number
}

/** Reads GitHub and GitHub Enterprise pull requests through a `gh` runner. */
export class GitHubProvider implements ForgeProvider {
  readonly forge = 'github'
  readonly hosts: readonly string[]
  readonly label = 'GitHub'
  readonly changeRequestNoun = 'pull-request'
  readonly viewer: ForgeViewerCapability
  private readonly served: ReadonlySet<string>
  readonly snapshotBatchSize: number
  readonly briefBatchSize: number

  async submitReview(ref: ChangeRequestRef, request: ForgeReviewRequest, signal: AbortSignal): Promise<ForgeReviewResult> {
    const failure = this.hostFailure(ref.repository.host)
    if (failure !== undefined) return { ok: false, code: 'failed', message: failure.message }
    return await submitGitHubReview(this.gh, ref, request, signal)
  }

  /**
   * Read the review threads of a pull request at `headSha` through GraphQL, each page naming the head it was read at.
   * @see readReviewThreads
   */
  async readReview(ref: ChangeRequestRef, headSha: string, signal: AbortSignal): Promise<ForgeReviewData | ForgeFailure> {
    const failure = this.hostFailure(ref.repository.host)
    if (failure !== undefined) return failure
    if (!isCommit(headSha)) throw new Error(`forge-github: invalid head commit ${JSON.stringify(headSha)}`)
    return await readReviewThreads(this.graphql, ref, headSha, this.limits, signal)
  }

  /**
   * Write to the review threads or the pending review of a pull request through GraphQL mutations after a check of its head.
   * @see writeGitHubReview
   */
  async writeReview(ref: ChangeRequestRef, write: ForgeReviewWrite, signal: AbortSignal): Promise<ForgeReviewWriteResult> {
    const failure = this.hostFailure(ref.repository.host)
    if (failure !== undefined) return { ok: false, code: 'failed', message: failure.message }
    if (!isCommit(write.headSha)) throw new Error(`forge-github: invalid head commit ${JSON.stringify(write.headSha)}`)
    return await writeGitHubReview(this.graphql, this.gh, ref, write, signal)
  }

  /**
   * @param gh - runner that executes `gh` on the host.
   * @param hosts - host names this provider serves, such as `github.com` and Enterprise hosts.
   * @param limits - bounds on retained check and review bytes, counted and read review threads, pull requests per snapshot
   * query and per brief query, listed commits, listed viewed files, and listed viewer pull requests.
   */
  constructor(private readonly gh: GhRunner, hosts: readonly string[], private readonly limits: GitHubLimits) {
    this.hosts = [...new Set(hosts.map(host => host.toLowerCase()))]
    this.served = new Set(this.hosts)
    this.viewer = { hosts: this.hosts, filters: VIEWER_FILTERS, maxItems: limits.maxViewerItems }
    // One polling call of the registry then holds one query, which has the call's deadline to itself.
    this.snapshotBatchSize = limits.snapshotBatchSize
    this.briefBatchSize = limits.briefBatchSize
  }

  /**
   * Read one list of the signed-in user's open pull requests through one GraphQL search.
   * @see readViewerList
   * @throws when the limit is not a positive integer no greater than `maxViewerItems`.
   */
  async listForViewer(query: ForgeViewerQuery, signal: AbortSignal): Promise<ForgeViewerList | ForgeFailure> {
    const failure = this.hostFailure(query.host)
    if (failure !== undefined) return failure
    if (!Number.isSafeInteger(query.limit) || query.limit <= 0 || query.limit > this.limits.maxViewerItems) {
      throw new Error(`forge-github: viewer list limit must be a positive integer no greater than ${this.limits.maxViewerItems}`)
    }
    return await readViewerList(this.graphql, query, signal)
  }

  /**
   * Count the signed-in user's open pull requests in every list through one GraphQL request.
   * @see countViewerLists
   */
  async countForViewer(host: string, signal: AbortSignal): Promise<ReadonlyMap<ForgeViewerFilter, number> | ForgeFailure> {
    const failure = this.hostFailure(host)
    if (failure !== undefined) return failure
    return await countViewerLists(this.graphql, host, signal)
  }

  /**
   * Read a pull request's description and labels through GraphQL.
   * @see readDescription
   */
  async readDescription(ref: ChangeRequestRef, signal: AbortSignal): Promise<ChangeRequestDescription | ForgeFailure> {
    const failure = this.hostFailure(ref.repository.host)
    if (failure !== undefined) return failure
    return await readDescription(this.graphql, ref, signal)
  }

  /**
   * Read the latest entries of a pull request's timeline through one GraphQL request.
   * @see readActivity
   */
  async readActivity(ref: ChangeRequestRef, signal: AbortSignal): Promise<ChangeRequestActivity | ForgeFailure> {
    const failure = this.hostFailure(ref.repository.host)
    if (failure !== undefined) return failure
    return await readActivity(this.graphql, ref, signal)
  }

  /**
   * Add a comment through one `POST repos/<owner>/<name>/issues/<number>/comments` request, with the text as JSON on
   * standard input. The request is never retried. Missing or rejected credentials are `unauthenticated`; a refusal GitHub
   * reports by its HTTP status, and a `gh` that cannot start, are `failed`; every other run that does not end with the
   * saved comment, a cancelled one included, is `unknown`.
   * @throws with `signal.reason` when the signal aborted before the request was sent.
   */
  async addComment(ref: ChangeRequestRef, body: string, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    const { host, owner, name } = checkedRepository(ref)
    const failure = this.hostFailure(host)
    if (failure !== undefined) return { code: 'failed', message: failure.message }
    signal.throwIfAborted()
    let output: GhOutput
    try {
      output = await this.gh(
        ['api', '--hostname', host, '--method', 'POST', `repos/${owner}/${name}/issues/${ref.number}/comments`, '--input', '-'],
        signal, JSON.stringify({ body }))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { code: error instanceof GhUnavailableError ? 'failed' : 'unknown', message }
    }
    if (output.exitCode === 0) {
      if (isSavedComment(parseJson(output.stdout))) return undefined
      return { code: 'unknown', message: 'unexpected GitHub response to the comment' }
    }
    const { message } = refusal(output)
    if (AUTHENTICATION.test(output.stderr)) return { code: 'unauthenticated', message }
    return { code: REFUSED.test(output.stderr) ? 'failed' : 'unknown', message }
  }

  repositoryFromRemote(url: string): ForgeRepository | undefined {
    const location = parseRemoteUrl(url)
    if (location === undefined || !this.served.has(location.host)) return undefined
    return { forge: this.forge, ...location }
  }

  changeRequestFromUrl(url: string): ChangeRequestRef | undefined {
    const parsed = parsePullRequestUrl(url)
    if (parsed === undefined || !this.served.has(parsed.host)) return undefined
    return { repository: { forge: this.forge, host: parsed.host, owner: parsed.owner, name: parsed.name }, number: parsed.number }
  }

  changeRequestUrl(ref: ChangeRequestRef): string {
    const { host, owner, name } = ref.repository
    return `https://${host}/${owner}/${name}/pull/${ref.number}`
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
  async fetchBriefs(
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
    const failure = this.hostFailure(ref.repository.host)
    if (failure !== undefined) return failure
    const query = snapshotQuery([ref], this.limits.maxReviewThreads)
    const [result] = (await this.fetchSnapshots(ref.repository.host, query, signal, true)).values()
    // oxlint-disable-next-line typescript/no-non-null-assertion -- a query returns one result for each of its pull requests.
    return result!
  }

  async findByHead(repository: ForgeRepository, branch: string, signal: AbortSignal): Promise<readonly ChangeRequestRef[]> {
    const failure = this.hostFailure(repository.host)
    if (failure !== undefined) throw new Error(failure.message)
    const { args, input } = graphqlCall(repository.host, HEAD_QUERY, { owner: repository.owner, name: repository.name, branch })
    const output = await this.gh(args, signal, input)
    const body = parseJson(output.stdout)
    if (!hasGraphqlFields(body)) throw new Error(`forge-github: head branch lookup failed: ${responseFailure(output, body).message}`)
    return mapHeadResponse(body, repository, branch)
  }

  /**
   * Mark a draft pull request ready for review with `gh pr ready`; one that
   * is already ready stays ready.
   */
  async markReady(ref: ChangeRequestRef, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    return await this.changeState(ref, 'ready', signal)
  }

  /**
   * Change a pull request's state with `gh pr ready`, `gh pr ready --undo`, `gh pr close`, or `gh pr reopen`; closing
   * keeps the head branch.
   */
  async changeState(ref: ChangeRequestRef, change: ChangeRequestStateChange, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    const { host, owner, name } = checkedRepository(ref)
    const failure = this.hostFailure(host)
    if (failure !== undefined) return { code: 'failed', message: failure.message }
    return await this.act(['pr', ...STATE_COMMAND[change], String(ref.number), '--repo', `${host}/${owner}/${name}`], signal)
  }

  /**
   * Merge a pull request through the REST merge endpoint with the expected
   * head commit, so GitHub refuses with 409 once new commits arrived. Unlike
   * `gh pr merge`, it never enables auto-merge, never joins a merge queue, and
   * never deletes the head branch.
   */
  async merge(ref: ChangeRequestRef, request: MergeRequest, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    const { host, owner, name } = checkedRepository(ref)
    const failure = this.hostFailure(host)
    if (failure !== undefined) return { code: 'failed', message: failure.message }
    if (!isCommit(request.headSha)) throw new Error(`forge-github: invalid head commit ${JSON.stringify(request.headSha)}`)
    return await this.act([
      'api', '--hostname', host, '--method', 'PUT', `repos/${owner}/${name}/pulls/${ref.number}/merge`,
      '-f', `merge_method=${request.method}`, '-f', `sha=${request.headSha}`,
    ], signal)
  }

  /**
   * Turn GitHub's auto-merge of a pull request on, with the merge method and the confirmed head as `expectedHeadOid`,
   * or off, through one GraphQL mutation that is never retried.
   * @see setGitHubAutoMerge
   */
  async setAutoMerge(ref: ChangeRequestRef, request: AutoMergeRequest, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    const failure = this.hostFailure(checkedRepository(ref).host)
    if (failure !== undefined) return { code: 'failed', message: failure.message }
    return await setGitHubAutoMerge(this.graphql, this.mutate, ref, request, signal)
  }

  /**
   * Read the pull request's diff at `headSha`. One GraphQL read names the
   * current head and the base commit GitHub recorded with it; a head other
   * than `headSha` returns `stale`. Otherwise the compare endpoint reads the
   * patch from the merge base of that base commit and `headSha`, as the pull
   * request's own diff does, with both ends fixed. Given the `base` the latest
   * status recorded with `headSha`, the comparison from it runs while the
   * GraphQL read confirms the head; a stale head or another base commit
   * cancels that comparison and waits for it to end before the read returns.
   */
  async diff(ref: ChangeRequestRef, headSha: string, signal: AbortSignal, base?: string): Promise<string | ForgeFailure> {
    const { host, owner, name } = checkedRepository(ref)
    const failure = this.hostFailure(host)
    if (failure !== undefined) return failure
    if (!isCommit(headSha)) throw new Error(`forge-github: invalid head commit ${JSON.stringify(headSha)}`)
    if (base !== undefined && !isCommit(base)) throw new Error(`forge-github: invalid base commit ${JSON.stringify(base)}`)
    const compare = async (from: string, operation: AbortSignal): Promise<string | ForgeFailure> =>
      await readComparison(async (args, inner) => await this.read(args, inner), ref.repository, from, headSha, operation)
    const speculation = new AbortController()
    const early = base === undefined ? undefined : { base, patch: compare(base, AbortSignal.any([signal, speculation.signal])) }
    // The early comparison is observed here, so a cancelled or unused one never rejects unhandled.
    const settled = early?.patch.then(() => undefined, () => undefined)
    const discard = async (): Promise<void> => {
      speculation.abort()
      await settled
    }
    try {
      const { args, input } = graphqlCall(host, PULL_REQUEST_COMMITS_QUERY, { owner, name, number: ref.number })
      const output = await this.read(args, signal, input)
      if (typeof output !== 'string') return output
      const commits = mapPullRequestCommitsResponse(parseJson(output))
      if (commits === undefined) return { code: 'unavailable', message: 'unexpected GitHub response to the pull request commit read' }
      if (commits.head.toLowerCase() !== headSha.toLowerCase()) {
        return { code: 'stale', message: `the pull request head moved from ${headSha} to ${commits.head}` }
      }
      if (early?.base.toLowerCase() === commits.base.toLowerCase()) return await early.patch
      await discard()
      return await compare(commits.base, signal)
    } finally {
      await discard()
    }
  }

  /** Read one file at a commit through the contents API in its raw form. */
  async fileText(ref: ChangeRequestRef, commit: string, path: string, signal: AbortSignal): Promise<string | ForgeFailure> {
    const { host, owner, name } = checkedRepository(ref)
    const failure = this.hostFailure(host)
    if (failure !== undefined) return failure
    if (!isCommit(commit)) throw new Error(`forge-github: invalid commit ${JSON.stringify(commit)}`)
    return await this.read([
      'api', '--hostname', host, '-H', 'Accept: application/vnd.github.raw+json',
      `repos/${owner}/${name}/contents/${encodedPath(path)}?ref=${commit}`,
    ], signal)
  }

  /** List the pull request's commits through GraphQL, at most `maxCommits`, all read at one head. */
  async commits(ref: ChangeRequestRef, signal: AbortSignal): Promise<ForgeCommitList | ForgeFailure> {
    const { host } = checkedRepository(ref)
    const failure = this.hostFailure(host)
    if (failure !== undefined) return failure
    return await listCommits(this.graphql, ref, this.limits.maxCommits, signal)
  }

  /** Read the changes between two commits through the compare API in its diff form. */
  async compare(ref: ChangeRequestRef, base: string, head: string, signal: AbortSignal): Promise<string | ForgeFailure> {
    const failure = this.hostFailure(checkedRepository(ref).host)
    if (failure !== undefined) return failure
    return await readComparison(async (args, operation) => await this.read(args, operation), ref.repository, base, head, signal)
  }

  /**
   * Find the merge base through the compare API. The request names the second page of one commit per page, which
   * carries the merge base but not the changed files GitHub lists only on the first page.
   */
  async mergeBase(ref: ChangeRequestRef, base: string, head: string, signal: AbortSignal): Promise<string | ForgeFailure> {
    const { host, owner, name } = checkedRepository(ref)
    const failure = this.hostFailure(host)
    if (failure !== undefined) return failure
    for (const commit of [base, head]) {
      if (!isCommit(commit)) throw new Error(`forge-github: invalid commit ${JSON.stringify(commit)}`)
    }
    const output = await this.read([
      'api', '--hostname', host, '--jq', '.merge_base_commit.sha', `repos/${owner}/${name}/compare/${base}...${head}?page=2&per_page=1`,
    ], signal)
    if (typeof output !== 'string') return output
    const commit = output.trim()
    return isCommit(commit) ? commit.toLowerCase() : { code: 'unavailable', message: 'unexpected GitHub response to the merge base read' }
  }

  /** Read the viewer's viewed marks through GraphQL, at most `maxViewedFiles`, every page at `headSha`. */
  async viewedFiles(ref: ChangeRequestRef, headSha: string, signal: AbortSignal): Promise<ForgeViewedFiles | ForgeFailure> {
    const failure = this.hostFailure(checkedRepository(ref).host)
    if (failure !== undefined) return failure
    return await readViewed(this.graphql, ref, headSha, this.limits.maxViewedFiles, signal)
  }

  /** Set or clear the viewer's mark with `markFileAsViewed` or `unmarkFileAsViewed` after confirming the head. */
  async setViewed(ref: ChangeRequestRef, request: ForgeViewedRequest, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    const failure = this.hostFailure(checkedRepository(ref).host)
    if (failure !== undefined) return { code: 'failed', message: failure.message }
    return await writeViewed(this.graphql, this.mutate, ref, request, signal)
  }

  /**
   * Rerun every finished workflow run with a failed GitHub Actions job on the head commit through the REST API; GitHub
   * reruns its failed jobs with the jobs that depend on them. A run with a check still pending waits, as GitHub offers
   * no rerun of a run in progress. Every eligible run is tried, and a refusal of one is reported with the others' outcome.
   * Other checks name no rerun.
   */
  async rerunChecks(ref: ChangeRequestRef, request: ForgeRerunRequest, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    const { host, owner, name } = checkedRepository(ref)
    const failure = this.hostFailure(host)
    if (failure !== undefined) return { code: 'failed', message: failure.message }
    if (!isCommit(request.headSha)) throw new Error(`forge-github: invalid head commit ${JSON.stringify(request.headSha)}`)
    const snapshot = await this.fetchChecks(ref, signal)
    if ('code' in snapshot) return { code: snapshot.code === 'unauthenticated' ? 'unauthenticated' : 'failed', message: snapshot.message }
    if (snapshot.headSha.toLowerCase() !== request.headSha.toLowerCase()) {
      return { code: 'stale', message: `the pull request head moved from ${request.headSha} to ${snapshot.headSha}` }
    }
    const endpoint = `repos/${owner}/${name}/actions`
    const failed = new Set<number>()
    const running = new Set<number>()
    for (const check of snapshot.checks) {
      const run = check.rerun === null ? undefined : actionsRunOf(check.rerun)
      if (run === undefined) continue
      if (check.state === 'failure') failed.add(run)
      else if (check.state === 'pending') running.add(run)
    }
    const runs = [...failed].filter(run => !running.has(run))
    if (runs.length === 0) {
      return { code: 'failed', message: failed.size === 0 ? 'No failed GitHub Actions job of the head commit can be rerun'
        : 'Every workflow run with a failed job is still running; rerun it once it finishes' }
    }
    const refusals: string[] = []
    for (const run of runs) {
      const refused = await this.act(['api', '--hostname', host, '--method', 'POST', `${endpoint}/runs/${run}/rerun-failed-jobs`], signal)
      if (refused === undefined) continue
      if (refused.code === 'unauthenticated') return refused
      // The head was checked before the first request, so a conflict here names no new commit.
      refusals.push(`run ${run}: ${refused.message}`)
    }
    return refusals.length === 0 ? undefined
      : { code: 'failed', message: `GitHub refused to rerun ${refusals.length} of ${runs.length} workflow runs: ${refusals.join('; ')}` }
  }

  async requestReviews(
    ref: ChangeRequestRef, request: ForgeReviewersRequest, signal: AbortSignal,
  ): Promise<ForgeActionFailure | undefined> {
    const failure = this.hostFailure(checkedRepository(ref).host)
    if (failure !== undefined) return { code: 'failed', message: failure.message }
    return await requestGitHubReviews(this.graphql, this.mutate, ref, request, signal)
  }

  async reviewerCandidates(
    ref: ChangeRequestRef, query: string, signal: AbortSignal,
  ): Promise<readonly ForgeReviewerCandidate[] | ForgeFailure> {
    const failure = this.hostFailure(checkedRepository(ref).host)
    if (failure !== undefined) return failure
    return await gitHubReviewerCandidates(this.graphql, ref, query, signal)
  }

  async updateBranch(ref: ChangeRequestRef, request: BranchUpdateRequest, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    const failure = this.hostFailure(checkedRepository(ref).host)
    if (failure !== undefined) return { code: 'failed', message: failure.message }
    return await updateGitHubBranch(this.graphql, this.mutate, ref, request, signal)
  }

  fileUrl(ref: ChangeRequestRef, commit: string, path: string): string {
    const { host, owner, name } = ref.repository
    return `https://${host}/${owner}/${name}/blob/${commit}/${encodedPath(path)}`
  }

  async readiness(host: string, signal: AbortSignal): Promise<ForgeReadiness> {
    const failure = this.hostFailure(host)
    if (failure !== undefined) return { state: 'unavailable', message: failure.message, signIn: null }
    try {
      const output = await this.gh(['auth', 'status', '--hostname', host], signal)
      if (output.exitCode === 0) return { state: 'ready', message: null, signIn: null }
      return {
        state: 'unauthenticated',
        message: firstLine(output.stderr) ?? firstLine(output.stdout) ?? `gh is not signed in to ${host}`,
        signIn: { command: `gh auth login --hostname ${host}` },
      }
    } catch (error) {
      if (error instanceof GhMissingError) return { state: 'tool-missing', message: error.message, signIn: null }
      if (error instanceof GhUnavailableError) return { state: 'unavailable', message: error.message, signIn: null }
      throw error
    }
  }

  /**
   * Run one reading `gh` command, with `input` on its standard input when given, returning its output. A refusal, a
   * `gh` that cannot start, output over `maxOutputBytes`, and a run past `timeoutMs` become failures.
   */
  private async read(args: readonly string[], signal: AbortSignal, input?: string): Promise<string | ForgeFailure> {
    let output: GhOutput | GhUnavailableError
    try {
      output = await this.attempt(args, signal, input)
    } catch (error) {
      if (error instanceof GhOutputLimitError) return { code: 'too-large', message: error.message }
      if (error instanceof GhTimeoutError) return { code: 'unavailable', message: error.message }
      throw error
    }
    if (output instanceof GhUnavailableError) return startFailure(output)
    if (output.exitCode === 0) return output.stdout
    const { message, status } = refusal(output)
    if (AUTHENTICATION.test(output.stderr)) return { code: 'unauthenticated', message }
    if (status === NOT_ACCEPTABLE || TOO_LARGE.test(output.stderr) || TOO_LARGE.test(output.stdout)) return { code: 'too-large', message }
    if (status === TOO_MANY_REQUESTS || RATE_LIMIT.test(message)) return { code: 'rate-limited', message }
    return { code: status === '404' || /could not resolve to a pullrequest/i.test(output.stderr) ? 'not-found' : 'unavailable', message }
  }

  /** Run one GraphQL request; a refusal, a body that is not GraphQL, and GraphQL errors become failures. */
  private readonly graphql: GraphqlReader = async (host, query, variables, signal) => {
    const { args, input } = graphqlCall(host, query, variables)
    const output = await this.read(args, signal, input)
    if (typeof output !== 'string') return { ok: false, failure: output }
    const body = parseJson(output)
    if (!hasGraphqlFields(body)) return { ok: false, failure: { code: 'unavailable', message: 'unexpected GitHub response' } }
    const errors = typeof body === 'object' && body !== null && 'errors' in body && Array.isArray(body.errors) ? body.errors : []
    if (errors.length > 0) return { ok: false, failure: responseFailure({ exitCode: 0, stdout: output, stderr: '' }, errors[0]) }
    return { ok: true, body }
  }

  /**
   * Run one GraphQL mutation through {@link sendMutation}, which never retries it: a refusal or a `gh` that cannot
   * start is `failed`, and an answer that does not confirm the outcome is `unknown`.
   */
  private readonly mutate: GraphqlWriter = async (host, mutation, signal) => {
    const sent = await sendMutation(this.gh, host, mutation, signal)
    return sent.ok ? undefined : { code: sent.code, message: sent.message }
  }

  /** Run one changing `gh` command; a refusal or a `gh` that cannot start becomes a failure. */
  private async act(args: readonly string[], signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    const output = await this.attempt(args, signal)
    if (output instanceof GhUnavailableError) return { code: 'failed', message: output.message }
    if (output.exitCode === 0) return undefined
    const { message, status } = refusal(output)
    if (status === '409') return { code: 'stale', message }
    if (AUTHENTICATION.test(output.stderr)) return { code: 'unauthenticated', message }
    return { code: 'failed', message }
  }

  /** Run one `gh` command; a `gh` that cannot start resolves to its error, and every other rejection passes on. */
  private async attempt(args: readonly string[], signal: AbortSignal, input?: string): Promise<GhOutput | GhUnavailableError> {
    try {
      return await this.gh(args, signal, input)
    } catch (error) {
      if (error instanceof GhUnavailableError) return error
      throw error
    }
  }

  private hostFailure(host: string): ForgeFailure | undefined {
    return this.served.has(host.toLowerCase()) ? undefined : {
      code: 'unavailable', message: `forge-github: host ${JSON.stringify(host)} is not configured`,
    }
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
      const failure = this.hostFailure(ref.repository.host)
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
      return await this.gh(args, signal, input)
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

/**
 * Report a `gh` that did not start.
 * @param error - what the runner threw.
 * @returns `tool-missing` when no executable was found, else `unavailable`.
 */
function startFailure(error: GhUnavailableError): ForgeFailure {
  return { code: error instanceof GhMissingError ? 'tool-missing' : 'unavailable', message: error.message }
}

/** Why `gh` refused: GitHub's message, else its first diagnostic line, with the HTTP status it names. */
function refusal(output: GhOutput): { readonly message: string; readonly status: string | undefined } {
  return {
    message: hostMessage(output.stdout) ?? firstLine(output.stderr) ?? `gh exited with ${output.exitCode}`,
    status: HTTP_STATUS.exec(output.stderr)?.[1],
  }
}

/** The `message` of the JSON error body `gh api` prints for a failed request. */
function hostMessage(stdout: string): string | undefined {
  const body = parseJson(stdout)
  if (typeof body !== 'object' || body === null || !('message' in body) || typeof body.message !== 'string') return undefined
  return body.message.trim().length > 0 ? body.message : undefined
}

/** Whether a REST answer is a saved issue comment, which GitHub returns with its numeric id. */
function isSavedComment(body: unknown): boolean {
  return typeof body === 'object' && body !== null && 'id' in body && typeof body.id === 'number'
}

/** A repository path with each segment percent-encoded, for an API path or a web URL. */
function encodedPath(path: string): string {
  return path.split('/').map(segment => encodeURIComponent(segment)).join('/')
}

function responseFailure(output: GhOutput, body: unknown): ForgeFailure {
  const detail = typeof body === 'object' && body !== null && 'message' in body && typeof body.message === 'string'
    ? firstLine(body.message) : undefined
  const message = firstLine(output.stderr) ?? detail
    ?? (output.exitCode === 0 ? 'unexpected GitHub response' : `gh exited with ${output.exitCode}`)
  const limited = typeof body === 'object' && body !== null && 'type' in body && body.type === 'RATE_LIMITED'
  return { code: AUTHENTICATION.test(message) ? 'unauthenticated' : limited || RATE_LIMIT.test(message) ? 'rate-limited' : 'unavailable', message }
}

function parseJson(text: string): unknown {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    void error // gh prints diagnostics instead of JSON when a request fails before GitHub answers.
    return undefined
  }
  return value
}

function firstLine(text: string): string | undefined {
  return text.split('\n').map(line => line.trim()).find(line => line.length > 0)
}
