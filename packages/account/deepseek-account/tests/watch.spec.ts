/** The account update stream: credential changes, profile reads, and snapshots invalidated while they are read. */
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AuthorizationService from '@deepseek-ai/dsh-authorization'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type { AccountClientMetadata } from '@deepseek-ai/dsh-deepseek-account'
import { DeepSeekAccount } from '../src/index.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  while (cleanups.length) await cleanups.pop()!()
})

const ORIGIN = 'https://platform.example.test'
const clientMetadata = (): AccountClientMetadata => ({ version: '1.2.3', locale: 'en-US', timezoneOffsetSeconds: 28_800 })

/** Mount the account service over a credentials file; the Platform answers every profile read with one account. */
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'dsh-account-watch-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({
    code: 0, data: { biz_code: 0, biz_data: { id: 'test-user', email: 't***@example.invalid', id_profile: { name: 'Test', picture: null } } },
  }))
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yaml'), watch: false })
  await ctx.plugin(AuthorizationService)
  await ctx.plugin(DeepSeekAccount, { platformOrigin: ORIGIN, desktopPlatform: null })
  const key = credentialKey('deepseek-account-platform', 'default')
  return {
    account: ctx.deepseekAccount,
    grant: async (token: string) => {
      await ctx.credentials.modifyRecord(key, () => Promise.resolve({ kind: 'grant', payload: { version: 1, token, issuer: ORIGIN } }))
    },
    signOut: async () => { await ctx.credentials.deleteRecord(key) },
  }
}

it('streams credential changes with current state and leaves profile reads silent', async () => {
  const f = await fixture()
  const lifetime = new AbortController()
  const iterator = f.account.watch(lifetime.signal)[Symbol.asyncIterator]()
  try {
    expect(await iterator.next()).toMatchObject({ value: { type: 'snapshot', state: { status: 'signed-out' } } })
    await f.grant('first-token')
    expect(await iterator.next()).toMatchObject({ value: { type: 'credentials-changed', state: { status: 'credential-stored' } } })
    await f.account.getProfile(clientMetadata())
    const next = iterator.next()
    await f.grant('second-token')
    expect(await next).toMatchObject({ value: { type: 'credentials-changed', state: { status: 'credential-stored' } } })
    await f.signOut()
    expect(await iterator.next()).toMatchObject({ value: { type: 'credentials-changed', state: { status: 'signed-out' } } })
  } finally {
    lifetime.abort()
    await iterator.return?.()
  }
})

it('keeps a queued credential change ahead of a later profile snapshot', async () => {
  const f = await fixture()
  const lifetime = new AbortController()
  const iterator = f.account.watch(lifetime.signal, true)[Symbol.asyncIterator]()
  try {
    expect(await iterator.next()).toMatchObject({ value: { type: 'snapshot' } })
    await f.grant('first-token')
    await f.account.getProfile(clientMetadata())
    expect(await iterator.next()).toMatchObject({ value: { type: 'credentials-changed', state: { status: 'credential-stored' } } })
  } finally {
    lifetime.abort()
    await iterator.return?.()
  }
})

it.each(['replacement', 'abort'] as const)('discards an opening snapshot invalidated by %s during the read', async (change) => {
  const f = await fixture()
  const lifetime = new AbortController()
  const reading = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const readState = f.account.getState.bind(f.account)
  vi.spyOn(f.account, 'getState').mockImplementationOnce(async () => {
    const state = await readState()
    reading.resolve(undefined)
    await release.promise
    return state
  })
  const iterator = f.account.watch(lifetime.signal)[Symbol.asyncIterator]()
  const first = iterator.next()
  try {
    await reading.promise
    if (change === 'replacement') await f.grant('replacement-token')
    else lifetime.abort()
    release.resolve(undefined)
    if (change === 'replacement') {
      expect(await first).toMatchObject({ value: { type: 'credentials-changed', state: { status: 'credential-stored' } } })
    } else expect(await first).toMatchObject({ done: true })
  } finally {
    release.resolve(undefined)
    lifetime.abort()
    await first
    await iterator.return?.()
  }
})
