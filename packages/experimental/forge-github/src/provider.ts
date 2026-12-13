/** GitHub implementation of the forge provider contract. */

import type { ChangeRequestRef, ForgeFailure, ForgeProvider, ForgeReadiness, ForgeRepository } from '@deepseek-ai/dsh-experimental-forge'
import { firstLine, GitHubClient, parseJson, responseFailure, startFailure } from './client.ts'
import { GhMissingError, GhUnavailableError } from './gh.ts'
import type { GhRunner } from './gh.ts'
import { hasGraphqlFields, HEAD_QUERY, mapHeadResponse } from './graphql.ts'
import type { GitHubLimits } from './limits.ts'
import { parsePullRequestUrl, parseRemoteUrl } from './urls.ts'
import { GitHubActions } from './actions-provider.ts'
import { GitHubCode } from './code-provider.ts'
import { GitHubDiscussion } from './discussion-provider.ts'
import { GitHubReview } from './review-provider.ts'
import { GitHubStatus } from './status-provider.ts'
import { GitHubViewer } from './viewer-provider.ts'

export type { GitHubLimits } from './limits.ts'

/** Reads GitHub and GitHub Enterprise pull requests through a `gh` runner. */
export class GitHubProvider implements ForgeProvider {
  readonly forge = 'github'
  readonly hosts: readonly string[]
  readonly label = 'GitHub'
  readonly changeRequestNoun = 'pull-request'
  readonly status: GitHubStatus
  readonly actions: GitHubActions
  readonly code: GitHubCode
  readonly review: GitHubReview
  readonly discussion: GitHubDiscussion
  readonly viewer: GitHubViewer
  private readonly client: GitHubClient

  /**
   * @param gh - runner that executes `gh` on the host.
   * @param hosts - host names this provider serves, such as `github.com` and Enterprise hosts.
   * @param limits - bounds on retained check and review bytes, counted and read review threads, pull requests per snapshot
   * query and per brief query, listed commits, listed viewed files, and listed viewer pull requests.
   */
  constructor(gh: GhRunner, hosts: readonly string[], limits: GitHubLimits) {
    this.client = new GitHubClient(gh, hosts)
    this.hosts = this.client.hosts
    this.status = new GitHubStatus(this.client, limits)
    this.actions = new GitHubActions(this.client, async (ref, signal) => await this.status.fetchChecks(ref, signal))
    this.code = new GitHubCode(this.client, limits)
    this.review = new GitHubReview(this.client, limits)
    this.discussion = new GitHubDiscussion(this.client)
    this.viewer = new GitHubViewer(this.client, limits)
  }

  repositoryFromRemote(url: string): ForgeRepository | undefined {
    const location = parseRemoteUrl(url)
    if (location === undefined || !this.client.serves(location.host)) return undefined
    return { forge: this.forge, ...location }
  }

  changeRequestFromUrl(url: string): ChangeRequestRef | undefined {
    const parsed = parsePullRequestUrl(url)
    if (parsed === undefined || !this.client.serves(parsed.host)) return undefined
    return { repository: { forge: this.forge, host: parsed.host, owner: parsed.owner, name: parsed.name }, number: parsed.number }
  }

  changeRequestUrl(ref: ChangeRequestRef): string {
    const { host, owner, name } = ref.repository
    return `https://${host}/${owner}/${name}/pull/${ref.number}`
  }

  async findByHead(repository: ForgeRepository, branch: string, signal: AbortSignal): Promise<readonly ChangeRequestRef[] | ForgeFailure> {
    const failure = this.client.hostFailure(repository.host)
    if (failure !== undefined) return failure
    const output = await this.client.attempt([
      'api', 'graphql', '--hostname', repository.host,
      '-f', `query=${HEAD_QUERY}`, '-f', `owner=${repository.owner}`, '-f', `name=${repository.name}`, '-f', `branch=${branch}`,
    ], signal)
    if (output instanceof GhUnavailableError) return startFailure(output)
    const body = parseJson(output.stdout)
    if (!hasGraphqlFields(body)) {
      const refused = responseFailure(output, body)
      return { code: refused.code, message: `forge-github: head branch lookup failed: ${refused.message}` }
    }
    return mapHeadResponse(body, repository, branch)
  }

  async readiness(host: string, signal: AbortSignal): Promise<ForgeReadiness> {
    const failure = this.client.hostFailure(host)
    if (failure !== undefined) return { state: 'unavailable', message: failure.message, signIn: null }
    try {
      const output = await this.client.gh(['auth', 'status', '--hostname', host], signal)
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
}
