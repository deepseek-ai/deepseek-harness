/** Browser launch-token and persistent-cookie behavior. */

import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type { PeerId } from '@deepseek-ai/dsh-typert-protocol'
import { BrowserAuth, browserDeviceIdentity } from '../src/browser-auth.ts'
import type { BrowserLoginLedger, BrowserLoginAdmission } from '../src/browser-auth.ts'
import type { ConnectionIndexRequest, ConnectionIndexResponse } from '../src/types.ts'
import { RecordCredentials } from './browser-credentials.ts'

function signedCookie(store: RecordCredentials, name: string, payload: unknown): string {
  const body = typeof payload === 'string'
    ? Buffer.from(payload, 'utf8').toString('base64url')
    : Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  return signedBodyCookie(store, name, body)
}

function signedBodyCookie(store: RecordCredentials, name: string, body: string): string {
  const record = store.record
  if (record?.kind !== 'grant' || typeof record.payload !== 'object' || record.payload === null) {
    throw new Error('test credential store has no signing secret')
  }
  const secret: unknown = Reflect.get(record.payload, 'secret')
  if (typeof secret !== 'string') throw new Error('test credential record has no string secret')
  const signature = createHmac('sha256', Buffer.from(secret, 'base64url')).update(body).digest('base64url')
  return `${name}=v1.${body}.${signature}`
}

interface ResponseState {
  status?: number
  headers?: Readonly<Record<string, string | string[]>>
  body?: string
}

function setCookies(state: ResponseState): string[] {
  return [state.headers?.['set-cookie'] ?? []].flat()
}

function response(): { value: ConnectionIndexResponse; state: ResponseState } {
  const state: ResponseState = {}
  return {
    value: {
      writeHead(status, headers) {
        state.status = status
        if (headers !== undefined) state.headers = headers
      },
      end(body) {
        if (body !== undefined) state.body = body
      },
    },
    state,
  }
}

function credentials(store: RecordCredentials): CredentialProvider {
  return store
}

function createAuth(
  store: RecordCredentials,
  maxAgeDays = 30,
  processOwner: object = {},
): Promise<BrowserAuth> {
  return BrowserAuth.create(processOwner, credentials(store), maxAgeDays)
}

function request(url: string, authority = '127.0.0.1:3080', init?: {
  cookie?: string
  method?: string
}): ConnectionIndexRequest {
  return {
    method: init?.method ?? 'GET',
    url,
    headers: {
      host: authority,
      ...init?.cookie === undefined ? {} : { cookie: init.cookie },
    },
  }
}

function exchange(
  auth: BrowserAuth,
  authority = '127.0.0.1:3080',
  secure = false,
  cookie?: string,
): { cookie: string; launchUrl: string; state: ResponseState } {
  const launchUrl = auth.authenticatedUrl(`http://${authority}`)
  const target = new URL(launchUrl)
  const res = response()
  const init = cookie === undefined ? {} : { cookie }
  expect(auth.authorizeIndex(request(`${target.pathname}${target.search}`, authority, init), res.value, secure)).toBe(false)
  const setCookie = setCookies(res.state)[0]
  if (setCookie === undefined) throw new Error('token exchange did not set a cookie')
  return { cookie: setCookie.split(';', 1)[0]!, launchUrl, state: res.state }
}

/** One sign-in per port, issued one second apart from `startPort` upward. */
function signedInPorts(auth: BrowserAuth, startPort: number, count: number): string[] {
  return Array.from({ length: count }, (_, index) => {
    vi.advanceTimersByTime(1000)
    return exchange(auth, `127.0.0.1:${String(startPort + index)}`).cookie
  })
}

function cookieNameOf(pair: string): string {
  return pair.slice(0, pair.indexOf('='))
}

function expired(pair: string, secure = false): string {
  return `${cookieNameOf(pair)}=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`
}

afterEach(() => {
  vi.useRealTimers()
})

