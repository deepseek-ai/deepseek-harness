/**
 * Official QQ Markdown image material uploader (`/v2/media-images`).
 *
 * QQ clients cannot render chat-scoped `/v2/{groups|users}/{id}/files` `file_info` keys inside `msg_type: 2` Markdown
 * (`![alt #Wpx #Hpx](qqbot-media://...)`). Inline Markdown images use Tencent's 3-step material API:
 *
 * 1. `POST /v2/media-images/prepare` → `{ upload_id, presigned_url, expires_in }`
 * 2. `PUT <presigned_url>` (raw binary bytes, matching `Content-Type`, unsigned presigned COS URL)
 * 3. `POST /v2/media-images/complete` → `{ image_id, url: "qqbot-media://image/v1/...", ttl }`
 *
 * The resulting URI is bot-scoped (not chat-scoped) and counts toward Tencent's 100-image per-bot material quota.
 * {@link MediaImageUploader} deduplicates uploads by SHA-1 (LRU capped at 100 entries, invalidated 60 s before TTL
 * expiry), detects real MIME types and pixel dimensions from magic bytes, and automatically recycles up to the 15
 * oldest materials when the 100-image quota is hit (skipping images uploaded within the last 10 s to avoid races with
 * concurrent sends) before retrying once.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-qq/media-images
 */

import { createHash } from 'node:crypto'
import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type { QqApi, QqMediaImageCompleteResponse, QqMediaImageItem, QqMediaImagePrepareResponse } from './api.ts'
import { QqApiError } from './errors.ts'

/** Bot-scoped `resourceScope` returned by `QQBot` for inline Markdown images. */
export const MEDIA_IMAGES_SCOPE = 'media-images'

/** Maximum size accepted by QQ Markdown image uploads (10 MiB). */
export const MAX_MARKDOWN_IMAGE_BYTES = 10 * 1024 * 1024

/** Fallback material lifetime when `/v2/media-images/complete` omits `ttl` (90 days). */
export const DEFAULT_MARKDOWN_IMAGE_TTL_SEC = 7_776_000

/** Safety margin subtracted before a cached material URI expires (60 s). */
export const MEDIA_IMAGE_CACHE_EXPIRY_BUFFER_MS = 60_000

/** Maximum entries held in the per-bot SHA-1 cache (matches Tencent's 100-image cap). */
export const MEDIA_IMAGE_CACHE_MAX_ENTRIES = 100

/** Grace period during which newly uploaded materials are never recycled (10 s). */
export const MEDIA_IMAGE_RECENT_GUARD_MS = 10_000

/** Maximum oldest materials deleted per quota-recycling pass. */
export const MEDIA_IMAGE_RECYCLE_BATCH_SIZE = 15

/** Image MIME types accepted by `/v2/media-images`. */
export type SupportedMarkdownImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'

/** Pixel width and height parsed from image header bytes. */
export interface ImageDimensions {
  width: number
  height: number
}

/** Minimal logger surface used by {@link MediaImageUploader}. */
export interface MediaImageLogger {
  warn(message: string, ...args: unknown[]): void
}

/** Options of {@link MediaImageUploader}. */
export interface MediaImageUploaderOptions {
  /** REST client owning the `/v2/media-images` and presigned `PUT` requests. */
  api: Pick<QqApi, 'prepareMediaImage' | 'putMediaImage' | 'completeMediaImage' | 'listMediaImages' | 'deleteMediaImage'>
  /** Optional logger for quota-recycling warnings. */
  logger?: MediaImageLogger
  /** Injectable clock for cache expiry and recent-upload guards. */
  now?: () => number
  /** Notified whenever a material `imageId` is deleted or evicted, so outer caches can drop stale references. */
  onEvict?: (imageId: string) => void
}

/** Options of one {@link MediaImageUploader.upload} call. */
export interface MarkdownImageUploadOptions {
  /** Optional MIME hint used only for diagnostics when magic-byte sniffing rejects the payload. */
  mimeHint?: string | undefined
  /** Caller cancellation signal. */
  signal?: AbortSignal | undefined
}

/** Result of uploading (or hitting the SHA-1 cache for) one inline Markdown image. */
export interface MarkdownImageUploadResult {
  imageId: string
  /** `qqbot-media://image/v1/...` URI rendered inside `msg_type: 2` Markdown. */
  url: string
  /** Remaining lifetime in seconds. */
  ttl: number
  /** Absolute expiry epoch in milliseconds. */
  expiresAt: number
  previewUrl?: string
  contentType: SupportedMarkdownImageMime
  fileName: string
  width?: number
  height?: number
  /** `true` when served from the in-memory SHA-1 cache without uploading. */
  cached: boolean
}

