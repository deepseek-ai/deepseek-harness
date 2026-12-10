/**
 * The `FileSystem` operations of a registered execution host: {@link fileOperation} runs where the file lives
 * through `ctx.execHosts`. `@deepseek-ai/dsh-exec-host` is imported only for types; callers pass the registry they
 * read with `ctx.get('execHosts')`. A mutation takes its sandbox policy per call, as every `FileSystem` mutation
 * does, and its runs carry it to the exec host, which enforces it itself — the daemon's file guard refuses a denied
 * write before it touches the file, so a denial arrives as `FS_SANDBOX_DENIED` here. The rules themselves are
 * `fileOperation` from `@deepseek-ai/dsh-util-file-operations`, the same function `LocalFileSystem` runs on this host,
 * so an exec host's files and the local provider's cannot diverge.
 * @module @deepseek-ai/dsh-fs-exec-host
 */

import type { ExecHostHandle, ExecHostRegistry, ExecHostRemoteFailure, ExecHostRunner } from '@deepseek-ai/dsh-exec-host'
import { FS_ERROR_CODES, FsError, type FileSystem, type FsTarget } from '@deepseek-ai/dsh-fs'
import { fileOperation, fileOperations, type FileOperationRequest, type FileOperationResults, type SharedFileOperations } from '@deepseek-ai/dsh-util-file-operations'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import { z } from 'zod'

/**
 * The `FileSystem` operations one registered exec host provides. A mutation's `sandboxPolicy` names paths on that
 * machine; the exec host enforces it there, and an omitted policy runs the mutation unconfined.
 */
export type ExecHostFileOperations = Pick<FileSystem,
  | 'resolve' | 'processPath' | 'stat' | 'lstat' | 'readText' | 'streamText' | 'readBytes' | 'listDir'
  | 'writeText' | 'writeBytes' | 'editText' | 'patchText' | 'deleteFile' | 'moveFile'>
  & Pick<SharedFileOperations, 'readRegular'>

const info = z.object({ version: z.string(), type: z.enum(['file', 'directory', 'symlink', 'other']), size: z.number(), mode: z.number() })
const operation = z.enum(['create', 'update'])
const results: { readonly [K in keyof FileOperationResults]: z.ZodType<FileOperationResults[K]> } = {
  resolve: z.object({ display: z.string(), real: z.string() }),
  stat: info.nullable(),
  list: z.array(z.object({ name: z.string(), display: z.string(), real: z.string(), info: info.nullable() })),
  lstat: info.nullable(),
  read: z.string(),
  readRegular: z.discriminatedUnion('status', [
    z.object({ status: z.literal('absent'), display: z.string(), real: z.string() }),
    z.object({ status: z.literal('not-file'), display: z.string(), real: z.string(), info }),
    z.object({ status: z.literal('stream'), display: z.string(), real: z.string(), info }),
    z.object({ status: z.literal('file'), display: z.string(), real: z.string(), info, content: z.string() }),
  ]),
  text: z.object({ text: z.string(), tail: z.instanceof(Uint8Array) }),
  bytes: z.instanceof(Uint8Array),
  write: z.object({ operation, version: z.string(), before: z.string().nullable() }),
  edit: z.object({ version: z.string(), before: z.string(), after: z.string() }),
  load: z.object({ content: z.string(), crlf: z.boolean(), version: z.string() }),
  store: z.object({ version: z.string() }),
  delete: z.object({ before: z.string().nullable() }),
  move: z.object({
    operation, version: z.string(), before: z.string().nullable(),
    sourceFailure: z.object({ code: z.enum(FS_ERROR_CODES), message: z.string() }).nullable(),
  }),
}

/**
 * The exec-host seam's code for a file effect its sandbox denied; `@deepseek-ai/dsh-exec-host` exports this
 * constant, which stays a literal here because this package reads the seam as types only. Route on the code alone: the
 * daemon artifact carries no harness error class, so the failure crosses under a name of its own.
 */
