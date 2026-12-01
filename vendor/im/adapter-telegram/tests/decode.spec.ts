import { describe, expect, it } from 'vitest'
import { entitiesToElements } from '@deepseek-ai/cordis-plugin-im-adapter-telegram'
import { h } from '@deepseek-ai/satori-element'
import { Long } from '@mtcute/core'
import { message, mountTelegram, until } from './fixtures/fake.ts'

const str = (nodes: ReturnType<typeof entitiesToElements>) => nodes.map(node => typeof node === 'string' ? node : node.toString()).join('')

const groupChat = { type: 'chat' as const, id: -5308013400, displayName: 'test group' }

describe('decode', () => {
  it('turns nested and overlapping entities into elements', () => {
    expect(str(entitiesToElements('bold both', [
      { _: 'messageEntityBold', offset: 0, length: 9 },
      { _: 'messageEntityItalic', offset: 5, length: 4 },
    ]))).toBe('<b>bold <i>both</i></b>')
    expect(str(entitiesToElements('abcdef', [
      { _: 'messageEntityBold', offset: 0, length: 4 },
      { _: 'messageEntityItalic', offset: 2, length: 4 },
    ]))).toBe('<b>ab<i>cd</i></b><i>ef</i>')
    expect(str(entitiesToElements('a\nb', []))).toBe('a<br/>b')
  })

  it('decodes links, mentions, custom emoji, code and blocks', () => {
    const text = 'site @ann Bob 😀 x()\ncode\nquote'
    const out = str(entitiesToElements(text, [
      { _: 'messageEntityUrl', offset: 0, length: 4 },
      { _: 'messageEntityMention', offset: 5, length: 4 },
      { _: 'messageEntityMentionName', offset: 10, length: 3, userId: 7 },
      { _: 'messageEntityCustomEmoji', offset: 14, length: 2, documentId: Long.fromNumber(99) },
      { _: 'messageEntityCode', offset: 17, length: 3 },
      { _: 'messageEntityPre', offset: 21, length: 4, language: 'sh' },
      { _: 'messageEntityBlockquote', offset: 26, length: 5 },
    ]))
    expect(out).toBe('<a href="https://site">site</a> <at type="user" id="@ann" name="ann"/> <at type="user" id="7" name="Bob"/> <emoji id="99" name="😀"/> <code>x()</code><br/><pre lang="sh">code</pre><br/><blockquote>quote</blockquote>')
  })

  it('publishes a private message with media URLs, addressed to the bot', async () => {
    const { ctx, bot } = await mountTelegram()
    const seen: unknown[] = []
    ctx.on('message', session => void seen.push(session.message))
    bot.fake.onNewMessage.emit(message({
      id: 3,
      text: 'look',
      media: { type: 'document', fileId: 'FID', fileName: 'a.pdf', mimeType: 'application/pdf', fileSize: 10 },
    }))
    await until(() => seen.length === 1)
    const inbound = seen[0] as { id: string; chat: unknown; content: { toString(): string }; mentions: unknown; referrer: unknown }
    expect(inbound.id).toBe('3')
    expect(inbound.chat).toEqual({ id: '5192080494', type: 'direct', name: 'Ann' })
    expect(inbound.mentions).toEqual({ self: true, all: false, users: [] })
    expect(inbound.content.toString()).toBe('<message><p>look</p><file src="satori:telegram/9073250651/file/FID?chat=5192080494&amp;message=3&amp;name=a.pdf&amp;mime=application%2Fpdf" name="a.pdf" size="10"/></message>')
    expect(inbound.referrer).toEqual({ chat: '5192080494', message: 3 })
  })

  it('collects an album into one message', async () => {
    const { ctx, bot } = await mountTelegram()
    const seen: { id: string; content: { toString(): string }; raw: unknown }[] = []
    ctx.on('message', session => void seen.push(session.message as never))
    bot.fake.onMessageGroup.emit([
      message({ id: 10, media: { type: 'photo', fileId: 'P1', width: 1, height: 1 } }),
      message({ id: 11, text: 'caption', media: { type: 'video', fileId: 'V1', duration: 3 } }),
    ])
    await until(() => seen.length === 1)
    expect(seen[0]!.id).toBe('10')
    expect(seen[0]!.content.toString()).toMatch(/^<message><p>caption<\/p><img src="satori:telegram\/9073250651\/file\/P1[^"]*" width="1" height="1"\/><video src="[^"]*V1[^"]*" duration="3"\/><\/message>$/)
    expect(seen[0]!.raw).toEqual({ ids: [10, 11], chat: '5192080494' })
  })

  it('decides whether a group message addresses the bot', async () => {
    const { ctx, bot } = await mountTelegram()
    const seen: { mentions: { self: boolean } }[] = []
    ctx.on('message', session => void seen.push(session.message as never))
    const emit = (fields: Parameters<typeof message>[0]) => bot.fake.onNewMessage.emit(message({ chat: groupChat, ...fields }))
    emit({ id: 1, text: 'chatter' })
    emit({ id: 2, text: 'hi @Satori_tg_test_bot', entities: [{ _: 'messageEntityMention', offset: 3, length: 19 }] })
    emit({ id: 3, text: '/help@satori_tg_test_bot', entities: [{ _: 'messageEntityBotCommand', offset: 0, length: 24 }] })
    emit({ id: 4, text: 'reply', reply: { id: 1, sender: { type: 'user', id: 9073250651 } } })
    emit({ id: 5, text: 'flagged', isMention: true })
    await until(() => seen.length === 5)
    expect(seen.map(item => item.mentions.self)).toEqual([false, true, true, true, true])
  })

  it('drops service messages and, by default, its own messages', async () => {
    const { ctx, bot } = await mountTelegram()
    const seen: unknown[] = []
    ctx.on('message', session => void seen.push(session))
    bot.fake.onNewMessage.emit(message({ id: 1, isService: true }))
    bot.fake.onNewMessage.emit(message({ id: 2, text: 'mine', isOutgoing: true }))
    bot.fake.onNewMessage.emit(message({ id: 3, text: 'theirs' }))
    await until(() => seen.length === 1)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(seen).toHaveLength(1)
  })

  it('carries the reply and the forum topic', async () => {
    const { ctx, bot } = await mountTelegram()
    const seen: { quote?: unknown; thread?: unknown; referrer: unknown }[] = []
    ctx.on('message', session => void seen.push(session.message as never))
    bot.fake.onNewMessage.emit(message({ id: 8, text: 'in topic', chat: groupChat, topic: true, reply: { id: 4, threadId: 4 } }))
    await until(() => seen.length === 1)
    expect(seen[0]!.quote).toEqual({ id: '4' })
    expect(seen[0]!.thread).toEqual({ id: '4' })
    expect(seen[0]!.referrer).toEqual({ chat: '-5308013400', message: 8, thread: 4 })
    // A reply into the topic follows it.
    await bot.send({ chat: { id: '-5308013400', type: 'group' }, thread: true, referrer: seen[0]!.referrer }, [h('p', 'ok')])
    expect(bot.fake.of('sendText')[0]!.args[2]).toMatchObject({ threadId: 4 })
  })
})
