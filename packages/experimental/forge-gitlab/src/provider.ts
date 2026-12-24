/** GitLab implementation of the forge provider contract, read and written through the GitLab CLI on the host. */

import type { ChangeRequestRef, ForgeFailure, ForgeProvider, ForgeReadiness, ForgeRepository } from '@deepseek-ai/dsh-experimental-forge'
import { z } from 'zod'
import { GitLabClient } from './client.ts'
import type { GlabRunner } from './glab.ts'
import type { GitLabLimits } from './limits.ts'
import { checkedProject, parseMergeRequestUrl, parseRemoteUrl, repositoryOf } from './urls.ts'
import { GitLabActions } from './actions-provider.ts'
import { GitLabCode } from './code-provider.ts'
import { GitLabDiscussion } from './discussion-provider.ts'
import { GitLabReview } from './review-provider.ts'
import { GitLabStatus } from './status-provider.ts'
import { GitLabViewer } from './viewer-provider.ts'

/** Open merge requests a head lookup returns. */
const HEAD_LOOKUP = 20

export type { GitLabLimits } from './limits.ts'

/** Reads and writes GitLab.com and self-managed GitLab merge requests through a `glab` runner. */
export class GitLabProvider implements ForgeProvider {
  readonly forge = 'gitlab'
  readonly hosts: readonly string[]
  readonly label = 'GitLab'
  readonly changeRequestNoun = 'merge-request'
  readonly status: GitLabStatus
  readonly actions: GitLabActions
  readonly code: GitLabCode
  readonly review: GitLabReview
  readonly discussion: GitLabDiscussion
  readonly viewer: GitLabViewer
  private readonly client: GitLabClient

  /**
   * @param glab - runner that executes `glab` on the host.
   * @param hosts - host names this provider serves, such as `gitlab.com` and self-managed hosts.
   * @param limits - read and cache bounds.
   * @param probed - runs once a readiness probe has answered or failed.
   */
  constructor(glab: GlabRunner, hosts: readonly string[], limits: GitLabLimits, private readonly probed: () => void = () => {}) {
    this.client = new GitLabClient(glab, hosts)
    this.hosts = this.client.hosts
    this.status = new GitLabStatus(this.client, limits)
    this.actions = new GitLabActions(this.client, async (ref, signal) => await this.status.fetchChecks(ref, signal))
    this.code = new GitLabCode(this.client, limits)
    this.review = new GitLabReview(this.client, limits)
    this.discussion = new GitLabDiscussion(this.client, limits)
    this.viewer = new GitLabViewer(this.client)
  }

  repositoryFromRemote(url: string): ForgeRepository | undefined {
    const location = parseRemoteUrl(url)
    return location === undefined || !this.client.serves(location.host) ? undefined : repositoryOf(location)
  }

  changeRequestFromUrl(url: string): ChangeRequestRef | undefined {
    const parsed = parseMergeRequestUrl(url)
    if (parsed === undefined || !this.client.serves(parsed.host)) return undefined
    return { repository: repositoryOf(parsed), number: parsed.number }
  }

  changeRequestUrl(ref: ChangeRequestRef): string {
    const { host, owner, name } = ref.repository
    return `https://${host}/${owner}/${name}/-/merge_requests/${ref.number}`
  }

  async findByHead(repository: ForgeRepository, branch: string, signal: AbortSignal): Promise<readonly ChangeRequestRef[] | ForgeFailure> {
    const failure = this.client.hostFailure(repository.host)
    if (failure !== undefined) return failure
    const project = encodeURIComponent(checkedProject({ repository, number: 1 }))
    const [settings, listing] = await Promise.all([
      this.client.api.rest(repository.host, `projects/${project}`, signal),
      this.client.api.rest(repository.host, `projects/${project}/merge_requests?state=opened&source_branch=${encodeURIComponent(branch)}`
        + `&order_by=created_at&sort=desc&per_page=${HEAD_LOOKUP}`, signal),
    ])
    const refused = ({ code, message }: ForgeFailure): ForgeFailure => ({ code, message: `forge-gitlab: head branch lookup failed: ${message}` })
    if (!settings.ok) return refused(settings.failure)
    if (!listing.ok) return refused(listing.failure)
    const defaults = z.object({ default_branch: z.string().nullable() }).safeParse(settings.body)
    const requests = z.array(z.object({ iid: z.number(), source_project_id: z.number(), target_project_id: z.number() }))
      .safeParse(listing.body)
    if (!defaults.success || !requests.success) {
      return { code: 'unavailable', message: 'forge-gitlab: unexpected GitLab response to the head branch lookup' }
    }
    if (defaults.data.default_branch === branch) return []
    return requests.data.filter(request => request.source_project_id === request.target_project_id)
      .map(request => ({ repository, number: request.iid }))
  }

  async readiness(host: string, signal: AbortSignal): Promise<ForgeReadiness> {
    try {
      return await this.probe(host, signal)
    } finally {
      this.probed()
    }
  }

  private async probe(host: string, signal: AbortSignal): Promise<ForgeReadiness> {
    const failure = this.client.hostFailure(host)
    if (failure !== undefined) return { state: 'unavailable', message: failure.message, signIn: null }
    const read = await this.client.api.rest(host, 'user', signal)
    if (read.ok) return { state: 'ready', message: null, signIn: null }
    if (read.failure.code === 'unauthenticated') {
      return { state: 'unauthenticated', message: read.failure.message, signIn: { command: `glab auth login --hostname ${host}` } }
    }
    if (read.failure.code === 'tool-missing') return { state: 'tool-missing', message: read.failure.message, signIn: null }
    return { state: 'unavailable', message: read.failure.message, signIn: null }
  }
}
