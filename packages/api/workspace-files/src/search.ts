/** Workspace-relative name and path discovery through packaged ripgrep, locally or on an execution host. */
import { readRipgrepLines, spawnRipgrep, type RipgrepLinesResult } from '@deepseek-ai/dsh-util-ripgrep'
import type { ExecHostContext, ExecHostExecResult, ExecHostRunner } from '@deepseek-ai/dsh-exec-host'
import { ExecHostFiles } from '@deepseek-ai/dsh-fs-exec-host'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import type { WorkspaceFileSearchMatch, WorkspaceFileSearchResult } from './types.ts'

/** Deployment budgets on one search's results, listed files and process. */
export interface SearchLimits {
  /** Cap on returned matches; additional matches report truncation after the bounded scan. */
  readonly maxResults: number
  /**
   * Cap on files considered from rg output. An extra file in the unsorted listing starts a path-sorted listing;
   * an extra file there terminates rg and reports the search incomplete.
   */
  readonly maxEntries: number
  /** Search process termination grace in milliseconds. */
  readonly graceMs: number
  /** Search deadline in milliseconds; expiry rejects rather than returning partial results. */
  readonly timeoutMs: number
  /** Byte cap on retained search-process stderr diagnostics. */
  readonly stderrMaxBytes: number
}

/** Resolved inputs of one search; the caller validates the root and trims the query. */
export interface SearchSpec extends SearchLimits {
  /** Canonical workspace root in the subprocess execution world. */
  readonly cwd: string
  /** Non-empty query without surrounding whitespace. */
  readonly query: string
  /** Literal names at any depth, or exact root-relative paths when containing `/`. */
  readonly excludedPaths: readonly string[]
  /** Whether hidden files and directories may participate. */
  readonly includeHidden: boolean
  /** Whether ripgrep's native ignore rules apply. */
  readonly respectGitignore: boolean
}

/** One remote search listing: ripgrep arguments and the directory to run in. */
export interface ExecHostWorkspaceSearchRequest {
  readonly argv: readonly string[]
  readonly cwd: string
}

/** Run one ripgrep listing on an execution host; its standard output holds NUL-separated paths. */
export type RunRemoteListing = (request: ExecHostWorkspaceSearchRequest, signal: AbortSignal) => Promise<ExecHostExecResult>

/** VCS metadata never contributes files or inferred directories. */
const VCS_NAMES = ['.git', '.svn', '.hg', '.bzr', '.jj', '.sl']

/** Quote names as literal rg glob components, not patterns. */
function exclusion(path: string): string {
  const literal = path.replace(/[\\*?\[\]{}!]/g, '\\$&')
  return `--glob=!${path.includes('/') ? '/' : ''}${literal}`
}

/** The ripgrep listing arguments one scan passes, unsorted or path-sorted. */
function searchArgv(spec: SearchSpec, sorted: boolean): string[] {
  return [
    '--files', ...sorted ? ['--sort=path'] : [], '--null', '--path-separator=/',
    ...spec.includeHidden ? ['--hidden'] : [],
    ...spec.respectGitignore ? [] : ['--no-ignore'],
    ...[...VCS_NAMES, ...spec.excludedPaths].map(exclusion),
  ]
}

/** Collect listed files and inferred ancestor directories under the result caps, then sort by depth and path. */
function createCollector(spec: SearchSpec) {
  const needle = spec.query.toLowerCase()
  const byPath = spec.query.includes('/')
  const entries = new Map<string, WorkspaceFileSearchMatch>()
  let listed = 0
  const admit = (path: string, type: WorkspaceFileSearchMatch['type']): void => {
    const name = path.slice(path.lastIndexOf('/') + 1)
    if ((byPath ? path : name).toLowerCase().includes(needle)) entries.set(path, { path, type })
  }
  /** Admit one listed file; false once the file cap is reached, which reports the listing stopped. */
  const collect = (path: string): boolean => {
    if (listed === spec.maxEntries) return false
    admit(path, 'file')
    let end = path.lastIndexOf('/')
    while (end > 0) {
      admit(path.slice(0, end), 'directory')
      end = path.lastIndexOf('/', end - 1)
    }
    listed += 1
    return true
  }
  const finish = (incomplete: boolean): WorkspaceFileSearchResult => {
    const matches = [...entries.values()].sort((a, b) => {
      const depth = a.path.split('/').length - b.path.split('/').length
      return depth || (a.path < b.path ? -1 : 1)
    })
    return {
      matches: matches.slice(0, spec.maxResults),
      truncated: matches.length > spec.maxResults,
      incomplete,
    }
  }
  return { collect, finish }
}

