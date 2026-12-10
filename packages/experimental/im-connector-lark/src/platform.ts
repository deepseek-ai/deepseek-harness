/** The `lark` platform registration the plugin hands to `ctx.imConnector`, and the clock provisioning waits with. */
import { setTimeout as sleep } from 'node:timers/promises'
import LarkBot, { type LarkConfig } from '@deepseek-ai/cordis-plugin-im-adapter-lark'
import type { ImConnectorPlatform } from '@deepseek-ai/dsh-im-connector'
import { LarkBotOptions, requestedItems } from './manifest.ts'
import { checkApp } from './readiness.ts'
import { registerApp } from './registration.ts'
import type { LarkTransport } from './transport.ts'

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
