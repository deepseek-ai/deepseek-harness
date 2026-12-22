/** Chunked remote and bounded local complete-file reads for Host services such as Office preview. */
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import ExecHostRegistry from '@deepseek-ai/dsh-exec-host'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceFiles, type WorkspaceFileScope, type WorkspaceLocation } from '../src/index.ts'
import { failureOf, inProcessTransport, openWorkspace, signal, type Harness } from './harness.ts'

/** Stubbed exec-host fixture with controllable `byteRange` and `stat` responses. */
async function stubRemoteFile(size = 8192, options: { readonly omitSize?: boolean; readonly maxMessageBytes?: number } = {}) {
  const maxMessageBytes = options.maxMessageBytes ?? 6144
  const chunk = Math.max(1, maxMessageBytes - 4096)
  const content = Buffer.alloc(size, 'remote-office-bytes')
  const path = '/remote/report.docx'
  const location: WorkspaceLocation = { hostId: 'dev-01', path }
  const scope: WorkspaceFileScope = {
    sessionId: brandString<SessionId>('s-remote'),
    roots: [{ host: { kind: 'exec-host', id: 'dev-01' }, rootDir: '/remote' }],
  }
  const range = vi.fn(
    async (offset: number, length: number, _signal?: AbortSignal) =>
      content.subarray(offset, offset + length),
  )
  const ctx = new Context()
  ctx.provide('fs', {} as never)
  ctx.provide('sandboxPolicy', { workspaceRoot: '/local', resolve: () => ({ mode: 'workspace-write', workspaceRoot: '/local' }) } as never)
  ctx.provide('sessions', {} as never)
  ctx.provide('typert', { lookups: { register: vi.fn(), get: vi.fn() } } as never)
  const initialInfo = {
    version: 'v1',
    type: 'file' as const,
    mode: 0o644,
    ...(options.omitSize === true ? {} : { size: content.length }),
  }
  const lstat = vi.fn(async (): Promise<{ version: string; type: 'file' | 'directory' | 'symlink' | 'other'; mode: number; size?: number } | null> => initialInfo)
  const stat = vi.fn(async (): Promise<{ version: string; type: 'file' | 'directory' | 'symlink' | 'other'; mode: number; size?: number } | null> => initialInfo)
  const resolve = vi.fn(async () => ({ display: path, real: path }))
  ctx.provide('execHosts', {
    limits: { maxMessageBytes },
    define: () => async (
      _handle: unknown,
      req: { op: string; offset?: number; length?: number },
      runOptions?: { signal?: AbortSignal },
    ) => {
      if (req.op === 'lstat') return lstat()
      if (req.op === 'stat') return stat()
      if (req.op === 'resolve') return resolve()
      if (req.op === 'byteRange') return range(req.offset ?? 0, req.length ?? 0, runOptions?.signal)
      throw new Error(`Unexpected op: ${req.op}`)
    },
  } as never)
  const files = new WorkspaceFiles(ctx, {
    maxBytes: 1024 * 1024,
    maxFileBytes: 1024 * 1024,
    maxLines: 5000,
    maxEntries: 2000,
    search: { maxResults: 512, maxEntries: 100_000, graceMs: 3000, timeoutMs: 30_000, stderrMaxBytes: 65_536 },
  })
  return {
    files,
    scope,
    location,
    content,
    chunk,
    range,
    lstat,
    stat,
    resolve,
    dispose: () => ctx.fiber.dispose(),
  }
}

