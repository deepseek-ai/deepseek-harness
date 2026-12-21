/**
 * Official QQ Markdown inline image uploader (`/v2/media-images`): magic-byte MIME & pixel dimension detection,
 * 3-step prepare → COS PUT → complete flow, SHA-1 caching, expiry buffer and 100-image quota recycling.
 */
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import {
  DEFAULT_MARKDOWN_IMAGE_TTL_SEC,
  detectImageDimensions,
  detectImageMime,
  isMediaImageQuotaError,
  MAX_MARKDOWN_IMAGE_BYTES,
  MEDIA_IMAGE_CACHE_EXPIRY_BUFFER_MS,
  MEDIA_IMAGE_CACHE_MAX_ENTRIES,
  MEDIA_IMAGE_RECENT_GUARD_MS,
  MEDIA_IMAGE_RECYCLE_BATCH_SIZE,
  MediaImageUploader,
  type QqApi,
  QqApiError,
  type QqMediaImageItem,
} from '@deepseek-ai/cordis-plugin-im-adapter-qq'

/** Minimal valid PNG header carrying exact IHDR pixel dimensions. */
function makePng(width: number, height: number, tag = 0): Uint8Array {
  const buf = new Uint8Array(25)
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  buf.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8)
  buf[16] = (width >>> 24) & 0xff
  buf[17] = (width >>> 16) & 0xff
  buf[18] = (width >>> 8) & 0xff
  buf[19] = width & 0xff
  buf[20] = (height >>> 24) & 0xff
  buf[21] = (height >>> 16) & 0xff
  buf[22] = (height >>> 8) & 0xff
  buf[23] = height & 0xff
  buf[24] = tag & 0xff
  return buf
}

/** Minimal valid GIF89a header carrying exact little-endian dimensions. */
function makeGif(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
    width & 0xff, (width >>> 8) & 0xff,
    height & 0xff, (height >>> 8) & 0xff,
  ])
}

/** Minimal valid JPEG with APP0 + SOF0 segment carrying exact dimensions. */
function makeJpeg(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >>> 8) & 0xff, height & 0xff,
    (width >>> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ])
}

/** Minimal valid WebP VP8X header carrying exact dimensions. */
function makeWebpVp8x(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(30)
  buf.set([0x52, 0x49, 0x46, 0x46], 0)
  buf.set([0x57, 0x45, 0x42, 0x50], 8)
  buf.set([0x56, 0x50, 0x38, 0x58], 12)
  const w = width - 1
  const h = height - 1
  buf[24] = w & 0xff
  buf[25] = (w >>> 8) & 0xff
  buf[26] = (w >>> 16) & 0xff
  buf[27] = h & 0xff
  buf[28] = (h >>> 8) & 0xff
  buf[29] = (h >>> 16) & 0xff
  return buf
}

/** Minimal valid WebP lossy VP8 header. */
function makeWebpVp8(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(30)
  buf.set([0x52, 0x49, 0x46, 0x46], 0)
  buf.set([0x57, 0x45, 0x42, 0x50], 8)
  buf.set([0x56, 0x50, 0x38, 0x20], 12)
  buf.set([0x9d, 0x01, 0x2a], 23)
  buf[26] = width & 0xff
  buf[27] = (width >>> 8) & 0x3f
  buf[28] = height & 0xff
  buf[29] = (height >>> 8) & 0x3f
  return buf
}

/** Minimal valid WebP lossless VP8L header. */
function makeWebpVp8l(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(30)
  buf.set([0x52, 0x49, 0x46, 0x46], 0)
  buf.set([0x57, 0x45, 0x42, 0x50], 8)
  buf.set([0x56, 0x50, 0x38, 0x4c], 12)
  buf[20] = 0x2f
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)
  buf[21] = bits & 0xff
  buf[22] = (bits >>> 8) & 0xff
  buf[23] = (bits >>> 16) & 0xff
  buf[24] = (bits >>> 24) & 0xff
  return buf
}

