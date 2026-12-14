/**
 * Outbound sender: active-source admission, durable receipts (confirmed / failed / uncertain / partial, never an
 * automatic resend), own-message attribution, quote targets (including Thread Chat → parent root), streams and
 * receipt bounds.
 */
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  Bot, createRenderReport, createThreadChat, directive, EXPRESSIVE_DIRECTIVE, h, normalize, PartialSendError,
  PlatformError, splitDirectives, StreamAbortError, StreamLimitError, toText, type Fragment,
  type MessageHandle, type MessageStream, type SendOptions, type SendResult, type Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import { createTextMode, mountFakeAdapter, type FakeAdapter } from '@deepseek-ai/cordis-plugin-im-core/src/testing.ts'
import { SessionId } from '@deepseek-ai/dsh-session'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import {
  ImChatKey, ImMessageKey, ImSourceId, splitKey, type ImConfig, type ImMessage, type ImPublishContext,
  type ImPublishResult, type ImSourceConfig,
} from '../src/api.ts'
import { Config, SourceConfig } from '../src/config.ts'
import { ImError } from '../src/error.ts'
import { TRUNCATION_NOTICE } from '../src/fit.ts'
import { admitsChat } from '../src/intake.ts'
import { parseMarkdown } from '../src/markdown.ts'
import { ImSender, operationId, type StoredReceipt } from '../src/send.ts'
import { ImStore, type ImMessageDraft } from '../src/store.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const CHAT = ImChatKey('fake:bot', 'chat')
const STUB_CHAT = ImChatKey('stub:bot', 'chat')

/**
 * A platform that answers however one scenario needs (timeouts, partial sends, empty handles). It is a real
 * {@link Bot}, so the send funnel's registry lookup finds it; every publication answer is scripted by the test.
 */
class StubBot extends Bot {
  readonly sends: { target: Target; content: Fragment; options: SendOptions }[] = []
  answer: (call: { target: Target; content: Fragment; options: SendOptions }) => Promise<SendResult> = async call =>
    stubResult(call.target, call.content, ['stub-1'])

  constructor(ctx: Context) {
    super(ctx, undefined, { id: 'stub:bot', platform: 'stub' })
  }

  override send(target: Target, content: Fragment, options: SendOptions): Promise<SendResult> {
    this.sends.push({ target, content, options })
    return this.answer({ target, content, options })
  }

  override stream(): MessageStream {
    throw new Error('the stub bot does not stream')
  }
}

/** One `SendResult` of the stub bot. */
function stubResult(target: Target, content: Fragment, parts: readonly string[]): SendResult {
  return { handle: handleOf('stub:bot', target, content, parts), report: createRenderReport() }
}

/** A handle the core could have produced for one logical message. */
function handleOf(bot: string, target: Target, content: Fragment, parts: readonly string[]): MessageHandle {
  return {
    bot, target, mode: 'text', parts: parts.map(id => ({ id, kind: 'text', time: 1 })), createdAt: 1, edits: 0,
    content: normalize(splitDirectives(content).content),
  }
}

interface Harness {
  ctx: Context
  bot: FakeAdapter
  stub: StubBot
  store: ImStore
  sender: ImSender
  pool: MemoryMediaPool
  /** The admission rules the sender re-verifies a chat against, by id; tests withdraw, narrow, or replace them. */
  rules: Map<string, ImSourceConfig>
}

/** A FakeAdapter plus a stub bot, a real store over an in-memory domain and a sender over both. */
async function boot(
  options: {
    config?: Partial<ImConfig>
    pool?: MemoryMediaPool
    /** The announcement the receipt waits for, standing in for the `send` listener that stores the own message. */
    announced?: (key: ImMessageKey) => Promise<ImMessage | undefined>
  } = {},
): Promise<Harness> {
  const pool = options.pool ?? new MemoryMediaPool()
  const { ctx, bot } = await mountFakeAdapter({ modes: { text: createTextMode() }, selfId: 'bot-user' })
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  const stub = new StubBot(ctx)
  ctx.bots.push(stub)
  const config = Config({ retryIntervalMs: 60_000, ...options.config })
  const store = new ImStore(ctx, config)
  await store.start()
  await store.touchChat({ key: CHAT, bot: 'fake:bot', ref: { id: 'chat', type: 'group' }, source: ImSourceId('team') })
  await store.touchChat({
    key: STUB_CHAT, bot: 'stub:bot', ref: { id: 'chat', type: 'group' }, source: ImSourceId('stub-team'),
  })
  const rules = new Map([
    { id: 'team', bot: 'fake:bot', writable: true },
    { id: 'stub-team', bot: 'stub:bot', writable: true },
    { id: 'qq-team', bot: 'qq:404', writable: true },
  ].map(rule => [rule.id, SourceConfig(rule)]))
  const sender = new ImSender(ctx, config, {
    store,
    admittingSource: (botId, ref) => [...rules.values()].find(rule => admitsChat(rule, botId, ref)),
    ...options.announced === undefined ? {} : { announced: options.announced },
  })
  await sender.start()
  return { ctx, bot, stub, store, sender, pool, rules }
}

/** The receipts table as it sits on the (shared) medium — every boot of one pool sees it. */
function receiptsOf(pool: MemoryMediaPool): Map<string, StoredReceipt> {
  const table = pool.media.get('im_receipts')?.tables.get('receipts')
  if (table === undefined) throw new Error('no receipts were persisted')
  return table as Map<string, StoredReceipt>
}

/** Rewrite one stored receipt the way a crash or a hand-edited state leaves it. */
function tamper(pool: MemoryMediaPool, id: string, edit: (receipt: StoredReceipt) => StoredReceipt): void {
  const table = receiptsOf(pool)
  const receipt = table.get(id)
  if (receipt === undefined) throw new Error(`no receipt ${id}`)
  table.set(id, edit(receipt))
}

/** An own message draft, as the intake listener stores one after a publication. */
function ownDraft(key: ImMessageKey, chat: ImChatKey = CHAT): ImMessageDraft {
  return {
    key,
    chat: {
      key: chat,
      bot: splitKey(chat).bot,
      ref: { id: splitKey(chat).id, type: 'group' },
      source: ImSourceId(chat === STUB_CHAT ? 'stub-team' : 'team'),
    },
    sender: { id: 'bot-user', isBot: true, self: true },
    content: normalize(h.text('hello')),
    text: 'hello',
    mentions: { self: false, all: false, users: [] },
    addressed: false,
    time: 10,
    via: 'self',
  }
}

/** An inbound draft that carries the referrer its adapter decoded (QQ passive key / Lark thread placement). */
function inboundDraft(key: ImMessageKey, referrer: unknown, chat: ImChatKey = CHAT): ImMessageDraft {
  return { ...ownDraft(key, chat), sender: { id: 'user-1', self: false }, addressed: true, via: 'platform', referrer }
}

