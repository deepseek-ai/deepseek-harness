/**
 * The network stage of the Lark adapter: create vs reply vs reply-in-thread, the `receive_id_type` of a target, the
 * per-part `uuid`, the `PUT`/`PATCH`/CardKit edit routes and the recall.
 *
 * Every request is answered by a stubbed transport: nothing touches the network.
 */

import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import {
  createThreadChat, normalize, PlatformError, Satori, type ChatRef, type MessageHandle, type SendContext,
  type SentPart, type Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import LarkBot, { Config, LarkApiError, type LarkConfig } from '@deepseek-ai/cordis-plugin-im-adapter-lark'
import * as Markdown from '@deepseek-ai/cordis-plugin-im-markdown'
import {
  deleteSentPart, editMessagePayload, partKindOf, receiveIdTypeOf, replyPlan, sendMessagePayload, type LarkPayload,
} from '../src/send.ts'

const group: Target = { chat: { id: 'oc_chat', type: 'group' } }

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** One request the adapter made. */
interface Call {
  path: string
  method: string
  search: string
  body: any
}

/** What the platform answers for one path. */
type Route = (call: Call) => Response | Promise<Response>

/** The outbound routes. */
function routes(overrides: Record<string, Route> = {}): Record<string, Route> {
  return {
    '/open-apis/im/v1/messages': () => Response.json({ code: 0, data: { message_id: 'om_sent', chat_id: 'oc_chat' } }),
    '/open-apis/im/v1/messages/om_parent/reply': () => Response.json({ code: 0, data: { message_id: 'om_reply', thread_id: 'omt_1' } }),
    '/open-apis/im/v1/messages/om_1': (call) => Response.json({ code: 0, data: { message_id: 'om_1', method: call.method } }),
    '/open-apis/cardkit/v1/cards/card_1': () => Response.json({ code: 0, data: {} }),
    ...overrides,
  }
}

/** Mount the adapter; the bot is constructed directly, so its long connection never starts. */
async function mount(overrides: Record<string, Route> = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  await ctx.plugin(Markdown)
  const calls: Call[] = []
  const table = routes(overrides)
  ctx.on('http/fetch', async (url: URL, init: any) => {
    const call: Call = { path: url.pathname, method: init.method ?? 'GET', search: url.search, body: init.body }
    if (call.path === '/open-apis/auth/v3/tenant_access_token/internal') {
      return Response.json({ code: 0, tenant_access_token: 't-token', expire: 7200 })
    }
    calls.push(call)
    const route = table[call.path]
    if (!route) throw new Error(`Unexpected request: ${call.method} ${call.path}`)
    return await route(call)
  })
  const config: LarkConfig = Config({ appId: 'cli_lark', appSecret: 'secret' } as LarkConfig)
  const bot = new LarkBot(ctx, config)
  return { ctx, bot, calls }
}

/** A post payload as the post mode serializes it: `content` is the platform **object**. */
const post: LarkPayload = { msg_type: 'post', content: { zh_cn: { content: [[{ tag: 'md', text: 'hi' }]] } } }

/** The card JSON 2.0 document as the card mode serializes it. */
const card = { schema: '2.0', config: { update_multi: true }, body: { elements: [{ tag: 'markdown', content: 'hi' }] } }

/** One send context of part `index`. */
function send(index = 0, options: SendContext['options'] = {}, quote?: string): SendContext {
  return { index, options, previous: [], ...quote === undefined ? {} : { quote } }
}

/** A handle whose parts were published with the given kinds. */
function handle(kind = 'post', state?: unknown): MessageHandle {
  const parts: SentPart[] = [{ id: 'om_1', kind, time: 1 }]
  return {
    bot: 'lark:cli_lark',
    target: group,
    mode: kind.startsWith('card') ? 'card' : 'post',
    parts,
    createdAt: 1,
    edits: 0,
    content: normalize([]),
    ...state === undefined ? {} : { state },
  }
}

/** The body of one request, decoded. */
function bodyOf(call: Call | undefined): any {
  expect(call).toBeDefined()
  return JSON.parse(String(call!.body))
}

describe('receiveIdTypeOf', () => {
  it('addresses a chat by its chat id, whatever the chat type', () => {
    expect(receiveIdTypeOf(group)).toBe('chat_id')
    expect(receiveIdTypeOf({ chat: { id: 'oc_p2p', type: 'direct' } })).toBe('chat_id')
    expect(receiveIdTypeOf({ chat: createThreadChat(group.chat, 'om_root') })).toBe('chat_id')
  })

  it('addresses a user by the id it names', () => {
    expect(receiveIdTypeOf({ chat: { id: 'ou_user', type: 'direct' } })).toBe('open_id')
    expect(receiveIdTypeOf({ chat: { id: 'on_union', type: 'direct' } })).toBe('union_id')
    expect(receiveIdTypeOf({ chat: createThreadChat({ id: 'ou_user', type: 'direct' }, 'om_root') })).toBe('open_id')
  })
})

describe('replyPlan', () => {
  const bot = { id: 'lark:cli_lark' } as unknown as LarkBot
  const threadTarget: Target = { chat: createThreadChat(group.chat, 'om_root') }

  it('creates when nothing is answered in a non-thread chat', () => {
    expect(replyPlan(bot, group, send())).toEqual({ inThread: false })
  })

  it('replies to the quote without reply_in_thread in a non-thread chat', () => {
    expect(replyPlan(bot, group, send(0, {}, 'om_parent'))).toEqual({ messageId: 'om_parent', inThread: false })
  })

  it('ignores referrers when targeting a non-thread chat without a quote', () => {
    const target: Target = {
      ...group,
      referrer: { receivedAt: 1, chatType: 'group', chatId: 'oc_chat', messageId: 'om_trigger' },
    }
    expect(replyPlan(bot, target, send())).toEqual({ inThread: false })
  })

  it('replies to rootMessageId in thread when targeting a Thread Chat without a quote', () => {
    expect(replyPlan(bot, threadTarget, send())).toEqual({ messageId: 'om_root', inThread: true })
  })

  it('replies to ctx.quote in thread when targeting a Thread Chat with a quote', () => {
    expect(replyPlan(bot, threadTarget, send(0, {}, 'om_quoted'))).toEqual({ messageId: 'om_quoted', inThread: true })
  })

  it('rejects malformed or non-chat Thread Chats with PlatformError(invalid, published: no)', () => {
    const malformed: ChatRef[] = [
      { id: 'oc_chat#om_root', type: 'thread' },
      { id: 'oc_chat#om_root', type: 'thread', parent: group.chat },
      { id: 'oc_chat#', type: 'thread', parent: group.chat, rootMessageId: '   ' },
      { id: 'nested', type: 'thread', parent: threadTarget.chat, rootMessageId: 'om_2' },
      { id: 'ou_user#om_root', type: 'thread', parent: { id: 'ou_user', type: 'direct' }, rootMessageId: 'om_root' },
      { id: 'on_union#om_root', type: 'thread', parent: { id: 'on_union', type: 'group' }, rootMessageId: 'om_root' },
      { id: '#om_root', type: 'thread', parent: { id: '   ', type: 'group' }, rootMessageId: 'om_root' },
    ]
    for (const chat of malformed) {
      let caught: unknown
      try {
        replyPlan(bot, { chat }, send())
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(PlatformError)
      expect(caught).toMatchObject({ kind: 'invalid', published: 'no' })
    }
  })
})

describe('sendPayload: create', () => {
  it('creates the message in the chat with the JSON content of the payload', async () => {
    const { bot, calls } = await mount()
    const part = await bot.sendPayload(post, group, send())
    expect(part).toMatchObject({ id: 'om_sent', kind: 'post' })
    expect(part.time).toBeGreaterThan(0)
    expect(part.raw).toMatchObject({ message_id: 'om_sent' })
    const call = calls.find(entry => entry.method === 'POST')!
    expect(call.path).toBe('/open-apis/im/v1/messages')
    expect(call.search).toBe(`?receive_id_type=chat_id`)
    expect(bodyOf(call)).toEqual({
      receive_id: 'oc_chat',
      msg_type: 'post',
      content: JSON.stringify(post.content),
    })
  })

  it('sends a card payload and records the inline-card kind', async () => {
    const { bot, calls } = await mount()
    const part = await bot.sendPayload({ msg_type: 'interactive', content: card }, group, send())
    expect(part.kind).toBe('card-inline')
    expect(bodyOf(calls[0])).toEqual({
      receive_id: 'oc_chat',
      msg_type: 'interactive',
      content: JSON.stringify(card),
    })
  })

  it('addresses a direct chat by its open id', async () => {
    const { bot, calls } = await mount()
    await bot.sendPayload(post, { chat: { id: 'ou_user', type: 'direct' } }, send())
    expect(calls[0]!.search).toBe('?receive_id_type=open_id')
    expect(bodyOf(calls[0]).receive_id).toBe('ou_user')
  })

  it('derives the uuid from the idempotency key and the part index', async () => {
    const { bot, calls } = await mount()
    await bot.sendPayload(post, group, send(1, { idempotencyKey: 'op-1' }))
    expect(bodyOf(calls[0]).uuid).toBe(createHash('sha256').update('op-1#1').digest('hex').slice(0, 32))
    // A different part of the same logical message gets its own key.
    await bot.sendPayload(post, group, send(0, { idempotencyKey: 'op-1' }))
    expect(bodyOf(calls[1]).uuid).not.toBe(bodyOf(calls[0]).uuid)
  })

  it('sends no uuid when the caller gave no idempotency key', async () => {
    const { bot, calls } = await mount()
    await bot.sendPayload(post, group, send())
    expect(bodyOf(calls[0])).not.toHaveProperty('uuid')
  })

  it('aborts before the request when the caller signal is already aborted', async () => {
    const { bot, calls } = await mount()
    const controller = new AbortController()
    controller.abort()
    await expect(bot.sendPayload(post, group, send(0, { signal: controller.signal }))).rejects.toThrow()
    expect(calls).toHaveLength(0)
  })

  it('reports the derived child thread chat on SentPart when creating a new topic-group main post', async () => {
    const { bot } = await mount({
      '/open-apis/im/v1/messages': () => Response.json({
        code: 0, msg: 'ok', data: { message_id: 'om_topic_1', thread_id: 'omt_topic_1', chat_id: 'oc_topic' },
      }),
    })
    const topicTarget: Target = { chat: { id: 'oc_topic', type: 'topic', name: 'Topic Group' } }
    const part = await bot.sendPayload(post, topicTarget, send())
    expect(part.id).toBe('om_topic_1')
    expect(part.chat).toEqual({
      id: 'oc_topic#om_topic_1',
      type: 'thread',
      parent: { id: 'oc_topic', type: 'topic', name: 'Topic Group' },
      rootMessageId: 'om_topic_1',
    })
    expect(part.referrer).toMatchObject({ chatType: 'topic', chatId: 'oc_topic', messageId: 'om_topic_1' })

    // Even if the caller passed `type: 'group'` for a topic-mode group, a `thread_id` on create elevates parent to `topic`.
    const unnamed = await bot.sendPayload(post, { chat: { id: 'oc_topic', type: 'group' } }, send())
    expect(unnamed.chat).toEqual({
      id: 'oc_topic#om_topic_1',
      type: 'thread',
      parent: { id: 'oc_topic', type: 'topic' },
      rootMessageId: 'om_topic_1',
    })
  })
})

describe('sendPayload: reply and thread', () => {
  it('replies to the quoted message without reply_in_thread in a normal chat', async () => {
    const { bot, calls } = await mount()
    const part = await bot.sendPayload(post, group, send(0, {}, 'om_parent'))
    expect(part.id).toBe('om_reply')
    expect('thread' in part).toBe(false)
    const call = calls.find(entry => entry.path === '/open-apis/im/v1/messages/om_parent/reply')!
    expect(call.method).toBe('POST')
    expect(bodyOf(call)).toEqual({ msg_type: 'post', content: JSON.stringify(post.content) })
  })

  it('creates when targeting a non-thread chat with a referrer and no quote', async () => {
    const { bot, calls } = await mount()
    const target: Target = {
      ...group,
      referrer: { receivedAt: 5, chatType: 'group', chatId: 'oc_chat', messageId: 'om_parent' },
    }
    await bot.sendPayload(post, target, send())
    expect(calls).toHaveLength(1)
    expect(calls[0]!.path).toBe('/open-apis/im/v1/messages')
    expect(bodyOf(calls[0])).toMatchObject({ receive_id: 'oc_chat' })
  })

  it('keeps the uuid of a retried reply', async () => {
    const { bot, calls } = await mount()
    const ctx = send(0, { idempotencyKey: 'op-2' }, 'om_parent')
    await bot.sendPayload(post, group, ctx)
    await bot.sendPayload(post, group, ctx)
    expect(bodyOf(calls[0]).uuid).toBe(bodyOf(calls[1]).uuid)
  })

  it('sends into a Thread Chat without a quote by replying to rootMessageId in thread with zero extra API calls', async () => {
    const { bot, calls } = await mount({
      '/open-apis/im/v1/messages/om_root/reply': () =>
        Response.json({ code: 0, data: { message_id: 'om_in_thread', root_id: 'om_root', thread_id: 'omt_1' } }),
    })
    const threadTarget: Target = { chat: createThreadChat(group.chat, 'om_root') }
    const part = await bot.sendPayload(post, threadTarget, send())
    expect(part.id).toBe('om_in_thread')
    expect('thread' in part).toBe(false)
    expect(part.referrer).toMatchObject({
      chatType: 'group',
      chatId: 'oc_chat',
      messageId: 'om_in_thread',
    })
    // Directly replies without any GET /messages or listMessages call.
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/open-apis/im/v1/messages/om_root/reply' })
    expect(bodyOf(calls[0])).toEqual({
      msg_type: 'post',
      content: JSON.stringify(post.content),
      reply_in_thread: true,
    })
  })

  it('sends into a Thread Chat with a quote by replying to ctx.quote in thread with zero extra API calls', async () => {
    const { bot, calls } = await mount({
      '/open-apis/im/v1/messages/om_quoted/reply': () =>
        Response.json({ code: 0, data: { message_id: 'om_reply_q', root_id: 'om_root', thread_id: 'omt_1' } }),
    })
    const threadTarget: Target = { chat: createThreadChat(group.chat, 'om_root') }
    const part = await bot.sendPayload(post, threadTarget, send(0, {}, 'om_quoted'))
    expect(part.id).toBe('om_reply_q')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/open-apis/im/v1/messages/om_quoted/reply' })
    expect(bodyOf(calls[0])).toEqual({
      msg_type: 'post',
      content: JSON.stringify(post.content),
      reply_in_thread: true,
    })
  })

  it('keeps all parts of a multi-part send inside the Thread Chat with zero extra API calls', async () => {
    let seq = 0
    const { bot, calls } = await mount({
      '/open-apis/im/v1/messages/om_quoted/reply': () =>
        Response.json({ code: 0, data: { message_id: `om_part_${++seq}`, root_id: 'om_root', thread_id: 'omt_1' } }),
      '/open-apis/im/v1/messages/om_root/reply': () =>
        Response.json({ code: 0, data: { message_id: `om_part_${++seq}`, root_id: 'om_root', thread_id: 'omt_1' } }),
    })
    const threadTarget: Target = { chat: createThreadChat(group.chat, 'om_root') }
    const part0 = await bot.sendPayload(post, threadTarget, send(0, { idempotencyKey: 'mp-1' }, 'om_quoted'))
    const part1 = await bot.sendPayload(post, threadTarget, { index: 1, options: { idempotencyKey: 'mp-1' }, previous: [part0] })

    expect(part0.id).toBe('om_part_1')
    expect(part1.id).toBe('om_part_2')
    expect(calls.map(call => `${call.method} ${call.path}`)).toEqual([
      'POST /open-apis/im/v1/messages/om_quoted/reply',
      'POST /open-apis/im/v1/messages/om_root/reply',
    ])
    expect(bodyOf(calls[0])).toMatchObject({ reply_in_thread: true })
    expect(bodyOf(calls[1])).toMatchObject({ reply_in_thread: true })
    expect(bodyOf(calls[0]).uuid).not.toBe(bodyOf(calls[1]).uuid)
  })

  it('refuses invalid thread chat targets with PlatformError(invalid, published: no) before any API call', async () => {
    const { bot, calls } = await mount()
    const invalidTargets: Target[] = [
      { chat: { id: 'oc_chat#om_root', type: 'thread' } },
      { chat: { id: 'oc_chat#', type: 'thread', parent: group.chat, rootMessageId: '   ' } },
      { chat: { id: 'ou_user#om_root', type: 'thread', parent: { id: 'ou_user', type: 'direct' }, rootMessageId: 'om_root' } },
    ]
    for (const target of invalidTargets) {
      await expect(bot.sendPayload(post, target, send())).rejects.toMatchObject({
        kind: 'invalid',
        published: 'no',
      })
    }
    expect(calls).toHaveLength(0)
  })

  it('marks an HTTP 200 send answer missing data as published: unknown', async () => {
    const { bot } = await mount({
      '/open-apis/im/v1/messages': () => Response.json({ code: 0 }),
    })
    await expect(bot.sendPayload(post, group, send())).rejects.toMatchObject({
      published: 'unknown',
    })
  })
})

describe('sendPayload: failures', () => {
  it('refuses a payload that is not one request body', async () => {
    const { bot, calls } = await mount()
    await expect(bot.sendPayload('text', group, send())).rejects.toThrow(/request body/)
    await expect(bot.sendPayload({ content: {} }, group, send())).rejects.toThrow(/msg_type/)
    await expect(bot.sendPayload({ msg_type: 'post', content: 'x' }, group, send())).rejects.toThrow(/content object/)
    expect(calls).toHaveLength(0)
  })

  it('refuses an answer without a message id', async () => {
    const { bot } = await mount({
      '/open-apis/im/v1/messages': () => Response.json({ code: 0, data: {} }),
    })
    // The REST client already refuses an envelope without the key the caller cannot work without, so a part can
    // never be built from half an answer.
    const error = await sendMessagePayload(bot, post, group, send()).catch(error => error)
    expect(error).toBeInstanceOf(LarkApiError)
    expect(String(error.message)).toMatch(/without message id/)
  })
})

describe('editPayload', () => {
  it('edits a post with PUT', async () => {
    const { bot, calls } = await mount()
    await bot.editPayload(handle().parts[0]!, post, handle())
    const call = calls.find(entry => entry.path === '/open-apis/im/v1/messages/om_1')!
    expect(call.method).toBe('PUT')
    expect(bodyOf(call)).toEqual({ msg_type: 'post', content: JSON.stringify(post.content) })
  })

  it('edits a text message with PUT', async () => {
    const { bot, calls } = await mount()
    const text: LarkPayload = { msg_type: 'text', content: { text: 'hi' } }
    await editMessagePayload(bot, handle('text').parts[0]!, text, handle('text'))
    expect(calls[0]!.method).toBe('PUT')
    expect(bodyOf(calls[0])).toEqual({ msg_type: 'text', content: JSON.stringify({ text: 'hi' }) })
  })

  it('edits an inline card with PATCH', async () => {
    const { bot, calls } = await mount()
    const value = handle('card-inline')
    await editMessagePayload(bot, value.parts[0]!, { msg_type: 'interactive', content: card }, value)
    const call = calls.find(entry => entry.path === '/open-apis/im/v1/messages/om_1')!
    expect(call.method).toBe('PATCH')
    // The patch route carries the card JSON only, never a `msg_type`.
    expect(bodyOf(call)).toEqual({ content: JSON.stringify(card) })
  })

  it('refuses to edit a media message (text, post and card only)', async () => {
    const { bot, calls } = await mount()
    const error = await editMessagePayload(bot, handle('file').parts[0]!, { msg_type: 'file', content: { file_key: 'k' } }, handle('file'))
      .catch(error => error)
    expect(error).toBeInstanceOf(PlatformError)
    expect(error.kind).toBe('invalid')
    expect(calls).toHaveLength(0)
  })
})

describe('deletePart', () => {
  it('recalls the platform message', async () => {
    const { bot, calls } = await mount()
    await bot.deletePart(handle().parts[0]!, handle())
    const call = calls.find(entry => entry.path === '/open-apis/im/v1/messages/om_1')!
    expect(call.method).toBe('DELETE')
    expect(call.body).toBeUndefined()
  })

  it('surfaces a platform failure so the core can report it', async () => {
    const { bot } = await mount({
      '/open-apis/im/v1/messages/om_1': () => Response.json({ code: 230002, msg: 'no recall' }, { status: 400 }),
    })
    await expect(deleteSentPart(bot, handle().parts[0]!, handle())).rejects.toThrow(/answered 400/)
  })
})

describe('partKindOf', () => {
  it('names the kind of every payload a mode produces', () => {
    expect(partKindOf(post)).toBe('post')
    expect(partKindOf({ msg_type: 'text', content: { text: 'x' } })).toBe('text')
    expect(partKindOf({ msg_type: 'interactive', content: card })).toBe('card-inline')
    expect(partKindOf({ msg_type: 'file', content: { file_key: 'k' } })).toBe('file')
    expect(partKindOf({ msg_type: 'audio', content: { file_key: 'k' } })).toBe('audio')
    expect(partKindOf({ msg_type: 'media', content: { file_key: 'k' } })).toBe('media')
    expect(partKindOf({ msg_type: 'image', content: { image_key: 'k' } })).toBe('image')
  })
})

describe('SentPart referrer', () => {
  it('records the enclosing parent chat on LarkReferrer when sending into a Thread Chat under a topic parent', async () => {
    const { bot } = await mount({
      '/open-apis/im/v1/messages/om_root/reply': () => Response.json({
        code: 0,
        data: { message_id: 'om_reply_1', thread_id: 'omt_new_1', root_id: 'om_root' },
      }),
    })
    const threadTarget: Target = { chat: createThreadChat({ id: 'oc_topic', type: 'topic' }, 'om_root') }
    const part = await sendMessagePayload(
      bot,
      { msg_type: 'text', content: { text: 'hello' } },
      threadTarget,
      { index: 0, options: {}, previous: [] },
    )
    expect('thread' in part).toBe(false)
    expect(part.referrer).toEqual({
      receivedAt: part.time,
      chatType: 'topic',
      chatId: 'oc_topic',
      messageId: 'om_reply_1',
    })
  })
})
