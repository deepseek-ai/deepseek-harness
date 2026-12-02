/**
 * The `qq` platform over the real IM connector: registration through the plugin, adapter configuration, a bot bound
 * by scanning, its readiness check, and the `ctx.http` poster.
 */
import { createCipheriv, randomBytes } from 'node:crypto'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { Http } from '@deepseek-ai/cordis-plugin-http'
import { Satori } from '@deepseek-ai/cordis-plugin-im-core'
import QQBot, { type QQConfig } from '@deepseek-ai/cordis-plugin-im-adapter-qq'
import { ImService } from '@deepseek-ai/dsh-im'
import { Config } from '@deepseek-ai/dsh-im/src/config.ts'
import { ImConnector, type ImBot, type ImBotAccess } from '@deepseek-ai/dsh-im-connector'
import type { AuthorizationNotice } from '@deepseek-ai/dsh-authorization/types'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { boot, cleanRoots } from '../../im/tests/support/sessions-harness.ts'
import * as plugin from '../src/index.ts'
import { QqBotOptions } from '../src/options.ts'
import { qqPlatform, systemDelay } from '../src/platform.ts'
import type { BindingPoster } from '../src/index.ts'

const ACCESS: ImBotAccess = { chats: [], users: [], writable: false }

interface Request { url: string; data: unknown; config: Http.RequestConfig }

function encrypt(secret: string, key: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), iv)
  return Buffer.concat([iv, cipher.update(secret, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64')
}

/** A `ctx.http` stand-in whose `post` records requests and answers them from `answer`. */
function fakeHttp(answer: (request: Request) => unknown): { http: Http; requests: Request[] } {
  const requests: Request[] = []
  const http = {
    post: (url: string, data: unknown, config: Http.RequestConfig) => {
      const request = { url, data, config }
      requests.push(request)
      return Promise.resolve(answer(request))
    },
  }
  return { http: http as Partial<Http> as Http, requests }
}

const contexts: Context[] = []

async function mount(answer: (request: Request) => unknown) {
  const base = await boot({ withoutStart: true, config: {} })
  const ctx = base.ctx
  contexts.push(ctx)
  await ctx.plugin(Satori)
  await ctx.plugin(MemoryCredentials)
  ctx.provide('attachments', { saveImages: async () => [] } as never)
  await ctx.plugin(ImService, Config({ retryIntervalMs: 60_000 }))
  await ctx.plugin(ImConnector)
  const fake = fakeHttp(answer)
  ctx.provide('http', fake.http as never)
  const fiber = ctx.plugin(plugin)
  await fiber
  return { ctx, fiber, requests: fake.requests }
}

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose().catch(() => {})
})

afterAll(cleanRoots)

const BOT: ImBot = {
  id: 'bot-1' as ImBot['id'], platform: 'qq', label: 'Team bot', appId: '102030', satoriId: 'qq:102030', options: {},
  enabled: true, access: ACCESS, createdAt: 0, updatedAt: 0,
}

