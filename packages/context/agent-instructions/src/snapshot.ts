/**
 * Single-RPC execution-host instruction snapshot of a project checkout and home files, and its in-memory filesystem
 * adapter.
 *
 * @module @deepseek-ai/dsh-agent-instructions/snapshot
 */

import type * as nodePath from 'node:path'
import type { ExecHostRegistry, ExecHostRunner } from '@deepseek-ai/dsh-exec-host'
import { FsError, FsTargetKey, FsVersion, type FsTarget } from '@deepseek-ai/dsh-fs'
import { z } from 'zod'
import type { InstructionFileSystem } from './files.ts'

/** Snapshot state of one candidate instruction file (absent candidates are omitted). */
export type ProjectSnapshotEntry =
  | { readonly status: 'unavailable' }
  | { readonly status: 'unchanged'; readonly version: string; readonly size?: number | undefined }
  | { readonly status: 'oversized'; readonly version: string; readonly size: number }
  | { readonly status: 'loaded'; readonly version: string; readonly size: number; readonly content: string }

/** Parameters for capturing a project checkout instruction snapshot in one execution-host run. */
export interface ProjectSnapshotRequest {
  readonly cwd: string
  readonly projectRootMarkers: readonly string[]
  readonly instructionFileCandidates: readonly string[]
  readonly localInstructionFileCandidates: readonly string[]
  /** Project-relative directories (from active or pending scopes) probed alongside the ancestor chain. */
  readonly extraDirectories: readonly string[]
  /** Touched file paths whose descendant directories under `cwd` are probed alongside the ancestor chain. */
  readonly touchedPaths: readonly string[]
  /**
   * Absolute paths of user-global instruction files in the home directory of the execution host, probed after every
   * project candidate within the message limit and keyed by their absolute path.
   */
  // TODO: Resolve the remote host's effective DSH_HOME when it becomes available.
  // Until then, look for DSH instructions under $HOME/.dsh.
  readonly homeFiles?: readonly string[]
  /**
   * Candidate paths mapped to their already-rendered provider version tokens: project-relative paths for project
   * candidates and absolute paths for `homeFiles`. Matching regular files skip content streaming when
   * `expectedRelativeRoot` matches the discovered root.
   */
  readonly expectedVersions: Readonly<Record<string, string>>
  /** JSON-encoded `path.relative(cwd, projectRoot)` for which `expectedVersions` is valid. */
  readonly expectedRelativeRoot?: string
  readonly maxSourceBytes: number
}

/** Discovered project root and per-candidate snapshot entries returned by {@link inspectProjectInstructions}. */
export interface ProjectInstructionSnapshot {
  readonly projectRoot: string
  readonly entries: Readonly<Record<string, ProjectSnapshotEntry>>
}

/** Execution context accepted by {@link inspectProjectInstructions}. */
export interface ProjectSnapshotHost {
  readonly files: InstructionFileSystem
  readonly path: typeof nodePath
  readonly signal?: AbortSignal | undefined
  readonly limits?: { readonly maxMessageBytes: number } | undefined
}

const projectSnapshotEntrySchema: z.ZodType<ProjectSnapshotEntry> = z.discriminatedUnion('status', [
  z.object({ status: z.literal('unavailable') }),
  z.object({ status: z.literal('unchanged'), version: z.string(), size: z.number().optional() }),
  z.object({ status: z.literal('oversized'), version: z.string(), size: z.number() }),
  z.object({ status: z.literal('loaded'), version: z.string(), size: z.number(), content: z.string() }),
])

const projectSnapshotSchema: z.ZodType<ProjectInstructionSnapshot> = z.object({
  projectRoot: z.string(),
  entries: z.record(z.string(), projectSnapshotEntrySchema),
})

/**
 * Self-contained project instruction snapshot operation executed in one execution-host run.
 * Sent once as source text via `execHosts.define()`, so it references only its parameters and JS globals.
 * @param request - working directory, root markers, candidate lists, extra/touched scopes, home files, version hints,
 *   and size cap.
 * @param host - filesystem operations, path utilities, cancellation signal, and optional message size limit.
 * @returns the discovered project root and snapshot entries keyed by absolute path.
 */
