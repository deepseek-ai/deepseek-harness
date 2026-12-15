import { describe, expect, it, vi } from 'vitest'
import { createThreadChat, PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { MemoryTelegramStore } from '@deepseek-ai/cordis-plugin-im-adapter-telegram'
import { Long, tl } from '@mtcute/core'
import { direct, group, message, mountTelegram, until } from './fixtures/fake.ts'

/** A duck-typed callback query. */
function query(data: string, id = 77) {
  return {
    id: Long.fromNumber(id),
    dataStr: data,
    user: { type: 'user', id: 5192080494, displayName: 'Ann' },
    chat: { type: 'user', id: 5192080494, displayName: 'Ann' },
    messageId: 12,
  }
}

describe('lifecycle', () => {
  it('logs in with the token, reports the account and goes online', async () => {
    const { bot } = await mountTelegram()
    expect(bot.id).toBe('telegram:9073250651')
    expect(bot.selfId).toBe('9073250651')
    expect(bot.username).toBe('satori_tg_test_bot')
    expect(bot.status).toBe(1)
    expect(bot.fake.of('start')[0]!.args[0]).toMatchObject({ botToken: expect.stringMatching(/^9073250651:/) })
  })

  it('stays offline with the error when the login fails', async () => {
    const { bot } = await mountTelegram({}, {
      prepare: (instance) => {
        instance.fake.login = () => {
          throw new tl.RpcError(400, 'ACCESS_TOKEN_INVALID')
        }
      },
    })
    expect(bot.status).toBe(0)
    expect(bot.error).toMatchObject({ text: 'ACCESS_TOKEN_INVALID' })
  })

  it('waits out a flood wait on login, and a disconnect ends the wait', async () => {
    let attempts = 0
    const { ctx, bot } = await mountTelegram({}, {
      online: false,
      prepare: (instance) => {
        instance.fake.login = () => {
          attempts++
          if (attempts === 1) throw new tl.RpcError(420, 'FLOOD_WAIT_0')
          if (attempts === 2) throw new tl.RpcError(420, 'FLOOD_WAIT_3600')
          return { id: 1, username: 'b', displayName: 'b', isBot: true }
        }
      },
    })
    await until(() => attempts === 2)
    expect(bot.status).toBe(2)
    await ctx.fiber.dispose()
    expect(attempts).toBe(2)
    expect(bot.status).toBe(0)
  })

  it('replaces a stored session the platform refuses', async () => {
    const store = new MemoryTelegramStore()
    await store.writeGrant('telegram:9073250651', { v: 1, keys: { 2: 'AQ==' }, kv: {} })
    let attempts = 0
    const { bot } = await mountTelegram({}, {
      store,
      prepare: (instance) => {
        instance.fake.login = () => {
          if (attempts++ === 0) throw new tl.RpcError(401, 'AUTH_KEY_UNREGISTERED')
          return { id: 9073250651, username: 'b', displayName: 'b', isBot: true }
        }
      },
    })
    expect(bot.status).toBe(1)
    expect(attempts).toBe(2)
    expect(await store.readGrant('telegram:9073250651')).toBeUndefined()
  })

  it('keeps the stored grant intact on EAI_AGAIN, plain errors, and API_ID_INVALID', async () => {
    for (const failure of [
      Object.assign(new Error('dns temporary failure'), { code: 'EAI_AGAIN' }),
      new Error('storage write glitch'),
      new tl.RpcError(400, 'API_ID_INVALID'),
    ]) {
      const store = new MemoryTelegramStore()
      const saved = { v: 1 as const, keys: { 2: 'AQ==' }, kv: {} }
      await store.writeGrant('telegram:9073250651', saved)
      let attempts = 0
      const { ctx, bot } = await mountTelegram({}, {
        online: false,
        store,
        prepare: (instance) => {
          instance.fake.login = () => {
            attempts += 1
            if (attempts === 1) throw failure
            return { id: 9073250651, username: 'b', displayName: 'b', isBot: true }
          }
        },
      })
      if ((failure as NodeJS.ErrnoException).code === 'EAI_AGAIN') {
        await until(() => bot.status === 1)
        expect(attempts).toBe(2)
      } else {
        await until(() => bot.error !== undefined)
        expect(bot.status).toBe(0)
        expect(attempts).toBe(1)
      }
      expect(await store.readGrant('telegram:9073250651')).toEqual(saved)
      await ctx.fiber.dispose()
    }
  })

  it('retries retryable login errors with backoff until login succeeds', async () => {
    let attempts = 0
    const { bot } = await mountTelegram({}, {
      prepare: (instance) => {
        instance.fake.login = () => {
          attempts += 1
          if (attempts === 1) throw new tl.RpcError(500, 'RPC_CALL_FAIL')
          if (attempts === 2) throw Object.assign(new Error('dns'), { code: 'EAI_AGAIN' })
          return { id: 9073250651, username: 'b', displayName: 'b', isBot: true }
        }
      },
    })
    expect(bot.status).toBe(1)
    expect(attempts).toBe(3)
  })

  it('defers updates emitted during login until selfId and username are populated', async () => {
    const seen: { selfMention: boolean; content: string }[] = []
    let releaseLogin!: () => void
    const loginGate = new Promise<void>((resolve) => {
      releaseLogin = resolve
    })
    const { ctx, bot } = await mountTelegram({}, {
      online: false,
      prepare: (instance) => {
        instance.fake.login = async () => {
          // Simulate mtcute dispatching a catch-up update inside start() before it returns `me`.
          instance.fake.onNewMessage.emit(message({
            id: 7,
            text: 'hi @satori_tg_test_bot',
            entities: [{ _: 'messageEntityMention', offset: 3, length: 19 }],
            chat: { type: 'chat', id: -5308013400, displayName: 'group' },
            media: { type: 'document', fileId: 'EARLY', fileName: 'a.txt', mimeType: 'text/plain', fileSize: 1 },
          }))
          await loginGate
          return { id: 9073250651, username: 'satori_tg_test_bot', displayName: 'Test bot', isBot: true }
        }
      },
    })
    ctx.on('message', (session) => {
      seen.push({
        selfMention: session.message!.mentions.self,
        content: session.message!.content.toString(),
      })
    })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(seen).toEqual([])
    releaseLogin()
    await until(() => bot.status === 1 && seen.length === 1)
    expect(seen[0]!.selfMention).toBe(true)
    expect(seen[0]!.content).toContain('satori:telegram/9073250651/file/EARLY')
  })

  it('removes the bot and its routes when disposed', async () => {
    const { ctx, bot } = await mountTelegram()
    const satori = ctx.get('satori')!
    expect(satori.bots).toHaveLength(1)
    await ctx.fiber.dispose()
    expect(satori.bots).toHaveLength(0)
    expect(bot.fake.destroyed).toBe(true)
    expect(bot._internalRouter.routes).toHaveLength(0)
  })
})

describe('button callbacks', () => {
  it('publishes the click and answers once with the toast', async () => {
    const { ctx, bot } = await mountTelegram()
    const clicks: unknown[] = []
    ctx.on('interaction/button', (session) => {
      clicks.push({ id: session.button!.id, data: session.button!.data, user: session.button!.user, message: session.button!.message })
      void session.button!.respond!({ toast: { type: 'warning', content: 'careful' } })
    })
    bot.fake.onCallbackQuery.emit(query('act\npayload'))
    await until(() => bot.fake.of('answerCallbackQuery').length === 1)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(clicks).toEqual([{ id: 'act', data: 'payload', user: { id: '5192080494', name: 'Ann' }, message: { id: '12', chat: { id: '5192080494', type: 'direct', name: 'Ann' } } }])
    expect(bot.fake.of('answerCallbackQuery')).toEqual([{ method: 'answerCallbackQuery', args: ['long:77', { text: 'careful', alert: true }] }])
  })

  it('routes the onClick callback of a sent button, resolving a hashed id', async () => {
    const { bot } = await mountTelegram({ richMessages: 'off' })
    const id = `long:${'q'.repeat(80)}`
    const clicked: string[] = []
    const { h } = await import('@deepseek-ai/satori-element')
    await bot.send(direct, [h('p', 'x'), h('button', { type: 'action', id, onClick: event => void clicked.push(event.id) }, 'Go')])
    const data = (bot.fake.of('sendText')[0]!.args[2] as { replyMarkup: { buttons: { data: string }[][] } }).replyMarkup.buttons[0]![0]!.data.slice('bytes:'.length)
    bot.fake.onCallbackQuery.emit(query(data))
    await until(() => clicked.length === 1)
    expect(clicked).toEqual([id])
    await until(() => bot.fake.of('answerCallbackQuery').length === 1)
    expect(bot.fake.of('answerCallbackQuery')[0]!.args[1]).toEqual({})
  })

  it('answers an unknown hashed key with an empty answer', async () => {
    const { ctx, bot } = await mountTelegram()
    let clicks = 0
    ctx.on('interaction/button', () => void clicks++)
    bot.fake.onCallbackQuery.emit(query('~AAAAAAAAAAAAAAAAAAAAAA'))
    await until(() => bot.fake.of('answerCallbackQuery').length === 1)
    expect(clicks).toBe(0)
  })

  it('lets a listener defer its answer until the deadline', async () => {
    const { ctx, bot } = await mountTelegram({ callbackAnswerMs: 60 })
    ctx.on('interaction/button', session => session.button!.defer!())
    bot.fake.onCallbackQuery.emit(query('slow'))
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(bot.fake.of('answerCallbackQuery')).toHaveLength(0)
    await until(() => bot.fake.of('answerCallbackQuery').length === 1)
  })

  it('clears a deferred callback answer timer on disconnect', async () => {
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout')
    try {
      const { ctx, bot } = await mountTelegram({ callbackAnswerMs: 10_000 })
      let deferred = false
      ctx.on('interaction/button', (session) => {
        session.button!.defer!()
        deferred = true
      })
      bot.fake.onCallbackQuery.emit(query('slow-disconnect'))
      await until(() => deferred)
      clearSpy.mockClear()
      await ctx.fiber.dispose()
      expect(clearSpy).toHaveBeenCalled()
      expect(bot.fake.of('answerCallbackQuery')).toHaveLength(0)
    } finally {
      clearSpy.mockRestore()
    }
  })
})

describe('downloads', () => {
  it('streams a file through its satori URL', async () => {
    const { ctx, bot } = await mountTelegram()
    bot.fake.files.set('FID', [new Uint8Array([1, 2]), new Uint8Array([3])])
    const url = bot.fileUrl('FID', { chat: '5192080494', message: 3, name: 'a b.bin', mime: 'application/x-test' })
    const response = await ctx.http(url, { responseType: (raw: Response) => raw })
    expect(response.headers.get('content-type')).toBe('application/x-test')
    expect(response.headers.get('content-disposition')).toBe("attachment; filename*=UTF-8''a%20b.bin")
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
  })

  it('refreshes an expired file reference from the message', async () => {
    const { ctx, bot } = await mountTelegram()
    bot.fake.failures.set('downloadAsIterable', [new tl.RpcError(400, 'FILE_REFERENCE_EXPIRED')])
    bot.fake.files.set('NEW', [new Uint8Array([9])])
    bot.fake.messages = [message({ id: 3, media: { type: 'document', fileId: 'NEW' } })]
    const response = await ctx.http(bot.fileUrl('OLD', { chat: '5192080494', message: 3 }), { responseType: (raw: Response) => raw })
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([9]))
    expect(bot.fake.of('getMessages')[0]!.args).toEqual([5192080494, 3])
  })

  it('reads a message', async () => {
    const { bot } = await mountTelegram()
    bot.fake.messages = [message({ id: 3, text: 'hello' })]
    const read = await bot.getMessage!({ id: '5192080494', type: 'direct' }, '3')
    expect(read.content.toString()).toBe('<message><p>hello</p></message>')
    bot.fake.messages = [null as never]
    await expect(bot.getMessage!({ id: '5192080494', type: 'direct' }, '4')).rejects.toMatchObject({ kind: 'not-found' })
  })

  it('reads a message in a forum topic thread chat using the parent peer', async () => {
    const { bot } = await mountTelegram()
    const topic = bot.threadChat({ id: '-5308013400', type: 'group', name: 'Forum' }, '4')!
    bot.fake.messages = [message({
      id: 8,
      text: 'topic hello',
      chat: { type: 'chat', id: -5308013400, displayName: 'Forum' },
      topic: true,
      reply: { id: 4, threadId: 4 },
    })]
    const read = await bot.getMessage(topic, '8')
    expect(bot.fake.of('getMessages')[0]!.args).toEqual([-5308013400, 8])
    expect(read.chat).toEqual({
      id: '-5308013400#4',
      type: 'thread',
      parent: { id: '-5308013400', type: 'group', name: 'Forum' },
      rootMessageId: '4',
    })
    await expect(bot.getMessage({ id: '-5308013400#4', type: 'thread' }, '8')).rejects.toSatisfy((error: unknown) =>
      PlatformError.is(error) && error.kind === 'invalid' && error.published === 'no')
  })
})

