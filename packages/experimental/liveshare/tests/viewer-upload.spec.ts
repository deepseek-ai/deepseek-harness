/**
 * Viewer page uploads: wire payload validation, the owner's open/chunk/complete/abort lifecycle,
 * streamed assembly through the owner upload service, and refusal and cleanup paths.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ShareRpcActor } from '@deepseek-ai/dsh-experimental-liveshare-protocol'
import {
  createViewerUploadSink,
  createViewerUploads,
  readViewerUploadChunk,
  readViewerUploadId,
  readViewerUploadOpen,
  VIEWER_UPLOAD_COMPLETED_LIMIT,
  VIEWER_UPLOAD_IDLE_MS,
  VIEWER_UPLOAD_LIMIT,
  VIEWER_UPLOAD_SWEEP_INTERVAL_MS,
  type ViewerUploadResult,
  type ViewerUploadSink,
} from '../src/host/viewer-upload.ts'
import { createViewerDispatch } from '../src/host/viewer-dispatch.ts'

const alice: ShareRpcActor = { providerId: 'mock', tenantId: 'tenant', subjectId: 'alice' }
const bob: ShareRpcActor = { providerId: 'mock', tenantId: 'tenant', subjectId: 'bob' }
const encode = (text: string): string => Buffer.from(text).toString('base64')

function openInput(overrides: Record<string, unknown> = {}) {
  return {
    shareId: 'share-1',
    actor: alice,
    visibleSessionIds: ['source', 'mine'],
    sessionId: 'source',
    mediaType: 'image/png',
    name: 'shot.png',
    signal: undefined,
    ...overrides,
  }
}

function chunkFor(uploadId: string, overrides: Record<string, unknown> = {}) {
  return { uploadId, offset: 0, data: encode('ab'), ...overrides }
}

function chunkInput(
  uploadId: string,
  chunkOverrides: Record<string, unknown> = {},
  overrides: Record<string, unknown> = {},
) {
  return {
    shareId: 'share-1',
    actor: alice,
    visibleSessionIds: ['source', 'mine'],
    signal: undefined,
    ...overrides,
    chunk: chunkFor(uploadId, chunkOverrides),
  }
}

function completeInput(uploadId: string, overrides: Record<string, unknown> = {}) {
  return {
    shareId: 'share-1',
    actor: alice,
    visibleSessionIds: ['source', 'mine'],
    uploadId,
    signal: undefined,
    ...overrides,
  }
}

function openUpload(uploads: ReturnType<typeof createViewerUploads>, overrides: Record<string, unknown> = {}): string {
  const result = uploads.open(openInput(overrides))
  if (!result.ok) throw new Error(`open failed: ${result.error.code} ${result.error.message}`)
  const value = result.value as { readonly uploadId?: unknown } | undefined
  if (value === undefined || typeof value.uploadId !== 'string') throw new Error('open returned no upload id')
  return value.uploadId
}

const flush = async (): Promise<void> => {
  for (let index = 0; index < 6; index++) await Promise.resolve()
}

interface UploadRead {
  bytes: Buffer
  mediaType?: string
  name?: string
  sessionId: string
}

function collectingSink(): { sink: ViewerUploadSink; reads: UploadRead[] } {
  const reads: UploadRead[] = []
  const sink: ViewerUploadSink = async (request) => {
    const parts: Uint8Array[] = []
    for await (const part of request.data) parts.push(part)
    reads.push({
      bytes: Buffer.concat(parts),
      sessionId: request.sessionId,
      ...(request.mediaType === undefined ? {} : { mediaType: request.mediaType }),
      ...(request.name === undefined ? {} : { name: request.name }),
    })
    return { ok: true, value: { receiptId: 'receipt-1', image: { attachmentId: 'image-1' } } }
  }
  return { sink, reads }
}

function captureSignalSink(onSignal: (signal: AbortSignal) => void): ViewerUploadSink {
  return async (request) => {
    onSignal(request.signal)
    for await (const _part of request.data) void _part
    return { ok: true }
  }
}

function gatedSink(gate: Promise<void>): ViewerUploadSink {
  return async (request) => {
    const iterator = request.data[Symbol.asyncIterator]()
    await iterator.next()
    await gate
    for (;;) {
      const next = await iterator.next()
      if (next.done) break
    }
    return { ok: true }
  }
}

describe('reading upload request payloads', () => {
  it('reads an open request with optional image fields', () => {
    expect(readViewerUploadOpen({ sessionId: 'source', mediaType: 'image/png', name: 'shot.png' }))
      .toEqual({ sessionId: 'source', mediaType: 'image/png', name: 'shot.png' })
    expect(readViewerUploadOpen({ sessionId: 'source' })).toEqual({ sessionId: 'source' })
  })

  it.each([
    null, [], 'text',
    { sessionId: '' }, { sessionId: 1 },
    { sessionId: 'source', mediaType: 1 }, { sessionId: 'source', name: 1 },
  ])('rejects an invalid open request: %j', (value) => {
    expect(readViewerUploadOpen(value)).toBeUndefined()
  })

  it('reads an upload identity and rejects malformed identities', () => {
    expect(readViewerUploadId({ uploadId: 'upload-1' })).toEqual({ uploadId: 'upload-1' })
    for (const value of [null, [], {}, { uploadId: '' }, { uploadId: 1 }, { uploadId: 'x'.repeat(129) }]) {
      expect(readViewerUploadId(value)).toBeUndefined()
    }
  })

  it('reads a valid chunk and rejects malformed chunks', () => {
    const valid = { uploadId: 'upload-1', offset: 0, data: encode('ab') }
    expect(readViewerUploadChunk(valid)).toEqual(valid)
    const invalid = [
      null, [], 'text',
      { uploadId: '', offset: 0, data: '' }, { uploadId: 'x'.repeat(129), offset: 0, data: '' },
      { uploadId: 1, offset: 0, data: '' }, { uploadId: 'u', offset: -1, data: '' },
      { uploadId: 'u', offset: 1.5, data: '' }, { uploadId: 'u', offset: '0', data: '' },
      { uploadId: 'u', offset: 0, data: 1 },
    ]
    for (const value of invalid) expect(readViewerUploadChunk(value)).toBeUndefined()
  })
})

describe('assembling a viewer upload', () => {
  it('opens, accepts ordered chunks, completes, and returns the upload value', async () => {
    const { sink, reads } = collectingSink()
    const uploads = createViewerUploads(sink)
    const uploadId = openUpload(uploads)
    await expect(uploads.accept(chunkInput(uploadId))).resolves.toEqual({ ok: true, value: { offset: 2 } })
    await expect(uploads.accept(chunkInput(uploadId, { offset: 2, data: encode('cd') })))
      .resolves.toEqual({ ok: true, value: { offset: 4 } })
    await expect(uploads.complete(completeInput(uploadId))).resolves.toMatchObject({
      ok: true, value: { receiptId: 'receipt-1' },
    })
    expect(reads).toEqual([{
      bytes: Buffer.from('abcd'), sessionId: 'source', mediaType: 'image/png', name: 'shot.png',
    }])
    await uploads.close()
  })

  it('stores a file upload when the open request names no media type', async () => {
    const { sink, reads } = collectingSink()
    const uploads = createViewerUploads(sink)
    const uploadId = openUpload(uploads, { mediaType: undefined, name: 'notes.txt' })
    await expect(uploads.accept(chunkInput(uploadId))).resolves.toMatchObject({ ok: true })
    await expect(uploads.complete(completeInput(uploadId))).resolves.toMatchObject({ ok: true })
    expect(reads).toEqual([{ bytes: Buffer.from('ab'), sessionId: 'source', name: 'notes.txt' }])
    await uploads.close()
  })

  it('accepts an empty upload and repeated completion returns the same value', async () => {
    const { sink, reads } = collectingSink()
    const uploads = createViewerUploads(sink)
    const uploadId = openUpload(uploads)
    const first = await uploads.complete(completeInput(uploadId))
    expect(first).toMatchObject({ ok: true, value: { receiptId: 'receipt-1' } })
    const second = await uploads.complete(completeInput(uploadId))
    expect(second).toEqual(first)
    expect(reads).toEqual([{ bytes: Buffer.alloc(0), sessionId: 'source', mediaType: 'image/png', name: 'shot.png' }])
    await expect(uploads.accept(chunkInput(uploadId))).resolves.toMatchObject({
      ok: false, error: { code: 'liveshare/upload-invalid' },
    })
    await uploads.close()
  })

  it('refuses to open an upload for a Session this share does not serve the reader', () => {
    const { sink, reads } = collectingSink()
    const uploads = createViewerUploads(sink)
    expect(uploads.open(openInput({ visibleSessionIds: ['mine'] }))).toMatchObject({
      ok: false, error: { code: 'liveshare/read-only' },
    })
    expect(reads).toEqual([])
  })

  it('drops a continuation whose Session is no longer visible', async () => {
    const { sink, reads } = collectingSink()
    const uploads = createViewerUploads(sink)
    const uploadId = openUpload(uploads)
    await expect(uploads.accept(chunkInput(uploadId, {}, { visibleSessionIds: [] }))).resolves.toMatchObject({
      ok: false, error: { code: 'liveshare/read-only' },
    })
    expect(reads).toEqual([])
    await expect(uploads.accept(chunkInput(uploadId))).resolves.toMatchObject({
      ok: false, error: { code: 'liveshare/upload-invalid' },
    })
  })

  it('drops an upload whose Session is no longer visible when completion arrives', async () => {
    const { sink } = collectingSink()
    const uploads = createViewerUploads(sink)
    const uploadId = openUpload(uploads)
    await expect(uploads.complete(completeInput(uploadId, { visibleSessionIds: [] }))).resolves.toMatchObject({
      ok: false, error: { code: 'liveshare/read-only' },
    })
    await expect(uploads.complete(completeInput(uploadId))).resolves.toMatchObject({
      ok: false, error: { code: 'liveshare/upload-invalid' },
    })
    await uploads.close()
  })

  it('checks the byte offset of every chunk and resumes from the accepted offset', async () => {
    const { sink, reads } = collectingSink()
    const uploads = createViewerUploads(sink)
    const uploadId = openUpload(uploads)
    await expect(uploads.accept(chunkInput(uploadId, { offset: 1 }))).resolves.toMatchObject({
      ok: false, error: { code: 'liveshare/upload-offset' },
    })
    await expect(uploads.accept(chunkInput(uploadId))).resolves.toEqual({ ok: true, value: { offset: 2 } })
    await expect(uploads.accept(chunkInput(uploadId, { offset: 2, data: encode('cd') })))
      .resolves.toEqual({ ok: true, value: { offset: 4 } })
    await expect(uploads.complete(completeInput(uploadId))).resolves.toMatchObject({ ok: true })
    expect(reads[0]?.bytes.toString()).toBe('abcd')
    await uploads.close()
  })

  it('accepts an empty chunk without changing the accepted offset', async () => {
    const { sink, reads } = collectingSink()
    const uploads = createViewerUploads(sink)
    const uploadId = openUpload(uploads)
    await expect(uploads.accept(chunkInput(uploadId, { data: '' }))).resolves.toEqual({ ok: true, value: { offset: 0 } })
    await expect(uploads.accept(chunkInput(uploadId))).resolves.toEqual({ ok: true, value: { offset: 2 } })
    await expect(uploads.complete(completeInput(uploadId))).resolves.toMatchObject({ ok: true })
    expect(reads[0]?.bytes.toString()).toBe('ab')
    await uploads.close()
  })

  it('refuses non-canonical base64 without advancing the upload', async () => {
    const { sink, reads } = collectingSink()
    const uploads = createViewerUploads(sink)
    const uploadId = openUpload(uploads)
    await expect(uploads.accept(chunkInput(uploadId, { data: '***' }))).resolves.toMatchObject({
      ok: false, error: { code: 'liveshare/upload-invalid' },
    })
    await expect(uploads.accept(chunkInput(uploadId))).resolves.toEqual({ ok: true, value: { offset: 2 } })
    await expect(uploads.complete(completeInput(uploadId))).resolves.toMatchObject({ ok: true })
    expect(reads[0]?.bytes.toString()).toBe('ab')
    await uploads.close()
  })

  it('refuses chunks for unknown uploads and refuses every upload without an upload sink', async () => {
    const uploads = createViewerUploads(collectingSink().sink)
    await expect(uploads.accept(chunkInput('missing'))).resolves.toMatchObject({
      ok: false, error: { code: 'liveshare/upload-invalid' },
    })
    await expect(uploads.complete(completeInput('missing'))).resolves.toMatchObject({
      ok: false, error: { code: 'liveshare/upload-invalid' },
    })
    const unavailable = createViewerUploads(undefined)
    expect(unavailable.open(openInput())).toMatchObject({
      ok: false, error: { code: 'liveshare/upload-unavailable' },
    })
  })

  it('maps a sink that throws synchronously to a failed open result', () => {
    const uploads = createViewerUploads(() => { throw new Error('disk offline') })
    expect(uploads.open(openInput())).toMatchObject({
      ok: false, error: { code: 'gateway/internal', message: 'disk offline' },
    })
  })

  it('returns the upload service refusal on completion and repeats the same refusal', async () => {
    const refusal: ViewerUploadResult = {
      ok: false, error: { code: 'session/attachment-invalid', message: 'bad image', details: {} },
    }
    const uploads = createViewerUploads(async () => refusal)
    const uploadId = openUpload(uploads)
    await expect(uploads.complete(completeInput(uploadId))).resolves.toEqual(refusal)
    await expect(uploads.complete(completeInput(uploadId))).resolves.toEqual(refusal)
    await uploads.close()
  })

  it('returns an early sink refusal on the next chunk and drops the upload', async () => {
    const refusal: ViewerUploadResult = {
      ok: false, error: { code: 'session/attachment-invalid', message: 'bad image', details: {} },
    }
    const uploads = createViewerUploads(async () => refusal)
    const uploadId = openUpload(uploads)
    await flush()
    await expect(uploads.accept(chunkInput(uploadId))).resolves.toEqual(refusal)
    await expect(uploads.accept(chunkInput(uploadId))).resolves.toMatchObject({
      ok: false, error: { code: 'liveshare/upload-invalid' },
    })
  })

  it('refuses a concurrent chunk and completion while another chunk waits for its consumer', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const uploads = createViewerUploads(gatedSink(gate))
    const uploadId = openUpload(uploads)
    await expect(uploads.accept(chunkInput(uploadId))).resolves.toEqual({ ok: true, value: { offset: 2 } })
    let secondDone = false
    const waiting = uploads.accept(chunkInput(uploadId, { offset: 2, data: encode('cd') }))
      .then((result) => { secondDone = true; return result })
    await Promise.resolve()
    await expect(uploads.accept(chunkInput(uploadId, { offset: 4 }))).resolves.toMatchObject({
      ok: false, error: { code: 'liveshare/upload-busy' },
    })
    await expect(uploads.complete(completeInput(uploadId))).resolves.toMatchObject({
      ok: false, error: { code: 'liveshare/upload-busy' },
    })
    expect(secondDone).toBe(false)
    release()
    await expect(waiting).resolves.toEqual({ ok: true, value: { offset: 4 } })
    await expect(uploads.complete(completeInput(uploadId))).resolves.toMatchObject({ ok: true })
    await uploads.close()
  })

  it('refuses another completion while a completion is waiting for the sink', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const uploads = createViewerUploads(async () => {
      await gate
      return { ok: true, value: { receiptId: 'receipt-1' } }
    })
    const uploadId = openUpload(uploads)
    const first = uploads.complete(completeInput(uploadId))
    await expect(uploads.complete(completeInput(uploadId))).resolves.toMatchObject({
      ok: false, error: { code: 'liveshare/upload-busy' },
    })
    release()
    await expect(first).resolves.toMatchObject({ ok: true, value: { receiptId: 'receipt-1' } })
    await expect(uploads.complete(completeInput(uploadId))).resolves.toMatchObject({
      ok: true, value: { receiptId: 'receipt-1' },
    })
    await uploads.close()
  })

  it('counts a completion in flight toward the per-reader upload limit', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const uploads = createViewerUploads(async () => {
      await gate
      return { ok: true, value: { receiptId: 'receipt-1' } }
    })
    const uploadIds = Array.from(
      { length: VIEWER_UPLOAD_LIMIT },
      (_, index) => openUpload(uploads, { name: `upload-${String(index)}.png` }),
    )
    const completing = uploads.complete(completeInput(uploadIds[0]!))
    expect(uploads.open(openInput({ name: 'overflow.png' }))).toMatchObject({
      ok: false, error: { code: 'liveshare/upload-busy' },
    })
    release()
    await expect(completing).resolves.toMatchObject({ ok: true, value: { receiptId: 'receipt-1' } })
    await flush()
    expect(uploads.open(openInput({ name: 'after-complete.png' }))).toMatchObject({ ok: true })
    await uploads.close()
  })

  it('counts canceled sinks that are still running toward the upload limit', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const uploads = createViewerUploads(async () => {
      await gate
      return { ok: true }
    })
    const uploadIds = Array.from(
      { length: VIEWER_UPLOAD_LIMIT },
      (_, index) => openUpload(uploads, { name: `upload-${String(index)}.png` }),
    )
    for (const uploadId of uploadIds) uploads.abort('share-1', alice, uploadId)
    expect(uploads.open(openInput({ name: 'overflow.png' }))).toMatchObject({
      ok: false, error: { code: 'liveshare/upload-busy' },
    })
    expect(uploads.open(openInput({ actor: bob, name: 'bob.png' }))).toMatchObject({ ok: true })
    expect(uploads.open(openInput({ shareId: 'share-2', name: 'other-share.png' }))).toMatchObject({ ok: true })
    release()
    await flush()
    expect(uploads.open(openInput({ name: 'after-settled.png' }))).toMatchObject({ ok: true })
    await uploads.close()
  })

  it('bounds the number of unfinished uploads one reader holds per share', async () => {
    const { sink } = collectingSink()
    const uploads = createViewerUploads(sink)
    const first = openUpload(uploads, { name: 'first.png' })
    for (let index = 1; index < VIEWER_UPLOAD_LIMIT; index++) {
      openUpload(uploads, { name: `upload-${String(index)}.png` })
    }
    expect(uploads.open(openInput({ name: 'overflow.png' }))).toMatchObject({
      ok: false, error: { code: 'liveshare/upload-busy' },
    })
    expect(uploads.open(openInput({ actor: bob, name: 'bob.png' }))).toMatchObject({ ok: true })
    await expect(uploads.complete(completeInput(first))).resolves.toMatchObject({ ok: true })
    expect(uploads.open(openInput({ name: 'after-complete.png' }))).toMatchObject({ ok: true })
    await uploads.close()
  })

  it('drops an unfinished upload on abort while keeping other readers apart', async () => {
    const { sink, reads } = collectingSink()
    const uploads = createViewerUploads(sink)
    const mine = openUpload(uploads)
    const theirs = openUpload(uploads, { actor: bob })
    uploads.abort('share-1', alice, mine)
    uploads.abort('share-1', alice, 'missing')
    await expect(uploads.accept(chunkInput(mine))).resolves.toMatchObject({
      ok: false, error: { code: 'liveshare/upload-invalid' },
    })
    await expect(uploads.complete(completeInput(theirs, { actor: bob }))).resolves.toMatchObject({ ok: true })
    expect(reads).toHaveLength(1)
    await uploads.close()
  })

  it('reclaims an idle upload on its own timer without another request', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-15T00:00:00Z'))
    try {
      let signal: AbortSignal | undefined
      const uploads = createViewerUploads(captureSignalSink((captured) => { signal = captured }))
      const uploadId = openUpload(uploads)
      expect(signal?.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(VIEWER_UPLOAD_IDLE_MS + VIEWER_UPLOAD_SWEEP_INTERVAL_MS)
      expect(signal?.aborted).toBe(true)
      await expect(uploads.complete(completeInput(uploadId))).resolves.toMatchObject({
        ok: false, error: { code: 'liveshare/upload-invalid' },
      })
      await uploads.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('lets a buffered completed result expire after the idle window', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-15T00:00:00Z'))
    try {
      const { sink } = collectingSink()
      const uploads = createViewerUploads(sink)
      const uploadId = openUpload(uploads)
      await expect(uploads.complete(completeInput(uploadId))).resolves.toMatchObject({ ok: true })
      await vi.advanceTimersByTimeAsync(VIEWER_UPLOAD_IDLE_MS + VIEWER_UPLOAD_SWEEP_INTERVAL_MS)
      await expect(uploads.complete(completeInput(uploadId))).resolves.toMatchObject({
        ok: false, error: { code: 'liveshare/upload-invalid' },
      })
      await uploads.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not sweep an upload while a chunk waits for its consumer', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-15T00:00:00Z'))
    try {
      let release!: () => void
      const gate = new Promise<void>((resolve) => { release = resolve })
      let signal: AbortSignal | undefined
      const uploads = createViewerUploads(async (request) => {
        signal = request.signal
        await gate
        return { ok: true, value: { receiptId: 'early' } }
      })
      const uploadId = openUpload(uploads)
      const waiting = uploads.accept(chunkInput(uploadId))
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(VIEWER_UPLOAD_IDLE_MS + VIEWER_UPLOAD_SWEEP_INTERVAL_MS)
      expect(signal?.aborted).toBe(false)
      release()
      await expect(waiting).resolves.toMatchObject({ ok: true, value: { receiptId: 'early' } })
      await uploads.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops waiting for a chunk when the upload closes', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const uploads = createViewerUploads(async () => {
      await gate
      return { ok: true, value: { receiptId: 'late' } }
    })
    const uploadId = openUpload(uploads)
    const waiting = uploads.accept(chunkInput(uploadId))
    await Promise.resolve()
    const closing = uploads.close()
    release()
    await expect(waiting).resolves.toMatchObject({ ok: true, value: { receiptId: 'late' } })
    await closing
  })

  it('cancels an upload when a chunk request aborts while it waits', async () => {
    let signal: AbortSignal | undefined
    const uploads = createViewerUploads((request) => {
      signal = request.signal
      return new Promise((resolve) => {
        request.signal.addEventListener('abort', () => {
          resolve({ ok: false, error: { code: 'gateway/internal', message: 'aborted', details: {} } })
        }, { once: true })
      })
    })
    const uploadId = openUpload(uploads)
    const controller = new AbortController()
    const pending = uploads.accept(chunkInput(uploadId, {}, { signal: controller.signal }))
    await Promise.resolve()
    controller.abort()
    await expect(pending).rejects.toThrow()
    expect(signal?.aborted).toBe(true)
    await uploads.close()
  })

  it('cancels an upload when the completion request aborts while the sink is working', async () => {
    let signal: AbortSignal | undefined
    const uploads = createViewerUploads((request) => {
      signal = request.signal
      return new Promise((resolve) => {
        request.signal.addEventListener('abort', () => {
          resolve({ ok: false, error: { code: 'gateway/internal', message: 'aborted', details: {} } })
        }, { once: true })
      })
    })
    const uploadId = openUpload(uploads)
    const controller = new AbortController()
    const pending = uploads.complete(completeInput(uploadId, { signal: controller.signal }))
    await Promise.resolve()
    controller.abort()
    await expect(pending).resolves.toMatchObject({ ok: false })
    expect(signal?.aborted).toBe(true)
    await uploads.close()
  })

  it('rejects pre-aborted open, chunk, and completion signals without starting extra work', async () => {
    const calls: string[] = []
    const sink: ViewerUploadSink = async (request) => {
      calls.push(request.name ?? '')
      for await (const _part of request.data) void _part
      return { ok: true }
    }
    const uploads = createViewerUploads(sink)
    const aborted = new AbortController()
    aborted.abort()
    expect(() => uploads.open(openInput({ signal: aborted.signal }))).toThrow()
    const uploadId = openUpload(uploads)
    await expect(uploads.accept(chunkInput(uploadId, {}, { signal: aborted.signal }))).rejects.toThrow()
    await expect(uploads.complete(completeInput(uploadId, { signal: aborted.signal }))).rejects.toThrow()
    expect(calls).toEqual(['shot.png'])
    await uploads.close()
  })

  it('waits for unfinished upload sinks when the upload manager closes', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const uploads = createViewerUploads(async () => {
      await gate
      return { ok: true }
    })
    const uploadId = openUpload(uploads)
    let closed = false
    const closing = uploads.close().then(() => { closed = true })
    await Promise.resolve()
    expect(closed).toBe(false)
    release()
    await closing
    expect(closed).toBe(true)
    await expect(uploads.complete(completeInput(uploadId))).resolves.toMatchObject({
      ok: false, error: { code: 'liveshare/upload-invalid' },
    })
  })

  it('waits for sinks discarded before close', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const uploads = createViewerUploads(async () => {
      await gate
      return { ok: true }
    })
    const uploadId = openUpload(uploads)
    uploads.abort('share-1', alice, uploadId)
    let closed = false
    const closing = uploads.close().then(() => { closed = true })
    await Promise.resolve()
    expect(closed).toBe(false)
    release()
    await closing
    expect(closed).toBe(true)
  })

  it('bounds retained completed results and evicts the oldest', async () => {
    const uploads = createViewerUploads(async () => ({ ok: true, value: { receiptId: 'receipt-1' } }))
    openUpload(uploads, { name: 'pending.png' })
    const completed: string[] = []
    for (let index = 0; index <= VIEWER_UPLOAD_COMPLETED_LIMIT; index++) {
      const uploadId = openUpload(uploads, { name: `done-${String(index)}.png` })
      completed.push(uploadId)
      await expect(uploads.complete(completeInput(uploadId))).resolves.toMatchObject({ ok: true })
    }
    await expect(uploads.complete(completeInput(completed[0]!))).resolves.toMatchObject({
      ok: false, error: { code: 'liveshare/upload-invalid' },
    })
    await expect(uploads.complete(completeInput(completed.at(-1)!))).resolves.toMatchObject({ ok: true })
    await uploads.close()
  })

  it('evicts completed results when the sink settled before completion', async () => {
    const uploads = createViewerUploads(async () => { throw new Error('sink failed') })
    const completed: string[] = []
    for (let index = 0; index <= VIEWER_UPLOAD_COMPLETED_LIMIT; index++) {
      const uploadId = openUpload(uploads, { name: `early-${String(index)}.png` })
      await flush()
      completed.push(uploadId)
      await expect(uploads.complete(completeInput(uploadId))).resolves.toMatchObject({
        ok: false, error: { code: 'gateway/internal' },
      })
    }
    await expect(uploads.complete(completeInput(completed[0]!))).resolves.toMatchObject({
      ok: false, error: { code: 'liveshare/upload-invalid' },
    })
    await expect(uploads.complete(completeInput(completed.at(-1)!))).resolves.toMatchObject({
      ok: false, error: { code: 'gateway/internal' },
    })
    await uploads.close()
  })

  it('drops a share\u2019s unfinished uploads when the share closes', async () => {
    const { sink, reads } = collectingSink()
    const uploads = createViewerUploads(sink)
    const mine = openUpload(uploads)
    const other = openUpload(uploads, { shareId: 'share-2' })
    uploads.closeShare('share-1')
    await expect(uploads.accept(chunkInput(mine))).resolves.toMatchObject({
      ok: false, error: { code: 'liveshare/upload-invalid' },
    })
    await expect(uploads.complete(completeInput(other, { shareId: 'share-2' }))).resolves.toMatchObject({ ok: true })
    expect(reads).toHaveLength(1)
    await uploads.close()
  })

  it('drops one viewer\u2019s uploads without touching another viewer', async () => {
    const { sink, reads } = collectingSink()
    const uploads = createViewerUploads(sink)
    const mine = openUpload(uploads)
    const theirs = openUpload(uploads, { actor: bob })
    uploads.closeViewer('share-1', alice)
    await expect(uploads.accept(chunkInput(mine))).resolves.toMatchObject({
      ok: false, error: { code: 'liveshare/upload-invalid' },
    })
    await expect(uploads.complete(completeInput(theirs, { actor: bob }))).resolves.toMatchObject({ ok: true })
    expect(reads).toHaveLength(1)
    await uploads.close()
  })

  it('drops uploads whose reader the admission predicate refuses', async () => {
    const { sink, reads } = collectingSink()
    const uploads = createViewerUploads(sink)
    const mine = openUpload(uploads)
    const theirs = openUpload(uploads, { actor: bob })
    uploads.closeRefused('share-1', actor => actor.subjectId === 'alice')
    await expect(uploads.accept(chunkInput(mine))).resolves.toMatchObject({
      ok: false, error: { code: 'liveshare/upload-invalid' },
    })
    await expect(uploads.complete(completeInput(theirs, { actor: bob }))).resolves.toMatchObject({ ok: true })
    expect(reads).toHaveLength(1)
    await uploads.close()
  })
})
describe('storing an upload through the owner upload service', () => {
  function context(service: unknown): { get(name: string): unknown } {
    return { get: name => name === 'fileUploads' ? service : undefined }
  }

  it('passes the assembled image and its declared media type to uploadImageStream', async () => {
    const uploadImageStream = vi.fn(async (_request: unknown) => ({ receiptId: 'receipt-1', image: { attachmentId: 'image-1' } }))
    const uploadStream = vi.fn()
    const sink = createViewerUploadSink(context({ uploadImageStream, uploadStream }) as never)
    const data = (async function* () { yield Buffer.from('png') })()
    await expect(sink({ sessionId: 'source', mediaType: 'image/png', name: 'shot.png', data, signal: new AbortController().signal }))
      .resolves.toEqual({ ok: true, value: { receiptId: 'receipt-1', image: { attachmentId: 'image-1' } } })
    expect(uploadStream).not.toHaveBeenCalled()
    expect(uploadImageStream).toHaveBeenCalledWith(expect.objectContaining({
      mediaType: 'image/png', name: 'shot.png',
    }))
    expect(uploadImageStream.mock.calls[0]?.[0]).toMatchObject({ sessionId: 'source' })
  })

  it('passes a file upload without a media type to uploadStream', async () => {
    const uploadStream = vi.fn(async (_request: unknown) => ({ receiptId: 'receipt-2', file: { attachmentId: 'file-1' } }))
    const uploadImageStream = vi.fn()
    const sink = createViewerUploadSink(context({ uploadImageStream, uploadStream }) as never)
    const data = (async function* () { yield Buffer.from('file') })()
    await expect(sink({ sessionId: 'source', data, signal: new AbortController().signal })).resolves.toMatchObject({ ok: true })
    const named = (async function* () { yield Buffer.from('named') })()
    await expect(sink({ sessionId: 'source', name: 'notes.txt', data: named, signal: new AbortController().signal })).resolves.toMatchObject({ ok: true })
    expect(uploadImageStream).not.toHaveBeenCalled()
    expect(uploadStream).toHaveBeenCalledTimes(2)
    expect(uploadStream.mock.calls[0]?.[0]).not.toHaveProperty('mediaType')
    expect(uploadStream.mock.calls[1]?.[0]).toMatchObject({ name: 'notes.txt' })
  })

  it('maps a remote upload failure to its code, message, and details', async () => {
    const failure = Object.assign(new Error('too large'), {
      isDSHRemoteError: true,
      code: 'session/attachment-invalid',
      details: { reason: 'IMAGE_TOO_LARGE' },
    })
    const service = {
      uploadImageStream: vi.fn(async () => { throw failure }),
      uploadStream: vi.fn(async () => { throw new Error('unused') }),
    }
    const sink = createViewerUploadSink(context(service) as never)
    const data = (async function* () { yield Buffer.from('x') })()
    await expect(sink({ sessionId: 'source', mediaType: 'image/png', data, signal: new AbortController().signal }))
      .resolves.toEqual({
        ok: false,
        error: { code: 'session/attachment-invalid', message: 'too large', details: { reason: 'IMAGE_TOO_LARGE' } },
      })
  })

  it('maps an unexpected upload failure to an internal error', async () => {
    const service = {
      uploadImageStream: vi.fn(async () => { throw new Error('disk offline') }),
      uploadStream: vi.fn(),
    }
    const sink = createViewerUploadSink(context(service) as never)
    const data = (async function* () {})()
    await expect(sink({ sessionId: 'source', mediaType: 'image/png', data, signal: new AbortController().signal }))
      .resolves.toEqual({ ok: false, error: { code: 'gateway/internal', message: 'disk offline', details: {} } })
  })

  it('maps a non-Error upload failure to an internal error', async () => {
    const service = {
      uploadImageStream: vi.fn(async () => { throw 'offline' }),
      uploadStream: vi.fn(),
    }
    const sink = createViewerUploadSink(context(service) as never)
    const data = (async function* () {})()
    await expect(sink({ sessionId: 'source', mediaType: 'image/png', data, signal: new AbortController().signal }))
      .resolves.toEqual({ ok: false, error: { code: 'gateway/internal', message: 'offline', details: {} } })
  })

  it('refuses when the owner has no fileUploads service', async () => {
    const sink = createViewerUploadSink(context(undefined) as never)
    const data = (async function* () {})()
    await expect(sink({ sessionId: 'source', data, signal: new AbortController().signal }))
      .resolves.toMatchObject({ ok: false, error: { code: 'liveshare/upload-unavailable' } })
  })
})

describe('the viewer upload calls', () => {
  afterEach(() => { vi.restoreAllMocks() })

  function dispatchWith(
    upload: ViewerUploadSink | undefined,
    refusal?: unknown,
    refusalFor?: (actor: ShareRpcActor) => unknown,
  ) {
    const handler = { fetch: vi.fn() }
    const forks = { listForShare: vi.fn(() => [{ childSessionId: 'mine', creator: alice }]) }
    const deps = {
      connection: { createSharedFetchHandler: vi.fn(() => handler) },
      sharedSessionIds: vi.fn(() => ['source']),
      forks,
      ...(upload === undefined ? {} : { upload }),
    }
    const lifecycle = {
      shareRefusal: vi.fn((_shareId: string, actor: ShareRpcActor) => (
        refusalFor === undefined ? refusal : refusalFor(actor)
      )),
      refreshAdmission: vi.fn(async () => {}),
      beginCall: vi.fn(() => ({ call: true })),
      endCall: vi.fn(),
      streamOf: vi.fn(() => undefined),
      openingOf: vi.fn(() => undefined),
    }
    return { dispatch: createViewerDispatch({ deps, lifecycle, fork: () => ({}) } as never), handler }
  }

  const endpointCall = (endpoint: string, payload: unknown, rpcId = 'rpc-1') => ({
    op: 'call' as const,
    path: `/api/${endpoint}`,
    body: { type: 'client-request', rpcId, method: endpoint, payload },
  })

  const answerResult = (answer: { readonly body: unknown }): Record<string, unknown> => {
    const body = answer.body as { readonly result?: Record<string, unknown> }
    const result = body.result
    if (result === undefined) throw new Error('answer carried no result')
    return result
  }

  it('opens, appends, and completes an upload through the reader\u2019s visible Sessions', async () => {
    const { sink, reads } = collectingSink()
    const { dispatch, handler } = dispatchWith(sink)
    const opened = await dispatch.answer('share-1', endpointCall('liveshareViewer/uploadOpen', {
      sessionId: 'source', mediaType: 'image/png', name: 'shot.png',
    }), alice)
    expect(opened.status).toBe(200)
    const openedResult = answerResult(opened)
    expect(openedResult.ok).toBe(true)
    const uploadId = (openedResult.value as { readonly uploadId: string }).uploadId
    await expect(dispatch.answer('share-1', endpointCall('liveshareViewer/uploadChunk', {
      uploadId, offset: 0, data: encode('ab'),
    }, 'rpc-2'), alice)).resolves.toEqual({
      status: 200,
      body: { type: 'server-response', rpcId: 'rpc-2', result: { ok: true, value: { offset: 2 } } },
    })
    await expect(dispatch.answer('share-1', endpointCall('liveshareViewer/uploadComplete', { uploadId }, 'rpc-3'), alice))
      .resolves.toMatchObject({ body: { rpcId: 'rpc-3', result: { ok: true, value: { receiptId: 'receipt-1' } } } })
    expect(reads[0]?.bytes.toString()).toBe('ab')
    expect(handler.fetch).not.toHaveBeenCalled()
    await dispatch.closeAllUploads()
  })

  it('answers invalid upload payloads with upload-invalid Connection results', async () => {
    const { dispatch } = dispatchWith(collectingSink().sink)
    for (const [endpoint, payload] of [
      ['liveshareViewer/uploadOpen', { sessionId: '' }],
      ['liveshareViewer/uploadChunk', { uploadId: '', offset: 0, data: '' }],
      ['liveshareViewer/uploadComplete', { uploadId: '' }],
    ] as const) {
      await expect(dispatch.answer('share-1', endpointCall(endpoint, payload), alice)).resolves.toMatchObject({
        status: 200,
        body: { result: { ok: false, error: { code: 'liveshare/upload-invalid' } } },
      })
    }
    for (const endpoint of [
      'liveshareViewer/uploadOpen',
      'liveshareViewer/uploadChunk',
      'liveshareViewer/uploadComplete',
    ]) {
      await expect(dispatch.answer('share-1', {
        ...endpointCall(endpoint, {}), body: 'bad',
      }, alice)).resolves.toMatchObject({
        body: { result: { ok: false, error: { code: 'liveshare/upload-invalid' } }, rpcId: '' },
      })
    }
    await dispatch.closeAllUploads()
  })

  it('carries the reader signal to upload work and tolerates an envelope without an rpc id', async () => {
    let signal: AbortSignal | undefined
    const upload = captureSignalSink((captured) => { signal = captured })
    const { dispatch } = dispatchWith(upload)
    const opened = await dispatch.answer('share-1', {
      op: 'call' as const,
      path: '/api/liveshareViewer/uploadOpen',
      body: { payload: { sessionId: 'source' } },
    }, alice)
    const uploadId = (answerResult(opened).value as { readonly uploadId: string }).uploadId
    await dispatch.answer('share-1', endpointCall('liveshareViewer/uploadAbort', { uploadId }), alice)
    expect(signal?.aborted).toBe(true)
    await dispatch.closeAllUploads()
  })

  it('refuses every upload endpoint when the share stops serving the reader', async () => {
    const upload = vi.fn<ViewerUploadSink>()
    const stopped = { status: 403, body: { error: 'share-stopped' } }
    const { dispatch } = dispatchWith(upload, stopped)
    for (const endpoint of [
      'liveshareViewer/uploadOpen',
      'liveshareViewer/uploadChunk',
      'liveshareViewer/uploadComplete',
      'liveshareViewer/uploadAbort',
    ]) {
      await expect(dispatch.answer('share-1', endpointCall(endpoint, {}), alice)).resolves.toEqual(stopped)
    }
    expect(upload).not.toHaveBeenCalled()
  })

  it('answers an abort call and discards the identified upload', async () => {
    let signal: AbortSignal | undefined
    const { dispatch } = dispatchWith(captureSignalSink((captured) => { signal = captured }))
    const opened = await dispatch.answer('share-1', endpointCall('liveshareViewer/uploadOpen', { sessionId: 'source' }), alice)
    const uploadId = (answerResult(opened).value as { readonly uploadId: string }).uploadId
    expect(signal?.aborted).toBe(false)
    await expect(dispatch.answer('share-1', endpointCall('liveshareViewer/uploadAbort', { uploadId }, 'rpc-2'), alice))
      .resolves.toEqual({ status: 200, body: { type: 'server-response', rpcId: 'rpc-2', result: { ok: true } } })
    expect(signal?.aborted).toBe(true)
    await dispatch.answer('share-1', {
      ...endpointCall('liveshareViewer/uploadAbort', { uploadId }), body: 'bad',
    }, alice)
    await dispatch.closeAllUploads()
  })

  it('closes unfinished uploads with the dispatch', async () => {
    let signal: AbortSignal | undefined
    const { dispatch } = dispatchWith(captureSignalSink((captured) => { signal = captured }))
    await dispatch.answer('share-1', endpointCall('liveshareViewer/uploadOpen', { sessionId: 'source' }), alice)
    dispatch.closeUploads('share-1')
    expect(signal?.aborted).toBe(true)
    await dispatch.closeAllUploads()
  })

  it('drops refused viewers on recheck and one closed viewer without touching others', async () => {
    const signals = new Map<string, AbortSignal>()
    const upload: ViewerUploadSink = async (request) => {
      signals.set(request.name ?? '', request.signal)
      for await (const _part of request.data) void _part
      return { ok: true }
    }
    const refused: { subjectId: string | undefined } = { subjectId: undefined }
    const { dispatch } = dispatchWith(upload, undefined, actor => (
      refused.subjectId === actor.subjectId ? { status: 403, body: { error: 'share-stopped' } } : undefined
    ))
    await dispatch.answer('share-1', endpointCall('liveshareViewer/uploadOpen', {
      sessionId: 'source', mediaType: 'image/png', name: 'alice.png',
    }), alice)
    await dispatch.answer('share-1', endpointCall('liveshareViewer/uploadOpen', {
      sessionId: 'source', mediaType: 'image/png', name: 'bob.png',
    }), bob)
    expect(signals.get('alice.png')?.aborted).toBe(false)
    expect(signals.get('bob.png')?.aborted).toBe(false)
    refused.subjectId = 'alice'
    dispatch.recheckUploads('share-1')
    expect(signals.get('alice.png')?.aborted).toBe(true)
    expect(signals.get('bob.png')?.aborted).toBe(false)
    dispatch.closeViewerUploads('share-1', bob)
    expect(signals.get('bob.png')?.aborted).toBe(true)
    await dispatch.closeAllUploads()
  })
})
