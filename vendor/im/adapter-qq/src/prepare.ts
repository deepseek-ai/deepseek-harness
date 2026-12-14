/**
 * The upload stage of the QQ official bot: `/v2/media-images` for inline Markdown images and
 * `POST /v2/{groups|users}/{id}/files` for standalone media messages.
 *
 * Every `img`/`audio`/`video`/`file` of the element tree reaches this stage as a `ResourceRef`, and `prepare()` calls
 * {@link uploadResource} once per distinct `(scope, kind, src, meta)`:
 *
 * - An inline Markdown image (`ref.kind === 'image' && ref.meta.inline === true`) is uploaded through Tencent's 3-step
 *   `/v2/media-images` material API (or passed through unchanged when `src` is already a `qqbot-media://` URI) under
 *   the bot-scoped `'media-images'` scope, returning `qqbot-media://image/v1/...` together with detected pixel
 *   dimensions. If `/v2/media-images` fails, this stage logs a warning and falls back to `/files` with
 *   `markdownImage: false`, `markdownFallbackFileInfo: true` and `cacheable: false` so `serialize`/`send` can deliver
 *   the image cleanly as a standalone `msg_type: 7` attachment without poisoning the bot-wide cache.
 * - For `/v2/{groups|users}/{id}/files`: a remote `http(s)` source goes up as `url` first (forwarding an explicit
 *   `file_name` for `file_type: 4`) and retries once with base64 `file_data` and `file_name` when the platform
 *   rejects an unwhitelisted host with `40054010`; any other source (`data:`, `base64:`, `satori:`, `file:`) is
 *   fetched through `PrepareContext.fetch` and sent as base64 `file_data` with `file_name` from
 *   {@link uploadFileName}.
 * - The `/files` answer is a chat-scoped `file_info` key, so non-inline resources keep `target.chat.id` as their
 *   scope.
 *
 * Two platform restrictions shape {@link uploadFileType}: `file_type: 3` is **voice, SILK only** and `file_type: 2` is
 * **MP4 only**. v1 does not transcode, so any other audio/video goes up as a plain file (`file_type: 4`) and
 * arrives as a file card; the resolved resource reports that in {@link QqUploadExtra.downgraded} for the send stage.
 * The `prepare` stage has no `RenderReport` of its own — `ResolvedResource.extra` is the only
 * channel it has to hand facts to `serialize`.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-qq/prepare
 */

