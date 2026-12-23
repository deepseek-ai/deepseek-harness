/** Review threads, submitted reviews, and viewed marks: the `forge:review` service. */

import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { ForgeCore } from './core.ts'
import type {
  ChangeRequestRef, ForgeActionFailure, ForgeFailure, ForgeReviewData, ForgeReviewRequest, ForgeReviewResult, ForgeReviewWrite,
  ForgeReviewWriteResult, ForgeViewedFiles, ForgeViewedRequest,
} from './types.ts'

/**
 * Review threads, submitted reviews, and viewed marks of a change request, provided as `forge:review`; a plugin that
 * lists `forge` and `forge:review` in `inject` reads it as `ctx.forge.review`. Reads and writes name the head commit
 * the caller saw; a change the host accepted is announced with `forge/review-changed`.
 */
export class ForgeReviewService extends Service {
  /**
   * @param ctx - context of the forge plugin, which owns this service.
   * @param core - state and provider calls shared with the other forge services.
   */
  constructor(ctx: Context, private readonly core: ForgeCore) {
    super(ctx, 'forge:review')
  }

  /**
   * Read the review threads of a change request at one head commit. A
   * `stale` failure polls a watched change request again as `ctx.forge.code.diff` does.
   * @param ref - change request served by a registered provider.
   * @param headSha - head commit the threads must be read at, usually the head of the displayed diff.
   * @param signal - cancellation of the read.
   * @returns the threads read at `headSha`, or why the host did not provide them; `unsupported` when the provider cannot read reviews.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge, or with
   * `signal.reason` when it aborts.
   */
  async read(ref: ChangeRequestRef, headSha: string, signal: AbortSignal): Promise<ForgeReviewData | ForgeFailure> {
    const result = await this.core.invoke(this.core.registration(ref.repository.forge), signal,
      (provider, operation) => provider.review?.read?.(ref, headSha, operation)
        ?? Promise.resolve({ code: 'unsupported', message: 'This provider does not support review reads' } as const))
    if ('code' in result) this.core.staleRead(ref, headSha, result.code)
    return result
  }

  /**
   * Write to the review threads or the pending review of a change request while its head is still `write.headSha`, then
   * poll the change request at once when it is watched, unless the provider cannot write reviews. A `stale` result polls
   * it as a stale read does; a write the host took is announced with `forge/review-changed`.
   * @param ref - change request served by a registered provider.
   * @param write - the write and the head commit the user saw.
   * @param signal - cancellation of the write.
   * @returns whether the host took the write; `unsupported` when the provider cannot write reviews, and `unknown` when the
   * outcome must be checked on the host before the write is tried again.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge, or with
   * `signal.reason` when it aborts.
   */
  async write(ref: ChangeRequestRef, write: ForgeReviewWrite, signal: AbortSignal): Promise<ForgeReviewWriteResult> {
    const result = await this.core.invoke(this.core.registration(ref.repository.forge), signal,
      (provider, operation) => provider.review?.write?.(ref, write, operation)
        ?? Promise.resolve({ ok: false, code: 'unsupported', message: 'This provider does not support review writes' } as const))
    if (!result.ok && result.code === 'stale') this.core.staleRead(ref, write.headSha, result.code)
    else if (result.ok || result.code !== 'unsupported') this.core.refresh(ref)
    if (result.ok) this.core.reviewChanged(this.ctx, ref, { kind: 'write', write: write.kind, headSha: write.headSha })
    return result
  }

  /**
   * Publish one comment or a completed review, then refresh the watched status; a publication the host took is announced
   * with `forge/review-changed`.
   * @param ref - change request served by a registered provider.
   * @param request - explicitly selected commit, comments, and review decision.
   * @param signal - request cancellation.
   * @returns a publication URL or a failure, including an unknown write outcome.
   */
  async submit(ref: ChangeRequestRef, request: ForgeReviewRequest, signal: AbortSignal): Promise<ForgeReviewResult> {
    const result = await this.core.invoke(this.core.registration(ref.repository.forge), signal,
      (provider, operation) => provider.review?.submit?.(ref, request, operation)
        ?? Promise.resolve({ ok: false, code: 'unsupported', message: 'This provider does not support review submission' } as const))
    this.core.refresh(ref)
    if (result.ok) this.core.reviewChanged(this.ctx, ref, { kind: 'submit', headSha: request.headSha })
    return result
  }

  /**
   * Read the signed-in user's viewed marks on the files of a change request at one head commit. A `stale` failure
   * polls a watched change request again as `ctx.forge.code.diff` does.
   * @param ref - change request served by a registered provider.
   * @param headSha - head commit the marks must be read at, usually the head of the displayed diff.
   * @param signal - cancellation of the read.
   * @returns the marks read at `headSha`, why the host did not provide them, or undefined when the provider keeps no
   * viewed marks.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge, or with
   * `signal.reason` when it aborts.
   */
  async viewedFiles(ref: ChangeRequestRef, headSha: string, signal: AbortSignal): Promise<ForgeViewedFiles | ForgeFailure | undefined> {
    const result = await this.core.invoke(this.core.registration(ref.repository.forge), signal,
      (provider, operation) => provider.review?.viewed === undefined
        ? Promise.resolve(undefined) : provider.review.viewed.viewedFiles(ref, headSha, operation))
    if (result !== undefined && 'code' in result) this.core.staleRead(ref, headSha, result.code)
    return result
  }

  /**
   * Set or clear the signed-in user's viewed mark on one file of a change request while its head is still
   * `request.headSha`. A `stale` failure polls a watched change request again as `ctx.forge.code.diff` does; a saved
   * mark is announced with `forge/review-changed`.
   * @param ref - change request served by a registered provider.
   * @param request - the file, its mark, and the head commit the user saw.
   * @param signal - cancellation of the request.
   * @returns undefined once the host saved the mark, or why it did not; a provider that keeps no viewed marks fails.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge, or with
   * `signal.reason` when it aborts.
   */
  async setViewed(ref: ChangeRequestRef, request: ForgeViewedRequest, signal: AbortSignal): Promise<ForgeActionFailure | undefined> {
    const failure = await this.core.invoke(this.core.registration(ref.repository.forge), signal,
      (provider, operation) => provider.review?.viewed === undefined
        ? Promise.resolve({ code: 'failed', message: 'This provider keeps no viewed marks' } as const)
        : provider.review.viewed.setViewed(ref, request, operation))
    if (failure?.code === 'stale') this.core.staleRead(ref, request.headSha, failure.code)
    if (failure === undefined) this.core.reviewChanged(this.ctx, ref, { kind: 'viewed', path: request.path, viewed: request.viewed, headSha: request.headSha })
    return failure
  }
}
