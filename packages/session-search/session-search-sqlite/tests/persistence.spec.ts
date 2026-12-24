/** Indexing Sessions read through `ctx.sessionPersistence` (JSONL) and live Session events. @module */
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import type SqliteSessionSearch from '../src/index.ts'
import { PersistenceSource } from '../src/source-persistence.ts'
import { IndexWriter } from '../src/writer.ts'
import { event, header, ids, jsonlStore, turn, turns } from './fixtures.ts'

describe('persistence source', () => {
  it('indexes stored Sessions and shares a fork parent\'s history up to the fork point', async () => {
    const s = await jsonlStore()
    await s.store('parent', turns(0, 'shared harbor', 'parent tide'), { cwd: '/w/p' })
    await s.fork('child', 'parent', 6, turns(7, 'child lagoon'))
    await s.append('parent', turns(12, 'later reef'))
    const search = await s.mount()
    expect((await ids(search, { query: 'harbor' })).sort()).toEqual(['child', 'parent'])
    expect(await ids(search, { query: 'tide' })).toEqual(['parent'])
    expect(await ids(search, { query: 'lagoon' })).toEqual(['child'])
    expect(await ids(search, { query: 'reef' })).toEqual(['parent'])
    const within = await search.searchSession({ sessionId: SessionId('child'), query: 'har' })
    expect(within.items.map(item => item.seq)).toEqual([3])
    expect(search.capabilities().enabled).toBe(true)
  })

  it('indexes a fork as its own history when its parent is not indexed first', async () => {
    const s = await jsonlStore()
    await s.store('gone', turns(0, 'orphan prefix'))
    await s.fork('orphan', 'gone', 6, [])
    const search = await s.mount()
    // The fork is read first while live: its parent has no stored progress yet.
    s.emit(s.live('orphan'), event(7, 'turn/start', { turn: 2 }))
    expect((await ids(search, { query: 'orphan prefix' })).sort()).toEqual(['gone', 'orphan'])
    expect((await search.searchSession({ sessionId: SessionId('orphan'), query: 'prefix' })).items.map(item => item.seq)).toEqual([3])
  })

  it('indexes live events as they are appended and reads gaps from persistence', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'stored anchor'))
    const search = await s.mount()
    expect(await ids(search, { query: 'anchor' })).toEqual(['a'])
    const session = s.live('a')
    const second = turns(6, 'live comet')
    s.emit(session, ...second)
    expect(await ids(search, { query: 'comet' })).toEqual(['a'])
    // Turn 3 reaches persistence but not this listener; turn 4 arrives live.
    await s.append('a', [...second, ...turns(12, 'missed nebula')])
    s.emit(session, ...turns(18, 'after gap'))
    expect(await ids(search, { query: 'nebula' })).toEqual(['a'])
    expect(await ids(search, { query: 'after gap' })).toEqual(['a'])
    // A gap persistence has not written yet waits for a later query.
    s.emit(session, ...turns(30, 'far ahead'))
    expect(await ids(search, { query: 'far ahead' })).toEqual([])
    await s.append('a', [...turns(18, 'after gap'), ...turns(24, 'filler')])
    expect(await ids(search, { query: 'far ahead' })).toEqual(['a'])
  })

  it('reads a new live Session from persistence, and ignores Sessions persistence does not store', async () => {
    const s = await jsonlStore()
    const search = await s.mount()
    expect(await ids(search, { query: 'nothing' })).toEqual([])
    await s.store('fresh', turns(0, 'fresh start'))
    s.emit(s.live('fresh'), ...turns(6, 'fresh follow'))
    expect(await ids(search, { query: 'fresh' })).toEqual(['fresh'])
    expect((await search.searchSession({ sessionId: SessionId('fresh'), query: 'fresh' })).items).toHaveLength(2)
    s.ctx.emit('session/disposed', s.live('fresh'))
    expect(await ids(search, { query: 'fresh' })).toEqual(['fresh'])
    const ghost = s.live('ghost')
    s.emit(ghost, ...turns(0, 'phantom'))
    expect(await ids(search, { query: 'phantom' })).toEqual([])
    s.emit(ghost, ...turns(6, 'phantom again'))
    expect(await ids(search, { query: 'phantom' })).toEqual([])
  })

  it('reconciles a disposed live Session by point stat without a full listing and drops events persistence never wrote', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'kept'))
    const search = await s.mount()
    expect(await ids(search, { query: 'kept' })).toEqual(['a'])
    const listings = vi.spyOn(s.ctx.sessionPersistence, 'list')
    const session = s.live('a')
    s.emit(session, ...turns(6, 'unwritten'), event(12, 'session/title', { title: 'lost name', messageSeqs: [], source: { kind: 'user' } }))
    expect(await ids(search, { query: 'unwritten' })).toEqual(['a'])
    expect((await search.search({ query: 'unwritten' })).items[0]?.title).toBe('lost name')
    s.ctx.emit('session/disposed', session)
    s.ctx.emit('session/disposed', s.live('never-seen'))
    await ids(search, { query: 'flush the disposal' })
    await vi.waitFor(async () => { expect(await ids(search, { query: 'unwritten' })).toEqual([]) })
    expect(listings).not.toHaveBeenCalled()
    const kept = (await search.search({ query: 'kept' })).items
    expect(kept.map(item => [item.sessionId, item.title])).toEqual([['a', undefined]])
    await (search as SqliteSessionSearch).close()
    s.ctx.emit('session/created', s.live('after-close', 6))
    s.ctx.emit('session-persistence/flush', [SessionId('after-close')])
    s.emit(session, ...turns(19, 'after close'))
  })

  it('drops a disposed Session\'s buffered events and reads the Session from persistence instead', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'stored words'))
    const search = await s.mount()
    expect(await ids(search, { query: 'stored' })).toEqual(['a'])
    const session = s.live('a')
    // Persistence writes the first live turn; the second never reaches it.
    s.emit(session, ...turns(6, 'persisted later'), ...turns(12, 'never persisted'))
    await s.append('a', turns(6, 'persisted later'))
    s.ctx.emit('session/disposed', session)
    // A Session persistence never stored has nothing to read back.
    const ghost = s.live('ghost')
    s.emit(ghost, ...turns(0, 'phantom'))
    s.ctx.emit('session/disposed', ghost)
    expect(await search.search({ query: 'persisted later' })).toMatchObject({ items: [{ sessionId: 'a' }], complete: true })
    expect(await ids(search, { query: 'never persisted' })).toEqual([])
    expect(await ids(search, { query: 'phantom' })).toEqual([])
  })

  it('does not buffer live events whose fields the index leaves out', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'stored words'))
    const search = await s.mount()
    expect(await ids(search, { query: 'stored' })).toEqual(['a'])
    // Unindexed tool results beyond what one buffer holds would leave the reply after them waiting for persistence.
    const results = Array.from({ length: 10_001 }, (_, index) =>
      event(6 + index, 'tool/result', { message: { role: 'tool', content: [{ type: 'text', text: 'output' }] } }))
    s.emit(s.live('a'), ...results, ...turn(10_007, 'ask', 'beacon after results'))
    expect(await ids(search, { query: 'beacon' })).toEqual(['a'])
  })

  it('keeps live events another running instance indexed ahead of its stored log until that instance stops', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'stored words'))
    const writer = await s.mount()
    s.emit(s.live('a'), ...turns(6, 'replaced lantern', 'unpersisted beacon'))
    expect(await ids(writer, { query: 'beacon' })).toEqual(['a'])
    // The persisted turn replaces the first live reply but does not yet cover the second.
    await s.append('a', turns(6, 'durable star'))
    const other = await s.peer()
    expect(await ids(other, { query: 'stored' })).toEqual(['a'])
    expect(await ids(other, { query: 'beacon' })).toEqual(['a'])
    expect(await ids(other, { query: 'star' })).toEqual(['a'])
    expect(await ids(other, { query: 'lantern' })).toEqual([])
    const peer = s.contexts.at(-1) as Context
    const open = vi.spyOn(peer.sessionPersistence, 'open')
    expect((await other.searchSession({ sessionId: SessionId('a'), query: 'star' })).items).toHaveLength(1)
    expect(open).not.toHaveBeenCalled()
    const stat = vi.spyOn(s.ctx.sessionPersistence, 'stat')
    s.emit(s.live('a'), ...turns(18, 'live continuation'))
    expect(await ids(writer, { query: 'continuation' })).toEqual(['a'])
    expect(stat).not.toHaveBeenCalled()
    // The writer's process exited without persisting them.
    const index = new DatabaseSync(join(s.root, 'index.sqlite'))
    index.prepare('UPDATE writers SET pid = ?').run(2 ** 31 - 1)
    index.close()
    const after = await s.peer()
    expect(await ids(after, { query: 'beacon' })).toEqual([])
    expect(await ids(after, { query: 'stored' })).toEqual(['a'])
  })

  it('stops reading and listing when closed during an update', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'alpha'))
    await s.store('b', turns(0, 'bravo'))
    const gate = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    const stat = s.ctx.sessionPersistence.stat.bind(s.ctx.sessionPersistence)
    vi.spyOn(s.ctx.sessionPersistence, 'stat').mockImplementation(async (id, options) => {
      entered.resolve(undefined)
      await gate.promise
      return stat(id, options)
    })
    const flushing = await s.mount({ indexPath: join(s.root, 'flush.sqlite') }, s.ctx.isolate('sessionSearch')) as SqliteSessionSearch
    s.emit(s.live('a'), ...turns(6, 'x'))
    s.emit(s.live('b'), ...turns(6, 'y'))
    const pending = flushing.search({ query: 'alpha' })
    await entered.promise
    const closing = flushing.close()
    gate.resolve(undefined)
    await closing
    await expect(pending).rejects.toMatchObject({ code: 'SESSION_SEARCH_CLOSED' })

    const listGate = Promise.withResolvers<undefined>()
    const listEntered = Promise.withResolvers<undefined>()
    const open = s.ctx.sessionPersistence.open.bind(s.ctx.sessionPersistence)
    vi.spyOn(s.ctx.sessionPersistence, 'open').mockImplementation(async (id, access, options) => {
      listEntered.resolve(undefined)
      await listGate.promise
      if (id === 'a') throw new Error('unreadable while closing')
      return open(id, access, options)
    })
    const listing = await s.mount({ indexPath: join(s.root, 'list.sqlite') }, s.ctx.isolate('sessionSearch')) as SqliteSessionSearch
    const listed = listing.search({ query: 'alpha' })
    await listEntered.promise
    const closingList = listing.close()
    listGate.resolve(undefined)
    await closingList
    await expect(listed).rejects.toMatchObject({ code: 'SESSION_SEARCH_CLOSED' })

    const readGate = Promise.withResolvers<undefined>()
    const readEntered = Promise.withResolvers<undefined>()
    vi.spyOn(s.ctx.sessionPersistence, 'open').mockImplementation(async (id, access, options) => {
      readEntered.resolve(undefined)
      await readGate.promise
      return open(id, access, options)
    })
    const reading = await s.mount({ indexPath: join(s.root, 'read.sqlite') }, s.ctx.isolate('sessionSearch')) as SqliteSessionSearch
    const read = reading.search({ query: 'alpha' })
    await readEntered.promise
    const closingRead = reading.close()
    readGate.resolve(undefined)
    await closingRead
    await expect(read).rejects.toMatchObject({ code: 'SESSION_SEARCH_CLOSED' })
  })

  it('reads a Session whose live buffer overflowed from persistence', async () => {
    const s = await jsonlStore()
    await s.store('busy', turns(0, 'first'))
    const search = await s.mount()
    await ids(search, { query: 'warm' })
    // Each turn buffers its prompt and reply, so 5001 turns exceed the 10000-event live buffer.
    const answers = Array.from({ length: 5001 }, (_, index) => index === 5000 ? 'final marker' : `line ${index}`)
    const many = turns(6, ...answers)
    s.emit(s.live('busy'), ...many)
    expect(await ids(search, { query: 'final marker' })).toEqual([])
    await s.append('busy', many)
    s.emit(s.live('busy'), ...turns(6 + many.length, 'next'))
    expect(await ids(search, { query: 'final marker' })).toEqual(['busy'])
  })

  it('shares an indexed parent\'s paths with a fork and keeps a later parent event out of it', async () => {
    const s = await jsonlStore()
    // The parent is newer, so the newest-first build reaches it before the fork it seeded.
    await s.store('parent', turns(0, 'parent lantern'), { createdAt: 3000 })
    await s.fork('fork', 'parent', 6, turns(7, 'fork lantern'))
    await s.append('parent', turns(6, 'parent later'))
    const search = await s.mount({ queryWaitMs: 10_000 })
    const fork = await search.searchSession({ sessionId: SessionId('fork'), query: 'lantern' })
    expect(fork.items.map(item => item.seq).sort((left, right) => (left as number) - (right as number))).toEqual([3, 10])
    expect(await ids(search, { query: 'later' })).toEqual(['parent'])
  })

  it('lists again after the refresh interval, reports unreadable Sessions as incomplete, and forgets absent ones', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'alpha'))
    const warnings: string[] = []
    s.ctx.logger.exporter({ export: (message) => { warnings.push(JSON.stringify(message)) } })
    const search = await s.mount({ refreshIntervalMs: 0 })
    expect(await ids(search, { query: 'alpha' })).toEqual(['a'])
    await s.store('b', turns(0, 'bravo'))
    await ids(search, { query: 'trigger a listing' })
    await vi.waitFor(async () => { expect(await ids(search, { query: 'bravo' })).toEqual(['b']) })

    const open = s.ctx.sessionPersistence.open.bind(s.ctx.sessionPersistence)
    const spy = vi.spyOn(s.ctx.sessionPersistence, 'open').mockImplementation(async (id, access, options) => {
      if (id === 'c') throw new Error('corrupt log')
      return open(id, access, options)
    })
    await s.store('c', turns(0, 'charlie'))
    await ids(search, { query: 'trigger a listing' })
    await vi.waitFor(() => { expect(warnings.join('\n')).toContain('session search skipped Session c') })
    warnings.length = 0
    // Repeated attempts on the same revision do not repeat its warning.
    const listings = vi.spyOn(s.ctx.sessionPersistence, 'list')
    await vi.waitFor(async () => {
      await search.search({ query: 'trigger a listing' })
      expect(listings.mock.calls.length).toBeGreaterThanOrEqual(2)
    })
    expect((await search.search({ query: 'alpha' })).complete).toBe(false)
    listings.mockRestore()
    await (search as SqliteSessionSearch).close()
    expect(warnings.join('\n')).not.toContain('session search skipped')
    spy.mockRestore()

    // A different Session root on the same index: Sessions it does not list are forgotten.
    const moved = new Context()
    s.contexts.push(moved)
    await moved.plugin(JsonlPersistence, { root: join(s.root, 'other'), compression: 'none' })
    const writer = await moved.sessionPersistence.create(header('z'))
    await writer.append(turns(0, 'zulu alpha'))
    await writer.close()
    const elsewhere = await s.mount({}, moved)
    expect(await ids(elsewhere, { query: 'alpha' })).toEqual(['z'])
  })

  it('skips a live Session whose stored log cannot be read instead of failing cross-Session queries', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'alpha'))
    await s.store('broken', turns(0, 'stored bravo'))
    const warnings: string[] = []
    s.ctx.logger.exporter({ export: (message) => { warnings.push(JSON.stringify(message)) } })
    const search = await s.mount()
    expect(await ids(search, { query: 'alpha' })).toEqual(['a'])
    const open = s.ctx.sessionPersistence.open.bind(s.ctx.sessionPersistence)
    const reads = vi.spyOn(s.ctx.sessionPersistence, 'open').mockImplementation(async (id, access, options) => {
      if (id === 'broken' && access === 'read') throw new Error('stored relationships are invalid')
      return open(id, access, options)
    })
    // The store changes behind the index, so the live flush must read the whole log again.
    await s.append('broken', turns(6, 'stored charlie'))
    s.emit(s.live('broken'), ...turns(12, 'live delta'))
    const first = await search.search({ query: 'alpha' })
    expect(first.items.map(hit => hit.sessionId)).toEqual(['a'])
    expect(first.complete).toBe(false)
    expect(warnings.join('\n')).toContain('session search skipped Session broken')
    // The same revision is not read again.
    const failedReads = () => reads.mock.calls.filter(([id, access]) => id === 'broken' && access === 'read').length
    const attempts = failedReads()
    s.emit(s.live('broken'), ...turns(18, 'live echo'))
    expect((await search.search({ query: 'alpha' })).complete).toBe(false)
    expect(failedReads()).toBe(attempts)
  })

  it('resumes the background build after a single-Session query takes over a pending warmup slice', async () => {
    const s = await jsonlStore()
    const all = Array.from({ length: 6 }, (_, index) => `s${index}`)
    for (const id of all) await s.store(id, turns(0, `${id} harbor`))
    // Each read takes 50 ms, so warmup rests at least a second after each slice while queries resume without a pause.
    const persistence = s.ctx.sessionPersistence
    const open = persistence.open.bind(persistence)
    vi.spyOn(persistence, 'open').mockImplementation(async (id, access, options) => {
      await setTimeout(50)
      return open(id, access, options)
    })
    const indexed = (): number => {
      const index = new DatabaseSync(join(s.root, 'index.sqlite'), { readOnly: true })
      try {
        return index.prepare('SELECT count(*) AS n FROM sessions').get()?.n as number
      } finally {
        index.close()
      }
    }
    const search = await s.mount({
      warmup: true, warmupDelayMs: 0, warmupCooldownMultiplier: 20, maxWarmupPauseMs: 60_000, backgroundPauseMs: 0,
      buildSessions: 1, activeSearchRefreshMs: 0,
    })
    await vi.waitFor(() => { expect(indexed()).toBe(1) })
    await setTimeout(20)
    expect((await search.searchSession({ sessionId: SessionId('s0'), query: 'harbor' })).items).toHaveLength(1)
    await vi.waitFor(() => { expect(indexed()).toBe(all.length) }, { timeout: 2_000 })
  })

  it('reports search unavailable without a persistence service and logs failed background listings', async () => {
    const s = await jsonlStore()
    const bare = new Context()
    s.contexts.push(bare)
    const search = await s.mount({ warmup: true }, bare)
    expect(search.capabilities().enabled).toBe(false)
    await expect(search.search({ query: 'x' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_SOURCE_UNAVAILABLE' })

    await s.store('a', turns(0, 'alpha'))
    const warnings: string[] = []
    s.ctx.logger.exporter({ export: (message) => { warnings.push(JSON.stringify(message)) } })
    const listed = await s.mount({ refreshIntervalMs: 0, warmup: true, warmupDelayMs: 0 })
    expect(await ids(listed, { query: 'alpha' })).toEqual(['a'])
    vi.spyOn(s.ctx.sessionPersistence, 'list').mockRejectedValue(new Error('listing failed'))
    expect(await ids(listed, { query: 'alpha' })).toEqual(['a'])
    await vi.waitFor(() => { expect(warnings.join('\n')).toContain('could not list stored Sessions') })
  })

  it('reads the events a live buffer dropped when it overflowed on its last event', async () => {
    const s = await jsonlStore()
    await s.store('busy', turns(0, 'first'))
    const search = await s.mount()
    await ids(search, { query: 'warm' })
    // 5000 turns buffer 10000 searchable events; the prompt after them overflows the buffer, and nothing follows it.
    const many = [...turns(6, ...Array.from({ length: 5000 }, (_, index) => index === 0 ? 'overflow marker' : `line ${index}`)), ...turn(30_006, 'last prompt', 'unsent').slice(0, 3)]
    s.emit(s.live('busy'), ...many)
    const within = () => search.searchSession({ sessionId: SessionId('busy'), query: 'overflow marker' })
    // Persistence has not written the dropped events yet, so the Session is not searchable whole.
    expect(await within()).toMatchObject({ items: [], complete: false })
    await s.append('busy', many)
    expect(await within()).toMatchObject({ items: [{ seq: 9 }], complete: true })
    expect(await ids(search, { query: 'last prompt' })).toEqual(['busy'])
  })

  it('drops live events an earlier process indexed but never persisted when the Session resumes', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'kept'))
    const earlier = await s.mount({}, s.ctx.isolate('sessionSearch')) as SqliteSessionSearch
    expect(await ids(earlier, { query: 'kept' })).toEqual(['a'])
    s.emit(s.live('a'), ...turns(6, 'unpersisted ghost'))
    expect(await ids(earlier, { query: 'ghost' })).toEqual(['a'])
    await earlier.close()
    // The next process resumes the Session at the first sequence persistence did not write.
    const later = await s.mount({}, s.ctx.isolate('sessionSearch'))
    s.emit(s.live('a'), ...turns(6, 'resumed reply'))
    expect(await ids(later, { query: 'resumed' })).toEqual(['a'])
    expect(await ids(later, { query: 'ghost' })).toEqual([])
    expect(await ids(later, { query: 'kept' })).toEqual(['a'])
  })

  it('keeps live events indexed when the build reaches a Session that went live after it was listed', async () => {
    const s = await jsonlStore()
    await s.store('b', turns(0, 'bravo'), { createdAt: 2000 })
    await s.store('a', turns(0, 'alpha'), { createdAt: 1000 })
    const gate = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    const open = s.ctx.sessionPersistence.open.bind(s.ctx.sessionPersistence)
    vi.spyOn(s.ctx.sessionPersistence, 'open').mockImplementation(async (id, access, options) => {
      if (id === 'b') {
        entered.resolve(undefined)
        await gate.promise
      }
      return open(id, access, options)
    })
    const search = await s.mount({ buildSessions: 2 })
    // One slice reads the newest Session and then `a`, which went live while that read waited, so the slice
    // leaves `a` to its live flush instead of reading its stored history.
    const first = search.search({ query: 'alpha' })
    await entered.promise
    s.emit(s.live('a'), ...turns(6, 'live words'))
    gate.resolve(undefined)
    await first
    await vi.waitFor(async () => { expect((await search.search({ query: 'alpha' })).complete).toBe(true) })
    expect(await ids(search, { query: 'live words' })).toEqual(['a'])
  })

  it('fails a single-Session query that closing interrupted with SESSION_SEARCH_CLOSED', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'alpha'))
    const search = await s.mount() as SqliteSessionSearch
    expect(await ids(search, { query: 'alpha' })).toEqual(['a'])
    const gate = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    vi.spyOn(s.ctx.sessionPersistence, 'stat').mockImplementation(async () => {
      entered.resolve(undefined)
      await gate.promise
      return undefined
    })
    const within = search.searchSession({ sessionId: SessionId('unlisted'), query: 'alpha' })
    await entered.promise
    const closing = search.close()
    gate.resolve(undefined)
    await closing
    await expect(within).rejects.toMatchObject({ code: 'SESSION_SEARCH_CLOSED' })
  })

  it('indexes a fork\'s inherited events itself when its parent\'s index ends before the fork point', async () => {
    const s = await jsonlStore()
    await s.store('parent', turns(0, 'early lantern'))
    const search = await s.mount()
    expect(await ids(search, { query: 'lantern' })).toEqual(['parent'])
    // Another process appends to the parent and forks it before the next listing.
    await s.append('parent', turns(6, 'late lantern'))
    await s.fork('fork', 'parent', 12, turns(13, 'fork lantern'))
    const within = await search.searchSession({ sessionId: SessionId('fork'), query: 'lantern' })
    expect(within.items.map(item => item.seq).sort((left, right) => (left as number) - (right as number))).toEqual([3, 9, 16])
    expect(within.complete).toBe(true)
  })

  it('keeps a fork\'s inherited history and title when the store stops listing its parent', async () => {
    const s = await jsonlStore()
    await s.store('parent', [...turns(0, 'parent lantern'), event(6, 'session/title', { title: 'harbor plan', messageSeqs: [], source: { kind: 'user' } })])
    const search = await s.mount({ refreshIntervalMs: 0 })
    expect(await ids(search, { query: 'lantern' })).toEqual(['parent'])
    // The fork is read after its parent, so it shares the parent's history.
    await s.fork('fork', 'parent', 7, turns(8, 'fork lantern'))
    expect((await search.searchSession({ sessionId: SessionId('fork'), query: 'lantern' })).items).toHaveLength(2)
    const list = s.ctx.sessionPersistence.list.bind(s.ctx.sessionPersistence)
    vi.spyOn(s.ctx.sessionPersistence, 'list')
      .mockImplementation(async options => (await list(options)).filter(snapshot => snapshot.header.id !== 'parent'))
    await vi.waitFor(async () => { expect(await ids(search, { query: 'lantern' })).toEqual(['fork']) })
    const within = await search.searchSession({ sessionId: SessionId('fork'), query: 'lantern' })
    expect(within.items.map(item => item.seq).sort((left, right) => (left as number) - (right as number))).toEqual([3, 11])
    expect(await ids(search, { query: 'harbor', fields: ['title'] })).toEqual(['fork'])
  })

  it('keeps each event once in a fork of a fork as the store stops listing its ancestors', async () => {
    const s = await jsonlStore()
    await s.store('parent', turns(0, 'parent lantern'))
    const search = await s.mount({ refreshIntervalMs: 0 })
    expect(await ids(search, { query: 'lantern' })).toEqual(['parent'])
    await s.fork('child', 'parent', 6, turns(7, 'child lantern'))
    await search.searchSession({ sessionId: SessionId('child'), query: 'lantern' })
    await s.fork('grandchild', 'child', 13, turns(14, 'grandchild lantern'))
    await search.searchSession({ sessionId: SessionId('grandchild'), query: 'lantern' })
    const seqs = async (sessionId: string): Promise<unknown[]> => (await search.searchSession({ sessionId: SessionId(sessionId), query: 'lantern' }))
      .items.map(item => item.seq).sort((left, right) => (left as number) - (right as number))
    const list = s.ctx.sessionPersistence.list.bind(s.ctx.sessionPersistence)
    const unlisted = new Set(['parent'])
    vi.spyOn(s.ctx.sessionPersistence, 'list')
      .mockImplementation(async options => (await list(options)).filter(snapshot => !unlisted.has(snapshot.header.id)))
    await vi.waitFor(async () => { expect((await ids(search, { query: 'lantern' })).sort()).toEqual(['child', 'grandchild']) })
    expect(await seqs('child')).toEqual([3, 10])
    expect(await seqs('grandchild')).toEqual([3, 10, 17])
    unlisted.add('child')
    await vi.waitFor(async () => { expect(await ids(search, { query: 'lantern' })).toEqual(['grandchild']) })
    expect(await seqs('grandchild')).toEqual([3, 10, 17])
  })

  it('reads a Session appended while no provider ran when a single-Session query names it before the build', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'stored anchor'))
    const earlier = await s.mount({}, s.ctx.isolate('sessionSearch')) as SqliteSessionSearch
    expect(await ids(earlier, { query: 'anchor' })).toEqual(['a'])
    await earlier.close()
    await s.append('a', turns(6, 'appended beacon'))
    // A newer Session fills the first build slice, so the build has not read `a` again when the query runs.
    await s.store('b', turns(0, 'newer'), { createdAt: 2000 })
    const later = await s.mount({ buildSessions: 1 }, s.ctx.isolate('sessionSearch'))
    expect(await later.searchSession({ sessionId: SessionId('a'), query: 'beacon' })).toMatchObject({ items: [{ seq: 9 }], complete: true })
  })

  it('fails queries with SESSION_SEARCH_SOURCE_UNAVAILABLE when the store cannot be read and SESSION_SEARCH_INDEX_FAILED when the index cannot be written', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'alpha'))
    const listFailure = new Error('listing failed')
    vi.spyOn(s.ctx.sessionPersistence, 'list').mockRejectedValueOnce(listFailure)
    const search = await s.mount()
    await expect(search.search({ query: 'alpha' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_SOURCE_UNAVAILABLE', cause: listFailure })
    expect(await ids(search, { query: 'alpha' })).toEqual(['a'])

    await s.store('b', turns(0, 'bravo'))
    const readFailure = new Error('unreadable log')
    // First `within()` runs `ready()`, whose `readDropped` warns and marks `b`'s revision unreadable;
    // `ensure('b')` then attempts the targeted read and surfaces `SESSION_SEARCH_SOURCE_UNAVAILABLE`.
    vi.spyOn(s.ctx.sessionPersistence, 'open').mockRejectedValueOnce(readFailure)
    vi.spyOn(s.ctx.sessionPersistence, 'open').mockRejectedValueOnce(readFailure)
    const within = () => search.searchSession({ sessionId: SessionId('b'), query: 'bravo' })
    await expect(within()).rejects.toMatchObject({ code: 'SESSION_SEARCH_SOURCE_UNAVAILABLE', cause: readFailure })
    const writeFailure = new Error('database is locked')
    vi.spyOn(IndexWriter.prototype, 'addSession').mockImplementationOnce(() => { throw writeFailure })
    await expect(within()).rejects.toMatchObject({ code: 'SESSION_SEARCH_INDEX_FAILED', cause: writeFailure })
    expect((await within()).items).toHaveLength(1)

    s.emit(s.live('a'), ...turns(6, 'live comet'))
    vi.spyOn(IndexWriter.prototype, 'addEvent').mockImplementationOnce(() => { throw writeFailure })
    await expect(search.search({ query: 'comet' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INDEX_FAILED', cause: writeFailure })
    expect(await ids(search, { query: 'comet' })).toEqual(['a'])
  })

  it('indexes seeded creations such as forks and imports from session/created without full-store listings', async () => {
    const s = await jsonlStore()
    await s.store('parent', turns(0, 'shared harbor'))
    const search = await s.mount()
    expect(await ids(search, { query: 'harbor' })).toEqual(['parent'])
    const listings = vi.spyOn(s.ctx.sessionPersistence, 'list')
    const stats = vi.spyOn(s.ctx.sessionPersistence, 'stat')

    // Blank creations cause zero persistence reads until an event arrives.
    s.ctx.emit('session/created', s.live('blank', 0))
    expect(await ids(search, { query: 'harbor' })).toEqual(['parent'])
    expect(stats).not.toHaveBeenCalled()

    // Unstored ephemeral Sessions are remembered and ignored on later session/created announcements.
    const ghost = s.live('ghost', 6)
    s.emit(ghost, ...turns(0, 'phantom'))
    expect(await ids(search, { query: 'phantom' })).toEqual([])
    stats.mockClear()
    s.ctx.emit('session/created', ghost)
    expect(await ids(search, { query: 'phantom' })).toEqual([])
    expect(stats).not.toHaveBeenCalled()

    // Seeded fork and imported chat sessions are indexed via point stat without calling list().
    await s.fork('forked', 'parent', 6, [])
    s.ctx.emit('session/created', s.live('forked', 7))
    await s.store('imported', turns(0, 'imported lantern'))
    s.ctx.emit('session/created', s.live('imported', 6))
    s.ctx.emit('session/disposed', s.live('imported', 6))
    expect((await ids(search, { query: 'harbor' })).sort()).toEqual(['forked', 'parent'])
    expect(await ids(search, { query: 'imported lantern' })).toEqual(['imported'])
    expect(listings).not.toHaveBeenCalled()

    vi.spyOn(s.ctx.sessionPersistence, 'stat').mockResolvedValueOnce(undefined)
    s.ctx.emit('session-persistence/flush', [SessionId('imported')])
    expect(await ids(search, { query: 'imported lantern' })).toEqual([])
    expect(listings).not.toHaveBeenCalled()
  })
  it('indexes a Session longer than the slice time across slices and answers from its indexed part between them', async () => {
    const s = await jsonlStore()
    // Ten turns of six events: each reply `beacon <n>` sits at seq 6n + 3.
    await s.store('long', turns(0, ...Array.from({ length: 10 }, (_, turn) => `beacon ${turn}`)))
    await s.store('newer', turns(0, 'beacon newer'), { createdAt: 2000 })
    const reads = vi.spyOn(s.ctx.sessionPersistence, 'open')
    // The first ten slices run; later slices wait until the gate opens.
    // oxlint-disable-next-line typescript/unbound-method -- Forwarded with the source as receiver.
    const update = PersistenceSource.prototype.update
    const gate = Promise.withResolvers<undefined>()
    onTestFinished(() => { gate.resolve(undefined) })
    const slices: Promise<unknown>[] = []
    vi.spyOn(PersistenceSource.prototype, 'update').mockImplementation(function (this: PersistenceSource, stopped, activeSearch) {
      const run = () => update.call(this, stopped, activeSearch)
      const slice = slices.length < 10 ? run() : gate.promise.then(run)
      slices.push(slice)
      return slice
    })
    // A zero slice time indexes one event per slice.
    const search = await s.mount({ buildSliceMs: 0, queryWaitMs: 0 })
    await search.search({ query: 'beacon' })
    await vi.waitFor(() => { expect(slices.length).toBeGreaterThan(10) })
    await Promise.all(slices.slice(0, 10))
    // The first ten slices read the six events of `newer` and the first four of `long`.
    expect(await search.search({ query: 'beacon 0' })).toMatchObject({ items: [{ sessionId: 'long' }], complete: false })
    expect(await search.search({ query: 'beacon 1' })).toMatchObject({ items: [], complete: false })
    gate.resolve(undefined)
    await vi.waitFor(async () => { expect((await search.search({ query: 'beacon 9' })).complete).toBe(true) })
    expect(await ids(search, { query: 'beacon 9' })).toEqual(['long'])
    expect(slices.length).toBeGreaterThanOrEqual(66)
    // Each later slice continued the log the first one read.
    expect(reads.mock.calls.filter(([id]) => id === 'long')).toHaveLength(1)

    // A Session stored after the build is read through its notification in slices, and a single-Session query
    // indexes the rest at once.
    await s.store('later', turns(0, ...Array.from({ length: 10 }, (_, turn) => `lantern ${turn}`)), { createdAt: 3000 })
    expect(await search.search({ query: 'lantern' })).toMatchObject({ complete: false })
    const within = await search.searchSession({ sessionId: SessionId('later'), query: 'lantern' })
    expect(within).toMatchObject({ complete: true })
    const seqs = within.items.map(item => item.seq as number).sort((left, right) => left - right)
    expect(seqs).toEqual([3, 9, 15, 21, 27, 33, 39, 45, 51, 57])
    await vi.waitFor(async () => { expect((await search.search({ query: 'lantern 9' })).complete).toBe(true) })
  })
})
