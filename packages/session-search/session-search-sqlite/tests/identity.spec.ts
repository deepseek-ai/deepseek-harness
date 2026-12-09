/** Ownership of a search index across provider instances and Session store replacements. @module */
import { DatabaseSync } from 'node:sqlite'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assistant, ids, sessionStore } from './fixtures.ts'

describe('index ownership', () => {
  it('shares the same attached file before and after its first Session arrives', async () => {
    const store = await sessionStore()
    const path = join(store.root, 'empty.sqlite')
    const db = new DatabaseSync(path)
    try {
      db.exec(await readFile(new URL('../../../session/session-persistence-sqlite/resources/sql/schema/v3.sql', import.meta.url), 'utf8'))
      db.exec('PRAGMA application_id = 0x44535043')
      const first = await store.mount({ persistencePath: path })
      expect(await ids(first, { query: 'needle' })).toEqual([])
      db.exec("INSERT INTO segments (segment_uuid, parent_id, base_seq) VALUES ('first', NULL, 0)")
      db.prepare("INSERT INTO sessions (session_id, header, head_segment_id, inherited_count) VALUES ('s', ?, last_insert_rowid(), 0)")
        .run(JSON.stringify({ createdAt: 1 }))
      db.prepare(`INSERT INTO events (segment_id, seq, type, time, codec, data)
        SELECT head_segment_id, 0, 'assistant/message', 0, 0, ? FROM sessions WHERE session_id = 's'`).run(JSON.stringify(assistant('needle')))
      const peer = await store.mount({ persistencePath: path })
      expect(await ids(peer, { query: 'needle' })).toEqual(['s'])
    } finally {
      db.close()
    }
  })

  it('rebuilds after a divergent backup replaces the store between runs', async () => {
    const store = await sessionStore()
    store.session({ id: 'a' })
    const path = join(store.root, 'active.sqlite')
    const backup = join(store.root, 'backup.sqlite')
    store.db.prepare('VACUUM INTO ?').run(path)
    store.events('a', [{ seq: 0, type: 'assistant/message', data: assistant('beacon') }])
    store.db.prepare('VACUUM INTO ?').run(backup)
    const active = new DatabaseSync(path)
    active.prepare(`INSERT INTO events (segment_id, seq, type, time, codec, data)
      SELECT head_segment_id, 0, 'assistant/message', 0, 0, ? FROM sessions WHERE session_id = 'a'`).run(JSON.stringify(assistant('lantern')))
    active.close()
    const first = await store.mount({ persistencePath: path })
    expect(await ids(first, { query: 'lantern' })).toEqual(['a'])
    await first.close()
    await rename(backup, path)
    const second = await store.mount({ persistencePath: path })
    expect(await ids(second, { query: 'beacon' })).toEqual(['a'])
    expect(await ids(second, { query: 'lantern' })).toEqual([])
  })

  it('rebuilds an attached store when an in-place rollback moves its last event behind the cursor', async () => {
    const store = await sessionStore()
    store.session({ id: 'a' })
    const path = join(store.root, 'active.sqlite')
    const earlier = join(store.root, 'earlier.sqlite')
    store.db.prepare('VACUUM INTO ?').run(earlier)
    store.events('a', [{ seq: 0, type: 'assistant/message', data: assistant('lantern') }])
    store.db.prepare('VACUUM INTO ?').run(path)
    const first = await store.mount({ persistencePath: path })
    expect(await ids(first, { query: 'lantern' })).toEqual(['a'])
    await first.close()
    await writeFile(path, await readFile(earlier))
    const second = await store.mount({ persistencePath: path })
    expect(await ids(second, { query: 'lantern' })).toEqual([])
  })

  it('retries release of a locked writer registration after concurrent closes fail', async () => {
    const store = await sessionStore()
    const search = await store.mount()
    await ids(search, { query: 'start' })
    const locker = new DatabaseSync(join(store.root, 'search.sqlite'))
    try {
      locker.exec('BEGIN IMMEDIATE')
      const outcomes = await Promise.allSettled([search.close(), search.close()])
      expect(outcomes.map(outcome => outcome.status)).toEqual(['rejected', 'rejected'])
    } finally {
      locker.exec('ROLLBACK')
      locker.close()
    }
    await search.close()
    const next = await store.mount({ maxMessageBytes: 6 })
    expect(await ids(next, { query: 'start' })).toEqual([])
  }, 15_000)

  it('preserves an older schema while it has a running writer and recovers after that process exits', async () => {
    const store = await sessionStore()
    const index = new DatabaseSync(join(store.root, 'search.sqlite'))
    try {
      index.exec('PRAGMA application_id = 0x44534853; PRAGMA user_version = 1; CREATE TABLE writers (instance TEXT PRIMARY KEY, pid INTEGER NOT NULL)')
      index.prepare("INSERT INTO writers VALUES ('old', ?)").run(process.pid)
      const search = await store.mount()
      await expect(search.search({ query: 'needle' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INDEX_FAILED' })
      expect(index.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 })
      index.prepare('UPDATE writers SET pid = ?').run(2 ** 31 - 1)
      expect(await ids(search, { query: 'needle' })).toEqual([])
      expect(index.prepare('PRAGMA user_version').get()).toEqual({ user_version: 2 })
    } finally {
      index.close()
    }
  })

  it('refuses to rebuild an index while another provider uses incompatible extraction options', async () => {
    const store = await sessionStore()
    store.session({ id: 'a' })
    store.events('a', [{ seq: 0, type: 'assistant/message', data: assistant('needle') }])
    const short = await store.mount({ maxMessageBytes: 6 })
    expect(await ids(short, { query: 'needle' })).toEqual(['a'])
    const full = await store.mount({ maxMessageBytes: 0 })
    await expect(full.search({ query: 'needle' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INDEX_FAILED' })
    store.events('a', [{ seq: 1, type: 'assistant/message', data: assistant('longer lantern') }])
    expect(await ids(short, { query: 'lantern' })).toEqual([])
    await short.close()
    expect(await ids(full, { query: 'lantern' })).toEqual(['a'])
  })
})
