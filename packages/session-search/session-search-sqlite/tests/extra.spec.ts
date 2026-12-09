/** Paths the other specs do not reach: on-demand indexing, truncated slices and build restarts. @module */
import { describe, expect, it, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { assistant, jsonlStore, sessionStore, turns } from './fixtures.ts'

describe('source edge paths', () => {
  it('reports the Session named by a single-Session query as missing when the store does not hold it', async () => {
    const store = await sessionStore()
    store.session({ id: 'known' })
    store.events('known', [{ seq: 0, type: 'assistant/message', data: assistant('lantern') }])
    const search = await store.mount()
    await expect(search.searchSession({ sessionId: SessionId('absent'), query: 'lantern' }))
      .rejects.toMatchObject({ code: 'SESSION_SEARCH_SESSION_NOT_FOUND' })
  })

  it('indexes a fork whose parent Session is not indexed yet as owning its inherited events', async () => {
    const store = await sessionStore()
    store.session({ id: 'parent', createdAt: 2000 })
    store.events('parent', [{ seq: 0, type: 'assistant/message', data: assistant('parent lantern') }])
    store.session({ id: 'fork', createdAt: 1500, forkOf: { session: 'parent', baseSeq: 1 }, parent: 'parent' })
    store.events('fork', [{ seq: 1, type: 'assistant/message', data: assistant('fork lantern') }])
    // The build reaches the fork before its parent, so the inherited event is indexed as the fork's own.
    const search = await store.mount({ buildSessions: 1, queryWaitMs: 0 })
    await search.search({ query: 'lantern' })
    const fork = await search.searchSession({ sessionId: SessionId('fork'), query: 'lantern' })
    expect(fork.items.map(item => item.seq).sort()).toEqual([0, 1])
  })

  it('marks a JSONL read failure incomplete until a targeted read recovers it', async () => {
    const store = await jsonlStore()
    await store.store('a', turns(0, 'lantern'))
    const spy = vi.spyOn(store.ctx.sessionPersistence, 'open').mockRejectedValue(new Error('unreadable'))
    const warnings: string[] = []
    store.ctx.logger.exporter({ export: (message) => { warnings.push(JSON.stringify(message)) } })
    const search = await store.mount({ queryWaitMs: 10_000 })
    expect(await search.search({ query: 'lantern' })).toMatchObject({ items: [], complete: false })
    expect(warnings.join('\n')).toContain('session search skipped Session a')
    spy.mockRestore()
    expect((await search.searchSession({ sessionId: SessionId('a'), query: 'lantern' })).items).toHaveLength(1)
    expect((await search.search({ query: 'lantern' })).complete).toBe(true)
  })

  it('keeps a fork as its own history when its stored parent is unreadable', async () => {
    const store = await jsonlStore()
    await store.store('parent', turns(0, 'parent lantern'))
    await store.fork('fork', 'parent', 6, turns(7, 'fork lantern'))
    const open = store.ctx.sessionPersistence.open.bind(store.ctx.sessionPersistence)
    let parentReads = 0
    vi.spyOn(store.ctx.sessionPersistence, 'open').mockImplementation(async (id, access, options) => {
      if (id === 'parent' && access === 'read') {
        parentReads += 1
        throw new Error('unreadable parent')
      }
      return open(id, access, options)
    })
    const warnings: string[] = []
    store.ctx.logger.exporter({ export: (message) => { warnings.push(JSON.stringify(message)) } })
    const search = await store.mount({ queryWaitMs: 10_000 })
    expect((await search.search({ query: 'lantern' })).items.map(hit => hit.sessionId)).toEqual(['fork'])
    expect(parentReads).toBeGreaterThan(0)
    expect(warnings.join('\n')).toContain('skipped Session parent')
  })

  it('shares an indexed parent\'s history with a fork up to the fork point', async () => {
    const store = await jsonlStore()
    await store.store('parent', turns(0, 'parent lantern'))
    await store.fork('fork', 'parent', 6, turns(7, 'fork lantern'))
    await store.append('parent', turns(6, 'parent later lantern'))
    const search = await store.mount({ queryWaitMs: 10_000 })
    await search.search({ query: 'lantern' })
    // The fork sees the parent's reply before the fork point and its own, never the parent's later one.
    expect((await search.searchSession({ sessionId: SessionId('fork'), query: 'lantern' })).items.map(item => item.seq).sort((left, right) => (left as number) - (right as number))).toEqual([3, 10])
    expect((await search.search({ query: 'later' })).items.map(hit => hit.sessionId)).toEqual(['parent'])
  })

  it('leaves an already-read Session as it is and reads one the build has not reached', async () => {
    const store = await jsonlStore()
    await store.store('read', turns(0, 'lantern'))
    await store.store('unread', turns(0, 'beacon'))
    const search = await store.mount({ buildSessions: 1, queryWaitMs: 0 })
    await search.search({ query: 'nothing' })
    // One listed Session is read by the first slice; the other is still waiting.
    const first = await search.searchSession({ sessionId: SessionId('unread'), query: 'beacon' })
    expect(first.items.map(item => item.seq)).toEqual([3])
    const second = await search.searchSession({ sessionId: SessionId('read'), query: 'lantern' })
    expect(second.items.map(item => item.seq)).toEqual([3])
  })

  it('logs a failed background build that a query started', async () => {
    const store = await jsonlStore()
    await store.store('a', turns(0, 'lantern'))
    const warnings: string[] = []
    store.ctx.logger.exporter({ export: (message) => { warnings.push(JSON.stringify(message)) } })
    const search = await store.mount({ queryWaitMs: 10_000, refreshIntervalMs: 0 })
    await search.search({ query: 'lantern' })
    // A listing that runs behind a later query reports its own failure instead of failing that query.
    vi.spyOn(store.ctx.sessionPersistence, 'list').mockRejectedValue(new Error('listing failed'))
    await search.search({ query: 'lantern' })
    await vi.waitFor(() => { expect(warnings.join('\n')).toContain('could not list stored Sessions') })
  })

  it('shares a parent\'s paths with a fork read from persistence', async () => {
    const store = await jsonlStore()
    await store.store('parent', turns(0, 'parent lantern'))
    await store.fork('fork', 'parent', 6, turns(7, 'fork lantern'))
    const search = await store.mount({ queryWaitMs: 10_000 })
    await search.search({ query: 'lantern' })
    // The fork inherits the parent's reply and adds its own; the parent keeps both of its own.
    const fork = await search.searchSession({ sessionId: SessionId('fork'), query: 'lantern' })
    expect(fork.items.map(item => item.seq).sort((left, right) => (left as number) - (right as number))).toEqual([3, 10])
    expect((await search.search({ query: 'lantern' })).items.map(hit => hit.sessionId).sort()).toEqual(['fork', 'parent'])
  })

  it('reports a single-Session query as missing when persistence does not hold the Session', async () => {
    const store = await jsonlStore()
    await store.store('known', turns(0, 'lantern'))
    const search = await store.mount({ queryWaitMs: 10_000, buildSessions: 1 })
    await search.search({ query: 'lantern' })
    // The index still has the Session before the next listing, but a targeted stat is authoritative.
    vi.spyOn(store.ctx.sessionPersistence, 'stat').mockResolvedValue(undefined)
    await expect(search.searchSession({ sessionId: SessionId('known'), query: 'lantern' }))
      .rejects.toMatchObject({ code: 'SESSION_SEARCH_SESSION_NOT_FOUND' })
  })

  it('settles a build slice that is waiting when the provider closes', async () => {
    const store = await jsonlStore()
    await store.store('a', turns(0, 'lantern'))
    const gate = Promise.withResolvers<undefined>()
    const open = store.ctx.sessionPersistence.open.bind(store.ctx.sessionPersistence)
    vi.spyOn(store.ctx.sessionPersistence, 'open').mockImplementation(async (id, access, options) => {
      await gate.promise
      return open(id, access, options)
    })
    const search = await store.mount({ warmup: true, queryWaitMs: 0 })
    gate.resolve(undefined)
    await search.close()
  })
})
