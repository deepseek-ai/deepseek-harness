/**
 * The `FileSystem` file-operation rules as one function over a machine's `node:fs/promises` and `node:path`, which
 * references only its parameters and JavaScript globals. An execution host runs it from its source text on the
 * machine where the file lives, because `ctx.execHosts.define()` sends only that text; `FileOperationEnv.limits` and
 * `FileOperationEnv.sandbox` carry such a run's message bound and write sandbox. `fileOperations` builds the
 * `FileSystem` methods on a runner of that function.
 * @module @deepseek-ai/dsh-util-file-operations
 */

import type * as nodeFs from 'node:fs/promises'
import type * as nodePath from 'node:path'
import type { BigIntStats } from 'node:fs'
import {
  FS_ERROR_CODES, FsError, FsTargetKey, FsVersion,
  type FileSystem, type FsCreateMode, type FsDirEntry, type FsEditRequest, type FsErrorCode, type FsInfo, type FsTarget,
  type FsWriteIntent, type FsWriteOptions,
} from '@deepseek-ai/dsh-fs'
import { applyHunks, type PatchHunk } from '@deepseek-ai/dsh-fs-patch'

/**
 * Native publication steps and test hooks a caller may pass; each omitted hook uses the portable `node:fs/promises`
 * behavior.
 */
export interface FileOperationHooks {
  /** Platform whose publication rules apply; defaults to `env.platform`. */
  platform?: string
  /** Name of the private staging directory, relative to the target's directory. */
  tempDirName?: (path: string) => string
  /** Name of the staged file, relative to the staging directory. */
  tempName?: (path: string) => string
  /** Copy the Windows DACL of an existing destination onto the staged file; without it the staged file keeps inherited security. */
  copyFileDacl?: (source: string, destination: string) => Promise<void>
  /** Replace an existing Windows destination keeping its security descriptor; without it publication renames. */
  replaceFile?: (replaced: string, replacement: string) => Promise<void>
  /** No-replace publication of a guarded creation. */
  linkFile?: (existingPath: string, newPath: string) => Promise<void>
  /** Metadata of the destination after a guarded publication failed. */
  inspectPublicationTarget?: (path: string) => Promise<BigIntStats>
  /** Runs at the last cancellable checkpoint of a delete or move, with the source path. */
  inspectBeforeMutation?: (path: string) => void | Promise<void>
  /** Non-recursive removal of a delete or move source. */
  removeFile?: (path: string) => Promise<void>
  /** Removal of the staging directory. */
  removeStagingDir?: (stagingDir: string) => Promise<void>
  /** Runs after the staged file is written and synced, before its mode is set and it is published. */
  inspectTemp?: (paths: { stagingDir: string; tempPath: string }) => void | Promise<void>
  /** Runs between the size check and the content read of a byte read, with the file path. */
  inspectReadBytesAfterStat?: (path: string) => void | Promise<void>
}

/** What {@link fileOperation} uses of the machine the file lives on. */
export interface FileOperationEnv {
  /** The machine's `node:fs/promises`. */
  readonly fs: typeof nodeFs
  /** The machine's `node:path`. */
  readonly path: typeof nodePath
  /** The machine's `process.platform`. */
  readonly platform: string
  /** Directory a relative request `cwd` resolves against, and the default `cwd`. */
  readonly cwd: string
  /** Cancels the operation at its checkpoints with `FS_ABORTED`. */
  readonly signal?: AbortSignal
  /**
   * Bound on the result of a list, read, edit or load, as an execution host's connection sets it: text whose
   * UTF-16 units at two bytes each, plus a 4096-byte margin, exceed `maxMessageBytes` fails with `FS_TOO_LARGE`.
   * Omitted: unbounded.
   */
  readonly limits?: { readonly maxMessageBytes: number }
  /** Native publication steps and test hooks. */
  readonly hooks?: FileOperationHooks
  /**
   * The run's sandbox where the machine fences writes, as an execution host's run does. A move checks with it
   * that its source may be removed before it publishes anything, so a denied source leaves no copy behind. Omitted where
   * the caller checks every path before the operation runs.
   */
  readonly sandbox?: {
    readonly mode: string
    /**
     * Tell whether the run may write one path.
     * @param absolutePath - the path to test.
     * @returns whether a write there is permitted.
     */
    canWrite(absolutePath: string): Promise<boolean>
  }
}

/**
 * One operation. `path` is a target's realpath identity and `display` the path shown in diagnostics; `version` and
 * `expected` are version tokens from `stat`. `basisMaxBytes` is the exclusive byte bound on a returned diff basis.
 */
export type FileOperationRequest =
  | { readonly op: 'resolve'; readonly path: string; readonly cwd: string | undefined }
  | { readonly op: 'stat'; readonly path: string }
  | { readonly op: 'list'; readonly path: string; readonly display: string }
  | { readonly op: 'lstat'; readonly path: string; readonly cwd: string | undefined }
  | { readonly op: 'read'; readonly path: string; readonly display: string }
  | { readonly op: 'readRegular'; readonly path: string; readonly cwd: string | undefined; readonly streamMinSize?: number }
  | {
    readonly op: 'text'
    readonly bytes: Uint8Array
    /** Bytes of a character split across steps, carried from the previous step. */
    readonly tail: Uint8Array
    /** Bytes of the stream before this step, so the NUL sample stays the one a whole-file read inspects. */
    readonly offset: number
    /** Whether the stream ends after this step, so a character still split at its end is incomplete text. */
    readonly final: boolean
    readonly display: string
  }
  | { readonly op: 'bytes'; readonly path: string; readonly display: string; readonly maxBytes: number }
  | {
    readonly op: 'byteRange'
    readonly path: string
    readonly display: string
    readonly offset: number
    readonly length: number
  }
  | {
    readonly op: 'write'
    readonly path: string
    readonly display: string
    readonly content: string | Uint8Array
    readonly options: FsWriteOptions
    /** Write guards belong in options.expected, including on requests assembled with object spread. */
    readonly expected?: never
    readonly basisMaxBytes: number
  }
  | { readonly op: 'edit'; readonly path: string; readonly display: string; readonly edit: FsEditRequest; readonly expected: string | undefined }
  | {
    readonly op: 'load'
    readonly path: string
    readonly display: string
    readonly verb: string
    readonly expected: string | undefined
    /** A move destination, checked like a write target before the source is read. */
    readonly destination?: { readonly path: string; readonly display: string; readonly expected: FsWriteIntent | undefined }
  }
  | {
    readonly op: 'store'
    readonly path: string
    readonly display: string
    readonly verb: string
    readonly content: string
    readonly crlf: boolean
    readonly version: string
  }
  | { readonly op: 'delete'; readonly path: string; readonly display: string; readonly expected: string | undefined; readonly basisMaxBytes: number }
  | {
    readonly op: 'move'
    readonly source: string
    readonly sourceDisplay: string
    readonly sourceVersion: string
    readonly destination: string
    readonly destinationDisplay: string
    readonly content: string
    readonly crlf: boolean
    readonly expected: FsWriteIntent | undefined
    readonly basisMaxBytes: number
  }


