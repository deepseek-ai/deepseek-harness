/**
 * The network stage of the Lark / Feishu adapter: `sendPayload`, `editPayload` and `deletePart`.
 *
 * The modes serialize an exact request body of one platform message — `{ msg_type, content }` with `content` as an
 * **object** (`postRequestBody()` / `cardRequestBody()` JSON-encode it) — and this stage owns everything the API needs
 * on top of it:
 *
 * ## `sendPayload`: create vs reply vs reply in a thread
 *
 * - Thread chat (`target.chat.type === 'thread'`): always replies via `POST /im/v1/messages/{message_id}/reply` with
 *   `reply_in_thread: true`, answering `SendContext.quote` when present (part 0 with `<quote>`) and otherwise
 *   `target.chat.rootMessageId` (no quote, or part 1+ of a multi-part message). No platform lookup is needed because
 *   the child thread `ChatRef` already carries its enclosing parent chat and root message anchor.
 * - Non-thread chat with `SendContext.quote`: replies via `POST /im/v1/messages/{message_id}/reply` without
 *   `reply_in_thread`.
 * - Non-thread chat without a quote: creates via `POST /im/v1/messages?receive_id_type=…`. `receive_id_type` is read
 *   from `parentChatOf(target.chat).id` ({@link receiveIdTypeOf}): a Lark `ChatRef.id` is a `chat_id` (`oc_…`) for
 *   both group and p2p chats, while a direct user id (`ou_…` / `on_…`) is sent as `open_id` / `union_id`.
 * - `uuid` (deduplicated by the platform for one hour) is `sha256(<idempotencyKey>#<part index>)[0..32]`, via
 *   `idempotencyUuid`. It is per part, because one logical message may be several platform messages and the core
 *   retries `sendPayload` on `retryable`/`rate-limit` failures; without an idempotency key the caller accepted that a
 *   retried part may publish twice.
 *
 * ## `editPayload`: the kind is decided by the new payload
 *
 * The platform picks the edit route from the message type being written, not from the message being replaced: text
 * and post go through `PUT /im/v1/messages/{message_id}` (≤ 20 edits, admin window) and a card through
 * `PATCH /im/v1/messages/{message_id}` (14 days, `update_multi: true`). An image, file, audio or video message has no
 * edit route at all and is reported `invalid`.
 *
 * `SentPart.kind` records the kind of the part as it was published (`post`, `text`, `card-inline`, `image`, `file`,
 * `audio`, `media`; {@link partKindOf}).
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-lark/send
 */

