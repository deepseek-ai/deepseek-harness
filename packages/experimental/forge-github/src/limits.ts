/** Bounds of the GitHub provider's reads. */

/** Bounds on what one read retains or counts, and on the pull requests one status query reads. */
export interface GitHubLimits {
  /** Maximum combined JSON bytes retained by an explicit check read or a review read. */
  readonly maxOutputBytes: number
  /** Most review threads counted per pull request in one status read, and read in one review read. */
  readonly maxReviewThreads: number
  /** Most pull requests one snapshot query reads. */
  readonly snapshotBatchSize: number
  /** Most pull requests one brief query reads. */
  readonly briefBatchSize: number
  /** Most commits one commit listing returns. */
  readonly maxCommits: number
  /** Most files whose viewed marks one read lists. */
  readonly maxViewedFiles: number
  /** Most pull requests one viewer list read returns, at most GitHub's search page size of 100. */
  readonly maxViewerItems: number
}
