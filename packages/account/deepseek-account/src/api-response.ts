/**
 * What a package that calls a Harness business API shares with the account service at run time: the name of the
 * Harness domain, and the parser of the responses that the Harness and Platform origins answer with. Their JSON
 * answers share one envelope, `{ code, data: { biz_code, biz_data } }`. The model API under `api.deepseek.com`
 * answers without that envelope and is not parsed here. The caller sends the request itself, with the endpoint and
 * headers `ctx.deepseekAccount.authorize()` released.
 * @module @deepseek-ai/dsh-deepseek-account/api-response
 */
import { AccountUnauthorizedError, callerCancelled, parseAnswer } from './protocol.ts'
import type { AccountBizApiDomain } from './types.ts'

/**
 * The Harness API domain, passed to `ctx.deepseekAccount.authorize()` by every request to that API. Its origin is
 * the account service's `harnessOrigin`.
 */
export const HARNESS_BIZ_API_DOMAIN = 'harness' satisfies AccountBizApiDomain

/**
 * What one response says. `rejected` means the destination refused the sign-in the request carried; otherwise the
 * business code and data are returned unvalidated, because their meaning belongs to the API that answered.
 */
export type AccountApiResponse =
  | { readonly rejected: true }
  | {
    readonly rejected: false
    /** `biz_code` of the answer; zero and the API's documented non-zero codes are all outcomes. */
    readonly bizCode: number
    /** `biz_data` of the answer. */
    readonly bizData: unknown
  }

/**
 * Parse the response to one request sent with an account authorization. The body is read up to 64 KiB and then
 * released. A failure prints a diagnostic that names the request path and the failure and no response content.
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