import {
  createThreadChat, isThreadChat, parentChatOf, PlatformError, type ChatRef, type MessageHandle, type SendContext,
  type SentPart, type Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import { isDict, nonEmpty, type LarkChatKind, type LarkReferrer } from './api/events.ts'
import type { LarkReceiveIdType } from './api/client.ts'
import type { LarkBot } from './bot.ts'
import { idempotencyUuid } from './modes/shared.ts'

/** One serialized platform message as this stage receives it. */
export interface LarkPayload {
  /** `msg_type` of the request: `post`, `interactive`, `text`, `image`, `file`, `audio` or `media`. */
  msg_type: string
  /** The platform `content` **object**; the wire body carries `JSON.stringify(content)`. */
  content: Record<string, unknown>
}

/** Kinds a part may be published as. */
export type LarkPartKind =
  | 'post' | 'text' | 'card-inline' | 'image' | 'file' | 'audio' | 'media' | 'message'

/** Whether a message is answered with the reply route, and whether that reply must join a thread. */
export interface LarkReplyPlan {
  /** Message the reply answers; absent when creating a top-level message. */
  messageId?: string
  /** Set `reply_in_thread`: true when publishing into a child thread chat. */
  inThread: boolean
}

/**
 * The `receive_id_type` of a target: a Lark chat id of either chat type is a `chat_id`; a bare user id is sent
 * as the identity it names. For a child thread chat, the enclosing parent chat id is inspected.
 *
 * @param target - target chat.
 * @returns `chat_id` (default), `open_id` for an `ou_…` id or `union_id` for an `on_…` id.
 */
export function receiveIdTypeOf(target: Target): LarkReceiveIdType {
  const id = parentChatOf(target.chat).id
  if (id.startsWith('ou_')) return 'open_id'
  if (id.startsWith('on_')) return 'union_id'
  return 'chat_id'
}

/**
 * Decide between creating a message and replying to one, and whether the reply joins a thread.
 *
 * @param bot - the adapter (for error diagnostics).
 * @param target - target chat.
 * @param ctx - send context of this part (`quote` is the `<quote id>`, present on part 0 only).
 * @returns the reply target and the thread verdict.
 * @throws PlatformError `invalid` (`published: 'no'`) when a thread chat target is malformed or addresses a non-chat id.
 */
export function replyPlan(bot: LarkBot, target: Target, ctx: SendContext): LarkReplyPlan {
  if (target.chat.type === 'thread') {
    if (!isThreadChat(target.chat) || target.chat.parent.type === 'thread' || !target.chat.parent.id.trim()) {
      throw new PlatformError(
        'invalid',
        `${bot.id}: thread chat "${target.chat.id}" must carry a non-thread parent and rootMessageId`,
        { published: 'no' },
      )
    }
    const rootMessageId = target.chat.rootMessageId.trim()
    if (!rootMessageId) {
      throw new PlatformError('invalid', `${bot.id}: thread rootMessageId must not be empty`, { published: 'no' })
    }
    if (receiveIdTypeOf({ chat: target.chat.parent }) !== 'chat_id') {
      throw new PlatformError(
        'invalid',
        `${bot.id}: cannot publish to thread "${target.chat.id}" outside a chat`,
        { published: 'no' },
      )
    }
    return { messageId: ctx.quote ?? rootMessageId, inThread: true }
  }
  if (ctx.quote !== undefined) return { messageId: ctx.quote, inThread: false }
  return { inThread: false }
}

/**
 * The `SentPart.kind` of one payload: the handle kind for the text-ish messages, the `msg_type` for media.
 *
 * @param payload - the serialized payload.
 * @returns the kind recorded in `SentPart.kind`.
 */
export function partKindOf(payload: LarkPayload): LarkPartKind {
  switch (payload.msg_type) {
    case 'post': return 'post'
    case 'text': return 'text'
    case 'interactive': return 'card-inline'
    case 'image': return 'image'
    case 'file': return 'file'
    case 'audio': return 'audio'
    case 'media': return 'media'
    default: return 'message'
  }
}

/**
 * Narrow a mode payload to one request body.
 *
 * @param payload - whatever the mode serialized.
 * @returns `{ msg_type, content }` with `content` as the platform object.
 * @throws PlatformError `invalid` for a payload this adapter cannot send.
 */
function asPayload(payload: unknown): LarkPayload {
  if (!isDict(payload)) {
    throw new PlatformError('invalid', 'lark: sendPayload expects one { msg_type, content } request body', { published: 'no' })
  }
  const msgType = payload.msg_type
  if (typeof msgType !== 'string' || !msgType) {
    throw new PlatformError('invalid', 'lark: the payload carries no msg_type', { published: 'no' })
  }
  const content = payload.content
  if (!isDict(content)) {
    throw new PlatformError('invalid', `lark: the ${msgType} payload carries no content object`, { published: 'no' })
  }
  return { msg_type: msgType, content }
}

/** The wire body of one payload: `content` as the JSON string the API expects. */
function requestBody(payload: LarkPayload): { msg_type: string, content: string } {
  return { msg_type: payload.msg_type, content: JSON.stringify(payload.content) }
}

/**
 * The per-part `uuid`: `sha256(<idempotencyKey>#<part index>)[0..32]`.
 *
 * @param ctx - send context of this part.
 * @returns the uuid, or `undefined` when the caller supplied no idempotency key.
 */
function partUuid(ctx: SendContext): string | undefined {
  const key = ctx.options.idempotencyKey
  return key === undefined ? undefined : idempotencyUuid(key, ctx.index)
}

/**
 * Publish one serialized payload: create, reply, or reply inside a thread.
 *
 * @param bot - the adapter (its REST client).
 * @param payload - the mode's `{ msg_type, content }` body.
 * @param target - target chat.
 * @param ctx - part index, quote target and send options.
 * @returns the published part: platform message id, the kind it was published as, send time and the raw answer.
 * @throws PlatformError `invalid` when the platform answered without a message id (the message may exist, so
 * `published: 'unknown'`) so no caller treats a half answer as a published message.
 */
export async function sendMessagePayload(
  bot: LarkBot,
  payload: unknown,
  target: Target,
  ctx: SendContext,
): Promise<SentPart> {
  const request = asPayload(payload)
  const body = requestBody(request)
  const uuid = partUuid(ctx)
  const plan = replyPlan(bot, target, ctx)
  const signal = ctx.options.signal
  const answer = plan.messageId === undefined
    ? await bot.api.createMessage(receiveIdTypeOf(target), {
      ...body,
      receive_id: target.chat.id,
      ...uuid === undefined ? {} : { uuid },
    }, signal)
    : await bot.api.replyMessage(plan.messageId, {
      ...body,
      ...uuid === undefined ? {} : { uuid },
      ...plan.inThread ? { reply_in_thread: true } : {},
    }, signal)
  const id = answer.message_id
  if (!id) {
    throw new PlatformError('invalid', `${bot.id}: the platform answered the send without a message id`, {
      published: 'unknown',
    })
  }
  const time = Date.now()
  const parent = parentChatOf(target.chat)
  const createdTopicPost = plan.messageId === undefined && nonEmpty(answer.thread_id) !== undefined
  let chat: ChatRef | undefined
  let chatType: LarkChatKind
  if (createdTopicPost) {
    const topicParent: ChatRef = { id: parent.id, type: 'topic', ...parent.name === undefined ? {} : { name: parent.name } }
    chat = createThreadChat(topicParent, id)
    chatType = 'topic'
  } else {
    chatType = parent.type === 'thread' ? 'group' : parent.type
  }
  const referrer: LarkReferrer = {
    receivedAt: time,
    chatType,
    chatId: parent.id,
    messageId: id,
  }
  return {
    id,
    kind: partKindOf(request),
    time,
    ...chat === undefined ? {} : { chat },
    referrer,
    raw: answer,
  }
}

/**
 * Edit one part in place: `PUT` for a post or text message, `PATCH` for a card.
 *
 * @param bot - the adapter (its REST client).
 * @param part - the published part to edit (its id is the message id).
 * @param payload - the new payload of the part; its `msg_type` selects the route.
 * @param _handle - the message the part belongs to; no route needs it.
 * @throws PlatformError `invalid` for a message kind the platform cannot edit (image, file, audio, video).
 */
export async function editMessagePayload(
  bot: LarkBot,
  part: SentPart,
  payload: unknown,
  _handle: MessageHandle,
  signal?: AbortSignal,
): Promise<void> {
  const request = asPayload(payload)
  switch (request.msg_type) {
    case 'post':
    case 'text':
      await bot.api.updateMessage(part.id, requestBody(request), signal)
      return
    case 'interactive':
      // The whole card JSON travels as the `content` string; the message keeps its identity and its place in the chat.
      await bot.api.patchMessage(part.id, { content: JSON.stringify(request.content) }, signal)
      return
    default:
      throw new PlatformError(
        'invalid',
        `${bot.id}: the platform edits text, post and card messages only, not ${request.msg_type} (message ${part.id})`,
        { published: 'no' },
      )
  }
}

/**
 * Recall one part (`DELETE /im/v1/messages/{message_id}`).
 *
 * The platform deletes by message id alone — the chat plays no part in the route — so the handle is only there for
 * the signature every adapter's `deletePart` shares.
 *
 * @param bot - the adapter (its REST client).
 * @param part - the published part to delete.
 * @param _handle - the message the part belongs to.
 */
export async function deleteSentPart(bot: LarkBot, part: SentPart, _handle: MessageHandle): Promise<void> {
  await bot.api.deleteMessage(part.id)
}
