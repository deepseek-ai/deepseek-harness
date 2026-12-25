/** Validated platform HTTP messages and restricted browser destinations. */
import { z } from 'zod'
import type { AccountNotificationEvent, AccountNotificationId, SignInErrorCode } from './types.ts'

/** Request header carrying the account token on every request the token authenticates. */
export const ACCOUNT_TOKEN_HEADER = 'x-dsh-auth-token'

/** Protocol errors expose a stable code, never a response body or authorization URL. */
export class PlatformAuthError extends Error {
  /** @param code - safe error classification. */
  constructor(readonly code: SignInErrorCode) { super(`account: ${code}`) }
}

/** An authenticated Platform request was rejected with HTTP 401 or code 40003. */
export class AccountUnauthorizedError extends PlatformAuthError {
  constructor() { super('expired') }
}

/**
 * Accept HTTPS platform endpoints, or explicitly configured loopback development HTTP.
 * @param value - configured origin.
 * @param allowLoopbackHttp - development-only opt-in.
 * @param field - configuration field named in validation errors.
 * @returns normalized origin.
 */
export function platformOrigin(value: string, allowLoopbackHttp: boolean,
  field: 'platformOrigin' | 'harnessOrigin'): string {
  const url = new URL(value)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash
    || !(url.protocol === 'https:' || (allowLoopbackHttp && loopback && url.protocol === 'http:'))) {
    throw new Error(`account: ${field} must be an HTTPS origin or explicitly enabled loopback HTTP origin`)
  }
  return url.origin
}

/**
 * Validate platform-owned browser destinations without forwarding arbitrary URLs.
 * @param value - returned browser URL.
 * @param origin - configured platform origin.
 * @param path - fixed authorize or completion path.
 * @param rewriteOrigin - map validated browser pages to the configured development origin.
 * @returns normalized URL on the configured origin.
 */
export function browserUrl(value: string, origin: string, path: string, rewriteOrigin = false): string {
  let url: URL
  try { url = new URL(value) } catch {
    console.error('[deepseek-account] browser URL rejected', { path, reason: 'invalid-url' })
    throw new PlatformAuthError('protocol')
  }
  const allowedOrigin = url.origin === origin || (rewriteOrigin && url.protocol === 'https:')
  if (!allowedOrigin || url.pathname !== path || url.username || url.password || url.hash) {
    console.error('[deepseek-account] browser URL rejected', {
      path, originMismatch: !allowedOrigin, pathMismatch: url.pathname !== path,
      hasCredentials: Boolean(url.username || url.password), hasFragment: Boolean(url.hash),
    })
    throw new PlatformAuthError('protocol')
  }
  return rewriteOrigin ? `${origin}${url.pathname}${url.search}` : url.href
}

/**
 * Validate Host-only deployment headers without exposing their values in diagnostics.
 * @param values - configured headers for the Platform origin.
 * @returns normalized headers; authorization, routing and framing remain provider-owned.
 */
export function platformHeaders(values: Record<string, string>): Record<string, string> {
  const headers = new Headers()
  const names = new Set<string>()
  for (const [name, value] of Object.entries(values)) {
    const key = name.toLowerCase()
    if (['authorization', ACCOUNT_TOKEN_HEADER, 'host', 'content-length', 'transfer-encoding', 'connection', 'content-type'].includes(key)
      || names.has(key)) throw new Error('account: requestHeaders contains a reserved or duplicate header')
    names.add(key)
    try { headers.set(name, value) }
    catch { throw new Error('account: requestHeaders contains an invalid header') }
  }
  return Object.fromEntries(headers)
}

const envelope = z.object({ code: z.literal(0), data: z.object({ biz_code: z.number().int(), biz_data: z.unknown() }) })
/** Successful initialization response. */
export const initialization = z.object({
  authorize_url: z.url(), authorize_id: z.string().min(1), expires_in: z.number().positive(),
})
/** Successful code exchange response. */
export const exchange = z.object({ token: z.string().regex(/^[\x21-\x7e]+$/), authorized_url: z.url(), user: z.unknown().optional() })

/**
 * Read one bounded platform response; non-cancellation failures emit non-secret diagnostics to stderr.
 * @param origin - validated platform origin.
 * @param method - platform endpoint suffix.
 * @param body - protocol request, never logged.
 * @param signal - attempt cancellation and timeout.
 * @param headers - validated deployment headers for this origin.
 * @returns successful business payload, validated by its caller.
 */
export async function requestPlatform(origin: string, method: string, body: unknown,
  signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
  return platformRequest(`${origin}/auth-api/v0/dsh/${method}`, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
  }, signal)
}