describe('API credentials', () => {
  it('refuses a request without a URL before publishing an API operator', async () => {
    const auth = await createAuth(new RecordCredentials())
    const publish = vi.fn(() => 'api-operator' as PeerId)
    const res = response()

    auth.authorizeConnect({ method: 'GET', headers: { host: 'localhost' } }, res.value, false, publish)

    expect(res.state).toEqual({
      status: 401,
      headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' },
      body: 'dsh web authentication required; reopen the URL printed by dsh web.\n',
    })
    expect(publish).not.toHaveBeenCalled()
  })

  it('signs the published id and rejects browser confusion, tampering, audience mismatch, and expiry', async () => {
    vi.useFakeTimers()
    const store = new RecordCredentials()
    const auth = await createAuth(store)
    const authority = '127.0.0.1:3080'
    const id = 'api-operator' as PeerId
    const issuedAt = Date.now()
    const publish = vi.fn(() => id)
    const res = response()
    auth.authorizeConnect(request(auth.authenticatedUrl(`http://${authority}/connect`)), {
      ...res.value,
      writeHead(status, headers) {
        expect(publish).toHaveBeenCalledExactlyOnceWith('none')
        return res.value.writeHead(status, headers)
      },
    }, false, publish)
    const cookie = setCookies(res.state)[0]?.split(';', 1)[0]
    if (cookie === undefined) throw new Error('API connect did not set a cookie')
    const [name, value] = cookie.split('=') as [string, string]
    const payload = { version: 2, authority, id, issuedAt, expiresAt: issuedAt + 30 * 86_400_000 }
    expect(JSON.parse(Buffer.from(value.split('.')[1]!, 'base64url').toString('utf8'))).toEqual(payload)
    expect(auth.authenticateApi(request('/', authority, { cookie }))).toBe(id)
    expect(auth.authenticateBrowser(request('/', authority, { cookie }), false)).toBeUndefined()
    expect(auth.authenticateApi(request('/', authority, { cookie: exchange(auth).cookie }))).toBeUndefined()
    expect(auth.authenticateBrowser(request('/', authority, { cookie: cookie.replace('=v2.', '=v1.') }), false)).toBeUndefined()
    expect(auth.authenticateApi(request('/', authority, { cookie: `${cookie.slice(0, -1)}!` }))).toBeUndefined()
    expect(auth.authenticateApi(request('/', 'localhost:3080', { cookie }))).toBeUndefined()
    expect(auth.authenticateApi(request('/', '127.0.0.1:3081', { cookie }))).toBeUndefined()
    expect(auth.authenticateApi(request('/', authority, { cookie }), true)).toBeUndefined()
    for (const invalid of [
      { ...payload, version: 3 },
      { ...payload, authority: 'localhost:3080' },
      { ...payload, id: '' },
      { ...payload, id: 42 },
      { ...payload, id: undefined },
      { ...payload, issuedAt: issuedAt + 1 },
      { ...payload, issuedAt: 0.5 },
      { ...payload, expiresAt: 'later' },
      { ...payload, expiresAt: issuedAt - 1 },
    ]) {
      const invalidCookie = signedCookie(store, name, invalid).replace('=v1.', '=v2.')
      expect(auth.authenticateApi(request('/', authority, { cookie: invalidCookie }))).toBeUndefined()
      expect(auth.authenticateBrowser(request('/', authority, { cookie: invalidCookie }), false)).toBeUndefined()
    }
    const shorter = await createAuth(store, 1)
    expect(shorter.authenticateApi(request('/', authority, { cookie }))).toBeUndefined()
    vi.setSystemTime(payload.expiresAt)
    expect(auth.authenticateApi(request('/', authority, { cookie }))).toBeUndefined()
  })
})