describe('ImSender.send', () => {
  it('sends without an operation id and records no receipt', async () => {
    const { bot, sender, pool } = await boot()
    const result = await sender.send(CHAT, h.text('hello'))
    expect(result.status).toBe('confirmed')
    expect(result.handle?.parts[0]?.id).toBeTruthy()
    expect(bot.operations.filter(operation => operation.op === 'send')).toHaveLength(1)
    expect(pool.media.get('im_receipts')?.tables.get('receipts')?.size ?? 0).toBe(0)
    // No receipt ⇒ nothing deduplicates the call: the same content goes out again.
    await sender.send(CHAT, h.text('hello'))
    expect(bot.operations.filter(operation => operation.op === 'send')).toHaveLength(2)
  })

  it('records a receipt, attributes the own message and replays it without sending again', async () => {
    const { bot, sender, store, pool } = await boot()
    const sessionId = SessionId('im-session')
    const first = await sender.send(CHAT, h.text('hello'), { operationId: 'op-1', session: sessionId })
    expect(first.status).toBe('confirmed')
    expect(first.message).toBeUndefined()
    const partId = bot.operations[0]?.part?.id ?? ''
    expect(sender.sessionOf(ImMessageKey('fake:bot', partId))).toBe(sessionId)
    expect(sender.sessionOf(ImMessageKey('fake:bot', 'unknown'))).toBeUndefined()
    expect(receiptsOf(pool).get('op-1')).toMatchObject({
      chat: CHAT, session: sessionId, status: 'confirmed', message: ImMessageKey('fake:bot', partId),
    })

    // The intake listener stores the own message; a replay then names it.
    await store.put(ownDraft(ImMessageKey('fake:bot', partId)), 'none')
    const replay = await sender.send(CHAT, h.text('hello'), { operationId: 'op-1', session: sessionId })
    expect(replay.status).toBe('confirmed')
    expect(replay.message?.key).toBe(ImMessageKey('fake:bot', partId))
    expect(replay.handle).toBeUndefined()
    expect(bot.operations.filter(operation => operation.op === 'send')).toHaveLength(1)
  })

  it('refuses a reused operation id with different content', async () => {
    const { sender } = await boot()
    await sender.send(CHAT, h.text('hello'), { operationId: 'op-1' })
    await expect(sender.send(CHAT, h.text('other'), { operationId: 'op-1' }))
      .rejects.toThrow(/already used for a different publication/)
  })

  it('replays pre-upgrade v1 im_receipts records using the legacy 3-element digest without conflict', async () => {
    const first = await boot()
    await first.sender.send(CHAT, h.text('seed'), { operationId: 'op-seed' })
    await first.sender.dispose()

    const plainContent = h.text('legacy hello')
    const quoteKey = ImMessageKey('fake:bot', 'm9')
    const quotedContent = h.text('legacy reply')
    const quotedEnvelope = h('message', h('quote', { id: 'm9' }), quotedContent)
    const quotedMessage = h('message', h.text('legacy message reply'))
    const quotedMessageEnvelope = { ...quotedMessage, children: [h('quote', { id: 'm9' }), ...quotedMessage.children] }
    const quotedString = 'legacy string reply'
    const quotedStringEnvelope = h('message', h('quote', { id: 'm9' }), quotedString)
    const legacyDigest = (content: Fragment, quote: ImMessageKey | null): string =>
      createHash('sha256').update(JSON.stringify([content, quote, null])).digest('hex')

    const table = receiptsOf(first.pool)
    table.set('op-v1-plain', {
      chat: CHAT,
      digest: legacyDigest(plainContent, null),
      status: 'confirmed',
      message: ImMessageKey('fake:bot', 'm-old-1'),
      createdAt: 1000,
    })
    table.set('op-v1-quoted', {
      chat: CHAT,
      digest: legacyDigest(quotedEnvelope, quoteKey),
      status: 'confirmed',
      message: ImMessageKey('fake:bot', 'm-old-2'),
      createdAt: 1001,
    })
    table.set('op-v1-quoted-msg', {
      chat: CHAT,
      digest: legacyDigest(quotedMessageEnvelope, quoteKey),
      status: 'confirmed',
      message: ImMessageKey('fake:bot', 'm-old-3'),
      createdAt: 1002,
    })
    table.set('op-v1-quoted-str', {
      chat: CHAT,
      digest: legacyDigest(quotedStringEnvelope, quoteKey),
      status: 'confirmed',
      message: ImMessageKey('fake:bot', 'm-old-4'),
      createdAt: 1003,
    })

    const second = await boot({ pool: first.pool })
    await second.store.put(inboundDraft(quoteKey, undefined), 'none')
    await second.store.put(ownDraft(ImMessageKey('fake:bot', 'm-old-1')), 'none')
    await second.store.put(ownDraft(ImMessageKey('fake:bot', 'm-old-2')), 'none')
    await second.store.put(ownDraft(ImMessageKey('fake:bot', 'm-old-3')), 'none')
    await second.store.put(ownDraft(ImMessageKey('fake:bot', 'm-old-4')), 'none')

    const plainReplay = await second.sender.send(CHAT, plainContent, { operationId: 'op-v1-plain' })
    expect(plainReplay.status).toBe('confirmed')
    expect(plainReplay.message?.key).toBe(ImMessageKey('fake:bot', 'm-old-1'))

    const quotedReplay = await second.sender.send(CHAT, quotedContent, { operationId: 'op-v1-quoted', quote: quoteKey })
    expect(quotedReplay.status).toBe('confirmed')
    expect(quotedReplay.message?.key).toBe(ImMessageKey('fake:bot', 'm-old-2'))

    const quotedMsgReplay = await second.sender.send(CHAT, quotedMessage, {
      operationId: 'op-v1-quoted-msg',
      quote: quoteKey,
    })
    expect(quotedMsgReplay.status).toBe('confirmed')
    expect(quotedMsgReplay.message?.key).toBe(ImMessageKey('fake:bot', 'm-old-3'))

    const quotedStrReplay = await second.sender.send(CHAT, quotedString, {
      operationId: 'op-v1-quoted-str',
      quote: quoteKey,
    })
    expect(quotedStrReplay.status).toBe('confirmed')
    expect(quotedStrReplay.message?.key).toBe(ImMessageKey('fake:bot', 'm-old-4'))
    expect(second.bot.operations.filter(operation => operation.op === 'send')).toHaveLength(0)
  })

  it('reads a crash-pending receipt as uncertain and never resends it', async () => {
    const first = await boot()
    await first.sender.send(CHAT, h.text('hello'), { operationId: 'op-pending' })
    await first.sender.send(CHAT, h.text('again'), { operationId: 'op-bare' })
    await first.sender.dispose()
    tamper(first.pool, 'op-pending', receipt => ({ ...receipt, status: 'pending' }))
    tamper(first.pool, 'op-bare', receipt => ({ ...receipt, status: 'pending' }))

    const second = await boot({ pool: first.pool })
    const pendingMessage = receiptsOf(first.pool).get('op-pending')?.message as ImMessageKey
    await second.store.put(ownDraft(pendingMessage), 'none')
    const replay = await second.sender.send(CHAT, h.text('hello'), { operationId: 'op-pending' })
    expect(replay.status).toBe('uncertain')
    expect(replay.error).toMatch(/no durable receipt/)
    expect(replay.message?.key).toBe(pendingMessage)
    // A pending operation whose message is not in this process's store still reads as uncertain.
    const bare = await second.sender.send(CHAT, h.text('again'), { operationId: 'op-bare' })
    expect(bare.status).toBe('uncertain')
    expect(bare.message).toBeUndefined()
    expect(second.bot.operations.filter(operation => operation.op === 'send')).toHaveLength(0)
  })

  it('applies the quote envelope', async () => {
    const { bot, sender, store } = await boot()
    await store.put(inboundDraft(ImMessageKey('fake:bot', 'm9'), undefined), 'none')
    await sender.send(CHAT, h.text('hello'), { quote: ImMessageKey('fake:bot', 'm9') })
    expect(bot.operations[0]?.payload).toMatchObject({ quote: 'm9' })
  })

  it('runs im/publish around single send: expands <markdown>, mutates content/directives, preserves quote, and exposes handle after next()', async () => {
    const { ctx, stub, sender, store } = await boot()
    await store.put(inboundDraft(ImMessageKey('stub:bot', 'm9'), undefined, STUB_CHAT), 'none')
    const observed: {
      hasMarkdown: boolean
      chat: string
      chatBot: string
      final: boolean
      afterHandle?: string | undefined
    }[] = []
    ctx.on('im/publish', async (publishCtx, next) => {
      observed.push({
        hasMarkdown: JSON.stringify(publishCtx.content).includes('"type":"markdown"'),
        chat: publishCtx.chat,
        chatBot: publishCtx.chatInfo.bot,
        final: publishCtx.final,
      })
      publishCtx.directives.preferExpressiveMode = true
      publishCtx.content = h('message', directive(EXPRESSIVE_DIRECTIVE, true), h('p', h.text('polished')))
      const res = await next()
      observed[0]!.afterHandle = res.handle?.parts[0]?.id
      return res
    })
    const result = await sender.send(STUB_CHAT, h.markdown('**raw**'), { quote: ImMessageKey('stub:bot', 'm9') })
    expect(result.status).toBe('confirmed')
    expect(observed).toEqual([{
      hasMarkdown: false,
      chat: STUB_CHAT,
      chatBot: 'stub:bot',
      final: true,
      afterHandle: 'stub-1',
    }])
    expect(JSON.stringify(stub.sends[0]?.content)).toContain('polished')
    expect(JSON.stringify(stub.sends[0]?.content)).not.toContain('raw')
    expect(JSON.stringify(stub.sends[0]?.content)).toContain('"quote"')
    expect(JSON.stringify(stub.sends[0]?.content)).toContain('prefer-expressive-mode')

    // When content already contains a `<quote>`, assembleContent does not duplicate it.
    const dupRes = await sender.send(STUB_CHAT, h('message', h('quote', { id: 'm9' }), h('p', 'ok')), {
      quote: ImMessageKey('stub:bot', 'm9'),
    })
    expect(dupRes.status).toBe('confirmed')
    // Without a quote, listener-injected `<meta>` directives are still extracted and re-applied cleanly.
    const unquotedMeta = await sender.send(STUB_CHAT, h.text('plain-no-quote'))
    expect(unquotedMeta.status).toBe('confirmed')
    expect(sender.target(STUB_CHAT)).toEqual({ chat: { id: 'chat', type: 'group' } })
  })

  it('publishes nothing when im/publish drops a single send, and records the drop', async () => {
    const { ctx, stub, sender, pool } = await boot()
    ctx.on('im/publish', async () => ({ status: 'failed', dropped: true, error: 'too similar' }))
    const result = await sender.send(STUB_CHAT, h.text('again'), { operationId: 'op-drop' })
    expect(result).toEqual({ status: 'failed', dropped: true, error: 'too similar' })
    expect(stub.sends).toHaveLength(0)
    expect(receiptsOf(pool).get('op-drop')).toMatchObject({ status: 'failed', error: 'too similar' })

    // Without an operation id the drop is reported the same way and leaves no receipt.
    const unreceipted = await sender.send(STUB_CHAT, h.text('again'))
    expect(unreceipted).toEqual({ status: 'failed', dropped: true, error: 'too similar' })
    expect(stub.sends).toHaveLength(0)
    expect(receiptsOf(pool).size).toBe(1)
  })

  it('does not re-run im/publish on a replayed operation and keeps the caller digest', async () => {
    const { ctx, stub, sender } = await boot()
    let calls = 0
    ctx.on('im/publish', async (publishCtx, next) => {
      calls += 1
      publishCtx.content = h('message', h('p', h.text(`variant ${calls}`)))
      return await next()
    })
    await sender.send(STUB_CHAT, h.text('hello'), { operationId: 'op-rw' })
    const replay = await sender.send(STUB_CHAT, h.text('hello'), { operationId: 'op-rw' })
    expect(replay.status).toBe('confirmed')
    expect(calls).toBe(1)
    expect(stub.sends).toHaveLength(1)
  })

  it('recovers when an im/publish listener throws before or after next(), and settles invalid content as failed', async () => {
    const { ctx, stub, sender, pool } = await boot()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})

    const offBefore = ctx.on('im/publish', async (publishCtx) => {
      publishCtx.content = h('message', h('p', h.text('half done')))
      throw new Error('rewriter offline')
    })
    const beforeRes = await sender.send(STUB_CHAT, h.text('hello'))
    expect(beforeRes.status).toBe('confirmed')
    expect(JSON.stringify(stub.sends[0]?.content)).toContain('hello')
    expect(warn.mock.calls.some(([fmt]) => String(fmt).includes('IM publish listener failed'))).toBe(true)
    offBefore()

    // A listener throwing AFTER `await next()` must preserve the confirmed result without double-sending.
    ctx.on('im/publish', async (_publishCtx, next) => {
      await next()
      throw new Error('post-hook boom')
    })
    const afterRes = await sender.send(STUB_CHAT, h.text('after-ok'))
    expect(afterRes.status).toBe('confirmed')
    expect(afterRes.handle?.parts[0]?.id).toBe('stub-1')
    expect(stub.sends).toHaveLength(2)

    // Invalid Satori markup settles as failed without leaving a pending receipt.
    const bad = await sender.send(STUB_CHAT, h('bad-tag' as never), {
      operationId: 'op-invalid-tree',
    })
    expect(bad.status).toBe('failed')
    expect(receiptsOf(pool).get('op-invalid-tree')?.status).toBe('failed')
    warn.mockRestore()
  })

  it('allows a thread chat to send and quote its parent rootMessage, while rejecting non-root parent messages', async () => {
    const { bot, sender, store } = await boot()
    const parentRef = { id: 'chat', type: 'group' as const }
    const threadRef = createThreadChat(parentRef, 'om_root')
    const threadKey = ImChatKey('fake:bot', threadRef.id)
    const rootRef = { messageId: 'om_root', threadId: 'omt_1' }
    await store.touchChat({
      key: threadKey,
      bot: 'fake:bot',
      ref: threadRef,
      parent: CHAT,
      rootMessage: ImMessageKey('fake:bot', 'om_root'),
      source: ImSourceId('team'),
    })
    const root = await store.put(inboundDraft(ImMessageKey('fake:bot', 'om_root'), rootRef, CHAT), 'none')
    const nonRoot = await store.put(inboundDraft(ImMessageKey('fake:bot', 'om_other'), undefined, CHAT), 'none')

    const sent = await sender.send(threadKey, h.text('in thread'), { quote: root.key })
    expect(sent.status).toBe('confirmed')
    expect(bot.operations.at(-1)?.target).toEqual({ chat: threadRef, referrer: rootRef })
    expect(bot.operations.at(-1)?.payload).toMatchObject({ quote: 'om_root' })

    const stream = await sender.stream(threadKey, { quote: root.key })
    const streamed = await stream.close(h.text('streamed in thread'))
    expect(streamed.handle.target).toEqual({ chat: threadRef, referrer: rootRef })

    // Quoting a non-root message in the parent chat is still rejected.
    await expect(sender.send(threadKey, h.text('nope'), { quote: nonRoot.key }))
      .rejects.toMatchObject({ code: 'access' })
    await expect(sender.stream(threadKey, { quote: nonRoot.key }))
      .rejects.toMatchObject({ code: 'access' })
  })

  it('marks a platform refusal as failed and replays that verdict', async () => {
    const { bot, sender } = await boot()
    bot.failNext('send', new PlatformError('permission', 'the bot may not post here', { published: 'no' }))
    const result = await sender.send(CHAT, h.text('hello'), { operationId: 'op-failed' })
    expect(result.status).toBe('failed')
    expect(result.error).toMatch(/refused the publication: the bot may not post here/)
    expect(bot.operations.filter(operation => operation.op === 'send')).toHaveLength(1)
    const replay = await sender.send(CHAT, h.text('hello'), { operationId: 'op-failed' })
    expect(replay.status).toBe('failed')
    expect(replay.error).toBe(result.error)
    expect(bot.operations.filter(operation => operation.op === 'send')).toHaveLength(1)
  })

  it('marks a transport failure as uncertain', async () => {
    const { bot, sender } = await boot()
    bot.failNext('send', new Error('connection reset'), { times: 3 })
    const result = await sender.send(CHAT, h.text('hello'))
    expect(result.status).toBe('uncertain')
    expect(result.error).toMatch(/connection reset/)
    expect(bot.operations.filter(operation => operation.op === 'send' && operation.error === undefined))
      .toHaveLength(0)
  })

  it('keeps a confirmed publication when storing its own message fails', async () => {
    // The platform answered; only this host's copy of the message could not be written.
    const { sender } = await boot({ announced: async () => { throw new Error('im_messages is full') } })
    const result = await sender.send(CHAT, h.text('hello'))
    expect(result.status).toBe('confirmed')
    expect(result.handle?.parts[0]?.id).toBeDefined()
    expect(result.message).toBeUndefined()
  })

  it('marks a partial publication as partial', async () => {
    const { sender, stub } = await boot()
    const sessionId = SessionId('im-session')
    stub.answer = async ({ target, content }) => {
      throw new PartialSendError(
        handleOf('stub:bot', target, content, ['part-0']), new Error('second part failed'), createRenderReport(),
      )
    }
    const result = await sender.send(STUB_CHAT, h.text('hello'), { session: sessionId })
    expect(result.status).toBe('partial')
    expect(result.handle?.parts.map(part => part.id)).toEqual(['part-0'])
    expect(result.report).toBeDefined()
    expect(result.error).toBe('second part failed')
    expect(sender.sessionOf(ImMessageKey('stub:bot', 'part-0'))).toBe(sessionId)
  })

  it('marks a partial publication without a render report as partial', async () => {
    const { sender, stub } = await boot()
    stub.answer = async ({ target, content }) => {
      throw new PartialSendError(handleOf('stub:bot', target, content, ['part-1']), new Error('mid part failed'))
    }
    const result = await sender.send(STUB_CHAT, h.text('hello'))
    expect(result.status).toBe('partial')
    expect(result.report).toBeUndefined()
    expect(result.error).toBe('mid part failed')
  })

  it('marks a publication whose platform answer carried no message id as confirmed without a message', async () => {
    const { sender, stub } = await boot()
    stub.answer = async ({ target, content }) => stubResult(target, content, [])
    const result = await sender.send(STUB_CHAT, h.text('hello'), { operationId: 'op-empty' })
    expect(result.status).toBe('confirmed')
    expect(result.message).toBeUndefined()
  })

  it('names the stored own message of a live publication', async () => {
    const { sender, stub, store } = await boot()
    stub.answer = async ({ target, content }) => stubResult(target, content, ['known-1'])
    await store.put(ownDraft(ImMessageKey('stub:bot', 'known-1'), STUB_CHAT), 'none')
    const result = await sender.send(STUB_CHAT, h.text('hello'))
    expect(result.message?.key).toBe(ImMessageKey('stub:bot', 'known-1'))
  })

  it('waits for the announcement that stores the own message', async () => {
    let announced: Promise<ImMessage | undefined> = Promise.resolve(undefined)
    const { sender, stub, store } = await boot({ announced: () => announced })
    stub.answer = async ({ target, content }) => stubResult(target, content, ['late-1'])
    // The `send` listener writes the record after the platform has answered, which is exactly what the receipt races.
    announced = (async () => {
      await new Promise((resolve) => { setTimeout(resolve, 5) })
      return await store.put(ownDraft(ImMessageKey('stub:bot', 'late-1'), STUB_CHAT), 'none')
    })()

    const result = await sender.send(STUB_CHAT, h.text('hello'))
    expect(result.status).toBe('confirmed')
    expect(result.message?.key).toBe(ImMessageKey('stub:bot', 'late-1'))
    expect(result.message?.seq).toBe(1)
  })

  it('reports a rejection that is not an Error as its text', async () => {
    const { sender, stub } = await boot()
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- the non-Error rejection is the scenario.
    stub.answer = () => Promise.reject('platform vanished')
    const result = await sender.send(STUB_CHAT, h.text('hello'))
    expect(result.status).toBe('uncertain')
    expect(result.error).toBe('platform vanished')
  })

  it('reports an outcome that could not be saved as uncertain', async () => {
    const { ctx, sender, stub, pool } = await boot()
    const logged = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
    stub.answer = async ({ target, content }) => {
      pool.failNextWrites = 1
      return stubResult(target, content, ['part-0'])
    }
    const result = await sender.send(STUB_CHAT, h.text('hello'), { operationId: 'op-unsaved' })
    expect(result.status).toBe('uncertain')
    expect(result.error).toMatch(/no durable receipt/)
    expect(receiptsOf(pool).get('op-unsaved')?.status).toBe('pending')
    expect(logged).toHaveBeenCalled()
    logged.mockRestore()
  })

  it('serializes two publications of one operation id', async () => {
    const { bot, sender } = await boot()
    const [first, second] = await Promise.all([
      sender.send(CHAT, h.text('hello'), { operationId: 'op-race' }),
      sender.send(CHAT, h.text('hello'), { operationId: 'op-race' }),
    ])
    expect(first.status).toBe('confirmed')
    expect(second.status).toBe('confirmed')
    expect(bot.operations.filter(operation => operation.op === 'send')).toHaveLength(1)
  })

  it('marks a strict render rejection as failed', async () => {
    const { bot, sender } = await boot()
    const result = await sender.send(CHAT, h('p', h('b', 'bold')), { strict: true, operationId: 'op-strict' })
    expect(result.status).toBe('failed')
    expect(result.report?.degraded.length).toBeGreaterThan(0)
    expect(bot.operations.filter(operation => operation.op === 'send')).toHaveLength(0)
  })

  it('marks a timed-out publication as uncertain', async () => {
    const { sender, stub } = await boot({ config: { send: { maxMediaBytes: 1024, operationTimeoutMs: 10 } } })
    stub.answer = ({ options }) => new Promise((_resolve, reject) => {
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- the exact abort reason is the rejection.
      options.signal?.addEventListener('abort', () => { reject(options.signal?.reason) }, { once: true })
    })
    const result = await sender.send(STUB_CHAT, h.text('hello'), { signal: new AbortController().signal })
    expect(result.status).toBe('uncertain')
    expect(result.error).toMatch(/did not finish in time/)
  })

  it('marks a cancelled publication as failed before dispatch', async () => {
    const { sender, stub } = await boot()
    const result = await sender.send(STUB_CHAT, h.text('hello'), { signal: AbortSignal.abort(new Error('gone')) })
    expect(result.status).toBe('failed')
    expect(result.error).toMatch(/cancelled before dispatch/)
    expect(stub.sends).toHaveLength(0)
  })

  it('forwards full operationIds as distinct idempotency keys even when they share a long prefix', async () => {
    const { sender, stub } = await boot()
    const opFirst = 'session-commands:reply:lark:cli_example|om_first'
    const opSecond = 'session-commands:reply:lark:cli_example|om_second'
    expect(opFirst.slice(0, 32)).toBe(opSecond.slice(0, 32))

    await sender.send(STUB_CHAT, h.text('stopped 1'), { operationId: opFirst })
    await sender.send(STUB_CHAT, h.text('nothing running'), { operationId: opSecond })
    await sender.send(STUB_CHAT, h.text('explicit'), { operationId: 'op-explicit', idempotencyKey: 'caller-key' })

    expect(stub.sends.map(call => call.options.idempotencyKey)).toEqual([opFirst, opSecond, 'caller-key'])
  })

  it('refuses a chat that was never admitted', async () => {
    const { sender } = await boot()
    await expect(sender.send(ImChatKey('fake:bot', 'elsewhere'), h.text('hello')))
      .rejects.toThrow(ImError)
  })

  it('refuses a chat whose bot is not mounted', async () => {
    const { sender, store } = await boot()
    const chat = ImChatKey('qq:404', 'chat')
    await store.touchChat({ key: chat, bot: 'qq:404', ref: { id: 'chat', type: 'group' }, source: ImSourceId('qq-team') })
    await expect(sender.send(chat, h.text('hello'))).rejects.toThrow(/No bot qq:404 is mounted/)
  })
})

