import { describe, expect, it } from 'vitest'
import { createThreadChat, PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { h } from '@deepseek-ai/satori-element'
import { markdown } from '@deepseek-ai/cordis-plugin-im-markdown'
import { tl } from '@mtcute/core'
import { direct, group, image, mountTelegram, until } from './fixtures/fake.ts'

const fast = { draft: true, draftIntervalMs: 0, editIntervalMs: 0, canStop: false }

describe('stream drivers', () => {
  it('streams a rich draft and publishes the final state under the draft id', async () => {
    const { bot } = await mountTelegram({ stream: fast })
    const stream = bot.stream(direct, { intervalMs: 1, firstDelayMs: 0 })
    stream.update(markdown('# one'))
    await until(() => bot.fake.drafts[0]?.states.length === 1)
    stream.update(markdown('# one\n\ntwo'))
    await until(() => bot.fake.drafts[0]!.states.length === 2)
    const result = await stream.close(markdown('# one\n\ntwo\n\n- three'))
    const draft = bot.fake.drafts[0]!
    expect(draft.kind).toBe('rich')
    expect(draft.states[0]).toEqual({ type: 'blocks', blocks: [{ _: 'pageBlockHeading1', text: { _: 'textPlain', text: 'one' } }] })
    const [final] = bot.fake.of('sendRichMessage')
    expect((final!.args[1] as { randomId: string }).randomId).toBe(`long:${draft.randomId.toString()}`)
    expect(draft.disposed).toBe(true)
    expect(result.handle.parts).toEqual([expect.objectContaining({ id: '100', kind: 'rich' })])
    expect(bot.fake.of('editMessage')).toEqual([])
  })

  it('streams a text draft, previews only text, and sends the final message once', async () => {
    const { bot } = await mountTelegram({ stream: fast, richMessages: 'off' })
    const stream = bot.stream(direct, { intervalMs: 1, firstDelayMs: 0 })
    stream.update([h('p', h('b', 'hel'))])
    await until(() => bot.fake.drafts[0]?.states.length === 1)
    const result = await stream.close([h('p', h('b', 'hello'))])
    expect(bot.fake.drafts[0]!.states[0]).toEqual({ text: 'hel', entities: [{ _: 'messageEntityBold', offset: 0, length: 3 }] })
    expect(bot.fake.of('sendText')).toHaveLength(1)
    expect(result.handle.parts[0]!.kind).toBe('text')
  })

  it('falls back to a published message and edits when the chat refuses drafts', async () => {
    const { bot } = await mountTelegram({ stream: fast, richMessages: 'off' })
    bot.fake.failures.set('draft.send', [new tl.RpcError(400, 'PEER_ID_INVALID')])
    const stream = bot.stream(direct, { intervalMs: 1, firstDelayMs: 0 })
    stream.update([h('p', 'a')])
    await until(() => bot.fake.of('sendText').length === 1)
    stream.update([h('p', 'ab')])
    await until(() => bot.fake.of('editMessage').length === 1)
    await stream.close([h('p', 'abc')])
    expect(bot.fake.of('editMessage').map(call => (call.args[0] as { text: { text: string } }).text.text)).toEqual(['ab', 'abc'])
  })

  it('stops previewing once the reader stops the draft, and still publishes the final state', async () => {
    const { bot } = await mountTelegram({ stream: { ...fast, canStop: true }, richMessages: 'off' })
    const stream = bot.stream(direct, { intervalMs: 1, firstDelayMs: 0 })
    stream.update([h('p', 'a')])
    await until(() => bot.fake.drafts[0]?.states.length === 1)
    bot.fake.drafts[0]!.controller.abort()
    stream.update([h('p', 'ab')])
    await new Promise(resolve => setTimeout(resolve, 30))
    await stream.close([h('p', 'abc')])
    expect(bot.fake.drafts[0]!.states).toHaveLength(1)
    expect(bot.fake.drafts[0]!.disposed).toBe(true)
    expect((bot.fake.of('sendText')[0]!.args[1] as { text: string }).text).toBe('abc')
  })

  it('disposes the draft when aborted, when final send fails, and when final state resends as multiple messages', async () => {
    // (a) abort()
    {
      const { bot } = await mountTelegram({ stream: fast, richMessages: 'off' })
      const stream = bot.stream(direct, { intervalMs: 1, firstDelayMs: 0 })
      stream.update([h('p', 'a')])
      await until(() => bot.fake.drafts[0]?.states.length === 1)
      await stream.abort()
      await expect(stream.done).rejects.toThrow()
      expect(bot.fake.drafts[0]!.disposed).toBe(true)
    }

    // (b) sendPayload failure on close()
    {
      const { bot } = await mountTelegram({ stream: fast, richMessages: 'off' })
      const stream = bot.stream(direct, { intervalMs: 1, firstDelayMs: 0 })
      stream.update([h('p', 'a')])
      await until(() => bot.fake.drafts[0]?.states.length === 1)
      bot.fake.failures.set('sendText', [new tl.RpcError(403, 'CHAT_WRITE_FORBIDDEN')])
      await expect(stream.close([h('p', 'final')])).rejects.toThrow()
      expect(bot.fake.drafts[0]!.disposed).toBe(true)
    }

    // (c) resend because final state splits into multiple messages
    {
      const { bot } = await mountTelegram({ stream: fast, richMessages: 'off' })
      const stream = bot.stream(direct, { intervalMs: 1, firstDelayMs: 0 })
      stream.update([h('p', 'short')])
      await until(() => bot.fake.drafts[0]?.states.length === 1)
      const result = await stream.close([h('p', 'x'.repeat(5000))])
      expect(result.handle.parts.length).toBeGreaterThan(1)
      expect(bot.fake.drafts[0]!.disposed).toBe(true)
    }
  })

  it('streams by editing in a group', async () => {
    const { bot } = await mountTelegram({ stream: fast, richMessages: 'off' })
    const stream = bot.stream(group, { intervalMs: 1, firstDelayMs: 0 })
    stream.update([h('p', 'a')])
    await until(() => bot.fake.of('sendText').length === 1)
    stream.update([h('p', 'ab')])
    await until(() => bot.fake.of('editMessage').length === 1)
    const result = await stream.close([h('p', 'abc')])
    expect(bot.fake.createStreamingDraft).toBeDefined()
    expect(bot.fake.of('createStreamingDraft')).toEqual([])
    expect(result.handle.edits).toBe(2)
  })

  it('streams by editing in a private chat when drafts are off', async () => {
    const { bot } = await mountTelegram({ stream: { ...fast, draft: false }, richMessages: 'off' })
    const stream = bot.stream(direct, { intervalMs: 1, firstDelayMs: 0 })
    stream.update([h('p', 'a')])
    await until(() => bot.fake.of('sendText').length === 1)
    await stream.close([h('p', 'ab')])
    expect(bot.fake.of('createStreamingDraft')).toEqual([])
    expect(bot.fake.of('editMessage')).toHaveLength(1)
  })

  it('recalls and resends when the final state changes the message kind', async () => {
    const { bot } = await mountTelegram({ stream: fast, richMessages: 'off' })
    const stream = bot.stream(group, { intervalMs: 1, firstDelayMs: 0 })
    stream.update([h('p', 'text first')])
    await until(() => bot.fake.of('sendText').length === 1)
    const result = await stream.close([h('p', 'and a picture'), h('img', { src: image })])
    expect(bot.fake.of('deleteMessagesById')[0]!.args).toEqual([-5308013400, [100], { revoke: true }])
    expect(bot.fake.of('sendMedia')).toHaveLength(1)
    expect(result.handle.parts[0]!.kind).toBe('media')
  })

  it('keeps the edit interval between two edits', async () => {
    const { bot } = await mountTelegram({ stream: { ...fast, editIntervalMs: 120 }, richMessages: 'off' })
    const stream = bot.stream(group, { intervalMs: 1, firstDelayMs: 0 })
    stream.update([h('p', 'a')])
    await until(() => bot.fake.of('sendText').length === 1)
    const sent = Date.now()
    stream.update([h('p', 'ab')])
    await until(() => bot.fake.of('editMessage').length === 1, 1000)
    expect(Date.now() - sent).toBeGreaterThanOrEqual(100)
    await stream.close([h('p', 'ab')])
  })

  it('streams by editing into a forum topic thread chat and preserves topic on recall-and-resend', async () => {
    const { bot } = await mountTelegram({ stream: fast, richMessages: 'off' })
    const topic = { chat: createThreadChat(group.chat, '7') }
    const stream = bot.stream(topic, { intervalMs: 1, firstDelayMs: 0 })
    stream.update([h('p', 'a')])
    await until(() => bot.fake.of('sendText').length === 1)
    expect(bot.fake.of('createStreamingDraft')).toEqual([])
    expect(bot.fake.of('sendText')[0]!.args[0]).toBe(-5308013400)
    expect(bot.fake.of('sendText')[0]!.args[2]).toMatchObject({ threadId: 7 })
    stream.update([h('p', 'ab')])
    await until(() => bot.fake.of('editMessage').length === 1)
    expect(bot.fake.of('editMessage')[0]!.args[0]).toMatchObject({ chatId: -5308013400, message: 100 })
    // Kind change triggers recall on parent peer and resend into the same topic.
    const result = await stream.close([h('p', 'with photo'), h('img', { src: image })])
    expect(bot.fake.of('deleteMessagesById')[0]!.args).toEqual([-5308013400, [100], { revoke: true }])
    expect(bot.fake.of('sendMedia')[0]!.args[0]).toBe(-5308013400)
    expect(bot.fake.of('sendMedia')[0]!.args[2]).toMatchObject({ threadId: 7 })
    expect(result.handle.parts[0]!.kind).toBe('media')
  })

  it('streams a draft into a direct thread chat with parent peer and topic id', async () => {
    const { bot } = await mountTelegram({ stream: fast, richMessages: 'off' })
    const directTopic = { chat: createThreadChat(direct.chat, '9') }
    const stream = bot.stream(directTopic, { intervalMs: 1, firstDelayMs: 0 })
    stream.update([h('p', 'hel')])
    await until(() => bot.fake.drafts[0]?.states.length === 1)
    expect(bot.fake.of('createStreamingDraft')[0]!.args).toEqual([5192080494, { threadId: 9, mode: 'replace' }])
    await stream.close([h('p', 'hello')])
    expect(bot.fake.of('sendText')[0]!.args[0]).toBe(5192080494)
    expect(bot.fake.of('sendText')[0]!.args[2]).toMatchObject({ threadId: 9 })
  })

  it('rejects streaming into an invalid thread chat before sending anything', async () => {
    const { bot } = await mountTelegram({ stream: fast, richMessages: 'off' })
    const malformed = bot.stream({ chat: { id: '-5308013400#7', type: 'thread' } }, { intervalMs: 1, firstDelayMs: 0 })
    await expect(malformed.close([h('p', 'hi')])).rejects.toSatisfy((error: unknown) =>
      PlatformError.is(error) && error.kind === 'invalid' && error.published === 'no')

    const nonNumericGroup = bot.stream({
      chat: { id: '-5308013400#abc', type: 'thread', parent: group.chat, rootMessageId: 'abc' },
    }, { intervalMs: 1, firstDelayMs: 0 })
    nonNumericGroup.update([h('p', 'a')])
    await expect(nonNumericGroup.close([h('p', 'hi')])).rejects.toSatisfy((error: unknown) =>
      PlatformError.is(error) && error.kind === 'invalid' && error.published === 'no')

    const nonNumericDirect = bot.stream({
      chat: { id: '5192080494#abc', type: 'thread', parent: direct.chat, rootMessageId: 'abc' },
    }, { intervalMs: 1, firstDelayMs: 0 })
    nonNumericDirect.update([h('p', 'a')])
    await expect(nonNumericDirect.close([h('p', 'hi')])).rejects.toSatisfy((error: unknown) =>
      PlatformError.is(error) && error.kind === 'invalid' && error.published === 'no')

    expect(bot.fake.of('sendText')).toEqual([])
    expect(bot.fake.of('createStreamingDraft')).toEqual([])
  })
})
