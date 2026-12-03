/**
 * The `telegram-store` service of the Telegram IM adapter over dsh's own durable storage.
 *
 * What a Telegram account must keep across restarts splits by what losing it means:
 *
 * - The **grant** — the account's authorization keys per data center and the session facts that belong to them — is a
 *   secret whose loss means logging in again. It is one credential record per account (`ctx.credentials`, scope
 *   `im-telegram-store`, id `bot-<id>` / `user-<id>`), written through `modifyRecord` before the adapter uses a new
 *   key, and validated when read back.
 * - The **state** — update cursors, the peer cache and the long-callback table — is rebuilt by the platform when lost.
 *   It lives in the `im_telegram` storage domain, one record per account in each of the tables `cursors`, `peers`
 *   and `callbacks`.
 *
 * The entry mounts the plugin; the record shapes, the domain, the credential keys and the service object live in
 * [`./store.ts`](./store.ts), which the tests read directly.
 *
 * @module @deepseek-ai/dsh-im-telegram-store
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { createStore, PLUGIN_NAME, telegramDomain } from './store.ts'

export type {
  TelegramCallbackRecord,
  TelegramDomain,
  TelegramGrant,
  TelegramPeerRecord,
  TelegramStateTable,
  TelegramStateTables,
  TelegramStore,
} from './store.ts'

/** Scope of the credential records: this plugin's registered name. */
export const name = PLUGIN_NAME
/** The credential seam holds the grants, the domain facility the state. */
export const inject = ['credentials', 'storageDomain']

/** The plugin takes no configuration. */
export interface Config {}

export const Config: z<Config> = z.object({}).description('Telegram 账号会话存储')

/**
 * Open the domain and provide `telegram-store`; the domain closes with the plugin.
 *
 * @param ctx - context carrying `credentials` and `storageDomain`.
 */
export async function apply(ctx: Context): Promise<void> {
  const domain = await ctx.storageDomain.open(telegramDomain)
  ctx.effect(function* () {
    yield ctx.effect(() => () => domain.close())
    yield ctx.provide('telegram-store', createStore(ctx, domain))
  }, 'im-telegram-store')
}