describe('ImSender attribution and active-source admission', () => {
  it('treats options.session as pure attribution without enforcing session write bindings', async () => {
    const { sender } = await boot()
    const stranger = SessionId('unhosted-session')
    const sent = await sender.send(CHAT, h.text('hello'), { session: stranger })
    expect(sent.status).toBe('confirmed')
    const partId = sent.handle?.parts[0]?.id ?? ''
    expect(sender.sessionOf(ImMessageKey('fake:bot', partId))).toBe(stranger)

    const stream = await sender.stream(CHAT, { session: stranger })
    const closed = await stream.close(h.text('streamed'))
    expect(sender.sessionOf(ImMessageKey('fake:bot', closed.handle.parts[0]!.id))).toBe(stranger)
  })

  it('re-checks active sources by (bot, chat) so historical StoredChat.source IDs survive migration', async () => {
    const { sender, store, rules } = await boot()
    const threadRef = createThreadChat({ id: 'chat', type: 'group' }, 'om_root')
    const threadKey = ImChatKey('fake:bot', threadRef.id)
    await store.touchChat({
      key: threadKey,
      bot: 'fake:bot',
      ref: threadRef,
      parent: CHAT,
      rootMessage: ImMessageKey('fake:bot', 'om_root'),
      source: ImSourceId('team'),
    })

    // Remove the historical `team` source and register a differently named source that admits `(fake:bot, chat)`.
    rules.delete('team')
    rules.set('im-connector:bot-1', SourceConfig({
      id: 'im-connector:bot-1', bot: 'fake:bot', chats: ['chat'], writable: true,
    }))

    await expect(sender.send(CHAT, h.text('after migration'))).resolves.toMatchObject({ status: 'confirmed' })
    await expect(sender.send(threadKey, h.text('thread after migration'))).resolves.toMatchObject({ status: 'confirmed' })
  })
})

describe('ImSender receipts', () => {
  it('evicts the oldest settled receipts to stay within maxRecords', async () => {
    const { bot, sender, pool } = await boot({ config: { maxRecords: 2 } })
    const sessionId = SessionId('im-session')
    const clock = vi.spyOn(Date, 'now')
    try {
      clock.mockReturnValue(1000)
      await sender.send(CHAT, h.text('one'), { operationId: 'op-a', session: sessionId })
      clock.mockReturnValue(2000)
      bot.failNext('send', new PlatformError('permission', 'nope', { published: 'no' }))
      await sender.send(CHAT, h.text('two'), { operationId: 'op-b' })
      const attributed = receiptsOf(pool).get('op-a')?.message
      expect(attributed).toBeTruthy()
      expect(sender.sessionOf(attributed as ImMessageKey)).toBe(sessionId)
      expect(receiptsOf(pool).get('op-b')?.message).toBeUndefined()

      clock.mockReturnValue(3000)
      await sender.send(CHAT, h.text('three'), { operationId: 'op-c' })
      expect([...receiptsOf(pool).keys()].sort()).toEqual(['op-b', 'op-c'])
      // The evicted receipt took its own-message attribution with it.
      expect(sender.sessionOf(attributed as ImMessageKey)).toBeUndefined()

      clock.mockReturnValue(4000)
      await sender.send(CHAT, h.text('four'), { operationId: 'op-d' })
      expect([...receiptsOf(pool).keys()].sort()).toEqual(['op-c', 'op-d'])
    } finally {
      clock.mockRestore()
    }
  })

  it('fails with capacity when every receipt is still pending', async () => {
    const { sender, pool } = await boot({ config: { maxRecords: 1 } })
    const stream = await sender.stream(CHAT, { operationId: 'op-open' })
    await expect(sender.send(CHAT, h.text('hello'), { operationId: 'op-next' }))
      .rejects.toThrow(/receipts are full of unresolved operations/)
    await stream.close(h.text('final'))
    await vi.waitFor(() => { expect(receiptsOf(pool).get('op-open')?.status).toBe('confirmed') })
  })

  it('refuses a publication after the sender was disposed', async () => {
    const { sender } = await boot()
    await sender.dispose()
    await expect(sender.send(CHAT, h.text('hello'), { operationId: 'op-late' }))
      .rejects.toThrow(/receipt store is not open/)
  })
})