export async function inspectProjectInstructions(
  request: ProjectSnapshotRequest,
  host: ProjectSnapshotHost,
): Promise<ProjectInstructionSnapshot> {
  const { files, path: P, signal } = host
  const signalOpts = signal === undefined ? undefined : { signal }
  const isMissing = (error: unknown): boolean =>
    typeof error === 'object' && error !== null && 'code' in error && error.code === 'FS_NOT_FOUND'
  const resolvedCwd = P.resolve(request.cwd)

  const findRoot = async (): Promise<string> => {
    let current = resolvedCwd
    for (;;) {
      for (const marker of request.projectRootMarkers) {
        signal?.throwIfAborted()
        const markerPath = P.join(current, marker)
        try {
          const target = await files.resolve(markerPath, signalOpts)
          signal?.throwIfAborted()
          if (await files.stat(target, signal) !== undefined) return current
        } catch (error: unknown) {
          signal?.throwIfAborted()
          if (isMissing(error)) continue
          throw error
        }
      }
      const parent = P.dirname(current)
      if (parent === current) return resolvedCwd
      current = parent
    }
  }

  const ancestorDirs = (root: string, leaf: string): string[] => {
    const dirs: string[] = []
    for (let dir = leaf; ; dir = P.dirname(dir)) {
      dirs.push(dir)
      if (dir === root || P.dirname(dir) === dir) break
    }
    return dirs.reverse()
  }

  const projectRoot = await findRoot()
  const directories = ancestorDirs(projectRoot, resolvedCwd)
  for (const extra of request.extraDirectories) directories.push(P.join(projectRoot, extra))
  for (const touchedPath of request.touchedPaths) {
    const targetPath = P.isAbsolute(touchedPath) ? P.resolve(touchedPath) : P.resolve(resolvedCwd, touchedPath)
    const targetDir = P.dirname(targetPath)
    const rel = P.relative(resolvedCwd, targetDir)
    if (rel.length > 0 && !rel.startsWith('..') && !P.isAbsolute(rel)) {
      for (const dir of ancestorDirs(resolvedCwd, targetDir).slice(1)) directories.push(dir)
    }
  }

  const homeFiles = new Set(request.homeFiles)
  // Home files lead the list, so the probe below, which starts at its most specific end, reaches them last.
  const candidates: string[] = [...homeFiles]
  const seen = new Set<string>(homeFiles)
  for (const directory of directories) {
    for (const group of [request.instructionFileCandidates, request.localInstructionFileCandidates]) {
      for (const candidate of group) {
        const absolutePath = P.join(directory, candidate)
        if (seen.has(absolutePath)) continue
        seen.add(absolutePath)
        candidates.push(absolutePath)
      }
    }
  }

  const useExpectedVersions = request.expectedRelativeRoot !== undefined
    && JSON.stringify(P.relative(resolvedCwd, projectRoot)) === request.expectedRelativeRoot
  let remainingBytes = host.limits === undefined
    ? Number.POSITIVE_INFINITY
    : Math.max(0, host.limits.maxMessageBytes - 4096 - projectRoot.length * 2)
  const entries: Record<string, ProjectSnapshotEntry> = {}

  // Probe deeper/more-specific candidates first so maxMessageBytes retains the highest-precedence files.
  for (const absolutePath of candidates.toReversed()) {
    signal?.throwIfAborted()
    let target
    let info
    try {
      target = await files.resolve(absolutePath, signalOpts)
      signal?.throwIfAborted()
      info = await files.stat(target, signal)
    } catch (error: unknown) {
      signal?.throwIfAborted()
      if (!isMissing(error)) entries[absolutePath] = { status: 'unavailable' }
      continue
    }
    signal?.throwIfAborted()
    if (info?.type !== 'file') continue
    // A home file is keyed by its absolute path, a project candidate by its path under the project root.
    let versionKey = P.relative(projectRoot, absolutePath)
    if (homeFiles.has(absolutePath)) versionKey = absolutePath
    if (useExpectedVersions && Object.hasOwn(request.expectedVersions, versionKey)
      && request.expectedVersions[versionKey] === info.version) {
      entries[absolutePath] = {
        status: 'unchanged',
        version: info.version,
        ...info.size === undefined ? {} : { size: info.size },
      }
      continue
    }
    if (info.size !== undefined && info.size > request.maxSourceBytes) {
      entries[absolutePath] = { status: 'oversized', version: info.version, size: info.size }
      continue
    }
    try {
      const parts: string[] = []
      let bytes = 0
      let exceeded = false
      for await (const chunk of await files.streamText(target, signal)) {
        signal?.throwIfAborted()
        bytes += Buffer.byteLength(chunk, 'utf8')
        if (bytes > request.maxSourceBytes) {
          exceeded = true
          break
        }
        parts.push(chunk)
      }
      signal?.throwIfAborted()
      if (exceeded) {
        entries[absolutePath] = { status: 'oversized', version: info.version, size: bytes }
        continue
      }
      const content = parts.join('')
      const entryBytes = (absolutePath.length + info.version.length + content.length) * 2 + 128
      if (entryBytes > remainingBytes) {
        entries[absolutePath] = { status: 'unavailable' }
        continue
      }
      remainingBytes -= entryBytes
      entries[absolutePath] = { status: 'loaded', version: info.version, size: bytes, content }
    } catch {
      signal?.throwIfAborted()
      entries[absolutePath] = { status: 'unavailable' }
    }
  }
  return { projectRoot, entries }
}