describe('browser login admission', () => {
  const authority = '127.0.0.1:3080'
  const makeRequest = (auth: BrowserAuth, cookie?: string) =>
    request(auth.authenticatedUrl(`http://${authority}/`), authority, cookie ? { cookie } : {})
  const ledger = () => ({
    admit: vi.fn<BrowserLoginLedger['admit']>(() => ({ state: 'allowed' })),
    issue: vi.fn<BrowserLoginLedger['issue']>().mockResolvedValue({ state: 'allowed' }),
  })
  async function exchangeCookie(auth: BrowserAuth, cookie?: string) {
    const res = response()
    await auth.authorizeIndex(makeRequest(auth, cookie), res.value)
    expect(res.state.status).toBe(303)
    return setCookies(res.state)[0]!.split(';', 1)[0]!
  }

  it('admits existing v1 cookies and renews them under their original identity and signing key', async () => {
    const store = new RecordCredentials()
    const normal = await createAuth(store)
    const key = store.record
    const original = exchange(normal).cookie
    const incoming = (cookie: string) => request('/', authority, { cookie })
    const released = signedCookie(store, cookieNameOf(original), {
      version: 1, authority, issuedAt: Date.now(), expiresAt: Date.now() + 60_000,
    })
    const logins = ledger()
    const open = vi.fn<(realm: string) => Promise<BrowserLoginLedger>>().mockResolvedValue(logins)
    const auth = await BrowserAuth.create({}, store, 30)
    await auth.manageLogins(open)
    const restarted = await BrowserAuth.create({}, store, 30)
    await restarted.manageLogins(open)
    expect(store.record).toBe(key)
    expect(open.mock.calls[1]).toEqual(open.mock.calls[0])
    await (await BrowserAuth.create({}, new RecordCredentials(), 30)).manageLogins(open)
    expect(open.mock.calls[2]).not.toEqual(open.mock.calls[0])

    for (const cookie of [original, released]) {
      const login = normal.authenticateBrowser(incoming(cookie), false)!
      expect(auth.authenticateBrowser(incoming(cookie), false)).toEqual(login)
      expect(logins.admit).toHaveBeenLastCalledWith(login)
      const renewed = await exchangeCookie(restarted, cookie)
      const credential = normal.authenticateBrowser(incoming(renewed), false)!
      expect(credential).toMatchObject({ deviceId: login.deviceId, fingerprint: login.fingerprint })
      expect(logins.issue).toHaveBeenLastCalledWith(credential)
      expect(renewed).toBe(signedBodyCookie(store, cookieNameOf(renewed), renewed.split('.')[1]!))

      logins.admit.mockImplementation(candidate => ({ state: candidate.deviceId === login.deviceId ? 'revoked' : 'allowed' }))
      expect(auth.authenticateBrowser(incoming(cookie), false)).toBeUndefined()
      expect(restarted.authenticateBrowser(incoming(renewed), false)).toBeUndefined()
      expect(auth.authenticateBrowser(incoming(cookie === original ? released : original), false)).toBeDefined()
      logins.admit.mockReturnValue({ state: 'allowed' })
    }
  })

  it('writes the browser cookie only after Token confirms issuance', async () => {
    const logins = ledger()
    const auth = await BrowserAuth.create({}, new RecordCredentials(), 30)
    await auth.manageLogins(async () => logins)
    const gate = Promise.withResolvers<BrowserLoginAdmission>()
    logins.issue.mockReturnValueOnce(gate.promise)
    const res = response()
    const pending = auth.authorizeIndex(makeRequest(auth), res.value, false)
    expect(res.state).toEqual({})
    gate.resolve({ state: 'allowed' })
    await pending
    expect(res.state.status).toBe(303)
    expect(setCookies(res.state)).toEqual([expect.stringContaining('=v1.')])

    for (const [result, status] of [['unavailable', 503], ['revoked', 401]] as const) {
      const refused = response()
      logins.issue.mockResolvedValueOnce({ state: result })
      await auth.authorizeIndex(makeRequest(auth), refused.value, false)
      expect(refused.state.status).toBe(status)
      expect(setCookies(refused.state)).toEqual([])
    }

    const controller = new AbortController()
    const abandoned = response()
    const exchange = auth.authorizeIndex({ ...makeRequest(auth), signal: controller.signal }, abandoned.value, false)
    controller.abort()
    await exchange
    expect(abandoned.state).toEqual({})
  })

  it('blocks pending logins on every browser entry point and allows a revoked login to use an independent launch token', async () => {
    const logins = ledger()
    const auth = await BrowserAuth.create({}, new RecordCredentials(), 30)
    await auth.manageLogins(async () => logins)
    const cookie = await exchangeCookie(auth)
    const withCookie = request('/', authority, { cookie })
    const first = auth.authenticateBrowser(withCookie, false)!
    logins.admit.mockImplementation(credential => ({ state: credential.deviceId === first.deviceId ? 'unavailable' : 'allowed' }))
    expect(() => auth.authenticateBrowser(withCookie, false)).toThrow(expect.objectContaining({ code: 'TOKEN_LOGIN_UNAVAILABLE' }))
    for (const incoming of [withCookie, { ...withCookie, method: 'HEAD' }, { ...withCookie, url: '/?token=expired' }, makeRequest(auth, cookie)]) {
      const denied = response()
      await auth.authorizeIndex(incoming, denied.value)
      expect(denied.state.status).toBe(503)
      expect(setCookies(denied.state)).toEqual([])
    }
    expect(logins.issue).toHaveBeenCalledTimes(1)
    logins.admit.mockImplementation(credential => ({ state: credential.deviceId === first.deviceId ? 'revoked' : 'allowed' }))
    expect(auth.authenticateBrowser(withCookie, false)).toBeUndefined()
    const denied = response()
    await auth.authorizeIndex(withCookie, denied.value)
    expect(denied.state.status).toBe(401)
    const second = await exchangeCookie(auth, cookie)
    const replacement = auth.authenticateBrowser(request('/', authority, { cookie: second }), false)!
    expect(logins.issue).toHaveBeenLastCalledWith(replacement)
    expect(replacement.deviceId).not.toBe(first.deviceId)
  })

  it('starts a fresh login if logout commits during renewal and keeps API credentials independent of the browser ledger', async () => {
    const logins = ledger()
    const store = new RecordCredentials()
    const auth = await BrowserAuth.create({}, store, 30)
    await auth.manageLogins(async () => logins)
    const cookie = await exchangeCookie(auth)
    const first = auth.authenticateBrowser(request('/', authority, { cookie }), false)!
    const gate = Promise.withResolvers<BrowserLoginAdmission>()
    logins.issue.mockReturnValueOnce(gate.promise)
    const renewal = exchangeCookie(auth, cookie)
    logins.admit.mockImplementation(candidate => ({ state: candidate.deviceId === first.deviceId ? 'revoked' : 'allowed' }))
    gate.resolve({ state: 'allowed' })
    const fresh = await renewal
    const second = auth.authenticateBrowser(request('/', authority, { cookie: fresh }), false)!
    expect(second.deviceId).not.toBe(first.deviceId)
    expect(logins.issue.mock.calls.slice(1)).toEqual([
      [expect.objectContaining({ deviceId: first.deviceId })], [second],
    ])
    logins.admit.mockClear().mockReturnValue({ state: 'unavailable' })
    const api = response()
    const id = 'api-operator' as PeerId
    const invalid = response()
    auth.authorizeConnect(request('/connect?interactions=bad'), invalid.value, false, () => id)
    expect(invalid.state.status).toBe(400)
    auth.authorizeConnect(request(auth.authenticatedUrl(`http://${authority}/connect`)), api.value, false, () => id)
    const apiRequest = request('/', authority, { cookie: setCookies(api.state)[0]!.split(';', 1)[0]! })
    expect(auth.authenticateApi(apiRequest)).toBe(id)
    expect((await createAuth(store)).authenticateApi(apiRequest)).toBe(id)
    expect(auth.authenticateBrowser(apiRequest, false)).toBeUndefined()
    expect(logins.admit).not.toHaveBeenCalled()
  })
})