describe('ImSender.stream', () => {
  it('applies the quote to every published state', async () => {
    const { bot, sender, store } = await boot()
    await store.put(inboundDraft(ImMessageKey('fake:bot', 'm9'), undefined), 'none')
    const sessionId = SessionId('im-session')
    const stream = await sender.stream(CHAT, {
      quote: ImMessageKey('fake:bot', 'm9'), operationId: 'op-quoted', session: sessionId,
    })
    expect(stream.strategy).toBe('final')
    expect(stream.state).toBe('idle')
    stream.update(h.text('partial'))
    const result = await stream.close(h.text('final'))
    expect(result.handle.parts).toHaveLength(1)
    expect(stream.handle).toBe(result.handle)
    expect(stream.state).toBe('closed')
    expect(await stream.done).toBe(result)
    expect(bot.operations.at(-1)?.payload).toMatchObject({ quote: 'm9', text: 'final' })
  })

  it('attributes an un-receipted stream to its publishing session on completion', async () => {
    const { sender } = await boot()
    const sessionId = SessionId('im-stream-no-op')
    const stream = await sender.stream(CHAT, { session: sessionId })
    stream.update(h.text('streaming'))
    const result = await stream.close(h.text('done'))
    const partId = result.handle.parts[0]!.id
    expect(sender.sessionOf(ImMessageKey('fake:bot', partId))).toBe(sessionId)
  })

  it('closes a quoted stream without a final state and aborts another one', async () => {
    const { sender, store } = await boot()
    const quote = ImMessageKey('fake:bot', 'm9')
    await store.put(inboundDraft(quote, undefined), 'none')
    const closed = await sender.stream(CHAT, { quote })
    closed.update(h.text('last'))
    expect((await closed.close()).handle.parts).toHaveLength(1)
    const aborted = await sender.stream(CHAT, { quote })
    aborted.update(h.text('some'))
    await aborted.abort({ reason: 'changed my mind' })
    await expect(aborted.done).rejects.toThrow(/aborted/)
  })

  it('closes a stream without a quote or a final state', async () => {
    const { sender } = await boot()
    const stream = await sender.stream(CHAT)
    stream.update(h.text('last'))
    const result = await stream.close()
    expect(result.handle.parts).toHaveLength(1)
  })

  it('records the outcome of a streamed publication and refuses a replayed operation id', async () => {
    const { bot, sender, pool } = await boot()
    const streamSpy = vi.spyOn(bot, 'stream')
    const opStream = 'stream:reply:lark:cli_example|om_first'
    const stream = await sender.stream(CHAT, { operationId: opStream })
    expect(streamSpy.mock.calls[0]?.[1]?.idempotencyKey).toBe(opStream)
    expect(receiptsOf(pool).get(opStream)?.status).toBe('pending')
    await stream.close(h.text('final'))
    await vi.waitFor(() => { expect(receiptsOf(pool).get(opStream)?.status).toBe('confirmed') })
    await expect(sender.stream(CHAT, { operationId: opStream }))
      .rejects.toThrow(/already opened a stream/)

    const explicit = await sender.stream(CHAT, { operationId: 'op-stream-explicit', idempotencyKey: 'custom-stream-key' })
    expect(streamSpy.mock.calls[1]?.[1]?.idempotencyKey).toBe('custom-stream-key')
    await explicit.close(h.text('done'))
    streamSpy.mockRestore()
  })

  it('records an aborted stream as uncertain', async () => {
    const { sender, pool } = await boot()
    const stream = await sender.stream(CHAT, { operationId: 'op-aborted' })
    await stream.abort({ reason: 'changed my mind' })
    await expect(stream.done).rejects.toThrow(/aborted/)
    await vi.waitFor(() => { expect(receiptsOf(pool).get('op-aborted')?.status).toBe('uncertain') })
  })

  it('records a stream whose initial frame opened and whose final edit was refused as partial with attribution', async () => {
    const { bot, sender, pool } = await boot()
    const sessionId = SessionId('im-partial-stream')
    const handle: MessageHandle = {
      bot: 'fake:bot',
      target: { channel: 'c1', platform: 'fake' } as never,
      mode: 'card',
      parts: [{ id: 'm_stream_1', kind: 'card', time: 1 }],
      createdAt: 1,
      edits: 0,
      content: h('message', h.text('first')),
    }
    let rejectClose!: (reason: unknown) => void
    let streamHandle: MessageHandle | undefined
    const done = new Promise<never>((_resolve, reject) => { rejectClose = reject })
    done.catch(() => {})
    const fakeStream: MessageStream = {
      update: () => { streamHandle = handle },
      close: async () => await done,
      abort: async () => false,
      get state() { return 'open' as const },
      get handle() { return streamHandle },
      strategy: 'edit',
      done,
    }
    const streamSpy = vi.spyOn(bot, 'stream').mockReturnValue(fakeStream)
    const stream = await sender.stream(CHAT, { operationId: 'op-partial-stream', session: sessionId })
    stream.update(h.text('first'))
    await vi.waitFor(() => { expect(stream.handle).toBe(handle) })
    rejectClose(new PlatformError('permission', 'final edit refused', { published: 'no' }))
    await expect(stream.done).rejects.toThrow('final edit refused')
    await vi.waitFor(() => { expect(receiptsOf(pool).get('op-partial-stream')?.status).toBe('partial') })
    expect(receiptsOf(pool).get('op-partial-stream')?.message).toBe('fake:bot|m_stream_1')
    expect(sender.sessionOf(ImMessageKey('fake:bot', 'm_stream_1'))).toBe(sessionId)
    expect(sender.sessionOf(ImMessageKey('fake:bot', 'm_stream_1'), CHAT)).toBe(sessionId)
    expect(sender.sessionOf(ImMessageKey('fake:bot', 'm_stream_1'), ImChatKey('fake:bot', 'other'))).toBeUndefined()
    streamSpy.mockRestore()
  })

  it('attributes resumed and newly opened streams to the owning session immediately before close', async () => {
    const { bot, sender } = await boot()
    const sessionId = SessionId('im-resumed-stream')
    const resumedHandle: MessageHandle = {
      bot: 'fake:bot',
      target: { chat: { id: 'c1', type: 'group' } },
      mode: 'text',
      parts: [{ id: 'm_resumed_1', kind: 'text', time: 1 }],
      createdAt: 1,
      edits: 0,
      content: h('message'),
    }
    const openedHandle: MessageHandle = {
      bot: 'fake:bot',
      target: { chat: { id: 'c1', type: 'group' } },
      mode: 'text',
      parts: [{ id: 'm_opened_1', kind: 'text', time: 2 }],
      createdAt: 2,
      edits: 0,
      content: h('message'),
    }
    const openedHandle2: MessageHandle = {
      bot: 'fake:bot',
      target: { chat: { id: 'c1', type: 'group' } },
      mode: 'text',
      parts: [{ id: 'm_opened_2', kind: 'text', time: 3 }],
      createdAt: 3,
      edits: 0,
      content: h('message'),
    }
    let resolveDone!: (result: SendResult) => void
    const done = new Promise<SendResult>((resolve) => { resolveDone = resolve })
    const openedSeen: MessageHandle[] = []
    let openCount = 0
    const streamSpy = vi.spyOn(bot, 'stream').mockImplementation((_target, opts) => {
      const nextOpened = ++openCount === 1 ? openedHandle : openedHandle2
      return {
        update: () => { void opts?.onOpen?.(nextOpened) },
        close: async () => await done,
        abort: async () => false,
        get state() { return 'open' as const },
        get handle() { return opts?.resumeHandle },
        strategy: 'edit',
        done,
      }
    })

    // Resumed stream: attributed immediately upon return from `sender.stream()` before `close()`.
    const resumed = await sender.stream(CHAT, {
      session: sessionId,
      resumeHandle: resumedHandle,
      onOpen: (handle) => { openedSeen.push(handle) },
    })
    expect(sender.sessionOf(ImMessageKey('fake:bot', 'm_resumed_1'), CHAT)).toBe(sessionId)
    expect(sender.attributionOf(ImMessageKey('fake:bot', 'm_resumed_1'))).toEqual({ session: sessionId, chat: CHAT })
    expect(sender.sessionOf(ImMessageKey('fake:bot', 'm_resumed_1'), ImChatKey('fake:bot', 'other'))).toBeUndefined()

    // Newly opened stream: attributed as soon as `onOpen` fires, while forwarding caller's `onOpen`.
    resumed.update(h.text('live'))
    await vi.waitFor(() => { expect(openedSeen).toEqual([openedHandle]) })
    expect(sender.sessionOf(ImMessageKey('fake:bot', 'm_opened_1'), CHAT)).toBe(sessionId)

    // Without caller `onOpen`, `sender.stream()` still attributes newly opened handles safely.
    const noCallback = await sender.stream(CHAT, { session: sessionId })
    noCallback.update(h.text('live-2'))
    await vi.waitFor(() => {
      expect(sender.sessionOf(ImMessageKey('fake:bot', 'm_opened_2'), CHAT)).toBe(sessionId)
    })

    resolveDone({ handle: resumedHandle, report: createRenderReport() })
    await done
    streamSpy.mockRestore()
  })

  it('does not attribute a refused resumeHandle and fails any reserved receipt', async () => {
    const { bot, sender, pool } = await boot()
    const sessionId = SessionId('im-refused-resume')
    const badHandle: MessageHandle = {
      bot: 'fake:bot',
      target: { chat: { id: 'other', type: 'group' } },
      mode: 'text',
      parts: [{ id: 'm_refused_1', kind: 'text', time: 1 }],
      createdAt: 1,
      edits: 0,
      content: h('message'),
    }
    const streamSpy = vi.spyOn(bot, 'stream').mockImplementation(() => {
      throw new PlatformError('invalid', 'cannot resume stream: handle target chat does not match stream target', { published: 'no' })
    })

    await expect(sender.stream(CHAT, { session: sessionId, resumeHandle: badHandle }))
      .rejects.toMatchObject({ kind: 'invalid', published: 'no' })
    expect(sender.sessionOf(ImMessageKey('fake:bot', 'm_refused_1'), CHAT)).toBeUndefined()

    await expect(sender.stream(CHAT, { session: sessionId, operationId: 'op-refused-resume', resumeHandle: badHandle }))
      .rejects.toMatchObject({ kind: 'invalid', published: 'no' })
    expect(receiptsOf(pool).get('op-refused-resume')).toMatchObject({ status: 'failed' })
    expect(sender.sessionOf(ImMessageKey('fake:bot', 'm_refused_1'), CHAT)).toBeUndefined()
    streamSpy.mockRestore()
  })

  it('settles a recalled stream abort or limit recall as failed without message attribution', async () => {
    const { bot, sender, pool } = await boot()
    const makeStream = (handleAfterFail?: MessageHandle): { stream: MessageStream; reject: (e: unknown) => void } => {
      let rejectDone!: (reason: unknown) => void
      const done = new Promise<never>((_resolve, reject) => { rejectDone = reject })
      done.catch(() => {})
      let handle: MessageHandle | undefined = {
        bot: 'fake:bot',
        target: { channel: 'c1', platform: 'fake' } as never,
        mode: 'card',
        parts: [{ id: 'm_recalled', kind: 'card', time: 1 }],
        createdAt: 1,
        edits: 0,
        content: h('message', h.text('first')),
      }
      return {
        stream: {
          update: () => {},
          close: async () => await done,
          abort: async () => true,
          get state() { return 'closed' as const },
          get handle() { return handle },
          strategy: 'edit',
          done,
        },
        reject: (e: unknown) => {
          handle = handleAfterFail
          rejectDone(e)
        },
      }
    }

    const abortRecalled = makeStream()
    const spy1 = vi.spyOn(bot, 'stream').mockReturnValueOnce(abortRecalled.stream)
    const s1 = await sender.stream(CHAT, { operationId: 'op-abort-recalled' })
    abortRecalled.reject(new StreamAbortError('empty', true))
    await expect(s1.done).rejects.toThrow(/aborted/)
    await vi.waitFor(() => { expect(receiptsOf(pool).get('op-abort-recalled')?.status).toBe('failed') })
    expect(receiptsOf(pool).get('op-abort-recalled')?.message).toBeUndefined()
    spy1.mockRestore()

    const limitRecalled = makeStream()
    const spy2 = vi.spyOn(bot, 'stream').mockReturnValueOnce(limitRecalled.stream)
    const s2 = await sender.stream(CHAT, { operationId: 'op-limit-recalled' })
    limitRecalled.reject(new StreamLimitError({ kind: 'size', message: 'too big' }))
    await expect(s2.done).rejects.toThrow(/too big/)
    await vi.waitFor(() => { expect(receiptsOf(pool).get('op-limit-recalled')?.status).toBe('failed') })
    expect(receiptsOf(pool).get('op-limit-recalled')?.message).toBeUndefined()
    spy2.mockRestore()
  })

  it('keeps a stream receipt pending when its outcome cannot be saved', async () => {
    const { ctx, sender, pool } = await boot()
    const logged = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
    ctx.on('send', () => { pool.failNextWrites = 1 })
    const stream = await sender.stream(CHAT, { operationId: 'op-unsaved-stream' })
    await stream.close(h.text('final'))
    await vi.waitFor(() => { expect(logged).toHaveBeenCalled() })
    expect(receiptsOf(pool).get('op-unsaved-stream')?.status).toBe('pending')
    logged.mockRestore()
  })
})

