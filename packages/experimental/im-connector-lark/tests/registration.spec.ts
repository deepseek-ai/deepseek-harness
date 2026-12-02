/**
 * The app registration device flow against a scripted accounts service: the page, polling, `slow_down`, failed polls,
 * the product switch and every terminal answer.
 */
import { describe, expect, it } from 'vitest'
import { LarkRegistrationError } from '../src/index.ts'
import { requestedItems, LarkBotOptions } from '../src/manifest.ts'
import { registerApp, type RegistrationOptions, type RegistrationPage } from '../src/registration.ts'

interface Call { url: string; form: Record<string, string> }

/** Options whose poster replays `answers` in order and whose clock advances by every wait. */
function scripted(answers: unknown[], patch: Partial<RegistrationOptions> = {}) {
  const calls: Call[] = []
  const waits: number[] = []
  const pages: RegistrationPage[] = []
  let now = 1_000
  const options: RegistrationOptions = {
    platform: 'feishu', name: 'Team bot', items: requestedItems(LarkBotOptions({})), signal: new AbortController().signal,
    post: async (url, form) => {
      calls.push({ url, form: Object.fromEntries(form) })
      const answer = answers.shift()
      // A function answer throws, standing in for a failed request.
      if (typeof answer === 'function') (answer as () => never)()
      return answer
    },
    delay: (ms) => {
      waits.push(ms)
      now += ms
      return Promise.resolve()
    },
    now: () => now,
    onPage: (page) => { pages.push(page) },
    ...patch,
  }
  return { options, calls, waits, pages }
}

const BEGIN = {
  device_code: 'dev', user_code: 'ABCD', interval: 2, expire_in: 60,
  verification_uri_complete: 'https://open.feishu.cn/page/launcher?user_code=ABCD&lang=zh',
}
const ISSUED = { client_id: 'cli_1', client_secret: 'sec', user_info: { open_id: 'ou_1', tenant_brand: 'feishu' } }

