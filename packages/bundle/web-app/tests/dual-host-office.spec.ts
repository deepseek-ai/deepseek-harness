/**
 * Dual-host Office integration through the Typert Gateway and Connection HTTP/multipart RPC.
 * Verifies host-isolated conversion and caching under one Session, non-owner Session access control,
 * chunked remote reads, oversize refusal, and timeout/cancellation cleanup of scratch directories and timers.
 */
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccessService from '@deepseek-ai/dsh-api-remote-access'
import WorkspaceFiles, { type WorkspaceFileScope, type WorkspaceFileStat } from '@deepseek-ai/dsh-api-workspace-files'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ConnectionAuthentication, HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import { createWebConnectionRpc } from '@deepseek-ai/dsh-client-connection/src/client/rpc.ts'
import { OfficePreviewCache, type OfficeFileBytes } from '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/src/client/office/cache.ts'
import { locationOf, type SessionFile } from '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/src/client/rpc.ts'
import type { FileSystem, FsInfo, FsTarget } from '@deepseek-ai/dsh-fs'
import OfficeKit, { type OfficeKitGeneration } from '@deepseek-ai/dsh-office-kit'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { RemoteError, type PeerId, type PeerScope, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import type { Converter, ConverterOptions } from '@deepseek-ai/libreoffice-kit'
import { afterEach, describe, expect, it, vi } from 'vitest'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** Non-owner guest principal used to verify Gateway Session access enforcement. */
    'test-office-guest': { readonly kind: 'test-office-guest'; readonly id: string }
  }
}

const kit = vi.hoisted(() => ({ create: vi.fn<(options?: ConverterOptions) => Promise<Converter>>() }))
vi.mock('@deepseek-ai/libreoffice-kit', () => ({ createConverter: kit.create }))

interface VirtualHostFile {
  readonly data: Buffer
  readonly version: string
  readonly omitSize?: boolean
}

/** Local `FileSystem` serving canonical absolute paths for host-isolation tests. */
function virtualLocalFs(files: ReadonlyMap<string, VirtualHostFile>): Pick<
  FileSystem,
  'resolve' | 'processPath' | 'stat' | 'lstat' | 'readBytes' | 'readByteRange' | 'streamText' | 'listDir'
> {
  const entryOf = (path: string): VirtualHostFile | undefined => files.get(path)
  return {
    resolve: async path => ({ targetKey: brandString<FsTarget['targetKey']>(`local:${path}`), displayPath: path }),
    processPath: target => target.displayPath,
    lstat: async (path) => {
      const entry = entryOf(path)
      if (entry === undefined) return undefined
      return { type: 'file', version: brandString<FsInfo['version']>(entry.version), size: entry.data.length }
    },
    stat: async (target) => {
      const entry = entryOf(target.displayPath)
      if (entry === undefined) return undefined
      return { type: 'file', version: brandString<FsInfo['version']>(entry.version), size: entry.data.length }
    },
    readBytes: async (target, signal, maxBytes) => {
      signal?.throwIfAborted()
      const entry = entryOf(target.displayPath)
      if (entry === undefined) throw Object.assign(new Error('not found'), { code: 'FS_NOT_FOUND' })
      if (maxBytes !== undefined && entry.data.length > maxBytes) {
        throw Object.assign(new Error('too large'), { code: 'FS_TOO_LARGE' })
      }
      return Uint8Array.from(entry.data)
    },
    readByteRange: async (target, range, signal) => {
      signal?.throwIfAborted()
      const entry = entryOf(target.displayPath)
      if (entry === undefined) throw Object.assign(new Error('not found'), { code: 'FS_NOT_FOUND' })
      return Uint8Array.from(entry.data.subarray(range.offset, range.offset + range.length))
    },
    streamText: async () => { throw new Error('Unused in Office integration test') },
    listDir: async () => [],
  }
}

