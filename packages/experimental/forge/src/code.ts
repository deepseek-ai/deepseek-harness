/** Reads of a change request's code: the `forge:code` service. */

import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { ForgeCore } from './core.ts'
import { changeRequestKey } from './keys.ts'
import type {
  ChangeRequestRef, ForgeCommitList, ForgeFailure,
} from './types.ts'

/**
 * Reads of a change request's code: its diff, its commits, the changes between two commits, and the text of its
 * files. Provided as `forge:code`; a plugin that lists `forge` and `forge:code` in `inject` reads it as
 * `ctx.forge.code`.
 */
export class ForgeCodeService extends Service {
  /**
   * @param ctx - context of the forge plugin, which owns this service.
   * @param core - state and provider calls shared with the other forge services.
   */
  constructor(ctx: Context, private readonly core: ForgeCore) {
    super(ctx, 'forge:code')
  }

  /**
   * Read the changes of a change request at one head commit as its host
   * computes them. The first `stale` failure at a head commit polls a watched
   * change request again at once, so its next status names the current head;
   * later stale reads at the same commit wait for the regular poll, which
   * bounds the reads while the host's answers disagree. When the latest status of a watched change request names
   * `headSha`, its `baseSha` goes to the provider, which may then read the patch while it confirms the head.
   * @param ref - change request served by a registered provider.
   * @param headSha - head commit the patch must describe, usually the head of the latest status.
   * @param signal - cancellation of the read.
   * @returns one unified patch with `a/` and `b/` path prefixes, or why the host did not provide it at `headSha`.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge, or with
   * `signal.reason` when it aborts.
   */
  async diff(ref: ChangeRequestRef, headSha: string, signal: AbortSignal): Promise<string | ForgeFailure> {
    const latest = this.core.watches.get(changeRequestKey(ref))?.latest
    const base = latest !== undefined && 'snapshot' in latest && latest.snapshot.headSha === headSha ? latest.snapshot.baseSha : undefined
    const result = await this.core.invoke(this.core.registration(ref.repository.forge), signal,
      (provider, operation) => provider.code.diff(ref, headSha, operation, base))
    if (typeof result !== 'string') this.core.staleRead(ref, headSha, result.code)
    return result
  }

  /**
   * List the commits of a change request at its current head.
   * @param ref - change request served by a registered provider.
   * @param signal - cancellation of the read.
   * @returns the commits, why the host did not provide them, or undefined when the provider does not read commits.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge, or with
   * `signal.reason` when it aborts.
   */
  async commits(ref: ChangeRequestRef, signal: AbortSignal): Promise<ForgeCommitList | ForgeFailure | undefined> {
    return await this.core.invoke(this.core.registration(ref.repository.forge), signal,
      (provider, operation) => provider.code.history === undefined
        ? Promise.resolve(undefined) : provider.code.history.commits(ref, operation))
  }

  /**
   * Read the changes between two commits of a change request's repository.
   * @param ref - change request served by a registered provider.
   * @param base - full object name of the commit compared from.
   * @param head - full object name of a commit that descends from `base`.
   * @param signal - cancellation of the read.
   * @returns one unified patch with `a/` and `b/` path prefixes, or why the host did not provide it; a provider that
   * does not read commits returns `unavailable`.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge, or with
   * `signal.reason` when it aborts.
   */
  async compare(ref: ChangeRequestRef, base: string, head: string, signal: AbortSignal): Promise<string | ForgeFailure> {
    return await this.core.invoke(this.core.registration(ref.repository.forge), signal,
      (provider, operation) => provider.code.history === undefined
        ? Promise.resolve({ code: 'unavailable', message: 'This provider does not read commits' } as const)
        : provider.code.history.compare(ref, base, head, operation))
  }

  /**
   * Find the merge base of two commits of a change request's repository: the commit whose files the old side of the
   * change request's diff shows when `base` is the snapshot's `baseSha` and `head` its `headSha`.
   * @param ref - change request served by a registered provider.
   * @param base - full object name of the base commit.
   * @param head - full object name of the head commit.
   * @param signal - cancellation of the read.
   * @returns the merge base's full object name, or why the host did not provide it; `unsupported` when the provider
   * cannot name merge bases.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge, or with
   * `signal.reason` when it aborts.
   */
  async mergeBase(ref: ChangeRequestRef, base: string, head: string, signal: AbortSignal): Promise<string | ForgeFailure> {
    return await this.core.invoke(this.core.registration(ref.repository.forge), signal,
      (provider, operation) => provider.code.mergeBase?.(ref, base, head, operation)
        ?? Promise.resolve({ code: 'unsupported', message: 'This provider does not name merge bases' } as const))
  }

  /**
   * Read the text of one file at a commit of a change request's repository.
   * @param ref - change request served by a registered provider.
   * @param commit - commit object name.
   * @param path - path relative to the repository root.
   * @param signal - cancellation of the read.
   * @returns the text, or why the host did not provide it.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge, or with
   * `signal.reason` when it aborts.
   */
  async fileText(ref: ChangeRequestRef, commit: string, path: string, signal: AbortSignal): Promise<string | ForgeFailure> {
    return await this.core.invoke(this.core.registration(ref.repository.forge), signal,
      (provider, operation) => provider.code.fileText(ref, commit, path, operation))
  }

  /**
   * Build the web page of one file at a commit of a change request's repository.
   * @param ref - change request served by a registered provider.
   * @param commit - commit object name.
   * @param path - path relative to the repository root.
   * @returns the provider's URL.
   * @throws ForgeError `FORGE_PROVIDER_UNAVAILABLE` when no provider serves the change request's forge.
   */
  fileUrl(ref: ChangeRequestRef, commit: string, path: string): string {
    return this.core.provider(ref.repository.forge).code.fileUrl(ref, commit, path)
  }
}
