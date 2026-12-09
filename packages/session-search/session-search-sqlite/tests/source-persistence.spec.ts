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

/** A persistence source over an in-memory index whose clock the spec advances. */
async function indexed(persistence: SessionPersistence, buildSessions: number, indexPath = ':memory:') {
  const clock = { now: 0 }
  const source = new PersistenceSource(EXTRACTION, {
    persistence,
    refreshIntervalMs: 10,
    buildSessions,
    onPending: () => undefined,
    logger: { warn: () => undefined },
    now: () => clock.now,
  })
  const db = await openSearchDatabase(indexPath, 'delete', new SearchSqlFiles())
  onTestFinished(() => { db.close() })
  source.attach(db, new IndexWriter(db, new TextFolder()))
  const sessions = (): string[] => readRows(db.prepare('SELECT session_id FROM sessions ORDER BY session_id').all(), { session_id: 'text' })
    .map(row => row.session_id)
  const seqs = (sessionId: string): number[] => readRows(db.prepare(`SELECT d.seq FROM docs AS d JOIN sessions AS s ON s.session_key = d.owner
    WHERE s.session_id = ? ORDER BY d.seq`).all(sessionId), { seq: 'int' }).map(row => row.seq)
  return { source, db, clock, sessions, seqs }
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

  it('waits idle with incomplete coverage for unreadable revisions and missing live events', async () => {
    const s = await jsonlStore()
    await s.store('a', turns(0, 'alpha'))
    const persistence = s.ctx.sessionPersistence
    const { source, clock } = await indexed(persistence, 1)
    vi.spyOn(persistence, 'open').mockRejectedValueOnce(new Error('try later'))
    expect(await source.update(stopped)).toEqual({ idle: true, complete: false })
    clock.now = 10
    await source.update(stopped)
    await source.settled()
    expect(await source.update(stopped)).toEqual({ idle: true, complete: true })
    for (const event of turns(12, 'later')) source.observe(s.live('a'), event)
    expect(await source.update(stopped)).toEqual({ idle: true, complete: false })
    expect(await source.ensure('a')).toBe(false)
    await s.append('a', turns(6, 'gap'))
    expect(await source.update(stopped)).toEqual({ idle: true, complete: true })
  })

  it('clears failed coverage when a later listing no longer contains that Session', async () => {
    const s = await jsonlStore()
    await s.store('gone', turns(0, 'words'))
    const persistence = s.ctx.sessionPersistence
    const { source, clock } = await indexed(persistence, 1)
    vi.spyOn(persistence, 'open').mockRejectedValueOnce(new Error('temporarily offline'))
    expect(await source.update(stopped)).toEqual({ idle: true, complete: false })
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
    expect(await source.update(stopped)).toEqual({ idle: false, complete: false })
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
    expect(await second).toEqual({ idle: false, complete: false })
    // The listing still names `b`, which the slice has read since; `c` is left.
    expect(await source.update(stopped)).toEqual({ idle: false, complete: false })
    expect(await source.update(stopped)).toEqual({ idle: true, complete: true })
    expect(sessions()).toEqual(['a', 'b', 'c'])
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
    expect(await building).toEqual({ idle: false, complete: false })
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
})
