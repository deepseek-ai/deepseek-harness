/** Reopening the index when the store file identity changes, on every platform. @module */
import { DatabaseSync } from 'node:sqlite'
import type { Stats } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import type SqliteSessionSearch from '../src/index.ts'
import { AttachedStoreSource } from '../src/source-attached.ts'
import { assistant, holdEnsure, holdSlice, ids, sessionStore } from './fixtures.ts'

/** Inode reported for paths in {@link replaced}; Windows cannot rename over an open database, so the spec changes the identity instead. */
const replaced = new Map<string, number>()

/** Block an asynchronous source stat while a replacement or a failed reopen is in flight. */
const unreachable = new Map<string, {
  readonly entered: PromiseWithResolvers<undefined>
  readonly gate: Promise<undefined>
  readonly reachable?: boolean
}>()

vi.mock('node:fs', async (load) => {
  const fs = await load<typeof import('node:fs')>()
  const statSync = (path: string): Stats => {
    const stats = fs.statSync(path)
    const ino = replaced.get(path)
    return ino === undefined ? stats : Object.assign(Object.create(Object.getPrototypeOf(stats) as object) as Stats, stats, { ino })
  }
  return { ...fs, default: { ...fs, statSync }, statSync }
})

vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof import('node:fs/promises')>()
  const stat = (async (path: string, ...rest: unknown[]) => {
    const blocked = unreachable.get(path)
    if (blocked !== undefined) {
      blocked.entered.resolve(undefined)
      await blocked.gate
      if (!blocked.reachable) throw new Error('store unreachable')
    }
    return (fs.stat as (...args: unknown[]) => Promise<Stats>)(path, ...rest)
  }) as typeof fs.stat
  return { ...fs, default: { ...fs, stat }, stat }
})

/** A store with two Sessions whose replies a two-character query finds in separate scan windows. */
async function twoReplies(useDefaultIndex = false) {
  const store = await sessionStore(useDefaultIndex)
  store.session({ id: 'a', createdAt: 1000 })
  store.events('a', [{ seq: 0, type: 'assistant/message', data: assistant('ox one'), time: 10 }])
  store.session({ id: 'b', createdAt: 2000 })
  store.events('b', [{ seq: 0, type: 'assistant/message', data: assistant('ox two'), time: 20 }])
  return store
}

