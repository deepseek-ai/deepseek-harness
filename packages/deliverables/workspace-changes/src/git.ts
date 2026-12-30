/** Git working-tree snapshots, tree diffs, and ignore checks through the subprocess capability. */
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, rm, stat, utimes } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { parseNumstat, type NumstatEntry } from './numstat.ts'
import { canonicalPath, isInside, toPosix } from './paths.ts'

/** Milliseconds a git child gets to exit after termination starts; a fixed lifecycle constant. */
const TERMINATE_GRACE_MS = 2_000
/** Retained stderr tail for diagnostics. */
const STDERR_TAIL_BYTES = 16 * 1024
/** Configuration that selects filter drivers or changes how an unchanged file is staged. */
const STAGING_CONFIG = '^(filter[.].*|core[.](attributesfile|autocrlf|eol|excludesfile|filemode|ignorecase|precomposeunicode|protecthfs|protectntfs|safecrlf|sparsecheckout|splitindex|symlinks))$'
/** Maximum changed paths staged through `--pathspec-from-file` before falling back to full `git add --all`. */
const MAX_SCOPED_ADD_PATHS = 500

/** Settled git command facts; a nonzero exit is a result, not an exception. */
export interface GitRunResult {
  exitCode: number | null
  stdout: string
  stderr: string
  /** True when stdout exceeded the output cap and lost its head. */
  truncated: boolean
}

/** Per-command spawn facts. */
export interface GitRunOptions {
  cwd: string
  env?: Readonly<Record<string, string>> | undefined
  stdin?: string | undefined
  /** In-memory stdout cap for this command, replacing the runner's `outputMaxBytes`. */
  maxBytes?: number | undefined
  signal: AbortSignal
}

/** Bounds every git command runs under. */
export interface GitLimits {
  /** Milliseconds before a command is terminated. */
  timeoutMs: number
  /** In-memory stdout cap in bytes. */
  outputMaxBytes: number
}

/** Runs one resolved git executable with scrubbed environment, timeout, and bounded output. */
export class GitRunner {
  constructor(
    private readonly subprocess: SubprocessRuntime,
    private readonly executable: string,
    private readonly limits: GitLimits,
  ) {}

