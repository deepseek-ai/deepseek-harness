/**
 * Publication routes of the Telegram adapter: send, edit and delete one payload of either mode.
 *
 * - Text, media and album payloads go through `messages.sendMessage` / `sendMedia` / `sendMultiMedia`, a rich payload
 *   through `messages.sendMessage` with a rich message. A part's id is the platform message id; an album part keeps
 *   every message id of the album in `SentPart.raw.ids`, and its first id is the part id.
 * - `SendContext.quote` becomes the reply target, `Target.thread` the forum topic (`true` follows the referrer's).
 * - `SendOptions.idempotencyKey` derives the request's `random_id` per part, so a retried part is deduplicated by the
 *   platform (an album has no caller-chosen random id).
 * - Hashed callback keys are persisted before the request, so a click on a just-published button always resolves.
 * - An edit replaces the text (or caption), the media and the keyboard of each message of the part; an edit equal to
 *   what is published (`MESSAGE_NOT_MODIFIED`) succeeds. A part cannot change its kind in place.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-telegram/send
 */

import { createHash } from 'node:crypto'
import {
  type MessageHandle, PlatformError, type SendContext, type SentPart, type Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import { BotKeyboard, type InlineKeyboardMarkup, type InputMediaLike, Long, type Message, type tl } from '@mtcute/core'
import type { TelegramBot } from './bot.ts'
import { isNotModified } from './errors.ts'
import type { TgButton, TgButtonStyle, TgKeyboard, TgMedia, TgPayload } from './modes/shared.ts'

/** What a sent part records about itself (`SentPart.raw`). */
export interface TelegramPartRaw {
  /** Marked id of the chat. */
  chat: string
  /** Every platform message of the part, in order. */
  ids: number[]
}

/** Passive context of an inbound event (`Target.referrer`, `InboundMessage.referrer`). */
export interface TelegramReferrer {
  /** Marked id of the chat. */
  chat: string
  /** The message the event is about. */
  message: number
  /** Forum topic of that message. */
  thread?: number
  /** Callback query of a button click. */
  callbackQuery?: string
}

/**
 * The marked chat id of a target as the number mtcute takes.
 *
 * @param target - the target.
 * @returns the marked peer id.
 * @throws PlatformError `invalid` for a chat id that is not a marked Telegram id.
 */
export function peerOf(target: Pick<Target, 'chat'>): number {
  const id = Number(target.chat.id)
  if (!Number.isSafeInteger(id) || id === 0) {
    throw new PlatformError('invalid', `telegram: "${target.chat.id}" is not a Telegram chat id`, { published: 'no' })
  }
  return id
}

/**
 * The forum topic of a target.
 *
 * @param target - the target.
 * @returns the topic id, or `undefined` outside a topic.
 */
export function threadOf(target: Target): number | undefined {
  if (target.thread === true) return (target.referrer as TelegramReferrer | undefined)?.thread
  if (target.thread === undefined) return undefined
  const id = Number(target.thread)
  return Number.isSafeInteger(id) && id > 0 ? id : undefined
}

/** The `random_id` of one part, derived from the idempotency key. */
export function randomIdOf(key: string, index: number): Long {
  const digest = createHash('sha256').update(`${key}\u0000${index}`).digest()
  return Long.fromBytesLE([...digest.subarray(0, 8)])
}

function keyboardStyle(style: TgButtonStyle | undefined) {
  switch (style) {
    case 'primary':
      return { style: { bgPrimary: true } }
    case 'danger':
      return { style: { bgDanger: true } }
    case 'success':
      return { style: { bgSuccess: true } }
    default:
      // `link` exists only in rich messages; a keyboard button keeps the default look.
      return {}
  }
}

function keyboardButton(button: TgButton) {
  switch (button.type) {
    case 'callback':
      return BotKeyboard.callback(button.text, button.data, keyboardStyle(button.style))
    case 'url':
      return BotKeyboard.url(button.text, button.url, keyboardStyle(button.style))
    case 'disabled':
      return BotKeyboard.disabled(button.text, keyboardStyle(button.style))
  }
}

/**
 * The mtcute inline keyboard of a payload keyboard.
 *
 * @param keyboard - the keyboard, if any.
 * @returns the reply markup, or `undefined`.
 */
export function replyMarkupOf(keyboard: TgKeyboard | undefined): InlineKeyboardMarkup | undefined {
  if (!keyboard?.rows.length) return undefined
  return BotKeyboard.inline(keyboard.rows.map(row => row.map(keyboardButton)))
}

/** Copy of a value for one request: mtcute rewrites entities and blocks in place while normalizing them. */
function fresh<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  if (value instanceof Uint8Array || Long.isLong(value)) return value
  if (Array.isArray(value)) return value.map(fresh) as T
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = fresh(item)
  return out as T
}

/** Caption of a media message: text with entities, or nothing. */
function captionOf(text: string, entities: tl.TypeMessageEntity[]) {
  return text ? { text, entities: fresh(entities) } : undefined
}

/**
 * The mtcute input media of an uploaded item.
 *
 * @param media - the item.
 * @param caption - its caption, if any.
 * @returns the input media.
 */
export function inputMediaOf(media: TgMedia, caption?: { text: string; entities: tl.TypeMessageEntity[] }): InputMediaLike {
  const extra = caption ? { caption } : {}
  return { type: media.type, file: media.file, ...extra } as InputMediaLike
}

/**
 * Publish one payload.
 *
 * @param bot - the adapter.
 * @param payload - a payload of either mode.
 * @param target - the chat.
 * @param ctx - part index, reply target, options.
 * @param randomId - the `random_id` to use (a draft stream publishes its final state under the draft's id).
 * @returns the sent part.
 */
