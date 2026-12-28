/** Reopening the index when the mounted persistence service is replaced. @module */
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { PersistenceSource } from '../src/source-persistence.ts'
import { holdEnsure, holdSlice, ids, jsonlStore, turns } from './fixtures.ts'

/** Index directories whose creation waits until the gate opens, so a spec can act while an index opens. */
const held = new Map<string, { readonly entered: PromiseWithResolvers<undefined>; readonly gate: Promise<undefined> }>()

vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof import('node:fs/promises')>()
  const mkdir = (async (path: string, ...rest: unknown[]) => {
    const blocked = held.get(path)
    if (blocked !== undefined) {
      held.delete(path)
      blocked.entered.resolve(undefined)
      await blocked.gate
    }
    return (fs.mkdir as (...args: unknown[]) => Promise<string | undefined>)(path, ...rest)
  }) as typeof fs.mkdir
  return { ...fs, default: { ...fs, mkdir }, mkdir }
})

/**
 * Hold the next creation of the index directory \`root\`.
 * @returns \`entered\` once an index opens there, and \`release\` to let it continue.
 */
function holdOpen(root: string): { entered: Promise<undefined>; release: () => void } {
  const entered = Promise.withResolvers<undefined>()
  const gate = Promise.withResolvers<undefined>()
  held.set(root, { entered, gate: gate.promise })
  return { entered: entered.promise, release: () => { gate.resolve(undefined) } }
}

/** A store with two Sessions whose replies a two-character query finds in separate scan windows. */
async function twoReplies() {
  const s = await jsonlStore()
  await s.store('a', turns(0, 'ox one').map(event => ({ ...event, time: 10 })), { createdAt: 1000 })
  await s.store('b', turns(0, 'ox two').map(event => ({ ...event, time: 20 })), { createdAt: 2000 })
  return s
}