/**
 * Fetch a fixed Platform account endpoint with the grant kept in Host request headers.
 * @param origin - configured and grant-matched origin.
 * @param path - account endpoint.
 * @param token - account grant.
 * @param signal - credential lifetime and request timeout.
 * @param headers - validated deployment headers for this origin.
 * @returns successful business payload.
 */
export function requestAccount(origin: string, path: '/auth-api/v0/users/current' | '/api/v0/users/get_user_summary',
  token: string,
  signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
  return platformRequest(`${origin}${path}`, { method: 'GET', headers: accountHeaders(headers, token) }, signal)
}

/**
 * Read unconsumed account notifications in server order.
 * @param origin - configured account API origin.
 * @param token - stored account grant.
 * @param signal - credential lifetime and request timeout.
 * @param headers - deployment and client identity headers for this origin.
 * @returns successful business payload holding the notification list.
 */
export function requestNotifications(origin: string, token: string,
  signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
  return platformRequest(`${origin}/api/v0/users/notifications/list`,
    { method: 'GET', headers: accountHeaders(headers, token) }, signal)
}

/**
 * Read localized notification content, including a consumed notification.
 * @param origin - configured account API origin.
 * @param token - stored account grant.
 * @param id - notification requested by its owning account.
 * @param signal - credential lifetime and request timeout.
 * @param headers - deployment and client identity headers for this origin.
 * @returns successful business payload containing one notification.
 */
export function requestNotificationContent(origin: string, token: string, id: AccountNotificationId,
  signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
  return platformRequest(`${origin}/api/v0/users/notifications/content?id=${encodeURIComponent(id)}`,
    { method: 'GET', headers: accountHeaders(headers, token) }, signal)
}

/**
 * Report an account notification interaction to the events endpoint.
 * @param origin - configured account API origin.
 * @param token - stored account grant.
 * @param id - notification the user interacted with.
 * @param event - displayed frame, business-action click, or explicit dismissal.
 * @param signal - credential lifetime and request timeout.
 * @param headers - deployment and client identity headers for this origin.
 * @returns successful business payload containing the consumption decision.
 */
export function requestNotificationEvent(origin: string, token: string, id: AccountNotificationId,
  event: AccountNotificationEvent, signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
  return platformRequest(`${origin}/api/v0/users/notifications/events`, {
    method: 'POST', headers: { ...accountHeaders(headers, token), 'content-type': 'application/json' },
    body: JSON.stringify({ notification_id: id, type: event }),
  }, signal)
}

/** The business code and data of one answer; their meaning belongs to the API that answered. */
export interface ApiAnswer {
  /** `biz_code` of the answer; zero and the endpoint's documented non-zero codes are all outcomes, not failures. */
  readonly bizCode: number
  /** `biz_data` of the answer, not yet validated. */
  readonly bizData: unknown
}

// The grant is provider-owned; deployment requestHeaders cannot override it or the client identity.
function accountHeaders(headers: Record<string, string>, token: string): Record<string, string> {
  return { ...headers, [ACCOUNT_TOKEN_HEADER]: token }
}

/**
 * End the Platform session using its existing logout endpoint.
 * @param origin - configured account API origin.
 * @param token - stored account token.
 * @param signal - logout request deadline.
 * @param headers - validated deployment headers for this origin.
 * @returns after Platform confirms logout.
 */
export async function logoutAccount(origin: string, token: string,
  signal: AbortSignal, headers: Record<string, string>): Promise<void> {
  await platformRequest(`${origin}/auth-api/v0/users/logout`, {
    method: 'POST', headers: { ...headers, [ACCOUNT_TOKEN_HEADER]: token },
  }, signal)
}

/**
 * Whether a signal was cancelled by its caller; a standard TimeoutError abort is a failure to diagnose, not a cancellation.
 * @param signal - the signal a request was sent with.
 * @returns true for an abort that is no timeout.
 */
export function callerCancelled(signal: AbortSignal): boolean {
  const reason: unknown = signal.reason
  return signal.aborted && !(reason instanceof Error && reason.name === 'TimeoutError')
}

async function platformRequest(url: string, init: RequestInit, signal: AbortSignal): Promise<unknown> {
  return (await platformAnswer(url, init, signal, false)).bizData
}

/**
 * Send one request to a Platform or Harness API and read its bounded answer. With `business` unset, a non-zero
 * business code is a protocol failure; with it set, every business code is returned for the caller to interpret.
 */
