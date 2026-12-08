/**
 * The `FileSystem` file-operation rules as one function over a machine's `node:fs/promises` and `node:path`, which
 * references only its parameters and JavaScript globals. An execution host runs it from its source text on the
 * machine where the file lives, because `ctx.execHosts.define()` sends only that text; `FileOperationEnv.limits` and
 * `FileOperationEnv.sandbox` carry such a run's message bound and write sandbox. `fileOperations` builds the
 * `FileSystem` methods on a runner of that function.
 * @module @deepseek-ai/dsh-util-file-operations
 */

import {
  FS_ERROR_CODES, FsError, FsTargetKey, FsVersion,
  type FileSystem, type FsDirEntry, type FsTarget,
} from '@deepseek-ai/dsh-fs'
import { applyHunks, type PatchHunk } from '@deepseek-ai/dsh-fs-patch'
import type { FileOperationInfo, FileOperationRequest, FileOperationResults } from './operation.ts'

export {
  fileOperation,
  type FileOperationEnv,
  type FileOperationHooks,
  type FileOperationInfo,
  type FileOperationRequest,
  type FileOperationResults,
} from './operation.ts'

/**
 * The `FsError` for a failure of {@link fileOperation}; a failure without an `FS_*` code is a defect and is returned
 * unchanged.
 * @param error - the caught value.
 * @returns the typed failure, keeping the original `cause`.
 */
export function fileOperationError(error: unknown): unknown {
  if (error instanceof FsError || !(error instanceof Error)) return error
  const code = FS_ERROR_CODES.find(known => known === (error as { code?: unknown }).code)
  if (code === undefined) return error
  return new FsError(error.message, code, error.cause === undefined ? undefined : { cause: error.cause })
}

/** Runs one {@link fileOperation} on some machine; every filesystem failure rejects as an `FsError`. */
export type FileOperationRunner = <R extends FileOperationRequest>(request: R, signal?: AbortSignal) => Promise<FileOperationResults[R['op']]>

/** The `FileSystem` operations built on a {@link FileOperationRunner}. */
export type SharedFileOperations = Pick<FileSystem,
  | 'resolve' | 'processPath' | 'stat' | 'lstat' | 'readText' | 'readBytes' | 'listDir'
  | 'writeText' | 'writeBytes' | 'editText' | 'patchText' | 'deleteFile' | 'moveFile'>

/**
 * The `FileSystem` operations of one machine. Patch hunks apply in the calling process between a `load` and a
 * `store` (or `move`) guarded by the loaded version, so a file that changes in between fails `FS_STALE_VERSION`.
 * @param run - runs one operation on the machine.
 * @param options - `keyOf` and `pathOf` convert between a realpath and a target key; `cwd` is the default directory of
 *   relative paths (undefined: the machine's); `expandPath` rewrites a requested path first; `basisMaxBytes` bounds
 *   each diff basis; `maxTextUnits` bounds, in UTF-16 units, the loaded text plus its patched text for a patch or a
 *   move with hunks (`FS_TOO_LARGE`), as an execution host's connection requires.
 * @returns the operations; mutations hold no locks of their own.
 */