describe('image metadata detection', () => {
  it('detects supported QQ Markdown image MIME types from magic bytes and rejects others', () => {
    expect(detectImageMime(makePng(16, 16))).toBe('image/png')
    expect(detectImageMime(makeJpeg(16, 16))).toBe('image/jpeg')
    expect(detectImageMime(makeGif(16, 16))).toBe('image/gif')
    expect(detectImageMime(makeWebpVp8x(16, 16))).toBe('image/webp')
    // BMP, SVG/HTML and empty buffers are not accepted by `/v2/media-images`.
    expect(detectImageMime(new Uint8Array([0x42, 0x4d, 0x00, 0x00]))).toBeUndefined()
    expect(detectImageMime(new TextEncoder().encode('<svg/>'))).toBeUndefined()
    expect(detectImageMime(new Uint8Array())).toBeUndefined()
  })

  it('parses pixel dimensions from PNG, GIF, JPEG and WebP headers', () => {
    expect(detectImageDimensions(makePng(640, 480))).toEqual({ width: 640, height: 480 })
    expect(detectImageDimensions(makeGif(320, 240))).toEqual({ width: 320, height: 240 })
    expect(detectImageDimensions(makeJpeg(1280, 720))).toEqual({ width: 1280, height: 720 })
    expect(detectImageDimensions(makeWebpVp8x(800, 600))).toEqual({ width: 800, height: 600 })
    expect(detectImageDimensions(makeWebpVp8(512, 384))).toEqual({ width: 512, height: 384 })
    expect(detectImageDimensions(makeWebpVp8l(400, 300))).toEqual({ width: 400, height: 300 })
    expect(detectImageDimensions(new Uint8Array([1, 2, 3]))).toBeUndefined()
  })
})

describe('isMediaImageQuotaError', () => {
  it('recognizes material quota exhaustion and ignores generic HTTP 429 QPS throttling', () => {
    expect(isMediaImageQuotaError(new QqApiError('POST /v2/media-images/prepare answered 400', {
      status: 400,
      code: 10001,
      body: { code: 10001, message: '图片数量已达上限 100' },
    }))).toBe(true)
    expect(isMediaImageQuotaError(new QqApiError('quota exceeded', { status: 403, body: { error: 'quota exceeded' } }))).toBe(true)
    expect(isMediaImageQuotaError(new QqApiError('too many requests', {
      status: 429,
      body: { message: 'rate limit exceeded (QPS)' },
    }))).toBe(false)
    expect(isMediaImageQuotaError(new Error('quota exceeded'))).toBe(false)
  })
})

