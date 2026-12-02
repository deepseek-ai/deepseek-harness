/**
 * The `telegram-store` implementation behind the plugin entry: the record shapes, the `im_telegram` storage domain,
 * the credential keys and the service object the adapter injects.
 *
 * The package entry exports only what the Loader mounts (`name`, `inject`, `Config`, `apply`) and the types a consumer
 * names, so these values stay in this module: the plugin's own tests import them from here
 * ([package surface](../../../../docs/defensive-patterns/package-surface.md)).
 *
 * @module @deepseek-ai/dsh-im-telegram-store/store
 */

import type { Context } from '@deepseek-ai/cordis'
import { type CredentialKey, credentialKey } from '@deepseek-ai/dsh-credentials'
import { defineDomain, type Domain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import * as zod from 'zod'

/** This package's registered name: the plugin name and the scope of the credential records it writes. */
export const PLUGIN_NAME = 'im-telegram-store'

const grantSchema = zod.object({
  v: zod.literal(1),
  keys: zod.record(zod.string(), zod.string()),
  kv: zod.record(zod.string(), zod.string()),
})

const cursorsSchema = zod.record(zod.string(), zod.number().int())
const peersSchema = zod.record(zod.string(), zod.object({
  id: zod.number(),
  accessHash: zod.string(),
  isMin: zod.boolean(),
  usernames: zod.array(zod.string()),
  updated: zod.number(),
  phone: zod.exactOptional(zod.string()),
  complete: zod.string(),
}))
const callbacksSchema = zod.record(zod.string(), zod.object({
  id: zod.string(),
  data: zod.exactOptional(zod.string()),
  time: zod.number(),
}))

/**
 * One account's secret session facts: the Telegram adapter's grant record, `v: 1`.
 *
 * Declared here rather than imported from the adapter package: a `packages/**` module reaches a platform only
 * through the Satori contracts (`packages/experimental/im/tests/boundaries.spec.ts`), and the two declarations are
 * checked against each other in the tests.
 */
export type TelegramGrant = zod.infer<typeof grantSchema>
/** One cached peer (the adapter's `TelegramPeerRecord`). */
export type TelegramPeerRecord = zod.infer<typeof peersSchema>[string]
/** One long button callback (the adapter's `TelegramCallbackRecord`). */
export type TelegramCallbackRecord = zod.infer<typeof callbacksSchema>[string]

/** The persisted tables of one account (the adapter's `TelegramStateTables`). */
export interface TelegramStateTables {
  cursors: zod.infer<typeof cursorsSchema>
  peers: zod.infer<typeof peersSchema>
  callbacks: zod.infer<typeof callbacksSchema>
}

/** One table name of {@link TelegramStateTables}. */
export type TelegramStateTable = keyof TelegramStateTables

/** The `telegram-store` service the adapter injects (same shape as its `TelegramStore`). */
export interface TelegramStore {
  /** @param account - the configured bot id. @returns the stored grant, or `undefined` when none is stored. */
  readGrant(account: string): Promise<TelegramGrant | undefined>
  /** @param account - the configured bot id. @param grant - the new grant, `undefined` to delete it. */
  writeGrant(account: string, grant: TelegramGrant | undefined): Promise<void>
  /** @param account - the configured bot id. @param table - the table to read. @returns its stored content. */
  readState<T extends TelegramStateTable>(account: string, table: T): Promise<TelegramStateTables[T] | undefined>
  /** @param account - the configured bot id. @param table - the table to write. @param value - its new content. */
  writeState<T extends TelegramStateTable>(account: string, table: T, value: TelegramStateTables[T]): Promise<void>
}

/**
 * The `im_telegram` storage domain: one record per account (keyed by the adapter's bot id) in each table.
 */
export const telegramDomain = defineDomain({
  name: 'im_telegram',
  version: 1,
  // Every record is rebuilt by the platform when lost: an unreadable one is set aside rather than failing the open.
  invalidRecords: 'backup-and-skip',
  tables: {
    cursors: domainTable<string, TelegramStateTables['cursors']>(cursorsSchema),
    peers: domainTable<string, TelegramStateTables['peers']>(peersSchema),
    callbacks: domainTable<string, TelegramStateTables['callbacks']>(callbacksSchema),
  },
})

/** The open `im_telegram` domain. */
export type TelegramDomain = Domain<typeof telegramDomain>

/**
 * The credential key of an account's grant.
 *
 * @param account - the adapter's bot id: `telegram:<id>` or `telegram:user:<id>`.
 * @returns the record key `im-telegram-store/bot-<id>` or `im-telegram-store/user-<id>`.
 * @throws TypeError for a bot id of another form.
 */
export function grantKey(account: string): CredentialKey {
  const match = /^telegram:(user:)?(\d+)$/.exec(account)
  if (!match) throw new TypeError(`im-telegram-store: "${account}" is not a Telegram bot id`)
  return credentialKey(PLUGIN_NAME, `${match[1] ? 'user' : 'bot'}-${match[2]}`)
}

/**
 * The store over an open domain and the credential service.
 *
 * @param ctx - a context carrying `credentials`.
 * @param domain - the open `im_telegram` domain.
 * @returns the `telegram-store` implementation.
 */
export function createStore(ctx: Context, domain: TelegramDomain): TelegramStore {
  return {
    async readGrant(account) {
      const record = await ctx.credentials.readRecord(grantKey(account))
      if (!record) return undefined
      // A record of another shape is not a grant this adapter wrote: logging in again replaces it.
      if (record.kind !== 'grant') return undefined
      const parsed = grantSchema.safeParse(record.payload)
      if (!parsed.success) {
        ctx.logger.warn('im-telegram-store: the stored grant of %s is malformed and is ignored', account)
        return undefined
      }
      return parsed.data
    },
    async writeGrant(account, grant) {
      const key = grantKey(account)
      if (!grant) {
        await ctx.credentials.deleteRecord(key)
        return
      }
      await ctx.credentials.modifyRecord(key, () => Promise.resolve({ kind: 'grant', payload: grant }))
    },
    readState<T extends TelegramStateTable>(account: string, table: T): Promise<TelegramStateTables[T] | undefined> {
      const target = domain.table(table) as { get(key: string): TelegramStateTables[T] | undefined }
      return Promise.resolve(target.get(account))
    },
    async writeState<T extends TelegramStateTable>(account: string, table: T, value: TelegramStateTables[T]): Promise<void> {
      const target = domain.table(table) as { put(key: string, entry: TelegramStateTables[T]): Promise<void> }
      await target.put(account, value)
    },
  }
}
