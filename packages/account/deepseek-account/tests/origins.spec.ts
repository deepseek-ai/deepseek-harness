/** The Harness API origin is independent of Platform account and browser destinations. */
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AuthorizationService from '@deepseek-ai/dsh-authorization'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import DeepSeekAuth, { type DeepSeekAuthRequest } from '@deepseek-ai/dsh-deepseek-auth'
import { DeepSeekAccount, type Config } from '../src/index.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
  vi.restoreAllMocks()
})

async function fixture(issuer: string, config: Config = {}) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-account-origin-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yaml'), watch: false })
  await ctx.plugin(AuthorizationService)
  await ctx.credentials.modifyRecord(credentialKey('deepseek-account-platform', 'default'), () => Promise.resolve({
    kind: 'grant', payload: { version: 1, token: 'fixture-token', issuer },
  }))
  await ctx.plugin(DeepSeekAuth)
  const registered = Promise.withResolvers<undefined>()
  const stop = ctx.on('deepseek-auth/sources-changed', () => { registered.resolve(undefined) })
  await ctx.plugin(DeepSeekAccount, config)
  // The account source registers once the authentication service reaches the account service.
  await registered.promise
  stop()
  return Object.assign(ctx.deepseekAccount, { auth: ctx.deepseekAuth })
}

/** One Harness API request, asked by deployment name. */
const harness: DeepSeekAuthRequest = {
  consumer: 'origins-spec', accepts: ['account'], destination: { deployment: 'harness', path: '/api/v0/things' },
  client: { version: 'test', locale: 'en', timezoneOffsetSeconds: 0 },
}

it('serves the Harness deployment at the Harness origin while account APIs and pages stay on Platform', async () => {
  const account = await fixture('https://platform.deepseek.com')
  expect(await account.getState()).toMatchObject({ status: 'credential-stored', links: {
    usageUrl: 'https://platform.deepseek.com/usage', topUpUrl: 'https://platform.deepseek.com/top_up',
  } })
  expect(await account.getPlatformSession()).toMatchObject({ origin: 'https://platform.deepseek.com', token: 'fixture-token' })
  const requests: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    if (typeof input !== 'string') throw new Error('expected a URL string')
    requests.push(input)
    const payload = new URL(input).pathname === '/auth-api/v0/users/current' ? { id: 'account', email: '' } : { normal_wallets: [], bonus_wallets: [] }
    return new Response(JSON.stringify({ code: 0, data: { biz_code: 0, biz_data: payload } }))
  })
  const client = { version: 'test', locale: 'en', timezoneOffsetSeconds: 0 }
  expect(await account.getProfile(client)).toMatchObject({ status: 'ready' })
  expect(await account.getBalance(client)).toMatchObject({ status: 'ready' })
  expect(requests).toEqual([
    'https://platform.deepseek.com/auth-api/v0/users/current',
    'https://platform.deepseek.com/api/v0/users/get_user_summary',
  ])
  expect((await account.auth.authorize(harness))?.endpoint).toBe('https://harness.deepseek.com/api/v0/things')
})

it('keeps private grants and embedded pages on Platform while allowing a Harness origin override', async () => {
  const rejected = await fixture('https://platform.deepseek.com', { platformOrigin: 'https://private.example' })
  expect(await rejected.getState()).toMatchObject({ status: 'signed-out' })
  const account = await fixture('https://private.example', {
    platformOrigin: 'https://private.example', harnessOrigin: 'https://notifications.example',
    requestHeaders: { 'x-deployment': 'base' }, accountRequestHeaders: { 'x-account': 'account' },
  })
  expect(await account.getPlatformSession()).toMatchObject({
    origin: 'https://private.example', token: 'fixture-token',
    requestHeaders: { 'x-deployment': 'base', 'x-account': 'account' },
  })
  const authorization = await account.auth.authorize(harness)
  expect(authorization?.endpoint).toBe('https://notifications.example/api/v0/things')
  expect(authorization?.headers).toMatchObject({ 'x-deployment': 'base', 'x-account': 'account', 'x-dsh-auth-token': 'fixture-token' })
})

it.each(['http://remote.example', 'https://notifications.example/path'])(
  'rejects the invalid Harness origin %s during initialization', async (harnessOrigin) => {
    await expect(fixture('https://platform.deepseek.com', { harnessOrigin })).rejects.toThrow('harnessOrigin')
  },
)
