/** Ownership of a search index across provider instances. @module */
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ids, jsonlStore, turns } from './fixtures.ts'

describe('index ownership', () => {
  it('retries release of a locked writer registration after concurrent closes fail', async () => {
    const s = await jsonlStore()
    const search = await s.mount()
    await ids(search, { query: 'start' })
    const locker = new DatabaseSync(join(s.root, 'index.sqlite'))
    try {
      locker.exec('BEGIN IMMEDIATE')
      const outcomes = await Promise.allSettled([search.close(), search.close()])
      expect(outcomes.map(outcome => outcome.status)).toEqual(['rejected', 'rejected'])
    } finally {
      locker.exec('ROLLBACK')
      locker.close()
    }
    await search.close()
    const next = await s.mount({ maxMessageBytes: 6 })
    expect(await ids(next, { query: 'start' })).toEqual([])
  }, 15_000)

  it('preserves an older schema while it has a running writer and recovers after that process exits', async () => {
    const s = await jsonlStore()
    const index = new DatabaseSync(join(s.root, 'index.sqlite'))
    try {
      index.exec('PRAGMA application_id = 0x44534853; PRAGMA user_version = 1; CREATE TABLE writers (instance TEXT PRIMARY KEY, pid INTEGER NOT NULL)')
      index.prepare("INSERT INTO writers VALUES ('old', ?)").run(process.pid)
      const search = await s.mount()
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
    const s = await jsonlStore()
    await s.store('a', turns(0, 'needle'))
    const short = await s.mount({ maxMessageBytes: 6 })
    expect(await ids(short, { query: 'needle' })).toEqual(['a'])
    const full = await s.mount({ maxMessageBytes: 0 })
    await expect(full.search({ query: 'needle' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INDEX_FAILED' })
    await s.append('a', turns(6, 'longer lantern'))
    expect(await ids(short, { query: 'lantern' })).toEqual([])
    await short.close()
    expect(await ids(full, { query: 'lantern' })).toEqual(['a'])
  })
})
