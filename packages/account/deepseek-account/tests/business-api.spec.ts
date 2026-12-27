/** What the account service releases for a business API request, next to the model API source it registers. */
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AuthorizationService from '@deepseek-ai/dsh-authorization'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import DeepSeekAuth, { type DeepSeekAuthRequest } from '@deepseek-ai/dsh-deepseek-auth'
import { DeepSeekAccount } from '../src/index.ts'
import type { AccountClientMetadata } from '../src/types.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  while (cleanups.length) await cleanups.pop()!()
})

const KEY = credentialKey('deepseek-account-platform', 'default')
const PLATFORM = 'https://platform.example.test'
const HARNESS = 'https://harness.example.test'
const INFERENCE = 'https://inference.example.test'
const PATH = '/api/v0/things?id=1'
const client: AccountClientMetadata = { version: '1.2.3', locale: 'zh-CN', timezoneOffsetSeconds: 28_800 }

/** A request to the model API deployment the account service allows. */
const inference: DeepSeekAuthRequest = {
  consumer: 'business-api-spec', accepts: ['account'], billing: 'account',
  destination: { path: '/v1/tools/search' }, connections: { account: { baseURL: INFERENCE } },
}

/** Mount the authentication and account services over a credentials file. */
async function mount(config: ConstructorParameters<typeof DeepSeekAccount>[1] = {}) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-account-business-api-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yaml'), watch: false })
  await ctx.plugin(AuthorizationService)
  await ctx.plugin(DeepSeekAuth)
  const registered = Promise.withResolvers<undefined>()
  const stop = ctx.on('deepseek-auth/sources-changed', () => { registered.resolve(undefined) })
  const plugin = ctx.plugin(DeepSeekAccount, {
    platformOrigin: PLATFORM, harnessOrigin: HARNESS, inferenceOrigin: INFERENCE, desktopPlatform: null, ...config,
  })
  await plugin
  // The source registers once the optional authentication service reaches the account service.
  await registered.promise
  stop()
  return {
    ctx, plugin, account: ctx.deepseekAccount, auth: ctx.deepseekAuth,
    signIn: async (token = 'test-account-token', issuer = PLATFORM) => {
      await ctx.credentials.modifyRecord(KEY, () => Promise.resolve({ kind: 'grant', payload: { version: 1, token, issuer } }))
    },
  }
}

it('authorizes a Harness request: the endpoint, the deployment headers, the requesting UI, and the token', async () => {
  const f = await mount({ requestHeaders: { 'x-deployment': 'shared' }, accountRequestHeaders: { 'x-account-route': 'canary' } })
  await f.signIn()
  const authorization = await f.account.authorize('harness', PATH, client)
  expect(authorization?.endpoint).toBe(`${HARNESS}${PATH}`)
  expect(authorization?.headers).toEqual({
    'x-deployment': 'shared', 'x-account-route': 'canary',
    'x-client-bundle-id': '', 'x-client-platform': 'web', 'x-client-version': '1.2.3',
    'x-client-locale': 'zh_CN', 'x-client-timezone-offset': '28800',
    'x-dsh-auth-token': 'test-account-token',
  })
})

it('parses an enveloped response and reports a refused sign-in, without a stored sign-in', async () => {
  const f = await mount()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const answer = Response.json({ code: 0, msg: '', data: { biz_code: 2, biz_msg: '', biz_data: { id: 1 } } })
  expect(await f.account.parseApiResponse(answer)).toEqual({ rejected: false, bizCode: 2, bizData: { id: 1 } })
  expect(await f.account.parseApiResponse(new Response('{}', { status: 401 }))).toEqual({ rejected: true })
  await expect(f.account.parseApiResponse(Response.json({ id: 1 }))).rejects.toThrow('account: protocol')
})

it('releases nothing while signed out', async () => {
  const f = await mount()
  expect(await f.account.authorize('harness', PATH, client)).toBeUndefined()
})

it('keeps the Harness origin out of the model API source', async () => {
  const f = await mount()
  await f.signIn()
  // The source checks every endpoint by the model API rule, which allows only the inference origin.
  const harness: DeepSeekAuthRequest = {
    ...inference, destination: { url: `${HARNESS}/api/v0/things` }, connections: { account: { baseURL: HARNESS } },
  }
  expect(await f.auth.authorize(harness)).toBeUndefined()
  expect((await f.auth.authorize(inference))?.headers['x-dsh-auth-token']).toBe('test-account-token')
})

it('refuses a path that would move the request to another host', async () => {
  const f = await mount()
  await f.signIn()
  // Appended to the origin, this path makes the configured host the user name of another host.
  await expect(f.account.authorize('harness', '@other.example.test/api/v0/things', client)).rejects.toThrow('account: protocol')
})

it('fails for a grant another Platform issued instead of sending it to the Harness API', async () => {
  const f = await mount()
  await f.signIn('other-token', 'https://other-platform.example.test')
  await expect(f.account.authorize('harness', PATH, client)).rejects.toThrow('account: protocol')
})

it.each(['replaced', 'removed'] as const)('withdraws a Harness authorization when the sign-in is %s, and a model API credential only at sign-out', async (change) => {
  const f = await mount()
  await f.signIn()
  const business = await f.account.authorize('harness', PATH, client)
  const model = await f.auth.authorize(inference)
  expect([business?.revoked.aborted, model?.revoked?.aborted]).toEqual([false, false])
  if (change === 'replaced') await f.signIn('second-token')
  else await f.account.signOut(client)
  // A replaced sign-in leaves model requests of the first one running; a Harness answer must not reach the next account's UI.
  expect([business?.revoked.aborted, model?.revoked?.aborted]).toEqual([true, change === 'removed'])
  if (change === 'replaced') expect((await f.account.authorize('harness', PATH, client))?.headers['x-dsh-auth-token']).toBe('second-token')
})

it('removes the sign-in a Harness API rejected, unless a newer sign-in replaced it', async () => {
  const f = await mount()
  await f.signIn('first-token')
  const first = await f.account.authorize('harness', PATH, client)
  await f.signIn('second-token')
  await first?.reject()
  expect(await f.ctx.credentials.readRecord(KEY)).toMatchObject({ payload: { token: 'second-token' } })
  const expired = vi.fn()
  f.ctx.on('deepseek-account/session-expired', expired)
  await (await f.account.authorize('harness', PATH, client))?.reject()
  expect(await f.ctx.credentials.readRecord(KEY)).toBeUndefined()
  expect(expired).toHaveBeenCalledOnce()
})

it('withdraws its model API source when the account service unloads', async () => {
  const f = await mount()
  await f.signIn()
  expect(f.auth.candidates(inference)).toHaveLength(1)
  await f.plugin.dispose()
  expect(await f.auth.authorize(inference)).toBeUndefined()
})