describe('threadChat', () => {
  it('derives a child thread chat for a valid group and positive numeric topic id', async () => {
    const { bot } = await mountTelegram()
    const parent = { id: '-5308013400', type: 'group' as const, name: 'Forum' }
    expect(bot.threadChat(parent, '42')).toEqual({
      id: '-5308013400#42',
      type: 'thread',
      parent,
      rootMessageId: '42',
    })
    expect(bot.threadChat(parent, '42', 'General')).toEqual({
      id: '-5308013400#42',
      type: 'thread',
      name: 'General',
      parent,
      rootMessageId: '42',
    })
  })

  it('returns undefined for non-group parents, invalid peer ids, or invalid topic ids', async () => {
    const { bot } = await mountTelegram()
    expect(bot.threadChat(direct.chat, '42')).toBeUndefined()
    expect(bot.threadChat({ id: '-5308013400', type: 'topic' }, '42')).toBeUndefined()
    expect(bot.threadChat(createThreadChat(group.chat, '4'), '42')).toBeUndefined()
    expect(bot.threadChat({ id: 'group:abc', type: 'group' }, '42')).toBeUndefined()
    expect(bot.threadChat({ id: '0', type: 'group' }, '42')).toBeUndefined()
    expect(bot.threadChat({ id: '00123', type: 'group' }, '42')).toBeUndefined()
    expect(bot.threadChat({ id: '-00123', type: 'group' }, '42')).toBeUndefined()
    expect(bot.threadChat({ id: '', type: 'group' }, '42')).toBeUndefined()
    expect(bot.threadChat({ id: '9007199254740992', type: 'group' }, '42')).toBeUndefined()
    expect(bot.threadChat(group.chat, '')).toBeUndefined()
    expect(bot.threadChat(group.chat, '0')).toBeUndefined()
    expect(bot.threadChat(group.chat, '004')).toBeUndefined()
    expect(bot.threadChat(group.chat, '-4')).toBeUndefined()
    expect(bot.threadChat(group.chat, 'abc')).toBeUndefined()
    expect(bot.threadChat(group.chat, '4.5')).toBeUndefined()
    expect(bot.threadChat(group.chat, ' 42 ')).toBeUndefined()
    expect(bot.threadChat(group.chat, '9007199254740992')).toBeUndefined()
  })
})
