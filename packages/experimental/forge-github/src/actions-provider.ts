/** Changes the GitHub provider makes to a pull request itself. */

import { ForgeError } from '@deepseek-ai/dsh-experimental-forge'
import type {
  AutoMergeRequest, BranchUpdateRequest, ChangeRequestRef, ChangeRequestSnapshot, ChangeRequestStateChange, ForgeActionFailure,
  ForgeActionProvider, ForgeFailure, ForgeRerunRequest, ForgeReviewerCandidate, ForgeReviewersProvider, ForgeReviewersRequest,
  MergeRequest,
} from '@deepseek-ai/dsh-experimental-forge'
import { AUTHENTICATION, GitHubClient, refusal } from './client.ts'
import { GhUnavailableError } from './gh.ts'
import { actionsRunOf } from './graphql.ts'
import { gitHubReviewerCandidates, requestGitHubReviews, setGitHubAutoMerge, updateGitHubBranch } from './overview.ts'
import { checkedRepository, isCommit } from './urls.ts'

/** The `gh pr` subcommand, with its flag, that makes each change of state. */
const STATE_COMMAND: Record<ChangeRequestStateChange, readonly string[]> = {
  ready: ['ready'],
  draft: ['ready', '--undo'],
  close: ['close'],
  reopen: ['reopen'],
}

/** Changes to a GitHub pull request itself: its state, merge, auto-merge, head branch, failed checks, and reviewers. */
export class GitHubActions implements ForgeActionProvider {
  readonly reviewers: ForgeReviewersProvider

  /**
   * @param client - host check and `gh` access of the provider.
   * @param readChecks - reads the complete checks of one pull request, which a rerun of its failed checks starts from.
   */
  constructor(
    private readonly client: GitHubClient,
    private readonly readChecks: (ref: ChangeRequestRef, signal: AbortSignal) => Promise<ChangeRequestSnapshot | ForgeFailure>,
  ) {
    this.reviewers = { requestReviews: this.requestReviews.bind(this), reviewerCandidates: this.reviewerCandidates.bind(this) }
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
    const failure = this.client.hostFailure(host)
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
    const failure = this.client.hostFailure(host)
    if (failure !== undefined) return { code: 'failed', message: failure.message }
    if (!isCommit(request.headSha)) throw new ForgeError(`forge-github: invalid head commit ${JSON.stringify(request.headSha)}`, 'FORGE_INVALID_ARGUMENT')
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
    const failure = this.client.hostFailure(checkedRepository(ref).host)
    if (failure !== undefined) return { code: 'failed', message: failure.message }
    return await setGitHubAutoMerge(this.client.graphql, this.client.mutate, ref, request, signal)
  }

  async updateBranch(ref: ChangeRequestRef, request: BranchUpdateRequest, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    const failure = this.client.hostFailure(checkedRepository(ref).host)
    if (failure !== undefined) return { code: 'failed', message: failure.message }
    return await updateGitHubBranch(this.client.graphql, this.client.mutate, ref, request, signal)
  }

  /**
   * Rerun every finished workflow run with a failed GitHub Actions job on the head commit through the REST API; GitHub
   * reruns its failed jobs with the jobs that depend on them. A run with a check still pending waits, as GitHub offers
   * no rerun of a run in progress. Every eligible run is tried, and a refusal of one is reported with the others' outcome.
   * Other checks name no rerun.
   */
  async rerunChecks(ref: ChangeRequestRef, request: ForgeRerunRequest, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    const { host, owner, name } = checkedRepository(ref)
    const failure = this.client.hostFailure(host)
    if (failure !== undefined) return { code: 'failed', message: failure.message }
    if (!isCommit(request.headSha)) throw new ForgeError(`forge-github: invalid head commit ${JSON.stringify(request.headSha)}`, 'FORGE_INVALID_ARGUMENT')
    const snapshot = await this.readChecks(ref, signal)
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

  private async requestReviews(
    ref: ChangeRequestRef, request: ForgeReviewersRequest, signal: AbortSignal,
  ): Promise<ForgeActionFailure | undefined> {
    const failure = this.client.hostFailure(checkedRepository(ref).host)
    if (failure !== undefined) return { code: 'failed', message: failure.message }
    return await requestGitHubReviews(this.client.graphql, this.client.mutate, ref, request, signal)
  }

  private async reviewerCandidates(
    ref: ChangeRequestRef, query: string, signal: AbortSignal,
  ): Promise<readonly ForgeReviewerCandidate[] | ForgeFailure> {
    const failure = this.client.hostFailure(checkedRepository(ref).host)
    if (failure !== undefined) return failure
    return await gitHubReviewerCandidates(this.client.graphql, ref, query, signal)
  }

  /** Run one changing `gh` command; a refusal or a `gh` that cannot start becomes a failure. */
  private async act(args: readonly string[], signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    const output = await this.client.attempt(args, signal)
    if (output instanceof GhUnavailableError) return { code: 'failed', message: output.message }
    if (output.exitCode === 0) return undefined
    const { message, status } = refusal(output)
    if (status === '409') return { code: 'stale', message }
    if (AUTHENTICATION.test(output.stderr)) return { code: 'unauthenticated', message }
    return { code: 'failed', message }
  }
}
