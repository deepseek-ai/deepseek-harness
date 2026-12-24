/** Description, activity, and comments of the GitHub provider. */

import type {
  ChangeRequestActivity, ChangeRequestDescription, ChangeRequestRef, ForgeActionFailure, ForgeDiscussionProvider, ForgeFailure,
} from '@deepseek-ai/dsh-experimental-forge'
import { readActivity } from './activity.ts'
import { AUTHENTICATION, GitHubClient, parseJson, refusal } from './client.ts'
import { readDescription } from './description.ts'
import { GhUnavailableError } from './gh.ts'
import type { GhOutput } from './gh.ts'
import { REFUSED } from './mutation.ts'
import { checkedRepository } from './urls.ts'

/** Description, activity, and conversation comments of a GitHub pull request. */
export class GitHubDiscussion implements ForgeDiscussionProvider {
  /**
   * @param client - host check and `gh` access of the provider.
   */
  constructor(private readonly client: GitHubClient) {}

  /**
   * Read a pull request's description and labels through GraphQL.
   * @see readDescription
   */
  async readDescription(ref: ChangeRequestRef, signal: AbortSignal): Promise<ChangeRequestDescription | ForgeFailure> {
    const failure = this.client.hostFailure(ref.repository.host)
    if (failure !== undefined) return failure
    return await readDescription(this.client.graphql, ref, signal)
  }

  /**
   * Read the latest entries of a pull request's timeline through one GraphQL request.
   * @see readActivity
   */
  async readActivity(ref: ChangeRequestRef, signal: AbortSignal): Promise<ChangeRequestActivity | ForgeFailure> {
    const failure = this.client.hostFailure(ref.repository.host)
    if (failure !== undefined) return failure
    return await readActivity(this.client.graphql, ref, signal)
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
    const failure = this.client.hostFailure(host)
    if (failure !== undefined) return { code: 'failed', message: failure.message }
    signal.throwIfAborted()
    let output: GhOutput
    try {
      output = await this.client.gh(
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
}

/** Whether a REST answer is a saved issue comment, which GitHub returns with its numeric id. */
function isSavedComment(body: unknown): boolean {
  return typeof body === 'object' && body !== null && 'id' in body && typeof body.id === 'number'
}
