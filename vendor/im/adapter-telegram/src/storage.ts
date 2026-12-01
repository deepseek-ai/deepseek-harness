/**
 * Durable state of a Telegram account, split by what losing it means.
 *
 * mtcute keeps its session in four repositories (`authKeys`, `kv`, `peers`, `refMessages`). This module holds all of
 * them in memory and persists two subsets through an injected {@link TelegramStore}:
 *
 * - The **grant** — the permanent authorization key of every data center the account has used, plus the `kv` entries
 *   that only make sense with those keys (`dc_main`, `dc_media`, `current_user`). Losing it means logging in again,
 *   so it is a secret, and it is written through immediately on every change (mtcute requires auth keys to be durable
 *   before it uses them).
 * - The **state** tables — the update cursors (`updates_pts`, `updates_qts`, `updates_date`, `updates_seq`,
 *   `updates_channel:<id>`), the peer cache (access hashes) and the callback-data table of this adapter. They are
 *   rebuilt by the platform when lost (a lost cursor only skips the updates missed while offline), so they are written
 *   when mtcute calls `save()` and on {@link TelegramStorage.flush}.
 *
 * Temporary auth keys and future salts stay in memory. A stored state is only loaded together with the grant it was
 * written under: without a grant the cursors belong to an authorization that no longer exists and are discarded.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-telegram/storage
 */

import type { Context } from '@deepseek-ai/cordis'
import {
  type IPeersRepository, type ITelegramStorageProvider, MemoryAuthKeysRepository, MemoryKeyValueRepository,
  MemoryPeersRepository, MemoryRefMessagesRepository, MemoryStorageDriver,
} from '@mtcute/core'

/**
 * Secret part of one account's session, as a JSON value: base64 bytes keyed by data center (`keys`) and by mtcute
 * key-value name (`kv`).
 */
export interface TelegramGrant {
  /** Format version of this record. */
  v: 1
  /** Permanent authorization key per data center id. */
  keys: Record<string, string>
  /** `dc_main`, `dc_media` and `current_user`, in mtcute's own binary encoding. */
  kv: Record<string, string>
}

/** One cached peer, as {@link IPeersRepository.PeerInfo} with its serialized TL object in base64. */
export interface TelegramPeerRecord {
  id: number
  accessHash: string
  isMin: boolean
  usernames: string[]
  updated: number
  phone?: string
  /** Base64 of the serialized `User` / `Chat` TL object. */
  complete: string
}

/** One long button callback: the button id and payload a hashed `callback_data` stands for. */
export interface TelegramCallbackRecord {
  id: string
  data?: string
  /** Millisecond timestamp of the last publication that used it (eviction order). */
  time: number
}

/** The persisted tables of one account. */
export interface TelegramStateTables {
  /** Update cursors; values are the integers mtcute stored. */
  cursors: Record<string, number>
  /** Peer cache keyed by marked peer id. */
  peers: Record<string, TelegramPeerRecord>
  /** Hashed `callback_data` keys of long button ids. */
  callbacks: Record<string, TelegramCallbackRecord>
}

export type TelegramStateTable = keyof TelegramStateTables

/**
 * Where a Telegram account keeps its session: the `telegram-store` service the adapter requires. {@link MemoryStore}
 * provides one that keeps nothing across restarts.
 *
 * Implementations must persist a {@link writeGrant} before the returned promise resolves.
 */
export interface TelegramStore {
  /**
   * @param account - the configured bot id (`telegram:<id>`).
   * @returns the stored grant, or `undefined` when none is stored.
   */
  readGrant(account: string): Promise<TelegramGrant | undefined>
  /**
   * Store (or with `undefined` remove) the grant of an account; durable when the promise resolves.
   *
   * @param account - the configured bot id.
   * @param grant - the new grant, `undefined` to delete it.
   */
  writeGrant(account: string, grant: TelegramGrant | undefined): Promise<void>
  /**
   * @param account - the configured bot id.
   * @param table - the table to read.
   * @returns the stored table, or `undefined` when none is stored.
   */
  readState<T extends TelegramStateTable>(account: string, table: T): Promise<TelegramStateTables[T] | undefined>
  /**
   * Replace one table of an account.
   *
   * @param account - the configured bot id.
   * @param table - the table to write.
   * @param value - its new content.
   */
  writeState<T extends TelegramStateTable>(account: string, table: T, value: TelegramStateTables[T]): Promise<void>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    'telegram-store': TelegramStore
  }
}

