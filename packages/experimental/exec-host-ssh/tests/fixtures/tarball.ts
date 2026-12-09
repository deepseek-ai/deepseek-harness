/** Tarballs of the layout `@vscode/ripgrep-<platform>-<arch>` packages use, and a local registry that serves them. */
import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { gzipSync } from 'node:zlib'
import type { BootstrapRelease } from '@deepseek-ai/dsh-exec-host/bootstrap-releases'

/** One archive entry; `type` is the ustar type flag, `0` for a regular file. */
export interface TarEntry {
  readonly name: string
  readonly prefix?: string
  readonly type?: string
  readonly body: Buffer
}

/**
 * Pack entries as a gzipped ustar archive.
 * @param entries - the entries, in order.
 * @returns the gzipped archive, ending with the two zero blocks ustar requires.
 */
export function gzipTar(entries: readonly TarEntry[]): Buffer {
  const blocks: Buffer[] = []
  for (const { name, prefix, type = '0', body } of entries) {
    const header = Buffer.alloc(512)
    header.write(name, 0)
    header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124)
    header.write(type, 156)
    header.write('ustar\0', 257)
    if (prefix !== undefined) header.write(prefix, 345)
    blocks.push(header, body, Buffer.alloc((512 - body.length % 512) % 512))
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))
}

/**
 * The SRI integrity npm records for a tarball.
 * @param tarball - the complete tarball.
 * @returns its `sha512-` integrity.
 */
export function integrityOf(tarball: Buffer): string {
  return `sha512-${createHash('sha512').update(tarball).digest('base64')}`
}

/** One answer of a test registry; `hold` sends the body and then keeps the response open. */
export interface Answer {
  readonly status: number
  readonly body: Buffer
  readonly hold?: boolean
}

/**
 * Start a registry on 127.0.0.1 that answers every request through `answer`.
 * @param servers - receives the server, which the caller closes.
 * @param answer - the answer to the request, given its path.
 * @returns the registry's base URL.
 */
export async function serve(servers: Server[], answer: (path: string) => Answer): Promise<string> {
  const server = createServer((request, response) => {
    const { status, body, hold } = answer(request.url ?? '/')
    response.writeHead(status)
    if (hold === true) response.write(body)
    else response.end(body)
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

/**
 * A pinned ripgrep release in the layout of the shared release table, with one `@vscode/ripgrep-<target>` package per
 * target.
 * @param version - package version of every build.
 * @param builds - each target's tarball integrity and executable SHA-256.
 * @returns the release.
 */
export function ripgrepRelease(
  version: string, builds: Readonly<Record<string, { integrity: string; sha256: string }>>,
): BootstrapRelease<'ripgrep'> {
  return {
    name: 'ripgrep',
    version,
    builds: Object.entries(builds).map(([target, { integrity, sha256 }]) => ({
      target,
      artifact: { source: 'npm', package: `@vscode/ripgrep-${target}`, format: 'tar.gz', integrity, member: 'package/bin/rg', executableSha256: sha256 },
    })),
  }
}