const MIME_TO_EXT: Readonly<Record<SupportedMarkdownImageMime, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
}

interface CachedMarkdownImage {
  imageId: string
  url: string
  expiresAt: number
  previewUrl?: string
  fileName: string
  contentType: SupportedMarkdownImageMime
}

/**
 * Strictly detect one of the four QQ Markdown image MIME types (`image/png`, `image/jpeg`, `image/gif`, `image/webp`)
 * from magic bytes, rejecting unsupported payloads such as BMP, SVG or HTML.
 *
 * @param bytes - raw image bytes.
 * @returns the detected MIME type, or `undefined` when unrecognized or unsupported.
 */
export function detectImageMime(bytes: Uint8Array): SupportedMarkdownImageMime | undefined {
  if (bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (bytes.length >= 6
    && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    return 'image/gif'
  }
  if (bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp'
  }
  return undefined
}

function readU16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! << 8) | bytes[offset + 1]!
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8)
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0
}

/**
 * Parse pixel dimensions from PNG, GIF, JPEG or WebP header bytes.
 *
 * @param bytes - raw image bytes.
 * @returns pixel `{ width, height }`, or `undefined` when the header cannot be parsed.
 */
export function detectImageDimensions(bytes: Uint8Array): ImageDimensions | undefined {
  // PNG: 8-byte signature + IHDR chunk (width @ 16..19, height @ 20..23).
  if (bytes.length >= 24
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52) {
    const width = readU32BE(bytes, 16)
    const height = readU32BE(bytes, 20)
    if (width > 0 && height > 0) return { width, height }
  }

  // GIF: width @ 6..7 LE, height @ 8..9 LE.
  if (bytes.length >= 10
    && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    const width = readU16LE(bytes, 6)
    const height = readU16LE(bytes, 8)
    if (width > 0 && height > 0) return { width, height }
  }

  // JPEG: scan SOF markers (0xC0..0xC3, 0xC5..0xC7, 0xC9..0xCB, 0xCD..0xCF).
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 4 <= bytes.length) {
      if (bytes[offset] !== 0xff) break
      while (offset < bytes.length && bytes[offset] === 0xff) offset++
      if (offset >= bytes.length) break
      const marker = bytes[offset++]!
      if (marker === 0xd9 || marker === 0xda) break
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue
      if (offset + 2 > bytes.length) break
      const segmentLength = readU16BE(bytes, offset)
      if (segmentLength < 2 || offset + segmentLength > bytes.length) break
      const isSof = (marker >= 0xc0 && marker <= 0xc3)
        || (marker >= 0xc5 && marker <= 0xc7)
        || (marker >= 0xc9 && marker <= 0xcb)
        || (marker >= 0xcd && marker <= 0xcf)
      if (isSof && segmentLength >= 7) {
        const height = readU16BE(bytes, offset + 3)
        const width = readU16BE(bytes, offset + 5)
        if (width > 0 && height > 0) return { width, height }
      }
      offset += segmentLength
    }
  }

  // WebP: RIFF....WEBP followed by VP8X / VP8 / VP8L chunk.
  if (bytes.length >= 30
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!)
    if (chunk === 'VP8X') {
      const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16))
      const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16))
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = readU16LE(bytes, 26) & 0x3fff
      const height = readU16LE(bytes, 28) & 0x3fff
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === 'VP8L' && bytes[20] === 0x2f) {
      const bits = bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24)
      const width = (bits & 0x3fff) + 1
      const height = ((bits >> 14) & 0x3fff) + 1
      if (width > 0 && height > 0) return { width, height }
    }
  }

  return undefined
}

function extractBodyText(body: unknown): string {
  if (body === undefined || body === null) return ''
  if (typeof body === 'string') return body
  if (typeof body === 'object') {
    const obj = body as Record<string, unknown>
    const parts: string[] = []
    for (const key of ['message', 'msg', 'err_msg', 'error', 'detail']) {
      if (typeof obj[key] === 'string' && obj[key]) parts.push(obj[key])
    }
    if (parts.length) return parts.join(' ')
    try {
      return JSON.stringify(body)
    } catch (stringifyError) {
      // Unserializable error bodies contribute no extra text to quota pattern matching.
      void stringifyError
      return ''
    }
  }
  return String(body)
}

