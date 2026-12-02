/**
 * Feishu / Lark application registration: the device flow that creates a new application when the human scans a QR
 * code, as the official SDK and CLI run it.
 *
 * `POST {accounts}/oauth/v1/app/registration` (form-encoded) with `action=begin` answers a device code, a user code,
 * a poll interval and an expiry; registration always begins on the Feishu accounts host. The human opens
 * the `verification_uri_complete` page of the answer (`/page/launcher?user_code=…`) on the chosen product's open host,
 * with the official SDK's presets: `from=sdk`, `tp=sdk`, `source`, `name`, `createOnly` and `addons`. Polling with
 * `action=poll` answers RFC 8628 errors (`authorization_pending`, `slow_down`, `access_denied`, `expired_token`)
 * until it carries `client_id` and `client_secret`. A poll whose `user_info.tenant_brand` names the other product
 * moves polling to that product's accounts host once, immediately; the credentials belong to the product they were issued on.
 */
import type { LarkPlatform } from '@deepseek-ai/cordis-plugin-im-adapter-lark'
import { z } from 'zod'
import { encodeAddons, LARK_HOSTS, type LarkRequirements } from './manifest.ts'

/** The `source` the creation page records for this integration. */
export const REGISTRATION_SOURCE = 'deepseek-harness'

/** Route of the registration endpoint below an accounts host. */
const REGISTRATION_PATH = '/oauth/v1/app/registration'

/** Protocol defaults when the begin answer omits them, in seconds. */
const DEFAULT_INTERVAL_S = 5
const DEFAULT_EXPIRY_S = 600
/** Longest wait between polls after `slow_down` or failed requests, in milliseconds. */
const MAX_INTERVAL_MS = 60_000

/**
 * Form POST of one registration request. It resolves with the decoded JSON body whatever the HTTP status, because
 * the protocol answers its errors with status 400, and rejects on a transport failure or a body that is not JSON.
 */
export type RegistrationPoster = (url: string, form: URLSearchParams, signal: AbortSignal) => Promise<unknown>

/** How {@link registerApp} reaches the platform and waits. */
export interface RegistrationOptions {
  /** The product whose page the human opens. */
  platform: LarkPlatform
  /** Application name the creation page offers. */
  name: string
  /** Scopes, events and callbacks the creation page adds to the platform's default template. */
  items: LarkRequirements
  signal: AbortSignal
  post: RegistrationPoster
  /**
   * Wait between polls.
   * @param ms - how long to wait.
   * @param signal - rejects the wait with its reason when aborted.
   */
  delay(ms: number, signal: AbortSignal): Promise<void>
  /** Current time in epoch milliseconds. */
  now(): number
  /**
   * Called once the page exists.
   * @param page - the page the human opens or scans, and the user code it shows.
   */
  onPage(page: RegistrationPage): void
}

/** The page of one registration. */
export interface RegistrationPage {
  url: string
  userCode: string
  /** When the registration expires, in epoch milliseconds. */
  expiresAt: number
}

/** A registered application. */
export interface RegisteredApp {
  appId: string
  secret: string
  /** Open id of the human who created it, when the platform reported one. */
  openId?: string | undefined
  /** The product it was issued on. */
  platform: LarkPlatform
}

/**
 * Why a registration ended without an application.
 *
 * - `denied` — the human refused on the page.
 * - `expired` — the device code expired before the human finished.
 * - `protocol` — the platform answered something the flow cannot continue from.
 */
export type LarkRegistrationErrorCode = 'denied' | 'expired' | 'protocol'

/** A registration that ended without an application. */
export class LarkRegistrationError extends Error {
  override name = 'LarkRegistrationError'
  constructor(readonly code: LarkRegistrationErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
  }
}

const UserInfo = z.object({
  open_id: z.string().optional(),
  tenant_brand: z.string().optional(),
}).optional()

const BeginAnswer = z.object({
  device_code: z.string().optional(),
  user_code: z.string().optional(),
  verification_uri_complete: z.string().optional(),
  interval: z.number().optional(),
  expire_in: z.number().optional(),
  expires_in: z.number().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
})

const PollAnswer = z.object({
  client_id: z.string().optional(),
  client_secret: z.string().optional(),
  user_info: UserInfo,
  error: z.string().optional(),
  error_description: z.string().optional(),
})

