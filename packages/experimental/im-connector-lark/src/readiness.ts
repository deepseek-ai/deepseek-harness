/**
 * Readiness of a Feishu / Lark application for its connector bot, read as the application itself.
 *
 * The check obtains a tenant access token with the bot's credentials, then reads the application's published
 * versions (`GET application/v6/applications/{id}/app_versions`) for its tenant scopes and events, and the
 * application (`GET application/v6/applications/{id}`) for its subscribed callbacks. Issue codes:
 *
 * - `credentials` — the platform refuses the application id or secret.
 * - `unpublished` — the application has no published version; `url` is its console page.
 * - `review` — no version is published and the latest one awaits the tenant administrator's review; `url` is its
 *   console page.
 * - `unreadable` — the platform refuses the reads for a missing scope of the application's own (`99991672`), as it
 *   does while the scopes the application requested still await approval; `url` is its permission page.
 * - `scopes` / `events` / `callbacks` — required items are missing from the published version; `items` names them
 *   and `url` is the launcher page that adds them.
 */
import { AccessToken, LarkApiError, resolveBaseUrl } from '@deepseek-ai/cordis-plugin-im-adapter-lark'
import type { TenantAccessTokenResult } from '@deepseek-ai/cordis-plugin-im-adapter-lark'
import type { ImBotIssue, ImBotReadiness } from '@deepseek-ai/dsh-experimental-im-connector'
import { z } from 'zod'
import { consoleUrl, launcherUrl, type LarkBotOptions, type LarkRequirements, permissionUrl, requiredItems } from './manifest.ts'
import type { LarkTransport } from './transport.ts'

/** Status of a published version in `app_versions`. */
const PUBLISHED = 1

/** Status of a version that awaits the administrator's review in `app_versions`. */
const UNDER_REVIEW = 3

/** Platform error code of a call the application lacks a scope for. */
const SCOPE_MISSING = 99991672

/** A read the platform answered with an error code. */
class ReadRefused extends Error {
  constructor(url: string, readonly code: number, msg: string | undefined) {
    super(`${url} answered ${code}: ${msg ?? 'no message'}`)
    this.name = 'ReadRefused'
  }
}

/** What {@link checkApp} inspects. */
export interface ReadinessRequest {
  appId: string
  secret: string
  options: LarkBotOptions
  signal: AbortSignal
  transport: LarkTransport
}

const Envelope = z.object({ code: z.number(), msg: z.string().optional() })

const Versions = z.object({
  data: z.object({
    items: z.array(z.object({
      status: z.number().optional(),
      publish_time: z.union([z.string(), z.number()]).nullish(),
      event_infos: z.array(z.object({ event_type: z.string().optional() })).nullish(),
      scopes: z.array(z.object({ scope: z.string().optional(), token_types: z.array(z.string()).nullish() })).nullish(),
    })).nullish(),
  }),
})

const Application = z.object({
  data: z.object({
    app: z.object({
      callback_info: z.object({ subscribed_callbacks: z.array(z.string()).nullish() }).nullish(),
    }),
  }),
})

async function read<T>(schema: z.ZodType<T>, request: ReadinessRequest, url: string, token: string): Promise<T> {
  const body = await request.transport.get(url, token, request.signal)
  const envelope = Envelope.safeParse(body)
  if (!envelope.success) throw new Error(`unexpected answer from ${url}`)
  if (envelope.data.code !== 0) throw new ReadRefused(url, envelope.data.code, envelope.data.msg)
  const parsed = schema.safeParse(body)
  if (!parsed.success) throw new Error(`unexpected answer from ${url}`)
  return parsed.data
}

function missing(required: string[], present: Iterable<string>): string[] {
  const have = new Set(present)
  return required.filter(item => !have.has(item))
}

/**
 * Inspect one application.
 * @param request - its credentials and options, the transport and the cancellation signal.
 * @returns `ready`, `incomplete` with the issues above, or `unknown` when a read failed or answered an error.
 * @throws the signal's reason when it is aborted.
 */
export async function checkApp(request: ReadinessRequest): Promise<ImBotReadiness> {
  const { appId, options, signal } = request
  const base = resolveBaseUrl({ platform: options.platform })
  try {
    let token: string
    try {
      token = await new AccessToken({
        appId, appSecret: request.secret, baseUrl: base,
        // The token reader checks every field of the answer it uses.
        post: async (url, data) => await request.transport.post(url, data, signal) as TenantAccessTokenResult,
      }).get(signal)
    } catch (error) {
      if (!LarkApiError.is(error)) throw error
      return { kind: 'incomplete', issues: [{ code: 'credentials', message: `The application id or secret is refused: ${error.message}` }] }
    }
    const root = `${base}application/v6/applications/${encodeURIComponent(appId)}`
    const versions = await read(Versions, request, `${root}/app_versions?lang=zh_cn&page_size=2`, token)
    const items = versions.data.items ?? []
    const published = items.find(item => item.status === PUBLISHED && item.publish_time != null && item.publish_time !== '')
    if (published === undefined) {
      const url = consoleUrl(options.platform, appId)
      const issue: ImBotIssue = items[0]?.status === UNDER_REVIEW
        ? { code: 'review', message: 'The latest application version awaits the administrator\'s review.', url }
        : { code: 'unpublished', message: 'The application has no published version.', url }
      return { kind: 'incomplete', issues: [issue] }
    }
    const application = await read(Application, request, `${root}?lang=zh_cn`, token)
    const required = requiredItems(options)
    const lacking: LarkRequirements = {
      // A scope without token types carries no identity restriction.
      scopes: missing(required.scopes, (published.scopes ?? [])
        .filter(scope => scope.token_types == null || scope.token_types.includes('tenant'))
        .flatMap(scope => scope.scope === undefined ? [] : [scope.scope])),
      events: missing(required.events, (published.event_infos ?? [])
        .flatMap(event => event.event_type === undefined ? [] : [event.event_type])),
      callbacks: missing(required.callbacks, application.data.app.callback_info?.subscribed_callbacks ?? []),
    }
    const url = launcherUrl(options.platform, appId, lacking)
    const issues: ImBotIssue[] = []
    if (lacking.scopes.length > 0) issues.push({ code: 'scopes', message: 'Required permission scopes are not granted.', items: lacking.scopes, url })
    if (lacking.events.length > 0) issues.push({ code: 'events', message: 'Required events are not subscribed.', items: lacking.events, url })
    if (lacking.callbacks.length > 0) issues.push({ code: 'callbacks', message: 'Required callbacks are not subscribed.', items: lacking.callbacks, url })
    return issues.length === 0 ? { kind: 'ready' } : { kind: 'incomplete', issues }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ReadRefused && error.code === SCOPE_MISSING) {
      return {
        kind: 'incomplete',
        issues: [{
          code: 'unreadable',
          message: `The application cannot read its own setup; its requested scopes may still await approval. ${error.message}`,
          url: permissionUrl(options.platform, appId),
        }],
      }
    }
    return { kind: 'unknown', error: error instanceof Error ? error.message : String(error) }
  }
}
