import { appendFile, mkdir, mkdtemp, open, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { FsError, type FsTargetKey, type FsVersion } from '@deepseek-ai/dsh-fs'
import { brandString } from '@deepseek-ai/dsh-brand'
import ExecHostRegistry, { type ExecHostTransport } from '@deepseek-ai/dsh-exec-host'
import { serveConnection } from '@deepseek-ai/dsh-exec-host/src/daemon.ts'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import WorkspaceFiles, { type WorkspaceLocation } from '@deepseek-ai/dsh-api-workspace-files'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { SessionMediaReferences } from '../src/media-references.ts'

function inProcessExecHost(): ExecHostTransport {
  return {
    open() {
      const toDaemon = new PassThrough()
      const toHost = new PassThrough()
      const ended = serveConnection({
        input: toDaemon,
        output: toHost,
        mechanisms: ['transport'],
        authTimeoutMs: 5000,
      })
      return Promise.resolve({
        input: toHost,
        output: toDaemon,
        security: { kind: 'authenticated-transport' },
        ended,
        close: () => { toDaemon.end() },
      })
    },
  }
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
const DEFAULT_LIMIT = 20 * 1024 * 1024

async function responseBytes(response: Response): Promise<Uint8Array> {
  return new Uint8Array(await response.arrayBuffer())
}

describe('SessionMediaReferences /api/file', () => {
  let root: string
  const contexts: Context[] = []

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-media-references-')))
  })

  afterEach(async () => {
    await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
    await rm(root, { recursive: true, force: true })
  })

  async function mount(maxBytes = DEFAULT_LIMIT, cwd = root) {
    const ctx = new Context()
    contexts.push(ctx)
    let handler: ((request: Request) => Promise<Response>) | undefined
    const unregister = vi.fn(() => {})
    ctx.provide('connection', {
      fetch: {
        register: (registered: { fetch: (request: Request) => Promise<Response> }) => {
          handler = registered.fetch
          return unregister
        },
      },
    } as never)
    ctx.provide('attachments', { imageLimits: { maxImageBytes: maxBytes } } as never)
    await ctx.use(LocalFileSystem, { cwd })
    await ctx.use(SessionMediaReferences)
    const raw = (url: string, init?: RequestInit) => {
      if (handler === undefined) throw new Error('route not registered')
      return handler(new Request(url, init))
    }
    const url = (path: string) => `http://127.0.0.1/api/file?path=${encodeURIComponent(path)}`
    return {
      /** Request a path and follow its version redirect, as an image element does. */
      call: async (path: string, init?: RequestInit) => {
        const first = await raw(url(path), init)
        const location = first.headers.get('location')
        return location === null ? first : raw(new URL(location, url(path)).href, init)
      },
      ctx,
      url,
      raw,
      fs: ctx.fs as LocalFileSystem,
      unregister,
      dispose: () => ctx.fiber.dispose(),
    }
  }

  it('serves the inclusive image cap and refuses larger images for GET, HEAD and Range', async () => {
    const route = await mount(PNG_BYTES.length)
    const path = join(root, 'bounded.png')
    await writeFile(path, PNG_BYTES)
    expect(await responseBytes(await route.call(path))).toEqual(PNG_BYTES)
    await appendFile(path, new Uint8Array(1))
    expect((await route.call(path)).status).toBe(413)
    expect((await route.call(path, { headers: { range: 'bytes=0-0' } })).status).toBe(413)
    const head = await route.call(path, { method: 'HEAD' })
    expect(head.status).toBe(413)
    expect(head.body).toBeNull()
  })

  it('rejects a sparse 1 GiB image before content I/O', async () => {
    const route = await mount()
    const inspect = vi.fn()
    route.fs.internals.inspectReadBytesAfterStat = inspect
    const path = join(root, 'huge.png')
    const handle = await open(path, 'w')
    try {
      await handle.truncate(1024 * 1024 * 1024)
    } finally {
      await handle.close()
    }
    expect((await route.call(path)).status).toBe(413)
    expect(inspect).not.toHaveBeenCalled()
  })

  it('uses the filesystem byte reader to reject post-stat image growth', async () => {
    const route = await mount(PNG_BYTES.length)
    const path = join(root, 'growing.png')
    await writeFile(path, PNG_BYTES)
    route.fs.internals.inspectReadBytesAfterStat = async () => {
      await appendFile(path, new Uint8Array(1))
    }
    expect((await route.call(path)).status).toBe(413)
  })

  it.each([
    ['png', 'image/png'], ['svg', 'image/svg+xml'], ['mp4', 'video/mp4'], ['mp3', 'audio/mpeg'],
    ['txt', 'text/plain'], ['html', 'text/html'], ['bin', 'application/octet-stream'], ['', 'application/octet-stream'],
  ])('serves .%s files with their MIME type and response protections', async (extension, mediaType) => {
    const route = await mount()
    const path = join(root, `file${extension === '' ? '' : `.${extension}`}`)
    await writeFile(path, PNG_BYTES)
    const response = await route.call(path)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe(mediaType)
    expect(response.headers.get('content-length')).toBe(String(PNG_BYTES.length))
    expect(response.headers.get('cache-control')).toBe('private, max-age=31536000, immutable')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'")
    expect(await responseBytes(response)).toEqual(PNG_BYTES)
  })

  it.each(['mp4', 'mp3', 'bin'])('applies the attachment byte cap to .%s files', async (extension) => {
    const route = await mount(PNG_BYTES.length)
    const path = join(root, `file.${extension}`)
    await writeFile(path, PNG_BYTES)
    expect(await responseBytes(await route.call(path))).toEqual(PNG_BYTES)
    await appendFile(path, new Uint8Array(1))
    expect((await route.call(path)).status).toBe(413)
    expect((await route.call(path, { method: 'HEAD' })).status).toBe(413)
  })

  it('redirects uncached to the current version and serves versioned URLs as immutable', async () => {
    const route = await mount()
    const path = join(root, 'chart.png')
    await writeFile(path, PNG_BYTES)
    const first = await route.raw(`${route.url(path)}&load=7`)
    expect(first.status).toBe(302)
    expect(first.headers.get('cache-control')).toBe('private, no-store')
    expect(first.body).toBeNull()
    const location = new URL(first.headers.get('location')!, route.url(path))
    expect(location.pathname).toBe('/api/file')
    expect([...location.searchParams.keys()]).toEqual(['path', 'v'])
    expect(location.searchParams.get('path')).toBe(path)
    const versioned = await route.raw(location.href)
    expect(versioned.status).toBe(200)
    expect(await responseBytes(versioned)).toEqual(PNG_BYTES)
    await writeFile(path, new Uint8Array([...PNG_BYTES, 9]))
    const stale = await route.raw(location.href)
    expect(stale.status).toBe(302)
    const next = new URL(stale.headers.get('location')!, route.url(path))
    expect(next.searchParams.get('v')).not.toBe(location.searchParams.get('v'))
    expect((await responseBytes(await route.raw(next.href))).at(-1)).toBe(9)
  })

  it('ignores Range headers and returns complete bodies without advertising ranges', async () => {
    const route = await mount()
    const path = join(root, 'clip.mp4')
    await writeFile(path, PNG_BYTES)
    for (const range of ['bytes=0-3', 'bytes=-4', 'bytes=999-', 'bytes=abc', 'items=0-0', 'bytes=0-1,3-4']) {
      const response = await route.call(path, { headers: { range } })
      expect(response.status).toBe(200)
      expect(response.headers.get('accept-ranges')).toBeNull()
      expect(response.headers.get('content-range')).toBeNull()
      expect(await responseBytes(response)).toEqual(PNG_BYTES)
    }
  })

  it('answers HEAD without reading content and reports missing and non-regular files', async () => {
    const route = await mount()
    const path = join(root, 'image.png')
    await writeFile(path, PNG_BYTES)
    const read = vi.spyOn(route.fs, 'readBytes')
    const response = await route.call(path, { method: 'HEAD', headers: { range: 'bytes=0-3' } })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-length')).toBe(String(PNG_BYTES.length))
    expect(response.body).toBeNull()
    expect(read).not.toHaveBeenCalled()
    expect((await route.call(join(root, 'missing'), { method: 'HEAD' })).status).toBe(404)
    expect((await route.call(root, { method: 'HEAD' })).status).toBe(403)
    vi.spyOn(route.fs, 'stat').mockResolvedValue({ type: 'file', version: brandString<FsVersion>('v1') })
    expect((await route.call(path, { method: 'HEAD' })).headers.get('content-length')).toBeNull()
  })

  it('rejects malformed paths, absent files, and directories', async () => {
    const route = await mount()
    expect((await route.raw('http://127.0.0.1/api/file')).status).toBe(400)
    for (const path of ['', 'relative.png', '/a\0b.png']) {
      expect((await route.call(path)).status).toBe(400)
    }
    const head = await route.call('', { method: 'HEAD' })
    expect(head.status).toBe(400)
    expect(head.body).toBeNull()
    expect((await route.call(join(root, 'missing.png'))).status).toBe(404)
    await mkdir(join(root, 'frames.png'))
    expect((await route.call(join(root, 'frames.png'))).status).toBe(403)
  })

  it('reads files and symlink targets outside the default cwd without a workspace registry', async () => {
    const route = await mount()
    const outside = await mkdtemp(join(tmpdir(), 'dsh-media-outside-'))
    try {
      const path = join(outside, 'image.png')
      await writeFile(path, PNG_BYTES)
      expect(await responseBytes(await route.call(path))).toEqual(PNG_BYTES)
      const link = join(root, 'linked.png')
      await symlink(path, link)
      expect(await responseBytes(await route.call(link))).toEqual(PNG_BYTES)
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')('rejects a FIFO before opening it', async () => {
    const route = await mount()
    const path = join(root, 'stream.png')
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    await promisify(execFile)('mkfifo', [path])
    expect((await route.call(path)).status).toBe(403)
  })

  it('reads opaque remote targets through ctx.fs and preserves provider failures', async () => {
    const route = await mount()
    const target = { targetKey: brandString<FsTargetKey>('opaque-remote-id'), displayPath: '/remote/photo.png' }
    vi.spyOn(route.fs, 'resolve').mockResolvedValue(target)
    vi.spyOn(route.fs, 'stat').mockResolvedValue({ type: 'file', version: brandString<FsVersion>('r1') })
    const read = vi.spyOn(route.fs, 'readBytes').mockResolvedValue(PNG_BYTES)
    expect(await responseBytes(await route.call('/remote/photo.png'))).toEqual(PNG_BYTES)
    expect(read).toHaveBeenCalledWith(target, expect.any(AbortSignal), DEFAULT_LIMIT)
    for (const [code, status] of [
      ['FS_PERMISSION_DENIED', 403], ['FS_SANDBOX_DENIED', 403], ['FS_NOT_FOUND', 404],
      ['FS_NOT_REGULAR_FILE', 403], ['FS_TOO_LARGE', 413], ['FS_IO_ERROR', 500],
    ] as const) {
      read.mockRejectedValueOnce(new FsError('provider rejected read', code))
      expect((await route.call('/remote/photo.png')).status).toBe(status)
    }
    read.mockRejectedValueOnce(new Error('provider bug'))
    await expect(route.call('/remote/photo.png')).rejects.toThrow('provider bug')
  })

  it('serves an empty file and respects an aborted request', async () => {
    const route = await mount()
    const path = join(root, 'empty.png')
    await writeFile(path, '')
    const response = await route.call(path)
    expect(response.headers.get('content-length')).toBe('0')
    expect(await response.text()).toBe('')
    expect((await route.call(path, { signal: AbortSignal.abort() })).status).toBe(499)
  })

  it('unregisters the route on disposal', async () => {
    const route = await mount()
    await route.dispose()
    expect(route.unregister).toHaveBeenCalledTimes(1)
  })

  it('rejects invalid Session and host parameters before lookup and refuses to fall back when Workspace Files is absent', async () => {
    const { url, raw, fs } = await mount()
    const resolve = vi.spyOn(fs, 'resolve')
    for (const query of ['host=', 'host=dev%00', 'host=dev&sessionId=', 'sessionId=', 'sessionId=s1%00', 'host=&sessionId=s1']) {
      expect((await raw(`${url('/pic.png')}&${query}`)).status).toBe(400)
    }
    for (const path of ['pic.png', '/pic\0.png']) {
      expect((await raw(`${url(path)}&host=dev&sessionId=s1`)).status).toBe(400)
      expect((await raw(`${url(path)}&sessionId=s1`)).status).toBe(400)
    }
    expect((await raw(`${url('/pic.png')}&host=dev&sessionId=s1`)).status).toBe(503)
    expect((await raw(`${url('/pic.png')}&sessionId=s1`)).status).toBe(503)
    expect(resolve).not.toHaveBeenCalled()
  })

  it('enforces maxImageBytes on remote HEAD/GET, rechecks files changed during reads, and maps provider failures', async () => {
    const { ctx, raw, url } = await mount(PNG_BYTES.length)
    const absolutePath = '/srv/asset'
    const version = 'v1'
    const unversioned = `${url(absolutePath)}&host=dev&sessionId=s1`
    const request = `${unversioned}&v=${version}`
    const stat = vi.fn().mockResolvedValue({ absolutePath, version })
    const readFileBytes = vi.fn()
    ctx.provide('workspaceFiles', {
      scopeOf: async () => ({ sessionId: 's1', roots: [{ host: { kind: 'exec-host', id: 'dev' }, rootDir: '/srv' }] }),
      stat, readFileBytes,
    } as never)
    const head = await raw(request, { method: 'HEAD' })
    expect(head.headers.get('content-type')).toBe('application/octet-stream')
    expect(head.headers.has('content-length')).toBe(false)
    stat.mockResolvedValue({ absolutePath, version, bytes: PNG_BYTES.length + 1 })
    expect((await raw(request, { method: 'HEAD' })).status).toBe(413)
    expect((await raw(unversioned)).status).toBe(413)
    expect((await raw(request)).status).toBe(413)
    expect(readFileBytes).not.toHaveBeenCalled()

    // File grows past maxImageBytes between stat and chunked read.
    stat.mockResolvedValue({ absolutePath, version })
    readFileBytes.mockRejectedValueOnce(new RemoteError('workspace-file/too-large', 'too large', { path: absolutePath, limit: PNG_BYTES.length }))
    expect((await raw(request)).status).toBe(413)
    expect(readFileBytes).toHaveBeenCalledWith(
      expect.anything(),
      { path: absolutePath, hostId: 'dev' },
      PNG_BYTES.length,
      expect.any(AbortSignal),
    )

    const changed = new RemoteError('workspace-file/changed', 'file changed', { path: absolutePath })
    readFileBytes.mockRejectedValueOnce(changed)
    stat
      .mockResolvedValueOnce({ absolutePath, version, bytes: PNG_BYTES.length })
      .mockResolvedValueOnce({ absolutePath, version: 'v2', bytes: PNG_BYTES.length })
    const staleRedirect = await raw(request)
    expect(staleRedirect.status).toBe(302)
    expect(staleRedirect.headers.get('cache-control')).toBe('private, no-store')
    const redirectTarget = new URL(staleRedirect.headers.get('location')!, request)
    expect(redirectTarget.searchParams.get('path')).toBe(absolutePath)
    expect(redirectTarget.searchParams.get('sessionId')).toBe('s1')
    expect(redirectTarget.searchParams.get('host')).toBe('dev')
    expect(redirectTarget.searchParams.get('v')).toBe('v2')

    readFileBytes.mockRejectedValueOnce(changed)
    stat
      .mockResolvedValueOnce({ absolutePath, version, bytes: PNG_BYTES.length })
      .mockRejectedValueOnce(new RemoteError('workspace-file/not-found', 'removed', { path: absolutePath }))
    expect((await raw(request)).status).toBe(404)

    readFileBytes.mockRejectedValueOnce(changed)
    stat
      .mockResolvedValueOnce({ absolutePath, version, bytes: PNG_BYTES.length })
      .mockRejectedValueOnce(new RemoteError('workspace-file/not-regular-file', 'dir', { path: absolutePath, kind: 'directory' }))
    expect((await raw(request)).status).toBe(403)

    for (const [error, status] of [
      [new FsError('denied', 'FS_PERMISSION_DENIED'), 403],
      [new FsError('unreadable', 'FS_IO_ERROR'), 500],
      [new RemoteError('gateway/internal', 'failed', {}), 500],
    ] as const) {
      readFileBytes.mockRejectedValueOnce(error)
      const response = await raw(request)
      expect(response.status).toBe(status)
      expect(await response.text()).toBe(error.code)
    }
    const defect = new Error('unexpected provider failure')
    stat.mockRejectedValueOnce(defect)
    await expect(raw(request)).rejects.toBe(defect)
  })

  it('authorizes and serves remote host files via workspaceFiles, preserving sessionId and host across 302 redirects', async () => {
    const remotePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 8, 7, 6])
    const { ctx, raw: fetchRoute } = await mount()
    const scopeOf = vi.fn(async (sessionId: string) => {
      if (sessionId === 'missing') return undefined
      return { sessionId, roots: [{ host: { kind: 'exec-host' as const, id: 'dev-01' }, rootDir: '/srv' }] }
    })
    const stat = vi.fn(async (_scope: unknown, location: WorkspaceLocation) => {
      if (location.hostId !== 'dev-01') {
        throw new RemoteError(
          'workspace-file/host-not-authorized',
          'host denied',
          location.hostId === undefined ? {} : { host: location.hostId },
        )
      }
      return { absolutePath: location.path, version: 'remote-v1', bytes: remotePng.length }
    })
    const readFileBytes = vi.fn(async (_scope: unknown, location: WorkspaceLocation) => ({
      absolutePath: location.path, version: 'remote-v1', data: remotePng,
    }))
    ctx.provide('workspaceFiles', { scopeOf, stat, readFileBytes } as never)
    expect((await fetchRoute('http://127.0.0.1/api/file?path=%2Fsrv%2Fchart.png&host=dev-01')).status).toBe(400)
    expect((await fetchRoute('http://127.0.0.1/api/file?path=%2Fsrv%2Fchart.png&sessionId=missing&host=dev-01')).status).toBe(404)
    expect((await fetchRoute('http://127.0.0.1/api/file?path=%2Fsrv%2Fchart.png&sessionId=s1&host=dev-99')).status).toBe(403)

    const first = await fetchRoute('http://127.0.0.1/api/file?path=%2Fsrv%2Fchart.png&sessionId=s1&host=dev-01')
    expect(first.status).toBe(302)
    const location = new URL(first.headers.get('location')!, 'http://127.0.0.1/api/file')
    expect(location.searchParams.get('path')).toBe('/srv/chart.png')
    expect(location.searchParams.get('sessionId')).toBe('s1')
    expect(location.searchParams.get('host')).toBe('dev-01')
    expect(location.searchParams.get('v')).toBe('remote-v1')

    const second = await fetchRoute(location.href)
    expect(second.status).toBe(200)
    expect(second.headers.get('content-type')).toBe('image/png')
    expect(second.headers.get('x-content-type-options')).toBe('nosniff')
    expect(second.headers.get('cache-control')).toContain('immutable')
    expect(await responseBytes(second)).toEqual(remotePng)
    expect(readFileBytes).toHaveBeenCalledTimes(1)
    expect(readFileBytes).toHaveBeenCalledWith(
      expect.anything(),
      { path: '/srv/chart.png', hostId: 'dev-01' },
      DEFAULT_LIMIT,
      expect.any(AbortSignal),
    )

    const head = await fetchRoute(location.href, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe(String(remotePng.length))
    expect(readFileBytes).toHaveBeenCalledTimes(1)

    // A pre-read version change between stat and readFileBytes redirects uncached, preserving sessionId and host.
    readFileBytes.mockResolvedValueOnce({
      absolutePath: '/srv/chart.png', version: 'remote-v2', data: remotePng,
    })
    const stale = await fetchRoute(location.href)
    expect(stale.status).toBe(302)
    expect(stale.headers.get('cache-control')).toBe('private, no-store')
    const staleLocation = new URL(stale.headers.get('location')!, location)
    expect(staleLocation.searchParams.get('path')).toBe('/srv/chart.png')
    expect(staleLocation.searchParams.get('sessionId')).toBe('s1')
    expect(staleLocation.searchParams.get('host')).toBe('dev-01')
    expect(staleLocation.searchParams.get('v')).toBe('remote-v2')

    readFileBytes.mockRejectedValueOnce(new RemoteError('workspace-file/too-large', 'too large', { path: '/srv/chart.png', limit: DEFAULT_LIMIT }))
    expect((await fetchRoute(location.href)).status).toBe(413)
  })

  async function mountSession(
    localDir: string, maxBytes = DEFAULT_LIMIT, host: { id: string; cwd: string } | null = { id: 'dev-01', cwd: root },
  ) {
    const { ctx, raw, url } = await mount(maxBytes, localDir)
    const sessionId = brandString<SessionId>('dual-media-session')
    const liveSession = { id: sessionId, seq: 1 }
    ctx.provide('sandboxPolicy', { workspaceRoot: localDir, resolve: () => ({ mode: 'read-only', workspaceRoot: localDir }) } as never)
    ctx.provide('sessions', { get: (id: SessionId) => (id === sessionId ? liveSession : undefined) } as never)
    ctx.provide('workingDirectory', { host: () => host } as never)
    await ctx.use(TypertRegistry)
    await ctx.use(ExecHostRegistry, {
      maxFrameBytes: 64 * 1024,
      maxMessageBytes: 64 * 1024 + 1,
      maxPending: 8,
      cancelGraceMs: 2000,
      killGraceMs: 500,
      connectTimeoutMs: 10_000,
    })
    let unregisterDev01: (() => void) | undefined
    ctx.effect(() => {
      const dispose = ctx.execHosts.register(
        { handle: ctx.execHosts.handle('dev-01'), displayName: 'dev-01' },
        inProcessExecHost(),
      )
      unregisterDev01 = dispose
      return dispose
    })
    await ctx.use(WorkspaceFiles, {
      maxBytes: 64 * 1024,
      maxFileBytes: 64 * 1024,
      maxLines: 5000,
      maxEntries: 2000,
      search: { maxResults: 512, maxEntries: 100_000, graceMs: 3000, timeoutMs: 30_000, stderrMaxBytes: 65_536 },
    })

    return { ctx, raw, url, sessionId, unregisterDev01: unregisterDev01! }
  }

  it('serves remote files above maxMessageBytes via chunked readFileBytes and enforces maxImageBytes', async () => {
    const maxImageBytes = 160 * 1024
    const { ctx, raw, url, sessionId } = await mountSession(root, maxImageBytes)
    const path = join(root, 'chunked.png')
    const scope = { sessionId, roots: [{ host: { kind: 'exec-host', id: 'dev-01' }, rootDir: root }] } as const
    const remote = `${url(path)}&sessionId=${sessionId}&host=dev-01`

    // Exceeds both exec-host maxMessageBytes (65537) and workspaceFiles.maxFileBytes (65536), within maxImageBytes.
    const payload = new Uint8Array(150 * 1024)
    for (let i = 0; i < payload.length; i += 1) payload[i] = i & 0xff
    await writeFile(path, payload)

    const redirect = await raw(remote)
    expect(redirect.status).toBe(302)
    const versionedUrl = new URL(redirect.headers.get('location')!, remote).href

    const head = await raw(versionedUrl, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe(String(payload.byteLength))
    expect(head.body).toBeNull()

    const body = await raw(versionedUrl)
    expect(body.status).toBe(200)
    expect(body.headers.get('content-length')).toBe(String(payload.byteLength))
    expect(await responseBytes(body)).toEqual(payload)

    // Exceeding maxImageBytes returns 413 on HEAD, unversioned GET, and versioned GET without reading file bytes.
    const oversized = new Uint8Array(maxImageBytes + 1)
    await writeFile(path, oversized)
    const { version: oversizedVersion } = await ctx.workspaceFiles.stat(
      scope,
      { path, hostId: 'dev-01' },
      new AbortController().signal,
    )
    const oversizedUrl = `${remote}&v=${encodeURIComponent(oversizedVersion)}`
    const readSpy = vi.spyOn(ctx.workspaceFiles, 'readFileBytes')
    expect((await raw(oversizedUrl, { method: 'HEAD' })).status).toBe(413)
    expect((await raw(remote)).status).toBe(413)
    expect((await raw(oversizedUrl)).status).toBe(413)
    expect(readSpy).not.toHaveBeenCalled()

    // File growing beyond maxImageBytes between stat and readFileBytes still fails 413 through the real daemon.
    vi.spyOn(ctx.workspaceFiles, 'stat').mockResolvedValueOnce({
      absolutePath: path, version: oversizedVersion, bytes: maxImageBytes,
    })
    expect((await raw(oversizedUrl)).status).toBe(413)
    expect(readSpy).toHaveBeenCalledTimes(1)
  })

  it('serves a local Session without host through its local authorization and keeps sessionId in the redirect', async () => {
    const { raw, url, sessionId } = await mountSession(root, DEFAULT_LIMIT, null)
    const path = join(root, 'local.png')
    await writeFile(path, PNG_BYTES)
    const request = `${url(path)}&sessionId=${sessionId}`

    const redirect = await raw(request)
    expect(redirect.status).toBe(302)
    const versioned = new URL(redirect.headers.get('location')!, request)
    expect([...versioned.searchParams.keys()]).toEqual(['path', 'sessionId', 'v'])
    expect(versioned.searchParams.get('path')).toBe(path)
    expect(versioned.searchParams.get('sessionId')).toBe(sessionId)

    const head = await raw(versioned.href, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe(String(PNG_BYTES.length))
    expect(head.body).toBeNull()
    const body = await raw(versioned.href)
    expect(body.status).toBe(200)
    expect(await responseBytes(body)).toEqual(PNG_BYTES)
  })

  it('refuses a remote Session without host instead of reading the same path from the local filesystem', async () => {
    const { ctx, raw, url, sessionId } = await mountSession(root)
    const path = join(root, 'same-path.png')
    await writeFile(path, PNG_BYTES)
    const resolve = vi.spyOn(ctx.fs, 'resolve')
    const response = await raw(`${url(path)}&sessionId=${sessionId}`)
    expect(response.status).toBe(403)
    expect(await response.text()).toBe('workspace-file/host-not-authorized')
    expect((await raw(`${url(path)}&sessionId=${sessionId}`, { method: 'HEAD' })).status).toBe(403)
    expect(resolve).not.toHaveBeenCalled()
  })

  it('serves distinct backing images on local and dev-01 through a real exec-host daemon', async () => {
    const localPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 1, 1, 1])
    const remotePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 2, 2, 2, 2, 2])
    const localDir = join(root, 'local')
    const remoteDir = join(root, 'dev-01')
    await Promise.all([mkdir(localDir, { recursive: true }), mkdir(remoteDir, { recursive: true })])
    const localImage = join(localDir, 'logo.png')
    const remoteImage = join(remoteDir, 'logo.png')
    await Promise.all([writeFile(localImage, localPng), writeFile(remoteImage, remotePng)])

    const { raw, sessionId, unregisterDev01 } = await mountSession(localDir)
    const fetchWithRedirect = async (url: string) => {
      const first = await raw(url)
      const loc = first.headers.get('location')
      const version = loc === null ? null : new URL(loc, url).searchParams.get('v')
      const final = loc === null ? first : await raw(new URL(loc, url).href)
      return { version, response: final }
    }

    const [localOutcome, remoteOutcome, badHostRes, missingSessionRes] = await Promise.all([
      fetchWithRedirect(`http://127.0.0.1/api/file?path=${encodeURIComponent(localImage)}`),
      fetchWithRedirect(`http://127.0.0.1/api/file?path=${encodeURIComponent(remoteImage)}&sessionId=${sessionId}&host=dev-01`),
      raw(`http://127.0.0.1/api/file?path=${encodeURIComponent(remoteImage)}&sessionId=${sessionId}&host=dev-99`),
      raw(`http://127.0.0.1/api/file?path=${encodeURIComponent(remoteImage)}&host=dev-01`),
    ])

    expect(localOutcome.response.status).toBe(200)
    expect(remoteOutcome.response.status).toBe(200)
    expect(localOutcome.version).toBeTruthy()
    expect(remoteOutcome.version).toBeTruthy()
    expect(localOutcome.version).not.toBe(remoteOutcome.version)
    expect(await responseBytes(localOutcome.response)).toEqual(localPng)
    expect(await responseBytes(remoteOutcome.response)).toEqual(remotePng)
    expect(badHostRes.status).toBe(403)
    expect(missingSessionRes.status).toBe(400)

    // Negative control: disconnect dev-01 while remoteImage remains on local disk; remote route must fail 503,
    // never silently reading the local filesystem, while local route still succeeds.
    unregisterDev01()
    const disconnectedRes = await raw(
      `http://127.0.0.1/api/file?path=${encodeURIComponent(remoteImage)}&sessionId=${sessionId}&host=dev-01`,
    )
    expect(disconnectedRes.status).toBe(503)
    const stillLocal = await fetchWithRedirect(`http://127.0.0.1/api/file?path=${encodeURIComponent(localImage)}`)
    expect(stillLocal.response.status).toBe(200)
    expect(await responseBytes(stillLocal.response)).toEqual(localPng)
  })
})
