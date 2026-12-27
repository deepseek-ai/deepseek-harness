/**
 * Parser of the responses that answer with the envelope `{ code, data: { biz_code, biz_data } }`: the Platform
 * account APIs and the Harness APIs that use it. An API with another response format is not parsed here; its caller
 * reads the response itself. The caller sends the request, with the endpoint and headers that
 * `ctx.deepseekAccount.authorize()` released.
 * @module @deepseek-ai/dsh-deepseek-account/api-response
 */
import { AccountUnauthorizedError, callerCancelled, parseAnswer } from './protocol.ts'
import type { AccountApiResponse } from './types.ts'

/**
 * Parse the response of an API that answers with the envelope, to one request sent with an account authorization.
 * The body is read up to 64 KiB and then released. A failure prints a diagnostic that names the request path and the
 * failure and no response content.
 * After a `rejected` result the caller invalidates the sign-in with the authorization's `reject()`.
 * @param response - the response; its body is consumed or cancelled.
 * @param signal - the signal the request was sent with; while it is cancelled, as opposed to timed out, a failure
 *   prints no diagnostic.
 * @returns `rejected` for HTTP 401 or code 40003, otherwise the business code and data.
 * @throws an `Error` whose message names the failure class, for another unsuccessful status, a body that cannot
 *   be read or exceeds the limit, and an answer that is no envelope.
 */
export async function parseAccountApiResponse(response: Response, signal?: AbortSignal): Promise<AccountApiResponse> {
  try {
    const { bizCode, bizData } = await parseAnswer(response, {
      path: response.url === '' ? undefined : new URL(response.url).pathname,
      authenticated: true, business: true,
      quiet: () => signal !== undefined && callerCancelled(signal),
    })
    return { rejected: false, bizCode, bizData }
  } catch (error) {
    if (error instanceof AccountUnauthorizedError) return { rejected: true }
    throw error
  }
}
