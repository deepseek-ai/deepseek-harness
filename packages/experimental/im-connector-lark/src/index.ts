/**
 * Registers Feishu and Lark bot adapters, QR provisioning and readiness checks. Bind each created bot to
 * the creator's open ID and the product that issued the application.
 * @see [Create a bot by scanning](../README.md#create-a-bot-by-scanning)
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
