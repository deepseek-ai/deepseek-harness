/** Bounded reads of operating-system metadata files, with descriptor ownership through close. */
import { createReadStream, type ReadStream } from 'node:fs'
import type { QueryResult } from './system-query.ts'
import type { DeviceInfoMissingReason, SystemCollectOptions } from './result-types.ts'

/**
 * Read a fixed metadata file without retaining bytes beyond the caller's limit.
 * @param path - operating-system metadata path, never caller-supplied filesystem input.
 * @param options - validated byte/time limits and owner cancellation.
 * @returns file contents or a fixed failure reason after the descriptor closes.
 */
export async function readSystemFile(path: string, options: SystemCollectOptions): Promise<QueryResult> {
  const timeout = new AbortController()
  const signal = AbortSignal.any([options.signal, timeout.signal])
  const timer = setTimeout(() => { timeout.abort() }, options.timeoutMillis)
  timer.unref()
  let stream: ReadStream
  try {
    stream = createReadStream(path, { signal, start: 0, end: options.maxOutputBytes,
      highWaterMark: Math.min(64 * 1024, options.maxOutputBytes + 1) })
  } catch (_openFailed) {
    // No descriptor exists after synchronous stream construction fails.
    clearTimeout(timer)
    return { kind: 'missing', reason: 'query-failed' }
  }
  const chunks: Buffer[] = []
  let size = 0
  let failure: DeviceInfoMissingReason | undefined
  stream.on('data', (chunk) => {
    // Without a text encoding, ReadStream emits buffers.
    const bytes = chunk as Buffer
    size += bytes.length
    if (size > options.maxOutputBytes) {
      failure = 'output-limit'
      stream.destroy()
    } else chunks.push(bytes)
  })
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (failure !== undefined) return
    if (timeout.signal.aborted && !options.signal.aborted) failure = 'timeout'
    else if (error.code === 'ENOENT' || error.code === 'ENOTDIR') failure = 'unavailable'
    else if (error.code === 'EACCES' || error.code === 'EPERM') failure = 'permission-denied'
    else failure = 'query-failed'
  })
  await new Promise<void>((resolve) => { stream.once('close', () => { resolve() }) })
  clearTimeout(timer)
  if (failure !== undefined) return { kind: 'missing', reason: failure }
  return { kind: 'value', stdout: Buffer.concat(chunks).toString('utf8') }
}