function endpoint(platform: LarkPlatform): string {
  return new URL(REGISTRATION_PATH, LARK_HOSTS[platform].accounts).href
}

function brandOf(value: string | undefined): LarkPlatform | undefined {
  return value === 'feishu' || value === 'lark' ? value : undefined
}

function positive(value: number | undefined, fallback: number): number {
  return value !== undefined && value > 0 ? value : fallback
}

/**
 * Create one application through the human's scan.
 * @param options - the product, the creation-page presets, the transport and the clock.
 * @returns the new application's credentials.
 * @throws LarkRegistrationError when the human refuses, the code expires or the platform answers an error; the
 *   signal's reason when it is aborted; the transport's error when the begin request fails.
 */
export async function registerApp(options: RegistrationOptions): Promise<RegisteredApp> {
  const { signal } = options
  const begin = BeginAnswer.safeParse(await options.post(endpoint('feishu'), new URLSearchParams({
    action: 'begin',
    archetype: 'PersonalAgent',
    auth_method: 'client_secret',
    request_user_info: 'open_id tenant_brand',
  }), signal))
  if (!begin.success || begin.data.error !== undefined || !begin.data.device_code || !begin.data.user_code) {
    const reason = begin.success ? begin.data.error_description ?? begin.data.error : undefined
    throw new LarkRegistrationError('protocol', `Lark app registration could not begin: ${reason ?? 'unexpected answer'}`)
  }
  const { device_code: deviceCode, user_code: userCode } = begin.data
  const expiresAt = options.now() + positive(begin.data.expire_in ?? begin.data.expires_in, DEFAULT_EXPIRY_S) * 1000
  // Only the path and query of the answer are used: the page always opens on the chosen product's own host.
  const complete = begin.data.verification_uri_complete
  const answered = complete === undefined ? null : URL.parse(complete)
  const page = new URL(answered === null ? '/page/launcher' : answered.pathname + answered.search, LARK_HOSTS[options.platform].open)
  page.searchParams.set('user_code', userCode)
  page.searchParams.set('from', 'sdk')
  page.searchParams.set('tp', 'sdk')
  page.searchParams.set('source', REGISTRATION_SOURCE)
  page.searchParams.set('name', options.name)
  page.searchParams.set('createOnly', 'true')
  page.searchParams.set('addons', encodeAddons(options.items))
  options.onPage({ url: page.href, userCode, expiresAt })

  let interval = positive(begin.data.interval, DEFAULT_INTERVAL_S) * 1000
  let polled: LarkPlatform = 'feishu'
  let switched = false
  let wait = false
  for (;;) {
    if (wait) await options.delay(interval, signal)
    wait = true
    signal.throwIfAborted()
    if (options.now() >= expiresAt) throw new LarkRegistrationError('expired', 'Lark app registration expired before it was confirmed.')
    let answer: z.infer<typeof PollAnswer>
    try {
      answer = PollAnswer.parse(await options.post(endpoint(polled), new URLSearchParams({ action: 'poll', device_code: deviceCode }), signal))
    } catch {
      signal.throwIfAborted()
      // A failed or unreadable poll is retried until the code expires, more slowly each time.
      interval = Math.min(interval + 1000, MAX_INTERVAL_MS)
      continue
    }
    const brand = brandOf(answer.user_info?.tenant_brand)
    if (!switched && brand !== undefined && brand !== polled) {
      polled = brand
      switched = true
      wait = false
      continue
    }
    if (answer.error === undefined) {
      if (!answer.client_id || !answer.client_secret) continue
      if (brand !== undefined && brand !== polled) {
        throw new LarkRegistrationError('protocol', `Lark app registration issued credentials on ${polled} for a ${brand} tenant.`)
      }
      return { appId: answer.client_id, secret: answer.client_secret, openId: answer.user_info?.open_id, platform: polled }
    }
    switch (answer.error) {
      case 'authorization_pending':
        continue
      case 'slow_down':
        interval = Math.min(interval + 5000, MAX_INTERVAL_MS)
        continue
      case 'access_denied':
        throw new LarkRegistrationError('denied', 'The Lark app registration was refused.')
      case 'expired_token':
      case 'invalid_grant':
        throw new LarkRegistrationError('expired', 'Lark app registration expired before it was confirmed.')
      default:
        throw new LarkRegistrationError('protocol', `Lark app registration failed: ${answer.error_description ?? answer.error}`)
    }
  }
}