/** File metadata; `type` follows symbolic links except for `lstat`, which reports `symlink`. */
export interface FileOperationInfo {
  readonly version: string
  readonly type: 'file' | 'directory' | 'symlink' | 'other'
  readonly size: number
  readonly mode: number
}

/** Result of each operation, by `op`. */
export interface FileOperationResults {
  /** `display` is the absolute path before symbolic links resolve; `real` is the realpath identity. */
  resolve: { display: string; real: string }
  stat: FileOperationInfo | null
  /** Direct children in name order; `info` follows links and is null for a child that vanished. */
  list: Array<{ name: string; display: string; real: string; info: FileOperationInfo | null }>
  lstat: FileOperationInfo | null
  read: string
  /** Compound resolve, stat, and bounded UTF-8 read; `stream` stops before reading when `size >= streamMinSize`. */
  readRegular:
    | { status: 'absent'; display: string; real: string }
    | { status: 'not-file'; display: string; real: string; info: FileOperationInfo }
    | { status: 'stream'; display: string; real: string; info: FileOperationInfo }
    | { status: 'file'; display: string; real: string; info: FileOperationInfo; content: string }
  /** One decoded step of a streamed read: its text and the split character it carries. */
  text: { text: string; tail: Uint8Array }
  bytes: Uint8Array
  /** A bounded byte window read from `offset`; shorter than requested at end of file. */
  byteRange: Uint8Array
  /** `before` is the LF-normalized previous text, or null without a text basis below `basisMaxBytes`. */
  write: { operation: 'create' | 'update'; version: string; before: string | null }
  /** LF-normalized text before and after the edit. */
  edit: { version: string; before: string; after: string }
  /** LF-normalized text, whether the file stores CRLF line endings, and the version it was read at. */
  load: { content: string; crlf: boolean; version: string }
  store: { version: string }
  delete: { before: string | null }
  /** `sourceFailure` describes a source that stayed after its destination was published. */
  move: {
    operation: 'create' | 'update'
    version: string
    before: string | null
    sourceFailure: { code: FsErrorCode; message: string } | null
  }
}

/**
 * Perform one file operation. It references only its parameters and JavaScript globals (`Buffer`, `TextDecoder`), and
 * keeps no module state; a change must keep it so, because an execution host evaluates its source text in another
 * process. That run's `fs` throws errors of another realm, so errors are read by their fields, never by `instanceof`.
 * Failures carry an `FS_*` `code` and their diagnostic, or are defects without a code; {@link fileOperationError} turns
 * them into `FsError`s. A publication or removal that the environment's file guard refuses with code `SANDBOX_DENIED`
 * fails `FS_SANDBOX_DENIED` with the guard's message.
 *
 * Text is UTF-8: a read rejects a NUL byte in its first 8192 bytes, and a mutation that reads text rejects any NUL.
 * Edits match literal text on LF-normalized content and store it back in the file's line-ending style, CRLF when CRLF
 * pairs outnumber lone LFs in the first 4096 characters. Mutations check the version guard immediately before
 * publishing. Publication syncs an owner-only file in a private sibling directory, then sets its final permissions.
 * On POSIX, new files use the caller's createMode subject to the host's umask, for both text and bytes.
 * Replacements keep the target's rwx bits and moves keep the source's. A guarded creation links the file to
 * avoid replacing a concurrent creation. Other writes rename it over the target. Cancellation is observed until
 * publication. A move that published its destination still removes its source.
 * @param request - the operation.
 * @param env - the machine the file lives on.
 * @returns the operation's {@link FileOperationResults} entry.
 */
