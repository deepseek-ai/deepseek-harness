/** Description, activity, and conversation comments: the `forge:discussion` service. */

import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { ForgeCore } from './core.ts'
import type {
  ChangeRequestActivity, ChangeRequestDescription, ChangeRequestRef, ForgeActionFailure, ForgeFailure,
} from './types.ts'

/**
 * Description, activity, and conversation comments of a change request, provided as `forge:discussion`; a plugin that
 * lists `forge` and `forge:discussion` in `inject` reads it as `ctx.forge.discussion`.
 */
export class ForgeDiscussionService extends Service {
  /**
   * @param ctx - context of the forge plugin, which owns this service.
   * @param core - state and provider calls shared with the other forge services.
   */
  constructor(ctx: Context, private readonly core: ForgeCore) {
    super(ctx, 'forge:discussion')
  }

  /**
   * Read the description and labels of a change request.
   * @param ref - change request served by a registered provider.
   * @param signal - cancellation of the read.
   * @returns the description, or why the host did not provide it; `unsupported` when the provider reads no descriptions.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge, or with
   * `signal.reason` when it aborts.
   */
  async readDescription(ref: ChangeRequestRef, signal: AbortSignal): Promise<ChangeRequestDescription | ForgeFailure> {
    return await this.core.invoke(this.core.registration(ref.repository.forge), signal,
      (provider, operation) => provider.discussion?.readDescription?.(ref, operation)
        ?? Promise.resolve({ code: 'unsupported', message: 'This provider does not read descriptions' } as const))
  }

  /**
   * Read the activity of a change request: its comments, submitted reviews, commits, and changes of state.
   * @param ref - change request served by a registered provider.
   * @param signal - cancellation of the read.
   * @returns the activity, or why the host did not provide it; `unsupported` when the provider reads no activity.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge, or with
   * `signal.reason` when it aborts.
   */
  async readActivity(ref: ChangeRequestRef, signal: AbortSignal): Promise<ChangeRequestActivity | ForgeFailure> {
    return await this.core.invoke(this.core.registration(ref.repository.forge), signal,
      (provider, operation) => provider.discussion?.readActivity?.(ref, operation)
        ?? Promise.resolve({ code: 'unsupported', message: 'This provider does not read activity' } as const))
  }

  /**
   * Add a comment to a change request's conversation, then poll it at once when it is watched.
   * @param ref - change request served by a registered provider.
   * @param body - Markdown source of the comment.
   * @param signal - cancellation of the request.
   * @returns undefined once the host saved the comment, or why it did not; a provider that adds no comments fails.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge, or with
   * `signal.reason` when it aborts.
   */
  async addComment(ref: ChangeRequestRef, body: string, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    return await this.core.act(ref, signal, provider => provider.discussion?.addComment?.bind(provider.discussion), 'adds no comments',
      (action, operation) => action(ref, body, operation))
  }
}
