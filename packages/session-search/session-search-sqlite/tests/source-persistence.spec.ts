/** The persistence source driven one update at a time. @module */
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import { openSearchDatabase } from '../src/database.ts'
import { readRows } from '../src/rows.ts'
import { PersistenceSource } from '../src/source-persistence.ts'
import { SearchSqlFiles } from '../src/sql.ts'
import { TextFolder } from '../src/text.ts'
import { IndexWriter } from '../src/writer.ts'
import { jsonlStore, turns } from './fixtures.ts'

const EXTRACTION = {
  indexThinking: true, indexToolResults: false, maxToolCallBytes: 4096, maxToolResultBytes: 4096, maxMessageBytes: 65536,
}
const stopped = (): boolean => false

/** A persistence source over an in-memory index whose clock the spec advances, or that advances `step` on each read. */
async function indexed(persistence: SessionPersistence, buildSessions: number, indexPath = ':memory:', buildSliceMs = 50) {
  const clock = { now: 0, step: 0 }
  const sql = new SearchSqlFiles()
  const source = new PersistenceSource(EXTRACTION, {
    persistence,
    sql,
    refreshIntervalMs: 10,
    activeSearchRefreshMs: 5_000,
    buildSessions,
    buildSliceMs,
    maxLiveBufferEvents: 10_000,
    onPending: () => undefined,
    logger: { warn: () => undefined },
    now: () => (clock.now += clock.step),
  })
  const db = await openSearchDatabase(indexPath, 'delete', sql, 5_000)
  onTestFinished(() => { db.close() })
  const writer = new IndexWriter(db, sql, new TextFolder(), 2048)
  source.attach(db, writer)
  const sessions = (): string[] => readRows(db.prepare('SELECT session_id FROM sessions ORDER BY session_id').all(), { session_id: 'text' })
    .map(row => row.session_id)
  const seqs = (sessionId: string): number[] => readRows(db.prepare(`SELECT d.seq FROM docs AS d JOIN sessions AS s ON s.session_key = d.owner
    WHERE s.session_id = ? ORDER BY d.seq`).all(sessionId), { seq: 'int' }).map(row => row.seq)
  return { source, db, writer, clock, sessions, seqs }
}

/** Hold the next read handle until the returned gate resolves. */
function holdNextOpen(persistence: SessionPersistence): { entered: Promise<undefined>; release: () => void } {
  const open = persistence.open.bind(persistence)
  const entered = Promise.withResolvers<undefined>()
  const gate = Promise.withResolvers<undefined>()
  vi.spyOn(persistence, 'open').mockImplementationOnce(async (id, access, options) => {
    entered.resolve(undefined)
    await gate.promise
    return open(id, access, options)
  })
  return { entered: entered.promise, release: () => { gate.resolve(undefined) } }
}

