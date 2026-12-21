/**
 * Persists Telegram authorization keys as credentials before use. Rebuildable cursors, peer data and
 * callback records belong in the per-account storage tables.
 * @see [Understand the implementation](../README.md#understand-the-implementation)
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
