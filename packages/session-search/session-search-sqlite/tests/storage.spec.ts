/** Index file size: the journal limit and the return of space freed by forgotten Sessions. @module */
import { randomBytes } from 'node:crypto'
import { statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { readOne } from '../src/rows.ts'
import { ids, jsonlStore, turns } from './fixtures.ts'

const pragma = (path: string, name: string): number => {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return readOne(db.prepare(`PRAGMA ${name}`).get(), { [name]: 'int' } as const)[name] as number
  } finally {
    db.close()
  }
}

/** Random text per Session, so neither compression nor shared trigrams keep the index small. */
const bulky = (id: string): ReturnType<typeof turns> => turns(0, ...Array.from({ length: 6 }, (_, turn) =>
  `${id} reply ${turn} ${randomBytes(20_000).toString('base64')}`))

describe('index file size', () => {
  it('creates the index with incremental auto-vacuum', async () => {
    const s = await jsonlStore()
    await s.store('a', bulky('a'))
    const search = await s.mount()
    expect(await ids(search, { query: 'reply' })).toEqual(['a'])
    expect(pragma(join(s.root, 'index.sqlite'), 'auto_vacuum')).toBe(2)
  })

  it('keeps the WAL near its 4 MiB cap during a large build and returns space freed by deleted Sessions across later updates', async () => {
    const s = await jsonlStore()
    // Enough text that the freed pages need more than one reclaim pass.
    const all = Array.from({ length: 48 }, (_, i) => `s${String(i).padStart(2, '0')}`)
    for (const id of all) await s.store(id, bulky(id))
    const search = await s.mount({ buildSessions: 64, buildSliceMs: 60_000 })
    expect(await ids(search, { query: 'reply', limit: 100 })).toHaveLength(all.length)
    const path = join(s.root, 'index.sqlite')
    const built = pragma(path, 'page_count')
    // Checkpoints every 256 pages and truncation to the journal limit keep the WAL within one transaction of 4 MiB;
    // with SQLite's defaults, a WAL this build writes would grow to about the size of the index.
    expect(built * 16_384).toBeGreaterThan(12 * 1024 * 1024)
    expect(statSync(`${path}-wal`).size).toBeLessThan(8 * 1024 * 1024)

    // A batch deletion: each removal reaches the index through the coalesced persistence notification.
    const persistence = s.ctx.sessionPersistence
    for (const id of all.slice(4)) await (await persistence.reserveDeletion(SessionId(id))).delete()
    await persistence.flush()
    expect(await ids(search, { query: 'reply', limit: 100 })).toEqual(all.slice(0, 4).reverse())
    // Paced background passes return freed pages until fewer than 256 remain for reuse.
    await vi.waitFor(() => { expect(pragma(path, 'freelist_count')).toBeLessThan(256) }, { timeout: 10_000 })
    const kept = pragma(path, 'page_count')
    expect(kept + pragma(path, 'freelist_count')).toBeLessThan(built)
    // At least two passes of 256 pages ran, the second from a paced background slice.
    expect(built - kept).toBeGreaterThanOrEqual(512)
  }, 30_000)
})
