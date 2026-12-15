/**
 * Read-only Git queries about the checkout a Session works in: the source of a new worktree, whether the Session's
 * sandbox lets a worktree be created there, whether the worktree a Session started in is gone, and the branches a
 * new worktree can start from.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type { Session } from '@deepseek-ai/dsh-session'
import { within } from './session-worktree.ts'
import type { SessionWorktreeProjectionState } from './session-worktree.ts'
import type { MissingSessionWorktree, SessionWorktreeBlocker, WorktreeBaseBranch, WorktreeBases, WorktreeRemoteDefault } from './types.ts'

/** Runs one confined Git query and reports its bounded output; an exit code outside `allowedExitCodes` throws. */
export type GitQuery = (directory: string, args: string[], allowedExitCodes?: number[]) => Promise<{ stdout: string; exitCode: number }>

/** Git facts of the checkout that contains a directory. */
export interface SourceCheckout {
  /** Canonical top-level directory of the checkout. */
  readonly root: string
  /** Canonical Git directory shared by every checkout of the repository. */
  readonly commonDir: string
  /** Checked-out branch, or null when HEAD is detached. */
  readonly branch: string | null
  /** Abbreviated commit HEAD names, or null while the checked-out branch has no commit. */
  readonly commit: string | null
}

/** One configured remote. */
interface Remote {
  /** Remote name such as `origin`; it may contain `/`. */
  readonly name: string
  /** The repository its first URL names, fetch URLs before push URLs, as {@link remoteRepository} reads it. */
  readonly repository: string | null
}

/** The prefix of a remote helper address, `<transport>::<address>`, with the transport characters Git accepts. */
const HELPER_PREFIX = /^[A-Za-z0-9][A-Za-z0-9+.-]*::/

/** The start of a `scheme://` URL. */
const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//

/** A `scheme://[user[:password]@][host][:port]/path` URL; everything before the first `/` after the scheme is authority. */
const URL_PATH = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/]*\/(?<path>.+)$/

/** The query and fragment of a URL, which only `http` and `https` have: other transports read `?` and `#` as address text. */
const HTTP_QUERY = /[?#].*$/

/** The scp-like `[user@]host:path`, whose host can be a bracketed IPv6 address; a Windows drive path is none. */
const SCP_PATH = /^(?![A-Za-z]:[\\/])(?:[^/:]*@)?(?:\[[^\]/]*\]|[^/:[\]]+):(?<path>.*)$/

/**
 * The name a network address's path gives a repository: without leading slashes and a trailing `.git`. Null when
 * nothing is left and when the path contains `@`: user information ends in `@`, and a mistyped address, such as one
 * with a `/` in its password or without its scheme, puts it in what Git reads as the path.
 */
function pathName(path: string): string | null {
  const name = path.replace(/^\/+/, '').replace(/\.git\/?$/, '')
  return name === '' || name.includes('@') ? null : name
}

/**
 * Name the repository a remote address points at, as a path and never as a URL. The address is read in the order
 * Git reads it:
 * - a remote helper address `<transport>::<address>` names what the wrapped `scheme://` URL names, and nothing when
 *   it wraps anything else, because that text is the helper's own and can be a command line;
 * - a `scheme://` URL names its path, which reads `owner/name` for a code host, without the authority, and for
 *   `http` and `https` without the query and fragment;
 * - an scp-like `[user@]host:path` names its path;
 * - anything else is a local path, named as Git configures it.
 *
 * A URL and an scp-like address name nothing when the path is empty or contains `@`.
 * @param url - the remote's URL, or undefined for a remote without one.
 * @returns the name, or null for a remote without a URL and for an address that names nothing.
 */
export function remoteRepository(url: string | undefined): string | null {
  if (url === undefined) return null
  let address = url
  while (HELPER_PREFIX.test(address)) address = address.replace(HELPER_PREFIX, '')
  if (URL_SCHEME.test(address)) {
    const located = /^https?:/i.test(address) ? address.replace(HTTP_QUERY, '') : address
    const path = URL_PATH.exec(located)?.groups?.path
    return path === undefined ? null : pathName(path)
  }
  if (address !== url) return null
  const path = SCP_PATH.exec(address)?.groups?.path
  return path === undefined ? url : pathName(path)
}

