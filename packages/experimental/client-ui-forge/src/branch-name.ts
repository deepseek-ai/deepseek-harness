/** Branch ref prefixes and branch labels shared by the Host and the Client; free of Node imports. */

/** Prefix of the full names of local branches. */
export const LOCAL_REF_PREFIX = 'refs/heads/'

/** Prefix of the full names of remote-tracking branches. */
const REMOTE_REF_PREFIX = 'refs/remotes/'

/**
 * The name a branch shows: a full local or remote-tracking branch name without its `refs/heads/` or
 * `refs/remotes/` prefix; any other revision, such as a short name an earlier panel recorded, as it is.
 * @param ref - branch or revision.
 * @returns the shown name.
 */
export function branchLabel(ref: string): string {
  for (const prefix of [LOCAL_REF_PREFIX, REMOTE_REF_PREFIX]) {
    if (ref.startsWith(prefix) && ref.length > prefix.length) return ref.slice(prefix.length)
  }
  return ref
}