describe('ImSender referrers', () => {
  const REFERRER = { msg_id: 'ROBOT.1.abc', event_id: 'evt-1', receivedAt: 1000, chatType: 'group', chatId: 'chat' }

  it('carries the referrer of a quoted inbound message onto the target', async () => {
    const { bot, sender, store } = await boot()
    const quoted = await store.put(inboundDraft(ImMessageKey('fake:bot', 'm9'), REFERRER), 'none')
    const result = await sender.send(CHAT, h.text('hello'), { quote: quoted.key })
    expect(result.status).toBe('confirmed')
    expect(bot.operations[0]?.target?.referrer).toEqual(REFERRER)
    // The quote envelope is still applied to the content.
    expect(bot.operations[0]?.payload).toMatchObject({ quote: 'm9' })
  })

  it('uses a same-chat alias as the outbound quote id while preserving the original referrer', async () => {
    const { bot, sender, store } = await boot()
    const quoted = await store.put({ ...inboundDraft(ImMessageKey('fake:bot', 'ROBOT1.0_m9'), REFERRER), aliases: ['REFIDX_9'] }, 'none')
    const result = await sender.send(CHAT, h.text('hello'), { quote: quoted.key })
    expect(result.status).toBe('confirmed')
    expect(bot.operations[0]?.target?.referrer).toEqual(REFERRER)
    expect(bot.operations[0]?.payload).toMatchObject({ quote: 'REFIDX_9' })
  })

  it('refuses to publish into a previously admitted chat after its source rule is removed or narrowed', async () => {
    const { bot, sender, rules } = await boot()
    const sessionId = SessionId('s-revoked')
    await expect(sender.send(CHAT, h.text('still admitted'), { session: sessionId })).resolves.toMatchObject({ status: 'confirmed' })

    // Narrow the source rule so CHAT is no longer admitted, then remove the source entirely.
    rules.set('team', SourceConfig({ id: 'team', bot: 'fake:bot', chats: ['other'], writable: true }))
    await expect(sender.send(CHAT, h.text('narrowed out'), { session: sessionId }))
      .rejects.toMatchObject({ code: 'access' })

    rules.delete('team')
    await expect(sender.send(CHAT, h.text('source gone'), { session: sessionId }))
      .rejects.toMatchObject({ code: 'access' })
    expect(bot.operations).toHaveLength(1)
  })

  it('an explicit referrer reaches the target unquoted, and replaces the one a quote supplies', async () => {
    const { bot, sender, store } = await boot()
    const CLICK = { event_id: 'evt-click', receivedAt: 2000, chatType: 'group', chatId: 'chat' }
    await sender.send(CHAT, h.text('answer to a click'), { referrer: CLICK })
    expect(bot.operations.at(-1)?.target?.referrer).toEqual(CLICK)

    // With a quote the envelope stays, but the click is what the publication answers.
    const quoted = await store.put(inboundDraft(ImMessageKey('fake:bot', 'm7'), REFERRER), 'none')
    await sender.send(CHAT, h.text('quoted answer'), { quote: quoted.key, referrer: CLICK })
    expect(bot.operations.at(-1)?.target?.referrer).toEqual(CLICK)
    expect(bot.operations.at(-1)?.payload).toMatchObject({ quote: 'm7' })

    // The referrer is not part of the request's identity: a replay with another one returns the recorded outcome.
    const first = await sender.send(CHAT, h.text('once'), { operationId: 'op-ref', referrer: CLICK })
    const sent = bot.operations.length
    const again = await sender.send(CHAT, h.text('once'), { operationId: 'op-ref', referrer: { event_id: 'evt-2' } })
    expect(again.status).toBe(first.status)
    expect(bot.operations).toHaveLength(sent)
  })

  it('leaves the target without a referrer when unquoted or quoting a message without one', async () => {
    const { bot, sender, store } = await boot()
    await sender.send(CHAT, h.text('unquoted'))
    expect(bot.operations.at(-1)?.target).not.toHaveProperty('referrer')

    // A stored message that arrived without a referrer contributes none.
    const plain = await store.put(ownDraft(ImMessageKey('fake:bot', 'm8')), 'none')
    await sender.send(CHAT, h.text('plain'), { quote: plain.key })
    expect(bot.operations.at(-1)?.target).not.toHaveProperty('referrer')
    expect(sender.referrerOf(ImChatKey('fake:bot', 'unknown-chat'), plain.key)).toBeUndefined()
  })

  it('rejects quoting a message from another bot, another stored chat, or unstored/expired keys on send and stream', async () => {
    const { bot, sender, store } = await boot()
    const otherBotMsg = ImMessageKey('stub:bot', 'm-other-bot')
    await expect(sender.send(CHAT, h.text('cross-bot'), { quote: otherBotMsg })).rejects.toMatchObject({ code: 'access' })
    await expect(sender.stream(CHAT, { quote: otherBotMsg })).rejects.toMatchObject({ code: 'access' })

    const otherChat = ImChatKey('fake:bot', 'other-chat')
    const otherChatMsg = await store.put(inboundDraft(ImMessageKey('fake:bot', 'm-other-chat'), REFERRER, otherChat), 'none')
    await expect(sender.send(CHAT, h.text('cross-chat'), { quote: otherChatMsg.key })).rejects.toMatchObject({ code: 'access' })
    await expect(sender.stream(CHAT, { quote: otherChatMsg.key })).rejects.toMatchObject({ code: 'access' })

    // Unstored or expired message keys (e.g. from a store: 'none' readonly chat) are also rejected.
    const unstored = ImMessageKey('fake:bot', 'nope')
    await expect(sender.send(CHAT, h.text('unstored'), { quote: unstored })).rejects.toMatchObject({ code: 'access' })
    await expect(sender.stream(CHAT, { quote: unstored })).rejects.toMatchObject({ code: 'access' })
    expect(bot.operations).toHaveLength(0)
  })

  it('carries the referrer into a quoted stream', async () => {
    const { bot, sender, store } = await boot()
    const quoted = await store.put(inboundDraft(ImMessageKey('fake:bot', 'm9'), REFERRER), 'none')
    const stream = await sender.stream(CHAT, { quote: quoted.key })
    stream.update(h.text('partial'))
    const result = await stream.close(h.text('final'))
    expect(result.handle.target.referrer).toEqual(REFERRER)
    expect(bot.operations.at(-1)?.target?.referrer).toEqual(REFERRER)
    expect(result.handle.parts).toHaveLength(1)
  })
})

describe('concurrent receipt capacity reservation', () => {
  it('enforces maxRecords atomically across concurrent distinct operationIds for both send and stream', async () => {
    const { bot, stub, sender, pool } = await boot({ config: { maxRecords: 1 } })
    let releaseStubSend!: () => void
    const stubGate = new Promise<void>((resolve) => { releaseStubSend = resolve })
    stub.answer = async (call) => {
      await stubGate
      return stubResult(call.target, call.content, ['stub-1'])
    }

    const first = sender.send(STUB_CHAT, h.text('first'), { operationId: 'op-cap-1' })
    const second = sender.send(STUB_CHAT, h.text('second'), { operationId: 'op-cap-2' })
    const streamAttempt = sender.stream(CHAT, { operationId: 'op-cap-stream' })

    await expect(second).rejects.toMatchObject({ code: 'capacity' })
    await expect(streamAttempt).rejects.toMatchObject({ code: 'capacity' })
    expect(stub.sends).toHaveLength(1)
    expect(bot.operations).toHaveLength(0)
    expect(receiptsOf(pool).size).toBe(1)

    releaseStubSend()
    await expect(first).resolves.toMatchObject({ status: 'confirmed' })
    expect(receiptsOf(pool).size).toBe(1)
  })

  it('settles the reserved receipt as failed when opening a platform stream throws synchronously', async () => {
    const { sender, pool } = await boot({ config: { maxRecords: 1 } })
    await expect(sender.stream(STUB_CHAT, { operationId: 'op-sync-throw' }))
      .rejects.toThrow(/does not stream/)
    expect(receiptsOf(pool).get('op-sync-throw')).toMatchObject({
      status: 'failed',
      error: 'the stub bot does not stream',
    })
  })

  it('awaits in-flight stream receipt settlement before closing the domain on dispose', async () => {
    const { sender, store, pool } = await boot()
    let releasePut!: () => void
    const putGate = new Promise<void>((resolve) => { releasePut = resolve })
    const originalPut = store.put.bind(store)
    vi.spyOn(store, 'put').mockImplementationOnce(async (...args) => {
      await putGate
      return await originalPut(...args)
    })

    const stream = await sender.stream(CHAT, { operationId: 'op-stream-dispose' })
    await stream.close(h.text('hello'))

    const disposing = sender.dispose()
    releasePut()
    await disposing

    expect(receiptsOf(pool).get('op-stream-dispose')).toMatchObject({ status: 'confirmed' })
  })

  it('aborts an unclosed stream during dispose instead of hanging forever', async () => {
    const { sender, pool } = await boot()
    await sender.stream(CHAT, { operationId: 'op-stream-unclosed' })

    await sender.dispose()
    expect(receiptsOf(pool).get('op-stream-unclosed')).toMatchObject({ status: 'uncertain' })
  })

  it('drains in-flight un-receipted send() and aborts/drains un-receipted stream() on dispose', async () => {
    const { sender, stub } = await boot()
    let releaseSend!: () => void
    const sendGate = new Promise<void>((resolve) => { releaseSend = resolve })
    let sendFinished = false
    stub.answer = async ({ target, content }) => {
      await sendGate
      sendFinished = true
      return stubResult(target, content, ['m-unreceipted'])
    }

    const pendingSend = sender.send(STUB_CHAT, h.text('in flight'))
    const openStream = await sender.stream(CHAT)
    let disposingResolved = false
    const disposing = sender.dispose().then(() => { disposingResolved = true })

    await Promise.resolve()
    expect(disposingResolved).toBe(false)

    releaseSend()
    await disposing
    expect(sendFinished).toBe(true)
    await expect(pendingSend).resolves.toMatchObject({ status: 'confirmed' })
    await expect(openStream.done).rejects.toThrow()
  })
})

describe('operationId', () => {
  it('derives a stable key from the session and the tool call', () => {
    const session = SessionId('s-1')
    expect(operationId(session, 'call-1')).toMatch(/^[0-9a-f]{64}$/)
    expect(operationId(session, 'call-1')).toBe(operationId(session, 'call-1'))
    expect(operationId(session, 'call-2')).not.toBe(operationId(session, 'call-1'))
    expect(operationId(SessionId('s-2'), 'call-1')).not.toBe(operationId(session, 'call-1'))
  })
})