  /**
   * Run `git <args>` to completion.
   * @param args - git arguments; never shell-interpreted.
   * @param options - working directory, extra environment, stdin data, and cancellation.
   * @returns exit facts and collected output.
   * @throws when the command times out, is aborted, or cannot spawn.
   */
  async run(args: readonly string[], options: GitRunOptions): Promise<GitRunResult> {
    const timeout = AbortSignal.timeout(this.limits.timeoutMs)
    const signal = AbortSignal.any([options.signal, timeout])
    const handle = this.subprocess.spawn({
      argv: [this.executable, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
      cwd: options.cwd,
      stdio: {
        stdin: options.stdin === undefined ? 'ignore' : { data: options.stdin },
        stdout: { maxBytes: options.maxBytes ?? this.limits.outputMaxBytes },
        stderr: { maxBytes: STDERR_TAIL_BYTES },
      },
      graceMs: TERMINATE_GRACE_MS,
      signal,
      // GIT_CONFIG redirects only the config query. Both commands must read the same configuration.
      env: {
        GIT_CONFIG: undefined, GIT_CONFIG_COUNT: '0', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0',
        LC_ALL: 'C', ...options.env,
      },
    })
    const outcome = await handle.done
    if (signal.aborted) {
      throw new Error(`git ${args.join(' ')} ${timeout.aborted ? `timed out after ${this.limits.timeoutMs}ms` : 'was aborted'}`)
    }
    /* v8 ignore start -- collect-mode stdio always yields both readers. */
    const stdout = handle.collected.stdout?.readFrom(0) ?? { text: '', lossy: false }
    const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
    /* v8 ignore stop */
    return { exitCode: outcome.exitCode, stdout: stdout.text, stderr, truncated: stdout.lossy }
  }
}

/**
 * Reject a failed command with its stderr.
 * @param result - settled command facts.
 * @param what - command description for the error message.
 * @returns the same result when it exited zero.
 */
function ok(result: GitRunResult, what: string): GitRunResult {
  if (result.exitCode !== 0) throw new Error(`${what} failed: ${result.stderr.trim()}`)
  return result
}

/** Retained private index for one worktree, reused across snapshots while its source and file stay intact. */
interface PrivateIndex {
  directory: string
  /** File metadata of the private index after its last write. */
  indexFingerprint: string
  /** Repository index/exclude metadata and staging configuration digest the private index was built from. */
  sourceFingerprint: string
  tree: string
}

/** The repository enclosing a Session working directory and the private directory its snapshots write to. */
export interface GitWorkspace {
  /** Repository top-level directory, the root every diff path is relative to. */
  root: string
  /** Absolute git directory holding the repository's index. */
  gitDir: string
  /** Absolute repository exclude file path (`info/exclude` in the common git directory). */
  excludePath: string
  /** Private directory holding the snapshot object store and private indexes. */
  scratch: string
  /** Environment that routes object writes to the private store and object reads through the repository's store. */
  env: Readonly<Record<string, string>>
  /** Work-tree paths a snapshot must skip: the private directory when a temporary root lies inside the work tree. */
  excludes: readonly string[]
  /** Retained private index reused across snapshots; undefined until a snapshot completes and while one runs. */
  privateIndex?: PrivateIndex | undefined
}

/** Whether a slash-separated repository path names a `.gitignore` or `.gitattributes` file. */
function isRulePath(path: string): boolean {
  return /(?:^|\/)\.git(?:ignore|attributes)$/iu.test(path)
}

/** Whether a filesystem error names a missing path. */
function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'
}

/**
 * Locate the repository enclosing a working directory and prepare the private
 * directory its snapshots write to. The repository's own object store is
 * attached read-only as an alternate, so snapshots read committed content from
 * it and write nothing into it. A private directory that lies inside the work
 * tree, as a temporary root under the workspace does, is excluded from every
 * snapshot. A directory outside any repository yields null; any other git
 * failure throws.
 * @param git - command runner.
 * @param cwd - absolute Session working directory.
 * @param scratch - yields the private directory for snapshot objects and private indexes; called only for a located repository.
 * @param signal - cancellation.
 * @returns the repository, or null when the directory is not inside one.
 */
export async function locateGitWorkspace(
  git: GitRunner, cwd: string, scratch: () => Promise<string>, signal: AbortSignal,
): Promise<GitWorkspace | null> {
  const found = await git.run(
    ['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-path', 'objects', '--git-path', 'info/exclude'],
    { cwd, signal },
  )
  if (found.exitCode === 128 && /not a git repository/i.test(found.stderr)) return null
  const lines = ok(found, 'git rev-parse').stdout.split('\n').map(line => resolve(cwd, line))
  const [root, gitDir, repositoryObjects, excludePath] = lines as [string, string, string, string]
  // git reports the canonical root; compare the private directory in the same spelling.
  const directory = await canonicalPath(await scratch())
  const objects = join(directory, 'objects')
  await mkdir(objects, { recursive: true })
  const excludes = isInside(root, directory) ? [toPosix(relative(root, directory))] : []
  const env = { GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: repositoryObjects }
  return { root, gitDir, excludePath, scratch: directory, env, excludes }
}

// Callers choose the fallback for a failed or timed-out command; external cancellation always propagates.
async function tryGit(git: GitRunner, args: string[], options: GitRunOptions): Promise<GitRunResult | null> {
  try {
    return await git.run(args, options)
  } catch (error) {
    if (options.signal.aborted) throw error
    return null
  }
}

