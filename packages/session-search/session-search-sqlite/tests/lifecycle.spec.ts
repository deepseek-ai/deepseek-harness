/** Index ownership, rebuilds, warmup, cancellation, configuration, and failure reporting. @module */
import { DatabaseSync } from 'node:sqlite'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import SqliteSessionSearch from '../src/index.ts'
import { SESSION_SEARCH_SQLITE_APPLICATION_ID } from '../src/database.ts'
import { PersistenceSource } from '../src/source-persistence.ts'
import { event, holdEnsure, holdSlice, ids, jsonlStore, turns } from './fixtures.ts'

/** Sessions indexed in the index file at \`path\`. */
const indexedSessions = (path: string): number => {
  const index = new DatabaseSync(path, { readOnly: true })
  try {
    return index.prepare('SELECT count(*) AS n FROM sessions').get()?.n as number
  } finally { index.close() }
}

describe('titles', () => {
  it('keeps an inherited title when a later blank title arrives', async () => {
    const s = await jsonlStore()
    await s.store('p', [event(0, 'session/title', { title: 'real name', messageSeqs: [], source: { kind: 'user' } }),
      event(1, 'session/title', { title: '  ', messageSeqs: [], source: { kind: 'user' } })])
    await s.fork('f', 'p', 2, turns(3, 'saffron'))
    const hit = (await (await s.mount()).search({ query: 'saffron' })).items[0]
    expect(hit).toMatchObject({ sessionId: 'f', title: 'real name' })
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
    const s = await jsonlStore()
    await s.store('a', turns(0, 'visible'))
    const first = await s.mount({ maxMessageBytes: 4 })
    expect(await ids(first, { query: 'visible' })).toEqual([])
    await first.close()
    const second = await s.mount()
    expect(await ids(second, { query: 'visible' })).toEqual(['a'])
  })

  it('builds the index in the background at startup when warmup is on', async () => {
    const s = await jsonlStore()
    await s.store('warm', turns(0, 'ember'))
    await s.mount({ warmup: true, warmupDelayMs: 0 })
    await vi.waitFor(() => { expect(indexedSessions(join(s.root, 'index.sqlite'))).toBe(1) })
  })

  it('logs a failed warmup, and stays silent when closing interrupted it', async () => {
    const s = await jsonlStore()
    await writeFile(join(s.root, 'index.sqlite'), 'not a database '.repeat(512))
    const logged: string[] = []
    s.ctx.logger.exporter({ export: (message) => { logged.push(JSON.stringify(message)) } })
    await s.mount({ warmup: true, warmupDelayMs: 0 })
    await vi.waitFor(() => { expect(logged.join('\n')).toContain('session search warmup indexing failed') })
    logged.length = 0
    const gate = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    vi.spyOn(PersistenceSource.prototype, 'update').mockImplementationOnce(async () => {
      entered.resolve(undefined)
      await gate.promise
      throw new Error('interrupted warmup')
    })
    await rm(join(s.root, 'index.sqlite'))
    const closing = await s.mount({ warmup: true, warmupDelayMs: 0, indexPath: join(s.root, 'closing.sqlite') })
    await entered.promise
    const settled = closing.close()
    gate.resolve(undefined)
    await settled
    await sleep(20)
    expect(logged.join('\n')).not.toContain('warmup')
  })

  it('refuses queries after close and stops background indexing', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'word'))
    const search = await s.mount()
    const slice = holdSlice()
    const pending = search.search({ query: 'word' })
    await slice.entered
    const closing = search.close()
    slice.release()
    await closing
    await expect(pending).rejects.toMatchObject({ code: 'SESSION_SEARCH_CLOSED' })
    expect(search.capabilities().enabled).toBe(false)
    await expect(search.search({ query: 'word' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_CLOSED' })
    await search.close()
    const never = await s.mount({ indexPath: join(s.root, 'never.sqlite') })
    await never.close()
  })

  it('fails a stream at its next frame after the provider closed', async () => {
    const s = await jsonlStore()
    for (const id of ['p', 'q']) await s.store(id, turns(0, 'mt'))
    const search = await s.mount({ candidateWindow: 1 })
    const frames = search.stream({ query: 'mt' })[Symbol.asyncIterator]()
    expect((await frames.next()).value).toMatchObject({ type: 'matches' })
    await search.close()
    await expect(frames.next()).rejects.toMatchObject({ code: 'SESSION_SEARCH_CLOSED' })
  })

  it('cancels waiting without cancelling shared indexing', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'aurora'))
    const search = await s.mount()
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
    const s = await jsonlStore()
    await s.store('a', turns(0, 'aurora'))
    const search = await s.mount()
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
    const s = await jsonlStore()
    for (const id of ['p', 'q']) await s.store(id, turns(0, 'mt'))
    const search = await s.mount({ candidateWindow: 1 })
    const seen: string[] = []
    for await (const frame of search.stream({ query: 'mt' })) {
      if (frame.type !== 'matches') continue
      seen.push(...frame.items.map(hit => hit.sessionId))
      if (seen.length === 1) {
        await s.store('r', turns(0, 'mt mt mt'))
        await search.search({ query: 'unrelated' })
      }
    }
    // A Session stored mid-stream is reached by the next query.
    expect(seen).toEqual(['p', 'q'])
    expect(await ids(search, { query: 'mt' })).toEqual(['r', 'p', 'q'])
  })

  it('paces warmup slices, and a query preempts a pending warmup delay', async () => {
    const s = await jsonlStore()
    for (let index = 0; index < 4; index += 1) await s.store(`s${index}`, turns(0, `ember ${index}`), { createdAt: 1000 + index })
    // A proportional cooldown can exceed one second per slice. Use the lane's polling budget.
    const paced = await s.mount({
      indexPath: join(s.root, 'paced.sqlite'), warmup: true, warmupDelayMs: 5, backgroundPauseMs: 5, warmupCooldownMultiplier: 3, buildSessions: 1,
    })
    await expect.poll(() => indexedSessions(join(s.root, 'paced.sqlite'))).toBe(4)
    await paced.close()

    // Zero cooldown multiplier uses backgroundPauseMs directly during warmup.
    const unscaled = await s.mount({
      indexPath: join(s.root, 'unscaled.sqlite'), warmup: true, warmupDelayMs: 0, backgroundPauseMs: 5, warmupCooldownMultiplier: 0, buildSessions: 1,
    })
    await expect.poll(() => indexedSessions(join(s.root, 'unscaled.sqlite'))).toBe(4)
    await unscaled.close()

    // Keep the startup delay longer than the test budget so only the query can start the build.
    const flat = await s.mount({
      indexPath: join(s.root, 'flat.sqlite'), warmup: true, warmupDelayMs: 300_000, backgroundPauseMs: 5, warmupCooldownMultiplier: 0, buildSessions: 1, queryWaitMs: 0,
    })
    await flat.search({ query: 'ember' })
    await expect.poll(() => flat.search({ query: 'ember' })).toMatchObject({ items: [{}, {}, {}, {}], complete: true })
    await flat.close()
  })

  it('completes multi-thousand-slice background builds triggered through the Cordis service proxy without shadow recursion', async () => {
    const s = await jsonlStore()
    // 3,000 events indexed one per slice.
    await s.store('big', turns(0, ...Array.from({ length: 500 }, (_, turn) => `tok${turn}`)))
    // No pacing pause: the case measures slice recursion, not the warmup CPU limit.
    const search = await s.mount({ indexPath: ':memory:', buildSliceMs: 0, backgroundPauseMs: 0, warmupCooldownMultiplier: 0, queryWaitMs: 0 })
    await search.search({ query: 'tok0' })
    await vi.waitFor(async () => {
      expect(await search.search({ query: 'tok499' })).toMatchObject({ items: [{ sessionId: 'big' }], complete: true })
    // Coverage instrumentation on Windows runners slows each of the 3,000 slices about fivefold.
    }, { timeout: 60_000 })
  }, 70_000)
})

