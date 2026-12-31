// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionFace } from '@deepseek-ai/dsh-api-session-controller/client'
import { RemoteError, SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { HistoricalImageCache } from '../src/client/conversation/historical-images.ts'

describe('HistoricalImageCache', () => {
  it('invalidates a pending image load when its Session binding is released', async () => {
    const read = Promise.withResolvers<Awaited<ReturnType<SessionFace['readAttachment']>>>()
    const runtime = await SlotTestRuntime.create()
    const load = vi.fn(() => read.promise)
    const sessionId = await runtime.sessions.add({
      id: 's1',
      session: { readAttachment: load },
    })
    const reference = runtime.sessions.retain(sessionId)
    await reference.ready
    const cache = new HistoricalImageCache(runtime.ctx, runtime.ctx.sessions)
    const attachment = {
      attachmentId: brandString<AttachmentId>('image-1'), mediaType: 'image/png', bytes: 1, width: 1, height: 1,
    } as const

    const pending = cache.resolve(sessionId, attachment)
    expect(load).toHaveBeenCalledExactlyOnceWith(attachment)
    reference.release()
    await runtime.flush()
    read.resolve({ ok: true, value: { attachment, data: Uint8Array.of(1) } })

    await expect(pending).rejects.toThrow('ui-conversation image scope was released before loading completed')
    await runtime.dispose()
  })

  it('shows a seeded URL synchronously, replaces it with canonical bytes, and revokes both', async () => {
    const revoked: string[] = []
    const created = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:canonical')
    const originalRevoke = URL.revokeObjectURL.bind(URL)
    URL.revokeObjectURL = (url: string) => { revoked.push(url) }
    try {
      const read = Promise.withResolvers<Awaited<ReturnType<SessionFace['readAttachment']>>>()
      const runtime = await SlotTestRuntime.create()
      const sessionId = await runtime.sessions.add({ id: 's1', session: { readAttachment: () => read.promise } })
      const reference = runtime.sessions.retain(sessionId)
      await reference.ready
      const cache = new HistoricalImageCache(runtime.ctx, runtime.ctx.sessions)
      const attachment = {
        attachmentId: brandString<AttachmentId>('image-seeded'), mediaType: 'image/png', bytes: 1, width: 1, height: 1,
      } as const

      expect(cache.seed(sessionId, attachment, 'blob:seeded')).toBe(true)
      expect(cache.peek(sessionId, attachment)).toBe('blob:seeded')
      expect(cache.seed(sessionId, attachment, 'blob:duplicate')).toBe(false)
      const canonical = cache.resolve(sessionId, attachment)
      read.resolve({ ok: true, value: { attachment, data: Uint8Array.of(9, 1, 2, 9).subarray(1, 3) } })
      await expect(canonical).resolves.toBe('blob:canonical')
      const blob = created.mock.calls[0]?.[0]
      if (!(blob instanceof Blob)) throw new Error('expected the canonical image Blob')
      expect(blob.type).toBe('image/png')
      expect(await blob.bytes()).toEqual(Uint8Array.of(1, 2))
      expect(cache.peek(sessionId, attachment)).toBe('blob:canonical')
      expect(revoked).toContain('blob:seeded')

      reference.release()
      await runtime.flush()
      expect(revoked).toContain('blob:canonical')
      await runtime.dispose()
    } finally {
      created.mockRestore()
      URL.revokeObjectURL = originalRevoke
    }
  })

  it('revokes a seeded preview when canonical bytes cannot be read', async () => {
    const revoked = vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined)
    try {
      const runtime = await SlotTestRuntime.create()
      const sessionId = await runtime.sessions.add({
        id: 's1',
        session: {
          readAttachment: () => Promise.resolve({
            ok: false,
            error: new RemoteError('session/attachment-invalid', 'missing', { reason: 'missing' }),
          } as never),
        },
      })
      const reference = runtime.sessions.retain(sessionId)
      await reference.ready
      const cache = new HistoricalImageCache(runtime.ctx, runtime.ctx.sessions)
      const attachment = {
        attachmentId: brandString<AttachmentId>('image-missing'), mediaType: 'image/png', bytes: 1, width: 1, height: 1,
      } as const

      expect(cache.seed(sessionId, attachment, 'blob:seeded')).toBe(true)
      await expect(cache.resolve(sessionId, attachment)).rejects.toThrow('attachment-invalid: missing')
      expect(cache.peek(sessionId, attachment)).toBeUndefined()
      expect(revoked).toHaveBeenCalledWith('blob:seeded')
      reference.release()
      await runtime.dispose()
    } finally {
      revoked.mockRestore()
    }
  })

  it('refuses to seed for an unknown session', async () => {
    const runtime = await SlotTestRuntime.create()
    const cache = new HistoricalImageCache(runtime.ctx, runtime.ctx.sessions)
    const attachment = {
      attachmentId: brandString<AttachmentId>('image-unknown'), mediaType: 'image/png', bytes: 1, width: 1, height: 1,
    } as const
    expect(cache.seed('missing' as never, attachment, 'blob:orphan')).toBe(false)
    await runtime.dispose()
  })

  it('adopts a preview URL into an in-flight resolve entry while canonical bytes load', async () => {
    const read = Promise.withResolvers<Awaited<ReturnType<SessionFace['readAttachment']>>>()
    const runtime = await SlotTestRuntime.create()
    const sessionId = await runtime.sessions.add({ id: 's1', session: { readAttachment: () => read.promise } })
    const reference = runtime.sessions.retain(sessionId)
    await reference.ready
    const cache = new HistoricalImageCache(runtime.ctx, runtime.ctx.sessions)
    const attachment = {
      attachmentId: brandString<AttachmentId>('image-inflight'), mediaType: 'image/png', bytes: 1, width: 1, height: 1,
    } as const
    const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const created = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:canonical')
    try {
      const pending = cache.resolve(sessionId, attachment)
      expect(cache.peek(sessionId, attachment)).toBeUndefined()
      expect(cache.seed(sessionId, attachment, 'blob:preview')).toBe(true)
      expect(cache.peek(sessionId, attachment)).toBe('blob:preview')
      expect(cache.seed(sessionId, attachment, 'blob:second')).toBe(false)
      read.resolve({ ok: true, value: { attachment, data: Uint8Array.of(1) } })
      await expect(pending).resolves.toBe('blob:canonical')
      expect(cache.peek(sessionId, attachment)).toBe('blob:canonical')
      expect(revoked).toHaveBeenCalledWith('blob:preview')
    } finally {
      reference.release()
      await runtime.flush()
      created.mockRestore()
      revoked.mockRestore()
      await runtime.dispose()
    }
  })

  it('releases an adopted preview URL when the in-flight canonical read fails', async () => {
    const read = Promise.withResolvers<Awaited<ReturnType<SessionFace['readAttachment']>>>()
    const runtime = await SlotTestRuntime.create()
    const sessionId = await runtime.sessions.add({ id: 's1', session: { readAttachment: () => read.promise } })
    const reference = runtime.sessions.retain(sessionId)
    await reference.ready
    const cache = new HistoricalImageCache(runtime.ctx, runtime.ctx.sessions)
    const attachment = {
      attachmentId: brandString<AttachmentId>('image-inflight-fail'), mediaType: 'image/png', bytes: 1, width: 1, height: 1,
    } as const
    const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    try {
      const pending = cache.resolve(sessionId, attachment)
      expect(cache.seed(sessionId, attachment, 'blob:preview-fail')).toBe(true)
      read.resolve({
        ok: false,
        error: new RemoteError('session/attachment-invalid', 'missing', { reason: 'missing' }),
      } as never)
      await expect(pending).rejects.toThrow('attachment-invalid: missing')
      await Promise.resolve()
      expect(cache.peek(sessionId, attachment)).toBeUndefined()
      expect(revoked).toHaveBeenCalledWith('blob:preview-fail')
    } finally {
      reference.release()
      await runtime.flush()
      revoked.mockRestore()
      await runtime.dispose()
    }
  })
})