// Never rejects so parallel read-only queries settle before callers propagate cancellation.
async function readNullList(git: GitRunner, args: string[], options: GitRunOptions): Promise<string[] | null> {
  const result = await git.run(args, options).catch(() => null)
  if (result?.exitCode !== 0 || result.truncated || result.stderr !== '' || result.stdout.includes('\uFFFD')) return null
  const fields = result.stdout.split('\0')
  return fields.pop() === '' ? fields : null
}

// Query all scopes together so includes keep their originating scope; digest is hashed because values can hold secrets.
async function readStagingConfig(git: GitRunner, options: GitRunOptions): Promise<
  | { drivers: Set<string>; reusable: true; digest: string }
  | { drivers: Set<string>; reusable: false }
  | null
> {
  const drivers = new Set<string>()
  const config = await tryGit(git, ['config', '--show-scope', '--null', '--includes', '--get-regexp', STAGING_CONFIG], options)
  // Before Git 2.26 only proceed if local config needs no filter driver or worktree lookup.
  if (config?.exitCode === 129) {
    const local = await tryGit(git, ['config', '--local', '--null', '--name-only', '--includes', '--list'], options)
    if (local?.exitCode !== 0 || local.truncated || !local.stdout.endsWith('\0')) return null
    if (local.stdout.split('\0').some(key => key.startsWith('filter.') || key === 'extensions.worktreeconfig')) return null
    return { drivers, reusable: false }
  }
  // Exit code 1 without output means no key matched.
  if (config === null || config.truncated || config.exitCode !== (config.stdout === '' ? 1 : 0)) return null
  const fields = config.stdout.split('\0')
  if (fields.pop() !== '') return null
  let reusable = true
  for (let i = 0; i < fields.length; i += 2) {
    const key = fields[i + 1]?.split('\n', 1)[0]
    if (!key) return null
    // `ls-files --others` lists paths `add --all` skips outside a sparse checkout; a split index is not one file.
    if (key === 'core.sparsecheckout' || key === 'core.splitindex') reusable = false
    const [, driver] = /^filter\.(.+)\.[^.]+$/su.exec(key) ?? []
    if (driver === undefined || (fields[i] !== 'local' && fields[i] !== 'worktree')) continue
    // A lossy name or a key containing the -c delimiter cannot round-trip through argv.
    if (/[=\uFFFD]/u.test(driver)) return null
    drivers.add(driver)
  }
  if (!reusable || drivers.size > 0) return { drivers, reusable: false }
  return { drivers, reusable: true, digest: createHash('sha256').update(config.stdout).digest('hex') }
}

// Copied indexes can keep filtered blobs; attr:filter=value rejects dots, so match attribute presence then exact values.
async function renormalize(
  git: GitRunner, options: GitRunOptions, overrides: string[], drivers: Set<string>,
): Promise<boolean> {
  const listed = await readNullList(git, [...overrides, 'ls-files', '-z', '--', ':(exclude,attr:!filter)'], options)
  options.signal.throwIfAborted()
  if (listed === null) return false
  if (listed.length === 0) return true
  const fields = await readNullList(
    git, [...overrides, 'check-attr', '-z', '--stdin', 'filter'], { ...options, stdin: `${listed.join('\0')}\0` },
  )
  options.signal.throwIfAborted()
  if (fields === null || fields.length !== 3 * listed.length) return false
  const paths: string[] = []
  for (const [i, path] of listed.entries()) {
    const driver = fields[3 * i + 2] as string
    if (fields[3 * i] !== path || fields[3 * i + 1] !== 'filter') return false
    if (drivers.has(driver)) paths.push(path)
  }
  if (paths.length === 0) return true
  const args = [...overrides, '--literal-pathspecs', 'add', '--renormalize', '--pathspec-from-file=-', '--pathspec-file-nul']
  const refreshed = await tryGit(git, args, { ...options, stdin: `${paths.join('\0')}\0` })
  return refreshed?.exitCode === 0
}