describe('BrowserAuth', () => {
  it('issues distinct simultaneous logins and renews a valid login for its full lifetime', async () => {
    vi.useFakeTimers()
    const auth = await createAuth(new RecordCredentials(), 1)
    const authority = '127.0.0.1:3080'
    const read = (cookie: string) => auth.authenticateBrowser(request('/', authority, { cookie }), false)
    const first = exchange(auth).cookie
    const second = exchange(auth).cookie
    const original = read(first)
    if (!original) throw new Error('expected the issued login to be valid')
    expect(original.loginAt).toBe(original.issuedAt)
    expect(read(second)?.loginAt).toBe(original.loginAt)
    expect(original.deviceId).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u)
    expect(read(second)?.deviceId).not.toBe(original.deviceId)
    expect(read(second)?.fingerprint).not.toBe(original.fingerprint)
    const duplicates = first + '; ' + second
    expect(read(duplicates)).toEqual(original)
    expect(read(cookieNameOf(first) + '=invalid; ' + second)).toBeUndefined()
    expect(auth.authenticateBrowser({ headers: { host: authority, 'user-agent': 'iPhone', cookie: first } }, false))
      .toEqual(original)

    vi.setSystemTime(original.expiresAt - 1000)
    const renewed = exchange(auth, authority, false, duplicates)
    expect(renewed.state.headers?.['accept-ch']).toBe('Sec-CH-UA-Model, Sec-CH-UA-Platform-Version, Sec-CH-UA-Full-Version-List')
    expect(setCookies(renewed.state)).toEqual([expect.stringContaining('Max-Age=86400;')])
    expect(renewed.cookie).not.toBe(first)
    expect(read(renewed.cookie)).toMatchObject({
      deviceId: original.deviceId, fingerprint: original.fingerprint, loginAt: original.loginAt,
      issuedAt: original.expiresAt - 1000,
    })
    const otherTab = exchange(auth, authority, false, first)
    expect(read(otherTab.cookie)).toEqual(read(renewed.cookie))
    vi.advanceTimersByTime(1000)
    expect(read(first)).toBeUndefined()
    expect(read(renewed.cookie)?.expiresAt).toBe(original.expiresAt + 86_399_000)
    const fresh = read(exchange(auth, authority, false, first).cookie)
    expect(fresh).toBeDefined()
    expect(fresh?.deviceId).not.toBe(original.deviceId)
    expect(fresh?.fingerprint).not.toBe(original.fingerprint)
    expect(fresh?.loginAt).toBe(original.expiresAt)
  })

  it('uses precise same-browser hints and omits hardware and OS placeholders', async () => {
    const auth = await createAuth(new RecordCredentials())
    const { cookie } = exchange(auth)
    const host = '127.0.0.1:3080'
    const login = auth.authenticateBrowser({ headers: { host, cookie } }, false)!
    const read = (userAgent: string, hints?: Record<string, string>) => {
      return browserDeviceIdentity(login, { headers: new Headers({ 'user-agent': userAgent, ...hints }) }, false)
    }

    const androidChrome = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36'
    expect(read(androidChrome)).toEqual({
      id: login.deviceId, kind: login.deviceKind, secure: false, loginAt: login.loginAt,
      platform: 'android', browser: { name: 'Chrome', version: '134' },
    })
    expect(read(androidChrome, {
      'sec-ch-ua-platform': '"Android"',
      'sec-ch-ua-model': '"Pixel 8"',
      'sec-ch-ua-platform-version': '"15.0.0"',
      'sec-ch-ua-full-version-list': '"Chromium";v="134.0.1.2", "Not A Brand";v="99.0.0.0", "Google Chrome";v="134.0.6998.89"',
    })).toMatchObject({
      model: 'Pixel 8', platformVersion: '15.0.0', browser: { name: 'Chrome', version: '134.0.6998.89' },
    })
    expect(read(androidChrome, { 'sec-ch-ua-platform-version': '"unknown"' })).not.toHaveProperty('platformVersion')
    expect(read('Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TD1A.221105.001) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/106.0.5249.126 Mobile Safari/537.36', {
      'sec-ch-ua-model': '""',
    })).toMatchObject({
      model: 'Pixel 7', platform: 'android', platformVersion: '13', browser: { name: 'Chrome', version: '106.0.5249.126' },
    })
    const androidFirefox = read('Mozilla/5.0 (Android 14; Mobile; rv:149.0.1) Gecko/149.0.1 Firefox/149.0.1')
    expect(androidFirefox).toMatchObject({ platform: 'android', platformVersion: '14', browser: { name: 'Firefox', version: '149.0.1' } })
    expect(androidFirefox).not.toHaveProperty('model')

    const windowsEdge = read(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36 Edg/134.0.0.0',
      {
        'sec-ch-ua-platform': '"Windows"', 'sec-ch-ua-model': '"Pixel 8"', 'sec-ch-ua-platform-version': '"19.0.0"',
        'sec-ch-ua-full-version-list': '"Chromium";v="134.0.1.2", "Microsoft Edge";v="134.0.3124.85"',
      },
    )
    expect(windowsEdge).toMatchObject({ platform: 'windows', browser: { name: 'Microsoft Edge', version: '134.0.3124.85' } })
    expect(windowsEdge).not.toHaveProperty('platformVersion')
    expect(windowsEdge).not.toHaveProperty('model')

    const iosSafari = read('Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1')
    expect(iosSafari).toMatchObject({ platform: 'ios', browser: { name: 'Safari', version: '26.0' } })
    expect(iosSafari).not.toHaveProperty('platformVersion')
    expect(iosSafari).not.toHaveProperty('model')
    expect(read('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'))
      .not.toHaveProperty('platformVersion')
    expect(read('Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1'))
      .toMatchObject({ platform: 'ios', platformVersion: '18.6' })
    const iosWebView = read('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148')
    expect(iosWebView).toMatchObject({ platform: 'ios' })
    expect(iosWebView).not.toHaveProperty('platformVersion')
    expect(iosWebView).not.toHaveProperty('browser')
    expect(read('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'))
      .not.toHaveProperty('platformVersion')
    expect(read('')).toEqual({ id: login.deviceId, kind: login.deviceKind, secure: false, loginAt: login.loginAt })
  })

  it.each([
    ['Mozilla/5.0 (iPhone; like Mac OS X)', '', 'phone', 'ios'],
    ['Mozilla/5.0 (X11; Linux) Electron/40', '', 'desktop', 'linux'],
    ['Mozilla/5.0 (X11; Linux)', '"Windows"', 'browser', 'windows'],
    ['test-client', '', 'unknown', undefined],
  ] as const)('reports device details for %s with platform hint %s', async (userAgent, hint, kind, platform) => {
    const auth = await createAuth(new RecordCredentials())
    const origin = 'http://localhost:3080'
    const url = new URL(auth.authenticatedUrl(origin))
    const headers = { host: url.host, 'user-agent': userAgent, 'sec-ch-ua-platform': hint }
    const res = response()
    await auth.authorizeIndex({ method: 'GET', url: url.pathname + url.search, headers }, res.value)
    const cookie = setCookies(res.state)[0]!.split(';', 1)[0]!
    const request = { headers: { ...headers, cookie } }
    const login = auth.authenticateBrowser(request, false)!
    const identity = browserDeviceIdentity(login, request, false)
    expect(identity.kind).toBe(kind)
    expect(identity.platform).toBe(platform)
  })

  it('scopes the login fingerprint and provisional device ID to the signed authority', async () => {
    const store = new RecordCredentials()
    const auth = await createAuth(store)
    const nonce = Buffer.alloc(16, 1).toString('base64url')
    const identities = ['localhost:3080', 'localhost:3081'].map((authority) => {
      const name = cookieNameOf(exchange(auth, authority).cookie)
      const issuedAt = Date.now()
      const cookie = signedCookie(store, name, { version: 1, authority, nonce, issuedAt, expiresAt: issuedAt + 60_000 })
      const existing = auth.authenticateBrowser(request('/', authority, { cookie }), false)
      if (!existing) throw new Error('expected a valid browser login for its own authority')
      return existing
    })
    expect(identities[0]!.fingerprint).not.toBe(identities[1]!.fingerprint)
    expect(identities[0]!.deviceId).not.toBe(identities[1]!.deviceId)
  })

  it('accepts a released v1 login without a nonce or device information after a reload', async () => {
    vi.useFakeTimers()
    const store = new RecordCredentials()
    const auth = await createAuth(store)
    const authority = '127.0.0.1:3080'
    const name = cookieNameOf(exchange(auth).cookie)
    const dates = { version: 1, authority, issuedAt: Date.now(), expiresAt: Date.now() + 10000 }
    const cookie = signedCookie(store, name, dates)
    const identity = auth.authenticateBrowser({ headers: { host: authority, cookie } }, false)
    expect(identity?.deviceKind).toBe('unknown')
    expect(identity?.deviceId).toMatch(/^[a-f0-9-]{36}$/u)
    expect(identity).not.toHaveProperty('loginAt')
    const restarted = await createAuth(store)
    const admittedRequest = { headers: new Headers({ host: authority, cookie, 'sec-ch-ua-platform': '"iOS"' }) }
    const resumed = restarted.authenticateBrowser(admittedRequest, false)
    expect(resumed).toEqual(identity)
    if (!resumed) throw new Error('expected the released v1 login to survive reload')
    const firstRenewal = exchange(restarted, authority, false, cookie).cookie
    vi.advanceTimersByTime(1)
    const secondRenewal = exchange(restarted, authority, false, cookie).cookie
    const reloaded = await createAuth(store)
    for (const renewed of [firstRenewal, secondRenewal]) {
      const login = reloaded.authenticateBrowser(request('/', authority, { cookie: renewed }), false)
      expect(login).toMatchObject({ deviceId: resumed.deviceId, fingerprint: resumed.fingerprint })
      expect(login).not.toHaveProperty('loginAt')
    }
    for (const fields of [{ deviceKind: 'other' }, { nonce: 'short' }, { nonce: 42 }, { loginAt: 'yesterday' }, { loginAt: -1 }, { loginAt: 1.5 }]) {
      const malformed = signedCookie(store, name, { ...dates, ...fields })
      expect(auth.authenticateBrowser({ headers: { host: authority, cookie: malformed } }, false)).toBeUndefined()
    }
  })

  it('mints one process token and a persistent authority-bound cookie', async () => {
    const store = new RecordCredentials()
    const processOwner = {}
    const first = await createAuth(store, 30, processOwner)
    const login = exchange(first)

    expect(login.state).toMatchObject({
      status: 303,
      headers: {
        'cache-control': 'no-store',
        'location': './',
        'referrer-policy': 'no-referrer',
      },
    })
    expect(login.state.headers?.['set-cookie']).toMatch(/; Max-Age=2592000; Path=\/; Expires=.*; HttpOnly; SameSite=Strict$/u)
    expect(login.state.headers?.['set-cookie']).not.toContain('Secure')
    expect(first.authenticateBrowser(request('/', '127.0.0.1:3080', { cookie: login.cookie }), false)).toBeDefined()
    expect(first.authenticateBrowser({
      headers: new Headers({ host: '127.0.0.1:3080', cookie: login.cookie }),
    }, false)).toBeDefined()
    expect(first.authenticateBrowser({ headers: new Headers() }, false)).toBeUndefined()
    expect(first.authenticateBrowser(request('/', 'localhost:3080', { cookie: login.cookie }), false)).toBeUndefined()
    expect(first.authenticateBrowser(request('/', '127.0.0.1:3081', { cookie: login.cookie }), false)).toBeUndefined()

    const reloaded = await createAuth(store, 30, processOwner)
    expect(reloaded.authenticatedUrl('http://127.0.0.1:3080')).toBe(login.launchUrl)
    expect(reloaded.authenticateBrowser(request('/', '127.0.0.1:3080', { cookie: login.cookie }), false)).toBeDefined()

    const restarted = await createAuth(store)
    expect(new URL(restarted.authenticatedUrl('http://127.0.0.1:3080')).searchParams.get('token'))
      .not.toBe(new URL(login.launchUrl).searchParams.get('token'))
    expect(restarted.authenticateBrowser(request('/', '127.0.0.1:3080', { cookie: login.cookie }), false)).toBeDefined()
    const staleUrl = new URL(login.launchUrl)
    const redirected = response()
    expect(restarted.authorizeIndex(request(
      `${staleUrl.pathname}${staleUrl.search}`,
      '127.0.0.1:3080',
      { cookie: login.cookie },
    ), redirected.value)).toBe(false)
    expect(redirected.state).toEqual({
      status: 303,
      headers: {
        'cache-control': 'no-store',
        'location': './',
        'referrer-policy': 'no-referrer',
      },
    })
  })

  it('keeps HTTPS port 443 distinct from HTTP port 80 with one signing secret', async () => {
    const auth = await createAuth(new RecordCredentials())
    const plain = exchange(auth, 'harness.example')
    const tls = exchange(auth, 'harness.example', true)
    expect(auth.authenticateBrowser(request('/', 'harness.example', { cookie: plain.cookie }), true)).toBeUndefined()
    expect(auth.authenticateBrowser(request('/', 'harness.example', { cookie: tls.cookie }), true)).toBeDefined()
    expect(auth.authenticateBrowser(request('/', 'harness.example:443', { cookie: tls.cookie }), true)).toBeDefined()
    expect(auth.authenticateBrowser(request('/', 'harness.example', { cookie: tls.cookie }), false)).toBeUndefined()
  })

  it('rejects HTTP cookie replay after enabling TLS on the same authority', async () => {
    const store = new RecordCredentials()
    const authority = 'harness.example:3080'
    const plain = exchange(await createAuth(store), authority)
    const restarted = await createAuth(store)
    const denied = response()
    expect(restarted.authorizeIndex(request('/', authority, { cookie: plain.cookie }), denied.value, true)).toBe(false)
    expect(denied.state.status).toBe(401)

    const tls = exchange(restarted, authority, true)
    expect(tls.state.headers?.['set-cookie']).toContain('; Secure')
    expect(restarted.authenticateBrowser(request('/', authority, { cookie: tls.cookie }), true)).toBeDefined()
    expect(restarted.authenticateBrowser(request('/', authority, { cookie: tls.cookie }), false)).toBeUndefined()
    const tlsName = tls.cookie.slice(0, tls.cookie.indexOf('='))
    const plainValue = plain.cookie.slice(plain.cookie.indexOf('=') + 1)
    expect(restarted.authenticateBrowser(request('/', authority, { cookie: `${tlsName}=${plainValue}` }), true)).toBeUndefined()
  })

  it('preserves the caller authority and mount while adding only this process token', async () => {
    const auth = await createAuth(new RecordCredentials())
    const mounted = new URL(auth.authenticatedUrl('https://gateway.example/tools/dsh/'))
    expect(mounted.origin).toBe('https://gateway.example')
    expect(mounted.pathname).toBe('/tools/dsh/')
    expect([...mounted.searchParams.keys()]).toEqual(['token'])

    const loopback = new URL(auth.authenticatedUrl('http://127.0.0.1:3080/'))
    expect(loopback.origin).toBe('http://127.0.0.1:3080')
    expect(loopback.pathname).toBe('/')
    expect(loopback.searchParams.get('token')).toBe(mounted.searchParams.get('token'))

    // The proxy preserves the browser-facing Host and strips the mount.
    const token = mounted.searchParams.get('token')
    const exchanged = response()
    expect(auth.authorizeIndex(request(`/?token=${String(token)}`, 'gateway.example'), exchanged.value)).toBe(false)
    const setCookie = setCookies(exchanged.state)[0]
    if (setCookie === undefined) throw new Error('mount exchange did not set a cookie')
    expect(auth.authenticateBrowser(request(
      '/', 'gateway.example', { cookie: setCookie.split(';', 1)[0]! },
    ), false)).toBeDefined()
  })

  it('accepts the cookie for index serving and gives every unauthenticated request one response', async () => {
    const auth = await createAuth(new RecordCredentials())
    const { cookie } = exchange(auth)
    const allowed = response()
    expect(auth.authorizeIndex(request('/index.html', '127.0.0.1:3080', { cookie }), allowed.value)).toBe(true)
    expect(allowed.state).toEqual({})

    for (const candidate of [
      request('/'),
      request('/?token=wrong'),
      request('/?token=wrong&token=again'),
      request('/index.html?token=wrong'),
      request(auth.authenticatedUrl('http://127.0.0.1:3080'), '127.0.0.1:3080', { method: 'HEAD' }),
    ]) {
      const denied = response()
      expect(auth.authorizeIndex(candidate, denied.value)).toBe(false)
      expect(denied.state.status).toBe(401)
      expect(denied.state.headers).toEqual({
        'cache-control': 'no-store',
        'content-type': 'text/plain; charset=utf-8',
      })
      expect(denied.state.body).toBe(candidate.method === 'HEAD'
        ? undefined
        : 'dsh web authentication required; reopen the URL printed by dsh web.\n')
    }
  })

  it('rejects tampering, expiry, future issuance, and a longer lifetime than configured', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-24T00:00:00.000Z'))
    const store = new RecordCredentials()
    const auth = await createAuth(store)
    const { cookie } = exchange(auth)
    const [name, value] = cookie.split('=') as [string, string]

    expect(auth.authenticateBrowser(request('/', '127.0.0.1:3080', { cookie: `${name}=broken` }), false)).toBeUndefined()
    expect(auth.authenticateBrowser(request('/', '127.0.0.1:3080', { cookie: `${name}=${value.slice(0, -1)}x` }), false)).toBeUndefined()
    expect(auth.authenticateBrowser(request('/', '127.0.0.1:3080', { cookie: `${name}=%` }), false)).toBeUndefined()
    expect(auth.authenticateBrowser(request('/', '127.0.0.1:3080', {
      cookie: signedBodyCookie(store, name, 'a'),
    }), false)).toBeUndefined()
    expect(auth.authenticateBrowser({ headers: {} }, false)).toBeUndefined()
    expect(auth.authenticateBrowser({ headers: { host: 'bad host', cookie } }, false)).toBeUndefined()
    expect(auth.authenticateBrowser({ headers: { host: 'localhost:invalid-port', cookie } }, false)).toBeUndefined()
    expect(auth.authenticateBrowser({ headers: { host: '127.0.0.1:3080' } }, false)).toBeUndefined()

    const invalidPayloads: unknown[] = [
      'not json',
      null,
      { version: 2, authority: '127.0.0.1:3080', issuedAt: Date.now(), expiresAt: Date.now() + 1000 },
      { version: 1, authority: 42, issuedAt: Date.now(), expiresAt: Date.now() + 1000 },
      { version: 1, authority: '127.0.0.1:3080', issuedAt: 'now', expiresAt: Date.now() + 1000 },
      { version: 1, authority: '127.0.0.1:3080', issuedAt: Date.now(), expiresAt: 'later' },
    ]
    for (const payload of invalidPayloads) {
      expect(auth.authenticateBrowser(request('/', '127.0.0.1:3080', {
        cookie: signedCookie(store, name, payload),
      }), false)).toBeUndefined()
    }

    const shorter = await createAuth(store, 1)
    expect(shorter.authenticateBrowser(request('/', '127.0.0.1:3080', { cookie }), false)).toBeUndefined()
    vi.setSystemTime(new Date('2026-09-24T00:00:00.000Z'))
    expect(auth.authenticateBrowser(request('/', '127.0.0.1:3080', { cookie }), false)).toBeUndefined()
    vi.setSystemTime(new Date('2026-08-23T00:00:00.000Z'))
    expect(auth.authenticateBrowser(request('/', '127.0.0.1:3080', { cookie }), false)).toBeUndefined()
  })

  it('expires all but the 16 most recently issued cookies of other ports when it signs in', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-20T00:00:00.000Z'))
    const auth = await createAuth(new RecordCredentials())
    const previous = exchange(auth).cookie
    const others = signedInPorts(auth, 40_000, 19)
    vi.advanceTimersByTime(1000)

    const within = exchange(auth, '127.0.0.1:3080', false, [previous, ...others.slice(3)].join('; '))
    expect(within.state.headers?.['set-cookie']).toBeTypeOf('string')

    // Request order is unrelated to issue order; the three earliest sign-ins go.
    const crowded = exchange(auth, '127.0.0.1:3080', false, [
      'theme=dark', ...[...others].reverse(), previous, 'dsh-auth-fixture=signed', 'flag',
    ].join('; '))
    expect(setCookies(crowded.state)).toEqual([
      expect.stringMatching(new RegExp(`^${cookieNameOf(previous)}=v1\\..*; Max-Age=2592000; Path=/; `, 'u')),
      expired(others[2]!), expired(others[1]!), expired(others[0]!),
    ])
    expect(auth.authenticateBrowser(request('/', '127.0.0.1:3080', { cookie: crowded.cookie }), false)).toBeDefined()

    const tls = exchange(auth, '127.0.0.1:3080', true, others.slice(0, 17).join('; '))
    expect(setCookies(tls.state).slice(1)).toEqual([expired(others[0]!, true)])
  })

  it('orders other ports by the issue time their cookies claim, unreadable values first', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-20T00:00:00.000Z'))
    // Another Harness home signs with a secret this process cannot verify.
    const elsewhere = signedInPorts(await createAuth(new RecordCredentials()), 41_000, 16)
    const auth = await createAuth(new RecordCredentials())
    const claim = (payload: unknown): string => `v1.${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')}.unverified`
    const unreadable = [
      'broken',
      'v1.%.unverified',
      `v1.${Buffer.from('not json', 'utf8').toString('base64url')}.unverified`,
      claim(null),
      claim({ issuedAt: 'now' }),
      claim({ issuedAt: Date.now() + 0.5 }),
    ].map((value, index) => `${cookieNameOf(exchange(auth, `127.0.0.1:${String(42_000 + index)}`).cookie)}=${value}`)
    const repeated = `${cookieNameOf(elsewhere[0]!)}=${claim({ issuedAt: Date.now() + 60_000 })}`

    const signedIn = exchange(auth, '127.0.0.1:3080', false, [...unreadable, ...elsewhere].join('; '))
    expect(setCookies(signedIn.state).slice(1)).toEqual(unreadable.map(pair => expired(pair)))

    // A name that appears twice counts once.
    const repeatedName = exchange(auth, '127.0.0.1:3080', false, [unreadable[0]!, ...elsewhere, repeated].join('; '))
    expect(setCookies(repeatedName.state).slice(1)).toEqual([expired(unreadable[0]!)])
  })

  it('loads one secret per activation and replaces it after deletion on the next activation', async () => {
    const store = new RecordCredentials()
    const auth = await createAuth(store)
    const first = exchange(auth)
    expect(store).toMatchObject({ reads: 0, modifies: 1 })

    await store.deleteRecord()
    expect(auth.authenticateBrowser(request('/', '127.0.0.1:3080', { cookie: first.cookie }), false)).toBeDefined()
    const sameActivation = exchange(auth)
    expect(auth.authenticateBrowser(request('/', '127.0.0.1:3080', { cookie: sameActivation.cookie }), false)).toBeDefined()
    expect(store).toMatchObject({ reads: 0, modifies: 1 })

    const reactivated = await createAuth(store)
    const second = exchange(reactivated)
    expect(second.cookie).not.toBe(first.cookie)
    expect(reactivated.authenticateBrowser(request('/', '127.0.0.1:3080', { cookie: first.cookie }), false)).toBeUndefined()
    expect(reactivated.authenticateBrowser(request('/', '127.0.0.1:3080', { cookie: second.cookie }), false)).toBeDefined()
    expect(store).toMatchObject({ reads: 0, modifies: 2 })
  })

  it('fails loud on an invalid owner record instead of replacing it', async () => {
    const unsupported = new RecordCredentials()
    unsupported.record = { kind: 'api-key', key: 'not-a-cookie-secret' }
    await expect(createAuth(unsupported)).rejects.toThrow('host-authentication-token: browser-session credential record has an unsupported format')

    const malformed = new RecordCredentials()
    malformed.record = { kind: 'grant', payload: { version: 1, secret: 'short' } }
    await expect(createAuth(malformed)).rejects.toThrow('host-authentication-token: browser-session credential record has an invalid secret')

    const nonString = new RecordCredentials()
    nonString.record = { kind: 'grant', payload: { version: 1, secret: 42 } }
    await expect(createAuth(nonString)).rejects.toThrow('host-authentication-token: browser-session credential record has an invalid secret')

    const discarded = new RecordCredentials()
    discarded.discardWrites = true
    await expect(createAuth(discarded)).rejects.toThrow('host-authentication-token: browser-session credential record was not created')

    await expect(createAuth(new RecordCredentials(), Number.MAX_SAFE_INTEGER))
      .rejects.toThrow('host-authentication-token: cookieMaxAgeDays exceeds the safe timestamp range')
  })
})