describe('configuration and request validation', () => {
  it('rejects contradictory configuration at load', async () => {
    const s = await jsonlStore()
    await expect(s.mount({ defaultFields: ['tool-result'] })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INVALID_CONFIG' })
    await expect(s.mount({ defaultLimit: 50, maxLimit: 10 })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INVALID_CONFIG' })
    await expect(s.mount({ candidateLimit: 10, candidateDepth: 5 })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INVALID_CONFIG' })
    await expect(new Context().plugin(SqliteSessionSearch, { maxLimit: 0 })).rejects.toThrow()
  })

  it('rejects malformed requests before touching the index', async () => {
    const s = await jsonlStore()
    const search = await s.mount()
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
    const s = await jsonlStore()
    const foreign = join(s.root, 'foreign.sqlite')
    const db = new DatabaseSync(foreign)
    db.exec('PRAGMA application_id = 7')
    db.close()
    const owned = await s.mount({ indexPath: foreign })
    await expect(owned.search({ query: 'x' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INDEX_FAILED' })

    const unstamped = join(s.root, 'unstamped.sqlite')
    const other = new DatabaseSync(unstamped)
    other.exec('CREATE TABLE notes (x)')
    other.close()
    await expect((await s.mount({ indexPath: unstamped })).search({ query: 'x' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INDEX_FAILED' })

    const mixed = join(s.root, 'mixed.sqlite')
    const mine = new DatabaseSync(mixed)
    mine.exec(`PRAGMA application_id = ${SESSION_SEARCH_SQLITE_APPLICATION_ID}`)
    mine.exec('CREATE TABLE notes (x)')
    mine.close()
    await expect((await s.mount({ indexPath: mixed })).search({ query: 'x' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INDEX_FAILED' })

    const stale = join(s.root, 'stale.sqlite')
    const old = new DatabaseSync(stale)
    old.exec(`PRAGMA application_id = ${SESSION_SEARCH_SQLITE_APPLICATION_ID}`)
    old.exec('PRAGMA user_version = 99')
    old.exec('CREATE TABLE search_meta (x)')
    old.close()
    await s.store('s', turns(0, 'stale'))
    expect(await ids(await s.mount({ indexPath: stale }), { query: 'stale' })).toEqual(['s'])
  })
})
