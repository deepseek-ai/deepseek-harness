/** The account source registered with `ctx.deepseekAuth`: what it releases for the Harness API deployment. */
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AuthorizationService from '@deepseek-ai/dsh-authorization'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import DeepSeekAuth, { type DeepSeekAuthClient, type DeepSeekAuthRequest } from '@deepseek-ai/dsh-deepseek-auth'
import { DeepSeekAccount } from '../src/index.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  while (cleanups.length) await cleanups.pop()!()
})

const KEY = credentialKey('deepseek-account-platform', 'default')
const PLATFORM = 'https://platform.example.test'
const HARNESS = 'https://harness.example.test'
const INFERENCE = 'https://inference.example.test'
const client: DeepSeekAuthClient = { version: '1.2.3', locale: 'zh-CN', timezoneOffsetSeconds: 28_800 }

/** A request to one Harness API path, asked by deployment name. */
const harness = (overrides: Partial<DeepSeekAuthRequest> = {}): DeepSeekAuthRequest =>
  ({ consumer: 'harness-spec', accepts: ['account'], destination: { deployment: 'harness', path: '/api/v0/things?id=1' }, client, ...overrides })

/** A request to the model API deployment the account service allows. */
const inference: DeepSeekAuthRequest = {
  consumer: 'harness-spec', accepts: ['account'], billing: 'account',
  destination: { path: '/v1/tools/search' }, connections: { account: { baseURL: INFERENCE } },
}

/** Mount the authentication and account services over a credentials file. */
async function mount(config: ConstructorParameters<typeof DeepSeekAccount>[1] = {}) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-harness-source-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yaml'), watch: false })
  await ctx.plugin(AuthorizationService)
  await ctx.plugin(DeepSeekAuth)
  const registered = Promise.withResolvers<undefined>()
  const stop = ctx.on('deepseek-auth/sources-changed', () => { registered.resolve(undefined) })
  const account = ctx.plugin(DeepSeekAccount, {
    platformOrigin: PLATFORM, harnessOrigin: HARNESS, inferenceOrigin: INFERENCE, desktopPlatform: null, ...config,
  })
  await account
  // The source registers once the optional authentication service reaches the account service.
  await registered.promise
  stop()
  return {
    ctx, account, auth: ctx.deepseekAuth,
    signIn: async (token = 'test-account-token', issuer = PLATFORM) => {
      await ctx.credentials.modifyRecord(KEY, () => Promise.resolve({ kind: 'grant', payload: { version: 1, token, issuer } }))
    },
  }
}

it('serves the Harness API by name: deployment headers, the requesting UI, and the token', async () => {
  const f = await mount({ requestHeaders: { 'x-deployment': 'shared' }, accountRequestHeaders: { 'x-account-route': 'canary' } })
  await f.signIn()
  // Only the account sign-in is offered for the named deployment, at the origin the account service configured.
  expect(f.auth.candidates(harness({ accepts: ['api-key', 'account'] })).map(candidate => [candidate.kind, 'endpoint' in candidate && candidate.endpoint]))
    .toEqual([['account', `${HARNESS}/api/v0/things?id=1`]])
  const authorization = await f.auth.authorize(harness())
  expect(authorization).toMatchObject({ kind: 'account', endpoint: `${HARNESS}/api/v0/things?id=1` })
  expect(authorization?.headers).toEqual({
    'x-deployment': 'shared', 'x-account-route': 'canary',
    'x-client-bundle-id': '', 'x-client-platform': 'web', 'x-client-version': '1.2.3',
    'x-client-locale': 'zh_CN', 'x-client-timezone-offset': '28800',
    'x-dsh-auth-token': 'test-account-token',
  })
  expect(authorization?.credentialHeaders).toEqual({ 'x-dsh-auth-token': 'test-account-token' })
})

it('identifies the Host for a Harness request no UI started', async () => {
  const f = await mount()
  await f.signIn()
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  const { client: _client, ...unattended } = harness()
  expect((await f.auth.authorize(unattended))?.headers).toEqual({
    'x-client-platform': 'web', 'x-client-version': version, 'x-dsh-auth-token': 'test-account-token',
  })
})

it('releases nothing while signed out, and nothing to the Harness origin unless it is asked by name', async () => {
  const f = await mount()
  expect(await f.auth.authorize(harness())).toBeUndefined()
  await f.signIn()
  // An absolute destination is checked by the model API rule, which allows only the inference origin.
  const absolute = harness({ destination: { url: `${HARNESS}/api/v0/things` }, connections: { account: { baseURL: HARNESS } } })
  expect(await f.auth.authorize(absolute)).toBeUndefined()
})

it('refuses a Harness path that would move the request to another host', async () => {
  const f = await mount()
  await f.signIn()
  // Appended to the origin, this path makes the configured host the user name of another host.
  const moved = harness({ destination: { deployment: 'harness', path: '@other.example.test/api/v0/things' } })
  expect(await f.auth.authorize(moved)).toBeUndefined()
})

it('fails for a grant another Platform issued instead of sending it to the Harness API', async () => {
  const f = await mount()
  await f.signIn('other-token', 'https://other-platform.example.test')
  await expect(f.auth.authorize(harness())).rejects.toThrow('account: protocol')
})

it.each(['replaced', 'removed'] as const)('withdraws a Harness credential when the sign-in is %s, and a model API credential only at sign-out', async (change) => {
  const f = await mount()
  await f.signIn()
  const harnessCredential = await f.auth.authorize(harness())
  const inferenceCredential = await f.auth.authorize(inference)
  expect([harnessCredential?.revoked?.aborted, inferenceCredential?.revoked?.aborted]).toEqual([false, false])
  if (change === 'replaced') await f.signIn('second-token')
  else await f.ctx.deepseekAccount.signOut(client)
  // A replaced sign-in leaves model requests of the first one running; a Harness answer must not reach the next account's UI.
  expect([harnessCredential?.revoked?.aborted, inferenceCredential?.revoked?.aborted]).toEqual([true, change === 'removed'])
  if (change === 'replaced') expect((await f.auth.authorize(harness()))?.headers['x-dsh-auth-token']).toBe('second-token')
})

it('removes the sign-in a Harness API rejected, unless a newer sign-in replaced it', async () => {
  const f = await mount()
  await f.signIn('first-token')
  const first = await f.auth.authorize(harness())
  await f.signIn('second-token')
  await first?.reject?.()
  expect(await f.ctx.credentials.readRecord(KEY)).toMatchObject({ payload: { token: 'second-token' } })
  const expired = vi.fn()
  f.ctx.on('deepseek-account/session-expired', expired)
  await (await f.auth.authorize(harness()))?.reject?.()
  expect(await f.ctx.credentials.readRecord(KEY)).toBeUndefined()
  expect(expired).toHaveBeenCalledOnce()
})

it('withdraws its source when the account service unloads', async () => {
  const f = await mount()
  await f.signIn()
  await f.account.dispose()
  expect(f.auth.candidates(harness())).toEqual([])
  expect(await f.auth.authorize(inference)).toBeUndefined()
})
