/**
 * Registers QQ bot adapters and readiness checks. Each replacement QR task needs a fresh notice. The
 * scanning user's open ID identifies the owner.
 * @see [Bind a bot by scanning](../README.md#bind-a-bot-by-scanning)
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-http'
import z from '@deepseek-ai/schemastery'
import { httpPoster, qqPlatform } from './platform.ts'

export { QqBindingError, type BindingPoster } from './binding.ts'
export type { QqBotOptions } from './options.ts'
export type { QqDelay } from './platform.ts'

export const name = 'im-connector-qq'
export const inject = ['imConnector', 'http']

/** The plugin has no configuration. */
export interface Config {}

export const Config: z<Config> = z.object({})

/**
 * Register the `qq` platform with the IM connector until the plugin is disposed.
 * @param ctx - the plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.imConnector.registerPlatform(qqPlatform(httpPoster(ctx.http))), 'imConnector.registerPlatform(qq)')
}