async function platformAnswer(url: string, init: RequestInit, signal: AbortSignal, business: boolean): Promise<ApiAnswer> {
  const path = new URL(url).pathname
  let response: Response
  try {
    response = await fetch(url, { ...init, redirect: 'error', signal })
  } catch {
    if (!callerCancelled(signal)) console.error('[deepseek-account] request failed', { path, errorCode: 'no-response', aborted: signal.aborted })
    throw new PlatformAuthError('no-response')
  }
  return parseAnswer(response, {
    path, authenticated: new Headers(init.headers).has(ACCOUNT_TOKEN_HEADER), business, quiet: () => callerCancelled(signal),
  })
}

/** How one response is parsed and what its diagnostics name. */
export interface AnswerOptions {
  /** Request path named in diagnostics; undefined when the response does not record its URL. */
  readonly path: string | undefined
  /** Whether the request carried the account token, so HTTP 401 and code 40003 mean that token was rejected. */
  readonly authenticated: boolean
  /** False makes a non-zero business code a protocol failure; true returns every business code. */
  readonly business: boolean
  /** Whether a failure prints no diagnostic; read when the failure occurs. */
  readonly quiet: () => boolean
}

/**
 * Parse one response of a Platform or Harness API: at most 64 KiB of JSON in the envelope
 * `{ code, data: { biz_code, biz_data } }`. A failure prints a diagnostic without response content.
 * @param response - the response; its body is consumed or cancelled.
 * @param options - how the response is parsed and what its diagnostics name.
 * @returns the business code and data of the answer.
 * @throws {AccountUnauthorizedError} for HTTP 401 or code 40003 answering an authenticated request.
 * @throws {PlatformAuthError} `network` for another unsuccessful status, `protocol` for a body that cannot be
 *   read, exceeds the limit, is no JSON, or is no envelope.
 */
export async function parseAnswer(response: Response, options: AnswerOptions): Promise<ApiAnswer> {
  const { path, authenticated, business, quiet } = options
  if (response.status === 401 && authenticated) {
    if (!quiet()) console.error('[deepseek-account] request failed', { path, status: response.status, errorCode: 'expired' })
    await response.body?.cancel()
    throw new AccountUnauthorizedError()
  }
  if (!response.ok || response.body === null) {
    if (!quiet()) console.error('[deepseek-account] request failed', { path, status: response.status, errorCode: 'network' })
    await response.body?.cancel()
    throw new PlatformAuthError('network')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  let stage = 'read-body'
  let codes: { code: number; data?: { biz_code: number } | undefined } | undefined
  let validationError: z.ZodError | undefined
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      size += next.value.byteLength
      if (size > 65_536) {
        stage = 'body-limit'
        throw new PlatformAuthError('protocol')
      }
      chunks.push(next.value)
    }
    stage = 'parse-json'
    const payload: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const responseCodes = z.object({ code: z.number().int(), data: z.object({ biz_code: z.number().int() }).optional() }).safeParse(payload)
    if (responseCodes.success) codes = responseCodes.data
    const authorization = z.object({ code: z.literal(40003) }).safeParse(payload)
    if (authorization.success && authenticated) {
      throw new AccountUnauthorizedError()
    }
    stage = 'envelope'
    const parsed = envelope.safeParse(payload)
    if (!parsed.success) {
      validationError = parsed.error
      throw new PlatformAuthError('protocol')
    }
    stage = 'business-code'
    const { biz_code: bizCode, biz_data: bizData } = parsed.data.data
    if (bizCode !== 0 && !business) {
      // TODO(product-error-ui): Apply product-defined copy and UI behavior for the supplied biz_code values.
      // Business failures use the existing generic failure UI until then; backend messages stay Host-only.
      throw new PlatformAuthError('protocol')
    }
    return { bizCode, bizData }
  } catch (error) {
    if (!quiet()) console.error('[deepseek-account] response rejected', {
      path, status: response.status, stage, code: codes?.code, bizCode: codes?.data?.biz_code,
      issues: validationError?.issues.map(issue => ({ path: issue.path, code: issue.code })),
      errorCode: error instanceof PlatformAuthError ? error.code : 'protocol',
    })
    if (error instanceof PlatformAuthError) throw error
    throw new PlatformAuthError('protocol')
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

/**
 * Accept a browser-accessible loopback HTTP origin for local or SSH-forwarded login.
 * @param value - loopback HTTP origin with an explicit port supplied by the authenticated initiating client.
 * @returns normalized origin; remote domains and path-based proxies are unsupported.
 */
export function loginOrigin(value: string): string {
  let url: URL
  try { url = new URL(value) } catch { throw new PlatformAuthError('protocol') }
  const explicitPort = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):([0-9]+)\/?$/i.exec(value)?.[1]
  if (explicitPort === undefined || Number(explicitPort) === 0
    || url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new PlatformAuthError('protocol')
  }
  return `${url.protocol}//${url.hostname}:${Number(explicitPort)}`
}