/** Metadata that changes when an index file is written or replaced; empty when unreadable. */
async function fileFingerprint(path: string): Promise<string> {
  try {
    const stats = await stat(path, { bigint: true })
    return [stats.dev, stats.ino, stats.mode, stats.size, stats.mtimeNs, stats.ctimeNs].join(' ')
  } catch {
    return ''
  }
}

/** Create a private index directory seeded from the repository's index, keeping its timestamp for racy-git checks. */
async function seedIndexDir(workspace: GitWorkspace): Promise<string> {
  const directory = await mkdtemp(join(workspace.scratch, 'index-'))
  const source = join(workspace.gitDir, 'index')
  const index = join(directory, 'index')
  try {
    const { atime, mtime } = await stat(source)
    await copyFile(source, index)
    await utimes(index, atime, mtime)
  } catch (error) {
    // A repository without an index yet (fresh `git init`) starts from scratch.
    if (!isMissing(error)) {
      await rm(directory, { recursive: true, force: true })
      throw error
    }
  }
  return directory
}

/** Decide whether a retained private index can reuse its tree, take an incremental `git add`, or must rebuild. */
async function inspectPrivateIndex(
  git: GitRunner, workspace: GitWorkspace, index: string, pathspec: readonly string[], signal: AbortSignal,
): Promise<{ action: 'reuse' } | { action: 'rebuild' } | { action: 'update'; paths: string[] | undefined }> {
  const options: GitRunOptions = { cwd: workspace.root, env: { ...workspace.env, GIT_INDEX_FILE: index }, signal }
  const [diffFiles, untracked] = await Promise.all([
    readNullList(git, ['diff-files', '--name-only', '-z', '--ignore-submodules=dirty', ...pathspec], options),
    readNullList(git, ['ls-files', '-z', '--others', '--exclude-standard', ...pathspec], options),
  ])
  signal.throwIfAborted()
  if (diffFiles === null || untracked === null) return { action: 'rebuild' }
  if (diffFiles.some(isRulePath) || untracked.some(isRulePath)) return { action: 'rebuild' }
  if (diffFiles.length === 0 && untracked.length === 0) return { action: 'reuse' }
  if (workspace.excludes.length > 0) return { action: 'update', paths: undefined }
  const paths = [...new Set([...diffFiles, ...untracked])]
  return { action: 'update', paths: paths.length <= MAX_SCOPED_ADD_PATHS ? paths : undefined }
}

/**
 * Snapshot the work tree (tracked, modified, and non-ignored untracked files) as a tree object in the private store
 * without mutating the repository's index, objects, work tree, or refs. One private index per workspace is retained
 * between snapshots: an unchanged work tree returns the previous tree without writing, and other changes are staged
 * incrementally. The index is rebuilt from the repository's index when a `.gitignore` or `.gitattributes` file, the
 * repository index, `info/exclude`, staging configuration, or the private index file changed, or an inspection failed.
 * It is not retained with repository or worktree filter drivers, sparse checkouts, split indexes, unreadable files, or
 * Git older than 2.26.
 * @param git - command runner.
 * @param workspace - addressed repository; calls for one workspace must not overlap.
 * @param signal - cancellation.
 * @returns the tree object id, or null if repository filters could not be identified or refreshed.
 */
