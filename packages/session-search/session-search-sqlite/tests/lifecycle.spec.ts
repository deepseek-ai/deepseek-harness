/** Index ownership, archived payloads, rebuilds, configuration, and failure reporting. @module */
import { DatabaseSync } from 'node:sqlite'
import { copyFile, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import SqliteSessionSearch from '../src/index.ts'
import { SESSION_SEARCH_SQLITE_APPLICATION_ID } from '../src/database.ts'
import { AttachedStoreSource } from '../src/source-attached.ts'
import { assistant, holdEnsure, holdSlice, ids, sessionStore } from './fixtures.ts'

describe('archived payloads', () => {
  it('indexes archived events once restored and keeps matching events archived after indexing', async () => {
    const store = await sessionStore()
    store.session({ id: 'cold' })
    const events = [
      { seq: 0, type: 'session/title', data: { title: 'glacier notes' } },
      { seq: 1, type: 'assistant/message', data: assistant('iceberg ahead', 'floe thought') },
      { seq: 2, type: 'tool/result', data: { message: { content: [{ type: 'text', text: 'not indexed' }] } } },
    ]
    store.events('cold', events)
    store.evict('cold')
    const search = await store.mount()
    expect(await ids(search, { query: 'iceberg' })).toEqual([])
    store.restore('cold', events)
    expect(await ids(search, { query: 'iceberg' })).toEqual(['cold'])
    expect(await ids(search, { query: 'glacier' })).toEqual(['cold'])
    store.evict('cold')
    // The index keeps the text it read, so archiving a Segment changes no result.
    const hit = (await search.search({ query: 'iceberg' })).items[0]
    expect(hit?.match).toMatchObject({ field: 'response', snippet: 'iceberg ahead', highlights: [{ start: 0, end: 7 }] })
    expect((await search.search({ query: 'floe', fields: ['thinking'] })).items[0]?.match.field).toBe('thinking')
    expect((await search.searchSession({ sessionId: SessionId('cold'), query: 'iceberg' })).items.map(item => item.seq)).toEqual([1])
    store.restore('cold', events)
    expect((await search.searchSession({ sessionId: SessionId('cold'), query: 'iceberg' })).items.map(item => item.seq)).toEqual([1])
  })

  it('indexes a Segment once when only some of its events were archived', async () => {
    const store = await sessionStore()
    store.session({ id: 'm' })
    store.events('m', [{ seq: 0, type: 'assistant/message', data: assistant('mirage') }])
    store.db.prepare("INSERT INTO cold_segments (segment_id, archive, sha256, bytes) SELECT head_segment_id, 'partial', 'x', 1 FROM sessions WHERE session_id = 'm'").run()
    store.events('m', [{ seq: 1, type: 'assistant/message', data: assistant('mirage again') }])
    store.db.prepare("UPDATE events SET codec = 254, data = X'' WHERE seq = 1 AND segment_id = (SELECT head_segment_id FROM sessions WHERE session_id = ?)").run('m')
    const search = await store.mount()
    expect((await search.searchSession({ sessionId: SessionId('m'), query: 'mirage' })).items.map(item => item.seq)).toEqual([0])
    store.restore('m', [{ seq: 1, type: 'assistant/message', data: assistant('mirage again') }])
    expect((await search.searchSession({ sessionId: SessionId('m'), query: 'mirage' })).items.map(item => item.seq).sort()).toEqual([0, 1])
  })

  it('reports cross-Session results incomplete while archived history waits to be restored, without indexing in a loop', async () => {
    const store = await sessionStore()
    const coldEvents = [{ seq: 0, type: 'assistant/message', data: assistant('iceberg frost') }]
    store.session({ id: 'warm', createdAt: 2000 })
    store.events('warm', [{ seq: 0, type: 'assistant/message', data: assistant('iceberg') }])
    store.session({ id: 'cold', createdAt: 1000 })
    store.events('cold', coldEvents)
    store.evict('cold')
    const search = await store.mount()
    const updates = vi.spyOn(AttachedStoreSource.prototype, 'update')
    expect(await search.search({ query: 'iceberg' })).toMatchObject({ items: [{ sessionId: 'warm' }], complete: false })
    for (let turn = 0; turn < 5; turn += 1) await new Promise<void>((resolve) => { setImmediate(resolve) })
    // Nothing more is readable until the Segment is restored, so no background update follows the query.
    expect(updates).toHaveBeenCalledTimes(1)
    store.restore('cold', coldEvents)
    expect(await search.search({ query: 'iceberg' })).toMatchObject({ items: [{ sessionId: 'warm' }, { sessionId: 'cold' }], complete: true })
  })

  it('indexes an empty store, and a blank title never replaces an inherited one', async () => {
    const store = await sessionStore()
    const emptyPath = join(store.root, 'empty.sqlite')
    const empty = new DatabaseSync(emptyPath)
    empty.exec(await readFile(new URL('../../../session/session-persistence-sqlite/resources/sql/schema/v3.sql', import.meta.url), 'utf8'))
    empty.exec('PRAGMA application_id = 0x44535043')
    empty.close()
    expect(await ids(await store.mount({ persistencePath: emptyPath, indexPath: ':memory:' }), { query: 'anything' })).toEqual([])

    store.session({ id: 'p' })
    store.events('p', [
      { seq: 0, type: 'session/title', data: { title: 'real name' } },
      { seq: 1, type: 'session/title', data: { title: '  ' } },
    ])
    store.session({ id: 'f', forkOf: { session: 'p', baseSeq: 2 } })
    store.events('f', [{ seq: 2, type: 'assistant/message', data: assistant('saffron') }])
    const hit = (await (await store.mount()).search({ query: 'saffron' })).items[0]
    expect(hit).toMatchObject({ sessionId: 'f', title: 'real name' })
  })

  it('skips Sessions whose stored header is damaged', async () => {
    const store = await sessionStore()
    store.session({ id: 'ok' })
    store.events('ok', [{ seq: 0, type: 'assistant/message', data: assistant('granite') }])
    store.db.prepare("INSERT INTO segments (segment_uuid, parent_id, base_seq) VALUES ('damaged', NULL, 0)").run()
    store.db.prepare("INSERT INTO sessions (session_id, header, head_segment_id, inherited_count) VALUES ('damaged', '{}', last_insert_rowid(), 0)").run()
    expect(await ids(await store.mount(), { query: 'granite' })).toEqual(['ok'])
  })

  it('indexes stores that predate archive bookkeeping', async () => {
    const store = await sessionStore()
    store.db.exec('DROP TABLE cold_segments')
    store.session({ id: 'old' })
    store.events('old', [{ seq: 0, type: 'assistant/message', data: assistant('fjord') }])
    expect(await ids(await store.mount(), { query: 'fjord' })).toEqual(['old'])
  })
})

describe('derived transactions', () => {
  it('rolls back and rethrows when the body fails', async () => {
    const { transaction } = await import('../src/database.ts')
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE t (x)')
    expect(() => transaction(db, () => { db.exec('INSERT INTO t VALUES (1)'); throw new Error('boom') })).toThrow('boom')
    expect(db.prepare('SELECT count(*) AS n FROM t').get()).toEqual({ n: 0 })
    expect(transaction(db, () => 7)).toBe(7)
    db.close()
  })
})

describe('index lifecycle', () => {
  it('rebuilds after option changes', async () => {
    const store = await sessionStore()
    store.session({ id: 'a' })
    store.events('a', [{ seq: 0, type: 'assistant/message', data: assistant('visible', 'pondering') }])
    const first = await store.mount()
    expect(await ids(first, { query: 'pondering' })).toEqual(['a'])
    await (first as SqliteSessionSearch).close()
    const second = await store.mount({ indexThinking: false })
    expect(await ids(second, { query: 'pondering' })).toEqual([])
    expect(await ids(second, { query: 'visible' })).toEqual(['a'])
  })

  // Windows refuses to rename over a database file another connection holds open.
  it.skipIf(process.platform === 'win32')('reopens a replaced store file and rebuilds from it', async () => {
    const store = await sessionStore()
    store.session({ id: 'a' })
    store.events('a', [{ seq: 0, type: 'assistant/message', data: assistant('visible') }])
    const second = await store.mount()
    expect(await ids(second, { query: 'visible' })).toEqual(['a'])

    const other = await sessionStore()
    other.session({ id: 'b' })
    other.events('b', [{ seq: 0, type: 'assistant/message', data: assistant('replacement') }])
    other.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    await copyFile(other.path, `${store.path}.next`)
    await rename(`${store.path}.next`, store.path)
    expect(await ids(second, { query: 'replacement' })).toEqual(['b'])
    expect(await ids(second, { query: 'visible' })).toEqual([])
  })

  // Windows refuses to rename over a database file another connection holds open.
  it.skipIf(process.platform === 'win32')('settles an update of the replaced store before it rebuilds the index from the new one', async () => {
    const store = await sessionStore()
    store.session({ id: 'a' })
    // Enough events that the update of the replaced store, one event per transaction, spans the reopen.
    store.events('a', Array.from({ length: 300 }, (_, seq) => ({ seq, type: 'assistant/message', data: assistant(`original lantern ${seq}`) })))
    const other = await sessionStore()
    other.session({ id: 'b' })
    other.events('b', [{ seq: 0, type: 'assistant/message', data: assistant('replacement lantern') }])
    other.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    const search = await store.mount({ queryWaitMs: 0, indexBatchEvents: 1 })
    const slice = holdSlice()
    // The query answers at once and leaves the held slice about to write the first index.
    await search.search({ query: 'lantern' })
    await slice.entered
    await copyFile(other.path, `${store.path}.next`)
    await rename(`${store.path}.next`, store.path)
    const reopened = search.search({ query: 'lantern' })
    slice.release()
    await reopened
    await vi.waitFor(async () => {
      expect(await search.search({ query: 'lantern' })).toMatchObject({ items: [{ sessionId: 'b' }], complete: true })
    })
  })
  it('builds the index in the background at startup when warmup is on', async () => {
    const store = await sessionStore()
    store.session({ id: 'warm' })
    store.events('warm', [{ seq: 0, type: 'assistant/message', data: assistant('ember') }])
    await store.mount({ warmup: true, warmupDelayMs: 0 })
    await vi.waitFor(() => {
      const index = new DatabaseSync(join(store.root, 'search.sqlite'), { readOnly: true })
      try {
        expect(index.prepare("SELECT json_extract(cursors, '$.event') AS event FROM search_meta").get()?.event).toBe(2)
      } finally { index.close() }
    })
  })

  it('logs a failed warmup, and stays silent when closing interrupted it', async () => {
    const store = await sessionStore()
    await writeFile(join(store.root, 'search.sqlite'), 'not a database '.repeat(512))
    const logged: string[] = []
    const capture = (context: Context) => { context.logger.exporter({ export: (message) => { logged.push(JSON.stringify(message)) } }) }
    await store.mount({ warmup: true, warmupDelayMs: 0 }, capture)
    await vi.waitFor(() => { expect(logged.join('\n')).toContain('session search warmup indexing failed') })
    logged.length = 0
    const gate = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    vi.spyOn(AttachedStoreSource.prototype, 'update').mockImplementationOnce(async () => {
      entered.resolve(undefined)
      await gate.promise
      throw new Error('interrupted warmup')
    })
    await rm(join(store.root, 'search.sqlite'))
    const closing = await store.mount({ warmup: true, warmupDelayMs: 0 }, capture) as SqliteSessionSearch
    await entered.promise
    const settled = closing.close()
    gate.resolve(undefined)
    await settled
    await sleep(20)
    expect(logged.join('\n')).not.toContain('warmup')
  })
  it('skips warmup when the store does not exist yet and reports search disabled', async () => {
    const store = await sessionStore()
    const missing = join(store.root, 'absent.sqlite')
    const search = await store.mount({ persistencePath: missing, warmup: true })
    expect(search.capabilities().enabled).toBe(false)
    await expect(search.search({ query: 'x' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_SOURCE_UNAVAILABLE' })
  })

  it('refuses queries after close and stops background indexing', async () => {
    const store = await sessionStore()
    store.session({ id: 'a' })
    store.events('a', Array.from({ length: 5 }, (_, seq) => ({ seq, type: 'assistant/message', data: assistant(`word${seq}`) })))
    const search = await store.mount({ indexBatchEvents: 1 }) as SqliteSessionSearch
    const slice = holdSlice()
    const pending = search.search({ query: 'word4' })
    await slice.entered
    const closing = search.close()
    slice.release()
    await closing
    await expect(pending).rejects.toMatchObject({ code: 'SESSION_SEARCH_CLOSED' })
    expect(search.capabilities().enabled).toBe(false)
    await expect(search.search({ query: 'word' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_CLOSED' })
    await search.close()
    const never = await store.mount({ indexPath: join(store.root, 'never.sqlite') }) as SqliteSessionSearch
    await never.close()
  })

  it('fails a stream at its next frame after the provider closed', async () => {
    const store = await sessionStore()
    for (const id of ['p', 'q']) {
      store.session({ id })
      store.events(id, [{ seq: 0, type: 'assistant/message', data: assistant('mt') }])
    }
    const search = await store.mount({ candidateWindow: 1 }) as SqliteSessionSearch
    const frames = search.stream({ query: 'mt' })[Symbol.asyncIterator]()
    expect((await frames.next()).value).toMatchObject({ type: 'matches' })
    await search.close()
    await expect(frames.next()).rejects.toMatchObject({ code: 'SESSION_SEARCH_CLOSED' })
  })

  it('cancels waiting without cancelling shared indexing', async () => {
    const store = await sessionStore()
    store.session({ id: 'a' })
    store.events('a', [{ seq: 0, type: 'assistant/message', data: assistant('aurora') }])
    const search = await store.mount({ indexBatchEvents: 1 })
    const aborted = AbortSignal.abort(new Error('stop'))
    await expect(search.search({ query: 'aurora' }, { signal: aborted }))
      .rejects.toMatchObject({ code: 'SESSION_SEARCH_ABORTED', cause: new Error('stop') })
    const slice = holdSlice()
    const controller = new AbortController()
    const waiting = search.search({ query: 'aurora' }, { signal: controller.signal })
    await slice.entered
    controller.abort(new Error('later'))
    slice.release()
    await expect(waiting).rejects.toMatchObject({ code: 'SESSION_SEARCH_ABORTED' })
    await vi.waitFor(async () => { expect(await ids(search, { query: 'aurora' })).toEqual(['a']) })
    const live = new AbortController()
    expect((await search.search({ query: 'aurora' }, { signal: live.signal })).items).toHaveLength(1)
    expect((await search.searchSession({ sessionId: SessionId('a'), query: 'aurora' }, { signal: live.signal })).items).toHaveLength(1)
  })

  it('cancels a single-Session query while its Session is indexed, and closing waits for that indexing', async () => {
    const store = await sessionStore()
    store.session({ id: 'a' })
    store.events('a', [{ seq: 0, type: 'assistant/message', data: assistant('aurora') }])
    const search = await store.mount() as SqliteSessionSearch
    expect(await ids(search, { query: 'aurora' })).toEqual(['a'])
    const ensure = holdEnsure()
    const controller = new AbortController()
    const within = search.searchSession({ sessionId: SessionId('a'), query: 'aurora' }, { signal: controller.signal })
    await ensure.entered
    controller.abort(new Error('leave'))
    await expect(within).rejects.toMatchObject({ code: 'SESSION_SEARCH_ABORTED' })
    let closed = false
    const closing = search.close().then(() => { closed = true })
    await new Promise<void>((resolve) => { setImmediate(resolve) })
    expect(closed).toBe(false)
    ensure.release()
    await closing
  })

  it('continues a short-query scan below the texts it scanned when the index grows mid-stream', async () => {
    const store = await sessionStore()
    for (const id of ['p', 'q']) {
      store.session({ id })
      store.events(id, [{ seq: 0, type: 'assistant/message', data: assistant('mt') }])
    }
    const search = await store.mount({ candidateWindow: 1 })
    const seen: string[] = []
    for await (const frame of search.stream({ query: 'mt' })) {
      if (frame.type !== 'matches') continue
      seen.push(...frame.items.map(hit => hit.sessionId))
      if (seen.length === 1) {
        store.session({ id: 'r' })
        store.events('r', [{ seq: 0, type: 'assistant/message', data: assistant('mt mt mt') }])
        await search.search({ query: 'unrelated' })
      }
    }
    // Equal scores and times rank by Session key; a Session stored mid-stream is reached by the next query.
    expect(seen).toEqual(['p', 'q'])
    expect(await ids(search, { query: 'mt' })).toEqual(['r', 'p', 'q'])
  })
})

describe('configuration and request validation', () => {
  it('rejects contradictory configuration at load', async () => {
    const store = await sessionStore()
    await expect(store.mount({ defaultFields: ['tool-result'] })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INVALID_CONFIG' })
    await expect(store.mount({ defaultLimit: 50, maxLimit: 10 })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INVALID_CONFIG' })
    await expect(store.mount({ candidateLimit: 10, candidateDepth: 5 })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INVALID_CONFIG' })
    await expect(store.mount({ indexPath: store.path })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INVALID_CONFIG' })
    await expect(new Context().plugin(SqliteSessionSearch, { source: 'sqlite-store', indexPath: ':memory:' }))
      .rejects.toMatchObject({ code: 'SESSION_SEARCH_INVALID_CONFIG' })
    await expect(store.mount({ source: 'persistence' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INVALID_CONFIG' })
  })

  it('rejects malformed requests before touching the index', async () => {
    const store = await sessionStore()
    const search = await store.mount()
    const invalid = (query: object, code: string) => expect(search.search({ query: 'x', ...query })).rejects.toMatchObject({ code })
    await invalid({ query: '  ' }, 'SESSION_SEARCH_INVALID_QUERY')
    await invalid({ query: 'a\0b' }, 'SESSION_SEARCH_INVALID_QUERY')
    await invalid({ query: 7 }, 'SESSION_SEARCH_INVALID_QUERY')
    await invalid({ limit: 0 }, 'SESSION_SEARCH_INVALID_LIMIT')
    await invalid({ limit: 101 }, 'SESSION_SEARCH_INVALID_LIMIT')
    await invalid({ fields: [] }, 'SESSION_SEARCH_INVALID_FILTER')
    await invalid({ createdAt: { from: -1 } }, 'SESSION_SEARCH_INVALID_FILTER')
    await invalid({ eventTime: { to: 1.5 } }, 'SESSION_SEARCH_INVALID_FILTER')
    await expect(search.searchSession({ sessionId: SessionId(' '), query: 'x' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INVALID_FILTER' })
  })

  it('refuses index files owned by another application or holding foreign tables', async () => {
    const store = await sessionStore()
    const foreign = join(store.root, 'foreign.sqlite')
    const db = new DatabaseSync(foreign)
    db.exec('PRAGMA application_id = 7')
    db.close()
    const owned = await store.mount({ indexPath: foreign })
    await expect(owned.search({ query: 'x' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INDEX_FAILED' })

    const unstamped = join(store.root, 'unstamped.sqlite')
    const other = new DatabaseSync(unstamped)
    other.exec('CREATE TABLE notes (x)')
    other.close()
    await expect((await store.mount({ indexPath: unstamped })).search({ query: 'x' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INDEX_FAILED' })

    const mixed = join(store.root, 'mixed.sqlite')
    const mine = new DatabaseSync(mixed)
    mine.exec(`PRAGMA application_id = ${SESSION_SEARCH_SQLITE_APPLICATION_ID}`)
    mine.exec('CREATE TABLE notes (x)')
    mine.close()
    await expect((await store.mount({ indexPath: mixed })).search({ query: 'x' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INDEX_FAILED' })

    const stale = join(store.root, 'stale.sqlite')
    const old = new DatabaseSync(stale)
    old.exec(`PRAGMA application_id = ${SESSION_SEARCH_SQLITE_APPLICATION_ID}`)
    old.exec('PRAGMA user_version = 99')
    old.exec('CREATE TABLE search_meta (x)')
    old.close()
    store.session({ id: 's' })
    store.events('s', [{ seq: 0, type: 'assistant/message', data: assistant('stale') }])
    expect(await ids(await store.mount({ indexPath: stale }), { query: 'stale' })).toEqual(['s'])
  })

  it('refuses an attached file that is not a SQLite Session store', async () => {
    const store = await sessionStore()
    const plain = join(store.root, 'plain.sqlite')
    new DatabaseSync(plain).close()
    await expect((await store.mount({ persistencePath: plain, indexPath: ':memory:' })).search({ query: 'x' }))
      .rejects.toMatchObject({ code: 'SESSION_SEARCH_SOURCE_UNAVAILABLE' })
    const partial = join(store.root, 'partial.sqlite')
    const db = new DatabaseSync(partial)
    db.exec('PRAGMA application_id = 0x44535043')
    db.exec('CREATE TABLE events (x)')
    db.close()
    await expect((await store.mount({ persistencePath: partial, indexPath: ':memory:' })).search({ query: 'x' }))
      .rejects.toMatchObject({ code: 'SESSION_SEARCH_SOURCE_UNAVAILABLE' })
    await rm(partial)
  })

  it('evicts deleted Sessions from attached stores while preserving Segments that forks or unindexed Sessions still share', async () => {
    const store = await sessionStore()
    store.session({ id: 'parent', createdAt: 1000 })
    store.events('parent', [
      { seq: 0, type: 'assistant/message', data: assistant('inherited ember') },
      { seq: 1, type: 'assistant/message', data: assistant('parent tail') },
    ])
    store.session({ id: 'fork', createdAt: 2000, forkOf: { session: 'parent', baseSeq: 1 } })
    store.events('fork', [{ seq: 1, type: 'assistant/message', data: assistant('fork leaf') }])
    store.session({ id: 'cold-only', createdAt: 3000 })
    store.events('cold-only', [{ seq: 0, type: 'assistant/message', data: assistant('glacier') }])
    store.evict('cold-only')
    const search = await store.mount({ queryWaitMs: 0, refreshIntervalMs: 0 })
    await vi.waitFor(async () => {
      expect((await search.search({ query: 'ember' })).items.map(hit => hit.sessionId).sort()).toEqual(['fork', 'parent'])
    })
    expect((await search.search({ query: 'ember' })).complete).toBe(false)

    // Single-Session lookup evicts a deleted Session immediately while keeping fork Segment docs.
    store.session({ id: 'late-fork', createdAt: 4000, forkOf: { session: 'parent', baseSeq: 1 } })
    const release = holdSlice()
    store.db.prepare('DELETE FROM sessions WHERE session_id IN (?, ?)').run('parent', 'fork')
    await expect(search.searchSession({ sessionId: SessionId('parent'), query: 'ember' }))
      .rejects.toMatchObject({ code: 'SESSION_SEARCH_SESSION_NOT_FOUND' })
    await expect(search.searchSession({ sessionId: SessionId('fork'), query: 'ember' }))
      .rejects.toMatchObject({ code: 'SESSION_SEARCH_SESSION_NOT_FOUND' })
    release.release()
    await release.outcome
    expect((await search.searchSession({ sessionId: SessionId('late-fork'), query: 'ember' })).items.map(item => item.seq)).toEqual([0])

    // Cross-Session update evicts remaining deleted Sessions and clears orphaned cold-Segment bookkeeping.
    store.db.prepare('DELETE FROM sessions WHERE session_id IN (?, ?)').run('late-fork', 'cold-only')
    await vi.waitFor(async () => {
      expect(await search.search({ query: 'ember' })).toEqual({ items: [], hasMore: false, complete: true })
    })
    expect(await ids(search, { query: 'parent tail' })).toEqual([])
  })

  it('yields after a configured header slice even with a larger event budget', async () => {
    const store = await sessionStore()
    for (const id of ['a', 'b', 'c']) {
      store.session({ id })
      store.events(id, [{ seq: 0, type: 'assistant/message', data: assistant('marker') }])
    }
    const search = await store.mount({ sessionHeaderBatch: 1, indexBatchEvents: 250 })
    expect((await search.search({ query: 'marker' })).complete).toBe(false)
    await vi.waitFor(async () => { expect(await ids(search, { query: 'marker' })).toHaveLength(3) })
  })

  it('paces multi-slice warmup, preempts warmup delays on query, and catches up multiple restored and forward batches', async () => {
    const store = await sessionStore()
    for (let index = 0; index < 4; index += 1) {
      store.session({ id: `s${index}`, createdAt: 1000 + index })
      store.events(`s${index}`, [{ seq: 0, type: 'assistant/message', data: assistant(`ember ${index}`) }])
    }
    store.evict('s0')
    store.evict('s1')
    // Multi-slice warmup with a proportional cooldown.
    const paced = await store.mount({
      indexPath: join(store.root, 'paced.sqlite'), warmup: true, warmupDelayMs: 5, backgroundPauseMs: 5, warmupCooldownMultiplier: 3, indexBatchEvents: 1,
    }) as SqliteSessionSearch
    await vi.waitFor(async () => {
      expect((await paced.search({ query: 'ember 3' })).items).toHaveLength(1)
    })
    await paced.close()

    // Zero cooldown multiplier uses backgroundPauseMs directly during warmup.
    const unscaled = await store.mount({
      indexPath: join(store.root, 'unscaled.sqlite'), warmup: true, warmupDelayMs: 0, backgroundPauseMs: 5, warmupCooldownMultiplier: 0, indexBatchEvents: 1,
    }) as SqliteSessionSearch
    await vi.waitFor(() => {
      const index = new DatabaseSync(join(store.root, 'unscaled.sqlite'), { readOnly: true })
      try {
        expect(index.prepare('SELECT count(*) AS n FROM docs').get()?.n).toBe(2)
      } finally { index.close() }
    })
    await unscaled.close()

    const flat = await store.mount({
      indexPath: join(store.root, 'flat.sqlite'), warmup: true, warmupDelayMs: 500, backgroundPauseMs: 5, warmupCooldownMultiplier: 0, indexBatchEvents: 1, queryWaitMs: 0,
    }) as SqliteSessionSearch
    // Query arrives while warmupDelayMs is still pending, preempting the long warmup timer with query catch-up.
    await flat.search({ query: 'ember' })
    await vi.waitFor(async () => {
      expect((await flat.search({ query: 'ember' })).items.map(hit => hit.sessionId).sort()).toEqual(['s2', 's3'])
    })
    // Wait until the descending backfill reaches 0 and records both s0 and s1 in pending_cold.
    await vi.waitFor(() => {
      const index = new DatabaseSync(join(store.root, 'flat.sqlite'), { readOnly: true })
      try {
        expect(index.prepare('SELECT count(*) AS n FROM pending_cold').get()?.n).toBe(2)
      } finally { index.close() }
    })
    // Restore two cold Segments and append two forward events with indexBatchEvents: 1 to exercise multi-batch catch-up.
    store.restore('s0', [{ seq: 0, type: 'assistant/message', data: assistant('ember 0') }])
    store.restore('s1', [{ seq: 0, type: 'assistant/message', data: assistant('ember 1') }])
    await flat.search({ query: 'ember' })
    store.events('s3', [
      { seq: 1, type: 'assistant/message', data: assistant('forward 1') },
      { seq: 2, type: 'assistant/message', data: assistant('forward 2') },
    ])
    await vi.waitFor(async () => {
      const res = await flat.search({ query: 'ember' })
      expect(res.complete).toBe(true)
      expect(res.items).toHaveLength(4)
    })
    await vi.waitFor(async () => {
      expect(await ids(flat, { query: 'forward 2' })).toEqual(['s3'])
    })
    // activeSearchRefreshMs: 0 disables active-search sweeps until refreshIntervalMs elapses.
    const noActiveSweep = await store.mount({
      indexPath: join(store.root, 'no-sweep.sqlite'), warmup: false, activeSearchRefreshMs: 0, refreshIntervalMs: 60_000,
    }) as SqliteSessionSearch
    expect((await noActiveSweep.search({ query: 'ember 3' })).items).toHaveLength(1)
    expect((await noActiveSweep.search({ query: 'ember 3' })).items).toHaveLength(1)
    await noActiveSweep.close()
    await flat.close()
  })

  it('completes multi-thousand-slice background builds triggered through the Cordis service proxy without shadow recursion', async () => {
    const many = await sessionStore()
    many.session({ id: 'big', createdAt: 1000 })
    many.events('big', Array.from({ length: 3000 }, (_, seq) => ({ seq, type: 'assistant/message', data: assistant(`tok${seq}`) })))
    const manyCtx = new Context()
    try {
      await manyCtx.plugin(SqliteSessionSearch, {
        source: 'sqlite-store', persistencePath: many.path, indexPath: ':memory:',
        // No pacing pause: the case measures slice recursion, not the warmup CPU limit.
        warmup: false, indexBatchEvents: 1, backgroundPauseMs: 0, warmupCooldownMultiplier: 0, queryWaitMs: 0,
      })
      await manyCtx.sessionSearch.search({ query: 'tok0' })
      await vi.waitFor(async () => {
        expect((await manyCtx.sessionSearch.search({ query: 'tok0' })).complete).toBe(true)
      // Coverage instrumentation on Windows runners slows each of the 3,000 slices about fivefold.
      }, { timeout: 60_000 })
    } finally {
      await manyCtx.fiber.dispose()
    }
  }, 70_000)
})
