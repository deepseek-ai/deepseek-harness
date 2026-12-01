/**
 * Telegram RPC errors onto the core `PlatformError` taxonomy.
 *
 * mtcute rejects with `tl.RpcError` (`code` is the HTTP-like class, `text` the error name such as `FLOOD_WAIT_%d`
 * with its argument parsed). A waiting error (`FLOOD_WAIT`, `SLOWMODE_WAIT`) is a `rate-limit` carrying the wait;
 * Telegram answered, so it published nothing. Every classified error keeps the platform's error name as its `code`.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-telegram/errors
 */

import { PlatformError, type PlatformErrorKind } from '@deepseek-ai/cordis-plugin-im-core'
import { MtTimeoutError, tl } from '@mtcute/core'

/** Errors that say the content is too large or too long for one message. */
const LIMIT = new Set([
  'MESSAGE_TOO_LONG', 'MEDIA_CAPTION_TOO_LONG', 'ENTITIES_TOO_LONG', 'REPLY_MARKUP_TOO_LONG', 'BUTTON_DATA_INVALID',
  'MEDIA_GROUPED_INVALID', 'MULTI_MEDIA_TOO_LONG', 'RICH_MESSAGE_TOO_LONG', 'RICH_MESSAGE_INVALID',
])

/** Errors that say the account may not do this here. */
const PERMISSION = new Set([
  'CHAT_WRITE_FORBIDDEN', 'CHAT_ADMIN_REQUIRED', 'USER_IS_BLOCKED', 'USER_BOT_INVALID', 'CHAT_RESTRICTED',
  'CHAT_SEND_MEDIA_FORBIDDEN', 'CHAT_SEND_PHOTOS_FORBIDDEN', 'CHAT_SEND_VIDEOS_FORBIDDEN', 'CHAT_SEND_DOCS_FORBIDDEN',
  'CHAT_SEND_AUDIOS_FORBIDDEN', 'CHAT_SEND_PLAIN_FORBIDDEN', 'MESSAGE_AUTHOR_REQUIRED', 'MESSAGE_DELETE_FORBIDDEN',
  'BOT_METHOD_INVALID', 'PREMIUM_ACCOUNT_REQUIRED', 'USER_RESTRICTED',
])

/** Errors that say the addressed object does not exist (anymore). */
const NOT_FOUND = new Set([
  'MESSAGE_ID_INVALID', 'MESSAGE_EDIT_TIME_EXPIRED', 'CHANNEL_PRIVATE', 'PEER_ID_INVALID', 'CHAT_ID_INVALID',
  'USER_ID_INVALID', 'INPUT_USER_DEACTIVATED', 'USER_DEACTIVATED', 'QUERY_ID_INVALID',
])

/**
 * Authorization rejections: the platform explicitly refused the stored session/auth key, so the adapter may clear the
 * stored grant and log in again. Application-config errors (such as `API_ID_INVALID`) and transient/unknown errors are
 * excluded so they never wipe a valid grant or callback table.
 */
const AUTH_REJECTED = new Set([
  'AUTH_KEY_UNREGISTERED', 'AUTH_KEY_INVALID', 'AUTH_KEY_DUPLICATED', 'AUTH_KEY_PERM_EMPTY',
  'SESSION_REVOKED', 'SESSION_EXPIRED', 'USER_DEACTIVATED_BAN',
  'ACCESS_TOKEN_INVALID', 'ACCESS_TOKEN_EXPIRED',
])

/** Authorization or application credential failures: fatal to the call. */
const FATAL = new Set([...AUTH_REJECTED, 'API_ID_INVALID'])

/** `MESSAGE_NOT_MODIFIED`: an edit whose content equals what is published; the send stage treats it as success. */
export const NOT_MODIFIED = 'MESSAGE_NOT_MODIFIED'

/**
 * Whether an error is an explicit Telegram RPC rejection of the stored authorization.
 *
 * @param error - a login failure.
 * @returns `true` only when Telegram explicitly refused the stored session/auth key.
 */
