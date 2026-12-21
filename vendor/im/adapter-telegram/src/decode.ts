/**
 * Inbound decoding: Telegram messages, albums and button clicks into the core's sessions.
 *
 * - `message` — one message (`onNewMessage`) or one album (`onMessageGroup`: every message of the album becomes one
 *   inbound message whose id is the first message's, with the album's caption and every item in order). Text and
 *   entities become the element vocabulary (`b i u s spoiler code pre a at emoji blockquote`, line breaks as `<br>`);
 *   media become `img` (photos, stickers), `video`, `audio` (music and voice notes) and `file`, each with a `satori:`
 *   URL that downloads the file from whichever data center holds it; other media become `raw`.
 * - `interaction/button` — a callback query, with the button id and payload decoded from `callback_data`.
 *
 * `mentions.self` is true in a private chat, when the platform flags the message as mentioning this account (a
 * mention or a reply to it), and when an entity names this account (`@username`, a mention by id, a `/command@bot`).
 * Messages this account sent itself are dropped unless `receiveOutgoing` is set.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-telegram/decode
 */

import { type Element, h, normalize } from '@deepseek-ai/satori-element'
import {
  type ChatRef, createThreadChat, type InboundMessage, parentChatOf, type Session, type UserRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { CallbackQuery, Message, MessageMedia, Peer, tl } from '@mtcute/core'
import type { TelegramBot } from './bot.ts'
import type { TelegramReferrer } from './send.ts'

/**
 * The chat reference of a peer.
 *
 * @param peer - a user (a private chat) or a chat.
 * @returns the reference: marked id, chat type and display name.
 */
export function chatRefOf(peer: Peer): ChatRef {
  if (peer.type === 'user') return { id: String(peer.id), type: 'direct', name: peer.displayName }
  return { id: String(peer.id), type: 'group', name: peer.displayName }
}

/** The user reference of a sender. */
function userRefOf(peer: Peer | { type: 'anonymous'; displayName: string } | null | undefined): UserRef {
  if (!peer) return { id: '' }
  if (peer.type === 'user') return { id: String(peer.id), name: peer.displayName, ...peer.isBot ? { isBot: true } : {} }
  if (peer.type === 'chat') return { id: String(peer.id), name: peer.displayName }
  return { id: '', name: peer.displayName }
}

/** One entity boundary of the text. */
interface Mark {
  at: number
  entity: tl.TypeMessageEntity
  open: boolean
  order: number
}

/** Plain text with its line breaks as `<br>`. */
function lines(text: string): (string | Element)[] {
  const out: (string | Element)[] = []
  text.split('\n').forEach((line, index) => {
    if (index) out.push(h('br'))
    if (line) out.push(line)
  })
  return out
}

/** The element an entity becomes around its children; `undefined` keeps the children as they are. */
function wrapEntity(entity: tl.TypeMessageEntity, text: string, children: (string | Element)[], top: boolean): (string | Element)[] {
  switch (entity._) {
    case 'messageEntityBold':
      return [h('b', ...children)]
    case 'messageEntityItalic':
      return [h('i', ...children)]
    case 'messageEntityUnderline':
      return [h('u', ...children)]
    case 'messageEntityStrike':
      return [h('s', ...children)]
    case 'messageEntitySpoiler':
      return [h('spoiler', ...children)]
    case 'messageEntityCode':
      return [h('code', text)]
    case 'messageEntityPre':
      return top ? [h('pre', entity.language ? { lang: entity.language } : {}, text)] : [h('code', text)]
    case 'messageEntityTextUrl':
      return [h('a', { href: entity.url }, ...children)]
    case 'messageEntityUrl':
      return [h('a', { href: /^[a-z][\w+.-]*:/i.test(text) ? text : `https://${text}` }, ...children)]
    case 'messageEntityEmail':
      return [h('a', { href: `mailto:${text}` }, ...children)]
    case 'messageEntityMentionName':
      return [h('at', { type: 'user', id: String(entity.userId), name: text.replace(/^@/, '') })]
    case 'messageEntityMention':
      return [h('at', { type: 'user', id: text, name: text.replace(/^@/, '') })]
    case 'messageEntityCustomEmoji':
      return [h('emoji', { id: entity.documentId.toString(), name: text })]
    case 'messageEntityBlockquote':
      return top ? [h('blockquote', ...children)] : children
    default:
      return children
  }
}

/**
 * The element tree of text with entities. Entities nest as they are given; an entity that overlaps another without
 * nesting is split at the boundary. Block entities (`pre`, `blockquote`) stay blocks only at the top level.
 *
 * @param text - message text.
 * @param entities - its entities (UTF-16 offsets).
 * @returns the inline and block nodes, in order.
 */
export function entitiesToElements(text: string, entities: readonly tl.TypeMessageEntity[]): (string | Element)[] {
  const marks: Mark[] = []
  entities.forEach((entity, order) => {
    if (entity.length <= 0) return
    marks.push({ at: entity.offset, entity, open: true, order })
    marks.push({ at: entity.offset + entity.length, entity, open: false, order })
  })
  // At one position: closes before opens; longer entities open first and close last.
  marks.sort((a, b) => a.at - b.at || Number(a.open) - Number(b.open)
    || (a.open ? b.entity.length - a.entity.length || a.order - b.order : a.entity.length - b.entity.length || b.order - a.order))

  interface Frame { entity: tl.TypeMessageEntity | undefined; start: number; children: (string | Element)[] }
  const stack: Frame[] = [{ entity: undefined, start: 0, children: [] }]
  let position = 0
  const emitText = (to: number) => {
    if (to > position) stack[stack.length - 1]!.children.push(...lines(text.slice(position, to)))
    position = Math.max(position, to)
  }
  const closeTop = (at: number) => {
    const frame = stack.pop()!
    const parent = stack[stack.length - 1]!
    parent.children.push(...wrapEntity(frame.entity!, text.slice(frame.start, at), frame.children, stack.length === 1))
  }
  for (const mark of marks) {
    emitText(mark.at)
    if (mark.open) {
      stack.push({ entity: mark.entity, start: mark.at, children: [] })
      continue
    }
    const index = stack.findIndex(frame => frame.entity === mark.entity)
    if (index < 0) continue
    // Close everything above it, then reopen what was closed only because it overlapped.
    const reopen: tl.TypeMessageEntity[] = []
    while (stack.length - 1 > index) {
      reopen.unshift(stack[stack.length - 1]!.entity!)
      closeTop(mark.at)
    }
    closeTop(mark.at)
    for (const entity of reopen) stack.push({ entity, start: mark.at, children: [] })
  }
  emitText(text.length)
  while (stack.length > 1) closeTop(text.length)
  return stack[0]!.children
}

/** The media elements of a message's media, with download URLs. */
function mediaElements(bot: TelegramBot, message: Message, media: MessageMedia): Element[] {
  if (!media) return []
  const chat = String(message.chat.id)
  const src = (fileId: string, name?: string | null, mime?: string) => bot.fileUrl(fileId, { chat, message: message.id, ...name ? { name } : {}, ...mime ? { mime } : {} })
  switch (media.type) {
    case 'photo':
      return [h('img', { src: src(media.fileId, undefined, 'image/jpeg'), width: media.width, height: media.height })]
    case 'sticker':
      return [h('img', { src: src(media.fileId, media.fileName, media.mimeType), alt: media.emoji, width: media.width, height: media.height })]
    case 'video':
      return [h('video', { src: src(media.fileId, media.fileName, media.mimeType), ...media.fileName ? { name: media.fileName } : {}, duration: media.duration })]
    case 'audio':
    case 'voice':
      return [h('audio', { src: src(media.fileId, media.fileName, media.mimeType), ...media.fileName ? { name: media.fileName } : {}, duration: media.duration })]
    case 'document':
      return [h('file', {
        src: src(media.fileId, media.fileName, media.mimeType),
        ...media.fileName ? { name: media.fileName } : {},
        ...media.fileSize === undefined ? {} : { size: media.fileSize },
      })]
    case 'webpage':
      return []
    default:
      return [h('raw', { platform: 'telegram', type: media.type })]
  }
}

/** Whether an entity names this account. */
function namesSelf(bot: TelegramBot, text: string, entity: tl.TypeMessageEntity): boolean {
  const username = bot.username ? bot.username.toLowerCase() : undefined
  const slice = text.slice(entity.offset, entity.offset + entity.length).toLowerCase()
  switch (entity._) {
    case 'messageEntityMentionName':
      return String(entity.userId) === bot.selfId
    case 'messageEntityMention':
      return username !== undefined && slice === `@${username}`
    case 'messageEntityBotCommand':
      return username !== undefined && slice.endsWith(`@${username}`)
    default:
      return false
  }
}

/** The users an entity mentions. */
function mentionedUser(text: string, entity: tl.TypeMessageEntity): UserRef | undefined {
  const slice = text.slice(entity.offset, entity.offset + entity.length)
  if (entity._ === 'messageEntityMentionName') return { id: String(entity.userId), name: slice.replace(/^@/, '') }
  if (entity._ === 'messageEntityMention') return { id: slice, name: slice.replace(/^@/, '') }
  return undefined
}

/**
 * One inbound message of a message or an album.
 *
 * @param bot - the adapter.
 * @param messages - the message, or every message of one album in order.
 * @returns the inbound message, or `undefined` for a message without content (a service message).
 */
export function decodeMessages(bot: TelegramBot, messages: readonly Message[]): InboundMessage | undefined {
  const first = messages[0]
  if (!first || first.isService) return undefined
  const captioned = messages.find(message => message.text) ?? first
  const { text, entities = [] } = captioned.textWithEntities
  const children: (string | Element)[] = [...entitiesToElements(text, entities)]
  for (const message of messages) children.push(...mediaElements(bot, message, message.media))
  if (!children.length) return undefined

  const baseChat = chatRefOf(first.chat)
  const reply = first.replyToMessage
  const threadId = first.isTopicMessage ? reply?.threadId ?? undefined : undefined
  const chat = threadId !== undefined && Number.isSafeInteger(threadId) && threadId > 0
    ? createThreadChat(baseChat, String(threadId))
    : baseChat
  const self = baseChat.type === 'direct'
    || first.isMention
    || entities.some(entity => namesSelf(bot, text, entity))
    || (reply?.sender?.type === 'user' && String(reply.sender.id) === bot.selfId)
  const users = entities.map(entity => mentionedUser(text, entity)).filter((user): user is UserRef => user !== undefined)
  const referrer: TelegramReferrer = { chat: baseChat.id, message: first.id }
  const quoteId = reply?.id
  return {
    id: String(first.id),
    chat,
    sender: userRefOf(first.sender),
    content: normalize(children),
    ...quoteId ? { quote: { id: String(quoteId), ...reply?.sender ? { sender: userRefOf(reply.sender as Peer) } : {} } } : {},
    mentions: { self, all: false, users },
    time: first.date.getTime(),
    referrer,
    raw: { ids: messages.map(message => message.id), chat: baseChat.id },
  }
}

/**
 * The session of one message or album, or `undefined` when it carries nothing to publish.
 *
 * @param bot - the adapter.
 * @param messages - the message or album.
 * @returns the `message` session.
 */
export function messageSession(bot: TelegramBot, messages: readonly Message[]): Session | undefined {
  const first = messages[0]
  if (!first) return undefined
  if (first.isOutgoing && !bot.config.receiveOutgoing) return undefined
  const message = decodeMessages(bot, messages)
  if (!message) return undefined
  return bot.session({
    type: 'message',
    id: `${parentChatOf(message.chat).id}:${message.id}`,
    timestamp: message.time,
    message,
    referrer: message.referrer,
  })
}

/** What a click decoded to: the button id and payload, or nothing routable. */
export type ClickTarget = { id: string; data?: string } | undefined

/**
 * The `interaction/button` session of a callback query.
 *
 * @param bot - the adapter.
 * @param query - the callback query.
 * @param target - the decoded button.
 * @returns the session; its `button.respond` / `defer` are attached by the caller.
 */
export function buttonSession(bot: TelegramBot, query: CallbackQuery, target: { id: string; data?: string }): Session {
  const chat = chatRefOf(query.chat)
  const referrer: TelegramReferrer = { chat: chat.id, message: query.messageId, callbackQuery: query.id.toString() }
  return bot.session({
    type: 'interaction/button',
    id: `callback:${query.id.toString()}`,
    timestamp: Date.now(),
    button: {
      id: target.id,
      ...target.data === undefined ? {} : { data: target.data },
      referrer,
      time: Date.now(),
      bot,
      user: userRefOf(query.user),
      chat,
      message: { id: String(query.messageId), chat },
    },
    referrer,
  })
}