export async function snapshotTree(git: GitRunner, workspace: GitWorkspace, signal: AbortSignal): Promise<string | null> {
  const config = await readStagingConfig(git, { cwd: workspace.root, env: workspace.env, signal })
  if (config === null) return null
  const { drivers } = config
  const pathspec = workspace.excludes.length === 0 ? [] : ['--', '.', ...workspace.excludes.map(path => `:(exclude,literal)${path}`)]
  const sourceFingerprint = config.reusable ? [
    ...await Promise.all([join(workspace.gitDir, 'index'), workspace.excludePath].map(fileFingerprint)), config.digest,
  ].join('\0') : undefined
  const previous = workspace.privateIndex
  // An interrupted or non-reusable snapshot leaves no retained index behind.
  workspace.privateIndex = undefined
  let directory = previous?.directory
  let scopedPaths: string[] | undefined
  try {
    if (previous !== undefined) {
      const index = join(previous.directory, 'index')
      const intact = previous.sourceFingerprint === sourceFingerprint && previous.indexFingerprint === await fileFingerprint(index)
      const decision = intact ? await inspectPrivateIndex(git, workspace, index, pathspec, signal) : { action: 'rebuild' as const }
      if (decision.action === 'reuse') {
        workspace.privateIndex = previous
        return previous.tree
      }
      if (decision.action === 'rebuild') {
        await rm(previous.directory, { recursive: true, force: true })
        directory = undefined
      } else {
        scopedPaths = decision.paths
      }
    }
    directory ??= await seedIndexDir(workspace)
    const index = join(directory, 'index')
    const options: GitRunOptions = { cwd: workspace.root, env: { ...workspace.env, GIT_INDEX_FILE: index }, signal }
    const overrides = [...drivers].flatMap(name => [
      '-c', `filter.${name}.clean=`, '-c', `filter.${name}.smudge=`, '-c', `filter.${name}.process=`, '-c', `filter.${name}.required=false`,
    ])
    // Override `core.ignoreStat` and `core.splitIndex` so private index writes stay standalone and never mark entries assume-unchanged.
    // `--ignore-errors` skips unreadable files and reports them through exit code 1; the index is still usable.
    const baseArgs = [...overrides, '-c', 'core.ignoreStat=false', '-c', 'core.splitIndex=false']
    const addArgs = ['add', '--all', '--ignore-errors']
    let added: GitRunResult | null = null
    if (scopedPaths !== undefined) {
      added = await tryGit(
        git,
        [...baseArgs, '--literal-pathspecs', ...addArgs, '--pathspec-from-file=-', '--pathspec-file-nul'],
        { ...options, stdin: `${scopedPaths.join('\0')}\0` },
      )
      signal.throwIfAborted()
    }
    if (added?.exitCode !== 0) added = await git.run([...baseArgs, ...addArgs, ...pathspec], options)
    /* v8 ignore next -- git reports a skipped unreadable file only on hosts whose permissions the tests can revoke. */
    if (added.exitCode !== 1) ok(added, `git add in ${workspace.root}`)
    // Stage deletions first so renormalization only visits paths that still exist.
    if (drivers.size > 0 && !(await renormalize(git, options, overrides, drivers))) return null
    // write-tree can recheck file content when index timestamps are ambiguous.
    const tree = ok(await git.run([...overrides, 'write-tree'], options), 'git write-tree').stdout.trim()
    if (sourceFingerprint !== undefined && added.exitCode === 0) {
      const indexFingerprint = await fileFingerprint(index)
      if (indexFingerprint !== '') workspace.privateIndex = { directory, indexFingerprint, sourceFingerprint, tree }
    }
    return tree
  } finally {
    if (workspace.privateIndex === undefined && directory !== undefined) await rm(directory, { recursive: true, force: true })
  }
}

/** A blob one snapshot tree holds at a path. */
export interface TreeBlob {
  oid: string
  /** Object size in bytes. */
  size: number
}

/**
 * The blob a snapshot tree holds at one path.
 * @param git - command runner.
 * @param workspace - addressed repository.
 * @param tree - snapshot tree id.
 * @param path - slash-separated path relative to the repository root.
 * @param signal - cancellation.
 * @returns the blob, or null when the tree holds nothing at the path or holds a gitlink or tree there.
 */
export async function treeBlob(
  git: GitRunner, workspace: GitWorkspace, tree: string, path: string, signal: AbortSignal,
): Promise<TreeBlob | null> {
  // The path is a pathspec; literal matching keeps `*`, `?`, and `[` in a file name from selecting another entry.
  const result = ok(await git.run(['ls-tree', '-z', '-l', tree, '--', path], {
    cwd: workspace.root, env: { ...workspace.env, GIT_LITERAL_PATHSPECS: '1' }, signal,
  }), 'git ls-tree')
  const entry = result.stdout.split('\0')[0] as string
  const match = /^\d+ (\S+) ([0-9a-f]+) +(\d+)\t/.exec(entry)
  if (match === null || match[1] !== 'blob') return null
  return { oid: match[2] as string, size: Number(match[3]) }
}