const SANDBOX_DENIED = 'SANDBOX_DENIED'

/**
 * The exec-host seam's code for a policy it cannot enforce; like {@link SANDBOX_DENIED} it stays a literal here
 * because this package reads the seam as types only.
 */
const SANDBOX_UNAVAILABLE = 'SANDBOX_UNAVAILABLE'

/** The verb and path that name a request in diagnostics. */
function subject(request: FileOperationRequest): { verb: string; display: string } {
  switch (request.op) {
    case 'resolve': return { verb: 'resolve', display: request.path }
    case 'stat': return { verb: 'stat', display: request.path }
    case 'lstat': return { verb: 'lstat', display: request.path }
    case 'list': return { verb: 'list', display: request.display }
    case 'readRegular': return { verb: 'read', display: request.path }
    case 'read':
    case 'text':
    case 'bytes': return { verb: 'read', display: request.display }
    case 'load':
    case 'store': return { verb: request.verb, display: request.display }
    case 'move': return { verb: 'move', display: request.sourceDisplay }
    case 'write':
    case 'edit':
    case 'delete': return { verb: request.op, display: request.display }
  }
}

/**
 * The `FsError` for a failed run.
 * - The caller's cancellation is `FS_ABORTED`.
 * - A file effect the exec host's sandbox denied is `FS_SANDBOX_DENIED`, the code this host's own confining
 *   filesystem reports, so callers need no exec-host-specific denial path.
 * - An exec host that cannot enforce the run's policy keeps its own `SANDBOX_UNAVAILABLE`, which no file operation
 *   caused.
 * - A filesystem failure the function the exec host ran raised keeps its `FS_*` code.
 * - Every other failed run — an unreachable daemon, a lost connection, and a defect that function threw, which all
 *   arrive as `EXEC_HOST_RUN_FAILED` — is `FS_IO_ERROR` carrying the exec host's message, so a daemon-side defect
 *   is reported as an exec-host failure rather than propagated.
 * - A failure without a string code, raised by the registry itself before or after the run, is returned unchanged.
 */
function runError(error: unknown, request: FileOperationRequest, signal: AbortSignal | undefined): unknown {
  const { verb, display } = subject(request)
  if (signal?.aborted === true) return new FsError(`${verb} aborted`, 'FS_ABORTED', { cause: error })
  const code = (error as { code?: unknown } | null)?.code
  if (!(error instanceof Error) || typeof code !== 'string') return error
  // A policy the exec host cannot enforce is the exec host's failure, not a file failure: it keeps the code the
  // exec host gave it and reaches the model as the same SANDBOX_UNAVAILABLE a local executor raises.
  if (code === SANDBOX_UNAVAILABLE) return error
  const failure = code === 'EXEC_HOST_RUN_FAILED' ? (error as Error & { readonly remote?: ExecHostRemoteFailure }).remote : undefined
  if (failure?.code === SANDBOX_DENIED) return new FsError(failure.message, 'FS_SANDBOX_DENIED', { cause: error })
  const fsCode = FS_ERROR_CODES.find(known => known === failure?.code)
  if (failure !== undefined && fsCode !== undefined) return new FsError(failure.message, fsCode, { cause: error })
  return new FsError(`cannot ${verb} "${display}": ${error.message}`, 'FS_IO_ERROR', { cause: error })
}

/**
 * The file operations of the exec hosts of one registry. Construct one per registry instance, such as when the
 * service loads; the constructor defines the exec-host functions once and contacts no exec host.
 */
export class ExecHostFiles {
  private readonly runners: { readonly [K in keyof FileOperationResults]: ExecHostRunner<FileOperationRequest, FileOperationResults[K]> }
  private readonly maxMessageBytes: number