describe('WorkspaceFiles.readFileBytes', () => {
  let harness: Harness | undefined
  let remoteDir: string | undefined

  afterEach(async () => {
    await harness?.dispose()
    harness = undefined
    if (remoteDir !== undefined) {
      await rm(remoteDir, { recursive: true, force: true })
      remoteDir = undefined
    }
  })

  it('reads local files within maxBytes, rejects oversize files, unauthorized hosts, and relative paths', async () => {
    harness = await openWorkspace('dsh-read-file-bytes-local-')
    const filePath = join(harness.workspace, 'report.docx')
    const data = Buffer.from('local-docx-payload')
    await writeFile(filePath, data)
    const service = harness.endpoint()

    const result = await service.readFileBytes(harness.scope, { path: filePath }, data.length, signal())
    expect(result.absolutePath).toBe(await realpath(filePath))
    expect(Buffer.from(result.data).equals(data)).toBe(true)

    expect(await failureOf(service.readFileBytes(harness.scope, { path: filePath }, data.length - 1, signal())))
      .toMatchObject({ code: 'workspace-file/too-large', details: { limit: data.length - 1 } })

    expect(await failureOf(service.readFileBytes(harness.scope, { path: 'report.docx' }, 1024, signal())))
      .toMatchObject({ code: 'gateway/bad-request' })

    expect(await failureOf(service.readFileBytes(harness.scope, { hostId: '', path: filePath }, 1024, signal())))
      .toMatchObject({ code: 'gateway/bad-request' })

    expect(await failureOf(service.readFileBytes(harness.scope, { hostId: 'dev-99', path: filePath }, 1024, signal())))
      .toMatchObject({ code: 'workspace-file/host-not-authorized', details: { host: 'dev-99' } })
  })

  it('chunks remote files larger than one exec-host message frame and enforces maxBytes', async () => {
    harness = await openWorkspace('dsh-read-file-bytes-remote-')
    remoteDir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-read-file-bytes-daemon-')))
    const size = 256 * 1024 + 37
    const content = Buffer.alloc(size, 'remote-document')
    const remotePath = join(remoteDir, 'large.docx')
    await writeFile(remotePath, content)

    await harness.ctx.use(ExecHostRegistry, {
      maxFrameBytes: 32 * 1024,
      maxMessageBytes: 64 * 1024,
      maxPending: 8,
      cancelGraceMs: 2000,
      killGraceMs: 500,
      connectTimeoutMs: 10_000,
    }).await()
    harness.ctx.effect(() => harness!.ctx.execHosts.register(
      { handle: harness!.ctx.execHosts.handle('dev-01'), displayName: 'dev-01' },
      inProcessTransport(),
    ))
    const service = harness.endpoint()
    await new Promise(resolve => setImmediate(resolve))
    const remoteScope: WorkspaceFileScope = {
      sessionId: harness.scope.sessionId,
      roots: [{ host: { kind: 'exec-host', id: 'dev-01' }, rootDir: remoteDir }],
    }
    const remoteLocation: WorkspaceLocation = { hostId: 'dev-01', path: remotePath }

    const read = await service.readFileBytes(remoteScope, remoteLocation, size, signal())
    expect(read.absolutePath).toBe(remotePath)
    expect(content.equals(read.data)).toBe(true)

    expect(await failureOf(service.readFileBytes(remoteScope, remoteLocation, size - 1, signal())))
      .toMatchObject({ code: 'workspace-file/too-large', details: { limit: size - 1 } })
  })

  it('returns the single chunk without copying when a remote file fits in one frame', async () => {
    const remote = await stubRemoteFile(1024)
    try {
      const read = await remote.files.readFileBytes(remote.scope, remote.location, remote.content.length, signal())
      expect(remote.range).toHaveBeenCalledOnce()
      expect(read.data).toBe(await remote.range.mock.results[0]!.value)
    } finally { await remote.dispose() }
  })

  it('handles an empty remote file cleanly', async () => {
    const remote = await stubRemoteFile(0)
    try {
      const read = await remote.files.readFileBytes(remote.scope, remote.location, 1024, signal())
      expect(read.data.byteLength).toBe(0)
    } finally { await remote.dispose() }
  })

  it('stops on a short final range and refuses overflow when stat omits size', async () => {
    const fitting = await stubRemoteFile(1024, { omitSize: true })
    try {
      const read = await fitting.files.readFileBytes(fitting.scope, fitting.location, 2048, signal())
      expect(fitting.range).toHaveBeenCalledOnce()
      expect(read.data.byteLength).toBe(1024)
    } finally { await fitting.dispose() }

    // File is 4097 bytes across 2048-byte chunks with a 4096-byte cap: refuses on the sentinel probe without unbounded buffering.
    const overflowing = await stubRemoteFile(4097, { omitSize: true, maxMessageBytes: 6144 })
    try {
      expect(await failureOf(overflowing.files.readFileBytes(overflowing.scope, overflowing.location, 4096, signal())))
        .toMatchObject({ code: 'workspace-file/too-large', details: { limit: 4096 } })
      expect(overflowing.range).toHaveBeenCalledTimes(3)
      expect(overflowing.range).toHaveBeenLastCalledWith(4096, 1, expect.any(AbortSignal))
    } finally { await overflowing.dispose() }
  })

  it('maps remote FS_TOO_LARGE to workspace-file/too-large with the complete-file cap', async () => {
    const remote = await stubRemoteFile()
    try {
      remote.range.mockRejectedValueOnce(Object.assign(new Error('Range too large'), {
        code: 'EXEC_HOST_RUN_FAILED',
        remote: { code: 'FS_TOO_LARGE', message: 'Range too large' },
      }))
      expect(await failureOf(remote.files.readFileBytes(remote.scope, remote.location, remote.content.length, signal())))
        .toMatchObject({ code: 'workspace-file/too-large', details: { limit: remote.content.length } })
    } finally { await remote.dispose() }
  })

  it('stops requesting further ranges immediately when cancelled mid-transfer', async () => {
    const remote = await stubRemoteFile(8192, { maxMessageBytes: 6144 })
    try {
      const controller = new AbortController()
      const cancelled = new Error('Cancelled')
      remote.range.mockImplementationOnce(async (offset, length) => {
        controller.abort(cancelled)
        return remote.content.subarray(offset, offset + length)
      })
      await expect(remote.files.readFileBytes(remote.scope, remote.location, remote.content.length, controller.signal))
        .rejects.toBe(cancelled)
      expect(remote.range).toHaveBeenCalledOnce()
    } finally { await remote.dispose() }
  })

  it('rejects with workspace-file/changed when a remote file changes version, path, kind, existence, or size during chunked reads', async () => {
    const chunkSize = 2048
    const size = chunkSize * 2

    // 1. Version changes between chunks.
    const versionChanged = await stubRemoteFile(size, { maxMessageBytes: chunkSize + 4096 })
    try {
      versionChanged.stat.mockResolvedValueOnce({ version: 'v1', type: 'file', mode: 0o644, size })
        .mockResolvedValueOnce({ version: 'v2', type: 'file', mode: 0o644, size })
      expect(await failureOf(versionChanged.files.readFileBytes(versionChanged.scope, versionChanged.location, size, signal())))
        .toMatchObject({ code: 'workspace-file/changed', details: { path: versionChanged.location.path } })
      expect(versionChanged.range).toHaveBeenNthCalledWith(1, 0, chunkSize, expect.any(AbortSignal))
      expect(versionChanged.range).toHaveBeenNthCalledWith(2, chunkSize, chunkSize, expect.any(AbortSignal))
    } finally { await versionChanged.dispose() }

    // 2. Canonical path changes before the post-read stat.
    const pathChanged = await stubRemoteFile(size, { maxMessageBytes: chunkSize + 4096 })
    try {
      pathChanged.resolve.mockResolvedValueOnce({ display: pathChanged.location.path, real: pathChanged.location.path })
        .mockResolvedValueOnce({ display: pathChanged.location.path, real: '/remote/replaced.docx' })
      expect(await failureOf(pathChanged.files.readFileBytes(pathChanged.scope, pathChanged.location, size, signal())))
        .toMatchObject({ code: 'workspace-file/changed', details: { path: pathChanged.location.path } })
    } finally { await pathChanged.dispose() }

    // 3. File disappears before the post-read stat.
    const disappeared = await stubRemoteFile(size, { maxMessageBytes: chunkSize + 4096 })
    try {
      disappeared.lstat.mockResolvedValueOnce({ version: 'v1', type: 'file', mode: 0o644, size })
        .mockResolvedValueOnce(null)
      expect(await failureOf(disappeared.files.readFileBytes(disappeared.scope, disappeared.location, size, signal())))
        .toMatchObject({ code: 'workspace-file/changed', details: { path: disappeared.location.path } })
    } finally { await disappeared.dispose() }

    // 4. File is replaced by a directory before the post-read stat.
    const kindChanged = await stubRemoteFile(size, { maxMessageBytes: chunkSize + 4096 })
    try {
      kindChanged.lstat.mockResolvedValueOnce({ version: 'v1', type: 'file', mode: 0o644, size })
        .mockResolvedValueOnce({ version: 'v1', type: 'directory', mode: 0o755 })
      expect(await failureOf(kindChanged.files.readFileBytes(kindChanged.scope, kindChanged.location, size, signal())))
        .toMatchObject({ code: 'workspace-file/changed', details: { path: kindChanged.location.path } })
    } finally { await kindChanged.dispose() }

    // 5. Read byte count differs from initial stat size (e.g. file truncated mid-read).
    const sizeChanged = await stubRemoteFile(size, { maxMessageBytes: chunkSize + 4096 })
    try {
      sizeChanged.range.mockResolvedValueOnce(sizeChanged.content.subarray(0, chunkSize - 1))
      expect(await failureOf(sizeChanged.files.readFileBytes(sizeChanged.scope, sizeChanged.location, size, signal())))
        .toMatchObject({ code: 'workspace-file/changed', details: { path: sizeChanged.location.path } })
    } finally { await sizeChanged.dispose() }

    // 6. Unexpected post-read stat failures propagate rather than turning into workspace-file/changed.
    const unexpected = await stubRemoteFile(size, { maxMessageBytes: chunkSize + 4096 })
    try {
      const ioFailure = new Error('remote stat transport error')
      unexpected.lstat.mockResolvedValueOnce({ version: 'v1', type: 'file', mode: 0o644, size })
        .mockRejectedValueOnce(ioFailure)
      await expect(unexpected.files.readFileBytes(unexpected.scope, unexpected.location, size, signal()))
        .rejects.toBe(ioFailure)
    } finally { await unexpected.dispose() }
  })
})
