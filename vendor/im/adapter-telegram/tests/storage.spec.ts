import { describe, expect, it } from 'vitest'
import { MemoryTelegramStore, type TelegramGrant, type TelegramStore, TelegramStorage } from '@deepseek-ai/cordis-plugin-im-adapter-telegram'

const limits = { peers: 2, callbacks: 2 }
const int = (value: number) => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setInt32(0, value, true)
  return bytes
}

/** A store that records every write. */
class RecordingStore extends MemoryTelegramStore {
  readonly writes: string[] = []
  override async writeGrant(account: string, grant: TelegramGrant | undefined) {
    this.writes.push(`grant:${grant ? Object.keys(grant.keys).join(',') : '-'}`)
    await super.writeGrant(account, grant)
  }

  override async writeState(...args: Parameters<TelegramStore['writeState']>) {
    this.writes.push(`state:${args[1]}`)
    await super.writeState(...args)
  }
}

describe('telegram storage', () => {
  it('writes the grant through on every auth key and grant kv change', async () => {
    const store = new RecordingStore()
    const storage = new TelegramStorage(store, 'telegram:1', limits)
    await storage.load()
    expect(storage.authorized).toBe(false)
    storage.authKeys.set(2, new Uint8Array([1, 2, 3]))
    storage.kv.set('current_user', new Uint8Array([9]))
    storage.kv.set('updates_pts', int(10))
    await storage.flush()
    expect([...store.writes].sort()).toEqual(['grant:2', 'grant:2', 'state:cursors'])
    expect(await store.readGrant('telegram:1')).toEqual({ v: 1, keys: { 2: 'AQID' }, kv: { current_user: 'CQ==' } })
    expect(await store.readState('telegram:1', 'cursors')).toEqual({ updates_pts: 10 })
  })

  it('loads the state only under a stored grant', async () => {
    const store = new MemoryTelegramStore()
    await store.writeState('telegram:1', 'cursors', { updates_pts: 5 })
    const orphan = new TelegramStorage(store, 'telegram:1', limits)
    await orphan.load()
    expect(orphan.kv.get('updates_pts')).toBeNull()

    await store.writeGrant('telegram:1', { v: 1, keys: { 4: 'AQID' }, kv: { dc_main: 'AA==' } })
    const storage = new TelegramStorage(store, 'telegram:1', limits)
    await storage.load()
    expect(storage.authorized).toBe(true)
    expect(storage.authKeys.get(4)).toEqual(new Uint8Array([1, 2, 3]))
    expect(storage.kv.get('dc_main')).toEqual(new Uint8Array([0]))
    expect(storage.kv.get('updates_pts')).toEqual(int(5))
  })

  it('keeps the most recent peers and callbacks within the limits', async () => {
    const store = new MemoryTelegramStore()
    const storage = new TelegramStorage(store, 'telegram:1', limits)
    await storage.load()
    for (const id of [1, 2, 3]) {
      storage.peers.store({ id, accessHash: String(id), isMin: false, usernames: [`u${id}`], updated: id, complete: new Uint8Array([id]) })
    }
    await storage.flush()
    expect(Object.keys((await store.readState('telegram:1', 'peers'))!)).toEqual(['2', '3'])
    await storage.rememberCallbacks({ '~a': { id: 'a' } }, 1)
    await storage.rememberCallbacks({ '~b': { id: 'b', data: 'x' } }, 2)
    await storage.rememberCallbacks({ '~c': { id: 'c' } }, 3)
    expect(storage.callback('~a')).toBeUndefined()
    expect(storage.callback('~b')).toEqual({ id: 'b', data: 'x', time: 2 })
    expect(Object.keys((await store.readState('telegram:1', 'callbacks'))!).sort()).toEqual(['~b', '~c'])
  })

  it('restores peers and callbacks from the store', async () => {
    const store = new MemoryTelegramStore()
    await store.writeGrant('telegram:1', { v: 1, keys: { 2: 'AQ==' }, kv: {} })
    await store.writeState('telegram:1', 'peers', { 5: { id: 5, accessHash: '77', isMin: false, usernames: ['ann'], updated: 1, phone: '1', complete: 'AQ==' } })
    await store.writeState('telegram:1', 'callbacks', { '~k': { id: 'k', time: 1 } })
    const storage = new TelegramStorage(store, 'telegram:1', limits)
    await storage.load()
    expect(storage.peers.getByUsername('ann')).toMatchObject({ id: 5, accessHash: '77', phone: '1' })
    expect(storage.callback('~k')).toEqual({ id: 'k', time: 1 })
  })

  it('forgets everything on reset', async () => {
    const store = new MemoryTelegramStore()
    await store.writeGrant('telegram:1', { v: 1, keys: { 2: 'AQ==' }, kv: {} })
    const storage = new TelegramStorage(store, 'telegram:1', limits)
    await storage.load()
    await storage.reset()
    expect(storage.authorized).toBe(false)
    expect(await store.readGrant('telegram:1')).toBeUndefined()
    expect(await store.readState('telegram:1', 'cursors')).toEqual({})
  })

  it('serializes grant writes in order', async () => {
    const order: string[] = []
    const store = new MemoryTelegramStore()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const slow: TelegramStore = {
      ...store,
      readGrant: account => store.readGrant(account),
      readState: (account, table) => store.readState(account, table),
      writeState: (account, table, value) => store.writeState(account, table, value),
      writeGrant: async (account, grant) => {
        if (!order.length) await gate
        order.push(Object.keys(grant?.keys ?? {}).join(','))
        await store.writeGrant(account, grant)
      },
    }
    const storage = new TelegramStorage(slow, 'telegram:1', limits)
    const first = storage.authKeys.set(1, new Uint8Array([1]))
    const second = storage.authKeys.set(2, new Uint8Array([2]))
    release()
    await Promise.all([first, second])
    expect(order).toEqual(['1', '1,2'])
  })

  it('retries load() after an initial transient read failure', async () => {
    const inner = new MemoryTelegramStore()
    await inner.writeGrant('telegram:1', { v: 1, keys: { 2: 'AQID' }, kv: {} })
    await inner.writeState('telegram:1', 'cursors', { updates_pts: 9 })
    let failOnce = true
    const flaky: TelegramStore = {
      readGrant: async (account) => {
        if (failOnce) {
          failOnce = false
          throw new Error('transient read error')
        }
        return inner.readGrant(account)
      },
      writeGrant: (account, grant) => inner.writeGrant(account, grant),
      readState: (account, table) => inner.readState(account, table),
      writeState: (account, table, value) => inner.writeState(account, table, value),
    }
    const storage = new TelegramStorage(flaky, 'telegram:1', limits)
    await expect(storage.load()).rejects.toThrow('transient read error')
    expect(storage.authorized).toBe(false)
    await storage.load()
    expect(storage.authorized).toBe(true)
    expect(storage.kv.get('updates_pts')).toEqual(int(9))
  })

  it('retains dirty flags when flush() fails partway so a later flush persists every table', async () => {
    const inner = new MemoryTelegramStore()
    let failCursors = true
    const flaky: TelegramStore = {
      readGrant: account => inner.readGrant(account),
      writeGrant: (account, grant) => inner.writeGrant(account, grant),
      readState: (account, table) => inner.readState(account, table),
      writeState: async (account, table, value) => {
        if (table === 'cursors' && failCursors) {
          failCursors = false
          throw new Error('disk busy')
        }
        await inner.writeState(account, table, value)
      },
    }
    const storage = new TelegramStorage(flaky, 'telegram:1', limits)
    await storage.load()
    storage.kv.set('updates_pts', int(12))
    storage.peers.store({ id: 7, accessHash: '7', isMin: false, usernames: ['u7'], updated: 7, complete: new Uint8Array([7]) })
    await expect(storage.flush()).rejects.toThrow('disk busy')
    expect(await inner.readState('telegram:1', 'cursors')).toBeUndefined()
    expect(await inner.readState('telegram:1', 'peers')).toBeUndefined()

    await storage.flush()
    expect(await inner.readState('telegram:1', 'cursors')).toEqual({ updates_pts: 12 })
    expect(Object.keys((await inner.readState('telegram:1', 'peers'))!)).toEqual(['7'])
  })

  it('serializes rememberCallbacks() and flush() so an older snapshot never overwrites a newer callback', async () => {
    const inner = new MemoryTelegramStore()
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let cbWrites = 0
    const slow: TelegramStore = {
      readGrant: account => inner.readGrant(account),
      writeGrant: (account, grant) => inner.writeGrant(account, grant),
      readState: (account, table) => inner.readState(account, table),
      writeState: async (account, table, value) => {
        if (table === 'callbacks' && cbWrites++ === 0) await firstGate
        await inner.writeState(account, table, value)
      },
    }
    const storage = new TelegramStorage(slow, 'telegram:1', { peers: 2, callbacks: 5 })
    await storage.load()
    const first = storage.rememberCallbacks({ '~a': { id: 'a' } }, 1)
    const second = storage.rememberCallbacks({ '~b': { id: 'b' } }, 2)
    releaseFirst()
    await Promise.all([first, second])
    expect(Object.keys((await inner.readState('telegram:1', 'callbacks'))!).sort()).toEqual(['~a', '~b'])
  })
})
