import { describe, expect, it } from 'vitest'
import { h } from '@deepseek-ai/satori-element'
import { markdown } from '@deepseek-ai/cordis-plugin-im-markdown'
import { tl } from '@mtcute/core'
import { direct, group, image, mountTelegram } from './fixtures/fake.ts'

describe('send', () => {
  it('sends text with its entities, reply target, thread and keyboard', async () => {
    const { bot } = await mountTelegram({ richMessages: 'off' })
    const target = { ...group, thread: '7' }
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
})
