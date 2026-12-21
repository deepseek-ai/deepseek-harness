/** Shared acquisition order and bounded file input for SSH bootstrap binaries. */

import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { SshExecHostError, type SshExecHostErrorCode } from '../errors.ts'

/** A failure on both installation paths retains each cause for the installer to report. */
type BinaryInstallResult<T> = { ok: true; value: T } | { ok: false; remoteError: unknown; hostError: unknown }

interface BinaryInstaller<T> {
  remote(): Promise<T>
  download(): Promise<Uint8Array>
  upload(bytes: Uint8Array): Promise<T>
  /** A lost or untrusted SSH connection cannot be repaired by downloading on this host. */
  cannotFallback?(error: unknown): boolean
}

/**
 * Install from the destination's network first; when that fails, download on this host and upload the payload to the
 * SSH installer. A destination-side installation transfers no executable bytes over SSH.
 * @param installer - release-specific download, verification and installation operations.
 * @param signal - caller cancellation; a phase's own timeout can still permit fallback.
 * @param onFallback - receives the destination's failure before the host download and upload begin.
 * @returns the installed value or the causes of both failed paths.
 * @throws the cancellation reason or a remote failure that does not permit fallback.
 */
export async function installBinaryWithFallback<T>(
  installer: BinaryInstaller<T>, signal: AbortSignal, onFallback: (remoteError: unknown) => void,
): Promise<BinaryInstallResult<T>> {
  signal.throwIfAborted()
  try {
    const value = await installer.remote()
    signal.throwIfAborted()
    return { ok: true, value }
  } catch (remoteError) {
    signal.throwIfAborted()
    if (installer.cannotFallback?.(remoteError) === true) throw remoteError
    onFallback(remoteError)
    try {
      const bytes = await installer.download()
      signal.throwIfAborted()
      const value = await installer.upload(bytes)
      signal.throwIfAborted()
      return { ok: true, value }
    } catch (hostError) {
      signal.throwIfAborted()
      return { ok: false, remoteError, hostError }
    }
  }
}

/**
 * Try the sources in the given order, stopping on cancellation or a non-retryable failure.
 * @param sources - configured sources or a reachability-ranked order.
 * @param attempt - one source's complete attempt, given the count of sources not yet tried, itself included.
 * @param signal - bounds the attempts together.
 * @param code - the installer's error code when more than one source failed.
 * @param cannotRetry - optional classification of errors unrelated to the source.
 * @returns the first successful result.
 */
export async function tryBinarySources<T>(
  sources: readonly [string, ...string[]], attempt: (source: string, sourcesLeft: number) => Promise<T>, signal: AbortSignal,
  code: SshExecHostErrorCode, cannotRetry?: (error: unknown) => boolean,
): Promise<T> {
  const errors: unknown[] = []
  for (const [index, source] of sources.entries()) {
    signal.throwIfAborted()
    try {
      const result = await attempt(source, sources.length - index)
      signal.throwIfAborted()
      return result
    } catch (error) {
      signal.throwIfAborted()
      if (cannotRetry?.(error) === true) throw error
      errors.push(error)
    }
  }
  signal.throwIfAborted()
  if (errors.length === 1) throw errors[0]
  throw new SshExecHostError(code, errors.map(String).join('; '), { cause: errors })
}

/**
 * Read a bootstrap payload without exceeding its size limit.
 * @param chunks - byte stream to consume.
 * @param maxBytes - maximum total byte count.
 * @param signal - cancels consumption.
 * @param code - the installer's error code for oversized data.
 * @param progress - called after each nonempty chunk.
 * @returns a complete bounded payload.
 */
export async function bootstrapBytes(
  chunks: AsyncIterable<Uint8Array>, maxBytes: number, signal: AbortSignal, code: SshExecHostErrorCode,
  progress?: () => void,
): Promise<Buffer> {
  const parts: Uint8Array[] = []
  let size = 0
  for await (const chunk of chunks) {
    signal.throwIfAborted()
    size += chunk.byteLength
    if (size > maxBytes) throw new SshExecHostError(code, `Bootstrap payload exceeded ${maxBytes} bytes.`)
    parts.push(chunk)
    if (chunk.byteLength > 0) progress?.()
  }
  return Buffer.concat(parts, size)
}

/**
 * Read a configured executable from a regular local file; a FIFO is rejected without waiting for a writer.
 * @param path - absolute path to the predownloaded executable.
 * @param options - executable label, size limit and installer's error code.
 * @param signal - cancels the file read.
 * @returns the executable bytes; the caller must verify them before publication.
 */
export async function readBootstrapFile(
  path: string, options: { label: string; maxBytes: number; code: SshExecHostErrorCode }, signal: AbortSignal,
): Promise<Buffer> {
  signal.throwIfAborted()
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    if (!(await file.stat()).isFile()) throw new SshExecHostError(options.code, `${path} must name a regular ${options.label} executable.`)
    return await bootstrapBytes(file.createReadStream({ autoClose: false, signal }), options.maxBytes, signal, options.code)
  } finally {
    await file.close()
  }
}
