/** Bounded in-memory read of one HTTP body. */

/** The parts of a Fetch `Request` or `Response` a bounded read uses. */
export interface BoundedBodySource {
  readonly headers: Headers
  readonly body: ReadableStream<Uint8Array> | null
}

/**
 * Read the whole body into one buffer sized from a valid `content-length`,
 * growing only when the body is longer than declared.
 * @param source - request or response whose body is read; the body is cancelled when the read stops early.
 * @param limit - largest accepted size, in bytes.
 * @param signal - cancels the read, which then throws the signal's reason.
 * @param onProgress - bytes read so far and the declared size, or null when none was declared.
 * @returns the bytes, or undefined as soon as the body would exceed `limit` bytes.
 */
export async function readBounded(
  source: BoundedBodySource, limit: number, signal: AbortSignal, onProgress?: (received: number, total: number | null) => void,
): Promise<Uint8Array | undefined> {
  const declared = Number(source.headers.get('content-length') ?? Number.NaN)
  if (declared > limit) {
    await source.body?.cancel()
    return undefined
  }
  const known = Number.isSafeInteger(declared) && declared >= 0
  let buffer = new Uint8Array(known ? declared : 0)
  let total = 0
  if (source.body !== null) {
    const reader = source.body.getReader()
    // Cancelling closes the body and ends the pending read even when the body's source then fails to cancel.
    const stop = (): void => { reader.cancel(signal.reason).catch(() => undefined) }
    signal.addEventListener('abort', stop, { once: true })
    try {
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
        const end = total + chunk.value.byteLength
        if (end > limit) {
          await reader.cancel()
          return undefined
        }
        if (end > buffer.byteLength) {
          const grown = new Uint8Array(Math.min(limit, Math.max(end, buffer.byteLength * 2)))
          grown.set(buffer.subarray(0, total))
          buffer = grown
        }
        buffer.set(chunk.value, total)
        total = end
        onProgress?.(total, known ? declared : null)
      }
    } finally {
      signal.removeEventListener('abort', stop)
    }
  }
  signal.throwIfAborted()
  return total === buffer.byteLength ? buffer : buffer.subarray(0, total)
}