/**
 * Determine whether a `prepare` or `complete` failure indicates Tencent's 100-image per-bot material quota was
 * reached, making the upload eligible for oldest-image recycling and one retry.
 *
 * @param error - error raised by `prepareMediaImage` or `completeMediaImage`.
 * @returns `true` when the failure matches material quota exhaustion (and not generic QPS throttling).
 */
export function isMediaImageQuotaError(error: unknown): boolean {
  if (!QqApiError.is(error)) return false
  const status = error.status ?? 0
  const isHttpError = status >= 400 && status < 600
  if (!isHttpError && (error.code === undefined || error.code === 0)) return false
  const combined = `${error.message} ${extractBodyText(error.body)}`
  if (status === 429 && /rate\s*limit|qps|too\s+many\s+requests/i.test(combined) && !/上限|quota|100|image/i.test(combined)) {
    return false
  }
  return /上限|超限|已满|数量限制|limit|quota|exceed|100|max/i.test(combined)
}

function parseTimestampMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? value * 1000 : value
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return undefined
    if (/^\d+$/.test(trimmed)) {
      const numeric = Number(trimmed)
      if (Number.isFinite(numeric) && numeric > 0) return numeric < 1e12 ? numeric * 1000 : numeric
    }
    const parsed = Date.parse(trimmed)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return undefined
}

function recordCreatedAtMs(item: QqMediaImageItem): number | undefined {
  return parseTimestampMs(item.create_time)
    ?? parseTimestampMs(item.created_at)
    ?? parseTimestampMs(item.upload_time)
    ?? parseTimestampMs(item.update_time)
}

