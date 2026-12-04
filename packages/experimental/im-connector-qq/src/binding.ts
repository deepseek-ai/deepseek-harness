/**
 * QQ bot binding: the scan flow that creates a QQ bot, or binds one of the human's bots, and hands its credentials to
 * the caller.
 *
 * The caller generates a random 32-byte key and creates a bind task with `POST https://q.qq.com/lite/create_bind_task
 * { key }`, which answers `{ retcode, msg, data: { task_id } }`. The human scans or opens
 * `https://q.qq.com/qqbot/openclaw/connect.html?task_id=…&source=…&_wv=2` with mobile QQ. Polling
 * `POST /lite/poll_bind_result { task_id }` every 2 seconds answers `data.status`: 1 while pending, 2 once bound with
 * `bot_appid`, `bot_encrypt_secret` and the scanning user's `user_openid`, 3 once the task expired. The secret is
 * AES-256-GCM ciphertext under the caller's key: base64 of IV (12 bytes), ciphertext and tag (16 bytes). An expired
 * task is replaced by a new one with a new page, until the caller aborts.
 */
import { createDecipheriv, randomBytes } from 'node:crypto'
import { z } from 'zod'

/** Host of the bind endpoints and the bind page. */
const BIND_HOST = 'https://q.qq.com'

/** The `source` the bind page shows the integration as; agreed with the QQ open platform. */
export const BIND_SOURCE = 'dsh-qqbot'

/** Wait between polls, in milliseconds; the interval the platform's own client polls at. */
const POLL_INTERVAL_MS = 2000

/** `data.status` of a poll answer. */
const BOUND = 2
const EXPIRED = 3

/**
 * JSON POST of one bind request. It resolves with the decoded JSON body whatever the HTTP status and rejects on a
 * transport failure or a body that is not JSON.
 */
export type BindingPoster = (url: string, data: object, signal: AbortSignal) => Promise<unknown>

/** How {@link bindBot} reaches the platform and waits. */
export interface BindingOptions {
  signal: AbortSignal
  post: BindingPoster
  /**
   * Wait between polls.
   * @param ms - how long to wait.
   * @param signal - rejects the wait with its reason when aborted.
   */
  delay(ms: number, signal: AbortSignal): Promise<void>
  /**
   * Called for every page, the first one and each one that replaces an expired task.
   * @param url - the page the human scans or opens with mobile QQ.
   */
  onPage(url: string): void
}

/** A bound bot. */
export interface BoundBot {
  appId: string
  secret: string
  /** Open id of the scanning user towards this bot, when the platform reported one. */
  openId?: string | undefined
}

/** A binding the platform answered in a way the flow cannot continue from. */
export class QqBindingError extends Error {
  override name = 'QqBindingError'
}

const CreateAnswer = z.object({
  retcode: z.number(),
  msg: z.string().optional(),
  data: z.object({ task_id: z.string().optional() }).nullish(),
})

const PollAnswer = z.object({
  retcode: z.literal(0),
  data: z.object({
    status: z.number().optional(),
    bot_appid: z.union([z.string(), z.number()]).optional(),
    bot_encrypt_secret: z.string().optional(),
    user_openid: z.string().optional(),
  }).nullish(),
})

/**
 * Decrypt a bound bot's secret.
 * @param encrypted - base64 of IV (12 bytes), ciphertext and authentication tag (16 bytes).
 * @param key - the 32-byte key the bind task was created with.
 * @returns the application secret.
 * @throws when the ciphertext is truncated or fails authentication.
 */
export function decryptSecret(encrypted: string, key: Buffer): string {
  const bytes = Buffer.from(encrypted, 'base64')
  if (bytes.length < 28) throw new QqBindingError('The bound QQ bot secret is truncated.')
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  decipher.setAuthTag(bytes.subarray(bytes.length - 16))
  return Buffer.concat([decipher.update(bytes.subarray(12, bytes.length - 16)), decipher.final()]).toString('utf8')
}

/**
 * The bind page of one task.
 * @param taskId - the bind task id.
 * @returns the page URL.
 */
export function bindPageUrl(taskId: string): string {
  const url = new URL('/qqbot/openclaw/connect.html', BIND_HOST)
  url.searchParams.set('task_id', taskId)
  url.searchParams.set('source', BIND_SOURCE)
  url.searchParams.set('_wv', '2')
  return url.href
}

/**
 * Bind one bot through the human's scan.
 * @param options - the transport, the clock and the page callback.
 * @returns the bound bot's credentials.
 * @throws QqBindingError when a bind task cannot be created or a bound answer cannot be read; the signal's reason
 *   when it is aborted; the transport's error when creating a task fails.
 */
export async function bindBot(options: BindingOptions): Promise<BoundBot> {
  const { signal } = options
  for (;;) {
    signal.throwIfAborted()
    const key = randomBytes(32)
    const created = CreateAnswer.safeParse(await options.post(`${BIND_HOST}/lite/create_bind_task`, { key: key.toString('base64') }, signal))
    const taskId = created.success && created.data.retcode === 0 ? created.data.data?.task_id : undefined
    if (!taskId) {
      const reason = created.success ? created.data.msg ?? `retcode ${created.data.retcode}` : 'unexpected answer'
      throw new QqBindingError(`A QQ bind task could not be created: ${reason}`)
    }
    options.onPage(bindPageUrl(taskId))
    const bound = await poll(options, taskId, key)
    if (bound !== undefined) return bound
  }
}

/** Poll one task until it is bound (the bot) or expired (undefined). */
async function poll(options: BindingOptions, taskId: string, key: Buffer): Promise<BoundBot | undefined> {
  const { signal } = options
  for (;;) {
    let answer: z.infer<typeof PollAnswer>
    try {
      answer = PollAnswer.parse(await options.post(`${BIND_HOST}/lite/poll_bind_result`, { task_id: taskId }, signal))
    } catch {
      signal.throwIfAborted()
      // A failed, refused or unreadable poll is retried at the same interval, as the platform's own client does.
      await options.delay(POLL_INTERVAL_MS, signal)
      continue
    }
    const data = answer.data
    if (data?.status === EXPIRED) return undefined
    if (data?.status === BOUND) {
      const appId = data.bot_appid === undefined ? '' : String(data.bot_appid)
      if (!appId || !data.bot_encrypt_secret) throw new QqBindingError('The QQ bind answer carried no bot credentials.')
      let secret: string
      try {
        secret = decryptSecret(data.bot_encrypt_secret, key)
      } catch (error) {
        throw new QqBindingError('The bound QQ bot secret could not be decrypted.', { cause: error })
      }
      return { appId, secret, openId: data.user_openid || undefined }
    }
    await options.delay(POLL_INTERVAL_MS, signal)
  }
}
