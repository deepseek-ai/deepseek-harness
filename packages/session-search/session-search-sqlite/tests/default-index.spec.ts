/** Default index sharing follows the persistence store, not the process or profile. @module */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import SessionPersistence from '@deepseek-ai/dsh-session-persistence'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { afterEach, expect, it, vi } from 'vitest'
import SqliteSessionSearch from '../src/index.ts'
import { ids, jsonlStore, turns } from './fixtures.ts'

afterEach(() => { vi.unstubAllEnvs() })

it('searches unidentified persistence stores without publishing a cache file', async () => {
  const a = await jsonlStore()
  const b = await jsonlStore()
  vi.stubEnv('DSH_HOME', a.root)
  const ctx = new Context()
  a.contexts.push(ctx)
  await ctx.plugin(SqliteSessionSearch, { warmup: false, queryWaitMs: 60_000 })
  for (const [store, text] of [[a, 'alpha'], [b, 'bravo']] as const) {
    await store.store('shared', turns(0, text))
    const backend = store.ctx.sessionPersistence
    class UnidentifiedStore extends SessionPersistence {
      override create = backend.create.bind(backend)
      override open = backend.open.bind(backend)
      override flush = backend.flush.bind(backend)
      override stat = backend.stat.bind(backend)
      override list = backend.list.bind(backend)
      override capabilities = backend.capabilities.bind(backend)
      override reserveDeletion = backend.reserveDeletion.bind(backend)
    }
    const binding = ctx.plugin({ apply(owner: Context) { new UnidentifiedStore(owner) } })
    await binding
    expect(await ids(ctx.sessionSearch, { query: text })).toEqual(['shared'])
    await binding.dispose()
  }
  await expect(readdir(join(a.root, 'cache', 'session-search'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('shares a cache only across matching stores and extraction settings under one home', async () => {
  const a = await jsonlStore()
  const b = await jsonlStore()
  vi.stubEnv('DSH_HOME', a.root)
  const cache = join(a.root, 'cache', 'session-search')
  const files = async () => (await readdir(cache)).filter(file => file.endsWith('.sqlite')).sort()
  await a.store('a', turns(0, 'alpha body'))
  await b.store('b', turns(0, 'bravo body'))
  async function mount(ctx: Context, maxMessageBytes?: number) {
    await ctx.plugin(SqliteSessionSearch, {
      warmup: false, queryWaitMs: 60_000, ...(maxMessageBytes === undefined ? {} : { maxMessageBytes }),
    })
    return ctx.sessionSearch
  }
  const first = await mount(a.ctx)
  const second = await mount(b.ctx)
  expect(await ids(first, { query: 'alpha' })).toEqual(['a'])
  const original = await files()
  expect(original).toHaveLength(1)
  expect(await ids(second, { query: 'bravo' })).toEqual(['b'])
  expect(await ids(first, { query: 'alpha' })).toEqual(['a'])
  const separate = await files()
  expect(separate).toHaveLength(2)
  expect(separate).toContain(original[0])
  const peer = new Context()
  a.contexts.push(peer)
  await peer.plugin(JsonlPersistence, { root: join(a.root, 'sessions'), compression: 'none' })
  expect(await ids(await mount(peer), { query: 'alpha' })).toEqual(['a'])
  expect(await files()).toEqual(separate)
  const limited = await mount(peer.isolate('sessionSearch'), 5)
  expect(await ids(limited, { query: 'body' })).toEqual([])
  expect(await ids(first, { query: 'body' })).toEqual(['a'])
  expect(await files()).toHaveLength(3)
})

it('follows the mounted store when the Loader changes the persistence root', async () => {
  const a = await jsonlStore()
  const b = await jsonlStore()
  await a.store('shared', turns(0, 'lantern'))
  await b.store('shared', turns(0, 'beacon'))
  vi.stubEnv('DSH_HOME', a.root)
  const ctx = new Context()
  a.contexts.push(ctx)
  ctx.baseUrl = 'file:///'
  await ctx.plugin(Loader)
  ctx.loader.builtins.search = SqliteSessionSearch
  ctx.loader.builtins.jsonl = JsonlPersistence
  const searchRow = { id: 'search', name: 'cordis:search', config: { warmup: false, queryWaitMs: 60_000 } }
  const mount = async (root?: string) => {
    const store = root === undefined ? [] : [{ id: 'store', name: 'cordis:jsonl', config: { root: join(root, 'sessions'), compression: 'none' } }]
    await ctx.loader.root.update([searchRow, ...store])
    await ctx.loader.await()
  }
  await mount()
  expect(ctx.sessionSearch.capabilities().enabled).toBe(false)
  await mount(a.root)
  expect(await ids(ctx.sessionSearch, { query: 'lantern' })).toEqual(['shared'])
  await mount(b.root)
  expect(await ids(ctx.sessionSearch, { query: 'lantern' })).toEqual([])
  expect(await ids(ctx.sessionSearch, { query: 'beacon' })).toEqual(['shared'])
  await mount()
  expect(ctx.sessionSearch.capabilities().enabled).toBe(false)
  await expect(ctx.sessionSearch.search({ query: 'beacon' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_SOURCE_UNAVAILABLE' })
})
