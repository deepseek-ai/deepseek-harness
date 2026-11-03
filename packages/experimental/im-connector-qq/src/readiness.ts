/**
 * Readiness of a QQ application for its connector bot. The check asks the token endpoint
 * (`POST https://bots.qq.com/app/getAppAccessToken { appId, clientSecret }`) for an access token; the platform offers
 * no read of an application's granted gateway intents, so an accepted token is reported as `ready`.
 *
 * Issue codes: `credentials` — the platform refuses the application id or secret.
 */
import { DEFAULT_TOKEN_URL } from '@deepseek-ai/cordis-plugin-im-adapter-qq'
import type { ImBotReadiness } from '@deepseek-ai/dsh-experimental-im-connector'
import { z } from 'zod'
import type { BindingPoster } from './binding.ts'

/** What {@link checkApp} inspects. */
export interface ReadinessRequest {
  appId: string
  secret: string
  signal: AbortSignal
  post: BindingPoster
}

const TokenAnswer = z.object({
  access_token: z.string().optional(),
  code: z.number().optional(),
  message: z.string().optional(),
})

/**
 * Inspect one application.
 * @param request - its credentials, the transport and the cancellation signal.
 * @returns `ready` when a token is issued, `incomplete` with a `credentials` issue when the platform refuses, or
 *   `unknown` when the request fails or the answer is unreadable.
 * @throws the signal's reason when it is aborted.
 */
export async function checkApp(request: ReadinessRequest): Promise<ImBotReadiness> {
  const { signal } = request
  let body: unknown
  try {
    body = await request.post(DEFAULT_TOKEN_URL, { appId: request.appId, clientSecret: request.secret }, signal)
  } catch (error) {
    signal.throwIfAborted()
    return { kind: 'unknown', error: error instanceof Error ? error.message : String(error) }
  }
  const answer = TokenAnswer.safeParse(body)
  if (!answer.success) return { kind: 'unknown', error: `unexpected answer from ${DEFAULT_TOKEN_URL}` }
  if (answer.data.access_token) return { kind: 'ready' }
  if (answer.data.code === undefined) return { kind: 'unknown', error: `${DEFAULT_TOKEN_URL} issued no access token` }
  const reason = answer.data.message ?? `code ${answer.data.code}`
  return { kind: 'incomplete', issues: [{ code: 'credentials', message: `The application id or secret is refused: ${reason}` }] }
}