/** A process-local {@link TelegramStore}: nothing survives a restart. */
export class MemoryTelegramStore implements TelegramStore {
  private readonly grants = new Map<string, TelegramGrant>()
  private readonly tables = new Map<string, unknown>()

  async readGrant(account: string): Promise<TelegramGrant | undefined> {
    return structuredClone(this.grants.get(account))
  }

  async writeGrant(account: string, grant: TelegramGrant | undefined): Promise<void> {
    if (grant) this.grants.set(account, structuredClone(grant))
    else this.grants.delete(account)
  }

  async readState<T extends TelegramStateTable>(account: string, table: T): Promise<TelegramStateTables[T] | undefined> {
    return structuredClone(this.tables.get(`${account}\u0000${table}`) as TelegramStateTables[T] | undefined)
  }

  async writeState<T extends TelegramStateTable>(account: string, table: T, value: TelegramStateTables[T]): Promise<void> {
    this.tables.set(`${account}\u0000${table}`, structuredClone(value))
  }
}

/**
 * Plugin providing a {@link MemoryTelegramStore} as `telegram-store`, for deployments without durable storage and
 * for tests. Every restart then logs in again; a bot that restarts often is answered with flood waits.
 */
export const MemoryStore = {
  name: 'telegram-memory-store',
  /**
   * @param ctx - the plugin context.
   */
  apply(ctx: Context) {
    ctx.provide('telegram-store', new MemoryTelegramStore())
  },
}

/** mtcute `kv` entries that belong to the grant: they describe the authorization the keys were made for. */
const GRANT_KV = new Set(['dc_main', 'dc_media', 'current_user'])

/** mtcute `kv` entries persisted as cursors. */
const isCursor = (key: string) => key.startsWith('updates_')

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const fromBase64 = (text: string) => new Uint8Array(Buffer.from(text, 'base64'))

/** Bounds of the persisted caches. */
export interface TelegramStorageLimits {
  /** Peers kept in the persisted cache (most recently updated first). */
  peers: number
  /** Callback records kept (most recently used first). */
  callbacks: number
}

/**
 * The mtcute storage provider of one account over a {@link TelegramStore}.
 *
 * `driver.load()` reads the grant and, when one exists, the state tables; `driver.save()` writes the state tables that
 * changed. Auth key changes and grant `kv` changes are written through before the repository call returns.
 */
export class TelegramStorage implements ITelegramStorageProvider {
  readonly driver: MemoryStorageDriver
  readonly kv: MemoryKeyValueRepository
  readonly authKeys: MemoryAuthKeysRepository
  readonly peers: MemoryPeersRepository
  readonly refMessages: MemoryRefMessagesRepository

  /** Callback records, owned here so they persist with the rest of the state. */
  private callbacks: Record<string, TelegramCallbackRecord> = {}
  private readonly dirty = new Set<TelegramStateTable>()
  /** Per-table mutation counters so a concurrent mutation during a write keeps the table dirty. */
  private readonly revision: Record<TelegramStateTable, number> = { cursors: 0, peers: 0, callbacks: 0 }
  private loaded = false
  /** A grant was stored when the state was loaded. */
  private loadedGrant = false
  /** Serializes grant writes so a later write never lands before an earlier one. */
  private grantWrite: Promise<void> = Promise.resolve()
  /** Serializes all state table writes (flush, rememberCallbacks, reset) so an older snapshot never overwrites a newer one. */
  private stateWrite: Promise<void> = Promise.resolve()