describe('MediaImageUploader', () => {
  type MediaImageApi = Pick<
    QqApi,
    'prepareMediaImage' | 'putMediaImage' | 'completeMediaImage' | 'listMediaImages' | 'deleteMediaImage'
  >

  function createStubApi(overrides: Partial<MediaImageApi> = {}): MediaImageApi {
    let seq = 0
    return {
      prepareMediaImage: overrides.prepareMediaImage ?? vi.fn<QqApi['prepareMediaImage']>(async () => {
        seq++
        return { upload_id: `up-${seq}`, presigned_url: `https://cos.example.com/u/${seq}`, expires_in: 600 }
      }),
      putMediaImage: overrides.putMediaImage ?? vi.fn<QqApi['putMediaImage']>(async () => {}),
      completeMediaImage: overrides.completeMediaImage ?? vi.fn<QqApi['completeMediaImage']>(async ({ upload_id }) => ({
        image_id: `img-${upload_id}`,
        url: `qqbot-media://image/v1/${upload_id}`,
        ttl: 3600,
      })),
      listMediaImages: overrides.listMediaImages ?? vi.fn<QqApi['listMediaImages']>(async () => ({ total: 0, images: [] as QqMediaImageItem[] })),
      deleteMediaImage: overrides.deleteMediaImage ?? vi.fn<QqApi['deleteMediaImage']>(async () => {}),
    }
  }

  it('uploads via prepare → PUT → complete, caches by SHA-1 and invalidates 60 s before TTL expiry', async () => {
    let now = 1_700_000_000_000
    const api = createStubApi()
    const uploader = new MediaImageUploader({ api, now: () => now })
    const png = makePng(640, 480)
    const sha1 = createHash('sha1').update(png).digest('hex')
    const md5 = createHash('md5').update(png).digest('hex')

    const first = await uploader.upload(png)
    expect(first).toEqual({
      imageId: 'img-up-1',
      url: 'qqbot-media://image/v1/up-1',
      ttl: 3600,
      expiresAt: now + 3_600_000,
      contentType: 'image/png',
      fileName: `img_${sha1.slice(0, 12)}.png`,
      width: 640,
      height: 480,
      cached: false,
    })
    expect(api.prepareMediaImage).toHaveBeenCalledWith({
      file_name: `img_${sha1.slice(0, 12)}.png`,
      file_size: png.byteLength,
      content_type: 'image/png',
      md5,
      sha1,
    }, undefined)
    expect(api.putMediaImage).toHaveBeenCalledWith('https://cos.example.com/u/1', png, 'image/png', undefined)
    expect(api.completeMediaImage).toHaveBeenCalledWith({ upload_id: 'up-1', md5 }, undefined)

    // Identical bytes hit the SHA-1 cache without calling the API again.
    now += 1_000
    const second = await uploader.upload(png)
    expect(second.cached).toBe(true)
    expect(second.url).toBe('qqbot-media://image/v1/up-1')
    expect(second.width).toBe(640)
    expect(api.prepareMediaImage).toHaveBeenCalledTimes(1)

    // Within 60 s of TTL expiry, the cached entry is invalidated and re-uploaded.
    now = first.expiresAt - MEDIA_IMAGE_CACHE_EXPIRY_BUFFER_MS
    const third = await uploader.upload(png)
    expect(third.cached).toBe(false)
    expect(third.url).toBe('qqbot-media://image/v1/up-2')
    expect(api.prepareMediaImage).toHaveBeenCalledTimes(2)
  })

  it('defaults ttl to 90 days when complete omits ttl and bounds the LRU cache at 100 entries', async () => {
    const now = 1_700_000_000_000
    const api = createStubApi({
      completeMediaImage: vi.fn<QqApi['completeMediaImage']>(async ({ upload_id }) => ({
        url: `qqbot-media://image/v1/${upload_id}`,
      })),
    })
    const uploader = new MediaImageUploader({ api, now: () => now })
    for (let i = 0; i < MEDIA_IMAGE_CACHE_MAX_ENTRIES + 5; i++) {
      const result = await uploader.upload(makePng(10 + i, 20, i))
      if (i === 0) expect(result.ttl).toBe(DEFAULT_MARKDOWN_IMAGE_TTL_SEC)
    }
    expect(uploader.cacheSize).toBe(MEDIA_IMAGE_CACHE_MAX_ENTRIES)
  })

  it('recycles up to 15 oldest non-recent images on quota error, notifies onEvict and retries once', async () => {
    let now = 1_700_000_000_000
    const evicted: string[] = []
    const deleted: string[] = []
    let prepareAttempts = 0

    // Seed 18 old images + 2 images uploaded within the 10 s guard window.
    const remoteImages: QqMediaImageItem[] = [
      { image_id: 'recent-remote', create_time: now - MEDIA_IMAGE_RECENT_GUARD_MS + 1_000 },
      { image_id: 'img-up-1', create_time: now - 100_000 }, // locally marked recent below
      ...Array.from({ length: 18 }, (_, i) => ({
        image_id: `old-${i}`,
        create_time: now - (200_000 - i * 1_000),
      })),
    ]

    const api = createStubApi({
      prepareMediaImage: vi.fn<QqApi['prepareMediaImage']>(async () => {
        prepareAttempts++
        if (prepareAttempts === 2) {
          throw new QqApiError('POST /v2/media-images/prepare answered 400 (code 10001: 图片数量已达上限)', {
            status: 400,
            code: 10001,
            body: { code: 10001, message: '图片数量已达上限' },
          })
        }
        return { upload_id: `up-${prepareAttempts}`, presigned_url: `https://cos.example.com/${prepareAttempts}` }
      }),
      listMediaImages: vi.fn<QqApi['listMediaImages']>(async () => ({ total: remoteImages.length, images: remoteImages })),
      deleteMediaImage: vi.fn<QqApi['deleteMediaImage']>(async (imageId) => {
        deleted.push(imageId)
      }),
    })

    const warn = vi.fn()
    const uploader = new MediaImageUploader({
      api,
      logger: { warn },
      now: () => now,
      onEvict: id => evicted.push(id),
    })

    // First upload succeeds and is guarded for 10 s against recycling (`img-up-1`).
    const first = await uploader.upload(makePng(100, 100, 1))
    expect(first.imageId).toBe('img-up-1')

    // Second upload hits quota on prepare, recycles the 15 oldest non-recent images and succeeds on retry.
    now += 1_000
    const second = await uploader.upload(makePng(200, 200, 2))
    expect(second.url).toBe('qqbot-media://image/v1/up-3')
    expect(deleted).toHaveLength(MEDIA_IMAGE_RECYCLE_BATCH_SIZE)
    expect(deleted).toEqual(Array.from({ length: 15 }, (_, i) => `old-${i}`))
    expect(deleted).not.toContain('recent-remote')
    expect(deleted).not.toContain('img-up-1')
    expect(evicted).toEqual(deleted)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('rejects empty, oversized and unsupported image payloads before making any API request', async () => {
    const api = createStubApi()
    const uploader = new MediaImageUploader({ api })

    await expect(uploader.upload(new Uint8Array())).rejects.toMatchObject({ kind: 'invalid', published: 'no' })
    const tooBig = new Uint8Array(MAX_MARKDOWN_IMAGE_BYTES + 1)
    tooBig.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
    await expect(uploader.upload(tooBig)).rejects.toBeInstanceOf(PlatformError)
    await expect(uploader.upload(new Uint8Array([0x42, 0x4d, 0x00, 0x00]), { mimeHint: 'image/bmp' }))
      .rejects.toMatchObject({ kind: 'invalid', published: 'no' })
    expect(api.prepareMediaImage).not.toHaveBeenCalled()
  })
})
