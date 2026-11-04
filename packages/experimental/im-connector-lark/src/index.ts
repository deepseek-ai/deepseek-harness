/**
 * `@deepseek-ai/dsh-experimental-im-connector-lark` — Feishu / Lark bots for the IM connector. The plugin registers the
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
import { setTimeout as sleep } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-http'
import LarkBot, { type LarkConfig } from '@deepseek-ai/cordis-plugin-im-adapter-lark'
import type { ImConnectorPlatform } from '@deepseek-ai/dsh-experimental-im-connector'
import z from '@deepseek-ai/schemastery'
import { LarkBotOptions, requestedItems } from './manifest.ts'
import { checkApp } from './readiness.ts'
import { registerApp } from './registration.ts'
import { httpTransport, type LarkTransport } from './transport.ts'

export { LarkBotOptions, launcherUrl, consoleUrl, permissionUrl, encodeAddons, requestedItems, requiredItems, type LarkRequirements } from './manifest.ts'
export { LarkRegistrationError, type LarkRegistrationErrorCode } from './registration.ts'
export type { LarkTransport } from './transport.ts'

/** Id of the platform registration and of its bots' `platform` field. */
export const PLATFORM_ID = 'lark'

/** The clock provisioning waits with. */
export interface LarkClock {
  /** Current time in epoch milliseconds. */
  now(): number
  /**
   * Wait between registration polls.
   * @param ms - how long to wait.
   * @param signal - rejects the wait with its reason when aborted.
   */
  delay(ms: number, signal: AbortSignal): Promise<void>
}

/** The system clock: `Date.now` and timers. */
export const systemClock: LarkClock = {
  now: () => Date.now(),
  delay: async (ms, signal) => {
    // The timer rejects with its own AbortError; callers expect the signal's reason.
    await sleep(ms, undefined, { signal }).catch(() => { signal.throwIfAborted() })
  },
}

/**
 * The `lark` platform registration.
 * @param transport - the platform requests of provisioning and readiness checks.
 * @param clock - the clock provisioning waits with; defaults to the system clock.
 * @returns the registration `ctx.imConnector.registerPlatform` takes.
 */
export function larkPlatform(transport: LarkTransport, clock: LarkClock = systemClock): ImConnectorPlatform<LarkBotOptions> {
  return {
    id: PLATFORM_ID,
    options: LarkBotOptions,
    adapter: LarkBot,
    satoriId: appId => `lark:${appId}`,
    adapterConfig(bot, options, secret): Partial<LarkConfig> {
      return {
        platform: options.platform, appId: bot.appId, appSecret: secret,
        cardStreaming: options.cardStreaming, callbacks: options.callbacks,
        ...options.allowAtAll === undefined ? {} : { allowAtAll: options.allowAtAll },
      }
    },
    async provision(session) {
      const app = await registerApp({
        platform: session.options.platform, name: session.label, items: requestedItems(session.options),
        signal: session.signal,
        post: (url, form, signal) => transport.post(url, form, signal),
        delay: (ms, signal) => clock.delay(ms, signal),
        now: () => clock.now(),
        onPage: (page) => {
          session.notify({
            message: 'Scan the QR code with the Feishu or Lark app, or open the link, to create the bot application.',
            url: page.url, code: page.userCode,
          })
        },
      })
      return { appId: app.appId, secret: app.secret, owner: app.openId, options: { platform: app.platform } }
    },
    check: (bot, options, secret, signal) => checkApp({ appId: bot.appId, secret, options, signal, transport }),
  }
}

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