import {
  PlatformError,
  type FetchedResource,
  type PrepareContext,
  type ResolvedResource,
  type ResourceKind,
  type ResourceRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import { type QqAddress, type QqFileRequest, parseChatId } from './api.ts'
import type { QQBot } from './bot.ts'
import { QqApiError } from './errors.ts'
import { MEDIA_IMAGE_CACHE_EXPIRY_BUFFER_MS, MEDIA_IMAGES_SCOPE } from './media-images.ts'

/** Platform code when QQ refuses an unwhitelisted remote URL in `/files`. */
const URL_NOT_ALLOWED_CODE = 40054010

/** `file_type` of the upload route: 1 image, 2 video (MP4), 3 voice (SILK), 4 file. */
export type QqFileType = QqFileRequest['file_type']

/** What {@link uploadResource} resolved, beyond the platform key (`ResolvedResource.extra`). */
export interface QqUploadExtra {
  /** `file_type` the upload was made with; a `msg_type: 7` message carries the resulting `file_info`. */
  fileType: QqFileType
  /** Element kind the resource was rendered from. */
  kind: ResourceKind
  /** The media was uploaded as a plain file because the platform cannot take this audio/video kind. */
  downgraded: boolean
  /** `true` when resolved for inline Markdown rendering (`/v2/media-images` or `qqbot-media://` passthrough); `false` on fallback. */
  markdownImage?: boolean
  /** `true` when an inline Markdown image fell back to chat-scoped `/files` and must be sent as standalone `msg_type: 7`. */
  markdownFallbackFileInfo?: boolean
  /** Material id returned by `/v2/media-images/complete`, used for cache eviction during quota recycling. */
  imageId?: string
  /** Pixel width detected from the image bytes during `/v2/media-images` upload. */
  width?: number
  /** Pixel height detected from the image bytes during `/v2/media-images` upload. */
  height?: number
}

/** The classification of one resource against the upload route . */
export interface QqUploadKind {
  fileType: QqFileType
  downgraded: boolean
}

/** Hosted MIME types the platform takes natively: SILK voice and MP4 video . */
const NATIVE_MIME: Readonly<Record<string, { audio: boolean; video: boolean }>> = {
  'audio/silk': { audio: true, video: false },
  'audio/x-silk': { audio: true, video: false },
  'application/silk': { audio: true, video: false },
  'video/mp4': { audio: false, video: true },
}

/** Fallback extension for a binary upload whose source carries no file name. */
const MIME_EXTENSION: Readonly<Record<string, string>> = Object.assign(
  Object.create(null) as Record<string, string>,
  {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/bmp': 'bmp',
    'video/mp4': 'mp4',
    'video/quicktime': 'mov',
    'video/webm': 'webm',
    'audio/silk': 'silk',
    'audio/x-silk': 'silk',
    'application/silk': 'silk',
    'audio/mpeg': 'mp3',
    'audio/ogg': 'ogg',
    'audio/wav': 'wav',
    'audio/mp4': 'm4a',
    'application/pdf': 'pdf',
    'application/zip': 'zip',
    'text/plain': 'txt',
    'application/json': 'json',
  },
)

/** Whether a candidate image name ends with a file extension (prose `alt` captions usually do not). */
const FILE_EXTENSION_RE = /^.+\.[a-z0-9]{1,8}$/i

/** Whether a src is fetched by the platform itself (`url`) instead of being uploaded as bytes (`file_data`). */
export function isRemoteSource(src: string) {
  return /^https?:\/\//i.test(src)
}

/**
 * Strip control characters and directory segments from a candidate file name.
 *
 * @param raw - untrusted or path-like name hint.
 * @returns a single clean file name, or `undefined` when nothing usable remains.
 */
function sanitizeFileName(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  let cleaned = ''
  for (const ch of raw) {
    const code = ch.charCodeAt(0)
    if (code >= 0x20 && code !== 0x7f) cleaned += ch
  }
  cleaned = cleaned.trim()
  if (!cleaned) return undefined
  const segment = cleaned.split(/[/\\]+/).filter(Boolean).pop()?.trim()
  if (!segment || segment === '.' || segment === '..') return undefined
  return segment
}

/**
 * Last decoded path segment of a `file:` / `http(s):` URL; `data:`, `base64:` and `satori:` carry no path name.
 *
 * @param src - resource source URI.
 * @returns the sanitized basename, or `undefined`.
 */
function pathBaseName(src: string): string | undefined {
  let url: URL
  try {
    url = new URL(src)
  } catch {
    return undefined
  }
  if (url.protocol !== 'file:' && url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  const normalized = url.pathname.replace(/\\/g, '/')
  const raw = normalized.slice(normalized.lastIndexOf('/') + 1)
  if (!raw) return undefined
  try {
    return sanitizeFileName(decodeURIComponent(raw))
  } catch {
    return sanitizeFileName(raw)
  }
}

/**
 * Resolve the `file_name` to send on `POST /v2/{groups|users}/{id}/files`.
 *
 * QQ requires `file_name` on binary (`file_data`) uploads and displays `file_type: 4` entries without it as "未命名".
 * Non-image elements prefer their explicit `name` attribute, then `Content-Disposition`, then a `file:`/`http(s):`
 * basename. Images carry `alt` captions in `meta.name`, so they prefer `Content-Disposition` and the URL basename
 * first and only use `meta.name` when it already looks like a file name with an extension.
 *
 * @param ref - resource being uploaded.
 * @param fetchedName - file name discovered by `PrepareContext.fetch` (`Content-Disposition`), if any.
 * @param hintMime - MIME type discovered by `PrepareContext.fetch`, if any.
 * @returns a non-empty file name suitable for QQ's upload endpoint.
 */
export function uploadFileName(ref: ResourceRef, fetchedName?: string, hintMime?: string): string {
  const mime = mimeOf(ref, hintMime)
  const metaName = sanitizeFileName(ref.meta.name)
  const headerName = sanitizeFileName(fetchedName)
  const urlName = pathBaseName(ref.src)
  if (ref.kind === 'image') {
    if (headerName && FILE_EXTENSION_RE.test(headerName)) return headerName
    if (urlName && FILE_EXTENSION_RE.test(urlName)) return urlName
    if (metaName && FILE_EXTENSION_RE.test(metaName)) return metaName
    return `image.${MIME_EXTENSION[mime] ?? 'png'}`
  }
  if (metaName) return metaName
  if (headerName) return headerName
  if (urlName) return urlName
  const ext = MIME_EXTENSION[mime]
  if (ext) return `${ref.kind}.${ext}`
  return ref.kind
}

/**
 * The MIME type of a resource, normalized: the `ResourceRef` hint first, then the hint a fetch discovered.
 *
 * @param ref - the resource being uploaded.
 * @param hint - MIME type reported by `PrepareContext.fetch`, if any.
 * @returns a lowercase `type/subtype`, or an empty string when nothing is known.
 */
function mimeOf(ref: ResourceRef, hint?: string) {
  const value = (ref.meta.mime ?? hint ?? '').toLowerCase()
  const semicolon = value.indexOf(';')
  return (semicolon < 0 ? value : value.slice(0, semicolon)).trim()
}

/**
 * The file extension of a resource, from its name hint or its source path.
 *
 * @param ref - the resource being uploaded.
 * @returns a lowercase extension without the dot, or an empty string.
 */
function extensionOf(ref: ResourceRef) {
  const candidate = ref.meta.name ?? ref.src
  const path = (candidate.split('?')[0] ?? candidate).split('#')[0] ?? candidate
  const dot = path.lastIndexOf('.')
  if (dot < 0 || dot === path.length - 1) return ''
  return path.slice(dot + 1).toLowerCase()
}

/**
 * Classify one resource into the `file_type` the upload route takes.
 *
 * `image` → 1. `video` → 2 when it is MP4, else 4. `audio` → 3 only when it is SILK, else 4. `file` → 4. A media
 * kind the platform cannot take natively is uploaded as a file and reported as {@link QqUploadKind.downgraded}, since
 * v1 does not transcode.
 *
 * @param ref - the resource being uploaded.
 * @param hint - MIME type reported by `PrepareContext.fetch` (a `data:`/base64 source may carry none of its own).
 * @returns the `file_type` and whether the media was downgraded to a plain file.
 */
export function uploadFileType(ref: ResourceRef, hint?: string): QqUploadKind {
  const mime = mimeOf(ref, hint)
  const native = NATIVE_MIME[mime]
  const extension = extensionOf(ref)
  switch (ref.kind) {
    case 'image':
      return { fileType: 1, downgraded: false }
    case 'video':
      return native?.video || extension === 'mp4'
        ? { fileType: 2, downgraded: false }
        : { fileType: 4, downgraded: true }
    case 'audio':
      return native?.audio || extension === 'silk'
        ? { fileType: 3, downgraded: false }
        : { fileType: 4, downgraded: true }
    default:
      return { fileType: 4, downgraded: false }
  }
}

/**
 * The chat an upload is scoped to; the scope is the self-describing chat id of (`group:<id>` / `user:<id>`).
 *
 * @param scope - `QQBot.resourceScope()` output.
 * @returns the parsed address.
 * @throws PlatformError `invalid` when the scope is not a group/C2C chat id, so the core reports a broken target
 * instead of retrying a request that can never succeed.
 */
function addressOf(scope: string): QqAddress {
  try {
    return parseChatId(scope)
  } catch (error) {
    throw new PlatformError('invalid', `qq: the resource scope must be a chat id — ${(error as Error).message}`, {
      published: 'no',
      cause: error,
    })
  }
}

function isAbort(error: unknown): boolean {
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) return true
  const cause = (error as { cause?: unknown } | undefined)?.cause
  return cause instanceof Error && (cause.name === 'AbortError' || cause.name === 'TimeoutError')
}

async function uploadViaFiles(
  bot: QQBot,
  ref: ResourceRef,
  scope: string,
  ctx: PrepareContext,
  prefetched?: FetchedResource,
): Promise<ResolvedResource> {
  const address = addressOf(scope)
  const remote = isRemoteSource(ref.src)
  // A byte source may carry the only MIME evidence there is (a `data:` URL decoded without a type, say).
  const fetched = remote ? prefetched : (prefetched ?? await ctx.fetch(ref.src, ctx.signal))
  const { fileType, downgraded } = uploadFileType(ref, fetched?.mime)
  const body: QqFileRequest = { file_type: fileType, srv_send_msg: false }
  if (!remote && fetched) {
    body.file_data = Buffer.from(fetched.data).toString('base64')
    body.file_name = uploadFileName(ref, fetched.name, fetched.mime)
  } else {
    body.url = ref.src
    if (fileType === 4) {
      const explicitName = sanitizeFileName(ref.meta.name)
      if (explicitName) body.file_name = explicitName
    }
  }

  let answer
  let finalFileType = fileType
  let finalDowngraded = downgraded
  try {
    answer = await bot.api.uploadFile(address, body, ctx.signal)
  } catch (error) {
    if (!remote || !QqApiError.is(error) || error.code !== URL_NOT_ALLOWED_CODE) throw error
    let bytes = fetched
    if (!bytes) {
      try {
        bytes = await ctx.fetch(ref.src, ctx.signal)
      } catch (fetchError) {
        if (ctx.signal.aborted || isAbort(fetchError)) throw fetchError
        throw error
      }
    }
    const retryKind = uploadFileType(ref, bytes.mime)
    finalFileType = retryKind.fileType
    finalDowngraded = retryKind.downgraded
    answer = await bot.api.uploadFile(address, {
      file_type: finalFileType,
      file_data: Buffer.from(bytes.data).toString('base64'),
      file_name: uploadFileName(ref, bytes.name, bytes.mime),
      srv_send_msg: false,
    }, ctx.signal)
  }

  const extra: QqUploadExtra = { fileType: finalFileType, kind: ref.kind, downgraded: finalDowngraded }
  const resolved: ResolvedResource = { key: answer.file_info, extra }
  // `ttl` is in seconds and is the only expiry the platform gives; without it the key lives as long as the chat.
  if (typeof answer.ttl === 'number' && answer.ttl > 0) resolved.expiresAt = Date.now() + answer.ttl * 1000
  return resolved
}

/**
 * Upload one resource: inline Markdown images go through `/v2/media-images` (with clean fallback to `/files`), and
 * standalone media resources go through `POST /v2/{groups|users}/{id}/files`.
 *
 * The core calls this only on a cache miss, bounds the concurrency and cancels sibling uploads through the one signal
 * of `ctx`, so this function only has to honour `ctx.signal` and report the TTL it was given.
 *
 * @param bot - the adapter (its REST client and Markdown image uploader).
 * @param ref - resource to upload (kind, source and the name/MIME/inline hints of the element).
 * @param scope - `'media-images'` for inline Markdown images, or chat scope (`group:<id>` / `user:<id>`).
 * @param ctx - prepare context: `fetch` for byte sources, `cache` (owned by the core), cancellation.
 * @returns the resolved platform key (`qqbot-media://...` or `file_info`), its expiry and {@link QqUploadExtra}.
 */
export async function uploadResource(
  bot: QQBot,
  ref: ResourceRef,
  scope: string,
  ctx: PrepareContext,
): Promise<ResolvedResource> {
  if (ctx.target.chat.type === 'thread') {
    throw new PlatformError('invalid', `${bot.id}: QQ official bot does not support thread chats`, { published: 'no' })
  }
  if (ref.kind === 'image' && ref.meta.inline === true) {
    if (/^qqbot-media:\/\//i.test(ref.src)) {
      const extra: QqUploadExtra = {
        fileType: 1,
        kind: 'image',
        downgraded: false,
        markdownImage: true,
      }
      return { key: ref.src, extra }
    }

    let fetched: FetchedResource | undefined
    try {
      fetched = await ctx.fetch(ref.src, ctx.signal)
      const mimeHint = ref.meta.mime ?? fetched.mime
      const uploaded = await bot.mediaImages.upload(fetched.data, {
        ...mimeHint === undefined ? {} : { mimeHint },
        signal: ctx.signal,
      })
      const extra: QqUploadExtra = {
        fileType: 1,
        kind: 'image',
        downgraded: false,
        markdownImage: true,
        imageId: uploaded.imageId,
        ...uploaded.width === undefined ? {} : { width: uploaded.width },
        ...uploaded.height === undefined ? {} : { height: uploaded.height },
      }
      const expiresAt = uploaded.ttl * 1000 > MEDIA_IMAGE_CACHE_EXPIRY_BUFFER_MS
        ? uploaded.expiresAt - MEDIA_IMAGE_CACHE_EXPIRY_BUFFER_MS
        : uploaded.expiresAt
      return { key: uploaded.url, expiresAt, extra }
    } catch (error) {
      if (ctx.signal.aborted || isAbort(error)) throw error
      bot.ctx.logger.warn(
        'qq: markdown image upload (/v2/media-images) failed, falling back to /files: %s',
        error instanceof Error ? error.message : String(error),
      )
      const fallbackScope = scope === MEDIA_IMAGES_SCOPE ? ctx.target.chat.id : scope
      const fallback = await uploadViaFiles(bot, ref, fallbackScope, ctx, fetched)
      const baseExtra = fallback.extra as QqUploadExtra | undefined
      const extra: QqUploadExtra = {
        fileType: baseExtra?.fileType ?? 1,
        kind: baseExtra?.kind ?? ref.kind,
        downgraded: baseExtra?.downgraded ?? false,
        markdownImage: false,
        markdownFallbackFileInfo: true,
      }
      // Chat-scoped `file_info` must not be cached under the bot-wide `'media-images'` key.
      return { ...fallback, cacheable: false, extra }
    }
  }

  return await uploadViaFiles(bot, ref, scope, ctx)
}