  /** @param execHosts - the registry that runs the operations. */
  constructor(execHosts: Pick<ExecHostRegistry, 'define' | 'limits'>) {
    const define = <K extends keyof FileOperationResults>(op: K) =>
      execHosts.define<FileOperationRequest, FileOperationResults[K]>(fileOperation, { result: results[op] })
    this.runners = {
      resolve: define('resolve'), stat: define('stat'), list: define('list'), lstat: define('lstat'), read: define('read'),
      readRegular: define('readRegular'), text: define('text'), bytes: define('bytes'), write: define('write'), edit: define('edit'),
      load: define('load'), store: define('store'), delete: define('delete'), move: define('move'),
    }
    this.maxMessageBytes = execHosts.limits.maxMessageBytes
  }

  /**
   * File operations on one registered exec host, with the rules of the local filesystem. A target's `targetKey` is
   * the handle and the exec host's realpath separated by NUL, so targets of different exec hosts, and of the local
   * filesystem, never share a key; `processPath` is that realpath. Relative paths resolve against `cwd`, else the
   * daemon's working directory; `~` is not expanded. Reads carry no sandbox policy, because no mode restricts reading;
   * each run of a mutation carries the mutation's `sandboxPolicy`, which the exec host enforces against its own
   * paths. Each operation is one run, except that a patch or move loads its source,
   * applies the hunks here, and stores under the loaded version; no lock spans two runs, so another writer in the
   * exec host between a version check and publication is not detected. A result larger than half the connection's
   * message limit fails `FS_TOO_LARGE`; `streamText` yields the whole text as one chunk.
   * @param handle - the exec host.
   * @returns operations whose targets belong to `handle`.
   */
  files(handle: ExecHostHandle): ExecHostFileOperations {
    const { runners } = this
    // Half the message carries a string at two bytes per UTF-16 unit; the margin covers the rest of the result.
    const capacity = Math.floor((this.maxMessageBytes - 4096) / 2)
    const pathOf = (target: FsTarget): string => target.targetKey.slice(target.targetKey.lastIndexOf('\u0000') + 1)
    /** The operations whose runs carry `sandbox`, or no policy when it is undefined. */
    const operations = (sandbox: SandboxExecutionPolicy | undefined) => fileOperations(
      async <R extends FileOperationRequest>(request: R, signal?: AbortSignal): Promise<FileOperationResults[R['op']]> => {
        const runner = runners[request.op] as ExecHostRunner<FileOperationRequest, FileOperationResults[R['op']]>
        try {
          const options = { signal: signal ?? new AbortController().signal, ...sandbox === undefined ? {} : { sandbox } }
          return await runner(handle, request, options)
        } catch (error) {
          throw runError(error, request, signal)
        }
      },
      { keyOf: real => `${handle}\u0000${real}`, pathOf, cwd: undefined, basisMaxBytes: capacity, maxTextUnits: capacity },
    )
    const reads = operations(undefined)
    return {
      ...reads,
      writeText: (target, content, expected, signal, sandboxPolicy) =>
        operations(sandboxPolicy).writeText(target, content, expected, signal),
      writeBytes: (target, data, expected, signal, sandboxPolicy) =>
        operations(sandboxPolicy).writeBytes(target, data, expected, signal),
      editText: (target, edit, expected, signal, sandboxPolicy) => operations(sandboxPolicy).editText(target, edit, expected, signal),
      patchText: (target, hunks, expected, signal, sandboxPolicy) =>
        operations(sandboxPolicy).patchText(target, hunks, expected, signal),
      deleteFile: (target, expected, signal, sandboxPolicy) => operations(sandboxPolicy).deleteFile(target, expected, signal),
      moveFile: (source, destination, moveOptions, signal, sandboxPolicy) =>
        operations(sandboxPolicy).moveFile(source, destination, moveOptions, signal),
      async streamText(target, signal) {
        // Failures reject this call rather than the first iteration.
        const text = await reads.readText(target, signal)
        return (async function* () { yield await Promise.resolve(text) })()
      },
      readBytes: (target, signal, maxBytes) => reads.readBytes(target, signal, Math.min(maxBytes, 2 * capacity)),
    }
  }
}
