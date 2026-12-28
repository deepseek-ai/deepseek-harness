/** Host check and GitLab access shared by the GitLab provider and its domain classes. */

import { ForgeError } from '@deepseek-ai/dsh-experimental-forge'
import type { ChangeRequestRef, ForgeActionFailure, ForgeFailure } from '@deepseek-ai/dsh-experimental-forge'
import { GitLabApi } from './api.ts'
import { isCommit } from './diff.ts'
import type { GlabRunner } from './glab.ts'

/** Host check and GitLab access that the GitLab provider and its domain classes share. */
export class GitLabClient {
  /** Lowercase host names the provider serves. */
  readonly hosts: readonly string[]
  /** GitLab REST and GraphQL access through `glab`. */
  readonly api: GitLabApi
  private readonly served: ReadonlySet<string>

  /**
   * @param glab - runner that executes `glab` on the host.
   * @param hosts - host names the provider serves, such as `gitlab.com` and self-managed hosts.
   */
  constructor(glab: GlabRunner, hosts: readonly string[]) {
    this.api = new GitLabApi(glab)
    this.hosts = [...new Set(hosts.map(host => host.toLowerCase()))]
    this.served = new Set(this.hosts)
  }

  /**
   * Whether the provider serves a host a URL names.
   * @param host - host name as the URL parser returned it.
   * @returns whether `host` is one of {@link GitLabClient.hosts}.
   */
  serves(host: string): boolean {
    return this.served.has(host)
  }

  /**
   * Refuse a write to a host this provider does not serve.
   * @param ref - change request the write names.
   * @param headSha - head commit the write names, or null when it names none.
   * @returns a `failed` refusal, or undefined when the provider serves the change request's host.
   * @throws ForgeError `FORGE_INVALID_ARGUMENT` when `headSha` is given and is not a full commit object name, which
   * callers check before they write.
   */
  writable(ref: ChangeRequestRef, headSha: string | null): ForgeActionFailure | undefined {
    const failure = this.hostFailure(ref.repository.host)
    if (failure !== undefined) return { code: 'failed', message: failure.message }
    if (headSha !== null && !isCommit(headSha)) throw new ForgeError(`forge-gitlab: invalid head commit ${JSON.stringify(headSha)}`, 'FORGE_INVALID_ARGUMENT')
    return undefined
  }

  /**
   * The failure of a host this provider does not serve.
   * @param host - host a call names, in any case.
   * @returns an `unavailable` failure, or undefined when the provider serves `host`.
   */
  hostFailure(host: string): ForgeFailure | undefined {
    return this.served.has(host.toLowerCase()) ? undefined : {
      code: 'unavailable',
      message: `forge-gitlab does not serve ${host}; add it to the provider's hosts setting`,
    }
  }
}
