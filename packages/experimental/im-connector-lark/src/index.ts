/**
 * `@deepseek-ai/dsh-im-connector-lark` — Feishu / Lark bots for the IM connector. The plugin registers the
 * `lark` platform with `ctx.imConnector`: each bot runs one `@deepseek-ai/cordis-plugin-im-adapter-lark` instance
 * (`lark:<appId>`), a new application is created when the human scans a QR code, and a readiness check reports what
 * the application still lacks.
 *
 * Contract:
 * - **Options.** A bot's options are {@link LarkBotOptions}; the rest of the adapter configuration keeps its defaults.
 * - **Provisioning.** `provision` runs the app registration device flow (`registration.ts`): one notice carries the
 *   page URL and user code, the creation page offers the bot's label as the application name and adds the scopes,
 *   events and callbacks of `requestedItems`. The bot's owner is the creator's open id and its `platform` option is
 *   the product the application was issued on.
 * - **Readiness.** `check` reports the issues of `readiness.ts`.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-http'
import z from '@deepseek-ai/schemastery'
import { larkPlatform } from './platform.ts'
import { httpTransport } from './transport.ts'

export type { LarkBotOptions, LarkRequirements } from './manifest.ts'
export type { LarkClock } from './platform.ts'
export { LarkRegistrationError, type LarkRegistrationErrorCode } from './registration.ts'
export type { LarkTransport } from './transport.ts'

export const name = 'im-connector-lark'
export const inject = ['imConnector', 'http']

/** The plugin has no configuration. */
export interface Config {}

export const Config: z<Config> = z.object({})

/**
 * Register the `lark` platform with the IM connector until the plugin is disposed.
 * @param ctx - the plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.imConnector.registerPlatform(larkPlatform(httpTransport(ctx.http))), 'imConnector.registerPlatform(lark)')
}