  constructor(
    readonly store: TelegramStore,
    readonly account: string,
    readonly limits: TelegramStorageLimits,
  ) {
    const driver = new MemoryStorageDriver()
    this.driver = driver
    const kv = new MemoryKeyValueRepository(driver)
    const authKeys = new MemoryAuthKeysRepository(driver)
    const peers = new MemoryPeersRepository(driver)
    this.kv = kv
    this.authKeys = authKeys
    this.peers = peers
    this.refMessages = new MemoryRefMessagesRepository(driver)

    const kvSet = kv.set.bind(kv)
    const kvDelete = kv.delete.bind(kv)
    const kvDeleteAll = kv.deleteAll.bind(kv)
    kv.set = (key, value) => {
      kvSet(key, value)
      return this.touchKv(key)
    }
    kv.delete = (key) => {
      kvDelete(key)
      return this.touchKv(key)
    }
    kv.deleteAll = () => {
      kvDeleteAll()
      this.markDirty('cursors')
      return this.writeGrant()
    }
    const keySet = authKeys.set.bind(authKeys)
    const keyDeleteByDc = authKeys.deleteByDc.bind(authKeys)
    const keyDeleteAll = authKeys.deleteAll.bind(authKeys)
    authKeys.set = (dc, key) => {
      keySet(dc, key)
      return this.writeGrant()
    }
    authKeys.deleteByDc = (dc) => {
      keyDeleteByDc(dc)
      return this.writeGrant()
    }
    authKeys.deleteAll = () => {
      keyDeleteAll()
      return this.writeGrant()
    }
    const peerStore = peers.store.bind(peers)
    const peerDeleteAll = peers.deleteAll.bind(peers)
    peers.store = (peer) => {
      peerStore(peer)
      this.markDirty('peers')
    }
    peers.deleteAll = () => {
      peerDeleteAll()
      this.markDirty('peers')
    }
    driver.load = () => this.load()
    ;(driver as { save?: () => Promise<void> }).save = () => this.flush()
  }

  /** Whether a grant was stored when the state was loaded: the login used a stored authorization. */
  get authorized(): boolean {
    return this.loadedGrant
  }

  /** Read the grant and, under it, the state tables. Idempotent once a load succeeds. */
  async load(): Promise<void> {
    if (this.loaded) return
    const grant = await this.store.readGrant(this.account)
    if (!grant) {
      this.loaded = true
      return
    }
    const [cursors, peers, callbacks] = await Promise.all([
      this.store.readState(this.account, 'cursors'),
      this.store.readState(this.account, 'peers'),
      this.store.readState(this.account, 'callbacks'),
    ])
    this.loadedGrant = true
    const keys = this.authKeys.state.authKeys
    for (const [dc, key] of Object.entries(grant.keys)) keys.set(Number(dc), fromBase64(key))
    const kv = this.kv.state
    for (const [key, value] of Object.entries(grant.kv)) kv.set(key, fromBase64(value))
    if (cursors) {
      for (const [key, value] of Object.entries(cursors)) {
        const bytes = new Uint8Array(4)
        new DataView(bytes.buffer).setInt32(0, value, true)
        kv.set(key, bytes)
      }
    }
    if (peers) {
      for (const record of Object.values(peers)) {
        const info: IPeersRepository.PeerInfo = {
          id: record.id,
          accessHash: record.accessHash,
          isMin: record.isMin,
          usernames: record.usernames,
          updated: record.updated,
          complete: fromBase64(record.complete),
        }
        if (record.phone !== undefined) info.phone = record.phone
        this.peers.store(info)
      }
      this.dirty.delete('peers')
    }
    this.callbacks = callbacks ?? {}
    this.loaded = true
  }

  /** Write every state table that changed since the last flush, clearing each dirty flag only after its write succeeds. */
  async flush(): Promise<void> {
    const tables = [...this.dirty]
    for (const table of tables) {
      await this.writeTable(table)
    }
    await this.stateWrite
    await this.grantWrite
  }

  /**
   * The button a hashed `callback_data` key stands for.
   *
   * @param key - the hashed key.
   * @returns the record, or `undefined` when it is unknown or evicted.
   */
  callback(key: string): TelegramCallbackRecord | undefined {
    return this.callbacks[key]
  }

