/**
 * The pinned ripgrep release and the download that the destination and the host share: the table matches the
 * `@vscode/ripgrep` release local search runs, and a download is bounded, verified and unpacked, or fails with its URL
 * and cause.
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { BOOTSTRAP_RELEASES } from '@deepseek-ai/dsh-exec-host/bootstrap-releases'
import { downloadRipgrep, RIPGREP_TARBALL_MAX_BYTES, type RipgrepDownload } from '../src/bootstrap/ripgrep.ts'
import { gzipTar, integrityOf, serve } from './fixtures/tarball.ts'

const servers: Server[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
})

const sha256 = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex')
const executable = Buffer.from('#!/bin/sh\necho rg\n')

/** Download settings for `url` that a test does not mean to exhaust. */
const settings = (url: string, integrity: string, digest = sha256(executable)): RipgrepDownload => ({
  url, integrity, member: 'package/bin/rg', executableSha256: digest,
  maxBytes: RIPGREP_TARBALL_MAX_BYTES, timeoutMs: 10_000, stallTimeoutMs: 10_000,
})

const [, pinned] = BOOTSTRAP_RELEASES

describe('pinned ripgrep release', () => {
  it('pins every Linux and macOS package of the @vscode/ripgrep release local search runs, with its locked integrity', async () => {
    const lockfile = await readFile(new URL('../../../../pnpm-lock.yaml', import.meta.url), 'utf8')
    // The importer of the package that runs local search names the release.
    const importer = new RegExp(
      "\\n {2}packages/util/ripgrep:\\n {4}dependencies:\\n {6}'@vscode/ripgrep':\\n {8}specifier: \\S+\\n {8}version: (\\S+)\\n",
    ).exec(lockfile)
    const version = importer?.[1]
    expect(version).toBe(pinned.version)
    const snapshot = new RegExp(`\\n {2}'@vscode/ripgrep@${version}':\\n {4}optionalDependencies:\\n((?: {6}.+\\n)+)`).exec(lockfile)
    const optional = [...snapshot![1]!.matchAll(/'@vscode\/ripgrep-(\S+)': (\S+)/g)]
      .map(([, target, pinned]) => [target!, pinned!] as const)
    const posix = optional.filter(([target]) => !target.startsWith('win32-'))
    expect(posix.map(([, pinned]) => pinned)).toEqual(posix.map(() => version))
    const locked = Object.fromEntries(posix.map(([target]) => {
      const entry = new RegExp(`\\n {2}'@vscode/ripgrep-${target}@${version}':\\n {4}resolution: \\{integrity: (\\S+)\\}`).exec(lockfile)
      return [target, entry?.[1]]
    }))
    expect(Object.fromEntries(pinned.builds.map(({ target, artifact }) => [target, artifact.integrity]))).toEqual(locked)
    expect(pinned.builds.map(({ artifact }) => artifact.package)).toEqual(pinned.builds.map(({ target }) => `@vscode/ripgrep-${target}`))
  })

  const host = `${process.platform}-${process.arch}`
  const hostBuild = pinned.builds.find(build => build.target === host)?.artifact
  it.skipIf(hostBuild === undefined)('pins the digest of the executable this host\'s platform package installed', async () => {
    // `@vscode/ripgrep` resolves its platform package from its own directory, as the packaged search does.
    const local = createRequire(new URL('../../../util/ripgrep/package.json', import.meta.url))
    const binary = createRequire(local.resolve('@vscode/ripgrep')).resolve(`@vscode/ripgrep-${host}/bin/rg`)
    expect(sha256(await readFile(binary))).toBe(hostBuild?.executableSha256)
  })
})