describe('persistence replacement', () => {
  it('does not publish an index when the persistence service changes while the index opens', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'needle'))
    const search = await s.mount()
    const opening = holdOpen(s.root)
    const indexing = search.search({ query: 'needle' })
    await opening.entered
    await s.rebind()
    opening.release()
    await expect(indexing).rejects.toMatchObject({ code: 'SESSION_SEARCH_INDEX_FAILED' })
    expect(await ids(search, { query: 'needle' })).toEqual(['a'])
  })

  it('closes and reopens the index when the persistence service is replaced', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'lantern'))
    const search = await s.mount()
    expect(await ids(search, { query: 'lantern' })).toEqual(['a'])
    await s.rebind()
    await s.store('b', turns(0, 'lantern again'), { createdAt: 2000 })
    expect((await ids(search, { query: 'lantern' })).sort()).toEqual(['a', 'b'])
  })

  it('retries releasing a replaced index before opening its successor', async () => {
    const s = await jsonlStore()
    const search = await s.mount()
    await ids(search, { query: 'needle' })
    await s.rebind()
    vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementationOnce((sql) => {
      expect(sql).toContain('DELETE FROM writers WHERE instance = ?')
      throw new Error('database is locked')
    })
    await expect(search.search({ query: 'needle' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INDEX_FAILED' })
    expect(await ids(search, { query: 'needle' })).toEqual([])
  })

  it('reopens the index once when concurrent queries find the persistence service replaced', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'lantern'))
    const search = await s.mount()
    expect(await ids(search, { query: 'lantern' })).toEqual(['a'])
    // Both queries wait for the same slice, then find the service replaced together.
    const slice = holdSlice()
    const queries = [ids(search, { query: 'lantern' }), ids(search, { query: 'lantern' })]
    await slice.entered
    await s.rebind()
    const opens = vi.spyOn(PersistenceSource.prototype, 'attach')
    slice.release()
    expect(await Promise.all(queries)).toEqual([['a'], ['a']])
    expect(opens).toHaveBeenCalledTimes(1)
    opens.mockRestore()
  })

  it('fails queries whose reopen finds no persistence service', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'lantern'))
    const search = await s.mount()
    expect(await ids(search, { query: 'lantern' })).toEqual(['a'])
    const slice = holdSlice()
    const queries = [search.search({ query: 'lantern' }), search.search({ query: 'lantern' })]
    await slice.entered
    await s.rebind(false)
    slice.release()
    for (const query of queries) await expect(query).rejects.toMatchObject({ code: 'SESSION_SEARCH_SOURCE_UNAVAILABLE' })
    expect(search.capabilities().enabled).toBe(false)
  })

  it('closes after waiting for a reopen that concurrent queries started', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'lantern'))
    const search = await s.mount()
    expect(await ids(search, { query: 'lantern' })).toEqual(['a'])
    // The queries' slice ends on the replaced index, and the queries then reopen it outside any indexing.
    const slice = holdSlice()
    const queries = [search.search({ query: 'lantern' }), search.search({ query: 'lantern' })]
    await slice.entered
    await s.rebind()
    const opening = holdOpen(s.root)
    slice.release()
    await opening.entered
    let closed = false
    const closing = search.close().then(() => { closed = true })
    await new Promise<void>((resolve) => { setImmediate(resolve) })
    expect(closed).toBe(false)
    opening.release()
    await closing
    for (const query of queries) await expect(query).rejects.toMatchObject({ code: 'SESSION_SEARCH_CLOSED' })
  })

  it('fails a stream on the index that a reopen replaced with SESSION_SEARCH_INDEX_FAILED', async () => {
    const s = await twoReplies()
    const search = await s.mount({ candidateWindow: 1 })
    const frames = search.stream({ query: 'ox' })[Symbol.asyncIterator]()
    expect(await frames.next()).toMatchObject({ value: { type: 'matches', items: [{ sessionId: 'b' }] } })
    await s.rebind()
    // Another query reopens the index while the stream still reads the one it started on.
    expect((await ids(search, { query: 'ox' })).sort()).toEqual(['a', 'b'])
    // The file the stream read is now the reopened index.
    await expect(frames.next()).rejects.toMatchObject({ code: 'SESSION_SEARCH_INDEX_FAILED' })
  })

  it('fails a stream on a replaced index with SESSION_SEARCH_CLOSED once the provider closes', async () => {
    const s = await twoReplies()
    const search = await s.mount({ candidateWindow: 1 })
    const frames = search.stream({ query: 'ox' })[Symbol.asyncIterator]()
    await frames.next()
    await s.rebind()
    await ids(search, { query: 'ox' })
    await search.close()
    await expect(frames.next()).rejects.toMatchObject({ code: 'SESSION_SEARCH_CLOSED' })
  })

  it('reopens only after a single-Session query on the replaced index finished indexing, then fails that query', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'lantern'))
    const search = await s.mount()
    expect(await ids(search, { query: 'lantern' })).toEqual(['a'])
    const ensure = holdEnsure()
    const within = search.searchSession({ sessionId: SessionId('a'), query: 'lantern' })
    await ensure.entered
    await s.rebind()
    const opens = vi.spyOn(PersistenceSource.prototype, 'attach')
    const reopened = ids(search, { query: 'lantern' })
    await new Promise<void>((resolve) => { setImmediate(resolve) })
    // The reopen waits for the single-Session indexing that still writes the replaced index.
    expect(opens).not.toHaveBeenCalled()
    ensure.release()
    await expect(within).rejects.toMatchObject({ code: 'SESSION_SEARCH_INDEX_FAILED' })
    expect(await reopened).toEqual(['a'])
    opens.mockRestore()
  })

  it('stops an update on the index that a reopen replaced before the reopen rebuilds it', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'lantern'))
    const search = await s.mount({ queryWaitMs: 0 })
    const slice = holdSlice()
    // The query answers without waiting for the held slice, which keeps the first index in use.
    await search.search({ query: 'lantern' })
    await slice.entered
    await s.rebind()
    const reopened = search.search({ query: 'lantern' })
    slice.release()
    await expect(slice.outcome).resolves.toMatchObject({ idle: false, complete: false })
    await reopened
  })
})
