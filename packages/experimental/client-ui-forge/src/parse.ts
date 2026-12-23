/** Parsers for the porcelain output of the read-only Git commands the panel runs. */

import type { ForgeBaseBranch } from './types.ts'

/** One remote with the URLs `git remote -v` prints for it. */
export interface GitRemote {
  /** Remote name such as `origin`. */
  readonly name: string
  /** Distinct URLs, fetch URL first. */
  readonly urls: readonly string[]
}

/**
 * Read the first line that `git rev-parse` prints for a directory query such as `--show-toplevel`.
 * @param output - stdout of the command.
 * @returns the directory.
 * @throws when the output is empty.
 */
export function parseTopLevel(output: string): string {
  const [root = ''] = output.split(/\r?\n/)
  if (root.length === 0) throw new Error('git rev-parse printed no directory')
  return root
}

/**
 * Read the first line of a one-name output such as `git symbolic-ref --quiet HEAD`.
 * @param output - stdout of the command.
 * @returns the name, or null when the command printed none.
 */
export function parseName(output: string): string | null {
  const [name = ''] = output.split(/\r?\n/)
  return name.length === 0 ? null : name
}

/** Ref prefixes of the branches the `branch` scope can compare with: local branches, then remote-tracking branches. */
export const BASE_REF_PREFIXES = ['refs/heads/', 'refs/remotes/'] as const

/**
 * Select the branches the `branch` scope can compare with from `git for-each-ref`
 * output, keeping its order and leaving out symbolic refs and the hidden branches.
 * @param output - stdout of `git for-each-ref --format=%(refname)%00%(symref)` over {@link BASE_REF_PREFIXES}.
 * @param hidden - full refs the listing leaves out: the branch the scope shows, and the branch the automatic base stands for.
 * @param query - text the names must contain, ignoring case; empty or blank for every branch.
 * @param limit - most branches in each group.
 * @returns remote-tracking and local branches, at most `limit` of each.
 */
export function parseBaseBranches(
  output: string,
  hidden: readonly string[],
  query: string,
  limit: number,
): { readonly remote: ForgeBaseBranch[]; readonly local: ForgeBaseBranch[] } {
  const [heads, remotes] = BASE_REF_PREFIXES
  const needle = query.trim().toLowerCase()
  const remote: ForgeBaseBranch[] = []
  const local: ForgeBaseBranch[] = []
  for (const line of output.split(/\r?\n/)) {
    const [ref = '', symref = ''] = line.split('\0')
    if (symref.length > 0) continue
    const group = ref.startsWith(heads) ? local : ref.startsWith(remotes) ? remote : undefined
    if (group === undefined || group.length >= limit) continue
    const name = ref.slice(group === local ? heads.length : remotes.length)
    if (name.length === 0 || hidden.includes(ref) || !name.toLowerCase().includes(needle)) continue
    group.push({ ref, name })
  }
  return { remote, local }
}

/**
 * Read which worktree has each branch checked out from `git worktree list --porcelain` output: one block of lines for
 * each worktree, ended by an empty line. The NUL-separated form of the listing needs Git 2.36, so the lines are read
 * instead; a directory whose name holds a line break is cut at the break, and Git before 2.31 does not mark a worktree
 * whose directory is gone, so a caller confirms the directory before it reads there.
 * @param output - stdout of the listing.
 * @returns the directory of each worktree by the full ref of its branch, without detached, bare, and prunable entries.
 */
export function parseWorktrees(output: string): Map<string, string> {
  const found = new Map<string, string>()
  for (const entry of output.split('\n\n')) {
    const fields = entry.split('\n')
    const value = (name: string): string | undefined => fields.find(field => field.startsWith(`${name} `))?.slice(name.length + 1)
    const path = value('worktree')
    const branch = value('branch')
    // A prunable entry names a directory that is gone; its branch can only be read from its commits.
    if (path === undefined || branch === undefined || fields.some(field => field === 'prunable' || field.startsWith('prunable '))) continue
    found.set(branch, path)
  }
  return found
}

/**
 * Group the lines of `git remote -v` by remote.
 * @param output - stdout of the command.
 * @returns remotes in first-listed order.
 */
export function parseRemotes(output: string): GitRemote[] {
  const remotes = new Map<string, string[]>()
  for (const line of output.split(/\r?\n/)) {
    const [, name = '', url = '', direction = ''] = /^(\S+)\t(.+) \((fetch|push)\)$/.exec(line) ?? []
    if (name.length === 0) continue
    let urls = remotes.get(name)
    if (urls === undefined) {
      urls = []
      remotes.set(name, urls)
    }
    if (urls.includes(url)) continue
    if (direction === 'fetch') urls.unshift(url)
    else urls.push(url)
  }
  return [...remotes].map(([name, urls]) => ({ name, urls }))
}

/**
 * Split an upstream branch such as `origin/feature/x` into its remote and the
 * branch on that remote. The remote is the longest remote name followed by `/`
 * at the start of the upstream branch.
 * @param upstream - upstream branch such as `origin/main`, or null.
 * @param remotes - remotes in listed order.
 * @returns the remote and branch, or undefined without an upstream or a remote it starts with.
 */
export function upstreamBranch(
  upstream: string | null,
  remotes: readonly GitRemote[],
): { readonly remote: GitRemote; readonly branch: string } | undefined {
  if (upstream === null) return undefined
  const remote = remotes
    .filter(candidate => upstream.startsWith(`${candidate.name}/`))
    .reduce<GitRemote | undefined>(
      (longest, candidate) => longest === undefined || candidate.name.length > longest.name.length ? candidate : longest,
      undefined,
    )
  return remote === undefined ? undefined : { remote, branch: upstream.slice(remote.name.length + 1) }
}

/**
 * Order remotes for code host recognition: the upstream's remote first, then
 * `origin`, then the rest in listed order.
 * @param upstream - upstream branch such as `origin/main`, or null.
 * @param remotes - remotes in listed order.
 * @returns the same remotes in recognition order.
 */
export function remoteOrder(upstream: string | null, remotes: readonly GitRemote[]): GitRemote[] {
  const tracked = upstreamBranch(upstream, remotes)?.remote
  const rank = (remote: GitRemote): number => remote === tracked ? 0 : remote.name === 'origin' ? 1 : 2
  return [...remotes].sort((left, right) => rank(left) - rank(right))
}
