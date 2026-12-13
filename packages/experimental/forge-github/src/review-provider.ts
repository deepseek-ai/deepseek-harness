/** Review reads and writes of the GitHub provider. */

import { ForgeError } from '@deepseek-ai/dsh-experimental-forge'
import type {
  ChangeRequestRef, ForgeActionFailure, ForgeFailure, ForgeReviewData, ForgeReviewProvider, ForgeReviewRequest, ForgeReviewResult,
  ForgeReviewWrite, ForgeReviewWriteResult, ForgeViewedFiles, ForgeViewedProvider, ForgeViewedRequest,
} from '@deepseek-ai/dsh-experimental-forge'
import { GitHubClient } from './client.ts'
import type { GitHubLimits } from './limits.ts'
import { writeGitHubReview } from './review-writes.ts'
import { submitGitHubReview } from './review.ts'
import { readReviewThreads } from './threads.ts'
import { checkedRepository, isCommit } from './urls.ts'
import { readViewed, writeViewed } from './viewed.ts'

/** Review threads, submitted reviews, and viewed marks of a GitHub pull request. */
export class GitHubReview implements ForgeReviewProvider {
  readonly viewed: ForgeViewedProvider

  /**
   * @param client - host check and `gh` access of the provider.
   * @param limits - bounds on retained review bytes, read review threads, and listed viewed files.
   */
  constructor(private readonly client: GitHubClient, private readonly limits: GitHubLimits) {
    this.viewed = { viewedFiles: this.viewedFiles.bind(this), setViewed: this.setViewed.bind(this) }
  }

  /**
   * Read the review threads of a pull request at `headSha` through GraphQL, each page naming the head it was read at.
   * @see readReviewThreads
   */
  async readReview(ref: ChangeRequestRef, headSha: string, signal: AbortSignal): Promise<ForgeReviewData | ForgeFailure> {
    const failure = this.client.hostFailure(ref.repository.host)
    if (failure !== undefined) return failure
    if (!isCommit(headSha)) throw new ForgeError(`forge-github: invalid head commit ${JSON.stringify(headSha)}`, 'FORGE_INVALID_ARGUMENT')
    return await readReviewThreads(this.client.graphql, ref, headSha, this.limits, signal)
  }

  /**
   * Write to the review threads or the pending review of a pull request through GraphQL mutations after a check of its head.
   * @see writeGitHubReview
   */
  async writeReview(ref: ChangeRequestRef, write: ForgeReviewWrite, signal: AbortSignal): Promise<ForgeReviewWriteResult> {
    const failure = this.client.hostFailure(ref.repository.host)
    if (failure !== undefined) return { ok: false, code: 'failed', message: failure.message }
    if (!isCommit(write.headSha)) throw new ForgeError(`forge-github: invalid head commit ${JSON.stringify(write.headSha)}`, 'FORGE_INVALID_ARGUMENT')
    return await writeGitHubReview(this.client.graphql, this.client.gh, ref, write, signal)
  }

  async submitReview(ref: ChangeRequestRef, request: ForgeReviewRequest, signal: AbortSignal): Promise<ForgeReviewResult> {
    const failure = this.client.hostFailure(ref.repository.host)
    if (failure !== undefined) return { ok: false, code: 'failed', message: failure.message }
    return await submitGitHubReview(this.client.gh, ref, request, signal)
  }

  /** Read the viewer's viewed marks through GraphQL, at most `maxViewedFiles`, every page at `headSha`. */
  private async viewedFiles(ref: ChangeRequestRef, headSha: string, signal: AbortSignal): Promise<ForgeViewedFiles | ForgeFailure> {
    const failure = this.client.hostFailure(checkedRepository(ref).host)
    if (failure !== undefined) return failure
    return await readViewed(this.client.graphql, ref, headSha, this.limits.maxViewedFiles, signal)
  }

  /** Set or clear the viewer's mark with `markFileAsViewed` or `unmarkFileAsViewed` after confirming the head. */
  private async setViewed(
    ref: ChangeRequestRef, request: ForgeViewedRequest, signal: AbortSignal,
  ): Promise<ForgeActionFailure | undefined> {
    const failure = this.client.hostFailure(checkedRepository(ref).host)
    if (failure !== undefined) return { code: 'failed', message: failure.message }
    return await writeViewed(this.client.graphql, this.client.mutate, ref, request, signal)
  }
}