describe('persistence source', () => {
  it('replaces changed history and headers, but writes only the suffix of an append', async () => {
    const original = await jsonlStore()
    const replacement = await jsonlStore()
    const indexPath = join(original.root, 'index.sqlite')
    await original.store('a', turns(0, 'lantern'))
    const first = await indexed(original.ctx.sessionPersistence, 2, indexPath)
    await first.source.update(stopped)
    const writes = vi.spyOn(IndexWriter.prototype, 'addEvent')
    await original.append('a', turns(6, 'tail'))
    await first.source.ensure('a')
    expect(writes.mock.calls.map(call => call[1])).toEqual([6, 7, 8, 9, 10, 11])
    first.source.close()
    await replacement.store('a', turns(0, 'lantern', 'tail'), { cwd: '/replacement' })
    const second = await indexed(replacement.ctx.sessionPersistence, 2, indexPath)
    await second.source.update(stopped)
    expect(second.db.prepare('SELECT cwd FROM sessions').get()?.cwd).toBe('/replacement')
  })

  it('keeps the old inherited text in a fork when only the parent is replaced', async () => {
    const original = await jsonlStore()
    const other = await jsonlStore()
    await original.store('parent', turns(0, 'lantern'), { createdAt: 3000 })
    await original.fork('fork', 'parent', 6, [])
    await other.store('parent', turns(0, 'beacon'), { createdAt: 3000 })
    const { source, db } = await indexed(original.ctx.sessionPersistence, 2)
    await source.update(stopped)
    const texts = () => db.prepare(`SELECT s.session_id, d.text FROM docs d JOIN paths p ON p.owner = d.owner AND d.seq < p.end_seq
      JOIN sessions s ON s.session_key = p.session_key WHERE d.seq = 3 ORDER BY s.session_id`).all()
    expect(texts()).toEqual([{ session_id: 'fork', text: 'lantern' }, { session_id: 'parent', text: 'lantern' }])
    const persistence = original.ctx.sessionPersistence
    const alternate = other.ctx.sessionPersistence
    vi.spyOn(persistence, 'stat').mockImplementationOnce((id, options) => alternate.stat(id, options))
    vi.spyOn(persistence, 'open').mockImplementationOnce((id, access, options) => alternate.open(id, access, options))
    await source.ensure('parent')
    expect(texts()).toEqual([{ session_id: 'fork', text: 'lantern' }, { session_id: 'parent', text: 'beacon' }])
  })

  it('discards a stopped writer’s unconfirmed tail even when storage reused those sequences', async () => {
    const s = await jsonlStore()
    const path = join(s.root, 'index.sqlite')
    await s.store('a', turns(0, 'anchor'))
    const first = await indexed(s.ctx.sessionPersistence, 1, path)
    for (const event of turns(6, 'ghost')) first.source.observe(s.live('a'), event)
    await first.source.update(stopped)
    first.source.close()
    await s.append('a', turns(6, 'survivor'))
    const next = await indexed(s.ctx.sessionPersistence, 1, path)
    expect(await next.source.update(stopped)).toEqual({ idle: true, complete: true })
    expect(next.db.prepare('SELECT text FROM docs WHERE seq = 9').get()?.text).toBe('survivor')
  })

  it('keeps the whole build slice pending when a SQLite write lock interrupts it', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'alpha'))
    await s.store('b', turns(0, 'bravo'))
    const path = join(s.root, 'index.sqlite')
    const { source, db, sessions } = await indexed(s.ctx.sessionPersistence, 2, path)
    db.exec('PRAGMA busy_timeout = 0')
    const locker = new DatabaseSync(path)
    try {
      locker.exec('BEGIN IMMEDIATE')
      await expect(source.update(stopped)).rejects.toThrow(/locked/)
    } finally {
      locker.close()
    }
    expect(await source.update(stopped)).toEqual({ idle: true, complete: true })
    expect(sessions()).toEqual(['a', 'b'])
  })

  it('reports a failed listing without claiming a total from an earlier listing', async () => {
    const s = await jsonlStore()
    const { source, clock } = await indexed(s.ctx.sessionPersistence, 1)
    await source.update(stopped)
    vi.spyOn(s.ctx.sessionPersistence, 'list').mockRejectedValue(new Error('offline'))
    clock.now = 10
    await source.update(stopped)
    await source.settled()
    expect(await source.update(stopped)).toEqual({ idle: true, complete: false, progress: { state: 'failed' } })
  })

  it('waits idle with incomplete coverage for unreadable revisions and missing live events', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'alpha'))
    const persistence = s.ctx.sessionPersistence
    const { source, clock } = await indexed(persistence, 1)
    const open = vi.spyOn(persistence, 'open').mockRejectedValueOnce(new Error('try later'))
    const failed = { idle: true, complete: false, progress: { state: 'failed', counts: { indexed: 0, total: 1 } } }
    expect(await source.update(stopped)).toEqual(failed)
    clock.now = 10
    await source.update(stopped)
    await source.settled()
    expect(await source.update(stopped)).toEqual(failed)
    expect(open).toHaveBeenCalledTimes(1)
    await s.append('a', turns(6, 'change'))
    source.flushed([SessionId('a')])
    expect(await source.update(stopped)).toEqual({ idle: true, complete: true })
    for (const event of turns(18, 'later')) source.observe(s.live('a'), event)
    expect(await source.update(stopped)).toMatchObject({ idle: true, complete: false, progress: { state: 'indexing' } })
    expect(await source.ensure('a')).toBe(false)
    await s.append('a', turns(12, 'gap'))
    expect(await source.update(stopped)).toEqual({ idle: true, complete: true })
  })

  it('clears failed coverage when a later listing no longer contains that Session', async () => {
    const s = await jsonlStore()
    await s.store('gone', turns(0, 'words'))
    const persistence = s.ctx.sessionPersistence
    const { source, clock } = await indexed(persistence, 1)
    vi.spyOn(persistence, 'open').mockRejectedValueOnce(new Error('temporarily offline'))
    expect(await source.update(stopped)).toMatchObject({ idle: true, complete: false })
    vi.spyOn(persistence, 'list').mockResolvedValue([])
    clock.now = 10
    await source.update(stopped)
    await source.settled()
    expect(await source.update(stopped)).toEqual({ idle: true, complete: true })
  })

  it('reports the build finished only when no listed Session is left to read', async () => {
    const s = await jsonlStore()
    await s.store('c', turns(0, 'charlie'), { createdAt: 1000 })
    await s.store('b', turns(0, 'bravo'), { createdAt: 2000 })
    await s.store('a', turns(0, 'alpha'), { createdAt: 3000 })
    const persistence = s.ctx.sessionPersistence
    const { source, clock, sessions } = await indexed(persistence, 1)
    expect(await source.update(stopped)).toEqual({ idle: false, complete: false, progress: { state: 'indexing', counts: { indexed: 1, total: 3 } } })
    // The next update lists again behind its slice; the listing returns while the slice reads `b`.
    const list = persistence.list.bind(persistence)
    const listGate = Promise.withResolvers<undefined>()
    vi.spyOn(persistence, 'list').mockImplementationOnce(async (options) => {
      const listed = await list(options)
      await listGate.promise
      return listed
    })
    const read = holdNextOpen(persistence)
    clock.now = 10
    const second = source.update(stopped)
    await read.entered
    listGate.resolve(undefined)
    await source.settled()
    read.release()
    expect(await second).toMatchObject({ idle: false, complete: false })
    // The listing still names `b`, but the completed point read leaves the next slice free for `c`.
    expect(await source.update(stopped)).toEqual({ idle: true, complete: true })
    expect(sessions()).toEqual(['a', 'b', 'c'])
  })

  it('keeps Sessions read while a background listing runs that its older snapshot lacks', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'alpha'))
    const persistence = s.ctx.sessionPersistence
    const { source, clock, sessions } = await indexed(persistence, 1)
    await source.update(stopped)
    // The next listing takes its snapshot before `b` exists and returns only after `b` was read.
    const list = persistence.list.bind(persistence)
    const listed = Promise.withResolvers<undefined>()
    const listGate = Promise.withResolvers<undefined>()
    vi.spyOn(persistence, 'list').mockImplementationOnce(async (options) => {
      const snapshot = await list(options)
      listed.resolve(undefined)
      await listGate.promise
      return snapshot
    })
    clock.now = 10
    await source.update(stopped)
    await listed.promise
    await s.store('b', turns(0, 'bravo'))
    source.flushed([SessionId('b')])
    await source.update(stopped)
    expect(sessions()).toEqual(['a', 'b'])
    listGate.resolve(undefined)
    await source.settled()
    expect(sessions()).toEqual(['a', 'b'])
    expect(await source.update(stopped)).toEqual({ idle: true, complete: true })
    expect(sessions()).toEqual(['a', 'b'])
  })

  it('keeps a Session removed while a background listing runs out of the build that listing queues', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'alpha'))
    await s.store('b', turns(0, 'bravo'))
    const persistence = s.ctx.sessionPersistence
    const { source, clock, sessions } = await indexed(persistence, 2)
    await source.update(stopped)
    await s.append('a', turns(6, 'more'))
    const list = persistence.list.bind(persistence)
    const listed = Promise.withResolvers<undefined>()
    const listGate = Promise.withResolvers<undefined>()
    vi.spyOn(persistence, 'list').mockImplementationOnce(async (options) => {
      const snapshot = await list(options)
      listed.resolve(undefined)
      await listGate.promise
      return snapshot
    })
    clock.now = 10
    await source.update(stopped)
    await listed.promise
    // The snapshot still lists `a` with a changed revision, but a point read found it removed.
    vi.spyOn(persistence, 'stat').mockResolvedValueOnce(undefined)
    await source.ensure('a')
    const open = vi.spyOn(persistence, 'open')
    listGate.resolve(undefined)
    await source.settled()
    expect(await source.update(stopped)).toEqual({ idle: true, complete: true })
    expect(open).not.toHaveBeenCalled()
    expect(sessions()).toEqual(['b'])
  })

  it('applies a single-Session query\'s live events after a build read of the same Session settles', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'alpha'))
    const persistence = s.ctx.sessionPersistence
    const { source, seqs } = await indexed(persistence, 1)
    const read = holdNextOpen(persistence)
    const building = source.update(stopped)
    await read.entered
    // The build is reading the stored log while the Session appends events persistence has not written.
    for (const event of turns(6, 'live words')) source.observe(s.live('a'), event)
    const statGate = Promise.withResolvers<undefined>()
    const originalStat = persistence.stat.bind(persistence)
    const stat = vi.spyOn(persistence, 'stat').mockImplementation(async (id, options) => {
      await statGate.promise
      return originalStat(id, options)
    })
    const ensured = source.ensure(SessionId('a'))
    // The query waits for the build read instead of reading the same Session beside it.
    expect(stat).not.toHaveBeenCalled()
    read.release()
    expect(await building).toMatchObject({ idle: false, complete: false })
    statGate.resolve(undefined)
    expect(await ensured).toBe(true)
    expect(seqs('a')).toEqual([2, 3, 8, 9])
  })

  it('stops a build slice before its next Session once the provider closes', async () => {
    const s = await jsonlStore()
    await s.store('c', turns(0, 'charlie'), { createdAt: 1000 })
    await s.store('b', turns(0, 'bravo'), { createdAt: 2000 })
    await s.store('a', turns(0, 'alpha'), { createdAt: 3000 })
    const persistence = s.ctx.sessionPersistence
    const { source, sessions } = await indexed(persistence, 3)
    let closed = false
    const open = persistence.open.bind(persistence)
    vi.spyOn(persistence, 'open').mockImplementation(async (id, access, options) => {
      closed = true
      return open(id, access, options)
    })
    await source.update(() => closed)
    expect(sessions()).toEqual(['a'])
  })

  it('keeps notifications received during a point read and retries interrupted reads', async () => {
    const s = await jsonlStore()
    const persistence = s.ctx.sessionPersistence
    const { source } = await indexed(persistence, 1)
    await source.update(stopped)
    const id = SessionId('changed')
    const stat = vi.spyOn(persistence, 'stat').mockImplementationOnce(async () => {
      source.flushed([id])
      return undefined
    }).mockRejectedValueOnce(new Error('interrupted'))
    source.flushed([id])
    expect((await source.update(stopped)).idle).toBe(false)
    await expect(source.update(stopped)).rejects.toThrow('interrupted')
    expect((await source.update(stopped)).complete).toBe(true)
    expect(stat).toHaveBeenCalledTimes(3)
  })

  it('checks only one configured slice of changed ids per update', async () => {
    const s = await jsonlStore()
    const persistence = s.ctx.sessionPersistence
    const { source } = await indexed(persistence, 2)
    await source.update(stopped)
    const stat = vi.spyOn(persistence, 'stat')
    source.flushed(['a', 'b', 'c'].map(SessionId))
    expect((await source.update(stopped)).idle).toBe(false)
    expect(stat).toHaveBeenCalledTimes(2)
    expect((await source.update(stopped)).complete).toBe(true)
    expect(stat).toHaveBeenCalledTimes(3)
  })

  it('skips live and stored work consumed by an overlapping targeted query', async () => {
    const s = await jsonlStore()
    await s.store('live', turns(0, 'first'))
    const persistence = s.ctx.sessionPersistence
    const { source, seqs } = await indexed(persistence, 3)
    await source.update(stopped)
    for (const event of turns(6, 'next')) source.observe(s.live('live'), event)
    const writing = source.ensure(SessionId('live'))
    await Promise.all([writing, source.update(stopped)])
    expect(seqs('live')).toEqual([2, 3, 8, 9])
    source.flushed(['a', 'b', 'c'].map(SessionId))
    let halt = false
    const stat = vi.spyOn(persistence, 'stat').mockImplementation(async (id) => {
      if (id === 'b') halt = true
      return undefined
    })
    const pending = source.update(() => halt)
    await source.ensure(SessionId('a'))
    await pending
    expect(stat).toHaveBeenCalledTimes(2)
    expect((await source.update(stopped)).complete).toBe(true)
    expect(stat).toHaveBeenCalledTimes(3)
  })

  it('handles deleted pending Sessions, stops readDropped on close, and aborts active-search background scans cleanly', async () => {
    const s = await jsonlStore()
    await s.store('c', turns(0, 'charlie'), { createdAt: 1000 })
    await s.store('b', turns(0, 'bravo'), { createdAt: 2000 })
    await s.store('a', turns(0, 'alpha'), { createdAt: 3000 })
    const persistence = s.ctx.sessionPersistence
    const { source, db, writer, clock, sessions } = await indexed(persistence, 1)
    // Initial update lists a, b, c and indexes a; b and c stay in pending.
    expect(await source.update(stopped)).toMatchObject({ idle: false, complete: false })
    vi.spyOn(persistence, 'stat').mockResolvedValueOnce(undefined)
    source.flushed([SessionId('b')])
    expect(await source.update(stopped)).toEqual({ idle: true, complete: true })
    expect(sessions()).toEqual(['a', 'c'])

    // Concurrent ensure() consumes a dropped id while readDropped is queued, and stopped() halts remaining dropped items.
    await s.store('d', turns(0, 'delta'), { createdAt: 4000 })
    await s.store('e', turns(0, 'echo'), { createdAt: 5000 })
    await s.store('f', turns(0, 'foxtrot'), { createdAt: 6000 })
    source.flushed(['d', 'e', 'f'].map(SessionId))
    let halt = false
    const originalStat = persistence.stat.bind(persistence)
    const statGate = Promise.withResolvers<undefined>()
    const statEntered = Promise.withResolvers<undefined>()
    vi.spyOn(persistence, 'stat').mockImplementationOnce(async (id, options) => {
      statEntered.resolve(undefined)
      const res = await originalStat(id, options)
      await statGate.promise
      return res
    })
    // Queue another dropped item and consume it via ensure() before readDropped reaches it.
    const running = source.update(() => halt)
    await statEntered.promise
    const ensured = source.ensure(SessionId('e'))
    vi.spyOn(persistence, 'stat').mockImplementationOnce(async (id, options) => {
      halt = true
      return originalStat(id, options)
    })
    statGate.resolve(undefined)
    await running
    await ensured

    // Active-search refresh triggers a stoppable background list whose abort on close is ignored.
    vi.spyOn(persistence, 'list').mockImplementationOnce(options => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => { reject(new Error('scan aborted')) }, { once: true })
    }))
    clock.now = 10_000
    expect(await source.update(stopped, true)).toMatchObject({ idle: true, complete: false })
    source.close()
    await source.settled()

    // A flush notification arriving while list() is in flight prevents a stale listing from evicting that Session.
    source.attach(db, writer)
    source.flushed([SessionId('mid-list')])
    await source.update(stopped)
    vi.spyOn(persistence, 'list').mockImplementationOnce(async () => {
      await s.store('mid-list', turns(0, 'midway'))
      source.flushed([SessionId('mid-list')])
      return []
    })
    clock.now = 20_000
    await source.update(stopped)
    await source.settled()
    expect((await source.update(stopped)).complete).toBe(true)
    expect(sessions()).toContain('mid-list')
  })

  it('drops the kept log of a Session removed while it is indexed in part', async () => {
    const s = await jsonlStore()
    await s.store('long', turns(0, 'alpha', 'bravo', 'charlie', 'delta'))
    const persistence = s.ctx.sessionPersistence
    // A zero budget indexes one event per update.
    const { source, sessions, seqs } = await indexed(persistence, 1, ':memory:', 0)
    for (let slice = 0; slice < 4; slice += 1) {
      expect(await source.update(stopped)).toMatchObject({ idle: false, complete: false })
    }
    expect(seqs('long')).toEqual([2, 3])
    vi.spyOn(persistence, 'stat').mockResolvedValueOnce(undefined)
    source.flushed([SessionId('long')])
    expect(await source.update(stopped)).toEqual({ idle: true, complete: true })
    expect(sessions()).toEqual([])
  })

  it('shares the indexing time of one update across the Sessions it reads and stops after the event that spent it', async () => {
    const s = await jsonlStore()
    // Each turn holds six events, with its prompt at seq 6n + 2 and its reply at 6n + 3.
    await s.store('long', turns(0, 'alpha', 'bravo', 'charlie', 'delta'))
    await s.store('newer', turns(0, 'echo'), { createdAt: 2000 })
    const { source, clock, seqs } = await indexed(s.ctx.sessionPersistence, 2, ':memory:', 24)
    // Every clock read advances 1 ms: indexing `newer` took 7 ms, which leaves 17 events of `long` in this update.
    clock.step = 1
    expect(await source.update(stopped)).toMatchObject({ idle: false, complete: false })
    expect(seqs('newer')).toEqual([2, 3])
    expect(seqs('long')).toEqual([2, 3, 8, 9, 14, 15])
  })
})
