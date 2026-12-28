/** Description, activity, and comments of the GitLab provider. */

import type {
  ChangeRequestActivity, ChangeRequestDescription, ChangeRequestRef, ForgeActionFailure, ForgeDiscussionProvider, ForgeFailure,
} from '@deepseek-ai/dsh-experimental-forge'
import { z } from 'zod'
import { readActivity, withListedCommitNames } from './activity.ts'
import { GitLabClient } from './client.ts'
import { readCommits } from './commits.ts'
import { readDescription } from './description.ts'
import type { GitLabLimits } from './limits.ts'
import { mergeRequestPath } from './urls.ts'

/** Description, activity, and conversation comments of a GitLab merge request. */
export class GitLabDiscussion implements ForgeDiscussionProvider {
  /**
   * @param client - host check and GitLab access of the provider.
   * @param limits - bound on the commits read to complete the commit names of an activity.
   */
  constructor(private readonly client: GitLabClient, private readonly limits: GitLabLimits) {}

  /**
   * Read a merge request's description and labels through GraphQL.
   * @see readDescription
   */
  async readDescription(ref: ChangeRequestRef, signal: AbortSignal): Promise<ChangeRequestDescription | ForgeFailure> {
    const failure = this.client.hostFailure(ref.repository.host)
    if (failure !== undefined) return failure
    return await readDescription(this.client.api, ref, signal)
  }

  /**
   * Read a merge request's latest notes through GraphQL and its state changes through REST. An activity that names a
   * commit also reads the commit listing, which gives each commit it lists its full object name; when GitLab does not
   * answer the listing, the commits keep the abbreviated names of GitLab's notes.
   * @see readActivity
   * @see withListedCommitNames
   */
  async readActivity(ref: ChangeRequestRef, signal: AbortSignal): Promise<ChangeRequestActivity | ForgeFailure> {
    const failure = this.client.hostFailure(ref.repository.host)
    if (failure !== undefined) return failure
    const activity = await readActivity(this.client.api, ref, signal)
    if ('code' in activity || !activity.items.some(item => item.kind === 'commit')) return activity
    const listed = await readCommits(this.client.api, ref, this.limits.maxCommits, signal)
    return 'code' in listed ? activity : { ...activity, items: withListedCommitNames(activity.items, listed.commits) }
  }

  /**
   * Add a comment through one REST request that creates a note. The comment is saved once GitLab answers with the
   * note's id; an accepted request whose answer names no note is `unknown`. GitLab runs the quick actions in `body`,
   * such as `/close`, and removes them from the note.
   */
  async addComment(ref: ChangeRequestRef, body: string, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    const refused = this.client.writable(ref, null)
    if (refused !== undefined) return refused
    const written = await this.client.api.write(ref.repository.host, [
      '-X', 'POST', `${mergeRequestPath(ref)}/notes`, '--input', '-', '-H', 'Content-Type: application/json',
    ], signal, JSON.stringify({ body }))
    if (!written.ok) return written.failure
    return z.object({ id: z.number() }).safeParse(written.body).success ? undefined
      : { code: 'unknown', message: 'unexpected GitLab response to the comment' }
  }
}