const LOCAL_REFS = 'refs/heads/'
const TRACKING_REFS = 'refs/remotes/'

/** The first line of a command's output, or null when it printed none. */
function firstLine(output: string): string | null {
  const [line = ''] = output.split(/\r?\n/)
  return line.length === 0 ? null : line
}

/**
 * Inspect the checkout that contains `directory`. The commands read refs and configuration only, never the working
 * tree, and the directories Git prints are resolved through `ctx.fs` into canonical process paths, the form the
 * working-directory service records.
 * @param ctx - context that provides `fs`.
 * @param git - runner confined by the Session's sandbox policy.
 * @param directory - absolute directory to inspect.
 * @param signal - cancellation of the path resolutions.
 * @returns the checkout facts, or undefined when Git finds no checkout around `directory`.
 * @throws when Git cannot run, fails otherwise, times out, or prints more than the runner's output limit.
 */
export async function inspectSource(
  ctx: Context, git: GitQuery, directory: string, signal: AbortSignal,
): Promise<SourceCheckout | undefined> {
  const top = await git(directory, ['rev-parse', '--show-toplevel'], [0, 128])
  const printed = top.exitCode === 0 ? firstLine(top.stdout) : null
  if (printed === null) return undefined
  const canonical = async (path: string): Promise<string> => ctx.fs.processPath(await ctx.fs.resolve(path, { cwd: directory, signal }))
  const root = await canonical(printed)
  const common = await git(directory, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  const commonDir = await canonical(common.stdout.replace(/\r?\n$/, ''))
  // The full ref is read because the short form turns `main` into `heads/main` while a tag shares the name.
  const head = await git(directory, ['symbolic-ref', '--quiet', 'HEAD'], [0, 1])
  const ref = head.exitCode === 0 ? firstLine(head.stdout) : null
  const short = await git(directory, ['rev-parse', '--short', 'HEAD'], [0, 128])
  return {
    root,
    commonDir,
    branch: ref?.startsWith(LOCAL_REFS) === true ? ref.slice(LOCAL_REFS.length) : null,
    commit: short.exitCode === 0 ? firstLine(short.stdout) : null,
  }
}

/**
 * Decide whether a Session's sandbox lets a worktree be created from a checkout: creation writes the checkout and
 * its shared Git directory.
 * @param ctx - context that provides `fs` and `sandboxPolicy`.
 * @param session - Session whose sandbox policy applies.
 * @param source - the checkout.
 * @param signal - cancellation of the path resolution.
 * @returns why no worktree can be created, or null when one can.
 */
export async function sourceBlocker(
  ctx: Context, session: Session, source: SourceCheckout, signal: AbortSignal,
): Promise<SessionWorktreeBlocker | null> {
  const policy = ctx.sandboxPolicy.resolve({ session })
  if (policy.mode === 'danger-full-access') return null
  if (policy.mode === 'read-only') return 'read-only'
  const root = ctx.fs.processPath(await ctx.fs.resolve(policy.workspaceRoot, { signal }))
  // The Git directory of a linked checkout lies outside its root; a grant the policy carries for it counts.
  const writable = [root, ...policy.additionalWritableRoots ?? []]
  const granted = writable.some(directory => within(directory, source.commonDir))
  return within(root, source.root) && granted ? null : 'outside-writable-root'
}

/**
 * Decide whether a Session works inside the worktree it started in while that worktree's directory is gone, and
 * whether its branch still exists.
 * @param ctx - context that provides `fs`.
 * @param git - runners: `own` confined by the Session's policy, `source` by that policy bounded to the source checkout
 * of the worktree, which is read while the worktree directory may be gone.
 * @param state - recorded worktree and restoration completion.
 * @param directory - the Session's current directory.
 * @param signal - cancellation of the filesystem reads.
 * @returns the unavailable worktree, or null for a valid checkout or a Session working elsewhere.
 * @throws when the filesystem or Git cannot answer.
 */
export async function missingSessionWorktree(
  ctx: Context,
  git: { readonly own: GitQuery; readonly source: GitQuery },
  state: SessionWorktreeProjectionState,
  directory: string,
  signal: AbortSignal,
): Promise<MissingSessionWorktree | null> {
  const created = state.created
  if (created === null || !within(created.path, directory)) return null
  if (!state.restoring && await ctx.fs.lstat(created.path, undefined, signal) !== undefined) {
    const top = await git.own(created.path, ['rev-parse', '--show-toplevel'], [0, 128])
    if (top.exitCode === 0) {
      const target = await ctx.fs.resolve(created.path, { signal })
      const root = await ctx.fs.resolve(top.stdout.replace(/\r?\n$/, ''), { cwd: created.path, signal })
      if (root.targetKey === target.targetKey) {
        const common = await git.own(created.path, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
        const source = await git.source(created.repositoryRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
        const actual = await ctx.fs.resolve(common.stdout.replace(/\r?\n$/, ''), { cwd: created.path, signal })
        const expected = await ctx.fs.resolve(source.stdout.replace(/\r?\n$/, ''), { cwd: created.repositoryRoot, signal })
        if (actual.targetKey === expected.targetKey) return null
      }
    }
  }
  try {
    const ref = await git.source(created.repositoryRoot, ['show-ref', '--verify', '--quiet', `${LOCAL_REFS}${created.branch}`], [0, 1])
    return { branchExists: ref.exitCode === 0 }
  } catch (error) {
    signal.throwIfAborted()
    if (!state.restoring) throw error
    return { branchExists: null }
  }
}

/** Read the remotes of a `git remote -v` listing, in first-listed order, each with the repository its first URL names. */
function readRemotes(listing: string): Remote[] {
  const found = new Map<string, { fetch: string[]; push: string[] }>()
  for (const line of listing.split(/\r?\n/)) {
    const { name, url, direction } = /^(?<name>\S+)\t(?<url>.+) \((?<direction>fetch|push)\)$/.exec(line)?.groups ?? {}
    if (name === undefined || url === undefined) continue
    const urls = found.get(name) ?? { fetch: [], push: [] }
    found.set(name, urls)
    urls[direction === 'fetch' ? 'fetch' : 'push'].push(url)
  }
  return [...found].map(([name, urls]) => ({ name, repository: remoteRepository([...urls.fetch, ...urls.push][0]) }))
}

/** The remote a remote-tracking branch name such as `origin/feature/x` belongs to: the longest remote name before a `/`. */
function owningRemote(name: string, remotes: readonly Remote[]): Remote | undefined {
  let owner: Remote | undefined
  for (const remote of remotes) {
    if (name.startsWith(`${remote.name}/`) && (owner === undefined || remote.name.length > owner.name.length)) owner = remote
  }
  return owner
}

/**
 * Select the branches a new worktree can start from out of `git for-each-ref` output, keeping its order within
 * each group: the checked-out branch, each remote's default branch, the other local branches, and the other
 * remote-tracking branches of each remote. A remote's default branch is the branch its `refs/remotes/<remote>/HEAD`
 * names; remote-tracking branches of unconfigured remotes and other symbolic refs are left out.
 * @param output - stdout of `git for-each-ref --format=%(refname)%00%(symref)` over local and remote-tracking branches.
 * @param current - checked-out branch, or null when HEAD is detached.
 * @param remotes - configured remotes, each with the repository it names, in the order their groups take.
 * @param query - text the names must contain, ignoring case; empty or blank for every branch.
 * @param limit - most branches in the local group and in each remote's group.
 * @returns the branches, with remotes that have no listed branch left out.
 */
export function parseWorktreeBases(
  output: string,
  current: string | null,
  remotes: readonly Remote[],
  query: string,
  limit: number,
): WorktreeBases {
  const needle = query.trim().toLowerCase()
  const matches = (name: string): boolean => name.toLowerCase().includes(needle)
  const listed: string[] = []
  const remoteHeads = new Map<string, string>()
  for (const line of output.split(/\r?\n/)) {
    const [ref = '', symref = ''] = line.split('\0')
    if (ref.length === 0) continue
    if (symref.length === 0) {
      listed.push(ref)
      continue
    }
    const name = ref.startsWith(TRACKING_REFS) ? ref.slice(TRACKING_REFS.length) : ''
    const owner = owningRemote(name, remotes)
    if (owner !== undefined && name === `${owner.name}/HEAD`) remoteHeads.set(owner.name, symref)
  }
  const present = new Set(listed)
  const defaultRefs = new Set<string>()
  const defaults: WorktreeRemoteDefault[] = []
  for (const remote of remotes) {
    const target = remoteHeads.get(remote.name)
    if (target === undefined || !present.has(target) || !target.startsWith(`${TRACKING_REFS}${remote.name}/`)) continue
    defaultRefs.add(target)
    const name = target.slice(TRACKING_REFS.length)
    if (matches(name)) defaults.push({ ref: target, name, remote: remote.name })
  }
  const local: WorktreeBaseBranch[] = []
  const groups = remotes.map(remote => ({ remote, branches: [] as WorktreeBaseBranch[] }))
  for (const ref of listed) {
    if (ref.startsWith(LOCAL_REFS)) {
      const name = ref.slice(LOCAL_REFS.length)
      if (name !== current && local.length < limit && matches(name)) local.push({ ref, name })
      continue
    }
    if (!ref.startsWith(TRACKING_REFS) || defaultRefs.has(ref)) continue
    const name = ref.slice(TRACKING_REFS.length)
    const owner = owningRemote(name, remotes)
    const group = groups.find(candidate => candidate.remote === owner)
    if (group !== undefined && group.branches.length < limit && matches(name)) group.branches.push({ ref, name })
  }
  const currentRef = `${LOCAL_REFS}${current ?? ''}`
  return {
    current: current !== null && present.has(currentRef) && matches(current) ? { ref: currentRef, name: current } : null,
    defaults,
    local,
    remotes: groups.filter(group => group.branches.length > 0)
      .map(({ remote, branches }) => ({ name: remote.name, repository: remote.repository, branches })),
  }
}

/**
 * List the branches that can start a worktree of a checkout: the checked-out branch, each remote's default branch,
 * other local branches, and each remote's other remote-tracking branches. Remotes come in the order the remote the
 * checked-out branch tracks, `origin`, then the others as Git lists them.
 * @param git - runners: `read` for short outputs, `list` for the ref listing, whose size grows with the repository.
 * @param source - the checkout.
 * @param query - text the branch names must contain, ignoring case; empty for every branch.
 * @param limit - most local branches and most branches of each remote.
 * @returns the branches, most recently committed first within each group.
 * @throws when Git fails or the listed refs exceed the `list` runner's output limit.
 */
export async function listWorktreeBases(
  git: { readonly read: GitQuery; readonly list: GitQuery }, source: SourceCheckout, query: string, limit: number,
): Promise<WorktreeBases> {
  const upstream = await git.read(source.root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], [0, 128])
  const remotes = readRemotes((await git.read(source.root, ['remote', '-v'])).stdout)
  const tracked = upstream.exitCode === 0 ? owningRemote(firstLine(upstream.stdout) ?? '', remotes) : undefined
  const first = [tracked, remotes.find(remote => remote.name === 'origin')].filter(remote => remote !== undefined)
  // A search can match any branch, so every ref is listed.
  const refs = await git.list(source.root, [
    'for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(symref)', LOCAL_REFS, TRACKING_REFS,
  ])
  return parseWorktreeBases(refs.stdout, source.branch, [...new Set([...first, ...remotes])], query, limit)
}
