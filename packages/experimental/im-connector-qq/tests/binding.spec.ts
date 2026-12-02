/**
 * The QQ bind flow against a scripted bind service: the page, polling, retries, expiry renewal, decryption and every
 * refusal.
 */
import { createCipheriv, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { bindBot, bindPageUrl, decryptSecret, QqBindingError, type BindingOptions } from '../src/binding.ts'

interface Call { url: string; data: Record<string, string> }

/** Encrypt `secret` under the base64 key a create call carried, as the platform does. */
function encrypt(secret: string, key: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), iv)
  const body = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  return Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64')
}

type Answer = (call: Call, key: string) => unknown

/** Options whose poster answers each call with the next scripted answer, given the key of the latest task. */
function scripted(answers: Answer[], patch: Partial<BindingOptions> = {}) {
  const calls: Call[] = []
  const waits: number[] = []
  const pages: string[] = []
  let key = ''
  const options: BindingOptions = {
    signal: new AbortController().signal,
    post: async (url, data) => {
      const call = { url, data: data as Record<string, string> }
      calls.push(call)
      if (url.endsWith('create_bind_task')) key = call.data.key!
      const answer = answers.shift()!
      return await Promise.resolve(answer(call, key))
    },
    delay: (ms) => {
      waits.push(ms)
      return Promise.resolve()
    },
    onPage: (url) => { pages.push(url) },
    ...patch,
  }
  return { options, calls, waits, pages }
}

const created = (taskId: string): Answer => () => ({ retcode: 0, data: { task_id: taskId } })
const status = (value: number): Answer => () => ({ retcode: 0, data: { status: value } })
const bound = (extra: Record<string, unknown> = {}): Answer => (_call, key) => ({
  retcode: 0, data: { status: 2, bot_appid: 102030, bot_encrypt_secret: encrypt('s3cret', key), user_openid: 'OPENID', ...extra },
})

describe('bindBot', () => {
  it('creates a task under a fresh key, shows its page and returns the decrypted credentials', async () => {
    const { options, calls, waits, pages } = scripted([created('t1'), status(1), status(0), bound()])
    expect(await bindBot(options)).toEqual({ appId: '102030', secret: 's3cret', openId: 'OPENID' })
    expect(calls.map(call => call.url)).toEqual([
      'https://q.qq.com/lite/create_bind_task', 'https://q.qq.com/lite/poll_bind_result',
      'https://q.qq.com/lite/poll_bind_result', 'https://q.qq.com/lite/poll_bind_result',
    ])
    expect(Buffer.from(calls[0]!.data.key!, 'base64')).toHaveLength(32)
    expect(calls[1]!.data).toEqual({ task_id: 't1' })
    expect(waits).toEqual([2000, 2000])
    expect(pages).toEqual(['https://q.qq.com/qqbot/openclaw/connect.html?task_id=t1&source=dsh-qqbot&_wv=2'])
  })

  it('replaces an expired task with a new key and page', async () => {
    const { options, calls, pages } = scripted([created('t1'), status(3), created('t2'), bound({ user_openid: '' })])
    expect(await bindBot(options)).toEqual({ appId: '102030', secret: 's3cret', openId: undefined })
    expect(calls[0]!.data.key).not.toBe(calls[2]!.data.key)
    expect(pages).toEqual([bindPageUrl('t1'), bindPageUrl('t2')])
  })

  it('retries failed, refused and unreadable polls', async () => {
    const { options, waits } = scripted([
      created('t1'), () => { throw new Error('socket hang up') }, () => ({ retcode: 5, msg: 'busy' }), () => 'oops', () => ({ retcode: 0 }), bound(),
    ])
    expect(await bindBot(options)).toMatchObject({ appId: '102030' })
    expect(waits).toEqual([2000, 2000, 2000, 2000])
  })

  it.each([
    [{ retcode: 1, msg: 'denied' }, /denied/],
    [{ retcode: 1 }, /retcode 1/],
    [{ retcode: 0, data: {} }, /retcode 0/],
    ['<html>', /unexpected answer/],
  ])('refuses a create answer %o', async (answer, message) => {
    const { options } = scripted([() => answer])
    const error = await bindBot(options).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(QqBindingError)
    expect((error as QqBindingError).message).toMatch(message)
  })

  it('refuses a bound answer without credentials or with a secret it cannot decrypt', async () => {
    for (const extra of [{ bot_appid: undefined }, { bot_appid: '' }, { bot_encrypt_secret: '' }]) {
      const { options } = scripted([created('t1'), bound(extra)])
      await expect(bindBot(options)).rejects.toThrow('carried no bot credentials')
    }
    const { options } = scripted([created('t1'), bound({ bot_encrypt_secret: randomBytes(40).toString('base64') })])
    await expect(bindBot(options)).rejects.toThrow('could not be decrypted')
  })

  it('stops with the signal reason when aborted during a poll or a wait', async () => {
    const controller = new AbortController()
    const { options } = scripted([created('t1'), () => {
      controller.abort(new Error('closed'))
      throw new Error('aborted request')
    }], { signal: controller.signal })
    await expect(bindBot(options)).rejects.toThrow('closed')

    const second = new AbortController()
    const expiring = scripted([created('t1'), status(3)], {
      signal: second.signal,
      onPage: () => { second.abort(new Error('gone')) },
    })
    await expect(bindBot(expiring.options)).rejects.toThrow('gone')
  })
})

describe('decryptSecret', () => {
  it('refuses a truncated ciphertext', () => {
    expect(() => decryptSecret(Buffer.alloc(10).toString('base64'), randomBytes(32))).toThrow('truncated')
  })
})