export async function sendPayload(bot: TelegramBot, payload: TgPayload, target: Target, ctx: SendContext, randomId?: Long): Promise<SentPart> {
  const client = bot.client
  const peer = peerOf(target)
  const threadId = threadOf(target)
  const replyTo = ctx.quote !== undefined && /^\d+$/.test(ctx.quote) ? Number(ctx.quote) : undefined
  const id = randomId ?? (ctx.options.idempotencyKey === undefined ? undefined : randomIdOf(ctx.options.idempotencyKey, ctx.index))
  const common = {
    ...replyTo === undefined ? {} : { replyTo },
    ...threadId === undefined ? {} : { threadId },
    ...ctx.options.silent ? { silent: true } : {},
    ...ctx.options.signal ? { abortSignal: ctx.options.signal } : {},
  }
  if (payload.kind !== 'album' && Object.keys(payload.callbacks).length) await bot.storage.rememberCallbacks(payload.callbacks, Date.now())

  let messages: Message[]
  switch (payload.kind) {
    case 'text': {
      const replyMarkup = replyMarkupOf(payload.keyboard)
      messages = [await client.sendText(peer, { text: payload.text, entities: fresh(payload.entities) }, {
        ...common,
        ...id ? { randomId: id } : {},
        ...replyMarkup ? { replyMarkup } : {},
        disableWebPreview: !bot.config.linkPreview,
      })]
      break
    }
    case 'media': {
      const replyMarkup = replyMarkupOf(payload.keyboard)
      messages = [await client.sendMedia(peer, inputMediaOf(payload.media, captionOf(payload.text, payload.entities)), {
        ...common,
        ...id ? { randomId: id } : {},
        ...replyMarkup ? { replyMarkup } : {},
        ...payload.invert ? { invert: true } : {},
      })]
      break
    }
    case 'album':
      messages = await client.sendMediaGroup(peer, payload.items.map((item, index) =>
        inputMediaOf(item, index === 0 ? captionOf(payload.text, payload.entities) : undefined)), {
        ...common,
        ...payload.invert ? { invertMedia: true } : {},
      })
      break
    case 'rich':
      messages = [await client.sendRichMessage(peer, {
        ...common,
        ...id ? { randomId: id } : {},
        content: { type: 'blocks', blocks: fresh(payload.blocks) as never },
      })]
      break
  }
  const first = messages[0]
  if (!first) throw new PlatformError('fatal', 'telegram: the platform returned no message')
  const raw: TelegramPartRaw = { chat: String(peer), ids: messages.map(message => message.id) }
  return { id: String(first.id), kind: payload.kind, time: first.date.getTime(), raw }
}

/** The message ids of a part (an album has several). */
export function idsOf(part: SentPart): number[] {
  const raw = part.raw as TelegramPartRaw | undefined
  if (raw?.ids.length) return raw.ids
  return [Number(part.id)]
}

/**
 * Edit one part in place.
 *
 * @param bot - the adapter.
 * @param part - the published part.
 * @param payload - its new payload; must be of the part's kind.
 * @param handle - the message the part belongs to.
 * @throws PlatformError `invalid` when the payload changes the part's kind or album size.
 */
export async function editPayload(bot: TelegramBot, part: SentPart, payload: TgPayload, handle: MessageHandle): Promise<void> {
  if (part.kind !== payload.kind && !(part.kind === 'message' && payload.kind !== 'album')) {
    throw new PlatformError('invalid', `telegram: a ${part.kind} message cannot become a ${payload.kind} message in place`, { published: 'no' })
  }
  const client = bot.client
  const chatId = peerOf(handle.target)
  const ids = idsOf(part)
  if (payload.kind !== 'album' && Object.keys(payload.callbacks).length) await bot.storage.rememberCallbacks(payload.callbacks, Date.now())
  const edit = async (params: Parameters<typeof client.editMessage>[0]) => {
    try {
      await client.editMessage(params)
    } catch (error) {
      // The message already shows this content.
      if (!isNotModified(error)) throw error
    }
  }
  switch (payload.kind) {
    case 'text': {
      const replyMarkup = replyMarkupOf(payload.keyboard)
      await edit({
        chatId,
        message: ids[0]!,
        text: { text: payload.text, entities: fresh(payload.entities) },
        ...replyMarkup ? { replyMarkup } : {},
        disableWebPreview: !bot.config.linkPreview,
      })
      return
    }
    case 'media': {
      const replyMarkup = replyMarkupOf(payload.keyboard)
      await edit({
        chatId,
        message: ids[0]!,
        media: inputMediaOf(payload.media, captionOf(payload.text, payload.entities) ?? { text: '', entities: [] }),
        ...replyMarkup ? { replyMarkup } : {},
        ...payload.invert ? { invertMedia: true } : {},
      })
      return
    }
    case 'album': {
      if (ids.length !== payload.items.length) {
        throw new PlatformError('invalid', `telegram: an album of ${ids.length} cannot become one of ${payload.items.length} in place`, { published: 'no' })
      }
      for (let index = 0; index < ids.length; index++) {
        const caption = index === 0 ? captionOf(payload.text, payload.entities) ?? { text: '', entities: [] } : undefined
        await edit({ chatId, message: ids[index]!, media: inputMediaOf(payload.items[index]!, caption) })
      }
      return
    }
    case 'rich':
      await edit({ chatId, message: ids[0]!, richMessage: { type: 'blocks', blocks: fresh(payload.blocks) as never } })
  }
}

/**
 * Delete every platform message of one part, for everyone.
 *
 * @param bot - the adapter.
 * @param part - the published part.
 * @param handle - the message the part belongs to.
 */
export async function deletePart(bot: TelegramBot, part: SentPart, handle: MessageHandle): Promise<void> {
  await bot.client.deleteMessagesById(peerOf(handle.target), idsOf(part), { revoke: true })
}
