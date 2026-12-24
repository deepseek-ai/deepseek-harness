/** Code reads of the GitLab provider. */

import { ForgeError } from '@deepseek-ai/dsh-experimental-forge'
import type {
  ChangeRequestRef, ForgeCodeProvider, ForgeCommitList, ForgeFailure, ForgeHistoryProvider,
} from '@deepseek-ai/dsh-experimental-forge'
import { GitLabClient } from './client.ts'
import { readCommits } from './commits.ts'
import { comparePatch, fileTextOf, isCommit, mergeBaseOf, newestVersion, versionPatch } from './diff.ts'
import type { GitLabLimits } from './limits.ts'
import { encodedPath } from './urls.ts'

/** Reads of a GitLab merge request's code: its diff, commits, comparisons, and files. */
export class GitLabCode implements ForgeCodeProvider {
  readonly history: ForgeHistoryProvider

  /**
   * @param client - host check and GitLab access of the provider.
   * @param limits - bound on listed commits.
   */
  constructor(private readonly client: GitLabClient, private readonly limits: GitLabLimits) {
    this.history = { commits: this.commits.bind(this), compare: this.compare.bind(this) }
  }

  /**
   * Read the patch of the newest diff version, which GitLab records for every push, once it is at `headSha`; `base` is
   * not needed because the version names its own merge base.
   */
  async diff(ref: ChangeRequestRef, headSha: string, signal: AbortSignal): Promise<string | ForgeFailure> {
    const failure = this.client.hostFailure(ref.repository.host)
    if (failure !== undefined) return failure
    if (!isCommit(headSha)) throw new ForgeError(`forge-gitlab: invalid head commit ${JSON.stringify(headSha)}`, 'FORGE_INVALID_ARGUMENT')
    const version = await newestVersion(this.client.api, ref, headSha, signal)
    if ('code' in version) return version
    const readText = async (commit: string, path: string): Promise<string | ForgeFailure> =>
      await fileTextOf(this.client.api, ref, commit, path, signal)
    return await versionPatch(this.client.api, ref, version, readText, signal)
  }

  async fileText(ref: ChangeRequestRef, commit: string, path: string, signal: AbortSignal): Promise<string | ForgeFailure> {
    const failure = this.client.hostFailure(ref.repository.host)
    if (failure !== undefined) return failure
    if (!isCommit(commit)) throw new ForgeError(`forge-gitlab: invalid commit ${JSON.stringify(commit)}`, 'FORGE_INVALID_ARGUMENT')
    return await fileTextOf(this.client.api, ref, commit, path, signal)
  }

  fileUrl(ref: ChangeRequestRef, commit: string, path: string): string {
    const { host, owner, name } = ref.repository
    return `https://${host}/${owner}/${name}/-/blob/${commit}/${encodedPath(path)}`
  }

  async mergeBase(ref: ChangeRequestRef, base: string, head: string, signal: AbortSignal): Promise<string | ForgeFailure> {
    const failure = this.client.hostFailure(ref.repository.host)
    if (failure !== undefined) return failure
    if (!isCommit(base) || !isCommit(head)) throw new ForgeError(`forge-gitlab: invalid commits ${JSON.stringify(`${base}..${head}`)}`, 'FORGE_INVALID_ARGUMENT')
    return await mergeBaseOf(this.client.api, ref, base, head, signal)
  }

  private async commits(ref: ChangeRequestRef, signal: AbortSignal): Promise<ForgeCommitList | ForgeFailure> {
    const failure = this.client.hostFailure(ref.repository.host)
    if (failure !== undefined) return failure
    return await readCommits(this.client.api, ref, this.limits.maxCommits, signal)
  }

  private async compare(ref: ChangeRequestRef, base: string, head: string, signal: AbortSignal): Promise<string | ForgeFailure> {
    const failure = this.client.hostFailure(ref.repository.host)
    if (failure !== undefined) return failure
    if (!isCommit(base) || !isCommit(head)) throw new ForgeError(`forge-gitlab: invalid commits ${JSON.stringify(`${base}..${head}`)}`, 'FORGE_INVALID_ARGUMENT')
    const readText = async (commit: string, path: string): Promise<string | ForgeFailure> =>
      await fileTextOf(this.client.api, ref, commit, path, signal)
    return await comparePatch(this.client.api, ref, base, head, readText, signal)
  }
}
