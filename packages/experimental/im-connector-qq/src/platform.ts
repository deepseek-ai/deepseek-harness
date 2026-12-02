/** The `qq` platform registration the plugin hands to `ctx.imConnector`, its HTTP poster and its bind-poll wait. */
import { setTimeout as sleep } from 'node:timers/promises'
import type { Http } from '@deepseek-ai/cordis-plugin-http'
import QQBot, { type QQConfig } from '@deepseek-ai/cordis-plugin-im-adapter-qq'
import type { ImConnectorPlatform } from '@deepseek-ai/dsh-im-connector'
import { bindBot, type BindingPoster } from './binding.ts'
import { QqBotOptions } from './options.ts'
import { checkApp } from './readiness.ts'

/** Id of the platform registration and of its bots' `platform` field. */
export const PLATFORM_ID = 'qq'

/**
 * Wait between bind polls.
 * @param ms - how long to wait.
 * @param signal - rejects the wait with its reason when aborted.
 */
export type QqDelay = (ms: number, signal: AbortSignal) => Promise<void>

/**
 * A timer wait that rejects with the signal's reason.
 * @param ms - how long to wait.
 * @param signal - aborts the wait.
 */
export const systemDelay: QqDelay = async (ms, signal) => {
  // The timer rejects with its own AbortError; callers expect the signal's reason.
  await sleep(ms, undefined, { signal }).catch(() => { signal.throwIfAborted() })
}

/**
 * The JSON POST of binding and readiness requests over one HTTP client, resolving with the decoded body whatever the
 * HTTP status.
 * @param http - the client, normally `ctx.http`.
 * @returns the poster.
 */
export function httpPoster(http: Http): BindingPoster {
  return (url, data, signal) => http.post(url, data, { signal, responseType: 'json', validateStatus: () => true })
}

/**
 * The avatar of one QQ user as a bot's application sees them: the platform serves it by application id and the
 * user's openid for that application, at 100 pixels.
 * @param appId - the bot's application id.
 * @param openId - the user's openid for that application, e.g. the bot's owner.
 * @returns the image URL.
 */
export function userAvatarUrl(appId: string, openId: string): string {
  return `https://thirdqq.qlogo.cn/qqapp/${encodeURIComponent(appId)}/${encodeURIComponent(openId)}/100`
}

/**
 * The `qq` platform registration.
 * @param post - the platform requests of binding and readiness checks.
 * @param delay - the wait between bind polls; defaults to the system timer.
 * @returns the registration `ctx.imConnector.registerPlatform` takes.
 */
export function qqPlatform(post: BindingPoster, delay: QqDelay = systemDelay): ImConnectorPlatform<QqBotOptions> {
  return {
    id: PLATFORM_ID,
    options: QqBotOptions,
    adapter: QQBot,
    satoriId: appId => `qq:${appId}`,
    adapterConfig(bot, options, secret): Partial<QQConfig> {
      const { sandbox, markdown, keyboard, stream } = options
      return { appId: bot.appId, secret, sandbox, markdown, keyboard, stream }
    },
    async provision(session) {
      const bot = await bindBot({
        signal: session.signal, post, delay,
        onPage: (url) => {
          session.notify({ message: 'Scan the QR code with mobile QQ, or open the link on the phone, to bind the bot.', url })
        },
      })
      return { appId: bot.appId, secret: bot.secret, owner: bot.openId }
    },
    check: (bot, _options, secret, signal) => checkApp({ appId: bot.appId, secret, signal, post }),
    userAvatar: (bot, userId) => userAvatarUrl(bot.appId, userId),
  }
}