/**
 * Register {@link inspectProjectInstructions} once on an execution-host registry.
 * @param execHosts - execution-host registry that runs remote functions.
 * @returns a typed runner backed by a single definition hash.
 */
export function defineProjectSnapshot(
  execHosts: Pick<ExecHostRegistry, 'define'>,
): ExecHostRunner<ProjectSnapshotRequest, ProjectInstructionSnapshot> {
  return execHosts.define(inspectProjectInstructions, { result: projectSnapshotSchema })
}

async function* singleChunk(content: string): AsyncIterable<string> {
  yield await Promise.resolve(content)
}

/**
 * Adapt a {@link ProjectInstructionSnapshot} into an in-memory {@link InstructionFileSystem}.
 * @param snapshot - project instruction snapshot returned by {@link inspectProjectInstructions}.
 * @param fallback - optional backing filesystem for paths not present in `snapshot.entries` (e.g. local user-global files).
 * @returns a read-only filesystem provider backed by `snapshot.entries` and optional `fallback`.
 */
export function snapshotFileSystem(
  snapshot: ProjectInstructionSnapshot,
  fallback?: InstructionFileSystem,
): InstructionFileSystem {
  const entryOf = (target: FsTarget): ProjectSnapshotEntry | undefined =>
    Object.hasOwn(snapshot.entries, target.targetKey) ? snapshot.entries[target.targetKey] : undefined
  return {
    resolve(path, options) {
      if (fallback !== undefined && !Object.hasOwn(snapshot.entries, path)) {
        return fallback.resolve(path, options)
      }
      return Promise.resolve({ displayPath: path, targetKey: FsTargetKey(path) })
    },
    stat(target, signal) {
      const entry = entryOf(target)
      if (entry === undefined) {
        return fallback === undefined ? Promise.resolve(undefined) : fallback.stat(target, signal)
      }
      if (entry.status === 'unavailable') {
        return Promise.reject(new FsError(`Snapshot entry is unavailable: ${target.displayPath}`, 'FS_IO_ERROR'))
      }
      return Promise.resolve({
        type: 'file',
        version: FsVersion(entry.version),
        ...entry.size === undefined ? {} : { size: entry.size },
      })
    },
    streamText(target, signal) {
      const entry = entryOf(target)
      if (entry === undefined && fallback !== undefined) {
        return fallback.streamText(target, signal)
      }
      if (entry?.status !== 'loaded') {
        return Promise.reject(new FsError(`Snapshot content is unavailable: ${target.displayPath}`, 'FS_IO_ERROR'))
      }
      return Promise.resolve(singleChunk(entry.content))
    },
  }
}