describe('ripgrep download', () => {
  it('verifies the tarball and extracts package/bin/rg, after other entries and with a split name', async () => {
    const tarball = gzipTar([
      { name: 'package/package.json', body: Buffer.from('{}') },
      { name: 'package/bin', type: '5', body: Buffer.alloc(0) },
      { name: 'rg', prefix: 'package/bin', type: '2', body: Buffer.alloc(0) },
      { name: 'rg', prefix: 'package/bin', body: executable },
    ])
    const url = await serve(servers, () => ({ status: 200, body: tarball }))
    expect(Buffer.from(await downloadRipgrep(settings(`${url}/rg.tgz`, integrityOf(tarball))))).toEqual(executable)
  })

  it('rejects a tarball that fails verification, holds another executable or holds none', async () => {
    const tarball = gzipTar([{ name: 'package/README.md', body: Buffer.from('no binary') }])
    const url = await serve(servers, () => ({ status: 200, body: tarball }))
    const other = `sha512-${createHash('sha512').update('other').digest('base64')}`
    await expect(downloadRipgrep(settings(`${url}/rg.tgz`, other))).rejects
      .toThrow(`${url}/rg.tgz failed verification: expected integrity ${other}, found ${integrityOf(tarball)}`)
    await expect(downloadRipgrep(settings(`${url}/rg.tgz`, integrityOf(tarball)))).rejects.toThrow(`${url}/rg.tgz holds no package/bin/rg`)
    const replaced = gzipTar([{ name: 'package/bin/rg', body: Buffer.from('another executable') }])
    const replacing = await serve(servers, () => ({ status: 200, body: replaced }))
    await expect(downloadRipgrep(settings(`${replacing}/rg.tgz`, integrityOf(replaced)))).rejects
      .toThrow(`${replacing}/rg.tgz holds a package/bin/rg with SHA-256 ${sha256('another executable')}, not the pinned ${sha256(executable)}`)
    // An archive that ends without its closing blocks ends the search the same way.
    const truncated = gzipSync(Buffer.alloc(100))
    const short = await serve(servers, () => ({ status: 200, body: truncated }))
    await expect(downloadRipgrep(settings(`${short}/rg.tgz`, integrityOf(truncated)))).rejects.toThrow('holds no package/bin/rg')
  })

  it('names the URL and the cause of a failed request', async () => {
    const url = await serve(servers, path => ({ status: path === '/empty' ? 204 : 404, body: Buffer.from('not found') }))
    await expect(downloadRipgrep(settings(`${url}/rg.tgz`, 'sha512-x'))).rejects.toThrow(`Cannot download ${url}/rg.tgz: the registry answered HTTP 404`)
    await expect(downloadRipgrep(settings(`${url}/empty`, 'sha512-x'))).rejects.toThrow(`Cannot download ${url}/empty: the registry answered HTTP 204`)
    const closed = createServer()
    await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve))
    const { port } = closed.address() as AddressInfo
    await new Promise(resolve => closed.close(resolve))
    await expect(downloadRipgrep(settings(`http://127.0.0.1:${port}/rg.tgz`, 'sha512-x'))).rejects
      .toThrow(new RegExp(`^Cannot download http://127\\.0\\.0\\.1:${port}/rg\\.tgz: fetch failed \\(.*ECONNREFUSED`))
  })

  it('cancels the body of an error response and of a response over the size cap', async () => {
    const ended: string[] = []
    // Each response sends part of its body and stays open, so only the client can end it.
    const server = createServer((request, response) => {
      response.on('close', () => { ended.push(request.url ?? '') })
      if (request.url === '/large') response.writeHead(200, { 'content-length': '2000' })
      else if (request.url === '/missing') response.writeHead(404)
      else response.writeHead(200)
      response.write(Buffer.alloc(request.url === '/streamed' ? 1500 : 10))
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const capped = (path: string): RipgrepDownload => ({ ...settings(`${url}${path}`, 'sha512-x'), maxBytes: 1000 })
    await expect(downloadRipgrep(capped('/missing'))).rejects.toThrow(`Cannot download ${url}/missing: the registry answered HTTP 404`)
    await expect(downloadRipgrep(capped('/large'))).rejects.toThrow(`Cannot download ${url}/large: the registry announced 2000 bytes, more than 1000`)
    await expect(downloadRipgrep(capped('/streamed'))).rejects.toThrow(`Cannot download ${url}/streamed: the registry sent more than 1000 bytes`)
    await expect.poll(() => [...ended].sort()).toEqual(['/large', '/missing', '/streamed'])
  })

  it('stops a download that stalls, outlasts its total time, or whose signal aborts', async () => {
    // The response starts and then sends nothing more, so only a timeout ends it.
    const url = await serve(servers, () => ({ status: 200, body: Buffer.from('partial'), hold: true }))
    await expect(downloadRipgrep({ ...settings(url, 'sha512-x'), stallTimeoutMs: 100 })).rejects
      .toThrow(`Cannot download ${url}: no data arrived for 100 ms`)
    await expect(downloadRipgrep({ ...settings(url, 'sha512-x'), timeoutMs: 100 })).rejects
      .toThrow(`Cannot download ${url}: it did not finish within 100 ms`)
    const reason = new Error('the connection was cancelled')
    const controller = new AbortController()
    setTimeout(() => { controller.abort(reason) }, 100)
    await expect(downloadRipgrep(settings(url, 'sha512-x'), controller.signal)).rejects.toBe(reason)
  })
})
