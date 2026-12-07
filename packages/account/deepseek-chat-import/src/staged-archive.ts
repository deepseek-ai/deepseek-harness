/**
 * Export archives staged on the Host's disk. One HTTP body is written into a
 * file of the staging directory, bounded by a byte limit. The file's name is
 * removed while the file is open, so its bytes are freed when the file is
 * closed or the Host process ends.
 */

import { randomUUID } from 'node:crypto'
import { mkdir, open, unlink } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { ExportSourceError } from './archive.ts'

/** The parts of a Fetch `Request` or `Response` a bounded write uses. */
export interface BoundedBodySource {
  readonly headers: Headers
  readonly body: ReadableStream<Uint8Array> | null
}

/** One archive staged on disk. */
export interface StagedArchive {
  /** Descriptor of the staged file, open for positioned reads. */
  readonly fd: number
  /**
   * Close the file, which frees its bytes.
   * @returns completes when the descriptor is closed.
   */
  close(): Promise<void>
}

/**
 * Write the whole body into a new file of the staging directory, creating the
 * directory when it is missing.
 * @param directory - staging directory.
 * @param source - request or response whose body is written; the body is cancelled when the write stops early.
 * @param limit - largest accepted size, in bytes.
 * @param signal - cancels the write, which then throws the signal's reason.
 * @param onProgress - bytes written so far and the declared size, or null when none was declared.
 * @returns the staged file, which the caller closes, or undefined as soon as the body would exceed `limit` bytes.
 * @throws {ExportSourceError} `staging-failed` when the directory or the file cannot be created or written.
 */
export async function stageBody(
  directory: string,
  source: BoundedBodySource,
  limit: number,
  signal: AbortSignal,
  onProgress?: (received: number, total: number | null) => void,
): Promise<StagedArchive | undefined> {
  const declared = Number(source.headers.get('content-length') ?? Number.NaN)
  if (declared > limit) {
    await source.body?.cancel()
    return undefined
  }
  const known = Number.isSafeInteger(declared) && declared >= 0
  const reader = source.body?.getReader()
  // Cancelling closes the body and ends the pending read even when the body's source then fails to cancel.
  const stop = (): void => { reader?.cancel(signal.reason).catch(() => undefined) }
  const path = join(directory, `${randomUUID()}.zip`)
  let file: FileHandle | undefined
  let staged = false
  signal.addEventListener('abort', stop, { once: true })
  try {
    const opened = await stored(async () => {
      await mkdir(directory, { recursive: true, mode: 0o700 })
      return open(path, 'wx+', 0o600)
    })
    file = opened
    // Without a name the bytes belong to the descriptor alone: an import that ends without cleanup, as when the Host
    // process is killed, leaves nothing in the directory.
    await stored(() => unlink(path))
    let total = 0
    if (reader !== undefined) {
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
        const { value } = chunk
        total += value.byteLength
        if (total > limit) return undefined
        await stored(() => opened.writeFile(value))
        onProgress?.(total, known ? declared : null)
      }
    }
    signal.throwIfAborted()
    staged = true
    return { fd: opened.fd, close: () => opened.close() }
  } finally {
    signal.removeEventListener('abort', stop)
    if (!staged) {
      // A write that stops early, over the limit, on a failure, or cancelled, releases the body's source and the file.
      stop()
      await file?.close()
    }
  }
}

/**
 * Run one file-system step of the staging.
 * @throws {ExportSourceError} `staging-failed` when the step fails.
 */
async function stored<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step()
  } catch (error) {
    throw new ExportSourceError('staging-failed', `the archive could not be stored in the staging directory: ${String(error)}`, { cause: error })
  }
}