describe('ImSender.sendMarkdown and im/send-markdown', () => {
  it('runs im/send-markdown before parse, chains into im/publish, and returns real ImSendResult after next()', async () => {
    const { ctx, stub, sender, store } = await boot()
    await store.put(inboundDraft(ImMessageKey('stub:bot', 'm1'), undefined, STUB_CHAT), 'none')
    const order: string[] = []
    let postHandle: string | undefined

    ctx.on('im/send-markdown', async (mdCtx, next) => {
      order.push(`md:pre:${mdCtx.original}:${mdCtx.chatInfo.bot}`)
      mdCtx.text = mdCtx.text.replace('MACRO', '**expanded**')
      const res = await next()
      postHandle = res.handle?.parts[0]?.id
      order.push(`md:post:${res.status}`)
      return res
    })
    ctx.on('im/publish', async (pubCtx, next) => {
      order.push(`pub:pre:${JSON.stringify(pubCtx.content).includes('"type":"markdown"') ? 'has-md' : 'pure'}`)
      const res = await next()
      order.push(`pub:post:${res.status}`)
      return res
    })

    const result = await sender.sendMarkdown(STUB_CHAT, 'Hello MACRO', { quote: ImMessageKey('stub:bot', 'm1') })
    expect(result.status).toBe('confirmed')
    expect(postHandle).toBe('stub-1')
    expect(order).toEqual(['md:pre:Hello MACRO:stub:bot', 'pub:pre:pure', 'pub:post:confirmed', 'md:post:confirmed'])
    expect(JSON.stringify(stub.sends[0]?.content)).toContain('"type":"b"')
    expect(JSON.stringify(stub.sends[0]?.content)).toContain('expanded')
    expect(JSON.stringify(stub.sends[0]?.content)).toContain('"quote"')
  })

  it('skips parse, im/publish, and bot.send when im/send-markdown intercepts/drops', async () => {
    const { ctx, stub, sender, pool } = await boot()
    let publishCalls = 0
    ctx.on('im/send-markdown', async () => ({ status: 'failed', dropped: true, error: 'blocked by policy' }))
    ctx.on('im/publish', async (_ctx, next) => {
      publishCalls += 1
      return await next()
    })

    const receipted = await sender.sendMarkdown(STUB_CHAT, 'secret', { operationId: 'op-md-drop' })
    expect(receipted).toEqual({ status: 'failed', dropped: true, error: 'blocked by policy' })
    expect(publishCalls).toBe(0)
    expect(stub.sends).toHaveLength(0)
    expect(receiptsOf(pool).get('op-md-drop')).toMatchObject({ status: 'failed', error: 'blocked by policy' })

    const unreceipted = await sender.sendMarkdown(STUB_CHAT, 'secret')
    expect(unreceipted).toEqual({ status: 'failed', dropped: true, error: 'blocked by policy' })
  })

  it('replays sendMarkdown by operationId over original raw text without re-running im/send-markdown or im/publish', async () => {
    const { ctx, stub, sender } = await boot()
    let mdCalls = 0
    let pubCalls = 0
    ctx.on('im/send-markdown', async (mdCtx, next) => {
      mdCalls += 1
      mdCtx.text = `${mdCtx.text} #${mdCalls}`
      return await next()
    })
    ctx.on('im/publish', async (_ctx, next) => {
      pubCalls += 1
      return await next()
    })

    const first = await sender.sendMarkdown(STUB_CHAT, 'hello', { operationId: 'op-md-1' })
    expect(first.status).toBe('confirmed')
    const replay = await sender.sendMarkdown(STUB_CHAT, 'hello', { operationId: 'op-md-1' })
    expect(replay.status).toBe('confirmed')
    expect(mdCalls).toBe(1)
    expect(pubCalls).toBe(1)
    expect(stub.sends).toHaveLength(1)

    await expect(sender.sendMarkdown(STUB_CHAT, 'different', { operationId: 'op-md-1' }))
      .rejects.toMatchObject({ code: 'conflict' })
  })

  it('replays pre-upgrade v1 im_send and im_reply receipts without conflict or invoking im/send-markdown', async () => {
    const first = await boot()
    await first.sender.send(CHAT, h.text('seed'), { operationId: 'op-seed-md' })
    await first.sender.dispose()

    const quoteKey = ImMessageKey('fake:bot', 'm9')
    const sendText = 'legacy **im_send** body'
    const replyText = 'legacy **im_reply** body'
    const v1Digest = (content: Fragment, quote: ImMessageKey | null): string =>
      createHash('sha256').update(JSON.stringify([content, quote, null])).digest('hex')

    const table = receiptsOf(first.pool)
    table.set('op-v1-im-send', {
      chat: CHAT,
      digest: v1Digest(h.markdown(sendText), null),
      status: 'confirmed',
      message: ImMessageKey('fake:bot', 'm-v1-send'),
      createdAt: 1000,
    })
    table.set('op-v1-im-reply', {
      chat: CHAT,
      digest: v1Digest(h('message', h('quote', { id: 'm9' }), h.markdown(replyText)), quoteKey),
      status: 'confirmed',
      message: ImMessageKey('fake:bot', 'm-v1-reply'),
      createdAt: 1001,
    })

    const second = await boot({ pool: first.pool })
    await second.store.put(inboundDraft(quoteKey, undefined), 'none')
    await second.store.put(ownDraft(ImMessageKey('fake:bot', 'm-v1-send')), 'none')
    await second.store.put(ownDraft(ImMessageKey('fake:bot', 'm-v1-reply')), 'none')

    let mdCalls = 0
    let pubCalls = 0
    second.ctx.on('im/send-markdown', async (_mdCtx, next) => {
      mdCalls += 1
      return await next()
    })
    second.ctx.on('im/publish', async (_pubCtx, next) => {
      pubCalls += 1
      return await next()
    })

    const sendReplay = await second.sender.sendMarkdown(CHAT, sendText, { operationId: 'op-v1-im-send' })
    expect(sendReplay.status).toBe('confirmed')
    expect(sendReplay.message?.key).toBe(ImMessageKey('fake:bot', 'm-v1-send'))

    const replyReplay = await second.sender.sendMarkdown(CHAT, replyText, {
      operationId: 'op-v1-im-reply',
      quote: quoteKey,
    })
    expect(replyReplay.status).toBe('confirmed')
    expect(replyReplay.message?.key).toBe(ImMessageKey('fake:bot', 'm-v1-reply'))
    expect(mdCalls).toBe(0)
    expect(pubCalls).toBe(0)
    expect(second.bot.operations.filter(operation => operation.op === 'send')).toHaveLength(0)
  })

  it('recovers when an im/send-markdown listener throws before or after next()', async () => {
    const { ctx, stub, sender } = await boot()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})

    const offBefore = ctx.on('im/send-markdown', async (mdCtx) => {
      mdCtx.text = 'corrupted'
      throw new Error('pre-parse boom')
    })
    const res1 = await sender.sendMarkdown(STUB_CHAT, 'original text')
    expect(res1.status).toBe('confirmed')
    expect(JSON.stringify(stub.sends[0]?.content)).toContain('original text')
    expect(JSON.stringify(stub.sends[0]?.content)).not.toContain('corrupted')
    offBefore()

    ctx.on('im/send-markdown', async (_mdCtx, next) => {
      await next()
      throw new Error('post-parse boom')
    })
    const res2 = await sender.sendMarkdown(STUB_CHAT, 'second text')
    expect(res2.status).toBe('confirmed')
    expect(stub.sends).toHaveLength(2)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe('ImSender.stream im/publish pipeline', () => {
  /** Mount a FakeAdapter whose mode has an edit stream driver and optional char limit. */
  async function bootStreaming(maxChars?: number) {
    const base = createTextMode()
    const mode = maxChars === undefined
      ? base
      : {
        ...base,
        check(draft: string) {
          if (Array.from(draft).length > maxChars) {
            return [{ kind: 'size' as const, limit: maxChars, actual: Array.from(draft).length, message: `>${maxChars}` }]
          }
          return []
        },
      }
    const pool = new MemoryMediaPool()
    const { ctx, bot } = await mountFakeAdapter({ modes: { text: mode }, selfId: 'bot-user' })
    contexts.push(ctx)
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
    const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
    ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    const config = Config({ retryIntervalMs: 60_000 })
    const store = new ImStore(ctx, config)
    await store.start()
    await store.touchChat({ key: CHAT, bot: 'fake:bot', ref: { id: 'chat', type: 'group' }, source: ImSourceId('team') })
    const rule = SourceConfig({ id: 'team', bot: 'fake:bot', writable: true })
    const sender = new ImSender(ctx, config, {
      store,
      admittingSource: (botId, ref) => (admitsChat(rule, botId, ref) ? rule : undefined),
    })
    await sender.start()
    return { ctx, bot, store, sender, pool }
  }

  it('passes update and close frames through im/publish with stream metadata, unclosedFences, refresh(), and post-next handle', async () => {
    const { ctx, bot, sender } = await bootStreaming()
    const frames: {
      id: string
      frame: number
      final: boolean
      unclosedCount: number
      unclosedMatchesTree: boolean
      resultStatus: string
      handleId?: string
    }[] = []
    let triggerRefresh: (() => void) | undefined
    let tag = 'v1'

    ctx.on('im/publish', async (pubCtx, next) => {
      const pre = pubCtx.content.children.find(el => el.type === 'pre')
      const matches = pre !== undefined && (pubCtx.stream?.unclosedFences.has(pre) ?? false)
      if (pubCtx.stream?.frame === 1) {
        const streamCtrl = pubCtx.stream
        triggerRefresh = () => { streamCtrl.refresh() }
      }
      pubCtx.content = h('message', ...pubCtx.content.children, h('small', h.text(tag)))
      const res: ImPublishResult = await next()
      frames.push({
        id: pubCtx.stream!.id,
        frame: pubCtx.stream!.frame,
        final: pubCtx.final,
        unclosedCount: pubCtx.stream!.unclosedFences.size,
        unclosedMatchesTree: matches,
        resultStatus: res.status,
        ...res.handle?.parts[0]?.id === undefined ? {} : { handleId: res.handle.parts[0].id },
      })
      return res
    })

    const stream = await sender.stream(CHAT)
    const parsed = parseMarkdown('```ts\nconst a = 1', { strategy: stream.strategy, final: false })
    stream.update(h('message', ...parsed.elements), { unclosedFences: new Set([parsed.unclosedFence!]) })
    await vi.waitFor(() => { expect(frames).toHaveLength(1) })
    expect(frames[0]).toMatchObject({
      frame: 1, final: false, unclosedCount: 1, unclosedMatchesTree: true, resultStatus: 'queued',
    })

    // Trigger refresh() asynchronously after background enrichment updates `tag`.
    tag = 'v2'
    triggerRefresh!()
    await vi.waitFor(() => { expect(frames).toHaveLength(2) })
    expect(frames[1]).toMatchObject({ id: frames[0]!.id, frame: 2, final: false, resultStatus: 'queued' })

    const finalRes = await stream.close(h('p', h.text('done')))
    expect(frames).toHaveLength(3)
    expect(frames[2]).toMatchObject({
      id: frames[0]!.id,
      frame: 3,
      final: true,
      unclosedCount: 0,
      resultStatus: 'confirmed',
      handleId: finalRes.handle.parts[0]!.id,
    })
    expect(bot.payloadText(bot.sentPayloads().at(-1))).toContain('v2')

    // Calling refresh(), update(), close(), or abort() after close is a safe no-op.
    triggerRefresh!()
    stream.update(h.text('ignored'))
    expect(await stream.close(h.text('ignored'))).toBe(finalRes)
    expect(await stream.abort()).toBe(false)
    expect(frames).toHaveLength(3)
  })

  it('coalesces concurrent updates (latest-wins), skips dropped update frames, and serializes close behind in-flight update', async () => {
    const { ctx, bot, sender } = await bootStreaming()
    const underlyingUpdates: Fragment[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
    let openHandle: MessageHandle | undefined
    let resolveClose!: (r: SendResult) => void
    const underlyingDone = new Promise<SendResult>((resolve) => { resolveClose = resolve })
    const fakeUnderlying: MessageStream = {
      update: (c) => {
        underlyingUpdates.push(c)
        openHandle = handleOf('fake:bot', { chat: { id: 'chat', type: 'group' } }, c, ['m-open'])
      },
      close: async (c) => {
        const res = {
          handle: handleOf('fake:bot', { chat: { id: 'chat', type: 'group' } }, c ?? h.text(''), ['m-open']),
          report: createRenderReport(),
        }
        resolveClose(res)
        return res
      },
      abort: async () => false,
      get state() { return 'open' as const },
      get handle() { return openHandle },
      strategy: 'edit',
      done: underlyingDone,
    }
    vi.spyOn(bot, 'stream').mockReturnValueOnce(fakeUnderlying)

    const seenTexts: string[] = []
    ctx.on('im/publish', async (pubCtx, next) => {
      const txt = toText(pubCtx.content)
      seenTexts.push(`${pubCtx.final ? 'final' : 'upd'}:${txt}`)
      if (txt === 'f1') await firstGate
      if (txt === 'drop-me') return { status: 'failed', dropped: true, error: 'skip intermediate' }
      return await next()
    })

    const stream = await sender.stream(CHAT)
    stream.update(h.text('f1'))
    // While f1 is awaiting, f2 is superseded by drop-me (latest-wins).
    stream.update(h.text('f2'))
    stream.update(h.text('drop-me'))
    releaseFirst()
    await vi.waitFor(() => { expect(seenTexts).toEqual(['upd:f1', 'upd:drop-me']) })
    // `drop-me` did NOT call underlying.update; only `f1` did.
    expect(underlyingUpdates).toHaveLength(1)

    // Trigger another async update and immediately call close() — close waits for the in-flight update barrier.
    let releaseSlow!: () => void
    const slowGate = new Promise<void>((resolve) => { releaseSlow = resolve })
    ctx.on('im/publish', async (pubCtx, next) => {
      if (!pubCtx.final && toText(pubCtx.content) === 'slow') {
        await slowGate
        // By the time `next()` runs here, `closing` is already true, so underlying.update is skipped!
        return await next()
      }
      return await next()
    }, { prepend: true })
    stream.update(h.text('slow'))
    const closingPromise = stream.close(h.text('final-text'))
    expect(stream.state).toBe('closing')
    releaseSlow()
    const closed = await closingPromise
    expect(closed.handle.parts[0]?.id).toBe('m-open')
    // `slow` did NOT call underlying.update because close was already in progress.
    expect(underlyingUpdates).toHaveLength(1)
  })

  it('recalls opened stream, fires onAbort cleanups, settles receipt as failed, and rejects with ImError(access) when close is dropped', async () => {
    const { ctx, bot, sender, pool } = await bootStreaming()
    let recalled = false
    const handle = handleOf('fake:bot', { chat: { id: 'chat', type: 'group' } }, h.text('open'), ['m-1'])
    const underlyingDone = new Promise<SendResult>(() => {})
    const fakeUnderlying: MessageStream = {
      update: () => {},
      close: async () => await underlyingDone,
      abort: async (opts) => { recalled = opts?.recall === true; return recalled },
      get state() { return 'open' as const },
      get handle() { return handle },
      strategy: 'edit',
      done: underlyingDone,
    }
    vi.spyOn(bot, 'stream').mockReturnValueOnce(fakeUnderlying)

    const cleanups: string[] = []
    ctx.on('im/publish', async (pubCtx, next) => {
      if (!pubCtx.final) {
        const disposeRemoved = pubCtx.stream!.onAbort(() => { cleanups.push('should-not-run') })
        disposeRemoved()
        pubCtx.stream!.onAbort(() => { cleanups.push('c1') })
        pubCtx.stream!.onAbort(() => { throw new Error('cleanup crash') })
        pubCtx.stream!.onAbort(() => { cleanups.push('c2') })
        return await next()
      }
      return { status: 'failed', dropped: true, error: 'blocked on close' }
    })

    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const recalledSession = SessionId('s-drop-recalled')
    const stream = await sender.stream(CHAT, { operationId: 'op-drop-close', session: recalledSession })
    stream.update(h.text('draft'))
    await expect(stream.close(h.text('final'))).rejects.toMatchObject({
      code: 'access',
      message: 'blocked on close',
    })
    expect(stream.state).toBe('failed')
    expect(recalled).toBe(true)
    expect(cleanups).toEqual(['c1', 'c2'])
    await vi.waitFor(() => {
      expect(receiptsOf(pool).get('op-drop-close')).toMatchObject({ status: 'failed', error: 'blocked on close' })
    })
    expect(receiptsOf(pool).get('op-drop-close')?.message).toBeUndefined()
    expect(sender.sessionOf(ImMessageKey('fake:bot', 'm-1'))).toBeUndefined()

    // Dropping close without an explicit error message uses the default 'Message dropped' message.
    const ctx2 = await bootStreaming()
    ctx2.ctx.on('im/publish', async () => ({ status: 'failed', dropped: true }))
    const stream2 = await ctx2.sender.stream(CHAT)
    await expect(stream2.close(h.text('hi'))).rejects.toMatchObject({ code: 'access', message: 'Message dropped' })
    warn.mockRestore()
  })

  it('settles dropped close as partial with handle and attribution when recall returns false with an opened handle', async () => {
    const { ctx, bot, sender, pool } = await bootStreaming()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const sessionId = SessionId('s-drop-partial')
    const unrecHandle = handleOf('fake:bot', { chat: { id: 'chat', type: 'group' } }, h.text('open'), ['m-unrecalled'])
    const makeUnrecallable = (handle: MessageHandle): MessageStream => {
      const underlyingDone = new Promise<SendResult>(() => {})
      return {
        update: () => {},
        close: async () => await underlyingDone,
        abort: async () => false,
        get state() { return 'open' as const },
        get handle() { return handle },
        strategy: 'edit',
        done: underlyingDone,
      }
    }

    ctx.on('im/publish', async (pubCtx, next) => {
      if (!pubCtx.final) return await next()
      return { status: 'failed', dropped: true, error: 'blocked on close' }
    })

    vi.spyOn(bot, 'stream').mockReturnValueOnce(makeUnrecallable(unrecHandle))
    const stream = await sender.stream(CHAT, { operationId: 'op-drop-partial', session: sessionId })
    stream.update(h.text('draft'))
    await expect(stream.close(h.text('final'))).rejects.toMatchObject({
      code: 'access',
      message: 'blocked on close',
    })
    expect(stream.state).toBe('failed')
    expect(stream.handle).toBe(unrecHandle)
    await vi.waitFor(() => {
      expect(receiptsOf(pool).get('op-drop-partial')).toMatchObject({
        status: 'partial',
        message: ImMessageKey('fake:bot', 'm-unrecalled'),
        error: 'blocked on close',
      })
    })
    expect(sender.sessionOf(ImMessageKey('fake:bot', 'm-unrecalled'))).toBe(sessionId)

    // Un-receipted stream also preserves session attribution when recall fails with an existing handle.
    const unrecHandle2 = handleOf('fake:bot', { chat: { id: 'chat', type: 'group' } }, h.text('open'), ['m-unrecalled-2'])
    const sessionId2 = SessionId('s-drop-partial-no-op')
    vi.spyOn(bot, 'stream').mockReturnValueOnce(makeUnrecallable(unrecHandle2))
    const stream2 = await sender.stream(CHAT, { session: sessionId2 })
    stream2.update(h.text('draft'))
    await expect(stream2.close(h.text('final'))).rejects.toMatchObject({
      code: 'access',
      message: 'blocked on close',
    })
    expect(stream2.handle).toBe(unrecHandle2)
    expect(sender.sessionOf(ImMessageKey('fake:bot', 'm-unrecalled-2'))).toBe(sessionId2)
    warn.mockRestore()
  })

  it('guards concurrent abort() during underlying.close(), empty close, invalid close abort, drop abort, and reentrant onAbort', async () => {
    // 1. Concurrent abort() while close(final) is suspended inside underlying.close() settles done once and never overwrites receipt.
    const h1 = await bootStreaming()
    const warn1 = vi.spyOn(h1.ctx.logger, 'warn').mockImplementation(() => {})
    let enteredClose!: () => void
    const closeEntered = new Promise<void>((resolve) => { enteredClose = resolve })
    let resolveUnderlyingClose!: (res: SendResult) => void
    const underlyingClosePromise = new Promise<SendResult>((resolve) => { resolveUnderlyingClose = resolve })
    const fake1: MessageStream = {
      update: () => {},
      close: async () => {
        enteredClose()
        return await underlyingClosePromise
      },
      abort: async () => false,
      get state() { return 'open' as const },
      get handle() { return undefined },
      strategy: 'edit',
      done: underlyingClosePromise,
    }
    vi.spyOn(h1.bot, 'stream').mockReturnValueOnce(fake1)
    const s1 = await h1.sender.stream(CHAT, { operationId: 'op-race-close' })
    const close1 = s1.close(h.text('final'))
    await closeEntered
    await s1.abort({ reason: 'user cancelled mid-close' })
    await expect(close1).rejects.toThrow(/aborted/)
    await vi.waitFor(() => {
      expect(receiptsOf(h1.pool).get('op-race-close')?.status).toBe('uncertain')
    })
    // Now let underlying.close() resolve late — finishClose must not overwrite the receipt.
    resolveUnderlyingClose({
      handle: handleOf('fake:bot', { chat: { id: 'chat', type: 'group' } }, h.text('final'), ['m-late']),
      report: createRenderReport(),
    })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(receiptsOf(h1.pool).get('op-race-close')).toMatchObject({
      status: 'uncertain',
    })
    expect(receiptsOf(h1.pool).get('op-race-close')?.message).toBeUndefined()
    warn1.mockRestore()

    // 2. Concurrent abort() while empty close() (`rawContent === undefined`) is suspended inside underlying.close().
    const h2 = await bootStreaming()
    const warn2 = vi.spyOn(h2.ctx.logger, 'warn').mockImplementation(() => {})
    let enteredEmptyClose!: () => void
    const emptyCloseEntered = new Promise<void>((resolve) => { enteredEmptyClose = resolve })
    let rejectEmptyClose!: (err: unknown) => void
    const emptyClosePromise = new Promise<SendResult>((_resolve, reject) => { rejectEmptyClose = reject })
    emptyClosePromise.catch(() => {})
    const fake2: MessageStream = {
      update: () => {},
      close: async () => {
        enteredEmptyClose()
        return await emptyClosePromise
      },
      abort: async () => true,
      get state() { return 'idle' as const },
      get handle() { return undefined },
      strategy: 'edit',
      done: emptyClosePromise,
    }
    vi.spyOn(h2.bot, 'stream').mockReturnValueOnce(fake2)
    const s2 = await h2.sender.stream(CHAT, { operationId: 'op-race-empty-close' })
    const close2 = s2.close()
    await emptyCloseEntered
    await s2.abort({ recall: true, reason: 'abort empty close' })
    await expect(close2).rejects.toThrow(/aborted/)
    await vi.waitFor(() => {
      expect(receiptsOf(h2.pool).get('op-race-empty-close')?.status).toBe('failed')
    })
    rejectEmptyClose(new Error('late empty close error'))
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(receiptsOf(h2.pool).get('op-race-empty-close')).toMatchObject({
      status: 'failed',
    })
    expect(receiptsOf(h2.pool).get('op-race-empty-close')?.error).toMatch(/abort empty close/)
    warn2.mockRestore()

    // 3. Concurrent abort() while invalid-close expandMarkdown catch is suspended inside underlying.abort().
    const h3 = await bootStreaming()
    const warn3 = vi.spyOn(h3.ctx.logger, 'warn').mockImplementation(() => {})
    let enteredInvalidAbort!: () => void
    const invalidAbortEntered = new Promise<void>((resolve) => { enteredInvalidAbort = resolve })
    let releaseInvalidAbort!: (v: boolean) => void
    const invalidAbortGate = new Promise<boolean>((resolve) => { releaseInvalidAbort = resolve })
    let abortCalls3 = 0
    const fake3: MessageStream = {
      update: () => {},
      close: async () => new Promise(() => {}),
      abort: async () => {
        abortCalls3 += 1
        if (abortCalls3 === 1) {
          enteredInvalidAbort()
          return await invalidAbortGate
        }
        return false
      },
      get state() { return 'idle' as const },
      get handle() { return undefined },
      strategy: 'edit',
      done: new Promise(() => {}),
    }
    vi.spyOn(h3.bot, 'stream').mockReturnValueOnce(fake3)
    const s3 = await h3.sender.stream(CHAT, { operationId: 'op-race-invalid-abort' })
    const close3 = s3.close(h('bad-tag' as never))
    await invalidAbortEntered
    await s3.abort({ reason: 'concurrent abort on invalid' })
    await expect(close3).rejects.toThrow(/aborted/)
    await vi.waitFor(() => {
      expect(receiptsOf(h3.pool).get('op-race-invalid-abort')?.status).toBe('uncertain')
    })
    releaseInvalidAbort(true)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(receiptsOf(h3.pool).get('op-race-invalid-abort')?.status).toBe('uncertain')
    warn3.mockRestore()

    // 4. Concurrent abort() while dropped-close branch is suspended inside underlying.abort({ recall: true }).
    const h4 = await bootStreaming()
    const warn4 = vi.spyOn(h4.ctx.logger, 'warn').mockImplementation(() => {})
    h4.ctx.on('im/publish', async () => ({ status: 'failed', dropped: true, error: 'drop policy' }))
    let enteredDropAbort!: () => void
    const dropAbortEntered = new Promise<void>((resolve) => { enteredDropAbort = resolve })
    let releaseDropAbort!: (v: boolean) => void
    const dropAbortGate = new Promise<boolean>((resolve) => { releaseDropAbort = resolve })
    let abortCalls4 = 0
    const fake4: MessageStream = {
      update: () => {},
      close: async () => new Promise(() => {}),
      abort: async () => {
        abortCalls4 += 1
        if (abortCalls4 === 1) {
          enteredDropAbort()
          return await dropAbortGate
        }
        return false
      },
      get state() { return 'open' as const },
      get handle() { return undefined },
      strategy: 'edit',
      done: new Promise(() => {}),
    }
    vi.spyOn(h4.bot, 'stream').mockReturnValueOnce(fake4)
    const s4 = await h4.sender.stream(CHAT, { operationId: 'op-race-drop-abort' })
    const close4 = s4.close(h.text('drop me'))
    await dropAbortEntered
    await s4.abort({ reason: 'concurrent abort on drop' })
    await expect(close4).rejects.toThrow(/aborted/)
    await vi.waitFor(() => {
      expect(receiptsOf(h4.pool).get('op-race-drop-abort')?.status).toBe('uncertain')
    })
    releaseDropAbort(true)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(receiptsOf(h4.pool).get('op-race-drop-abort')?.status).toBe('uncertain')
    warn4.mockRestore()

    // 5. Reentrant stream.abort() triggered by an onAbort cleanup during underlying.done failure hits settle's settled guard.
    const h5 = await bootStreaming()
    const warn5 = vi.spyOn(h5.ctx.logger, 'warn').mockImplementation(() => {})
    let rejectDone5!: (err: unknown) => void
    const done5 = new Promise<SendResult>((_resolve, reject) => { rejectDone5 = reject })
    done5.catch(() => {})
    const handle5 = handleOf('fake:bot', { chat: { id: 'chat', type: 'group' } }, h.text('open'), ['m-reentrant'])
    const fake5: MessageStream = {
      update: () => {},
      close: async () => await done5,
      abort: async () => true,
      get state() { return 'open' as const },
      get handle() { return handle5 },
      strategy: 'edit',
      done: done5,
    }
    vi.spyOn(h5.bot, 'stream').mockReturnValueOnce(fake5)
    let onAbortRegistered!: () => void
    const abortRegistered = new Promise<void>((resolve) => { onAbortRegistered = resolve })
    const s5 = await h5.sender.stream(CHAT, { operationId: 'op-reentrant-abort' })
    h5.ctx.on('im/publish', async (pubCtx, next) => {
      pubCtx.stream!.onAbort(() => { void s5.abort({ recall: true, reason: 'cleanup re-abort' }) })
      onAbortRegistered()
      return await next()
    })
    s5.update(h.text('draft'))
    await abortRegistered
    rejectDone5(new Error('transport dropped'))
    await expect(s5.done).rejects.toThrow('transport dropped')
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(receiptsOf(h5.pool).get('op-reentrant-abort')).toMatchObject({
      status: 'partial',
      message: ImMessageKey('fake:bot', 'm-reentrant'),
      error: 'transport dropped',
    })
    warn5.mockRestore()
  })

  it('invokes onAbort cleanups on explicit abort(), handles close without content, and survives listener/normalization errors', async () => {
    const { ctx, bot, sender } = await bootStreaming()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})

    // 1. Explicit abort triggers onAbort cleanup and ignores subsequent abort().
    let abortFired = 0
    const offAbortTest = ctx.on('im/publish', async (pubCtx, next) => {
      pubCtx.stream!.onAbort(() => { abortFired += 1 })
      return await next()
    })
    const s1 = await sender.stream(CHAT)
    s1.update(h.text('hello'))
    await s1.abort({ reason: 'user stopped' })
    expect(abortFired).toBe(1)
    expect(await s1.abort()).toBe(false)
    offAbortTest()

    // 2. Close without any update or final content rejects cleanly.
    const sEmpty = await sender.stream(CHAT)
    await expect(sEmpty.close()).rejects.toThrow(/without content/)

    // 3. Invalid markup on update logs warning and keeps stream open; invalid markup on close rejects cleanly.
    const sInvalid = await sender.stream(CHAT)
    sInvalid.update(h('bad-tag' as never))
    await expect(sInvalid.close(h('bad-tag' as never))).rejects.toThrow()

    // 4. Listener throws before/after next() on update and close.
    let mode: 'upd-before' | 'upd-after' | 'close-before' | 'close-after' = 'upd-before'
    let updateHits = 0
    ctx.on('im/publish', async (_pubCtx, next) => {
      if (mode === 'upd-before') {
        updateHits += 1
        throw new Error('upd before boom')
      }
      if (mode === 'upd-after') {
        updateHits += 1
        await next()
        throw new Error('upd after boom')
      }
      if (mode === 'close-before') throw new Error('close before boom')
      await next()
      throw new Error('close after boom')
    })

    const sErr1 = await sender.stream(CHAT)
    mode = 'upd-before'
    sErr1.update(h.text('u1'))
    await vi.waitFor(() => { expect(updateHits).toBe(1) })
    mode = 'upd-after'
    sErr1.update(h.text('u2'))
    await vi.waitFor(() => { expect(updateHits).toBe(2) })
    await new Promise(resolve => setTimeout(resolve, 0))
    mode = 'close-before'
    const r1 = await sErr1.close(h.text('c1'))
    expect(r1.handle.parts).toHaveLength(1)

    const sErr2 = await sender.stream(CHAT)
    mode = 'close-after'
    const r2 = await sErr2.close(h.text('c2'))
    expect(r2.handle.parts).toHaveLength(1)

    // 5. Underlying close failure (with and without an opened handle) is delivered to im/publish post-hook as failure ImSendResult.
    const postResults: ImPublishResult[] = []
    const ctxFail = await bootStreaming()
    const failHandle = handleOf('fake:bot', { chat: { id: 'chat', type: 'group' } }, h.text('opened'), ['m-fail'])
    ctxFail.ctx.on('im/publish', async (_pubCtx, next) => {
      const res = await next()
      postResults.push(res)
      return res
    })
    const failingUnderlying: MessageStream = {
      update: () => {},
      close: async () => { throw new PlatformError('permission', 'nope', { published: 'no' }) },
      abort: async () => false,
      get state() { return 'open' as const },
      get handle() { return failHandle },
      strategy: 'edit',
      done: new Promise(() => {}),
    }
    vi.spyOn(ctxFail.bot, 'stream').mockReturnValueOnce(failingUnderlying)
    const sFail = await ctxFail.sender.stream(CHAT, { session: SessionId('s-fail') })
    await expect(sFail.close(h.text('boom'))).rejects.toThrow('nope')
    expect(postResults).toHaveLength(1)
    expect(postResults[0]).toMatchObject({ status: 'partial', handle: failHandle })

    const failingUnopened: MessageStream = {
      update: () => {},
      close: async () => { throw new PlatformError('permission', 'nope-unopened', { published: 'no' }) },
      abort: async () => false,
      get state() { return 'idle' as const },
      get handle() { return undefined },
      strategy: 'edit',
      done: new Promise(() => {}),
    }
    vi.spyOn(ctxFail.bot, 'stream').mockReturnValueOnce(failingUnopened)
    const sFailUnopened = await ctxFail.sender.stream(CHAT, { session: SessionId('s-fail') })
    await expect(sFailUnopened.close(h.text('boom'))).rejects.toThrow('nope-unopened')
    expect(postResults[1]).toMatchObject({ status: 'failed' })
    expect(postResults[1]?.handle).toBeUndefined()

    // 6. Refresh before any update is a no-op; aborting while close is awaiting an in-flight update exits cleanly.
    const ctxRace = await bootStreaming()
    let releaseRace!: () => void
    const raceGate = new Promise<void>((resolve) => { releaseRace = resolve })
    let raceStreamRef: ImPublishContext['stream']
    ctxRace.ctx.on('im/publish', async (pubCtx, next) => {
      raceStreamRef = pubCtx.stream
      if (!pubCtx.final) await raceGate
      return await next()
    })
    const sRace = await ctxRace.sender.stream(CHAT)
    sRace.update(h.text('r1'))
    const closeRace = sRace.close(h.text('r2'))
    await sRace.abort({ reason: 'cancelled mid-close' })
    releaseRace()
    await expect(closeRace).rejects.toThrow(/aborted/)
    raceStreamRef!.refresh()

    // 7. Aborting while close's im/publish is awaiting exits cleanly without double settling.
    const ctxRace2 = await bootStreaming()
    let enteredCloseWaterfall!: () => void
    const closeWaterfallEntered = new Promise<void>((resolve) => { enteredCloseWaterfall = resolve })
    let releaseCloseGate!: () => void
    const closeGate = new Promise<void>((resolve) => { releaseCloseGate = resolve })
    ctxRace2.ctx.on('im/publish', async (pubCtx, next) => {
      if (pubCtx.final) {
        enteredCloseWaterfall()
        await closeGate
      }
      return await next()
    })
    const sRace2 = await ctxRace2.sender.stream(CHAT)
    const closeRace2 = sRace2.close(h.text('r2'))
    await closeWaterfallEntered
    await sRace2.abort({ reason: 'cancelled during close waterfall' })
    releaseCloseGate()
    await expect(closeRace2).rejects.toThrow(/aborted/)

    // 7b. An update listener throwing AFTER abort() does not push a stale frame to underlying.update.
    const ctxLateThrow = await bootStreaming()
    let rejectLateUpdate!: (e: Error) => void
    const lateUpdateGate = new Promise<void>((_resolve, reject) => { rejectLateUpdate = reject })
    ctxLateThrow.ctx.on('im/publish', async () => { await lateUpdateGate; return { status: 'queued' } })
    const sLateThrow = await ctxLateThrow.sender.stream(CHAT)
    sLateThrow.update(h.text('will-throw-after-abort'))
    await sLateThrow.abort({ reason: 'aborted before throw' })
    rejectLateUpdate(new Error('late update boom'))
    await new Promise(resolve => setTimeout(resolve, 0))

    // 8. Aborting an already-opened stream attributes its handle on abort.
    const ctxOpenAbort = await bootStreaming()
    const openedHandle = handleOf('fake:bot', { chat: { id: 'chat', type: 'group' } }, h.text('open'), ['m-oa'])
    const openedUnderlying: MessageStream = {
      update: () => {},
      close: async () => new Promise(() => {}),
      abort: async () => false,
      get state() { return 'open' as const },
      get handle() { return openedHandle },
      strategy: 'edit',
      done: new Promise(() => {}),
    }
    vi.spyOn(ctxOpenAbort.bot, 'stream').mockReturnValueOnce(openedUnderlying)
    const sOpenAbort = await ctxOpenAbort.sender.stream(CHAT, { session: SessionId('s-oa') })
    await sOpenAbort.abort({ reason: 'stop' })
    expect(ctxOpenAbort.sender.sessionOf(ImMessageKey('fake:bot', 'm-oa'))).toBe(SessionId('s-oa'))

    // 9. Underlying stream failing with empty handle on close without content still attributes nothing cleanly.
    const ctxEmptyHandle = await bootStreaming()
    const emptyHandleUnderlying: MessageStream = {
      update: () => {},
      close: async () => { throw new Error('empty close fail') },
      abort: async () => false,
      get state() { return 'open' as const },
      get handle() { return openedHandle },
      strategy: 'edit',
      done: new Promise(() => {}),
    }
    vi.spyOn(ctxEmptyHandle.bot, 'stream').mockReturnValueOnce(emptyHandleUnderlying)
    const sEmptyHandle = await ctxEmptyHandle.sender.stream(CHAT, { session: SessionId('s-eh') })
    await expect(sEmptyHandle.close()).rejects.toThrow('empty close fail')
    expect(ctxEmptyHandle.sender.sessionOf(ImMessageKey('fake:bot', 'm-oa'))).toBe(SessionId('s-eh'))

    expect(bot.sentPayloads().length).toBeGreaterThanOrEqual(2)
    warn.mockRestore()
  })

  it('fits overflowing trees post-im/publish when fitLimit: true on both single send and stream close', async () => {
    const { ctx, bot, sender, store } = await bootStreaming(100)
    await store.put(inboundDraft(ImMessageKey('fake:bot', 'm9'), undefined), 'none')

    const longBody = h(
      'message',
      h('title', h.text('Summary')),
      h('p', h.text('A'.repeat(300))),
      h('button-group', h('button', { type: 'action', id: 'more' }, 'More')),
    )

    // Without fitLimit, real platform limit rejection fails immediately without trimming.
    const unfitted = await sender.send(CHAT, longBody, { quote: ImMessageKey('fake:bot', 'm9') })
    expect(unfitted.status).toBe('failed')
    expect(bot.sentPayloads()).toHaveLength(0)

    // With fitLimit: true, single send trims structurally, passes bot.render(), and gives im/publish post-hook the real handle.
    const seenHandles: string[] = []
    ctx.on('im/publish', async (_pubCtx, next) => {
      const res = await next()
      if (res.handle?.parts[0]?.id !== undefined) seenHandles.push(res.handle.parts[0].id)
      return res
    })

    const fittedSend = await sender.send(CHAT, longBody, {
      quote: ImMessageKey('fake:bot', 'm9'),
      fitLimit: true,
    })
    expect(fittedSend.status).toBe('confirmed')
    expect(fittedSend.handle?.parts[0]?.id).toBeDefined()
    expect(seenHandles).toEqual([fittedSend.handle!.parts[0]!.id])
    const sentText = bot.payloadText(bot.sentPayloads().at(-1))
    expect(sentText).toContain(TRUNCATION_NOTICE)
    expect(bot.operations.at(-1)?.payload).toMatchObject({ quote: 'm9' })

    // Stream close with fitLimit: true recovers from StreamLimitError (and unpublished PlatformError('limit')) and returns real handle.
    const stream = await sender.stream(CHAT, {
      quote: ImMessageKey('fake:bot', 'm9'),
      operationId: 'op-stream-fit',
      fitLimit: true,
    })
    const fittedStreamRes = await stream.close(longBody)
    expect(fittedStreamRes.handle.parts[0]?.id).toBeDefined()
    expect(stream.state).toBe('closed')
    expect(stream.handle).toBe(fittedStreamRes.handle)
    expect(seenHandles).toHaveLength(2)
    expect(seenHandles[1]).toBe(fittedStreamRes.handle.parts[0]!.id)
    expect(bot.payloadText(bot.sentPayloads().at(-1))).toContain(TRUNCATION_NOTICE)

    // Also verify StreamLimitError recovery on an un-receipted stream with fitLimit: true.
    const limitUnderlying: MessageStream = {
      update: () => {},
      close: async () => { throw new StreamLimitError({ kind: 'size', message: 'too big for stream' }) },
      abort: async () => true,
      get state() { return 'failed' as const },
      get handle() { return undefined },
      strategy: 'edit',
      done: new Promise(() => {}),
    }
    vi.spyOn(bot, 'stream').mockReturnValueOnce(limitUnderlying)
    const stream2 = await sender.stream(CHAT, { fitLimit: true })
    const fittedStream2 = await stream2.close(longBody)
    expect(fittedStream2.handle.parts[0]?.id).toBeDefined()
    expect(stream2.state).toBe('closed')
    expect(seenHandles[2]).toBe(fittedStream2.handle.parts[0]!.id)
  })

  it('prevents bot.send() fallback when stream.abort() is called during fitElementTree()', async () => {
    const { ctx, bot, sender, pool } = await bootStreaming(100)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const longBody = h('message', h('p', h.text('B'.repeat(300))))

    const limitUnderlying: MessageStream = {
      update: () => {},
      close: async () => { throw new StreamLimitError({ kind: 'size', message: 'too big for stream' }) },
      abort: async () => true,
      get state() { return 'failed' as const },
      get handle() { return undefined },
      strategy: 'edit',
      done: new Promise(() => {}),
    }
    vi.spyOn(bot, 'stream').mockReturnValueOnce(limitUnderlying)

    let enteredFit!: () => void
    const fitEntered = new Promise<void>((resolve) => { enteredFit = resolve })
    let releaseFit!: () => void
    const fitGate = new Promise<void>((resolve) => { releaseFit = resolve })
    const originalRender = bot.render.bind(bot)
    let pausedOnce = false
    vi.spyOn(bot, 'render').mockImplementation(async (...args) => {
      if (!pausedOnce) {
        pausedOnce = true
        enteredFit()
        await fitGate
      }
      return await originalRender(...args)
    })
    const sendSpy = vi.spyOn(bot, 'send')

    const stream = await sender.stream(CHAT, { operationId: 'op-fit-abort', fitLimit: true })
    const closePromise = stream.close(longBody)
    await fitEntered
    await stream.abort({ recall: true, reason: 'cancelled during fit' })
    releaseFit()

    await expect(closePromise).rejects.toThrow(/cancelled during fit/)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(sendSpy).not.toHaveBeenCalled()
    expect(bot.sentPayloads()).toHaveLength(0)
    expect(receiptsOf(pool).get('op-fit-abort')).toMatchObject({ status: 'failed' })
    warn.mockRestore()
  })
})