describe('registerApp', () => {
  it('opens the creation page, polls until confirmed and returns the credentials', async () => {
    const { options, calls, waits, pages } = scripted([BEGIN, { error: 'authorization_pending' }, ISSUED])
    expect(await registerApp(options)).toEqual({ appId: 'cli_1', secret: 'sec', openId: 'ou_1', platform: 'feishu' })

    expect(calls.map(call => call.url)).toEqual(Array(3).fill('https://accounts.feishu.cn/oauth/v1/app/registration'))
    expect(calls[0]!.form).toEqual({
      action: 'begin', archetype: 'PersonalAgent', auth_method: 'client_secret', request_user_info: 'open_id tenant_brand',
    })
    expect(calls[1]!.form).toEqual({ action: 'poll', device_code: 'dev' })
    expect(waits).toEqual([2000])
    const page = new URL(pages[0]!.url)
    expect(page.origin + page.pathname).toBe('https://open.feishu.cn/page/launcher')
    expect(Object.fromEntries(page.searchParams)).toMatchObject({
      user_code: 'ABCD', lang: 'zh', from: 'sdk', tp: 'sdk', source: 'deepseek-harness', name: 'Team bot', createOnly: 'true',
    })
    expect(page.searchParams.get('addons')).toMatch(/^[\w-]+$/)
    expect(pages[0]).toMatchObject({ userCode: 'ABCD', expiresAt: 61_000 })
  })

  it('opens the Lark page and moves polling to the product the tenant reports, once', async () => {
    const { options, calls, waits, pages } = scripted([
      BEGIN,
      { error: 'authorization_pending', user_info: { tenant_brand: 'lark' } },
      { error: 'authorization_pending', user_info: { tenant_brand: 'feishu' } },
      { ...ISSUED, user_info: { tenant_brand: 'lark' } },
    ], { platform: 'lark' })
    expect(await registerApp(options)).toEqual({ appId: 'cli_1', secret: 'sec', openId: undefined, platform: 'lark' })
    expect(pages[0]!.url).toMatch(/^https:\/\/open\.larksuite\.com\/page\/launcher\?user_code=ABCD&lang=zh&/)
    expect(calls.slice(1).map(call => new URL(call.url).host)).toEqual(['accounts.feishu.cn', 'accounts.larksuite.com', 'accounts.larksuite.com'])
    // The switch polls again at once.
    expect(waits).toEqual([2000])
  })

  it('refuses credentials issued for a tenant of the other product after the switch', async () => {
    const { options } = scripted([BEGIN, { error: 'authorization_pending', user_info: { tenant_brand: 'lark' } }, { ...ISSUED, user_info: { tenant_brand: 'feishu' } }])
    await expect(registerApp(options)).rejects.toMatchObject({ code: 'protocol' })
  })

  it('opens the launcher page when the begin answer names no page or an unreadable one', async () => {
    for (const verification of [{}, { verification_uri_complete: 'not a url' }]) {
      const { options, pages } = scripted([{ device_code: 'dev', user_code: 'ABCD', ...verification }, ISSUED])
      await registerApp(options)
      expect(pages[0]!.url).toMatch(/^https:\/\/open\.feishu\.cn\/page\/launcher\?user_code=ABCD&from=sdk&/)
    }
  })

  it('slows down on request, retries failed or unreadable polls and keeps polling an incomplete answer', async () => {
    const { options, waits } = scripted([
      { device_code: 'dev', user_code: 'ABCD' },
      { error: 'slow_down' },
      () => { throw new Error('socket hang up') },
      'not json',
      {},
      ISSUED,
    ])
    await registerApp(options)
    // Default 5 s interval; +5 s after slow_down; +1 s after each failed poll.
    expect(waits).toEqual([10_000, 11_000, 12_000, 12_000])
  })

  it('caps the interval at one minute', async () => {
    const { options, waits } = scripted([{ ...BEGIN, interval: 58 }, { error: 'slow_down' }, () => { throw new Error('down') }, ISSUED])
    options.now = () => 0
    await registerApp(options)
    expect(waits).toEqual([60_000, 60_000])
  })

  it.each([
    [{ error: 'access_denied' }, 'denied'],
    [{ error: 'expired_token' }, 'expired'],
    [{ error: 'invalid_grant' }, 'expired'],
    [{ error: 'server_error', error_description: 'boom' }, 'protocol'],
    [{ error: 'server_error' }, 'protocol'],
  ])('ends on %o', async (answer, code) => {
    const { options } = scripted([BEGIN, answer])
    const error = await registerApp(options).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(LarkRegistrationError)
    expect(error).toMatchObject({ code })
  })

  it('expires when the code outlives its expiry while pending', async () => {
    const { options } = scripted([{ ...BEGIN, expires_in: 3, expire_in: undefined }, { error: 'authorization_pending' }, { error: 'authorization_pending' }])
    await expect(registerApp(options)).rejects.toMatchObject({ code: 'expired' })
  })

  it.each([
    [{ error: 'invalid_client', error_description: 'bad' }, /bad/],
    [{ error: 'invalid_client' }, /invalid_client/],
    [{ user_code: 'ABCD' }, /unexpected answer/],
    ['<html>', /unexpected answer/],
  ])('refuses a begin answer %o', async (answer, message) => {
    const { options } = scripted([answer])
    await expect(registerApp(options)).rejects.toThrow(message)
  })

  it('stops with the signal reason when aborted during a wait or a poll', async () => {
    const controller = new AbortController()
    const { options } = scripted([BEGIN, () => {
      controller.abort(new Error('closed'))
      throw new Error('aborted request')
    }], { signal: controller.signal })
    await expect(registerApp(options)).rejects.toThrow('closed')

    const second = new AbortController()
    const waiting = scripted([BEGIN, { error: 'authorization_pending' }], {
      signal: second.signal,
      delay: () => {
        second.abort(new Error('gone'))
        return Promise.resolve()
      },
    })
    await expect(registerApp(waiting.options)).rejects.toThrow('gone')
  })
})