export function isAuthRejected(error: unknown): boolean {
  return tl.RpcError.is(error) && AUTH_REJECTED.has(error.text as string)
}

/**
 * Whether an error is the platform's "the edit changes nothing" answer.
 *
 * @param error - a rejection of an edit.
 * @returns `true` for `MESSAGE_NOT_MODIFIED`.
 */
export function isNotModified(error: unknown): boolean {
  return tl.RpcError.is(error, NOT_MODIFIED)
}

/** The kind of an RPC error by its name and class. */
function kindOf(error: tl.RpcError): PlatformErrorKind {
  const text = error.text as string
  if (FATAL.has(text) || error.code === 401) return 'fatal'
  if (LIMIT.has(text)) return 'limit'
  if (PERMISSION.has(text) || error.code === 403) return 'permission'
  if (NOT_FOUND.has(text)) return 'not-found'
  if (error.code === 500 || error.code === -503 || text === 'RPC_CALL_FAIL' || text === 'TIMEOUT') return 'retryable'
  return 'invalid'
}

/** A waiting error and its wait in seconds: parsed (`FLOOD_WAIT_%d`, `FLOOD_PREMIUM_WAIT_%d`, `SLOWMODE_WAIT_%d`), raw, or any 420 flood error. */
function waitOf(error: tl.RpcError): { name: string; seconds: number } | undefined {
  if (tl.RpcError.is(error, 'FLOOD_WAIT_%d')) return { name: 'FLOOD_WAIT', seconds: error.seconds }
  if (tl.RpcError.is(error, 'FLOOD_PREMIUM_WAIT_%d')) return { name: 'FLOOD_PREMIUM_WAIT', seconds: error.seconds }
  if (tl.RpcError.is(error, 'SLOWMODE_WAIT_%d')) return { name: 'SLOWMODE_WAIT', seconds: error.seconds }
  const raw = /^(FLOOD_WAIT|FLOOD_PREMIUM_WAIT|SLOWMODE_WAIT)_(\d+)$/.exec(error.text as string)
  if (raw) return { name: raw[1]!, seconds: Number(raw[2]) }
  if (error.code === 420) {
    const seconds = 'seconds' in error && typeof error.seconds === 'number' ? error.seconds : 1
    return { name: error.text as string, seconds }
  }
  return undefined
}

/**
 * Classify a failure of a Telegram call.
 *
 * @param error - anything an mtcute call rejected with.
 * @returns the classified error; the platform error name is its `code`.
 */
export function classify(error: unknown): PlatformError {
  if (PlatformError.is(error)) return error
  if (tl.RpcError.is(error)) {
    const wait = waitOf(error)
    if (wait) {
      return new PlatformError('rate-limit', `telegram: ${wait.name} (wait ${wait.seconds} s)`, {
        code: wait.name,
        retryAfterMs: wait.seconds * 1000,
        published: 'no',
        cause: error,
      })
    }
    const kind = kindOf(error)
    // A server-side failure (5xx) may have happened after the message was stored; every other answer published nothing.
    return new PlatformError(kind, `telegram: ${error.code} ${error.text}`, {
      code: error.text,
      ...kind === 'retryable' ? {} : { published: 'no' },
      cause: error,
    })
  }
  if (error instanceof MtTimeoutError) return new PlatformError('retryable', `telegram: request timed out`, { cause: error })
  const message = error instanceof Error ? error.message : String(error)
  if (error instanceof Error && error.name === 'AbortError') return new PlatformError('fatal', `telegram: ${message}`, { cause: error })
  // A connection failure: whether the platform received the request is unknown.
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (typeof code === 'string' && /^E[A-Z0-9_]+$/.test(code)) return new PlatformError('retryable', `telegram: ${message}`, { code, cause: error })
  return new PlatformError('fatal', `telegram: ${message}`, { cause: error })
}