export function fileOperations(run: FileOperationRunner, options: {
  readonly keyOf: (real: string) => string
  readonly pathOf: (target: FsTarget) => string
  readonly cwd: string | undefined
  readonly expandPath?: (path: string) => string
  readonly basisMaxBytes: number
  readonly maxTextUnits?: number
}): SharedFileOperations {
  const { keyOf, pathOf, basisMaxBytes } = options
  const expand = options.expandPath ?? (path => path)
  const checked = async <T>(verb: string, signal: AbortSignal | undefined, operation: () => Promise<T>): Promise<T> => {
    const abort = (): void => { if (signal?.aborted === true) throw new FsError(`${verb} aborted`, 'FS_ABORTED') }
    abort()
    const result = await operation()
    abort()
    return result
  }
  const metadata = (info: FileOperationInfo) => ({ version: FsVersion(info.version), type: info.type, size: info.size })
  const patched = (target: FsTarget, content: string, hunks: readonly PatchHunk[] | undefined): string => {
    if (hunks === undefined) return content
    const result = applyHunks(content, hunks)
    if (!result.ok) {
      throw new FsError(`cannot patch "${target.displayPath}": hunk at patch line ${result.failure.hunkLineNumber} (${result.failure.stage}) does not match`, 'FS_PATCH_MISMATCH')
    }
    if (options.maxTextUnits !== undefined && content.length + result.after.length > options.maxTextUnits) {
      throw new FsError(`cannot patch "${target.displayPath}": larger than the execution host connection carries`, 'FS_TOO_LARGE')
    }
    return result.after
  }
  const bounded = (text: string): string | null => Buffer.byteLength(text, 'utf8') < basisMaxBytes ? text : null
  const cwdOf = (cwd: string | undefined): string | undefined => cwd ?? options.cwd
  return {
    async resolve(path, opts) {
      const { display, real } = await checked(
        'resolve', opts?.signal, () => run({ op: 'resolve', path: expand(path), cwd: cwdOf(opts?.cwd) }, opts?.signal),
      )
      return { targetKey: FsTargetKey(keyOf(real)), displayPath: display }
    },
    processPath: pathOf,
    async stat(target, signal) {
      const info = await checked('stat', signal, () => run({ op: 'stat', path: pathOf(target) }, signal))
      // `stat` follows links, so the type is never a link.
      return info === null ? undefined : { ...metadata(info), type: info.type as 'file' | 'directory' | 'other' }
    },
    async lstat(path, opts, signal) {
      const info = await checked('lstat', signal, () => run({ op: 'lstat', path: expand(path), cwd: cwdOf(opts?.cwd) }, signal))
      return info === null ? undefined : metadata(info)
    },
    readText: (target, signal) => run({ op: 'read', path: pathOf(target), display: target.displayPath }, signal),
    readBytes: (target, signal, maxBytes) => run({ op: 'bytes', path: pathOf(target), display: target.displayPath, maxBytes }, signal),
    async listDir(target, signal): Promise<FsDirEntry[]> {
      const entries = await run({ op: 'list', path: pathOf(target), display: target.displayPath }, signal)
      return entries.map(({ name, display, real, info }) => ({
        name,
        type: (info?.type ?? 'other') as FsDirEntry['type'],
        target: { targetKey: FsTargetKey(keyOf(real)), displayPath: display },
        ...info === null ? {} : { version: FsVersion(info.version) },
        ...info?.type === 'file' ? { size: info.size } : {},
      }))
    },
    async writeText(target, content, expected, signal) {
      const outcome = await run({ op: 'write', path: pathOf(target), display: target.displayPath, content, expected, basisMaxBytes }, signal)
      // LF-normalized to share the diff basis with `before`: a CRLF overwrite must not read as every line changed.
      return { ...outcome, version: FsVersion(outcome.version), after: content.replaceAll('\r\n', '\n') }
    },
    async writeBytes(target, data, expected, signal) {
      const outcome = await run({ op: 'write', path: pathOf(target), display: target.displayPath, content: data, expected, basisMaxBytes: 0 }, signal)
      return { operation: outcome.operation, version: FsVersion(outcome.version) }
    },
    async editText(target, edit, expected, signal) {
      const outcome = await run({ op: 'edit', path: pathOf(target), display: target.displayPath, edit, expected: expected?.version }, signal)
      return { ...outcome, version: FsVersion(outcome.version) }
    },
    async patchText(target, hunks, expected, signal) {
      const loaded = await run({ op: 'load', path: pathOf(target), display: target.displayPath, verb: 'patch', expected: expected?.version }, signal)
      const after = patched(target, loaded.content, hunks)
      const stored = await run({
        op: 'store', path: pathOf(target), display: target.displayPath, verb: 'patch', content: after, crlf: loaded.crlf, version: loaded.version,
      }, signal)
      return { version: FsVersion(stored.version), before: loaded.content, after }
    },
    deleteFile: (target, expected, signal) =>
      run({ op: 'delete', path: pathOf(target), display: target.displayPath, expected: expected?.version, basisMaxBytes }, signal),
    async moveFile(source, destination, moveOptions, signal) {
      if (source.targetKey === destination.targetKey) throw new FsError(`cannot move "${source.displayPath}" to itself`, 'FS_SAME_TARGET')
      const loaded = await run({
        op: 'load', path: pathOf(source), display: source.displayPath, verb: 'move', expected: moveOptions.expectedSource?.version,
        destination: { path: pathOf(destination), display: destination.displayPath, expected: moveOptions.expectedDestination },
      }, signal)
      const after = patched(source, loaded.content, moveOptions.hunks)
      const moved = await run({
        op: 'move', source: pathOf(source), sourceDisplay: source.displayPath, sourceVersion: loaded.version,
        destination: pathOf(destination), destinationDisplay: destination.displayPath, content: after, crlf: loaded.crlf,
        expected: moveOptions.expectedDestination, basisMaxBytes,
      }, signal)
      const outcome = { operation: moved.operation, version: FsVersion(moved.version), before: moved.before, after }
      const sourceBefore = bounded(loaded.content)
      if (moved.sourceFailure === null) return { sourceBefore, destination: outcome, sourceDeleted: true }
      return { sourceBefore, destination: outcome, sourceDeleted: false, sourceFailure: moved.sourceFailure }
    },
  }
}
