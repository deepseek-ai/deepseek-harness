/**
 * `@deepseek-ai/dsh-im-connector-qq` — QQ official bots for the IM connector. The plugin registers the
 * `qq` platform with `ctx.imConnector`: each bot runs one `@deepseek-ai/cordis-plugin-im-adapter-qq` instance
 * (`qq:<appId>`), a bot is bound when the human scans a QR code with mobile QQ, and a readiness check reports whether
 * the platform accepts the bot's credentials.
 *
 * Contract:
 * - **Options.** A bot's options are {@link QqBotOptions}; the rest of the adapter configuration keeps its defaults.
 * - **Provisioning.** `provision` runs the bind flow (`binding.ts`): every bind page, the first one and each that
 *   replaces an expired task, is one notice carrying its URL. The bot's owner is the scanning user's open id.
 * - **Readiness.** `check` reports the result of `readiness.ts`.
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
