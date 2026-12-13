/** Code reads of the GitHub provider. */

import { ForgeError } from '@deepseek-ai/dsh-experimental-forge'
import type {
  ChangeRequestRef, ForgeCodeProvider, ForgeCommitList, ForgeFailure, ForgeHistoryProvider,
} from '@deepseek-ai/dsh-experimental-forge'
import { GitHubClient, parseJson } from './client.ts'
import { listCommits } from './commits.ts'
import { readComparison } from './compare.ts'
import { mapPullRequestCommitsResponse, PULL_REQUEST_COMMITS_QUERY } from './graphql.ts'
import type { GitHubLimits } from './limits.ts'
import { checkedRepository, isCommit } from './urls.ts'

/** Reads of a GitHub pull request's code: its diff, commits, comparisons, and files. */
export class GitHubCode implements ForgeCodeProvider {
  readonly history: ForgeHistoryProvider

  /**
   * @param client - host check and `gh` access of the provider.
   * @param limits - bound on listed commits.
   */
  constructor(private readonly client: GitHubClient, private readonly limits: GitHubLimits) {
    this.history = { commits: this.commits.bind(this), compare: this.compare.bind(this) }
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
    const failure = this.client.hostFailure(host)
    if (failure !== undefined) return failure
    if (!isCommit(headSha)) throw new ForgeError(`forge-github: invalid head commit ${JSON.stringify(headSha)}`, 'FORGE_INVALID_ARGUMENT')
    if (base !== undefined && !isCommit(base)) throw new ForgeError(`forge-github: invalid base commit ${JSON.stringify(base)}`, 'FORGE_INVALID_ARGUMENT')
    const compare = async (from: string, operation: AbortSignal): Promise<string | ForgeFailure> =>
      await readComparison(async (args, inner) => await this.client.read(args, inner), ref.repository, from, headSha, operation)
    const speculation = new AbortController()
    const early = base === undefined ? undefined : { base, patch: compare(base, AbortSignal.any([signal, speculation.signal])) }
    // The early comparison is observed here, so a cancelled or unused one never rejects unhandled.
    const settled = early?.patch.then(() => undefined, () => undefined)
    const discard = async (): Promise<void> => {
      speculation.abort()
      await settled
    }
    try {
      const output = await this.client.read([
        'api', 'graphql', '--hostname', host,
        '-f', `query=${PULL_REQUEST_COMMITS_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${ref.number}`,
      ], signal)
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
    const failure = this.client.hostFailure(host)
    if (failure !== undefined) return failure
    if (!isCommit(commit)) throw new ForgeError(`forge-github: invalid commit ${JSON.stringify(commit)}`, 'FORGE_INVALID_ARGUMENT')
    return await this.client.read([
      'api', '--hostname', host, '-H', 'Accept: application/vnd.github.raw+json',
      `repos/${owner}/${name}/contents/${encodedPath(path)}?ref=${commit}`,
    ], signal)
  }

  fileUrl(ref: ChangeRequestRef, commit: string, path: string): string {
    const { host, owner, name } = ref.repository
    return `https://${host}/${owner}/${name}/blob/${commit}/${encodedPath(path)}`
  }

  /**
   * Find the merge base through the compare API. The request names the second page of one commit per page, which
   * carries the merge base but not the changed files GitHub lists only on the first page.
   */
  async mergeBase(ref: ChangeRequestRef, base: string, head: string, signal: AbortSignal): Promise<string | ForgeFailure> {
    const { host, owner, name } = checkedRepository(ref)
    const failure = this.client.hostFailure(host)
    if (failure !== undefined) return failure
    for (const commit of [base, head]) {
      if (!isCommit(commit)) throw new ForgeError(`forge-github: invalid commit ${JSON.stringify(commit)}`, 'FORGE_INVALID_ARGUMENT')
    }
    const output = await this.client.read([
      'api', '--hostname', host, '--jq', '.merge_base_commit.sha', `repos/${owner}/${name}/compare/${base}...${head}?page=2&per_page=1`,
    ], signal)
    if (typeof output !== 'string') return output
    const commit = output.trim()
    return isCommit(commit) ? commit.toLowerCase() : { code: 'unavailable', message: 'unexpected GitHub response to the merge base read' }
  }

  /** List the pull request's commits through GraphQL, at most `maxCommits`, all read at one head. */
  private async commits(ref: ChangeRequestRef, signal: AbortSignal): Promise<ForgeCommitList | ForgeFailure> {
    const { host } = checkedRepository(ref)
    const failure = this.client.hostFailure(host)
    if (failure !== undefined) return failure
    return await listCommits(this.client.graphql, ref, this.limits.maxCommits, signal)
  }

  /** Read the changes between two commits through the compare API in its diff form. */
  private async compare(ref: ChangeRequestRef, base: string, head: string, signal: AbortSignal): Promise<string | ForgeFailure> {
    const failure = this.client.hostFailure(checkedRepository(ref).host)
    if (failure !== undefined) return failure
    return await readComparison(async (args, operation) => await this.client.read(args, operation), ref.repository, base, head, signal)
  }
}

/** A repository path with each segment percent-encoded, for an API path or a web URL. */
function encodedPath(path: string): string {
  return path.split('/').map(segment => encodeURIComponent(segment)).join('/')
}
