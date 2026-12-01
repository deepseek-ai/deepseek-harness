/** The Telegram session store over the production credential and storage composition. */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { TelegramStorage } from '@deepseek-ai/cordis-plugin-im-adapter-telegram'
import type {
  TelegramGrant as AdapterGrant, TelegramStateTables as AdapterTables, TelegramStore as AdapterStore,
} from '@deepseek-ai/cordis-plugin-im-adapter-telegram'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import Storage from '@deepseek-ai/dsh-storage'
import * as Domains from '@deepseek-ai/dsh-storage-domain'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import { expect, it, onTestFinished } from 'vitest'
import * as TelegramStore from '../src/index.ts'
import { grantKey } from '../src/store.ts'
import type {
  TelegramGrant, TelegramStateTables, TelegramStore as StoreContract,
} from '../src/index.ts'

/**
 * Both directions must hold: this package declares the adapter's record shapes itself (a `packages/**` module may not
 * import a platform adapter), so the two declarations have to stay identical.
 */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
const grantMirrors: Same<TelegramGrant, AdapterGrant> = true
const tablesMirror: Same<TelegramStateTables, AdapterTables> = true
const storeMirrors: Same<StoreContract, AdapterStore> = true

it('mirrors the adapter store contract', () => {
  expect([grantMirrors, tablesMirror, storeMirrors]).toEqual([true, true, true])
})

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'im-telegram-store-'))
  const contexts: Context[] = []
  onTestFinished(async () => {
    for (const ctx of contexts) await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const open = async () => {
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('profileContext', { dir: root })
    await ctx.plugin(Storage)
    await ctx.plugin(JsonStorage, { root: join(root, 'storages') })
    await ctx.plugin(Domains, { backend: 'json' })
    await ctx.plugin(LocalCredentialProvider, { path: join(root, '.credentials.yaml'), watch: false })
    const storeFiber = await ctx.plugin(TelegramStore)
    return Object.assign(ctx, { storeFiber })
  }
  return { root, open }
}

it('keeps the grant as a credential record and the cursors, peers and callbacks in the im_telegram domain across a restart', async () => {
  const f = await setup()
  const first = await f.open()
  const storage = new TelegramStorage(first['telegram-store'], 'telegram:9073250651', { peers: 10, callbacks: 10 })
  await storage.load()
  storage.authKeys.set(2, new Uint8Array([1, 2, 3]))
  storage.kv.set('updates_pts', new Uint8Array([7, 0, 0, 0]))
  storage.peers.store({ id: 42, accessHash: '99', isMin: false, usernames: ['ann'], updated: 5, complete: new Uint8Array([4, 5]) })
  await storage.rememberCallbacks({ '~k': { id: 'long-id', data: 'd' } }, 5)
  await storage.flush()
  await first.fiber.dispose()

  const credentials = await readFile(join(f.root, '.credentials.yaml'), 'utf8')
  expect(credentials).toContain('im-telegram-store/bot-9073250651')
  expect(credentials).toContain('AQID')
  const domainFiles = JSON.stringify(await readStorages(join(f.root, 'storages')))
  expect(domainFiles).toContain('updates_pts')
  expect(domainFiles).toContain('"ann"')
  expect(domainFiles).not.toContain('AQID')

  const second = await f.open()
  const restored = new TelegramStorage(second['telegram-store'], 'telegram:9073250651', { peers: 10, callbacks: 10 })
  await restored.load()
  expect(restored.authorized).toBe(true)
  expect(restored.authKeys.get(2)).toEqual(new Uint8Array([1, 2, 3]))
  expect(restored.kv.get('updates_pts')).toEqual(new Uint8Array([7, 0, 0, 0]))
  expect(restored.peers.getByUsername('ann')).toMatchObject({ id: 42, accessHash: '99' })
  expect(restored.callback('~k')).toEqual({ id: 'long-id', data: 'd', time: 5 })
})

it('removes a deleted grant and ignores a record it did not write', async () => {
  const f = await setup()
  const ctx = await f.open()
  const store = ctx['telegram-store']
  await store.writeGrant('telegram:user:777', { v: 1, keys: { 1: 'AA==' }, kv: {} })
  expect(await store.readGrant('telegram:user:777')).toEqual({ v: 1, keys: { 1: 'AA==' }, kv: {} })
  await store.writeGrant('telegram:user:777', undefined)
  expect(await store.readGrant('telegram:user:777')).toBeUndefined()
  await ctx.credentials.modifyRecord(credentialKey('im-telegram-store', 'bot-1'), async () => ({ kind: 'grant', payload: { v: 9 } }))
  expect(await store.readGrant('telegram:1')).toBeUndefined()
  await ctx.credentials.modifyRecord(credentialKey('im-telegram-store', 'bot-2'), async () => ({ kind: 'api-key', key: 'x' }))
  expect(await store.readGrant('telegram:2')).toBeUndefined()
})

it('stores and reads every table by account', async () => {
  const f = await setup()
  const ctx = await f.open()
  const store = ctx['telegram-store']
  const peers = { '1': { id: 1, accessHash: 'h', isMin: false, usernames: ['u'], updated: 1, complete: 'AQ==' } }
  const callbacks = { '~k': { id: 'k', data: 'd', time: 1 } }
  await store.writeState('telegram:1', 'peers', peers)
  await store.writeState('telegram:1', 'callbacks', callbacks)
  expect(await store.readState('telegram:1', 'peers')).toEqual(peers)
  expect(await store.readState('telegram:1', 'callbacks')).toEqual(callbacks)
  expect(await store.readState('telegram:2', 'cursors')).toBeUndefined()
})

it('names records by the account kind and refuses other ids', () => {
  expect(grantKey('telegram:42')).toBe('im-telegram-store/bot-42')
  expect(grantKey('telegram:user:42')).toBe('im-telegram-store/user-42')
  expect(() => grantKey('lark:cli_x')).toThrow(TypeError)
})

it('withdraws the service when the plugin is disposed', async () => {
  const f = await setup()
  const ctx = await f.open()
  expect(ctx.get('telegram-store')).toBeDefined()
  await ctx.fiber.dispose()
  expect(ctx.get('telegram-store')).toBeUndefined()
})

it('keeps the im_telegram domain open until a consumer finishes its final write on provider unload and root disposal', async () => {
  for (const mode of ['provider-unload', 'root-dispose'] as const) {
    const f = await setup()
    const ctx = await f.open()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let writeStarted!: () => void
    const started = new Promise<void>((resolve) => {
      writeStarted = resolve
    })
    let writeError: unknown
    await ctx.plugin({
      name: 'delayed-consumer',
      inject: ['telegram-store'],
      apply(consumerCtx) {
        const store = consumerCtx['telegram-store']
        consumerCtx.effect(() => async () => {
          writeStarted()
          await gate
          try {
            await store.writeState('telegram:55', 'cursors', { updates_pts: mode === 'provider-unload' ? 11 : 22 })
          } catch (error) {
            writeError = error
          }
        })
      },
    })

    const teardown = mode === 'provider-unload' ? ctx.storeFiber.dispose() : ctx.fiber.dispose()
    await started
    await new Promise(resolve => setTimeout(resolve, 20))
    release()
    await teardown
    if (mode === 'provider-unload') await ctx.fiber.dispose()

    expect(writeError).toBeUndefined()
    const reopened = await f.open()
    expect(await reopened['telegram-store'].readState('telegram:55', 'cursors')).toEqual({
      updates_pts: mode === 'provider-unload' ? 11 : 22,
    })
    await reopened.fiber.dispose()
  }
})

/** Every JSON document under the storage root. */
async function readStorages(dir: string): Promise<unknown[]> {
  const { readdir } = await import('node:fs/promises')
  const out: unknown[] = []
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && entry.name.endsWith('.json')) out.push(JSON.parse(await readFile(join(entry.parentPath, entry.name), 'utf8')))
  }
  return out
}