/**
 * The text of one blob whose size {@link treeBlob} reported within the cap.
 * @param git - command runner.
 * @param workspace - addressed repository.
 * @param oid - blob id.
 * @param maxBytes - inclusive byte cap the caller checked the blob's size against.
 * @param signal - cancellation.
 * @returns the blob decoded as UTF-8.
 */
export async function blobText(
  git: GitRunner, workspace: GitWorkspace, oid: string, maxBytes: number, signal: AbortSignal,
): Promise<string> {
  const result = ok(await git.run(['cat-file', 'blob', oid], { cwd: workspace.root, env: workspace.env, maxBytes, signal }), 'git cat-file')
  /* v8 ignore next -- callers size the blob with treeBlob first; a blob is immutable, so the cap cannot be exceeded here. */
  if (result.truncated) throw new Error(`blob ${oid} exceeds ${maxBytes} bytes`)
  return result.stdout
}

/**
 * Per-file line counts between two snapshot trees, with renames detected.
 * @param git - command runner.
 * @param workspace - addressed repository.
 * @param before - turn-start tree id.
 * @param after - turn-end tree id.
 * @param signal - cancellation.
 * @returns changed files relative to the repository root.
 * @throws when git fails or the output exceeded the cap.
 */
export async function diffTrees(
  git: GitRunner, workspace: GitWorkspace, before: string, after: string, signal: AbortSignal,
): Promise<NumstatEntry[]> {
  if (before === after) return []
  const result = ok(await git.run(['diff-tree', '-r', '-M', '-z', '--numstat', before, after], {
    cwd: workspace.root, env: workspace.env, signal,
  }), 'git diff-tree')
  if (result.truncated) throw new Error('git diff-tree output exceeded the configured cap')
  return parseNumstat(result.stdout)
}

/**
 * Work-tree directories the index records as gitlinks: nested repositories and
 * submodules, whose contents snapshots never descend into and `check-ignore`
 * refuses to classify.
 * @param git - command runner.
 * @param workspace - addressed repository.
 * @param signal - cancellation.
 * @returns slash-separated gitlink paths relative to the repository root.
 */
export async function gitlinkPaths(git: GitRunner, workspace: GitWorkspace, signal: AbortSignal): Promise<Set<string>> {
  const result = ok(await git.run(['ls-files', '-z', '--stage'], { cwd: workspace.root, env: workspace.env, signal }), 'git ls-files')
  const links = new Set<string>()
  for (const entry of result.stdout.split('\0')) {
    if (entry.startsWith('160000 ')) links.add(entry.slice(entry.indexOf('\t') + 1))
  }
  return links
}

/**
 * The subset of work-tree paths that the repository ignores. Tracked files
 * are never reported, so a tracked file matching an ignore pattern still
 * counts as covered by snapshots.
 * @param git - command runner.
 * @param workspace - addressed repository.
 * @param paths - slash-separated paths relative to the repository root.
 * @param signal - cancellation.
 * @returns the ignored members of `paths`.
 */
export async function ignoredPaths(
  git: GitRunner, workspace: GitWorkspace, paths: readonly string[], signal: AbortSignal,
): Promise<Set<string>> {
  if (paths.length === 0) return new Set()
  const result = await git.run(['check-ignore', '-z', '--stdin'], {
    cwd: workspace.root, env: workspace.env, stdin: `${paths.join('\0')}\0`, signal,
  })
  if (result.exitCode === 1) return new Set()
  return new Set(ok(result, 'git check-ignore').stdout.split('\0').filter(path => path !== ''))
}
