/** Index file size: the journal limit and the return of space freed by forgotten Sessions. @module */
import { randomBytes } from 'node:crypto'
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
  it('creates the index with incremental auto-vacuum and bounds its journal', async () => {
    const s = await jsonlStore()
    await s.store('a', bulky('a'))
    const search = await s.mount()
    expect(await ids(search, { query: 'reply' })).toEqual(['a'])
    // INCREMENTAL is stored in the file header; the journal limit and checkpoint interval belong to the provider's connection.
    expect(pragma(join(s.root, 'index.sqlite'), 'auto_vacuum')).toBe(2)
  })

  it('returns space freed by deleted Sessions to the file system across later updates', async () => {
    const s = await jsonlStore()
    // Enough text that the freed pages need more than one reclaim pass.
    const all = Array.from({ length: 48 }, (_, i) => `s${String(i).padStart(2, '0')}`)
    for (const id of all) await s.store(id, bulky(id))
    const search = await s.mount({ buildSessions: 64 })
    expect(await ids(search, { query: 'reply', limit: 100 })).toHaveLength(all.length)
    const path = join(s.root, 'index.sqlite')
    const built = pragma(path, 'page_count')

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
