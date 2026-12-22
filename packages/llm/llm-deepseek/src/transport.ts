/** Normalize HTTP and in-band Messages errors into provider-neutral failures. */

import { brandString } from '@deepseek-ai/dsh-brand'
import { isContextWindowExceededError, isQuotaExceededError, LlmError, type ProviderRequestId, type ProviderTraceId } from '@deepseek-ai/dsh-llm'
import type { BuiltinLlmFailureCode, LlmFailure } from '@deepseek-ai/dsh-llm'

/** Read only provider error fields used by bounded Files recovery.
 * @param raw - decoded HTTP error response.
 * @returns code, type, and message text, without unrelated response fields.
 */
export function providerErrorDetail(raw: unknown): string {
  const error = typeof raw === 'object' && raw !== null && 'error' in raw ? raw.error : undefined
  if (typeof error !== 'object' || error === null) return ''
  const fields = error as Record<string, unknown>
  return [fields.code, fields.type, fields.message].filter((value): value is string => typeof value === 'string').join(' ')
}

/** Provider-requested wait, in milliseconds, for an HTTP retry.
 * @param headers - headers from the rejected response.
 * @returns a positive delay for a numeric or HTTP-date Retry-After.
 */
export function retryAfterMs(headers?: Headers): number | undefined {
  const retry = headers?.get('retry-after')
  const delay = retry == null ? NaN : /^\d+(?:\.\d+)?$/u.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()
  return Number.isFinite(delay) && delay > 0 ? delay : undefined
}

/** Request and trace identifiers of one HTTP response; a response may carry either, both, or neither. */
export type ResponseIdentity = Pick<LlmFailure, 'requestId' | 'traceId'>

/**
 * Response headers that carry a request identifier, in lookup order. The official API names it
 * `x-ds-request-id` and assigns it only to a request that reached the API; a gateway in front of the
 * endpoint may send one of the other names.
 */
const REQUEST_ID_HEADERS = ['x-ds-request-id', 'request-id', 'x-request-id', 'x-deepseek-request-id']

/** Response header carrying the official endpoint's trace identifier, assigned before a request reaches the API. */
const TRACE_ID_HEADER = 'x-ds-trace-id'

/** Read the identifiers the endpoint assigned to one HTTP response.
 * @param headers - headers of that response.
 * @returns the first non-empty request identifier and the trace identifier, each absent when the response carries none.
 */
export function responseIdentity(headers?: Headers): ResponseIdentity {
  const requestId = REQUEST_ID_HEADERS.map(name => headers?.get(name)).find(Boolean)
  const traceId = headers?.get(TRACE_ID_HEADER)
  return {
    ...requestId ? { requestId: brandString<ProviderRequestId>(requestId) } : {},
    ...traceId ? { traceId: brandString<ProviderTraceId>(traceId) } : {},
  }
}

/** Classify a provider error without trusting arbitrary response fields.
 * @param raw - decoded response or in-band error event.
 * @param status - HTTP status when the error preceded streaming.
 * @param headers - response headers for retry delay and request identity.
 * @returns a stable error consumed by LlmRuntime and llm-retry.
 */
export function providerError(raw: unknown, status: number | undefined, headers?: Headers): LlmError {
  const envelope = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
  const error = typeof envelope.error === 'object' && envelope.error !== null ? envelope.error as Record<string, unknown> : {}
  const message = typeof error.message === 'string' ? error.message : `DeepSeek Messages request failed (${status ?? 'stream error'})`
  const type = typeof error.type === 'string' ? error.type : ''
  const detail = `${type} ${typeof error.code === 'string' ? error.code : ''} ${message}`
  let code: BuiltinLlmFailureCode
  if (status === 401 || status === 403 || ['authentication_error', 'permission_error'].includes(type)) code = 'AUTH'
  else if (isQuotaExceededError(detail) || status === 402) code = 'QUOTA'
  else if (status === 429 || type === 'rate_limit_error') code = 'RATE_LIMIT'
  else if (isContextWindowExceededError(detail)) code = 'CONTEXT_WINDOW_EXCEEDED'
  else if (status === 400 || status === 413 || type === 'invalid_request_error') code = 'INVALID_REQUEST'
  else if ((status !== undefined && status >= 500) || ['api_error', 'overloaded_error'].includes(type)) code = 'SERVER'
  else code = status === undefined ? 'SERVER' : `HTTP_${status}`
  const delay = retryAfterMs(headers)
  return new LlmError(message, code, {
    ...status === undefined ? {} : { status },
    ...responseIdentity(headers),
    ...delay !== undefined ? { providerRetryAfterMs: delay } : {},
  })
}
