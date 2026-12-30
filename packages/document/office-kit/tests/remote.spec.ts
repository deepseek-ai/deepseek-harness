/** Authorized source identity, remote host routing, deadlines, and cancellation survive Host rendering. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceFiles, WorkspaceFileScope } from '@deepseek-ai/dsh-api-workspace-files'
import { brandString } from '@deepseek-ai/dsh-brand'
import { OfficeKitError, type OfficeKitKey, type OfficeKitResult } from '../src/index.ts'
import { remoteMethods, RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import OfficeKit from '../src/index.ts'
import { expectDefaultOutputsUntouched } from './default-outputs.ts'

const home = await vi.hoisted(async () => {
  const { mkdtemp } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  return mkdtemp(`${tmpdir()}/dsh-office-kit-home-`)
})
vi.mock('@deepseek-ai/dsh-home-paths', async (original) => {
  const path = await import('node:path')
  return { ...await original<typeof import('@deepseek-ai/dsh-home-paths')>(), dshHomePath: (...segments: string[]) => path.join(home, ...segments) }
})
expectDefaultOutputsUntouched(home)

const scope: WorkspaceFileScope = {
  sessionId: brandString<SessionId>('document-test'),
  roots: [{ host: { kind: 'local' }, rootDir: '/workspace' }],
}
const remoteScope = (id: string): WorkspaceFileScope => ({
  sessionId: scope.sessionId,
  roots: [{ host: { kind: 'exec-host', id }, rootDir: '/workspace' }],
})
const sourcePath = '/workspace/report.DOCX'
const sourceLocation = { path: sourcePath }
const remoteLocation = (hostId: string) => ({ hostId, path: sourcePath })
const source = { absolutePath: sourcePath, version: 'source-v1', bytes: 4 }
const rawSource = { ...source, data: new Uint8Array([80, 75, 3, 4]) }
const wireSource = { ...source, offset: 0, eof: true, data: rawSource.data }
let generation: OfficeKit['generation']
const cacheKey = brandString<OfficeKitKey>('test-result')
const pdf = new Uint8Array([37, 80, 68, 70, 45])
let ctx: Context
let read: ReturnType<typeof vi.fn<WorkspaceFiles['readFileBytes']>>
let authorize: ReturnType<typeof vi.fn<WorkspaceFiles['readBytes']>>
let metadata: ReturnType<typeof vi.fn<WorkspaceFiles['stat']>>
let render: ReturnType<typeof vi.fn<OfficeKit['convert']>>
let outputDirectory: string

beforeEach(async () => {
  outputDirectory = await mkdtemp(join(tmpdir(), 'dsh-office-kit-outputs-'))
  ctx = new Context()
  read = vi.fn<WorkspaceFiles['readFileBytes']>().mockResolvedValue({
    absolutePath: source.absolutePath, version: source.version, data: rawSource.data,
  })
  authorize = vi.fn<WorkspaceFiles['readBytes']>().mockResolvedValue({ ...wireSource, eof: false, data: rawSource.data.subarray(0, 1) })
  metadata = vi.fn<WorkspaceFiles['stat']>().mockResolvedValue(source)
  await ctx.use(OfficeKit, { outputDirectory })
  generation = ctx.officeKit.generation
  render = vi.spyOn(ctx.officeKit, 'convert').mockImplementation(async (request, signal) => {
    const loaded = await request.source.read(signal!, 4)
    expect(loaded.bytes).toBe(rawSource.data)
    return { pdf, missingFonts: ['Missing Serif'], generation, cacheKey }
  })
  ctx.provide('workspaceFiles', { stat: metadata, readBytes: authorize, readFileBytes: read } as never)
})
afterEach(async () => {
  vi.useRealTimers()
  try { await ctx.fiber.dispose() }
  finally { await rm(outputDirectory, { recursive: true, force: true }) }
})

it.each(['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'])('converts authorized %s bytes and returns the PDF under source identity', async (extension) => {
  const path = `/workspace/report.${extension.toUpperCase()}`
  const location = { path }
  const result = await ctx.officeKit.render(scope, location, 'foreground', new AbortController().signal)
  expect(read).toHaveBeenCalledExactlyOnceWith(scope, location, 4, expect.any(AbortSignal))
  expect(authorize).toHaveBeenCalledExactlyOnceWith(scope, location, { range: { offset: 0, length: 1 } }, expect.any(AbortSignal))
  expect(render).toHaveBeenCalledOnce()
  expect(render.mock.calls[0]?.[0]).toMatchObject({ extension, priority: 'foreground', source: { version: source.version, bytes: 4 } })
  expect(result).toEqual({ ...wireSource, data: pdf, bytes: pdf.length, missingFonts: ['Missing Serif'], generation })
  expect(ctx.get('agents')).toBeUndefined()
})

it.each(['report.odt', 'report.docx', './report.docx', '../report.docx', '', '/workspace/bad\u0000.docx'])('rejects non-absolute path %j with gateway/bad-request before reading', async (invalidPath) => {
  await expect(ctx.officeKit.render(scope, { path: invalidPath }, 'foreground', new AbortController().signal))
    .rejects.toMatchObject({ code: 'gateway/bad-request' })
  expect(authorize).not.toHaveBeenCalled()
  expect(metadata).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
  expect(render).not.toHaveBeenCalled()
})

it('preserves authorization failures without starting conversion', async () => {
  const failure = new RemoteError('workspace-file/not-found', 'File missing', { path: sourcePath })
  metadata.mockRejectedValueOnce(failure)
  await expect(ctx.officeKit.render(scope, sourceLocation, 'foreground', new AbortController().signal)).rejects.toBe(failure)
  expect(render).not.toHaveBeenCalled()
})

it('keeps an unknown source size absent so the provider can reserve its input limit', async () => {
  const { bytes: _bytes, ...unknownSize } = source
  metadata.mockResolvedValue(unknownSize)
  await ctx.officeKit.render(scope, sourceLocation, 'foreground', new AbortController().signal)
  expect(render.mock.calls[0]![0].source).not.toHaveProperty('bytes')
  expect(read).toHaveBeenCalledExactlyOnceWith(scope, sourceLocation, 4, expect.any(AbortSignal))
})

it('refuses a cached PDF when source metadata remains readable but content access is denied', async () => {
  let cached: OfficeKitResult | undefined
  render.mockImplementation(async (request, signal) => {
    if (cached !== undefined) return cached
    await request.source.read(signal!, 4)
    cached = { pdf, missingFonts: [], generation, cacheKey }
    return cached
  })
  await ctx.officeKit.render(scope, sourceLocation, 'foreground', new AbortController().signal)
  const failure = new Error('read denied')
  authorize.mockRejectedValueOnce(failure)
  await expect(ctx.officeKit.render(scope, sourceLocation, 'foreground', new AbortController().signal)).rejects.toBe(failure)
  expect(render).toHaveBeenCalledOnce()
  expect(read).toHaveBeenCalledOnce()
})

it('refuses a source replaced while checking read access before cache lookup', async () => {
  metadata.mockResolvedValueOnce({ ...source, version: 'v2' })
  await expect(ctx.officeKit.render(scope, sourceLocation, 'foreground', new AbortController().signal))
    .rejects.toMatchObject({ code: 'document-render/failed', details: { reason: 'source-changed' } })
  expect(render).not.toHaveBeenCalled()
})

it('exposes render through workspaceFileScope and reads the source on the selected execution host', async () => {
  const marker = remoteMethods(ctx.officeKit).find(entry => entry.method === 'render')
  expect(marker?.resources).toBeUndefined()
  const remote = remoteScope('build')
  const location = remoteLocation('build')
  const result = await ctx.officeKit.render(remote, location, 'foreground', new AbortController().signal)
  expect(authorize).toHaveBeenCalledExactlyOnceWith(remote, location, { range: { offset: 0, length: 1 } }, expect.any(AbortSignal))
  expect(read).toHaveBeenCalledExactlyOnceWith(remote, location, 4, expect.any(AbortSignal))
  expect(result.data).toEqual(pdf)
})

it('rejects unsupported extensions before reading a source', async () => {
  await expect(ctx.officeKit.render(scope, { path: '/workspace/report.odt' }, 'foreground', new AbortController().signal))
    .rejects.toMatchObject({ code: 'document-render/failed', details: { reason: 'unsupported-format' } })
  expect(read).not.toHaveBeenCalled()
})

it.each(['invalid-document', 'output-too-large', 'timeout', 'invalid-output'] as const)('maps %s without returning source or diagnostic bytes', async (code) => {
  render.mockRejectedValueOnce(new OfficeKitError(code, 'private engine detail'))
  await expect(ctx.officeKit.render(scope, sourceLocation, 'foreground', new AbortController().signal))
    .rejects.toMatchObject({ code: 'document-render/failed', message: 'Office conversion failed.', details: { reason: code } })
})

it('cancels before reading and refuses a late authorized read after cancellation', async () => {
  await expect(ctx.officeKit.render(scope, sourceLocation, 'foreground', AbortSignal.abort())).rejects.toMatchObject({ code: 'gateway/cancelled' })
  expect(read).not.toHaveBeenCalled()
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<{ absolutePath: string; version: string; data: Uint8Array }>()
  read.mockImplementationOnce(() => { entered.resolve(undefined); return release.promise })
  const controller = new AbortController()
  const work = ctx.officeKit.render(scope, sourceLocation, 'foreground', controller.signal)
  const rejected = expect(work).rejects.toMatchObject({ code: 'gateway/cancelled' })
  await entered.promise
  controller.abort()
  release.resolve({ absolutePath: source.absolutePath, version: source.version, data: rawSource.data })
  await rejected
  expect(render).toHaveBeenCalledOnce()
})

it('cancels and joins an outstanding conversion when the provider unloads', async () => {
  const entered = Promise.withResolvers<AbortSignal>()
  const release = Promise.withResolvers<OfficeKitResult>()
  render.mockImplementationOnce((_input, signal) => { entered.resolve(signal!); return release.promise })
  const work = ctx.officeKit.render(scope, sourceLocation, 'foreground', new AbortController().signal)
  const rejected = expect(work).rejects.toMatchObject({ code: 'gateway/cancelled' })
  const signal = await entered.promise
  let disposed = false
  const closing = ctx.fiber.dispose().then(() => { disposed = true })
  try {
    await vi.waitFor(() => { expect(signal.aborted).toBe(true) })
    expect(disposed).toBe(false)
  } finally { release.resolve({ pdf, missingFonts: [], generation, cacheKey }); await rejected; await closing }
})

it('exposes the current renderer generation and refuses busy work before loading source bytes', async () => {
  expect(ctx.officeKit.getGeneration(new AbortController().signal)).toBe(generation)
  render.mockRejectedValueOnce(new OfficeKitError('busy', 'capacity'))
  await expect(ctx.officeKit.render(scope, sourceLocation, 'background', new AbortController().signal))
    .rejects.toMatchObject({ code: 'document-render/failed', details: { reason: 'busy' } })
  expect(metadata).toHaveBeenCalledOnce()
  expect(read).not.toHaveBeenCalled()
})

it.each([{ absolutePath: '/workspace/replaced.docx' }, { version: 'v2' }])('refuses bytes when source metadata changes during the bounded read: %j', async (change) => {
  metadata.mockResolvedValueOnce(source).mockResolvedValueOnce({ ...source, ...change })
  await expect(ctx.officeKit.render(scope, sourceLocation, 'foreground', new AbortController().signal))
    .rejects.toMatchObject({ code: 'document-render/failed', details: { reason: 'source-changed' } })
})

it('classifies a grown queued source as changed without increasing its read reservation', async () => {
  const failure = new RemoteError('workspace-file/too-large', 'too big', { path: sourcePath, limit: 4 })
  read.mockRejectedValueOnce(failure)
  metadata.mockResolvedValueOnce(source).mockResolvedValueOnce({ ...source, bytes: 8, version: 'v2' })
  await expect(ctx.officeKit.render(scope, sourceLocation, 'foreground', new AbortController().signal))
    .rejects.toMatchObject({ code: 'document-render/failed', details: { reason: 'source-changed' } })
  expect(read).toHaveBeenCalledExactlyOnceWith(scope, sourceLocation, 4, expect.any(AbortSignal))
})

it('classifies a size failure when source identity is unchanged', async () => {
  const failure = new RemoteError('workspace-file/too-large', 'too big', { path: sourcePath, limit: 4 })
  read.mockRejectedValueOnce(failure)
  await expect(ctx.officeKit.render(scope, sourceLocation, 'foreground', new AbortController().signal))
    .rejects.toMatchObject({ code: 'document-render/failed', details: { reason: 'input-too-large' } })
  expect(metadata).toHaveBeenCalledTimes(2)
})

it.each([
  new Error('Source read denied'),
  new RemoteError('workspace-file/not-found', 'Source missing', { path: sourcePath }),
])('preserves a non-size bounded-read failure without another metadata query: %s', async (failure) => {
  read.mockRejectedValueOnce(failure)
  await expect(ctx.officeKit.render(scope, sourceLocation, 'foreground', new AbortController().signal)).rejects.toBe(failure)
  expect(metadata).toHaveBeenCalledOnce()
})

it.each([
  new Error('Current source metadata denied'),
  new RemoteError('workspace-file/not-found', 'Current source missing', { path: sourcePath }),
])('preserves a source metadata failure during the size recheck: %s', async (failure) => {
  read.mockRejectedValueOnce(new RemoteError('workspace-file/too-large', 'too big', { path: sourcePath, limit: 4 }))
  metadata.mockResolvedValueOnce(source).mockRejectedValueOnce(failure)
  await expect(ctx.officeKit.render(scope, sourceLocation, 'foreground', new AbortController().signal)).rejects.toBe(failure)
  expect(metadata).toHaveBeenCalledTimes(2)
})

it.each([{ absolutePath: '/workspace/replaced.docx' }, { version: 'v2' }])('refuses a different bounded-read source even if the final metadata matches: %j', async (change) => {
  read.mockResolvedValueOnce({ absolutePath: source.absolutePath, version: source.version, data: rawSource.data, ...change })
  await expect(ctx.officeKit.render(scope, sourceLocation, 'foreground', new AbortController().signal))
    .rejects.toMatchObject({ code: 'document-render/failed', details: { reason: 'source-changed' } })
})

it('reports unavailable file access when workspaceFiles is absent', async () => {
  const independent = new Context()
  try {
    await independent.use(OfficeKit, { outputDirectory })
    expect(independent.get('workspaceFiles')).toBeUndefined()
    await expect(independent.officeKit.render(scope, sourceLocation, 'foreground', new AbortController().signal))
      .rejects.toMatchObject({ code: 'document-render/failed', details: { reason: 'unavailable' } })
    expect(() => independent.officeKit.getGeneration(AbortSignal.abort())).toThrow()
  } finally { await independent.fiber.dispose() }
})

it('keys OfficeSourceKey by [sessionId, hostKey, absolutePath] with null for omitted host so handle "local" never collides', async () => {
  const signal = new AbortController().signal
  await ctx.officeKit.render(scope, sourceLocation, 'foreground', signal)
  const omittedHostKey = render.mock.calls[0]![0].source.key
  render.mockClear()
  await ctx.officeKit.render(remoteScope('local'), remoteLocation('local'), 'foreground', signal)
  const explicitLocalHandleKey = render.mock.calls[0]![0].source.key
  render.mockClear()
  await ctx.officeKit.render(remoteScope('dev-01'), remoteLocation('dev-01'), 'foreground', signal)
  const dev01Key = render.mock.calls[0]![0].source.key

  expect(omittedHostKey).toBe(JSON.stringify([scope.sessionId, null, source.absolutePath]))
  expect(explicitLocalHandleKey).toBe(JSON.stringify([scope.sessionId, 'local', source.absolutePath]))
  expect(dev01Key).toBe(JSON.stringify([scope.sessionId, 'dev-01', source.absolutePath]))
  expect(new Set([omittedHostKey, explicitLocalHandleKey, dev01Key]).size).toBe(3)
})

it('maps workspace-file/changed from chunked readFileBytes to source-changed', async () => {
  read.mockRejectedValueOnce(new RemoteError('workspace-file/changed', `"${sourcePath}" changed while reading`, { path: sourcePath }))
  await expect(ctx.officeKit.render(remoteScope('dev-01'), remoteLocation('dev-01'), 'foreground', new AbortController().signal))
    .rejects.toMatchObject({ code: 'document-render/failed', details: { reason: 'source-changed' } })
})

it('times out stalled remote authorization and source reads without leaking timers', async () => {
  vi.useFakeTimers()
  const independent = new Context()
  try {
    await independent.use(OfficeKit, { outputDirectory, timeoutMs: 250 })
    const remoteAuthorize = vi.fn<WorkspaceFiles['readBytes']>()
    const remoteMetadata = vi.fn<WorkspaceFiles['stat']>().mockResolvedValue(source)
    const remoteRead = vi.fn<WorkspaceFiles['readFileBytes']>()
    independent.provide('workspaceFiles', { stat: remoteMetadata, readBytes: remoteAuthorize, readFileBytes: remoteRead } as never)

    // 1. Timeout during remote authorization probe.
    remoteAuthorize.mockImplementationOnce((_s, _l, _o, active) => new Promise((_resolve, reject) => {
      active.addEventListener('abort', () => {
        reject(active.reason instanceof Error ? active.reason : new Error('aborted'))
      }, { once: true })
    }))
    const authPending = independent.officeKit.render(remoteScope('dev-01'), remoteLocation('dev-01'), 'foreground', new AbortController().signal)
    const authRejected = expect(authPending).rejects.toMatchObject({ code: 'document-render/failed', details: { reason: 'timeout' } })
    await vi.advanceTimersByTimeAsync(250)
    await authRejected
    expect(vi.getTimerCount()).toBe(0)

    // 2. Timeout during remote chunked readFileBytes (overrides backend FS_ABORTED with timeout).
    remoteAuthorize.mockResolvedValueOnce({ ...wireSource, eof: false, data: rawSource.data.subarray(0, 1) })
    vi.spyOn(independent.officeKit, 'convert').mockImplementationOnce(async (request, sig) => {
      await request.source.read(sig!, 4)
      return { pdf, missingFonts: [], generation: independent.officeKit.generation, cacheKey }
    })
    remoteRead.mockImplementationOnce((_s, _l, _m, active) => new Promise((_resolve, reject) => {
      active.addEventListener('abort', () => { reject(Object.assign(new Error('read aborted'), { code: 'FS_ABORTED' })) }, { once: true })
    }))
    const readPending = independent.officeKit.render(remoteScope('dev-01'), remoteLocation('dev-01'), 'foreground', new AbortController().signal)
    const readRejected = expect(readPending).rejects.toMatchObject({ code: 'document-render/failed', details: { reason: 'timeout' } })
    await vi.advanceTimersByTimeAsync(250)
    await readRejected
    expect(vi.getTimerCount()).toBe(0)

    // 3. Caller cancellation during remote read clears timers and returns gateway/cancelled.
    remoteAuthorize.mockResolvedValueOnce({ ...wireSource, eof: false, data: rawSource.data.subarray(0, 1) })
    vi.spyOn(independent.officeKit, 'convert').mockImplementationOnce(async (request, sig) => {
      await request.source.read(sig!, 4)
      return { pdf, missingFonts: [], generation: independent.officeKit.generation, cacheKey }
    })
    const caller = new AbortController()
    remoteRead.mockImplementationOnce((_s, _l, _m, active) => new Promise((_resolve, reject) => {
      active.addEventListener('abort', () => {
        reject(active.reason instanceof Error ? active.reason : new Error('aborted'))
      }, { once: true })
    }))
    const cancelledPending = independent.officeKit.render(remoteScope('dev-01'), remoteLocation('dev-01'), 'foreground', caller.signal)
    const cancelledRejected = expect(cancelledPending).rejects.toMatchObject({ code: 'gateway/cancelled' })
    await vi.waitFor(() => { expect(remoteRead).toHaveBeenCalledTimes(2) })
    caller.abort(new Error('caller cancelled'))
    await cancelledRejected
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
    await independent.fiber.dispose()
  }
})
