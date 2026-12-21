import { describe, expect, it } from 'vitest'
import { type ChatRef, createThreadChat, PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { peerOf, threadOf } from '@deepseek-ai/cordis-plugin-im-adapter-telegram'
import { h } from '@deepseek-ai/satori-element'
import { markdown } from '@deepseek-ai/cordis-plugin-im-markdown'
import { tl } from '@mtcute/core'
import { direct, group, image, mountTelegram } from './fixtures/fake.ts'

describe('send', () => {
  it('sends text with its entities, reply target, thread chat and keyboard', async () => {
    const { bot } = await mountTelegram({ richMessages: 'off' })
    const target = { chat: createThreadChat(group.chat, '7') }
    const result = await bot.send(target, [h('quote', { id: '55' }), h('p', h('b', 'hi')), h('button', { type: 'action', id: 'go' }, 'Go')], { silent: true })
    const [call] = bot.fake.of('sendText')
    expect(call!.args).toEqual([-5308013400, { text: 'hi', entities: [{ _: 'messageEntityBold', offset: 0, length: 2 }] }, {
      replyTo: 55,
      threadId: 7,
      silent: true,
      replyMarkup: { type: 'inline', buttons: [[{ type: 'callback', text: 'Go', data: 'bytes:go', requiresPassword: undefined, style: undefined }]] },
      disableWebPreview: true,
    }])
    expect(result.handle.parts).toEqual([{ id: '100', kind: 'text', time: expect.any(Number), raw: { chat: '-5308013400', ids: [100] } }])
    expect('thread' in result.handle.parts[0]!).toBe(false)
  })

  it('derives one stable random id per part from the idempotency key', async () => {
    const { bot } = await mountTelegram({ richMessages: 'off' })
    await bot.send(direct, [h('p', 'a')], { idempotencyKey: 'k' })
    await bot.send(direct, [h('p', 'a')], { idempotencyKey: 'k' })
    const [first, second] = bot.fake.of('sendText')
    expect((first!.args[2] as { randomId: string }).randomId).toMatch(/^long:/)
    expect((first!.args[2] as { randomId: string }).randomId).toBe((second!.args[2] as { randomId: string }).randomId)
  })

  it('retries a flood wait and then succeeds', async () => {
    const { bot } = await mountTelegram({ richMessages: 'off' })
    bot.fake.failures.set('sendText', [new tl.RpcError(420, 'FLOOD_WAIT_0')])
    const result = await bot.send(direct, [h('p', 'retry me')])
    expect(bot.fake.of('sendText')).toHaveLength(2)
    expect(result.handle.parts).toHaveLength(1)
  })

  it('uploads media once and sends albums with the caption on the first item', async () => {
    const { bot } = await mountTelegram({ richMessages: 'off' })
    await bot.send(direct, [h('p', 'cap'), h('img', { src: image }), h('img', { src: `${image}#2` })])
    // A second message with the same sources uploads nothing again (the core cache).
    await bot.send(direct, [h('img', { src: image })])
    expect(bot.fake.of('uploadMedia')).toHaveLength(2)
    const [album] = bot.fake.of('sendMediaGroup')
    expect(album!.args[1]).toEqual([
      { type: 'photo', file: 'fid:photo:unnamed', caption: { text: 'cap', entities: [] } },
      { type: 'photo', file: 'fid:photo:unnamed' },
    ])
    expect(album!.args[2]).toEqual({ invertMedia: true })
  })

  it('names an upload after the element name', async () => {
    const { bot } = await mountTelegram({ richMessages: 'off' })
    await bot.send(direct, [h('file', { src: 'data:text/plain;base64,aGk=', name: 'a.txt' })])
    expect(bot.fake.of('uploadMedia')[0]!.args[0]).toMatchObject({ type: 'document', fileName: 'a.txt' })
  })

  it('records every message of an album and deletes them all', async () => {
    const { bot } = await mountTelegram({ richMessages: 'off' })
    const result = await bot.send(direct, [h('img', { src: image }), h('img', { src: `${image}#2` })])
    expect(result.handle.parts).toEqual([expect.objectContaining({ id: '100', kind: 'album', raw: { chat: '5192080494', ids: [100, 101] } })])
    await bot.delete(result.handle)
    expect(bot.fake.of('deleteMessagesById')[0]!.args).toEqual([5192080494, [100, 101], { revoke: true }])
  })

  it('sends a rich message as blocks with media files', async () => {
    const { bot } = await mountTelegram()
    await bot.send(direct, [h('h1', 'T'), h('img', { src: image })])
    const [call] = bot.fake.of('sendRichMessage')
    expect(call!.args[1]).toEqual({
      content: {
        type: 'blocks',
        blocks: [
          { _: 'pageBlockHeading1', text: { _: 'textPlain', text: 'T' } },
          { block: { _: 'pageBlockPhoto', photoId: 'long:0', caption: { _: 'pageCaption', text: { _: 'textEmpty' }, credit: { _: 'textEmpty' } } }, file: 'fid:photo:unnamed' },
        ],
      },
    })
  })

  it('persists hashed callback keys before the message is sent', async () => {
    const { bot } = await mountTelegram({ richMessages: 'off' })
    const id = `x:${'z'.repeat(70)}`
    await bot.send(direct, [h('p', 'x'), h('button', { type: 'action', id }, 'Z')])
    const data = (bot.fake.of('sendText')[0]!.args[2] as { replyMarkup: { buttons: { data: string }[][] } }).replyMarkup.buttons[0]![0]!.data.slice('bytes:'.length)
    expect(bot.storage.callback(data)).toMatchObject({ id })
  })

  it('edits in place, treats MESSAGE_NOT_MODIFIED as success and refuses a kind change', async () => {
    const { bot } = await mountTelegram({ richMessages: 'off' })
    const sent = await bot.send(group, [h('p', 'v1')])
    await bot.edit(sent.handle, [h('p', 'v2')], { strategy: 'in-place' })
    expect(bot.fake.of('editMessage')[0]!.args[0]).toEqual({ chatId: -5308013400, message: 100, text: { text: 'v2', entities: [] }, disableWebPreview: true })
    bot.fake.failures.set('editMessage', [new tl.RpcError(400, 'MESSAGE_NOT_MODIFIED')])
    await expect(bot.edit(sent.handle, [h('p', 'v2')], { strategy: 'in-place' })).resolves.toBeDefined()
    await expect(bot.edit(sent.handle, [h('img', { src: image })], { strategy: 'in-place' })).rejects.toMatchObject({ kind: 'invalid' })
    const replaced = await bot.edit(sent.handle, [h('img', { src: image })], { strategy: 'replace' })
    expect(replaced.handle.parts[0]!.kind).toBe('media')
    expect(bot.fake.of('deleteMessagesById')).toHaveLength(1)
  })

  it('edits a rich message with a rich payload', async () => {
    const { bot } = await mountTelegram()
    const sent = await bot.send(group, markdown('# a\n\n- x'))
    await bot.edit(sent.handle, markdown('# b\n\n- y'))
    expect(bot.fake.of('editMessage')[0]!.args[0]).toMatchObject({ chatId: -5308013400, message: 100, richMessage: { type: 'blocks' } })
  })

  it('rebuilds a handle after a restart and edits it', async () => {
    const { bot } = await mountTelegram({ richMessages: 'off' })
    const handle = bot.handleOf({ id: '99', chat: group.chat }, 'text')
    await bot.edit(handle, [h('p', 'after restart')], { strategy: 'in-place' })
    expect(bot.fake.of('editMessage')[0]!.args[0]).toMatchObject({ message: 99 })
  })

  it('sets and removes reactions', async () => {
    const { bot } = await mountTelegram()
    await bot.createReaction!({ id: '5', chat: group.chat }, '👍')
    await bot.deleteReaction!({ id: '5', chat: group.chat }, '👍')
    expect(bot.fake.of('sendReaction').map(call => call.args[0])).toEqual([
      { chatId: -5308013400, message: 5, emoji: '👍' },
      { chatId: -5308013400, message: 5, emoji: null },
    ])
  })

  it('refuses a chat id that is not a Telegram id', async () => {
    const { bot } = await mountTelegram({ richMessages: 'off' })
    await expect(bot.send({ chat: { id: 'group:abc', type: 'group' } }, [h('p', 'x')])).rejects.toMatchObject({ kind: 'invalid', published: 'no' })
  })

  it('sends rich, media, and album payloads to a forum topic thread chat', async () => {
    const { bot } = await mountTelegram()
    const target = { chat: createThreadChat(group.chat, '12') }
    await bot.send(target, [h('h1', 'Topic title')])
    await bot.send(target, [h('img', { src: image })])
    await bot.send(target, [h('img', { src: image }), h('img', { src: `${image}#2` })])
    expect(bot.fake.of('sendRichMessage')[0]!.args[0]).toBe(-5308013400)
    expect(bot.fake.of('sendRichMessage')[0]!.args[1]).toMatchObject({ threadId: 12 })
    expect(bot.fake.of('sendMedia')[0]!.args[0]).toBe(-5308013400)
    expect(bot.fake.of('sendMedia')[0]!.args[2]).toMatchObject({ threadId: 12 })
    expect(bot.fake.of('sendMediaGroup')[0]!.args[0]).toBe(-5308013400)
    expect(bot.fake.of('sendMediaGroup')[0]!.args[2]).toMatchObject({ threadId: 12 })
  })

  it('edits in place, replaces, deletes, and reacts on a thread chat using the parent peer', async () => {
    const { bot } = await mountTelegram({ richMessages: 'off' })
    const topicChat = createThreadChat(group.chat, '19')
    const sent = await bot.send({ chat: topicChat }, [h('p', 'v1')])
    expect(bot.fake.of('sendText')[0]!.args[0]).toBe(-5308013400)
    expect(bot.fake.of('sendText')[0]!.args[2]).toMatchObject({ threadId: 19 })

    await bot.edit(sent.handle, [h('p', 'v2')], { strategy: 'in-place' })
    expect(bot.fake.of('editMessage')[0]!.args[0]).toEqual({
      chatId: -5308013400,
      message: 100,
      text: { text: 'v2', entities: [] },
      disableWebPreview: true,
    })

    const replaced = await bot.edit(sent.handle, [h('img', { src: image })], { strategy: 'replace' })
    expect(bot.fake.of('deleteMessagesById')[0]!.args).toEqual([-5308013400, [100], { revoke: true }])
    expect(bot.fake.of('sendMedia')[0]!.args[0]).toBe(-5308013400)
    expect(bot.fake.of('sendMedia')[0]!.args[2]).toMatchObject({ threadId: 19 })

    await bot.createReaction!({ id: replaced.handle.parts[0]!.id, chat: topicChat }, '🔥')
    await bot.deleteReaction!({ id: replaced.handle.parts[0]!.id, chat: topicChat }, '🔥')
    expect(bot.fake.of('sendReaction').map(call => call.args[0])).toEqual([
      { chatId: -5308013400, message: 101, emoji: '🔥' },
      { chatId: -5308013400, message: 101, emoji: null },
    ])

    await bot.delete(replaced.handle)
    expect(bot.fake.of('deleteMessagesById')[1]!.args).toEqual([-5308013400, [101], { revoke: true }])
  })

  it('rejects invalid thread chats with PlatformError invalid unpublished', async () => {
    const { bot } = await mountTelegram({ richMessages: 'off' })
    const badChats: ChatRef[] = [
      { id: '-5308013400#7', type: 'thread' },
      { id: '-5308013400#7', type: 'thread', rootMessageId: '7' },
      { id: '-5308013400#7', type: 'thread', parent: group.chat },
      { id: '-5308013400#abc', type: 'thread', parent: group.chat, rootMessageId: 'abc' },
      { id: '-5308013400#0', type: 'thread', parent: group.chat, rootMessageId: '0' },
      { id: '-5308013400#-4', type: 'thread', parent: group.chat, rootMessageId: '-4' },
      { id: '-5308013400#9007199254740992', type: 'thread', parent: group.chat, rootMessageId: '9007199254740992' },
      { id: 'group:abc#7', type: 'thread', parent: { id: 'group:abc', type: 'group' }, rootMessageId: '7' },
      { id: '-5308013400#4#7', type: 'thread', parent: createThreadChat(group.chat, '4'), rootMessageId: '7' },
    ]
    for (const chat of badChats) {
      await expect(bot.send({ chat }, [h('p', 'x')])).rejects.toSatisfy((error: unknown) =>
        PlatformError.is(error) && error.kind === 'invalid' && error.published === 'no')
    }
    expect(bot.fake.of('sendText')).toEqual([])

    expect(threadOf(group)).toBeUndefined()
    expect(peerOf({ chat: createThreadChat(group.chat, '7') })).toBe(-5308013400)
    expect(threadOf({ chat: createThreadChat(group.chat, '7') })).toBe(7)
    expect(() => peerOf({ chat: { id: '-5308013400#7', type: 'thread' } })).toThrow(PlatformError)
    expect(() => threadOf({ chat: { id: '-5308013400#7', type: 'thread' } })).toThrow(PlatformError)
  })
})
