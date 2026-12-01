/**
 * The upload stage: every media resource of a draft is fetched through `PrepareContext.fetch` and uploaded once
 * (`messages.uploadMedia`); the resolved key is the media's Bot API compatible `file_id`.
 *
 * A `file_id` belongs to the account, not to a chat, so one upload serves every chat (`resourceScope` is the
 * account) and the core cache returns it for every later message with the same source. The file name comes from the
 * element (`name`), the fetch (`content-disposition`) or the source path, in that order.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-telegram/prepare
 */

import { PlatformError, type PrepareContext, type ResolvedResource, type ResourceRef } from '@deepseek-ai/cordis-plugin-im-core'
import type { InputMediaLike } from '@mtcute/core'
import type { TelegramBot } from './bot.ts'
import type { TgMediaType } from './modes/shared.ts'

/** Telegram media type of a resource kind. */
const TYPE_OF: Record<ResourceRef['kind'], TgMediaType> = { image: 'photo', video: 'video', audio: 'audio', file: 'document' }

/** What an upload resolved, beyond the key (`ResolvedResource.extra`). */
export interface TelegramUploadExtra {
  type: TgMediaType
}

/** The last path segment of a source, when it looks like a file name. */
function nameFromSource(src: string): string | undefined {
  if (/^(data|base64):/i.test(src)) return undefined
  const path = src.split(/[?#]/, 1)[0]!
  const name = decodeURIComponent(path.slice(path.lastIndexOf('/') + 1))
  return /\.\w{1,8}$/.test(name) ? name : undefined
}

/**
 * Upload one resource and return its `file_id`.
 *
 * @param bot - the adapter.
 * @param ref - the resource.
 * @param ctx - prepare context (fetch, cancellation).
 * @returns the `file_id` as `key`.
 */
export async function uploadResource(bot: TelegramBot, ref: ResourceRef, ctx: PrepareContext): Promise<ResolvedResource> {
  const fetched = await ctx.fetch(ref.src, ctx.signal)
  if (!fetched.data.byteLength) {
    throw new PlatformError('invalid', `telegram: ${ref.kind} ${ref.src} is empty`, { published: 'no' })
  }
  const type = TYPE_OF[ref.kind]
  const fileName = ref.meta.name ?? fetched.name ?? nameFromSource(ref.src)
  const fileMime = ref.meta.mime ?? fetched.mime
  const media = {
    type,
    file: fetched.data,
    fileSize: fetched.data.byteLength,
    ...fileName ? { fileName } : {},
    ...fileMime ? { fileMime } : {},
    ...ref.kind !== 'image' && ref.meta.duration !== undefined ? { duration: ref.meta.duration } : {},
    ...ref.kind === 'video' && ref.meta.width !== undefined ? { width: ref.meta.width } : {},
    ...ref.kind === 'video' && ref.meta.height !== undefined ? { height: ref.meta.height } : {},
  } as InputMediaLike
  const uploaded = await bot.client.uploadMedia(media)
  const extra: TelegramUploadExtra = { type }
  return { key: uploaded.fileId, extra }
}
