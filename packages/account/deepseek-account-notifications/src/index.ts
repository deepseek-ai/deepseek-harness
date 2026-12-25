/**
 * Notifications of the signed-in DeepSeek account over Typert Remote: the unconsumed list, the localized content of
 * one notification, and interaction reports. Each request goes to the Harness API with the account sign-in that
 * `ctx.deepseekAuth` releases, and this package sends it and reads its answer.
 * @module @deepseek-ai/dsh-deepseek-account-notifications
 */
import type { Context } from '@deepseek-ai/cordis'
import { parseAccountApiResponse } from '@deepseek-ai/dsh-deepseek-account/api-response'
import type { AccountClientMetadata } from '@deepseek-ai/dsh-deepseek-account/types'
import type {} from '@deepseek-ai/dsh-deepseek-auth'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import Schema from '@deepseek-ai/schemastery'
import { AccountNotificationError } from './error.ts'
import { readAcknowledgement, readBatch, readContent } from './notifications.ts'
import type { AccountNotification, AccountNotificationBatch, AccountNotificationEvent, AccountNotificationId } from './types.ts'

export { AccountNotificationError } from './error.ts'
export type { AccountNotificationErrorCode } from './error.ts'
export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Notification requests of the signed-in DeepSeek account. */
    deepseekAccountNotifications: DeepSeekAccountNotifications
  }
}

/** Unconsumed notifications of the account, in server order. */
const LIST_PATH = '/api/v0/users/notifications/list'
/** Localized content of one notification, named by the `id` query parameter. */
const CONTENT_PATH = '/api/v0/users/notifications/content'
/** Interaction reports. */
const EVENTS_PATH = '/api/v0/users/notifications/events'

/** Deadline of the notification requests. */
export interface Config {
  /** Deadline of each notification request, in milliseconds. */
  requestTimeoutMs?: number
}
/** Validated deployment choices. */
const Config = Schema.object({
  requestTimeoutMs: Schema.number().min(1).max(120_000).default(30_000),
})

/** `ctx.deepseekAccountNotifications`: the notification API of the signed-in account, served to the browser. */
export class DeepSeekAccountNotifications extends TypertRemoteService {
  static inject = ['deepseekAuth']
  static Config = Config
  private readonly requestTimeout: number
  /** Aborted when the plugin unloads, which ends the requests in flight. */
  private readonly unloaded = new AbortController()

  /** @param ctx - Host with the DeepSeek authentication service. @param config - request deadline. */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'deepseekAccountNotifications', { namespace: 'accountNotifications' })
    this.requestTimeout = Config(config).requestTimeoutMs
    ctx.effect(() => () => { this.unloaded.abort() }, 'account-notifications: requests in flight')
  }

  /**
   * Query unconsumed account notifications in server order.
   * @param client - identity of the requesting UI for this call; its language selects the server-authored message.
   * @returns notifications with their next query delay, or null if signed out or the sign-in changed during the query.
   * @throws {AccountNotificationError} for a failed request or an answer that is no notification list.
   */
  @Remote
  async getNotifications(client: AccountClientMetadata): Promise<AccountNotificationBatch | null> {
    const answer = await this.ask(LIST_PATH, client)
    return answer === undefined ? null : readBatch(answer.data, (message) => { this.ctx.logger.warn(message) })
  }

  /**
   * Query localized content of a notification, including one already consumed.
   * @param id - notification whose content is requested.
   * @param client - identity of the requesting UI; its language selects the localized content.
   * @returns content without changing consumption, or null if signed out or the sign-in changed.
   * @throws {AccountNotificationError} for a failed request, unsupported content, or another notification's identity.
   */
  @Remote
  async getNotificationContent(id: AccountNotificationId, client: AccountClientMetadata): Promise<AccountNotification | null> {
    const answer = await this.ask(`${CONTENT_PATH}?id=${encodeURIComponent(id)}`, client)
    return answer === undefined ? null : readContent(answer.data, id)
  }

  /**
   * Report a notification interaction; the backend decides consumption.
   * @param id - notification the user interacted with.
   * @param event - displayed frame, non-dismiss action click, or explicit dismissal.
   * @param client - identity of the requesting UI for this call.
   * @returns true once the server accepts the event; false if signed out or the sign-in changed during the call.
   * @throws {AccountNotificationError} for a failed request or an answer that accepts no event.
   */
  @Remote
  async reportNotificationEvent(
    id: AccountNotificationId, event: AccountNotificationEvent, client: AccountClientMetadata,
  ): Promise<boolean> {
    const answer = await this.ask(EVENTS_PATH, client, { notification_id: id, type: event })
    if (answer === undefined) return false
    readAcknowledgement(answer.data)
    return true
  }

  /**
   * Send one request with the account sign-in and read its business data. The request ends when the sign-in is
   * removed or replaced, at its deadline, and when this plugin unloads.
   * @param path - path and query under the Harness API origin.
   * @param client - identity of the requesting UI.
   * @param body - JSON body, which makes the request a POST.
   * @returns the business data; undefined without a sign-in, after the server refused the sign-in, and when the
   *   sign-in was removed or replaced before the answer was read.
   */
  private async ask(path: string, client: AccountClientMetadata, body?: JsonValue): Promise<{ readonly data: unknown } | undefined> {
    const authorization = await this.ctx.deepseekAuth.authorize({
      consumer: 'deepseek-account-notifications', accepts: ['account'], destination: { deployment: 'harness', path }, client,
    }, this.unloaded.signal)
    if (authorization === undefined) return undefined
    const { revoked } = authorization
    const withdrawn = (): boolean => revoked?.aborted === true || this.unloaded.signal.aborted
    const deadline = AbortSignal.timeout(this.requestTimeout)
    const signal = AbortSignal.any([this.unloaded.signal, deadline, ...revoked === undefined ? [] : [revoked]])
    const init: RequestInit = body === undefined
      ? { method: 'GET', headers: authorization.headers }
      : { method: 'POST', headers: { ...authorization.headers, 'content-type': 'application/json' }, body: JSON.stringify(body) }
    let answer: Awaited<ReturnType<typeof parseAccountApiResponse>>
    try {
      const response = await fetch(authorization.endpoint, { ...init, redirect: 'error', signal })
      answer = await parseAccountApiResponse(response, signal)
    } catch (error) {
      // A request the sign-in change ended is not a failure: its answer would belong to the previous account.
      if (withdrawn()) return undefined
      throw new AccountNotificationError('the notification request failed', 'ACCOUNT_NOTIFICATION_REQUEST_FAILED', { cause: error })
    }
    if (withdrawn()) return undefined
    if (answer.rejected) {
      await authorization.reject?.()
      return undefined
    }
    if (answer.bizCode !== 0) {
      throw new AccountNotificationError(
        `the notification API answered business code ${answer.bizCode}`, 'ACCOUNT_NOTIFICATION_INVALID_ANSWER',
      )
    }
    return { data: answer.bizData }
  }
}

export default DeepSeekAccountNotifications
