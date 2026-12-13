/** Bounds of the GitLab provider's reads and caches. */

/** Bounds of the provider's reads and caches. */
export interface GitLabLimits {
  /** Maximum combined JSON bytes one check read or review read keeps. */
  readonly maxOutputBytes: number
  /** Most review threads one review read returns. */
  readonly maxReviewThreads: number
  /** Most commits one commit listing returns. */
  readonly maxCommits: number
  /** Most merge requests one status query reads. */
  readonly statusBatchSize: number
  /** Most `glab` processes one status fetch runs at once. */
  readonly maxConcurrentRequests: number
  /** Most bytes of diff version patches kept for the hunks of outdated threads and the positions of new comments. */
  readonly maxCachedVersionBytes: number
}
