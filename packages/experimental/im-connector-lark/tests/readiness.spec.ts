/**
 * The readiness check against a scripted OpenAPI: credentials, publication, scopes, events, callbacks, failed reads.
 */
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { consoleUrl, encodeAddons, LarkBotOptions, launcherUrl, permissionUrl, requiredItems } from '../src/manifest.ts'
import { checkApp } from '../src/readiness.ts'
import type { LarkTransport } from '../src/transport.ts'

const BASE = 'https://open.feishu.cn/open-apis/application/v6/applications/cli_1'

const TOKEN = { code: 0, tenant_access_token: 't-1', expire: 7200 }

const VERSION = {
  status: 1, publish_time: '1700000000',
  scopes: [
    { scope: 'im:message:send_as_bot', token_types: ['tenant'] },
    { scope: 'im:message.p2p_msg:readonly' },
    { scope: 'im:message.group_at_msg:readonly', token_types: null },
    { scope: 'im:resource', token_types: ['tenant', 'user'] },
    { scope: 'cardkit:card:write', token_types: ['tenant'] },
    {},
  ],
  event_infos: [{ event_type: 'im.message.receive_v1' }, {}],
}

const APPLICATION = { code: 0, data: { app: { callback_info: { subscribed_callbacks: ['card.action.trigger'] } } } }

/** A transport answering token posts with `token` and reads from `reads` by URL. */
function transport(reads: Record<string, unknown>, token: unknown = TOKEN): LarkTransport & { gets: string[] } {
  const gets: string[] = []
  return {
    gets,
    post: () => Promise.resolve(token),
    get: (url, bearer) => {
      gets.push(url)
      expect(bearer).toBe('t-1')
      return url in reads ? Promise.resolve(reads[url]) : Promise.reject(new Error(`no route ${url}`))
    },
  }
}

function check(reads: Record<string, unknown>, options: Partial<LarkBotOptions> = {}, token?: unknown) {
  const signal = new AbortController().signal
  return checkApp({ appId: 'cli_1', secret: 'sec', options: LarkBotOptions(options), signal, transport: transport(reads, token) })
}

const versions = (...items: unknown[]) => ({ code: 0, data: { items } })