describe('store identity', () => {
  it('does not publish an index when the store changes during the read-only attach', async () => {
    const store = await sessionStore()
    const search = await store.mount()
    const started = Promise.withResolvers<undefined>()
    const finish = Promise.withResolvers<undefined>()
    unreachable.set(store.path, { entered: started, gate: finish.promise, reachable: true })
    try {
      const indexing = search.search({ query: 'needle' })
      await started.promise
      replaced.set(store.path, -49)
      finish.resolve(undefined)
      await expect(indexing).rejects.toMatchObject({ code: 'SESSION_SEARCH_INDEX_FAILED' })
    } finally {
      unreachable.delete(store.path)
      replaced.delete(store.path)
    }
    expect(await ids(search, { query: 'needle' })).toEqual([])
  })

  it('closes and reopens the index when the store file identity changes', async () => {
    const store = await sessionStore()
    store.session({ id: 'a' })
    store.events('a', [{ seq: 0, type: 'assistant/message', data: assistant('lantern') }])
    const search = await store.mount()
    expect(await ids(search, { query: 'lantern' })).toEqual(['a'])
    replaced.set(store.path, -42)
    store.session({ id: 'b' })
    store.events('b', [{ seq: 0, type: 'assistant/message', data: assistant('lantern again') }])
    expect(await ids(search, { query: 'lantern' })).toEqual(['a', 'b'])
    replaced.delete(store.path)
  })

  it('can use a new default index while an idle peer holds the replaced store generation', async () => {
    const store = await twoReplies(true)
    vi.stubEnv('DSH_HOME', store.root)
    try {
      const first = await store.mount()
      const idle = await store.mount()
      expect(await ids(first, { query: 'ox one' })).toEqual(['a'])
      expect(await ids(idle, { query: 'ox one' })).toEqual(['a'])
      replaced.set(store.path, -51)
      store.events('a', [{ seq: 1, type: 'assistant/message', data: assistant('beacon') }])
      expect(await ids(first, { query: 'beacon' })).toEqual(['a'])
    } finally {
      replaced.delete(store.path)
      vi.unstubAllEnvs()
    }
  })

  it('retries releasing a replaced index before opening its successor', async () => {
    const store = await sessionStore()
    const search = await store.mount()
    await ids(search, { query: 'needle' })
    replaced.set(store.path, -50)
    try {
      vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementationOnce((sql) => {
        expect(sql).toContain('DELETE FROM writers WHERE instance = ?')
        throw new Error('database is locked')
      })
      await expect(search.search({ query: 'needle' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INDEX_FAILED' })
      expect(await ids(search, { query: 'needle' })).toEqual([])
    } finally {
      replaced.delete(store.path)
    }
  })

  it('reopens the index once when concurrent queries find the store replaced', async () => {
    const store = await sessionStore()
    store.session({ id: 'a' })
    store.events('a', [{ seq: 0, type: 'assistant/message', data: assistant('lantern') }])
    const search = await store.mount()
    expect(await ids(search, { query: 'lantern' })).toEqual(['a'])
    // Both queries wait for the same slice, then find the store replaced together.
    const slice = holdSlice()
    const queries = [ids(search, { query: 'lantern' }), ids(search, { query: 'lantern' })]
    await slice.entered
    replaced.set(store.path, -43)
    slice.release()
    try {
      expect(await Promise.all(queries)).toEqual([['a'], ['a']])
    } finally {
      replaced.delete(store.path)
    }
  })

  it('closes after a reopen that concurrent queries started fails', async () => {
    const store = await sessionStore()
    store.session({ id: 'a' })
    store.events('a', [{ seq: 0, type: 'assistant/message', data: assistant('lantern') }])
    const search = await store.mount() as SqliteSessionSearch
    expect(await ids(search, { query: 'lantern' })).toEqual(['a'])
    const slice = holdSlice()
    const queries = [search.search({ query: 'lantern' }), search.search({ query: 'lantern' })]
    await slice.entered
    replaced.set(store.path, -44)
    const gate = Promise.withResolvers<undefined>()
    const blocked = { entered: Promise.withResolvers<undefined>(), gate: gate.promise }
    unreachable.set(store.path, blocked)
    try {
      slice.release()
      await blocked.entered.promise
      const closing = search.close()
      // Closing now waits for the reopen, which then fails.
      await new Promise<void>((resolve) => { setImmediate(resolve) })
      gate.resolve(undefined)
      await closing
      for (const query of queries) await expect(query).rejects.toMatchObject({ code: 'SESSION_SEARCH_SOURCE_UNAVAILABLE' })
    } finally {
      unreachable.delete(store.path)
      replaced.delete(store.path)
    }
  })

  it('fails a stream on the index that a reopen replaced with SESSION_SEARCH_INDEX_FAILED', async () => {
    const store = await twoReplies()
    const search = await store.mount({ candidateWindow: 1 })
    const frames = search.stream({ query: 'ox' })[Symbol.asyncIterator]()
    expect(await frames.next()).toMatchObject({ value: { type: 'matches', items: [{ sessionId: 'b' }] } })
    replaced.set(store.path, -45)
    try {
      // Another query reopens the index while the stream still reads the one it started on.
      expect((await ids(search, { query: 'ox' })).sort()).toEqual(['a', 'b'])
      // The file the stream read now holds the rebuilt index.
      await expect(frames.next()).rejects.toMatchObject({ code: 'SESSION_SEARCH_INDEX_FAILED' })
    } finally {
      replaced.delete(store.path)
    }
  })

  it('fails a stream on a replaced index with SESSION_SEARCH_CLOSED once the provider closes', async () => {
    const store = await twoReplies()
    const search = await store.mount({ candidateWindow: 1 })
    const frames = search.stream({ query: 'ox' })[Symbol.asyncIterator]()
    await frames.next()
    replaced.set(store.path, -46)
    try {
      await ids(search, { query: 'ox' })
      await search.close()
      await expect(frames.next()).rejects.toMatchObject({ code: 'SESSION_SEARCH_CLOSED' })
    } finally {
      replaced.delete(store.path)
    }
  })

  it('reopens only after a single-Session query on the replaced index finished indexing, then fails that query', async () => {
    const store = await sessionStore()
    store.session({ id: 'a' })
    store.events('a', [{ seq: 0, type: 'assistant/message', data: assistant('lantern') }])
    const search = await store.mount()
    expect(await ids(search, { query: 'lantern' })).toEqual(['a'])
    const ensure = holdEnsure()
    const within = search.searchSession({ sessionId: SessionId('a'), query: 'lantern' })
    await ensure.entered
    replaced.set(store.path, -47)
    try {
      const opens = vi.spyOn(AttachedStoreSource.prototype, 'tag')
      const reopened = ids(search, { query: 'lantern' })
      await new Promise<void>((resolve) => { setImmediate(resolve) })
      // The reopen waits for the single-Session indexing that still writes the replaced index.
      expect(opens).not.toHaveBeenCalled()
      ensure.release()
      await expect(within).rejects.toMatchObject({ code: 'SESSION_SEARCH_INDEX_FAILED' })
      expect(await reopened).toEqual(['a'])
    } finally {
      replaced.delete(store.path)
    }
  })

  it('stops an update on the index that a reopen replaced before the reopen rebuilds it', async () => {
    const store = await sessionStore()
    store.session({ id: 'a' })
    store.events('a', [{ seq: 0, type: 'assistant/message', data: assistant('lantern') }])
    const search = await store.mount({ queryWaitMs: 0 })
    const slice = holdSlice()
    // The query answers without waiting for the held slice, which keeps the first index in use.
    await search.search({ query: 'lantern' })
    await slice.entered
    replaced.set(store.path, -48)
    try {
      const reopened = search.search({ query: 'lantern' })
      slice.release()
      await expect(slice.outcome).resolves.toEqual({ idle: false, complete: false })
      await reopened
    } finally {
      replaced.delete(store.path)
    }
  })
})