export async function fileOperation<R extends FileOperationRequest>(request: R, env: FileOperationEnv): Promise<FileOperationResults[R['op']]>
export async function fileOperation(
  request: FileOperationRequest, env: FileOperationEnv,
): Promise<FileOperationResults[keyof FileOperationResults]> {
  const { fs, path: P } = env
  const hooks = env.hooks ?? {}
  // Each case returns through this, so its value is checked against the result its operation declares.
  const result = <K extends keyof FileOperationResults>(_op: K, value: FileOperationResults[K]): FileOperationResults[K] => value
  const fail = (code: string, message: string, cause?: unknown): Error =>
    Object.assign(new Error(message), cause === undefined ? { code } : { code, cause })
  const codeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code
  // An execution host runs this function in its own realm, where `instanceof Error` fails for the errors its
  // `fs` throws, so errors are read by their fields.
  const messageOf = (error: unknown): string => {
    const message = (error as { message?: unknown } | null)?.message
    return typeof message === 'string' ? message : String(error)
  }
  const coded = (error: unknown): boolean => typeof codeOf(error) === 'string' && String(codeOf(error)).startsWith('FS_')
  const absent = (error: unknown): boolean => codeOf(error) === 'ENOENT' || codeOf(error) === 'ENOTDIR'
  const permission = (error: unknown): boolean => codeOf(error) === 'EACCES' || codeOf(error) === 'EPERM'
  const abortError = (error: unknown): boolean => (error as { name?: unknown } | null)?.name === 'AbortError'
  // An execution host's file guard refuses a write outside the run's policy with this code; it is a policy
  // denial, not an errno failure, and keeps the guard's message, which names the path, the mode and the roots.
  const sandboxDenied = (error: unknown): Error | undefined =>
    codeOf(error) === 'SANDBOX_DENIED' ? fail('FS_SANDBOX_DENIED', messageOf(error), error) : undefined
  // The classification of `fsErrorFromErrno` in `@deepseek-ai/dsh-fs` for an errno failure; a defect passes through.
  const classify = (verb: string, display: string, error: unknown): unknown => {
    if (coded(error) || typeof codeOf(error) !== 'string') return error
    const failure = `cannot ${verb} "${display}"`
    if (absent(error)) return fail('FS_NOT_FOUND', `${failure}: not found`, error)
    if (permission(error)) return fail('FS_PERMISSION_DENIED', `${failure}: permission denied`, error)
    if (codeOf(error) === 'EISDIR') return fail('FS_NOT_REGULAR_FILE', `${failure}: not a regular file`, error)
    return fail('FS_IO_ERROR', `${failure}: ${messageOf(error)}`, error)
  }
  const checkAborted = (verb: string): void => {
    if (env.signal?.aborted === true) throw fail('FS_ABORTED', `${verb} aborted`)
  }
  // A string counts at most two bytes per UTF-16 code unit; the margin covers the rest of the result message.
  const fits = (units: number): boolean => env.limits === undefined || units * 2 + 4096 <= env.limits.maxMessageBytes
  const tooLarge = (verb: string, display: string): Error =>
    fail('FS_TOO_LARGE', `cannot ${verb} "${display}": larger than the execution host connection carries`)
  const changed = (verb: string, display: string): Error => fail('FS_STALE_VERSION', `cannot ${verb} "${display}": file changed since it was read`)

  const versionOf = (info: BigIntStats): string => `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
  /** The entry type one metadata read reports, most specific classification first. */
  const typeOfEntry = (info: BigIntStats): FileOperationInfo['type'] => {
    if (info.isSymbolicLink()) return 'symlink'
    if (info.isFile()) return 'file'
    if (info.isDirectory()) return 'directory'
    return 'other'
  }
  const describe = (info: BigIntStats): FileOperationInfo => ({
    version: versionOf(info),
    type: typeOfEntry(info),
    size: Number(info.size),
    mode: Number(info.mode & 0o777n),
  })
  // Absent (ENOENT, or ENOTDIR for a file-valued parent segment) is null; another failure is a metadata fault.
  const probe = async (path: string, follow = true): Promise<BigIntStats | null> => {
    try {
      return await (follow ? fs.stat(path, { bigint: true }) : fs.lstat(path, { bigint: true }))
    } catch (error) {
      if (absent(error)) return null
      throw classify('stat', path, error)
    }
  }
  const requireFile = async (path: string, display: string, verb: string, expected: string | undefined): Promise<BigIntStats> => {
    const existing = await probe(path)
    if (existing === null) throw changed(verb, display)
    if (!existing.isFile()) throw fail('FS_NOT_REGULAR_FILE', `cannot ${verb} "${display}": not a regular file`)
    if (expected !== undefined && versionOf(existing) !== expected) throw changed(verb, display)
    return existing
  }
  // The execution host runs this source without access to the isFsCreateMode import.
  const isCreateMode = (value: unknown): value is FsCreateMode =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0o000 && value <= 0o777
  const requireWriteOptions = (input: { display: string; options: unknown; expected?: unknown }): FsWriteOptions => {
    const { display, options } = input
    const invalid = () => fail('FS_INVALID_ARGUMENT',
      `cannot write "${display}": set createMode to an integer from 0o000 through 0o777 and put the write guard in options.expected`)
    if (input.expected !== undefined) throw invalid()
    if (typeof options !== 'object' || options === null || !('createMode' in options)) throw invalid()
    if (Object.keys(options).some(key => key !== 'createMode' && key !== 'expected')) throw invalid()
    const { createMode } = options
    if (!isCreateMode(createMode)) throw invalid()
    const guard = 'expected' in options ? options.expected : undefined
    if (guard === undefined) return { createMode }
    if (typeof guard !== 'object' || guard === null || !('kind' in guard)) throw invalid()
    if (guard.kind === 'createIfAbsent' && Object.keys(guard).length === 1) return { createMode, expected: { kind: guard.kind } }
    if (guard.kind === 'replaceIfVersion' && 'version' in guard && typeof guard.version === 'string' && Object.keys(guard).length === 2) {
      return { createMode, expected: { kind: guard.kind, version: guard.version as FsVersion } }
    }
    throw invalid()
  }
  const writeTarget = async (path: string, display: string, expected: FsWriteIntent | undefined): Promise<BigIntStats | null> => {
    const existing = await probe(path)
    if (existing !== null && !existing.isFile()) throw fail('FS_NOT_REGULAR_FILE', `cannot write "${display}": not a regular file`)
    if (expected?.kind === 'replaceIfVersion') {
      if (existing === null) throw fail('FS_STALE_VERSION', `cannot write "${display}": file no longer exists`)
      if (versionOf(existing) !== expected.version) throw changed('write', display)
    } else if (expected?.kind === 'createIfAbsent' && existing !== null) {
      throw fail('FS_NOT_OBSERVED', `cannot overwrite existing "${display}" without reading it first`)
    }
    return existing
  }
  const versionAfter = async (path: string): Promise<string> => {
    const after = await probe(path)
    /* v8 ignore next -- needs a concurrent unlink between publication and this stat. */
    return after === null ? `missing:${path}` : versionOf(after)
  }

  // --- Text ---
  const normalize = (text: string): string => text.replaceAll('\r\n', '\n')
  const crlfOf = (raw: string): boolean => {
    const sample = raw.slice(0, 4096)
    const crlf = sample.split('\r\n').length - 1
    return crlf > sample.split('\n').length - 1 - crlf
  }
  const restore = (content: string, crlf: boolean): string => crlf ? normalize(content).split('\n').join('\r\n') : content
  /** A NUL byte makes content binary rather than text. */
  const assertBytes = (bytes: Uint8Array, verb: string, display: string): void => {
    if (bytes.includes(0)) throw fail('FS_NOT_TEXT', `cannot ${verb} "${display}": binary file`)
  }
  const decodeUtf8 = (bytes: Uint8Array, verb: string, display: string): string => {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch (invalid) {
      throw fail('FS_NOT_TEXT', `cannot ${verb} "${display}": invalid UTF-8 text`, invalid)
    }
  }
  /** Leading bytes a text read inspects for NUL, applied by a whole-file read and by each streamed step. */
  const SAMPLE_BYTES = 8192
  /**
   * Length of the UTF-8 sequence a lead byte starts: 0xC2–0xDF starts two bytes, 0xE0–0xEF three, 0xF0–0xF4 four,
   * and every other byte starts none.
   * @param lead - the first byte of a sequence.
   * @returns its length in bytes, or 0 when it starts no multi-byte sequence.
   */
  const sequenceLength = (lead: number): number => {
    if (lead >= 0xC2 && lead <= 0xDF) return 2
    if (lead >= 0xE0 && lead <= 0xEF) return 3
    if (lead >= 0xF0 && lead <= 0xF4) return 4
    return 0
  }
  /** Whether `bytes` are the start of a well-formed UTF-8 sequence a later step completes, so they can be carried. */
  const unfinishedSequence = (bytes: Uint8Array): boolean => {
    const lead = bytes[0] as number
    const expected = sequenceLength(lead)
    if (expected === 0 || bytes.length >= expected) return false
    for (let index = 1; index < bytes.length; index += 1) if (((bytes[index] as number) & 0xC0) !== 0x80) return false
    return true
  }
  // A read samples its leading bytes, as a stream does; a mutation that rewrites the file rejects any NUL.
  const decode = (bytes: Uint8Array, verb: string, display: string): string => {
    assertBytes(verb === 'read' ? bytes.subarray(0, SAMPLE_BYTES) : bytes, verb, display)
    return decodeUtf8(bytes, verb, display)
  }
  const readFile = async (path: string, display: string, verb: string): Promise<Uint8Array> => {
    checkAborted(verb)
    try {
      return await fs.readFile(path, env.signal === undefined ? {} : { signal: env.signal })
    } catch (error) {
      /* v8 ignore next -- a mid-read abort needs cancellation racing an active read; earlier checkpoints catch a prior abort. */
      if (abortError(error)) throw fail('FS_ABORTED', `${verb} aborted`)
      throw classify(verb, display, error)
    } finally {
      checkAborted(verb)
    }
  }
  const readTextChecked = async (path: string, display: string, size: number): Promise<string> => {
    if (!fits(size)) throw tooLarge('read', display)
    return decode(await readFile(path, display, 'read'), 'read', display)
  }
  // Text for a literal edit or patch: any NUL rejects, and the result is LF-normalized with the stored style.
  const readForEdit = async (path: string, display: string): Promise<{ content: string; crlf: boolean }> => {
    const raw = decode(await readFile(path, display, 'edit'), 'edit', display)
    return { content: normalize(raw), crlf: crlfOf(raw) }
  }
  const statRegular = async (path: string, display: string): Promise<BigIntStats> => {
    checkAborted('read')
    let info: BigIntStats
    try {
      info = await fs.stat(path, { bigint: true })
    } catch (error) {
      throw classify('read', display, error)
    }
    if (!info.isFile()) throw fail('FS_NOT_REGULAR_FILE', `cannot read "${display}": not a regular file`)
    return info
  }
  /**
   * Best-effort LF-normalized diff basis of `path`: null for a non-regular, at/above-bound, binary, non-UTF-8, resized
   * or unreadable file. The bound applies to the opened descriptor, and reads go in 64 KiB chunks so cancellation is
   * observed between them; cancellation propagates.
   */
  const basis = async (path: string, maxBytes: number): Promise<string | null> => {
    checkAborted('read')
    try {
      const handle = await fs.open(path, 'r')
      let buffer: Buffer
      let total = 0
      let openedSize = 0
      try {
        checkAborted('read')
        const info = await handle.stat()
        checkAborted('read')
        if (!info.isFile() || info.size >= maxBytes) return null
        openedSize = info.size
        // One extra byte detects growth after the descriptor stat.
        buffer = Buffer.allocUnsafe(openedSize + 1)
        while (total < buffer.length) {
          checkAborted('read')
          const { bytesRead } = await handle.read(buffer, total, Math.min(buffer.length - total, 64 * 1024), null)
          if (bytesRead === 0) break
          total += bytesRead
        }
      } finally {
        await handle.close()
      }
      checkAborted('read')
      if (total !== openedSize) return null
      try {
        return normalize(decode(buffer.subarray(0, total), 'edit', path))
      } catch (_notText) {
        // A binary or non-UTF-8 previous file costs only the optional basis.
        return null
      }
    } catch (error) {
      if (coded(error)) throw error
      // A descriptor-phase errno costs only the optional basis: a committed mutation must not fail for it.
      if (typeof codeOf(error) === 'string') return null
      throw error
    }
  }
  const literalEdit = (content: string, edit: FsEditRequest, display: string): string => {
    const oldString = normalize(edit.oldString)
    if (oldString.length === 0) throw fail('FS_EDIT_NOT_FOUND', 'old_string must be a non-empty string')
    let matches = 0
    for (let index = content.indexOf(oldString); index !== -1; index = content.indexOf(oldString, index + oldString.length)) matches++
    if (matches === 0) throw fail('FS_EDIT_NOT_FOUND', `old_string was not found in "${display}"`)
    if (!edit.replaceAll && matches > 1) {
      throw fail('FS_AMBIGUOUS_EDIT', `old_string matched ${matches} times in "${display}"; provide a more specific old_string or set replace_all to true`)
    }
    return content.split(oldString).join(normalize(edit.newString))
  }

  // --- Publication ---
  const writeFailure = (display: string, error: unknown): unknown => {
    if (coded(error)) return error
    const denied = sandboxDenied(error)
    if (denied !== undefined) return denied
    /* v8 ignore next -- an abort during the staged write needs a writeFile/signal race; the checkpoints around it are tested. */
    if (abortError(error)) return fail('FS_ABORTED', 'write aborted')
    if (permission(error)) return fail('FS_PERMISSION_DENIED', `cannot write "${display}": permission denied`, error)
    if (typeof codeOf(error) === 'string') return fail('FS_IO_ERROR', `cannot write "${display}": ${messageOf(error)}`, error)
    return error
  }
  const guardedCreateFailure = async (error: unknown, path: string, display: string): Promise<never> => {
    let existing: BigIntStats | undefined
    try {
      existing = await (hooks.inspectPublicationTarget ?? (target => fs.lstat(target, { bigint: true })))(path)
    } catch (metadataError) {
      if (!absent(metadataError)) throw fail('FS_IO_ERROR', `cannot write "${display}": ${messageOf(metadataError)}`, metadataError)
    }
    // Link errno values vary by platform and filesystem; the destination entry tells a collision from missing link support.
    if (existing !== undefined && !existing.isFile()) throw fail('FS_NOT_REGULAR_FILE', `cannot write "${display}": not a regular file`, error)
    if (existing !== undefined || codeOf(error) === 'EEXIST') {
      throw fail('FS_NOT_OBSERVED', `cannot overwrite existing "${display}" without reading it first`, error)
    }
    throw fail('FS_IO_ERROR', `cannot write "${display}": ${messageOf(error)}`, error)
  }
  type Publication =
    | { kind: 'create'; createMode: FsCreateMode; createIfAbsent: boolean }
    | { kind: 'replace'; preserveFrom: BigIntStats }
    | { kind: 'move'; preserveFrom: BigIntStats; existingDestination: boolean; createIfAbsent: boolean }

  /**
   * Atomically publish `content` at `path`. On Windows an existing destination keeps its security descriptor through
   * the DACL and replacement hooks; a replaced destination that vanished during staging is recreated by rename.
   */
  const publish = async (
    path: string, display: string, content: string | Uint8Array, publication: Publication,
  ): Promise<void> => {
    const cancellable = publication.kind !== 'move'
    const check = (): void => { if (cancellable) checkAborted('write') }
    const existingDestination = publication.kind === 'move' ? publication.existingDestination : publication.kind === 'replace'
    const platform = hooks.platform ?? env.platform
    check()
    const directory = P.dirname(path)
    try { await fs.mkdir(directory, { recursive: true }) } catch (error) { throw writeFailure(display, error) }
    check()
    const stagingDir = P.join(directory, hooks.tempDirName?.(path) ?? `.${P.basename(path)}.${Date.now().toString(36)}${Math.random().toString(36).slice(2)}.tmpdir`)
    const tempPath = P.join(stagingDir, hooks.tempName?.(path) ?? `${P.basename(path)}.tmp`)
    const removeStagingDir = hooks.removeStagingDir ?? (dir => fs.rm(dir, { recursive: true, force: true }))
    let handle: nodeFs.FileHandle | undefined
    let stagingCreated = false
    try {
      await fs.mkdir(stagingDir, { mode: 0o700 })
      stagingCreated = true
      await fs.chmod(stagingDir, 0o700)
      let finalMode: number | undefined
      if (publication.kind === 'create' && platform !== 'win32') {
        // Read the host's masked mode before restricting the empty file for staging.
        handle = await fs.open(tempPath, 'wx', publication.createMode)
        finalMode = (await handle.stat()).mode & publication.createMode
      } else {
        handle = await fs.open(tempPath, 'wx', 0o600)
        if (publication.kind !== 'create') finalMode = Number(publication.preserveFrom.mode & 0o777n)
      }
      await handle.chmod(0o600)
      if (platform === 'win32' && existingDestination) await hooks.copyFileDacl?.(path, tempPath)
      // Text is written as UTF-8; bytes are stored verbatim.
      await handle.writeFile(content, {
        ...typeof content === 'string' ? { encoding: 'utf8' as const } : {},
        ...cancellable && env.signal !== undefined ? { signal: env.signal } : {},
      })
      await handle.sync()
      await hooks.inspectTemp?.({ stagingDir, tempPath })
      if (finalMode !== undefined) await handle.chmod(finalMode)
      await handle.close()
      handle = undefined
      check()
      if (publication.kind !== 'replace' && publication.createIfAbsent) {
        try {
          await (hooks.linkFile ?? fs.link)(tempPath, path)
        } catch (error) {
          await guardedCreateFailure(error, path, display)
        }
      } else if (platform === 'win32' && existingDestination && hooks.replaceFile !== undefined) {
        try {
          await hooks.replaceFile(path, tempPath)
        } catch (error) {
          // A destination that disappeared during staging is recreated with the already-protected staged file.
          if (codeOf(error) !== 'ENOENT') throw error
          await fs.rename(tempPath, path)
        }
      } else {
        await fs.rename(tempPath, path)
      }
      try {
        await removeStagingDir(stagingDir)
      } catch (_committedStagingCleanupFailure) {
        // The target is committed; owner-only staging residue cannot turn that write into a failure.
      }
    } catch (error) {
      let failure = writeFailure(display, error)
      /* v8 ignore next 8 -- reached only if writeFile/sync throws with the handle open; a close failure is a double fault. */
      if (handle !== undefined) {
        try {
          await handle.close()
        } catch (closeError) {
          failure = fail('FS_NOT_FOUND', `write failed (${messageOf(failure)}) and temp close failed (${messageOf(closeError)})`, failure)
        }
      }
      if (!stagingCreated) throw failure
      try {
        await removeStagingDir(stagingDir)
      } catch (cleanupError) {
        /* v8 ignore next -- needs a second filesystem fault after the primary write failure. */
        throw fail('FS_NOT_FOUND', `write failed (${messageOf(failure)}) and temp cleanup failed (${messageOf(cleanupError)})`, failure)
      }
      throw failure
    }
  }
  /** Remove one file, returning the failure a delete throws and a move reports, or null once the file is gone. */
  const remove = async (path: string, display: string): Promise<{
    readonly code: 'FS_SANDBOX_DENIED' | 'FS_PERMISSION_DENIED' | 'FS_IO_ERROR'
    readonly message: string
    readonly cause: unknown
  } | null> => {
    try {
      await (hooks.removeFile ?? fs.rm)(path)
      return null
    } catch (error) {
      // An execution host's file guard refuses the removal with its own message.
      if (codeOf(error) === 'SANDBOX_DENIED') return { code: 'FS_SANDBOX_DENIED', message: messageOf(error), cause: error }
      const code = permission(error) ? 'FS_PERMISSION_DENIED' : 'FS_IO_ERROR'
      return { code, message: `cannot delete "${display}": ${messageOf(error)}`, cause: error }
    }
  }

  // --- Paths ---
  // Native drive semantics on Windows; elsewhere a spelling with `..` keeps physical parent traversal.
  const displayPath = (cwd: string, path: string): string => {
    // A drive-relative base such as `C:Users\x` already names its directory; prefixing the process directory would
    // resolve it against the wrong one, so it passes through unchanged.
    const driveRelative = env.platform === 'win32' && /^[A-Za-z]:(?![\\/])/u.test(cwd)
    const absoluteCwd = P.isAbsolute(cwd) || driveRelative ? cwd : `${env.cwd}${P.sep}${cwd}`
    const raw = P.isAbsolute(path) ? path : `${absoluteCwd}${P.sep}${path}`
    const physical = /(?:^|[\\/])\.\.(?:[\\/]|$)/u.test(raw) ? raw : P.resolve(absoluteCwd, path)
    /* v8 ignore next -- Native Windows tests cover DOS drive-relative resolution; POSIX preserves physical traversal. */
    return env.platform === 'win32' ? P.resolve(absoluteCwd, path) : physical
  }

  // A missing target keeps its identity across creation: the nearest existing ancestor's realpath plus the rest.
  const resolveTarget = async (cwd: string, path: string): Promise<{ display: string; real: string }> => {
    if (path.trim().length === 0) throw fail('FS_NOT_FOUND', 'file_path must be a non-empty string')
    const display = displayPath(cwd, path)
    try {
      return { display, real: await fs.realpath(display) }
    } catch (error) {
      /* v8 ignore next -- Windows reports this case as ENOENT and repairs it in the ancestor walk below. */
      if (codeOf(error) === 'ENOTDIR') throw fail('FS_NOT_FOUND', `cannot resolve "${display}": a parent path segment is not a directory`)
      if (codeOf(error) !== 'ENOENT') throw classify('resolve', display, error)
    }
    const missing = [P.basename(display)]
    for (let ancestor = P.dirname(display); ; ancestor = P.dirname(ancestor)) {
      try {
        const real = await fs.realpath(ancestor)
        /* v8 ignore next -- POSIX rejects this traversal; Windows normalizes parent segments before filesystem lookup. */
        if (missing.includes('..')) throw fail('FS_NOT_FOUND', `cannot resolve "${display}": parent traversal crosses a missing directory`)
        // Windows realpaths a regular file where POSIX reports ENOTDIR for `file/child`.
        /* v8 ignore next 3 -- native Windows coverage exercises this repair. */
        if (env.platform === 'win32' && !(await fs.stat(real)).isDirectory()) {
          throw fail('FS_NOT_FOUND', `cannot resolve "${display}": a parent path segment is not a directory`)
        }
        return { display, real: P.join(real, ...missing) }
      } catch (error) {
        /* v8 ignore next -- native Windows coverage exercises the failures raised above. */
        if (coded(error)) throw error
        /* v8 ignore next -- needs an ancestor realpath fault after the full path reported ENOENT. */
        if (codeOf(error) !== 'ENOENT') throw classify('resolve', display, error)
        /* v8 ignore next -- the filesystem root always realpaths, so the walk ends before reaching it. */
        if (P.dirname(ancestor) === ancestor) return { display, real: display }
        missing.unshift(P.basename(ancestor))
      }
    }
  }

  switch (request.op) {
    case 'resolve': return result('resolve', await resolveTarget(request.cwd ?? env.cwd, request.path))
    case 'stat': {
      const info = await probe(request.path)
      return result('stat', info === null ? null : describe(info))
    }
    case 'list': {
      const { path, display } = request
      checkAborted('list')
      let info: BigIntStats | null
      try {
        info = await fs.stat(path, { bigint: true })
      } catch (error) {
        if (!absent(error)) throw classify('list', display, error)
        info = null
      }
      if (info === null) throw fail('FS_NOT_FOUND', `cannot list "${display}": not found`)
      if (!info.isDirectory()) throw fail('FS_NOT_DIRECTORY', `cannot list "${display}": not a directory`)
      let names: string[]
      try {
        names = await fs.readdir(path, { encoding: 'utf8' })
      } catch (error) {
        /* v8 ignore next -- needs a permission or kernel failure from readdir after a successful directory stat. */
        throw classify('list', display, error)
      }
      const entries: FileOperationResults['list'] = []
      let units = 0
      for (const name of names.sort((left, right) => left.localeCompare(right))) {
        checkAborted('list')
        // A child that cannot be resolved or inspected fails the listing with its own resolution or metadata failure.
        const { real } = await resolveTarget(path, name)
        const child = await probe(real)
        const entry = { name, display: displayPath(display, name), real, info: child === null ? null : describe(child) }
        // The result carries each entry's name, display path and real path, plus its keys, type and version.
        units += entry.name.length + entry.display.length + entry.real.length + 96
        if (!fits(units)) throw tooLarge('list', display)
        entries.push(entry)
      }
      checkAborted('list')
      return result('list', entries)
    }
    case 'lstat': {
      if (request.path.trim().length === 0) throw fail('FS_NOT_FOUND', 'file_path must be a non-empty string')
      const info = await probe(displayPath(request.cwd ?? env.cwd, request.path), false)
      return result('lstat', info === null ? null : describe(info))
    }
    case 'read': {
      const { path, display } = request
      const info = await statRegular(path, display)
      return result('read', await readTextChecked(path, display, Number(info.size)))
    }
    case 'readRegular': {
      checkAborted('read')
      const { display, real } = await resolveTarget(request.cwd ?? env.cwd, request.path)
      const stat = await probe(real)
      if (stat === null) return result('readRegular', { status: 'absent', display, real })
      const info = describe(stat)
      if (info.type !== 'file') return result('readRegular', { status: 'not-file', display, real, info })
      if (request.streamMinSize !== undefined && info.size >= request.streamMinSize) {
        return result('readRegular', { status: 'stream', display, real, info })
      }
      return result('readRegular', { status: 'file', display, real, info, content: await readTextChecked(real, display, info.size) })
    }
    case 'text': {
      // One step of a streamed read: the same NUL sample and UTF-8 rule a whole-file read applies.
      const { bytes, tail, offset, final, display } = request
      // A whole-file read samples only its leading bytes, so does a stream: a NUL past the sample is not a read failure.
      const sampled = Math.max(0, Math.min(bytes.length, SAMPLE_BYTES - offset))
      assertBytes(bytes.subarray(0, sampled), 'read', display)
      const joined = new Uint8Array(tail.length + bytes.length)
      joined.set(tail)
      joined.set(bytes, tail.length)
      // A step may end inside a character; only the leading bytes of a well-formed but unfinished sequence are carried,
      // so bytes that no boundary explains still report invalid UTF-8.
      for (let cut = 0; cut <= (final ? 0 : Math.min(3, joined.length)); cut += 1) {
        const rest = joined.slice(joined.length - cut)
        if (cut > 0 && !unfinishedSequence(rest)) continue
        try {
          return result('text', {
            // Only the stream's first step may start with a byte order mark to drop, as a whole-file read drops it.
            text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: offset - tail.length > 0 }).decode(joined.subarray(0, joined.length - cut)),
            tail: rest,
          })
        } catch (_invalidCut) {
          // A shorter prefix may decode, or the failure is not a character boundary; `cut` grows by one byte.
        }
      }
      throw fail('FS_NOT_TEXT', `cannot read "${display}": invalid UTF-8 text`)
    }
    case 'bytes': {
      const { path, display, maxBytes } = request
      const info = await statRegular(path, display)
      if (info.size > maxBytes) throw fail('FS_TOO_LARGE', `cannot read "${display}": ${info.size} bytes exceeds the ${maxBytes}-byte limit`)
      await hooks.inspectReadBytesAfterStat?.(path)
      // Reading one byte beyond the bound detects growth after the size check; chunks hold only what the file has.
      const chunks: Uint8Array[] = []
      let total = 0
      try {
        const handle = await fs.open(path, 'r')
        try {
          while (total <= maxBytes) {
            checkAborted('read')
            const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, maxBytes + 1 - total))
            const { bytesRead } = await handle.read(chunk, 0, chunk.length, null)
            if (bytesRead === 0) break
            chunks.push(chunk.subarray(0, bytesRead))
            total += bytesRead
          }
        } finally {
          await handle.close()
        }
      } catch (error) {
        throw classify('read', display, error)
      }
      // A cancellation that arrives while the last read reaches the end still fails the read.
      checkAborted('read')
      if (total > maxBytes) throw fail('FS_TOO_LARGE', `cannot read "${display}": content exceeds the ${maxBytes}-byte limit`)
      const content = new Uint8Array(total)
      let at = 0
      for (const chunk of chunks) {
        content.set(chunk, at)
        at += chunk.length
      }
      return result('bytes', content)
    }
    case 'byteRange': {
      const { path, display, offset, length } = request
      await statRegular(path, display)
      checkAborted('read')
      if (length === 0) return result('byteRange', new Uint8Array(0))
      if (env.limits !== undefined && length + 4096 > env.limits.maxMessageBytes) throw tooLarge('read', display)
      const chunks: Uint8Array[] = []
      let total = 0
      try {
        const handle = await fs.open(path, 'r')
        try {
          while (total < length) {
            checkAborted('read')
            const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, length - total))
            const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset + total)
            if (bytesRead === 0) break
            chunks.push(chunk.subarray(0, bytesRead))
            total += bytesRead
          }
        } finally {
          await handle.close()
        }
      } catch (error) {
        throw classify('read', display, error)
      }
      checkAborted('read')
      const content = new Uint8Array(total)
      let at = 0
      for (const chunk of chunks) {
        content.set(chunk, at)
        at += chunk.length
      }
      return result('byteRange', content)
    }
    case 'write': {
      const { path, display, content, basisMaxBytes } = request
      const { createMode, expected } = requireWriteOptions(request)
      const existing = await writeTarget(path, display, expected)
      const before = existing !== null && typeof content === 'string' && Buffer.byteLength(content, 'utf8') < basisMaxBytes
        ? await basis(path, basisMaxBytes)
        : null
      if (existing === null) {
        await publish(path, display, content, { kind: 'create', createMode, createIfAbsent: expected?.kind === 'createIfAbsent' })
      } else {
        await publish(path, display, content, { kind: 'replace', preserveFrom: existing })
      }
      return result('write', { operation: existing === null ? 'create' : 'update', version: await versionAfter(path), before })
    }
    case 'edit': {
      const { path, display, edit, expected } = request
      // The guard precedes matching, so an edit based on an old read reports a stale version, not a match failure.
      const existing = await requireFile(path, display, 'edit', expected)
      if (!fits(Number(existing.size))) throw tooLarge('edit', display)
      const { content: before, crlf } = await readForEdit(path, display)
      const after = literalEdit(before, edit, display)
      if (!fits(before.length + after.length)) throw tooLarge('edit', display)
      await publish(path, display, restore(after, crlf), { kind: 'replace', preserveFrom: existing })
      return result('edit', { version: await versionAfter(path), before, after })
    }
    case 'load': {
      const { path, display, verb, expected, destination } = request
      const existing = await requireFile(path, display, verb, expected)
      if (destination !== undefined) await writeTarget(destination.path, destination.display, destination.expected)
      if (!fits(Number(existing.size))) throw tooLarge(verb, display)
      return result('load', { ...await readForEdit(path, display), version: versionOf(existing) })
    }
    case 'store': {
      const { path, display, verb, content, crlf, version } = request
      const existing = await requireFile(path, display, verb, version)
      await publish(path, display, restore(content, crlf), { kind: 'replace', preserveFrom: existing })
      return result('store', { version: await versionAfter(path) })
    }
    case 'delete': {
      const { path, display, expected, basisMaxBytes } = request
      await requireFile(path, display, 'delete', expected)
      const before = await basis(path, basisMaxBytes)
      await hooks.inspectBeforeMutation?.(path)
      checkAborted('delete')
      const failure = await remove(path, display)
      if (failure !== null) throw fail(failure.code, failure.message, failure.cause)
      return result('delete', { before })
    }
    case 'move': {
      const { source, sourceDisplay, sourceVersion, destination, destinationDisplay, content, crlf, expected, basisMaxBytes } = request
      if (source === destination) throw fail('FS_SAME_TARGET', `cannot move "${sourceDisplay}" to itself`)
      const sourceInfo = await requireFile(source, sourceDisplay, 'move', sourceVersion)
      if (env.sandbox !== undefined && !(await env.sandbox.canWrite(source))) {
        throw fail('FS_SANDBOX_DENIED', `cannot move "${sourceDisplay}": file access denied under ${env.sandbox.mode} mode`)
      }
      const existing = await writeTarget(destination, destinationDisplay, expected)
      const stored = restore(content, crlf)
      const before = existing !== null && Buffer.byteLength(stored, 'utf8') < basisMaxBytes ? await basis(destination, basisMaxBytes) : null
      await hooks.inspectBeforeMutation?.(source)
      checkAborted('move')
      // After this checkpoint both effects complete and are reported, even if cancellation arrives.
      await publish(destination, destinationDisplay, stored, {
        kind: 'move', preserveFrom: sourceInfo,
        createIfAbsent: expected?.kind === 'createIfAbsent', existingDestination: existing !== null,
      })
      const operation = existing === null ? 'create' : 'update'
      const version = await versionAfter(destination)
      const failure = await remove(source, sourceDisplay)
      const sourceFailure = failure === null ? null : { code: failure.code, message: failure.message }
      return result('move', { operation, version, before, sourceFailure })
    }
  }
}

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

/** Outcome of a compound resolve, stat, and bounded UTF-8 read of one path. */
export type RegularReadResult =
  | { readonly status: 'absent'; readonly target: FsTarget }
  | { readonly status: 'not-file' | 'stream'; readonly target: FsTarget; readonly info: FsInfo }
  | { readonly status: 'file'; readonly target: FsTarget; readonly info: FsInfo; readonly content: string }

/** The `FileSystem` operations built on a {@link FileOperationRunner}, plus compound `readRegular`. */
export interface SharedFileOperations extends Pick<FileSystem,
  | 'resolve' | 'processPath' | 'stat' | 'lstat' | 'readText' | 'readBytes' | 'readByteRange' | 'listDir'
  | 'writeText' | 'writeBytes' | 'editText' | 'patchText' | 'deleteFile' | 'moveFile'> {
  /**
   * Resolve, stat, and read a regular UTF-8 file in one operation.
   * @param path - path to read.
   * @param options - resolution directory, cancellation signal, and optional streaming size threshold.
   * @returns absent, non-regular, stream-threshold, or full UTF-8 content with target and stat metadata.
   */
  readRegular(
    path: string,
    options?: { readonly cwd?: string; readonly signal?: AbortSignal; readonly streamMinSize?: number },
  ): Promise<RegularReadResult>
}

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
  const statInfo = (info: FileOperationInfo): FsInfo => ({ ...metadata(info), type: info.type as FsInfo['type'] })
  const targetOf = (display: string, real: string): FsTarget => ({ targetKey: FsTargetKey(keyOf(real)), displayPath: display })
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
      return targetOf(display, real)
    },
    processPath: pathOf,
    async stat(target, signal) {
      const info = await checked('stat', signal, () => run({ op: 'stat', path: pathOf(target) }, signal))
      // `stat` follows links, so the type is never a link.
      return info === null ? undefined : statInfo(info)
    },
    async lstat(path, opts, signal) {
      const info = await checked('lstat', signal, () => run({ op: 'lstat', path: expand(path), cwd: cwdOf(opts?.cwd) }, signal))
      return info === null ? undefined : metadata(info)
    },
    readText: (target, signal) => run({ op: 'read', path: pathOf(target), display: target.displayPath }, signal),
    async readRegular(path, opts) {
      const outcome = await checked(
        'read',
        opts?.signal,
        () => run({
          op: 'readRegular', path: expand(path), cwd: cwdOf(opts?.cwd),
          ...opts?.streamMinSize === undefined ? {} : { streamMinSize: opts.streamMinSize },
        }, opts?.signal),
      )
      const target = targetOf(outcome.display, outcome.real)
      if (outcome.status === 'absent') return { status: 'absent', target }
      const info = statInfo(outcome.info)
      return outcome.status === 'file' ? { status: 'file', target, info, content: outcome.content } : { status: outcome.status, target, info }
    },
    readBytes: (target, signal, maxBytes) => run({ op: 'bytes', path: pathOf(target), display: target.displayPath, maxBytes }, signal),
    readByteRange: (target, range, signal) =>
      run({ op: 'byteRange', path: pathOf(target), display: target.displayPath, offset: range.offset, length: range.length }, signal),
    async listDir(target, signal): Promise<FsDirEntry[]> {
      const entries = await run({ op: 'list', path: pathOf(target), display: target.displayPath }, signal)
      return entries.map(({ name, display, real, info }) => ({
        name,
        type: (info?.type ?? 'other') as FsDirEntry['type'],
        target: targetOf(display, real),
        ...info === null ? {} : { version: FsVersion(info.version) },
        ...info?.type === 'file' ? { size: info.size } : {},
      }))
    },
    async writeText(target, content, options, signal) {
      const outcome = await run({ op: 'write', path: pathOf(target), display: target.displayPath, content, options, basisMaxBytes }, signal)
      // LF-normalized to share the diff basis with `before`: a CRLF overwrite must not read as every line changed.
      return { ...outcome, version: FsVersion(outcome.version), after: content.replaceAll('\r\n', '\n') }
    },
    async writeBytes(target, data, options, signal) {
      const outcome = await run({ op: 'write', path: pathOf(target), display: target.displayPath, content: data, options, basisMaxBytes: 0 }, signal)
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
