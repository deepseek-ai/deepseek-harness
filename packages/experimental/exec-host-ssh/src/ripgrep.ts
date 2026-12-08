/**
 * The ripgrep release the SSH provider installs on a destination, and the download that the destination and the host
 * share. The release matches the packaged `@vscode/ripgrep` that local `glob` and `grep` run.
 */

/** What one target's build of a pinned release must match. */
export interface RipgrepBuild {
  /** SRI `sha512-` integrity of the `@vscode/ripgrep-<platform>-<arch>` package tarball. */
  readonly integrity: string
  /** Lowercase hexadecimal SHA-256 digest of the tarball's `package/bin/rg`. */
  readonly sha256: string
}

/** One pinned ripgrep release: its `@vscode/ripgrep` version and the build of each target it ships. */
export interface RipgrepRelease {
  /** Version of every `@vscode/ripgrep-<platform>-<arch>` package of the release; installed file names carry it. */
  readonly version: string
  /** Builds by Node's `<process.platform>-<process.arch>`. */
  readonly builds: Readonly<Record<string, RipgrepBuild>>
}

/**
 * The Linux and macOS targets that `@vscode/ripgrep` 1.18.0 lists, the release local search runs. A test compares the
 * integrity with that package's optional dependencies and `pnpm-lock.yaml`, and this host's digest with the executable
 * its own platform package installed.
 */
export const RIPGREP_RELEASE: RipgrepRelease = {
  version: '1.18.0',
  builds: {
    'darwin-arm64': {
      integrity: 'sha512-r3ktHSvbFycQNF6sl7sNDPocpsI7J+mEzh1IaZFkY0spm3k2Z9t8hPAeOK7+p0l6p6/swkQC14XWX01low+94Q==',
      sha256: '6ef40346bf31fcce79d9614c7745c198542925a0c7d4911e1ffe794c53392ac1',
    },
    'darwin-x64': {
      integrity: 'sha512-25b4gWbL138dGuQU244ebCKKc0q05ULBMoFSz9oAEUHNeqK/lOJViDS7DRvbDazzAzSEdan391Znks/R5mkaTQ==',
      sha256: 'f999495980a5e6f1e7d26461ef5768b4013a62df610ed7d77a8b2de247a5b228',
    },
    'linux-arm': {
      integrity: 'sha512-GDAvufNDHu8zqLEmXstalQF0Wh6wQvdsBi/Vg3Yi3CK4a8XoFXqqXVEHEZ9xQz3t0NfoSEc9JbvK9DDS6FxyxQ==',
      sha256: '0d8353810445d0606cc3c714601fd6ed0465b03746107ce2bb173499ffc34a67',
    },
    'linux-arm64': {
      integrity: 'sha512-lQ/5zTG++U0E3IhVgS4EPTTn/U4okncaRMM5GOFfOYZywS4nuD31GhkHbNYlDk5CuDC68+hYJ0/eQeyCKJDA+g==',
      sha256: 'e152ea689d6e8420357e592f0d8253b96476c164118ca3e6e13074fa1705ddda',
    },
    'linux-ia32': {
      integrity: 'sha512-YWLkSUtFd4Jh5EepIhA9RJSfv3uMAVMo+2rBIGHPBnvgLrZciIs2cDKei1/p6Wc/aCzUoHyMAg2R6tw4ZCBKGg==',
      sha256: '47763deda9f135d94176258090162bc2b2faece1bb8b806c5d02be4e9ac43f18',
    },
    'linux-ppc64': {
      integrity: 'sha512-quXVY8fwQ8O/lvU1yrSqSl3jlUzysRSb+AfUfCL/tRtphxsKlFvPAejryZ6vg4Bgvn8XL74xb4qMCDmWgYrT5w==',
      sha256: '921b000ad16eda974d9dffc1780771c917b540429b7afc4f72d1742d742abbf2',
    },
    'linux-riscv64': {
      integrity: 'sha512-f5kBQBrWfQt8Q7OhSORuNDei5dkYagBj3y4jImSUXGMy8B/Ke7SltSRcUtjPv166FAFfHCAmWuZp3+cWnX2/Vw==',
      sha256: 'c0a0ed0c04224325ea9b9929ef8a7daf5fa2a3a6713d6f466ac0df820c079808',
    },
    'linux-s390x': {
      integrity: 'sha512-rTOcJFGGcl2c07RUOWUo4U1ndnemKhY6A9hnMB18uk7jSgJc0d/QLBGWMWpumdtoJtpizn/wIv5mXIisJukusQ==',
      sha256: '3932fc118f402eb72cc180d6238ed4d805a375c513613e3ce61320433cc6d760',
    },
    'linux-x64': {
      integrity: 'sha512-mQ3bVrUpnD2vs7QT0vX90Lt0cnUq467uFtEktIdsJJmW296RoSULRGqWgzG1AKxyBpNDD6l4ZO4qKf6SgyC23Q==',
      sha256: '193906679498de4d939345b937fa24e0e69a03c244bd70c859f5e41232713f21',
    },
  },
}

/** Largest tarball a download accepts: the pinned tarballs hold under 3 MiB, so a larger response is never one of them. */
export const RIPGREP_TARBALL_MAX_BYTES = 64 * 1024 * 1024

/** One tarball to download, verify and unpack. */
export interface RipgrepDownload extends RipgrepBuild {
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
 * Download one `@vscode/ripgrep-<platform>-<arch>` tarball, verify its integrity, extract `package/bin/rg` and verify
 * its digest. The bootstrap script runs this function's source text on the destination, so it reads only its
 * parameters, globals and `process.getBuiltinModule`. The archive reader handles the regular ustar entries these
 * tarballs contain; an integrity-verified tarball is the only input it reads.
 * @param download - the tarball, its integrity, the executable's digest, the size cap and the timeouts.
 * @param signal - ends the download with its reason; omitted on the destination.
 * @returns the executable's bytes.
 * @throws Error naming the URL when the request fails, times out, stalls, answers with an error status, sends more than
 * `maxBytes`, fails verification or holds no executable; the reason of `signal` when it aborts.
 */
export async function downloadRipgrep(download: RipgrepDownload, signal?: AbortSignal): Promise<Uint8Array> {
  const { url, integrity, sha256, maxBytes, timeoutMs, stallTimeoutMs } = download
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
    if (name === 'package/bin/rg' && text(header, 156, 157) === '0') {
      const executable = archive.subarray(offset, offset + size)
      const digest = createHash('sha256').update(executable).digest('hex')
      if (digest !== sha256) throw new Error(`${url} holds a package/bin/rg with SHA-256 ${digest}, not the pinned ${sha256}`)
      return executable
    }
    offset += Math.ceil(size / 512) * 512
  }
  throw new Error(`${url} holds no package/bin/rg`)
}