describe('checkApp', () => {
  it('reports a published application with every required item as ready', async () => {
    const reads = { [`${BASE}/app_versions?lang=zh_cn&page_size=2`]: versions({ status: 2 }, VERSION), [`${BASE}?lang=zh_cn`]: APPLICATION }
    expect(await check(reads)).toEqual({ kind: 'ready' })
  })

  it('lists missing scopes, events and callbacks with the launcher page that adds them', async () => {
    const reads = {
      [`${BASE}/app_versions?lang=zh_cn&page_size=2`]: versions({ ...VERSION, scopes: [{ scope: 'im:resource', token_types: ['user'] }], event_infos: null }),
      [`${BASE}?lang=zh_cn`]: { code: 0, data: { app: {} } },
    }
    const required = requiredItems(LarkBotOptions({}))
    const url = launcherUrl('feishu', 'cli_1', required)
    expect(await check(reads)).toEqual({
      kind: 'incomplete', issues: [
        { code: 'scopes', message: 'Required permission scopes are not granted.', items: required.scopes, url },
        { code: 'events', message: 'Required events are not subscribed.', items: ['im.message.receive_v1'], url },
        { code: 'callbacks', message: 'Required callbacks are not subscribed.', items: ['card.action.trigger'], url },
      ],
    })
  })

  it('requires neither the CardKit scope nor the card callback when both are off', async () => {
    const reads: Record<string, unknown> = {
      [`${BASE}/app_versions?lang=zh_cn&page_size=2`]: versions({ ...VERSION, scopes: VERSION.scopes.slice(0, 4) }),
      [`${BASE}?lang=zh_cn`]: { code: 0, data: { app: { callback_info: {} } } },
    }
    expect(await check(reads, { cardStreaming: false, callbacks: false })).toEqual({ kind: 'ready' })
    reads[`${BASE}/app_versions?lang=zh_cn&page_size=2`] = versions({ ...VERSION, scopes: null })
    expect(await check(reads, { cardStreaming: false, callbacks: false })).toMatchObject({ kind: 'incomplete', issues: [{ code: 'scopes' }] })
  })

  it('reports an unpublished application with its console page', async () => {
    const reads = { [`${BASE}/app_versions?lang=zh_cn&page_size=2`]: versions({ status: 1, publish_time: '' }, { status: 1, publish_time: null }) }
    expect(await check(reads)).toEqual({
      kind: 'incomplete',
      issues: [{ code: 'unpublished', message: 'The application has no published version.', url: 'https://open.feishu.cn/app/cli_1' }],
    })
    expect(await check({ [`${BASE}/app_versions?lang=zh_cn&page_size=2`]: { code: 0, data: {} } })).toMatchObject({ kind: 'incomplete' })
  })

  it('reports a version awaiting review with its console page', async () => {
    const reads = { [`${BASE}/app_versions?lang=zh_cn&page_size=2`]: versions({ status: 3, publish_time: null }) }
    expect(await check(reads)).toEqual({
      kind: 'incomplete',
      issues: [{ code: 'review', message: 'The latest application version awaits the administrator\'s review.', url: 'https://open.feishu.cn/app/cli_1' }],
    })
  })

  it('reports reads refused for a missing scope of its own as unreadable, with the permission page', async () => {
    const path = `${BASE}/app_versions?lang=zh_cn&page_size=2`
    expect(await check({ [path]: { code: 99991672, msg: 'no permission' } })).toEqual({
      kind: 'incomplete',
      issues: [{
        code: 'unreadable',
        message: `The application cannot read its own setup; its requested scopes may still await approval. ${path} answered 99991672: no permission`,
        url: 'https://open.feishu.cn/app/cli_1/auth',
      }],
    })
    expect(permissionUrl('lark', 'cli_1')).toBe('https://open.larksuite.com/app/cli_1/auth')
  })

  it('reports refused credentials', async () => {
    expect(await check({}, {}, { code: 10014, msg: 'app secret invalid' })).toEqual({
      kind: 'incomplete',
      issues: [{ code: 'credentials', message: 'The application id or secret is refused: tenant access token rejected: app secret invalid' }],
    })
  })

  it('is unknown when a read fails, answers an error or answers something else', async () => {
    const path = `${BASE}/app_versions?lang=zh_cn&page_size=2`
    expect(await check({})).toEqual({ kind: 'unknown', error: `no route ${path}` })
    expect(await check({ [path]: { code: 1 } })).toEqual({ kind: 'unknown', error: `${path} answered 1: no message` })
    expect(await check({ [path]: 'oops' })).toEqual({ kind: 'unknown', error: `unexpected answer from ${path}` })
    expect(await check({ [path]: { code: 0 } })).toEqual({ kind: 'unknown', error: `unexpected answer from ${path}` })
    expect(await check({}, {}, {})).toMatchObject({ kind: 'unknown' })
    const failing: LarkTransport = { post: () => Promise.reject(new Error('down')), get: () => Promise.reject(new Error('unused')) }
    expect(await checkApp({ appId: 'cli_1', secret: 's', options: LarkBotOptions({}), signal: new AbortController().signal, transport: failing }))
      .toEqual({ kind: 'unknown', error: 'failed to obtain a Lark tenant access token' })
    const odd: LarkTransport = { post: () => Promise.resolve(TOKEN), get: () => { throw 'down' } }
    expect(await checkApp({ appId: 'cli_1', secret: 's', options: LarkBotOptions({}), signal: new AbortController().signal, transport: odd }))
      .toEqual({ kind: 'unknown', error: 'down' })
  })

  it('reads the Lark host for a Lark application and throws the reason when aborted', async () => {
    const urls: string[] = []
    const controller = new AbortController()
    const lark: LarkTransport = {
      post: (url) => {
        urls.push(url)
        return Promise.resolve(TOKEN)
      },
      get: () => {
        controller.abort(new Error('closed'))
        return Promise.reject(new Error('aborted'))
      },
    }
    await expect(checkApp({ appId: 'cli_1', secret: 's', options: LarkBotOptions({ platform: 'lark' }), signal: controller.signal, transport: lark }))
      .rejects.toThrow('closed')
    expect(urls).toEqual(['https://open.larksuite.com/open-apis/auth/v3/tenant_access_token/internal'])
  })
})

describe('manifest', () => {
  it('encodes addons as gzip JSON in unpadded base64url', () => {
    const items = { scopes: ['a'], events: ['b'], callbacks: [] }
    expect(JSON.parse(gunzipSync(Buffer.from(encodeAddons(items), 'base64url')).toString('utf8'))).toEqual({
      scopes: { tenant: ['a'], user: [] }, events: { items: { tenant: ['b'], user: [] } }, callbacks: { items: [] },
    })
    const url = new URL(launcherUrl('lark', 'cli_1', items))
    expect(url.origin + url.pathname).toBe('https://open.larksuite.com/page/launcher')
    expect(url.searchParams.get('clientID')).toBe('cli_1')
    expect(consoleUrl('lark', 'cli/1')).toBe('https://open.larksuite.com/app/cli%2F1')
  })
})
