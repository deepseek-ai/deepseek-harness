/** Changes the GitLab provider makes to a merge request itself. */

import type {
  AutoMergeRequest, BranchUpdateRequest, ChangeRequestRef, ChangeRequestSnapshot, ChangeRequestStateChange, ForgeActionFailure,
  ForgeActionProvider, ForgeFailure, ForgeRerunRequest, ForgeReviewerCandidate, ForgeReviewersProvider, ForgeReviewersRequest,
  MergeRequest,
} from '@deepseek-ai/dsh-experimental-forge'
import { GitLabClient } from './client.ts'
import { gitLabReviewerCandidates, requestGitLabReviews, rerunGitLabChecks, setGitLabAutoMerge, updateGitLabBranch } from './overview.ts'
import { checkedProject, mergeRequestPath } from './urls.ts'

/** The GraphQL mutation, with the input field it sets, that makes each change of state. */
const STATE_MUTATION: Record<ChangeRequestStateChange, readonly [mutation: string, input: string]> = {
  ready: ['mergeRequestSetDraft', 'draft: false'],
  draft: ['mergeRequestSetDraft', 'draft: true'],
  close: ['mergeRequestUpdate', 'state: CLOSED'],
  reopen: ['mergeRequestUpdate', 'state: OPEN'],
}

/** Changes to a GitLab merge request itself: its state, merge, automatic merge, head branch, failed jobs, and reviewers. */
export class GitLabActions implements ForgeActionProvider {
  readonly reviewers: ForgeReviewersProvider

  /* jscpd:ignore-start -- the GitLab and GitHub providers build this group the same way; no package below both holds provider classes. */
  /**
   * @param client - host check and GitLab access of the provider.
   * @param readChecks - reads the complete checks of one merge request, which a retry of its failed jobs starts from.
   */
  constructor(
    private readonly client: GitLabClient,
    private readonly readChecks: (ref: ChangeRequestRef, signal: AbortSignal) => Promise<ChangeRequestSnapshot | ForgeFailure>,
  ) {
    this.reviewers = { requestReviews: this.requestReviews.bind(this), reviewerCandidates: this.reviewerCandidates.bind(this) }
  }

  /** Mark a draft merge request ready through the GraphQL `mergeRequestSetDraft` mutation; a ready one stays ready. */
  async markReady(ref: ChangeRequestRef, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    return await this.changeState(ref, 'ready', signal)
  }
  /* jscpd:ignore-end */

  /**
   * Change a merge request's state through GraphQL: its draft flag with `mergeRequestSetDraft`, and closing and
   * reopening with `mergeRequestUpdate`.
   */
  async changeState(ref: ChangeRequestRef, change: ChangeRequestStateChange, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    const refused = this.client.writable(ref, null)
    if (refused !== undefined) return refused
    const [mutation, input] = STATE_MUTATION[change]
    const query = `mutation($path: ID!, $iid: String!) { ${mutation}(input: { projectPath: $path, iid: $iid, ${input} }) { errors } }`
    const variables = { path: checkedProject(ref), iid: String(ref.number) }
    const written = await this.client.api.mutate(ref.repository.host, query, variables, mutation, signal)
    return 'ok' in written ? undefined : written
  }

  /**
   * Merge through the REST merge endpoint with `sha` set to the confirmed head, so GitLab refuses with HTTP 409 once
   * the head moved; the method chooses squashing, and the merge request's own setting decides whether GitLab deletes the
   * head branch.
   */
  async merge(ref: ChangeRequestRef, request: MergeRequest, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    const refused = this.client.writable(ref, request.headSha)
    if (refused !== undefined) return refused
    const written = await this.client.api.write(ref.repository.host, [
      '-X', 'PUT', `${mergeRequestPath(ref)}/merge`, '-f', `sha=${request.headSha}`, '-F', `squash=${request.method === 'squash'}`,
    ], signal)
    if (written.ok) return undefined
    return written.status === 409 ? { code: 'stale', message: written.failure.message } : written.failure
  }

  /**
   * Turn the automatic merge on through the GraphQL `mergeRequestAccept` mutation at the confirmed head, or off through
   * REST `cancel_auto_merge`.
   * @see setGitLabAutoMerge
   */
  async setAutoMerge(ref: ChangeRequestRef, request: AutoMergeRequest, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    return this.client.writable(ref, request.enabled ? request.headSha : null)
      ?? await setGitLabAutoMerge(this.client.api, ref, request, signal)
  }

  async updateBranch(ref: ChangeRequestRef, request: BranchUpdateRequest, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    return this.client.writable(ref, request.headSha) ?? await updateGitLabBranch(this.client.api, ref, request, signal)
  }

  /**
   * Retry the failed jobs of the head pipeline once none of its jobs is pending.
   * @see rerunGitLabChecks
   */
  async rerunChecks(ref: ChangeRequestRef, request: ForgeRerunRequest, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    const read = async (): Promise<ChangeRequestSnapshot | ForgeFailure> => await this.readChecks(ref, signal)
    return this.client.writable(ref, request.headSha) ?? await rerunGitLabChecks(this.client.api, read, ref, request, signal)
  }

  private async requestReviews(
    ref: ChangeRequestRef, request: ForgeReviewersRequest, signal: AbortSignal,
  ): Promise<ForgeActionFailure | undefined> {
    return this.client.writable(ref, null) ?? await requestGitLabReviews(this.client.api, ref, request, signal)
  }

  private async reviewerCandidates(
    ref: ChangeRequestRef, query: string, signal: AbortSignal,
  ): Promise<readonly ForgeReviewerCandidate[] | ForgeFailure> {
    const failure = this.client.hostFailure(ref.repository.host)
    if (failure !== undefined) return failure
    return await gitLabReviewerCandidates(this.client.api, ref, query, signal)
  }
}
