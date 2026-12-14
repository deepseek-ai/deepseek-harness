/** The ripgrep tarball download that the destination and the host share. */

import type { NpmPackageArtifact } from '@deepseek-ai/dsh-exec-host/bootstrap-releases'

/** Largest tarball a download accepts: the pinned tarballs hold under 3 MiB, so a larger response is never one of them. */
export const RIPGREP_TARBALL_MAX_BYTES = 64 * 1024 * 1024

/** One tarball to download, verify and unpack. */
export interface RipgrepDownload extends Pick<NpmPackageArtifact, 'integrity' | 'member' | 'executableSha256'> {
  /** Tarball URL. */
  readonly url: string
  /** Largest response body accepted, announced or received. */
  readonly maxBytes: number
  /** Time the whole download may take. */
  readonly timeoutMs: number
  /** Time the download may go without receiving bytes, from the request until the last chunk. */
  readonly stallTimeoutMs: number
}

/**
 * Download one ripgrep package tarball, verify its integrity, extract its executable member and verify its digest. The
 * bootstrap script runs this function's source text on the destination, so it reads only its parameters, globals and
 * `process.getBuiltinModule`. The archive reader handles the regular ustar entries these
 * tarballs contain; an integrity-verified tarball is the only input it reads.
 * @param download - the tarball, its integrity, the executable's member and digest, the size cap and the timeouts.
 * @param signal - ends the download with its reason; omitted on the destination.
 * @returns the executable's bytes.
 * @throws Error naming the URL when the request fails, times out, stalls, answers with an error status, sends more than
 * `maxBytes`, fails verification or holds no executable; the reason of `signal` when it aborts.
 */
export async function downloadRipgrep(download: RipgrepDownload, signal?: AbortSignal): Promise<Uint8Array> {
  const { url, integrity, member, executableSha256, maxBytes, timeoutMs, stallTimeoutMs } = download
  const { createHash } = process.getBuiltinModule('node:crypto')
  const { gunzipSync } = process.getBuiltinModule('node:zlib')
  const controller = new AbortController()
  const stopped = signal === undefined ? controller.signal : AbortSignal.any([controller.signal, signal])
  const total = setTimeout(() => { controller.abort(new Error(`it did not finish within ${timeoutMs} ms`)) }, timeoutMs)
  let stall: NodeJS.Timeout | undefined
  const waiting = (): void => {
    clearTimeout(stall)
    stall = setTimeout(() => { controller.abort(new Error(`no data arrived for ${stallTimeoutMs} ms`)) }, stallTimeoutMs)
  }
  const chunks: Uint8Array[] = []
  try {
    waiting()
    const response = await fetch(url, { signal: stopped })
    const { body } = response
    const announced = Number(response.headers.get('content-length') ?? 0)
    let refused: string | undefined
    if (!response.ok || body === null) refused = `the registry answered HTTP ${response.status}`
    else if (announced > maxBytes) refused = `the registry announced ${announced} bytes, more than ${maxBytes}`
    if (body === null || refused !== undefined) {
      // An unread body would keep the connection busy until the response ends.
      await body?.cancel()
      throw new Error(refused)
    }
    let received = 0
    for await (const chunk of body) {
      received += chunk.length
      if (received > maxBytes) throw new Error(`the registry sent more than ${maxBytes} bytes`)
      chunks.push(chunk)
      waiting()
    }
  } catch (error) {
    signal?.throwIfAborted()
    const { message, cause } = error as Error & { cause?: { message?: unknown } }
    const detail = typeof cause?.message === 'string' ? `${message} (${cause.message})` : message
    throw new Error(`Cannot download ${url}: ${detail}`, { cause: error })
  } finally {
    clearTimeout(total)
    clearTimeout(stall)
  }
  const tarball = Buffer.concat(chunks)
  const actual = `sha512-${createHash('sha512').update(tarball).digest('base64')}`
  if (actual !== integrity) throw new Error(`${url} failed verification: expected integrity ${integrity}, found ${actual}`)
  const archive = gunzipSync(tarball)
  const text = (header: Buffer, start: number, end: number): string => header.subarray(start, end).toString('utf8').replace(/\0.*$/s, '')
  for (let offset = 0; offset + 512 <= archive.length;) {
    const header = archive.subarray(offset, offset + 512)
    const name = [text(header, 345, 500), text(header, 0, 100)].filter(part => part !== '').join('/')
    if (name === '') break
    const size = Number.parseInt(text(header, 124, 136).trim(), 8)
    offset += 512
    if (name === member && text(header, 156, 157) === '0') {
      const executable = archive.subarray(offset, offset + size)
      const digest = createHash('sha256').update(executable).digest('hex')
      if (digest !== executableSha256) {
        throw /* plain-error: this source text runs on the destination, where HarnessError is unavailable. */ new Error(
          `${url} holds a ${member} with SHA-256 ${digest}, not the pinned ${executableSha256}`,
        )
      }
      return executable
    }
    offset += Math.ceil(size / 512) * 512
  }
  throw /* plain-error: this source text runs on the destination, where HarnessError is unavailable. */ new Error(
    `${url} holds no ${member}`,
  )
}
