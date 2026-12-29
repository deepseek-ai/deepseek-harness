/**
 * Parser of the responses that answer with the envelope `{ code, data: { biz_code, biz_data } }`: the Platform
 * account APIs and the Harness APIs that use it. The account service offers it as `parseApiResponse()`.
 */
import { AccountUnauthorizedError, callerCancelled, parseAnswer } from './protocol.ts'
import type { AccountApiResponse } from './types.ts'

/**
 * Parse one response in the envelope; `DeepSeekAccount.parseApiResponse()` documents the contract.
 * @param response - the response; its body is consumed or cancelled.
 * @param signal - the signal the request was sent with.
 * @returns `rejected` for HTTP 401 or code 40003, otherwise the business code and data.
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
