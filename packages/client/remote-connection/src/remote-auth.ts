/** Persistent Remote browser credentials, independent of Token authentication and runtime Peers. */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type { CredentialProvider, CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { newDeviceId, readBrowserDeviceDetails } from '@deepseek-ai/dsh-device-hub/identity'
import type { BrowserDeviceKind, DeviceId, DeviceIdentity } from '@deepseek-ai/dsh-device-hub/types'
import { z } from 'zod'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { ConnectionTrustRequest } from '@deepseek-ai/dsh-client-connection'
import { decodeBase64Url as decode, encodeBase64Url as encode } from './base64.ts'

/** Registry key identifying credentials owned by Remote login. */
export const REMOTE_LOGIN_ISSUER = 'client-remote-connection'
const RECORD_KEY = credentialKey(REMOTE_LOGIN_ISSUER, 'browser-session')
const RECORD_VERSION = 1
const SECRET_BYTES = 32
const DAY_MILLISECONDS = 86_400_000
const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000

type AuthenticationErrorCode =
  | 'REMOTE_AUTH_CREDENTIAL_CORRUPT'
  | 'REMOTE_AUTH_CREDENTIAL_UNAVAILABLE'
  | 'REMOTE_AUTH_CREDENTIAL_FAILED'
  | 'REMOTE_AUTH_INVALID_LIFETIME'

class RemoteAuthenticationError extends HarnessError {
  constructor(message: string, code: AuthenticationErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'RemoteAuthenticationError'
  }
}

/** Provisional identity stamped by a Remote QR exchange or pairing request. */
export type RemoteBrowserIdentity = DeviceIdentity & { readonly kind: BrowserDeviceKind }

/** Identity and validity interval recovered from a signature-verified Remote Cookie. */
export interface RemoteSession {
  readonly authority: string
  readonly device: RemoteBrowserIdentity & { readonly loginAt: number }
  readonly fingerprint: string
  readonly renewed: boolean
  readonly issuedAt: number
  readonly expiresAt: number
}

const dates = {
  authority: z.string(),
  issuedAt: z.int().nonnegative(),
  expiresAt: z.int().max(MAX_DATE_MILLISECONDS),
}
const deviceFields = {
  deviceId: z.uuid().transform(id => id as DeviceId),
  deviceKind: z.enum(['phone', 'desktop', 'browser', 'unknown']),
  platform: z.string().min(1).optional(),
}
const signedPayload = z.discriminatedUnion('version', [
  z.strictObject({ version: z.literal(1), ...dates }),
  z.strictObject({ version: z.literal(2), ...dates, ...deviceFields }),
  z.strictObject({
    version: z.literal(3), ...dates, ...deviceFields,
    loginKey: z.hash('sha256', { enc: 'base64url' }),
    loginAt: z.int().nonnegative(),
  }),
])
type CookiePayload = z.infer<typeof signedPayload>

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readSecret(value: CredentialRecord | undefined): Buffer | undefined {
  if (value === undefined) return undefined
  if (value.kind !== 'grant' || !record(value.payload)
    || value.payload.version !== RECORD_VERSION || Object.keys(value.payload).length !== 2
    || typeof value.payload.secret !== 'string') {
    throw new RemoteAuthenticationError(
      'Remote browser-session credentials have an unsupported format; restore the credential record before enabling Remote login.',
      'REMOTE_AUTH_CREDENTIAL_CORRUPT',
    )
  }
  const secret = decode(value.payload.secret)
  if (secret?.byteLength !== SECRET_BYTES) {
    throw new RemoteAuthenticationError(
      'Remote browser-session credentials contain an invalid signing key; restore the credential record before enabling Remote login.',
      'REMOTE_AUTH_CREDENTIAL_CORRUPT',
    )
  }
  return secret
}

async function initializeSecret(credentials: CredentialProvider): Promise<Buffer> {
  const payload = { version: RECORD_VERSION, secret: encode(randomBytes(SECRET_BYTES)) }
  let stored: CredentialRecord | undefined
  try {
    stored = await credentials.modifyRecord(RECORD_KEY, (current) => {
      if (current !== undefined) {
        readSecret(current)
        return Promise.resolve(undefined)
      }
      return Promise.resolve({ kind: 'grant', payload })
    })
  } catch (error) {
    if (error instanceof HarnessError) throw error
    throw new RemoteAuthenticationError(
      'Remote browser-session credentials could not be loaded; check the credential provider before enabling Remote login.',
      'REMOTE_AUTH_CREDENTIAL_FAILED',
      { cause: error },
    )
  }
  const secret = readSecret(stored)
  if (secret === undefined) {
    throw new RemoteAuthenticationError(
      'Remote browser-session credentials were not saved; configure a writable credential provider before enabling Remote login.',
      'REMOTE_AUTH_CREDENTIAL_UNAVAILABLE',
    )
  }
  return secret
}

function header(headers: ConnectionTrustRequest['headers'], name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined
  const value = headers[name]
  return typeof value === 'string' ? value : undefined
}

// A v1 Cookie has no device field. Preserve the public UUID derived from its verified signature.
function v1DeviceId(signature: string): DeviceId {
  const bytes = createHash('sha256').update('dsh-device-hub/legacy-device-id\0').update(signature).digest()
  bytes.writeUInt8(0x80 | (bytes.readUInt8(6) & 0x0f), 6)
  bytes.writeUInt8(0x80 | (bytes.readUInt8(8) & 0x3f), 8)
  return [bytes.toString('hex', 0, 4), bytes.toString('hex', 4, 6), bytes.toString('hex', 6, 8),
    bytes.toString('hex', 8, 10), bytes.toString('hex', 10, 16)].join('-') as DeviceId
}

/**
 * Allocate a provisional identity for one QR redemption or new pending pairing.
 * @param request - admitted request carrying the browser's display hints.
 * @param secure - whether the Host listener uses TLS.
 * @returns the new identity with the browser's available display details.
 */
export function newBrowserIdentity(request: ConnectionTrustRequest, secure: boolean): RemoteBrowserIdentity {
  return { id: newDeviceId(), secure, ...readBrowserDeviceDetails(request.headers) }
}

function audience(request: ConnectionTrustRequest, secure: boolean): string | undefined {
  const host = header(request.headers, 'host')
  if (host === undefined || host.length === 0 || /[\s/\\?#@]/u.test(host)) return undefined
  try {
    return new URL(`${secure ? 'https:' : 'http:'}//${host}`).origin
  } catch (_invalidHost) {
    return undefined
  }
}

function cookieName(authority: string): string {
  return `dsh-remote-${encode(createHash('sha256').update(authority).digest())}`
}

function cookieValue(value: string, name: string): string | undefined {
  let found: string | undefined
  for (const part of value.split(';')) {
    const at = part.indexOf('=')
    if (at === -1 || part.slice(0, at).trim() !== name) continue
    if (found !== undefined) return undefined
    found = part.slice(at + 1).trim()
  }
  return found
}

function fingerprint(value: string): string {
  return encode(createHash('sha256').update('dsh-client-remote-connection/browser-login\0').update(value).digest())
}

function parsePayload(body: Buffer): CookiePayload | undefined {
  let value: unknown
  try { value = JSON.parse(body.toString('utf8')) } catch (_invalidJson) { return undefined }
  return signedPayload.safeParse(value).data
}

/** A durable signing key and fixed cookie lifetime for the Remote authentication provider. */
export class RemoteBrowserAuth {
  private constructor(private readonly secret: Buffer, private readonly lifetimeMs: number) {}

  /** Non-secret identifier for the journal of logins signed with this Remote key. */
  get realm(): string {
    return encode(createHmac('sha256', this.secret).update('dsh-client-remote-connection/login-realm').digest())
  }

  /**
   * Load or atomically create Remote's signing key without changing an existing key.
   * @param credentials - persistent provider storing Remote's browser-session grant.
   * @param cookieMaxAgeDays - positive whole days for each credential's absolute lifetime.
   * @returns issuer and verifier whose credentials remain valid across plugin and process restarts until expiry.
   * @throws when the stored record is invalid, the provider fails, or the lifetime exceeds supported timestamps.
   */
  static async create(credentials: CredentialProvider, cookieMaxAgeDays: number): Promise<RemoteBrowserAuth> {
    const lifetimeMs = cookieMaxAgeDays * DAY_MILLISECONDS
    if (!Number.isSafeInteger(lifetimeMs) || lifetimeMs <= 0
      || !Number.isInteger(cookieMaxAgeDays) || Date.now() + lifetimeMs > MAX_DATE_MILLISECONDS) {
      throw new RemoteAuthenticationError(
        'Remote cookieMaxAgeDays must be positive whole days within the supported timestamp range.',
        'REMOTE_AUTH_INVALID_LIFETIME',
      )
    }
    return new RemoteBrowserAuth(await initializeSecret(credentials), lifetimeMs)
  }

  /**
   * Sign a Remote browser credential after the caller validates its invitation or approval.
   * @param request - request whose Host selects the signed audience; source policy is checked by the caller's route.
   * @param secure - whether the receiving listener serves HTTPS; selects the audience and Secure attribute.
   * @param device - provisional identity from pairing approval; QR redemption allocates a fresh login identity when omitted.
   * @returns Set-Cookie, or undefined when Host cannot identify an audience. This method does not authenticate the caller.
   */
  createSessionCookie(request: ConnectionTrustRequest, secure: boolean, device?: RemoteBrowserIdentity): string | undefined {
    const authority = audience(request, secure)
    if (authority === undefined) return undefined
    const issuedAt = Date.now()
    const expiresAt = issuedAt + this.lifetimeMs
    const identity = device ?? newBrowserIdentity(request, secure)
    return this.signCookie({
      version: 2, authority, issuedAt, expiresAt, deviceId: identity.id, deviceKind: identity.kind,
      ...identity.platform === undefined ? {} : { platform: identity.platform },
    }, secure)
  }

  /**
   * Renew a verified credential after the caller validates a fresh invitation or approval.
   * @param previous - verified credential for the same listener and authority.
   * @returns Set-Cookie and its new expiry, which must be recorded before sending the Cookie.
   */
  renewSessionCookie(previous: RemoteSession): { cookie: string; expiresAt: number } {
    const { authority, device, fingerprint } = previous
    const issuedAt = Date.now()
    const expiresAt = issuedAt + this.lifetimeMs
    const cookie = this.signCookie({
      version: 3, authority, issuedAt, expiresAt, loginKey: fingerprint, loginAt: device.loginAt,
      deviceId: device.id, deviceKind: device.kind,
      ...device.platform === undefined ? {} : { platform: device.platform },
    }, device.secure)
    return { cookie, expiresAt }
  }

  private signCookie(payload: CookiePayload, secure: boolean): string {
    const body = encode(Buffer.from(JSON.stringify(payload)))
    const signed = `v${payload.version}.${body}`
    const signature = encode(createHmac('sha256', this.secret).update(signed).digest())
    const value = `${signed}.${signature}`
    const cookie = `${cookieName(payload.authority)}=${value}; Max-Age=${String(this.lifetimeMs / 1000)}; Path=/; Expires=${new Date(payload.expiresAt).toUTCString()}; HttpOnly; SameSite=Strict`
    return secure ? `${cookie}; Secure` : cookie
  }

  /**
   * Verify one Remote credential without changing its fixed expiry or allocating a Peer.
   * @param request - request carrying Host and Cookie; unrelated cookies are ignored.
   * @param secure - whether the receiving listener serves HTTPS; HTTP and HTTPS credentials are isolated.
   * @returns the provisional device, non-secret fingerprint and signed lifetime of a valid login.
   */
  authenticate(request: ConnectionTrustRequest, secure: boolean): RemoteSession | undefined {
    const authority = audience(request, secure)
    const cookies = header(request.headers, 'cookie')
    if (authority === undefined || cookies === undefined) return undefined
    const value = cookieValue(cookies, cookieName(authority))
    if (value === undefined) return undefined
    const parts = value.split('.')
    const [version, body, signature] = parts
    if (parts.length !== 3 || (version !== 'v1' && version !== 'v2' && version !== 'v3')
      || body === undefined || signature === undefined) return undefined
    const supplied = decode(signature)
    const expected = createHmac('sha256', this.secret).update(`${version}.${body}`).digest()
    if (supplied?.byteLength !== expected.byteLength || !timingSafeEqual(supplied, expected)) return undefined
    const bytes = decode(body)
    if (bytes === undefined) return undefined
    const payload = parsePayload(bytes)
    if (payload === undefined || version !== `v${payload.version}` || payload.authority !== authority) return undefined
    const now = Date.now()
    if (payload.issuedAt > now || payload.expiresAt <= now || payload.expiresAt <= payload.issuedAt
      || payload.expiresAt - payload.issuedAt > this.lifetimeMs) return undefined
    const renewed = payload.version === 3
    const loginAt = renewed ? payload.loginAt : payload.issuedAt
    if (loginAt > payload.issuedAt) return undefined
    const identity = payload.version === 1
      ? { id: v1DeviceId(signature), kind: 'unknown' as const }
      : { id: payload.deviceId, kind: payload.deviceKind, platform: payload.platform }
    const device = {
      ...readBrowserDeviceDetails(request.headers, identity.platform),
      id: identity.id, kind: identity.kind, secure, loginAt,
    }
    return {
      authority, device, fingerprint: renewed ? payload.loginKey : fingerprint(value),
      renewed, issuedAt: payload.issuedAt, expiresAt: payload.expiresAt,
    }
  }
}