describe('qqPlatform', () => {
  it('runs one QQ adapter per bot with the bot options', () => {
    const platform = qqPlatform(() => Promise.resolve({}))
    expect(platform).toMatchObject({ id: 'qq', adapter: QQBot })
    expect(platform.satoriId('102030')).toBe('qq:102030')
    const config = platform.adapterConfig(BOT, QqBotOptions({ markdown: true }), 'sec')
    expect(config).toEqual({ appId: '102030', secret: 'sec', sandbox: false, markdown: true, keyboard: false, stream: false })
    expect(QQBot.Config(config as QQConfig)).toMatchObject({ transport: 'ws', baseUrl: 'https://api.sgroup.qq.com/' })
  })

  it('derives a user avatar from the application id and the user openid', () => {
    expect(qqPlatform(() => Promise.resolve({})).userAvatar!(BOT, 'EE27/88'))
      .toBe(`https://thirdqq.qlogo.cn/qqapp/${BOT.appId}/EE27%2F88/100`)
  })

  it('reports whether the token endpoint accepts the credentials', async () => {
    const answers: unknown[] = [
      { access_token: 'tok', expires_in: 7200 }, { code: 100016, message: 'invalid appid or secret' }, { code: 11 }, {}, 'oops',
    ]
    const calls: unknown[] = []
    const post: BindingPoster = (url, data) => {
      calls.push({ url, data })
      return Promise.resolve(answers.shift())
    }
    const check = () => qqPlatform(post).check!(BOT, QqBotOptions({}), 'sec', new AbortController().signal)
    expect(await check()).toEqual({ kind: 'ready' })
    expect(calls[0]).toEqual({ url: 'https://bots.qq.com/app/getAppAccessToken', data: { appId: '102030', clientSecret: 'sec' } })
    expect(await check()).toEqual({
      kind: 'incomplete', issues: [{ code: 'credentials', message: 'The application id or secret is refused: invalid appid or secret' }],
    })
    expect(await check()).toMatchObject({ kind: 'incomplete', issues: [{ message: 'The application id or secret is refused: code 11' }] })
    expect(await check()).toEqual({ kind: 'unknown', error: 'https://bots.qq.com/app/getAppAccessToken issued no access token' })
    expect(await check()).toEqual({ kind: 'unknown', error: 'unexpected answer from https://bots.qq.com/app/getAppAccessToken' })
  })

  it('is unknown when the token request fails and throws the reason when aborted', async () => {
    const options = QqBotOptions({})
    expect(await qqPlatform(() => Promise.reject(new Error('down'))).check!(BOT, options, 's', new AbortController().signal))
      .toEqual({ kind: 'unknown', error: 'down' })
    expect(await qqPlatform(() => { throw 'down' }).check!(BOT, options, 's', new AbortController().signal))
      .toEqual({ kind: 'unknown', error: 'down' })
    const controller = new AbortController()
    const aborting: BindingPoster = () => {
      controller.abort(new Error('closed'))
      return Promise.reject(new Error('aborted'))
    }
    await expect(qqPlatform(aborting).check!(BOT, options, 's', controller.signal)).rejects.toThrow('closed')
  })

  it('waits on the system timer until its signal aborts', async () => {
    await systemDelay(0, new AbortController().signal)
    const controller = new AbortController()
    controller.abort(new Error('stop'))
    await expect(systemDelay(60_000, controller.signal)).rejects.toThrow('stop')
  })
})

describe('plugin', () => {
  it('registers the platform until disposed', async () => {
    const { ctx, fiber } = await mount(() => ({}))
    expect(ctx.imConnector.platforms()).toEqual(['qq'])
    await fiber.dispose()
    await ctx.imConnector.create({ platform: 'x', label: 'x', appId: 'x', secret: 'x', access: ACCESS }).catch(() => {})
    expect(ctx.imConnector.platforms()).toEqual([])
  })

  it('stores a bot bound by scanning, with the scanning user as owner', async () => {
    let key = ''
    const { ctx, requests } = await mount((request) => {
      const data = request.data as Record<string, string>
      if (request.url.endsWith('create_bind_task')) {
        key = data.key!
        return { retcode: 0, data: { task_id: 't1' } }
      }
      return { retcode: 0, data: { status: 2, bot_appid: '102030', bot_encrypt_secret: encrypt('s3cret', key), user_openid: 'OPENID' } }
    })
    const notices: AuthorizationNotice[] = []
    const bot = await ctx.imConnector.provision({
      platform: 'qq', label: 'Scanned', access: ACCESS, enabled: false,
      interaction: { notify: (notice) => { notices.push(notice) }, prompt: () => Promise.reject(new Error('unused')) },
    })
    expect(bot).toMatchObject({ appId: '102030', satoriId: 'qq:102030', owner: 'OPENID', options: {} })
    expect(notices).toHaveLength(1)
    expect(notices[0]!.url).toBe('https://q.qq.com/qqbot/openclaw/connect.html?task_id=t1&source=dsh-qqbot&_wv=2')
    expect(requests.every(request => request.config.validateStatus?.(500) === true && request.config.responseType === 'json')).toBe(true)
  })
})
