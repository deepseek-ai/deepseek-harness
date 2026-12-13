/** Review reads and writes of the GitLab provider. */

import { changeRequestKey } from '@deepseek-ai/dsh-experimental-forge'
import type {
  ChangeRequestRef, ForgeFailure, ForgeReviewData, ForgeReviewProvider, ForgeReviewRequest, ForgeReviewResult, ForgeReviewWrite,
  ForgeReviewWriteResult,
} from '@deepseek-ai/dsh-experimental-forge'
import { GitLabClient } from './client.ts'
import { fileTextOf, textPatch, versionFileDiffs } from './diff.ts'
import type { GitLabLimits } from './limits.ts'
import type { VersionFile } from './position.ts'
import { readReviewThreads } from './review.ts'
import type { PositionFile } from './review.ts'
import { submitGitLabReview, writeGitLabReview } from './writes.ts'
import type { VersionFiles } from './writes.ts'

/** Changed files of one diff by their path on either side. */
type FilePatches = ReadonlyMap<string, VersionFile>

/** The per-file patches of one diff, kept for outdated threads and comment positions. */
interface CachedFiles {
  readonly bytes: number
  readonly files: FilePatches
}

/** Review threads and submitted reviews of a GitLab merge request; GitLab keeps no viewed marks. */
export class GitLabReview implements ForgeReviewProvider {
  /** Diff version patches by merge request and version, least recently read first. */
  private readonly versions = new Map<string, CachedFiles>()
  /** Cache fills in flight, so concurrent threads on one file read it once. */
  private readonly filling = new Map<string, Promise<FilePatches | undefined>>()
  private versionBytes = 0

  /**
   * @param client - host check and GitLab access of the provider.
   * @param limits - bounds on read review threads and on the cached diff version patches.
   */
  constructor(private readonly client: GitLabClient, private readonly limits: GitLabLimits) {}

  async readReview(ref: ChangeRequestRef, headSha: string, signal: AbortSignal): Promise<ForgeReviewData | ForgeFailure> {
    const failure = this.client.hostFailure(ref.repository.host)
    if (failure !== undefined) return failure
    const patchOf = async (file: PositionFile): Promise<string | null> => await this.positionPatch(ref, file, signal)
    return await readReviewThreads(this.client.api, ref, headSha, this.limits, patchOf, signal)
  }

  /**
   * Write to the discussions or the draft notes of a merge request after a check of the head.
   * @see writeGitLabReview
   */
  async writeReview(ref: ChangeRequestRef, write: ForgeReviewWrite, signal: AbortSignal): Promise<ForgeReviewWriteResult> {
    const refused = this.client.writable(ref, write.headSha)
    if (refused !== undefined) return { ok: false, code: 'failed', message: refused.message }
    return await writeGitLabReview(this.client.api, this.filesOf(ref, signal), ref, write, signal)
  }

  /**
   * Publish a comment or a complete review through discussions and draft notes after a check of the head.
   * @see submitGitLabReview
   */
  async submitReview(ref: ChangeRequestRef, request: ForgeReviewRequest, signal: AbortSignal): Promise<ForgeReviewResult> {
    const refused = this.client.writable(ref, request.headSha)
    if (refused !== undefined) return { ok: false, code: 'failed', message: refused.message }
    return await submitGitLabReview(this.client.api, this.filesOf(ref, signal), ref, request, signal)
  }

  /**
   * One file's patch in the diff a thread position names: from the diff version when GitLab keeps its files, else by
   * comparing the file's text at the position's merge base and head, where a missing file reads as empty. Both never
   * change, so they are kept, least recently read dropped first, until they pass `maxCachedVersionBytes`.
   */
  private async positionPatch(ref: ChangeRequestRef, file: PositionFile, signal: AbortSignal): Promise<string | null> {
    if (file.version !== null) {
      const files = await this.versionFiles(ref, file.version, signal)
      const patch = (files?.get(file.newPath) ?? files?.get(file.oldPath))?.diff
      if (patch !== undefined && patch !== '') return patch
    }
    const files = await this.cached(`${changeRequestKey(ref)}:${file.baseSha}..${file.headSha}:${file.newPath}`, async () => {
      const text = async (commit: string, path: string): Promise<string | undefined> => {
        const read = await fileTextOf(this.client.api, ref, commit, path, signal)
        return typeof read === 'string' ? read : read.code === 'not-found' ? '' : undefined
      }
      const [before, after] = await Promise.all([text(file.baseSha, file.oldPath), text(file.headSha, file.newPath)])
      if (before === undefined || after === undefined) return undefined
      const diff = textPatch(`a/${file.oldPath}`, `b/${file.newPath}`, before, after)
      return new Map([[file.newPath, { oldPath: file.oldPath, newPath: file.newPath, diff }]])
    })
    return files?.get(file.newPath)?.diff ?? null
  }

  /**
   * The changed files of one diff version by their path on either side, which never change, kept with the patches of
   * outdated threads. A file's new path names it over another file's old path, so after `a → b` and `b → c` the path
   * `b` names the first file.
   */
  private async versionFiles(ref: ChangeRequestRef, version: number, signal: AbortSignal): Promise<FilePatches | undefined> {
    return await this.cached(`${changeRequestKey(ref)}@${version}`, async () => {
      const readText = async (commit: string, path: string) => await fileTextOf(this.client.api, ref, commit, path, signal)
      const files = await versionFileDiffs(this.client.api, ref, version, readText, signal)
      if (files === undefined) return undefined
      const byOldPath = files.map(file => [file.oldPath, file] as const)
      return new Map<string, VersionFile>([...byOldPath, ...files.map(file => [file.newPath, file] as const)])
    })
  }

  /** Reads the changed files of the merge request's diff versions for comment positions. */
  private filesOf(ref: ChangeRequestRef, signal: AbortSignal): VersionFiles {
    return async version => await this.versionFiles(ref, version, signal)
  }

  /** Read one cache entry, or fill it from `read` unless the read fails; concurrent callers of one key share one fill. */
  private async cached(key: string, read: () => Promise<FilePatches | undefined>): Promise<FilePatches | undefined> {
    const kept = this.versions.get(key)
    if (kept === undefined) {
      const pending = this.filling.get(key)
      if (pending !== undefined) return await pending
      const filled = this.fill(key, read)
      this.filling.set(key, filled)
      try {
        return await filled
      } finally {
        this.filling.delete(key)
      }
    }
    this.versions.delete(key)
    this.versions.set(key, kept)
    return kept.files
  }

  /**
   * Read and keep one cache entry, then drop the least recently read entries over the limit; an entry over the limit by
   * itself serves this read only.
   */
  private async fill(key: string, read: () => Promise<FilePatches | undefined>): Promise<FilePatches | undefined> {
    const files = await read()
    if (files === undefined) return undefined
    // A file listed under both of its paths counts once.
    const entry = { bytes: [...new Set(files.values())].reduce((total, file) => total + Buffer.byteLength(file.diff), 0), files }
    if (entry.bytes > this.limits.maxCachedVersionBytes) return files
    this.versionBytes += entry.bytes
    this.versions.set(key, entry)
    for (const [kept, old] of this.versions) {
      if (this.versionBytes <= this.limits.maxCachedVersionBytes) break
      this.versions.delete(kept)
      this.versionBytes -= old.bytes
    }
    return files
  }
}
