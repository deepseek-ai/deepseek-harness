/**
 * The `lark` platform over the real IM connector: registration through the plugin, adapter configuration, a bot
 * created by scanning, its readiness check, and the `ctx.http` transport.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { Http } from '@deepseek-ai/cordis-plugin-http'
import { Satori } from '@deepseek-ai/cordis-plugin-im-core'
import LarkBot, { type LarkConfig } from '@deepseek-ai/cordis-plugin-im-adapter-lark'
import { ImService } from '@deepseek-ai/dsh-im'
import { Config } from '@deepseek-ai/dsh-im/src/config.ts'
import { ImConnector, type ImBot, type ImBotAccess } from '@deepseek-ai/dsh-im-connector'
import type { AuthorizationNotice } from '@deepseek-ai/dsh-authorization/types'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { boot, cleanRoots } from '../../im/tests/support/sessions-harness.ts'
import * as plugin from '../src/index.ts'
import { LarkBotOptions } from '../src/manifest.ts'
import { larkPlatform, systemClock } from '../src/platform.ts'
import { httpTransport } from '../src/transport.ts'

const ACCESS: ImBotAccess = { chats: [], users: [], writable: false }

interface Request { method: string; url: string; data?: unknown; config: Http.RequestConfig }

/** A `ctx.http` stand-in that records requests and answers them from `answer`. */
function fakeHttp(answer: (request: Request) => unknown): { http: Http; requests: Request[] } {
  const requests: Request[] = []
  const respond = (request: Request) => {
    requests.push(request)
    return Promise.resolve(answer(request))
  }
  const http = {
    post: (url: string, data: unknown, config: Http.RequestConfig) => respond({ method: 'POST', url, data, config }),
    get: (url: string, config: Http.RequestConfig) => respond({ method: 'GET', url, config }),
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
  id: 'bot-1' as ImBot['id'], platform: 'lark', label: 'Team bot', appId: 'cli_1', satoriId: 'lark:cli_1', options: {},
  enabled: true, access: ACCESS, createdAt: 0, updatedAt: 0,
}

describe('larkPlatform', () => {
  it('runs one Lark adapter per bot with the bot options', () => {
    const platform = larkPlatform(httpTransport(fakeHttp(() => ({})).http))
    expect(platform).toMatchObject({ id: 'lark', adapter: LarkBot })
    expect(platform.satoriId('cli_1')).toBe('lark:cli_1')
    expect(platform.adapterConfig(BOT, LarkBotOptions({}), 'sec')).toEqual({
      platform: 'feishu', appId: 'cli_1', appSecret: 'sec', cardStreaming: true, callbacks: true,
    })
    expect(platform.adapterConfig(BOT, LarkBotOptions({ platform: 'lark', allowAtAll: false, callbacks: false }), 'sec'))
      .toMatchObject({ platform: 'lark', allowAtAll: false, callbacks: false })
    expect(LarkBot.Config(platform.adapterConfig(BOT, LarkBotOptions({}), 'sec') as LarkConfig)).toMatchObject({ ws: { retryTimes: 6 } })
  })

  it('waits between registration polls on its clock', async () => {
    const answers: unknown[] = [
      { device_code: 'dev', user_code: 'ABCD', interval: 3 }, { error: 'authorization_pending' }, { client_id: 'cli_2', client_secret: 'sec' },
    ]
    const transport = { post: () => Promise.resolve(answers.shift()), get: () => Promise.reject(new Error('unused')) }
    const waits: number[] = []
    const platform = larkPlatform(transport, { now: () => 0, delay: (ms) => { waits.push(ms); return Promise.resolve() } })
    const provisioned = await platform.provision!({
      options: LarkBotOptions({}), label: 'Bot', signal: new AbortController().signal,
      notify: () => {}, prompt: () => Promise.reject(new Error('unused')),
    })
    expect(provisioned).toEqual({ appId: 'cli_2', secret: 'sec', owner: undefined, options: { platform: 'feishu' } })
    expect(waits).toEqual([3000])
  })

  it('waits on the system clock until its signal aborts', async () => {
    expect(systemClock.now()).toBeGreaterThan(0)
    await systemClock.delay(0, new AbortController().signal)
    const controller = new AbortController()
    controller.abort(new Error('stop'))
    await expect(systemClock.delay(60_000, controller.signal)).rejects.toThrow('stop')
  })
})

describe('plugin', () => {
  it('registers the platform until disposed', async () => {
    const { ctx, fiber } = await mount(() => ({}))
    expect(ctx.imConnector.platforms()).toEqual(['lark'])
    await fiber.dispose()
    await ctx.imConnector.create({ platform: 'x', label: 'x', appId: 'x', secret: 'x', access: ACCESS }).catch(() => {})
    expect(ctx.imConnector.platforms()).toEqual([])
  })

  it('creates a bot from a scan on the product the tenant reports, and checks it', async () => {
    const { ctx, requests } = await mount((request) => {
      if (request.method === 'GET') return request.url.includes('app_versions') ? { code: 0, data: { items: [] } } : { code: 0, data: { app: {} } }
      if (request.url.endsWith('tenant_access_token/internal')) return { code: 0, tenant_access_token: 't-1', expire: 7200 }
      const form = request.data as URLSearchParams
      if (form.get('action') === 'begin') return { device_code: 'dev', user_code: 'ABCD', interval: 1, expire_in: 600 }
      return { client_id: 'cli_9', client_secret: 'sec', user_info: { open_id: 'ou_1', tenant_brand: 'lark' } }
    })
    const notices: AuthorizationNotice[] = []
    const bot = await ctx.imConnector.provision({
      platform: 'lark', label: 'Scanned', access: ACCESS, enabled: false,
      interaction: { notify: (notice) => { notices.push(notice) }, prompt: () => Promise.reject(new Error('unused')) },
    })
    expect(bot).toMatchObject({ appId: 'cli_9', satoriId: 'lark:cli_9', owner: 'ou_1', options: { platform: 'lark' } })
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ code: 'ABCD' })
    expect(notices[0]!.url)
      .toMatch(/^https:\/\/open\.feishu\.cn\/page\/launcher\?user_code=ABCD&from=sdk&tp=sdk&source=deepseek-harness&name=Scanned/)
    expect(requests.every(request => request.config.validateStatus?.(500) === true && request.config.responseType === 'json')).toBe(true)

    expect(await ctx.imConnector.check(bot.id)).toEqual({
      kind: 'incomplete', issues: [expect.objectContaining({ code: 'unpublished', url: 'https://open.larksuite.com/app/cli_9' })],
    })
    const read = requests.find(request => request.method === 'GET')!
    expect(read.url).toBe('https://open.larksuite.com/open-apis/application/v6/applications/cli_9/app_versions?lang=zh_cn&page_size=2')
    expect(read.config.headers).toEqual({ Authorization: 'Bearer t-1' })
  })
})