  /**
   * Remember hashed callback keys before a message carrying them is published.
   *
   * @param entries - hashed key → button id and payload.
   * @param now - current time in milliseconds.
   */
  async rememberCallbacks(entries: Readonly<Record<string, { id: string; data?: string }>>, now: number): Promise<void> {
    const keys = Object.keys(entries)
    if (!keys.length) return
    for (const key of keys) {
      const entry = entries[key]!
      this.callbacks[key] = { id: entry.id, ...entry.data === undefined ? {} : { data: entry.data }, time: now }
    }
    this.markDirty('callbacks')
    // Durable before the message exists: a click on a button whose key is lost cannot be routed.
    await this.writeTable('callbacks')
  }

  /** Forget the whole authorization (logged out or the key was revoked): grant and state. */
  async reset(): Promise<void> {
    this.authKeys.state.authKeys.clear()
    this.kv.state.clear()
    this.peers.deleteAll()
    this.callbacks = {}
    this.loadedGrant = false
    this.markDirty('cursors')
    this.markDirty('peers')
    this.markDirty('callbacks')
    await this.writeGrant()
    await this.writeTable('cursors')
    await this.writeTable('peers')
    await this.writeTable('callbacks')
  }

  private markDirty(table: TelegramStateTable): void {
    this.revision[table] += 1
    this.dirty.add(table)
  }

  private enqueueStateWrite(op: () => Promise<void>): Promise<void> {
    const write = this.stateWrite.then(op)
    // A failed write must not poison every later one; the caller of this write still sees the rejection.
    this.stateWrite = write.catch(() => {})
    return write
  }

  private writeTable(table: TelegramStateTable): Promise<void> {
    return this.enqueueStateWrite(async () => {
      const rev = this.revision[table]
      switch (table) {
        case 'cursors':
          await this.store.writeState(this.account, 'cursors', this.cursorTable())
          break
        case 'peers':
          await this.store.writeState(this.account, 'peers', this.peerTable())
          break
        case 'callbacks':
          await this.store.writeState(this.account, 'callbacks', this.callbackTable())
          break
      }
      if (this.revision[table] === rev) this.dirty.delete(table)
    })
  }

  private touchKv(key: string): Promise<void> | void {
    if (GRANT_KV.has(key)) return this.writeGrant()
    if (isCursor(key)) this.markDirty('cursors')
  }

  private writeGrant(): Promise<void> {
    const keys: Record<string, string> = {}
    for (const [dc, key] of this.authKeys.state.authKeys) keys[String(dc)] = toBase64(key)
    const kv: Record<string, string> = {}
    for (const [key, value] of this.kv.state) if (GRANT_KV.has(key)) kv[key] = toBase64(value)
    const grant: TelegramGrant | undefined = Object.keys(keys).length || Object.keys(kv).length ? { v: 1, keys, kv } : undefined
    const write = this.grantWrite.then(() => this.store.writeGrant(this.account, grant))
    // A failed write must not poison every later one; the caller of this write still sees the rejection.
    this.grantWrite = write.catch(() => {})
    return write
  }

  private cursorTable(): TelegramStateTables['cursors'] {
    const out: Record<string, number> = {}
    for (const [key, value] of this.kv.state) {
      if (!isCursor(key) || value.byteLength < 4) continue
      out[key] = new DataView(value.buffer, value.byteOffset, value.byteLength).getInt32(0, true)
    }
    return out
  }

  private peerTable(): TelegramStateTables['peers'] {
    const all = [...this.peers.state.entities.values()].sort((a, b) => b.updated - a.updated).slice(0, this.limits.peers)
    const out: Record<string, TelegramPeerRecord> = {}
    for (const peer of all) {
      const record: TelegramPeerRecord = {
        id: peer.id,
        accessHash: peer.accessHash,
        isMin: peer.isMin,
        usernames: [...peer.usernames],
        updated: peer.updated,
        complete: toBase64(peer.complete),
      }
      if (peer.phone !== undefined) record.phone = peer.phone
      out[String(peer.id)] = record
    }
    return out
  }

  private callbackTable(): TelegramStateTables['callbacks'] {
    const entries = Object.entries(this.callbacks).sort(([, a], [, b]) => b.time - a.time).slice(0, this.limits.callbacks)
    this.callbacks = Object.fromEntries(entries)
    return { ...this.callbacks }
  }
}