function toRemoteResult<T>(
  result:
    | { readonly ok: true; readonly value: unknown }
    | { readonly ok: false; readonly error: { readonly code: string; readonly message: string; readonly details: object } },
): RemoteResult<T> {
  if (!result.ok) {
    return {
      ok: false,
      error: new RemoteError(result.error.code as never, result.error.message, result.error.details as never),
    }
  }
  return { ok: true, value: result.value as T }
}

describe('Single-Session dual-host Office conversion, caching, chunking, and cleanup via Gateway', () => {
  let root: string | undefined
  let ctx: Context | undefined

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    try { await ctx?.fiber.dispose() } finally {
      ctx = undefined
      if (root !== undefined) {
        await rm(root, { recursive: true, force: true })
        root = undefined
      }
    }
  })

  async function bootGateway(options: {
    readonly localFiles: ReadonlyMap<string, VirtualHostFile>
    readonly remoteHosts: ReadonlyMap<string, ReadonlyMap<string, VirtualHostFile>>
    readonly maxMessageBytes?: number
    readonly maxInputBytes?: number
    readonly timeoutMs?: number
    readonly onByteRange?: (
      hostId: string, path: string, offset: number, length: number, signal?: AbortSignal,
    ) => Promise<Uint8Array> | undefined
    readonly onConvert?: Converter['render']
  }) {
    root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-dual-host-office-')))
    const outputDirectory = join(root, 'outputs')
    const sessionId = brandString<SessionId>('dual-host-office-session')
    const createdScratchDirs: string[] = []
    const byteRangeCalls: Array<{ readonly hostId: string; readonly path: string; readonly offset: number; readonly length: number }> = []

    const render = vi.fn<Converter['render']>(async (request, signal) => {
      createdScratchDirs.push(dirname(request.inputPath))
      if (options.onConvert !== undefined) return options.onConvert(request, signal)
      const bytes = await readFile(request.inputPath)
      const header = Buffer.from('%PDF-1.7\n')
      const footer = Buffer.from('\n%%EOF\n')
      await writeFile(request.outputPath, Buffer.concat([header, bytes, footer]))
      return { backend: 'native', missingFonts: [] }
    })
    kit.create.mockReset().mockResolvedValue({
      backend: 'native',
      render,
      dispose: async () => {},
      renderImages: vi.fn<Converter['renderImages']>().mockRejectedValue(new Error('Unused')),
      convert: vi.fn<Converter['convert']>().mockRejectedValue(new Error('Unused')),
      recalculate: vi.fn<Converter['recalculate']>().mockRejectedValue(new Error('Unused')),
    })

    ctx = new Context()
    ctx.provide('fs', virtualLocalFs(options.localFiles) as never)
    ctx.provide('sandboxPolicy', {
      workspaceRoot: root,
      resolve: () => ({ mode: 'workspace-write', workspaceRoot: root }),
    } as never)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionStore)
    await ctx.use(TypertRegistry)
    await ctx.use(RemoteAccessService)
    await ctx.use(TypertGateway)
    ctx.typert.resources.register('session', { field: 'sessionId' })
    await ctx.use((scope) => {
      new ConnectionAuthentication(scope)
      new HostConnectionService(scope, [])
    })

    const maxMessageBytes = options.maxMessageBytes ?? 64 * 1024
    ctx.provide('execHosts', {
      limits: { maxMessageBytes },
      define: () => async (
        handle: string,
        req: { op: string; path?: string; display?: string; offset?: number; length?: number },
        runOptions?: { signal?: AbortSignal },
      ) => {
        const hostFiles = options.remoteHosts.get(handle)
        const path = req.path ?? req.display ?? ''
        const entry = hostFiles?.get(path)
        if (req.op === 'resolve') return { display: path, real: path }
        if (req.op === 'lstat' || req.op === 'stat') {
          if (entry === undefined) return null
          return {
            version: entry.version,
            type: 'file' as const,
            mode: 0o644,
            ...(entry.omitSize === true ? {} : { size: entry.data.length }),
          }
        }
        if (req.op === 'byteRange') {
          const offset = req.offset ?? 0
          const length = req.length ?? 0
          byteRangeCalls.push({ hostId: handle, path, offset, length })
          const override = options.onByteRange?.(handle, path, offset, length, runOptions?.signal)
          if (override !== undefined) return override
          runOptions?.signal?.throwIfAborted()
          if (entry === undefined) {
            throw Object.assign(new Error('missing'), {
              code: 'EXEC_HOST_RUN_FAILED',
              remote: { code: 'FS_NOT_FOUND', message: 'missing' },
            })
          }
          return Uint8Array.from(entry.data.subarray(offset, offset + length))
        }
        throw new Error(`Unexpected exec-host op: ${req.op}`)
      },
    } as never)

    await ctx.use(WorkspaceFiles, {
      maxBytes: 1024 * 1024,
      maxFileBytes: 1024 * 1024,
      maxLines: 5000,
      maxEntries: 2000,
      search: { maxResults: 512, maxEntries: 100_000, graceMs: 3000, timeoutMs: 30_000, stderrMaxBytes: 65_536 },
    })
    await ctx.use(OfficeKit, {
      outputDirectory,
      maxInputBytes: options.maxInputBytes ?? 50 * 1024 * 1024,
      maxSourceBytes: Math.max(options.maxInputBytes ?? 50 * 1024 * 1024, 100 * 1024 * 1024),
      timeoutMs: options.timeoutMs ?? 60_000,
    })
    await createLiveSession(ctx, { id: sessionId, meta: { cwd: root, origin: 'subagent' } })

    const lookupResolver = vi.fn(async (id: SessionId): Promise<WorkspaceFileScope | undefined> => {
      if (id !== sessionId) return undefined
      return {
        sessionId,
        roots: [
          { host: { kind: 'local' }, rootDir: root! },
          ...[...options.remoteHosts.keys()].map(hostId => ({
            host: { kind: 'exec-host' as const, id: hostId },
            rootDir: '/shared',
          })),
        ],
      }
    })
    ctx.typert.lookups.configure('workspaceFileScope', lookupResolver)

    const connection = ctx.get('connection') as HostConnectionService
    const handler = connection.createSharedFetchHandler('/api')
    const rpc = createWebConnectionRpc(async (path, init) =>
      handler.fetch(new Request(new URL(path, 'http://host'), init), connection.browserPeer))

    return { ctx, sessionId, rpc, render, createdScratchDirs, byteRangeCalls, lookupResolver }
  }

  it('isolates omitted host, explicit "local" handle, and dev-01 through the Gateway and enforces non-owner access control', async () => {
    const sharedPath = '/shared/report.docx'
    const omittedContent = Buffer.from('OMITTED-LOCAL-FS-PAYLOAD')
    const localHandleContent = Buffer.from('EXPLICIT-LOCAL-HANDLE-PAYLOAD')
    const dev01Content = Buffer.from('DEV01-REMOTE-PAYLOAD')

    const boot = await bootGateway({
      localFiles: new Map([[sharedPath, { data: omittedContent, version: 'same-v1' }]]),
      remoteHosts: new Map([
        ['local', new Map([[sharedPath, { data: localHandleContent, version: 'same-v1' }]])],
        ['dev-01', new Map([[sharedPath, { data: dev01Content, version: 'same-v1' }]])],
      ]),
    })

    // Non-owner guest without a Session binding is denied by Gateway access control before workspaceFileScope runs.
    boot.ctx.remoteAccess.registerPolicy('test-office-guest', { bindings: () => [] })
    const guestPeer: PeerScope = {
      id: brandString<PeerId>('office-guest-peer'),
      ctx: boot.ctx,
      principal: { kind: 'test-office-guest', id: 'guest-1' },
      interactions: 'answer',
      signal: new AbortController().signal,
      dispose: async () => {},
    }
    await expect(boot.ctx.typertGateway.invoke({
      peer: guestPeer,
      namespace: 'officeKit',
      method: 'render',
      args: { workspaceFileScopeId: boot.sessionId, location: { path: sharedPath }, priority: 'foreground' },
    })).rejects.toMatchObject({ code: 'remote-access/denied' })
    expect(boot.lookupResolver).not.toHaveBeenCalled()

    const convertSpy = vi.spyOn(boot.ctx.officeKit, 'convert')
    const renderSpy = vi.spyOn(boot.ctx.officeKit, 'render')

    const cache = new OfficePreviewCache(
      async (file, signal): Promise<RemoteResult<WorkspaceFileStat>> => {
        const probe = await boot.rpc.call('/api', 'workspaceFiles/readBytes', {
          args: { workspaceFileScopeId: file.sessionId, location: locationOf(file), options: { range: { offset: 0, length: 1 } } },
        }, signal)
        return toRemoteResult<WorkspaceFileStat>(probe)
      },
      async (file, signal, priority): Promise<RemoteResult<OfficeFileBytes>> => {
        return toRemoteResult<OfficeFileBytes>(await boot.rpc.call('/api', 'officeKit/render', {
          args: { workspaceFileScopeId: file.sessionId, location: locationOf(file), priority },
        }, signal))
      },
      8, 64 * 1024 * 1024, 8, 32,
      async (signal): Promise<RemoteResult<OfficeKitGeneration>> => {
        return toRemoteResult<OfficeKitGeneration>(await boot.rpc.call('/api', 'officeKit/generation', { args: {} }, signal))
      },
      () => new Error('busy'),
    )

    try {
      const omittedFile: SessionFile = { sessionId: boot.sessionId, path: sharedPath }
      const localHandleFile: SessionFile = { sessionId: boot.sessionId, hostId: 'local', path: sharedPath }
      const dev01File: SessionFile = { sessionId: boot.sessionId, hostId: 'dev-01', path: sharedPath }

      const [omittedResult, localHandleResult, dev01Result] = await Promise.all([
        cache.read(omittedFile, new AbortController().signal),
        cache.read(localHandleFile, new AbortController().signal),
        cache.read(dev01File, new AbortController().signal),
      ])

      expect(omittedResult.ok).toBe(true)
      expect(localHandleResult.ok).toBe(true)
      expect(dev01Result.ok).toBe(true)
      if (!omittedResult.ok || !localHandleResult.ok || !dev01Result.ok) {
        throw new Error('Expected all three host conversions to succeed')
      }

      expect(await omittedResult.value.data.text()).toContain('OMITTED-LOCAL-FS-PAYLOAD')
      expect(await localHandleResult.value.data.text()).toContain('EXPLICIT-LOCAL-HANDLE-PAYLOAD')
      expect(await dev01Result.value.data.text()).toContain('DEV01-REMOTE-PAYLOAD')

      const sourceKeys = convertSpy.mock.calls.map(([req]) => req.source.key).sort()
      expect(sourceKeys).toEqual([
        JSON.stringify([boot.sessionId, 'dev-01', sharedPath]),
        JSON.stringify([boot.sessionId, 'local', sharedPath]),
        JSON.stringify([boot.sessionId, null, sharedPath]),
      ])

      // Cached reads reuse each host's own entry without re-invoking officeKit/render.
      const [omittedCached, localHandleCached, dev01Cached] = await Promise.all([
        cache.read(omittedFile, new AbortController().signal),
        cache.read(localHandleFile, new AbortController().signal),
        cache.read(dev01File, new AbortController().signal),
      ])
      expect(omittedCached).toBe(omittedResult)
      expect(localHandleCached).toBe(localHandleResult)
      expect(dev01Cached).toBe(dev01Result)
      expect(renderSpy).toHaveBeenCalledTimes(3)

      expect(boot.createdScratchDirs.length).toBe(3)
      for (const dir of boot.createdScratchDirs) {
        await expect(stat(dir)).rejects.toMatchObject({ code: 'ENOENT' })
      }

      // Relative path and unauthorized host are rejected through the Gateway.
      expect(await boot.rpc.call('/api', 'officeKit/render', {
        args: { workspaceFileScopeId: boot.sessionId, location: { path: 'shared/report.docx' }, priority: 'foreground' },
      })).toMatchObject({ ok: false, error: { code: 'gateway/bad-request' } })

      expect(await boot.rpc.call('/api', 'officeKit/render', {
        args: { workspaceFileScopeId: boot.sessionId, location: { hostId: 'dev-99', path: sharedPath }, priority: 'foreground' },
      })).toMatchObject({ ok: false, error: { code: 'workspace-file/host-not-authorized' } })
    } finally {
      await cache.dispose()
    }
  })

  it('chunks large remote Office files, refuses oversized sources, and cleans up scratch dirs and timers on timeout and cancellation', async () => {
    const chunkSize = 12 * 1024
    const maxMessageBytes = chunkSize + 4096
    const maxInputBytes = 48 * 1024
    const largePath = '/shared/large.docx'
    const hugePath = '/shared/huge.docx'
    const unknownHugePath = '/shared/unknown-huge.docx'
    const stalledPath = '/shared/stalled.docx'
    const cancelledReadPath = '/shared/cancelled-read.docx'
    const cancelledConvertPath = '/shared/cancelled-convert.docx'

    const largeData = Buffer.alloc(40 * 1024 + 17, 'LARGE-REMOTE-DOCX-')
    const hugeData = Buffer.alloc(60 * 1024, 'HUGE')
    const unknownHugeData = Buffer.alloc(maxInputBytes + 1024, 'GROW')
    const cancelData = Buffer.from('CANCEL-DURING-ENGINE')

    let stallChunkPath: string | undefined
    let stallChunkEntered = Promise.withResolvers<undefined>()
    let convertEntered = Promise.withResolvers<undefined>()
    let blockConvert = false

    const boot = await bootGateway({
      localFiles: new Map(),
      remoteHosts: new Map([[
        'dev-01',
        new Map([
          [largePath, { data: largeData, version: 'v1' }],
          [hugePath, { data: hugeData, version: 'v1' }],
          [unknownHugePath, { data: unknownHugeData, version: 'v1', omitSize: true }],
          [stalledPath, { data: largeData, version: 'v1' }],
          [cancelledReadPath, { data: largeData, version: 'v1' }],
          [cancelledConvertPath, { data: cancelData, version: 'v1' }],
        ]),
      ]]),
      maxMessageBytes,
      maxInputBytes,
      timeoutMs: 250,
      onByteRange: (_hostId, path, offset, _length, sig) => {
        if (stallChunkPath === path && offset > 0) {
          stallChunkEntered.resolve(undefined)
          return new Promise<Uint8Array>((_resolve, reject) => {
            sig?.addEventListener('abort', () => {
              reject(Object.assign(new Error('read aborted'), { code: 'FS_ABORTED' }))
            }, { once: true })
          })
        }
        return undefined
      },
      onConvert: async (request, signal) => {
        if (blockConvert) {
          expect(await stat(request.inputPath)).toBeDefined()
          convertEntered.resolve(undefined)
          await new Promise<never>((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
            }, { once: true })
          })
        }
        const bytes = await readFile(request.inputPath)
        await writeFile(request.outputPath, Buffer.concat([Buffer.from('%PDF-1.7\n'), bytes, Buffer.from('\n%%EOF\n')]))
        return { backend: 'native', missingFonts: [] }
      },
    })

    const callRender = (path: string, signal?: AbortSignal) => boot.rpc.call('/api', 'officeKit/render', {
      args: { workspaceFileScopeId: boot.sessionId, location: { hostId: 'dev-01', path }, priority: 'foreground' },
    }, signal)

    // Large remote document (> maxMessageBytes) transfers in multiple chunks and deletes its scratch directory.
    const largeRes = await callRender(largePath)
    expect(largeRes.ok).toBe(true)
    if (!largeRes.ok) throw new Error('Expected chunked remote render to succeed')
    const largeRangeCalls = boot.byteRangeCalls.filter(c => c.path === largePath)
    expect(largeRangeCalls.length).toBeGreaterThanOrEqual(5)
    expect(Buffer.from(await (largeRes.value as OfficeFileBytes).data.arrayBuffer()).includes(largeData)).toBe(true)
    expect(boot.createdScratchDirs).toHaveLength(1)
    await expect(stat(boot.createdScratchDirs[0]!)).rejects.toMatchObject({ code: 'ENOENT' })

    // Known oversized remote document (> maxInputBytes) is refused before chunked reading or conversion.
    const callsBeforeHuge = boot.byteRangeCalls.length
    expect(await callRender(hugePath)).toMatchObject({
      ok: false, error: { code: 'document-render/failed', details: { reason: 'input-too-large' } },
    })
    expect(boot.byteRangeCalls.length - callsBeforeHuge).toBe(1)
    expect(boot.createdScratchDirs).toHaveLength(1)

    // Unknown-size oversized remote document stops at the 1-byte overflow sentinel before unbounded buffering.
    expect(await callRender(unknownHugePath)).toMatchObject({
      ok: false, error: { code: 'document-render/failed', details: { reason: 'input-too-large' } },
    })
    const unknownCalls = boot.byteRangeCalls.filter(c => c.path === unknownHugePath)
    expect(unknownCalls.at(-1)).toEqual({ hostId: 'dev-01', path: unknownHugePath, offset: maxInputBytes, length: 1 })
    expect(boot.createdScratchDirs).toHaveLength(1)

    // Timeout during remote chunked read rejects with timeout and leaves 0 leaked timers and 0 scratch dirs.
    stallChunkPath = stalledPath
    stallChunkEntered = Promise.withResolvers<undefined>()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const timedOut = callRender(stalledPath)
    await stallChunkEntered.promise
    await vi.advanceTimersByTimeAsync(250)
    expect(await timedOut).toMatchObject({
      ok: false, error: { code: 'document-render/failed', details: { reason: 'timeout' } },
    })
    expect(vi.getTimerCount()).toBe(0)
    expect(boot.createdScratchDirs).toHaveLength(1)

    // Caller cancellation during remote chunked read clears deadline timers immediately (0 timers, 0 scratch dirs).
    stallChunkPath = cancelledReadPath
    stallChunkEntered = Promise.withResolvers<undefined>()
    const readCancel = new AbortController()
    const cancelledRead = callRender(cancelledReadPath, readCancel.signal)
    await stallChunkEntered.promise
    readCancel.abort(new Error('user closed preview during read'))
    await expect(cancelledRead).rejects.toThrow('user closed preview during read')
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
    expect(boot.createdScratchDirs).toHaveLength(1)
    stallChunkPath = undefined

    // Caller cancellation mid-conversion removes the scratch directory and leaves 0 timers.
    blockConvert = true
    convertEntered = Promise.withResolvers<undefined>()
    const convertCancel = new AbortController()
    const cancelledConvert = callRender(cancelledConvertPath, convertCancel.signal)
    await convertEntered.promise
    convertCancel.abort(new Error('user closed preview during conversion'))
    await expect(cancelledConvert).rejects.toThrow('user closed preview during conversion')
    expect(boot.createdScratchDirs).toHaveLength(2)
    for (let attempt = 0; attempt < 200; attempt += 1) {
      try {
        await stat(boot.createdScratchDirs[1]!)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') break
        throw error
      }
      await new Promise<void>(resolve => setImmediate(resolve))
    }
    await expect(stat(boot.createdScratchDirs[1]!)).rejects.toMatchObject({ code: 'ENOENT' })
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})