function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) {
    void promise.catch((lateError: unknown) => void lateError)
    return Promise.reject(signal.reason ?? new DOMException('The operation was aborted', 'AbortError'))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('The operation was aborted', 'AbortError'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

/**
 * Per-bot uploader for QQ Markdown inline image materials (`/v2/media-images`), combining 3-step COS upload,
 * SHA-1 deduplication and automatic 100-image quota recycling.
 */
export class MediaImageUploader {
  private readonly cache = new Map<string, CachedMarkdownImage>()
  private readonly recentUploads = new Map<string, number>()
  private readonly inflight = new Map<string, Promise<MarkdownImageUploadResult>>()
  private recycleInFlight: Promise<number> | undefined
  private readonly now: () => number

  constructor(private readonly options: MediaImageUploaderOptions) {
    this.now = options.now ?? Date.now
  }

  /** Number of entries currently held in the per-bot SHA-1 cache. */
  get cacheSize(): number {
    return this.cache.size
  }

  /** Drop every cached material entry and recent-upload guard timestamp. */
  clearCache(): void {
    const ids = new Set<string>()
    for (const entry of this.cache.values()) ids.add(entry.imageId)
    this.cache.clear()
    this.recentUploads.clear()
    for (const id of ids) this.options.onEvict?.(id)
  }

  /**
   * Evict a deleted or invalidated material id from the SHA-1 cache and notify {@link MediaImageUploaderOptions.onEvict}.
   *
   * @param imageId - material id to evict.
   */
  evictByImageId(imageId: string): void {
    if (!imageId) return
    this.recentUploads.delete(imageId)
    for (const [sha1, entry] of this.cache) {
      if (entry.imageId === imageId) this.cache.delete(sha1)
    }
    this.options.onEvict?.(imageId)
  }

  private getCached(sha1: string): CachedMarkdownImage | undefined {
    const entry = this.cache.get(sha1)
    if (!entry) return undefined
    if (entry.expiresAt - MEDIA_IMAGE_CACHE_EXPIRY_BUFFER_MS <= this.now()) {
      this.cache.delete(sha1)
      return undefined
    }
    this.cache.delete(sha1)
    this.cache.set(sha1, entry)
    return entry
  }

  private setCached(sha1: string, entry: CachedMarkdownImage): void {
    this.cache.delete(sha1)
    this.cache.set(sha1, entry)
    while (this.cache.size > MEDIA_IMAGE_CACHE_MAX_ENTRIES) {
      const oldest = this.cache.keys().next()
      if (oldest.done) break
      this.cache.delete(oldest.value)
    }
  }

  private markRecentlyUploaded(imageId: string): void {
    const now = this.now()
    this.recentUploads.set(imageId, now)
    for (const [id, timestamp] of this.recentUploads) {
      if (now - timestamp > MEDIA_IMAGE_RECENT_GUARD_MS * 2) {
        this.recentUploads.delete(id)
      }
    }
  }

  private isRecentlyUploaded(imageId: string, item?: QqMediaImageItem): boolean {
    const now = this.now()
    const localTimestamp = this.recentUploads.get(imageId)
    if (localTimestamp !== undefined && now - localTimestamp < MEDIA_IMAGE_RECENT_GUARD_MS) {
      return true
    }
    if (item) {
      const remoteTimestamp = recordCreatedAtMs(item)
      if (remoteTimestamp !== undefined && remoteTimestamp <= now + 60_000 && now - remoteTimestamp < MEDIA_IMAGE_RECENT_GUARD_MS) {
        return true
      }
    }
    return false
  }

  /**
   * Free quota under QQ's 100-image per-bot material cap by deleting up to the 15 oldest materials,
   * skipping images uploaded within the last 10 seconds to avoid concurrent-send races. Single-flight per bot.
   *
   * @param signal - caller cancellation.
   * @returns number of materials deleted.
   */
  async recycleOldestImages(signal?: AbortSignal): Promise<number> {
    if (this.recycleInFlight) {
      return await raceWithSignal(this.recycleInFlight, signal)
    }
    const task = this.runRecyclePass(signal).finally(() => {
      this.recycleInFlight = undefined
    })
    this.recycleInFlight = task
    return await task
  }

  private async runRecyclePass(signal?: AbortSignal): Promise<number> {
    const listed = await this.options.api.listMediaImages(signal)
    const candidates = listed.images
      .filter(item => !this.isRecentlyUploaded(item.image_id, item))
      .map((item, index) => ({ item, index, timestamp: recordCreatedAtMs(item) }))

    candidates.sort((a, b) => {
      if (a.timestamp !== undefined && b.timestamp !== undefined) return a.timestamp - b.timestamp
      if (a.timestamp !== undefined) return -1
      if (b.timestamp !== undefined) return 1
      return a.index - b.index
    })

    const targets = candidates.slice(0, MEDIA_IMAGE_RECYCLE_BATCH_SIZE)
    let deleted = 0
    for (const { item } of targets) {
      if (signal?.aborted) break
      try {
        await this.options.api.deleteMediaImage(item.image_id, signal)
        this.evictByImageId(item.image_id)
        deleted++
      } catch (error) {
        if (QqApiError.is(error) && error.status === 404) {
          this.evictByImageId(item.image_id)
          continue
        }
        this.options.logger?.warn(
          'qq: failed to recycle media image %s: %s',
          item.image_id,
          error instanceof Error ? error.message : String(error),
        )
      }
    }
    return deleted
  }

  private async recycleAndRetry(
    params: {
      bytes: Uint8Array
      contentType: SupportedMarkdownImageMime
      fileName: string
      md5: string
      sha1: string
      width?: number
      height?: number
      signal?: AbortSignal
    },
    error: unknown,
  ): Promise<MarkdownImageUploadResult> {
    this.options.logger?.warn(
      'qq: /v2/media-images quota reached (%s); recycling oldest images and retrying once',
      error instanceof Error ? error.message : String(error),
    )
    const deleted = await this.recycleOldestImages(params.signal)
    if (deleted <= 0) throw error
    return await this.executeThreeStepUpload(params, false)
  }

  private async executeThreeStepUpload(
    params: {
      bytes: Uint8Array
      contentType: SupportedMarkdownImageMime
      fileName: string
      md5: string
      sha1: string
      width?: number
      height?: number
      signal?: AbortSignal
    },
    allowRecycle: boolean,
  ): Promise<MarkdownImageUploadResult> {
    const { bytes, contentType, fileName, md5, sha1, width, height, signal } = params
    let prepared: QqMediaImagePrepareResponse
    try {
      prepared = await this.options.api.prepareMediaImage({
        file_name: fileName,
        file_size: bytes.byteLength,
        content_type: contentType,
        md5,
        sha1,
      }, signal)
    } catch (error) {
      if (allowRecycle && isMediaImageQuotaError(error)) return await this.recycleAndRetry(params, error)
      throw error
    }

    await this.options.api.putMediaImage(prepared.presigned_url, bytes, contentType, signal)

    let completed: QqMediaImageCompleteResponse
    try {
      completed = await this.options.api.completeMediaImage({
        upload_id: prepared.upload_id,
        md5,
      }, signal)
    } catch (error) {
      if (allowRecycle && isMediaImageQuotaError(error)) return await this.recycleAndRetry(params, error)
      throw error
    }

    const imageId = typeof completed.image_id === 'string' && completed.image_id ? completed.image_id : prepared.upload_id
    const ttl = typeof completed.ttl === 'number' && Number.isFinite(completed.ttl) && completed.ttl > 0
      ? completed.ttl
      : DEFAULT_MARKDOWN_IMAGE_TTL_SEC
    const expiresAt = this.now() + ttl * 1000
    const previewUrl = typeof completed.preview_url === 'string' && completed.preview_url
      ? completed.preview_url
      : undefined

    return {
      imageId,
      url: completed.url,
      ttl,
      expiresAt,
      ...previewUrl === undefined ? {} : { previewUrl },
      contentType,
      fileName,
      ...width === undefined ? {} : { width },
      ...height === undefined ? {} : { height },
      cached: false,
    }
  }

  /**
   * Upload image bytes via `/v2/media-images`, reusing cached SHA-1 entries and recycling up to 15 oldest materials
   * once when the 100-image quota is exceeded.
   *
   * @param bytes - raw PNG, JPEG, GIF or WebP image bytes.
   * @param options - optional MIME diagnostic hint and cancellation signal.
   * @returns uploaded `qqbot-media://...` URI, lifetime, detected dimensions and cache hit flag.
   */
  async upload(
    bytes: Uint8Array,
    options: MarkdownImageUploadOptions = {},
  ): Promise<MarkdownImageUploadResult> {
    if (bytes.byteLength === 0) {
      throw new PlatformError('invalid', 'qq: cannot upload empty image buffer to /v2/media-images', { published: 'no' })
    }
    if (bytes.byteLength > MAX_MARKDOWN_IMAGE_BYTES) {
      throw new PlatformError('limit', `qq: image size ${bytes.byteLength} exceeds 10 MiB /v2/media-images limit`, {
        published: 'no',
      })
    }

    const contentType = detectImageMime(bytes)
    if (!contentType) {
      throw new PlatformError(
        'invalid',
        `qq: unsupported image format for /v2/media-images (hint=${options.mimeHint ?? 'unknown'})`,
        { published: 'no' },
      )
    }

    const dimensions = detectImageDimensions(bytes)
    const sha1 = createHash('sha1').update(bytes).digest('hex')

    const cached = this.getCached(sha1)
    if (cached) {
      const remainingTtl = Math.max(0, Math.floor((cached.expiresAt - this.now()) / 1000))
      return {
        imageId: cached.imageId,
        url: cached.url,
        ttl: remainingTtl,
        expiresAt: cached.expiresAt,
        ...cached.previewUrl === undefined ? {} : { previewUrl: cached.previewUrl },
        contentType: cached.contentType,
        fileName: cached.fileName,
        ...dimensions === undefined ? {} : { width: dimensions.width, height: dimensions.height },
        cached: true,
      }
    }

    const existing = this.inflight.get(sha1)
    if (existing) {
      const result = await raceWithSignal(existing, options.signal)
      return {
        ...result,
        ...dimensions === undefined ? {} : { width: dimensions.width, height: dimensions.height },
      }
    }

    const md5 = createHash('md5').update(bytes).digest('hex')
    const fileName = `img_${sha1.slice(0, 12)}.${MIME_TO_EXT[contentType]}`

    const pending = (async (): Promise<MarkdownImageUploadResult> => {
      const result = await this.executeThreeStepUpload({
        bytes,
        contentType,
        fileName,
        md5,
        sha1,
        ...dimensions === undefined ? {} : { width: dimensions.width, height: dimensions.height },
        ...options.signal === undefined ? {} : { signal: options.signal },
      }, true)

      this.setCached(sha1, {
        imageId: result.imageId,
        url: result.url,
        expiresAt: result.expiresAt,
        ...result.previewUrl === undefined ? {} : { previewUrl: result.previewUrl },
        fileName: result.fileName,
        contentType: result.contentType,
      })
      this.markRecentlyUploaded(result.imageId)
      return result
    })().finally(() => {
      this.inflight.delete(sha1)
    })

    this.inflight.set(sha1, pending)
    return await raceWithSignal(pending, options.signal)
  }
}