/** One listing scan's outcome before the final match selection. */
interface Listing {
  readonly exitCode: number | null
  readonly stopped: boolean
  readonly collector: ReturnType<typeof createCollector>
}

/**
 * Run one search under the caller's cancellation and the configured deadline,
 * scanning again with `--sort=path` only when the first listing was cut at the cap.
 */
async function runListings(
  spec: SearchSpec,
  signal: AbortSignal,
  scan: (sorted: boolean, combined: AbortSignal) => Promise<Listing>,
): Promise<WorkspaceFileSearchResult> {
  const timeout = new AbortController()
  const timer = setTimeout(() => {
    timeout.abort(new RemoteError('workspace-file/search-failed', 'Workspace file search timed out; narrow the workspace or increase search.timeoutMs', {}))
  }, spec.timeoutMs)
  const combined = AbortSignal.any([signal, timeout.signal])
  try {
    combined.throwIfAborted()
    // `--sort=path` forces single-threaded traversal; only a listing cut at the cap needs its deterministic prefix.
    let listing = await scan(false, combined)
    if (listing.stopped) listing = await scan(true, combined)
    return listing.collector.finish(listing.stopped || listing.exitCode === 2)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Match names, or relative paths for queries containing `/`, without case.
 * Directories derive only from listed files; empty directories and links are
 * absent. Results sort by depth, then path, after scanning the bounded file set.
 * rg first lists files in traversal order; when that listing exceeds
 * `maxEntries`, a path-sorted listing replaces it, so the scanned files are the
 * first `maxEntries` paths in path order. The deadline covers both listings.
 * Native ignore handling and read failures belong to rg: exit 2 reports partial
 * results; launch and other execution failures reject with a RemoteError.
 * @param subprocess - the composed process spawner, co-located with the filesystem.
 * @param spec - validated root, query, filters and process budgets.
 * @param signal - cancellation; rejection preserves its exact reason.
 * @returns bounded shallow-first matches and independent truncation/incompleteness flags.
 */
export async function searchWorkspace(
  subprocess: Pick<SubprocessRuntime, 'spawn'>,
  spec: SearchSpec,
  signal: AbortSignal,
): Promise<WorkspaceFileSearchResult> {
  return runListings(spec, signal, async (sorted, combined) => {
    const collector = createCollector(spec)
    let run: RipgrepLinesResult
    let stderr = ''
    try {
      const handle = await spawnRipgrep(subprocess, {
        argv: searchArgv(spec, sorted),
        cwd: spec.cwd,
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: { maxBytes: spec.stderrMaxBytes } },
        graceMs: spec.graceMs,
        signal: combined,
      })
      run = await readRipgrepLines(handle, '\0', path => collector.collect(path))
      stderr = handle.collected.stderr?.readFrom(0).text.trim() ?? ''
    } catch (cause: unknown) {
      combined.throwIfAborted()
      throw new RemoteError('workspace-file/search-failed', `Could not launch or read workspace file search: ${String(cause)}; the subprocess provider must be able to execute the packaged ripgrep binary`, {}, { cause })
    }
    const { outcome, stopped } = run
    combined.throwIfAborted()
    if (!stopped && (outcome.signal !== null || (outcome.exitCode !== 0 && outcome.exitCode !== 1 && outcome.exitCode !== 2))) {
      throw new RemoteError('workspace-file/search-failed', `Workspace file search exited with code ${outcome.exitCode} and signal ${outcome.signal}; check the subprocess provider${stderr.length > 0 ? `: ${stderr}` : ''}`, {})
    }
    return { exitCode: outcome.exitCode, stopped, collector }
  })
}

/**
 * The execution-host counterpart of {@link searchWorkspace}: one ripgrep listing
 * runs through the supplied runner and is interpreted with the same matching,
 * sorting, result caps, deadline, and cancellation rules.
 * @param run - runs one ripgrep listing on the execution host.
 * @param spec - validated root, query, filters and process budgets.
 * @param signal - cancellation; rejection preserves its exact reason.
 * @returns bounded shallow-first matches and independent truncation/incompleteness flags.
 */
export async function searchWorkspaceRemote(
  run: RunRemoteListing,
  spec: SearchSpec,
  signal: AbortSignal,
): Promise<WorkspaceFileSearchResult> {
  return runListings(spec, signal, async (sorted, combined) => {
    const collector = createCollector(spec)
    let result: ExecHostExecResult
    try {
      result = await run({ argv: searchArgv(spec, sorted), cwd: spec.cwd }, combined)
    } catch (cause: unknown) {
      combined.throwIfAborted()
      // The caller reports an unavailable host together with the host's identifier.
      if (ExecHostFiles.unavailableMessage(cause) !== undefined) throw cause
      throw new RemoteError('workspace-file/search-failed', `Could not run workspace file search on the execution host: ${String(cause)}`, {}, { cause })
    }
    combined.throwIfAborted()
    // The execution host keeps the tail of truncated output, so the first
    // record may be a fragment: drop it and report the listing incomplete.
    const paths = result.stdout.split('\0')
    if (result.stdoutTruncated) paths.shift()
    let stopped = result.stdoutTruncated
    for (const path of paths) {
      // rg lists root-relative paths; an absolute path or empty segment is not one.
      if (path.length === 0 || path.startsWith('/') || path.split('/').includes('')) continue
      if (!collector.collect(path)) {
        stopped = true
        break
      }
    }
    // The execution host runs rg to completion even when stdout is capped, so any signal or unexpected exit is a failure.
    if (result.signal !== null || (result.exitCode !== 0 && result.exitCode !== 1 && result.exitCode !== 2)) {
      const stderr = result.stderr.trim()
      throw new RemoteError('workspace-file/search-failed', `Workspace file search exited with code ${result.exitCode} and signal ${result.signal}${stderr.length > 0 ? `: ${stderr}` : ''}`, {})
    }
    return { exitCode: result.exitCode, stopped, collector }
  })
}

/**
 * Exec-host side of workspace search.
 * WARNING: Serialized to source text and executed on the remote host daemon, so this function
 * MUST remain completely self-contained with zero closure variables or module imports.
 * Runs ripgrep with `--no-config` before the request's arguments so a configuration file on
 * that machine cannot add a preprocessor.
 * @param request - ripgrep arguments and working directory.
 * @param host - the exec-host context the daemon passes to the function.
 * @returns ripgrep's exec result.
 * @throws Error when the exec host has no ripgrep executable, or the exec call's own failure.
 */
export async function execHostWorkspaceSearch(
  request: ExecHostWorkspaceSearchRequest, host: ExecHostContext,
): Promise<ExecHostExecResult> {
  if (host.ripgrep === undefined) {
    throw /* plain-error: Serialized to the exec host daemon, which returns the message to the Harness log. */ new Error(
      `ripgrep is not installed on this ${host.platform} machine: its exec-host provider could not install it, `
      + 'or @vscode/ripgrep has no build for its architecture; the Harness log names the cause')
  }
  return host.exec([host.ripgrep, '--no-config', ...request.argv], { cwd: request.cwd })
}

/** Valid result of {@link execHostWorkspaceSearch}. */
export const execHostSearchResultSchema: z.ZodType<ExecHostExecResult> = z.object({
  exitCode: z.number().int().nullable(), signal: z.string().nullable(), stdoutTruncated: z.boolean(),
  stderrTruncated: z.boolean(), stdout: z.string(), stderr: z.string(),
})

/** The runner type of {@link execHostWorkspaceSearch}. */
export type ExecHostWorkspaceSearchRunner = ExecHostRunner<ExecHostWorkspaceSearchRequest, ExecHostExecResult>
