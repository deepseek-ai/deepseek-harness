/** Remote browser credentials retain their own durable key and fixed authority-scoped expiry. */

import { createHmac, randomBytes } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { CredentialProvider, credentialKey } from '@deepseek-ai/dsh-credentials'
import type { CredentialKey, CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { RemoteBrowserAuth, newBrowserIdentity } from '../src/remote-auth.ts'

const DAY = 86_400_000
const RECORD_KEY = credentialKey('client-remote-connection', 'browser-session')

class RecordCredentials extends CredentialProvider {
  record: CredentialRecord | undefined
  readonly keys: CredentialKey[] = []
  writes = 0
  private tail = Promise.resolve()

  constructor(record?: CredentialRecord) {
    const ctx = new Context()
    super(ctx)
    this.record = record
    onTestFinished(() => ctx.fiber.dispose())
  }

  override resolve(): never { throw new Error('Reference resolution is outside this fixture') }
  override describe(): never { throw new Error('Reference description is outside this fixture') }
  override set(): never { throw new Error('Reference writes are outside this fixture') }
  override unset(): never { throw new Error('Reference removal is outside this fixture') }
  override describeRecord(): never { throw new Error('Record description is outside this fixture') }
  override listRecords(): never { throw new Error('Record enumeration is outside this fixture') }
  override readRecord(): Promise<CredentialRecord | undefined> { return Promise.resolve(this.record) }
  override deleteRecord(): Promise<void> { this.record = undefined; return Promise.resolve() }

  override modifyRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    this.keys.push(key)
    const write = this.tail.then(async () => {
      const next = await mutate(this.record)
      if (next !== undefined) { this.record = next; this.writes++ }
      return this.record
    })
    this.tail = write.then(() => undefined, () => undefined)
    return write
  }
}

function secretRecord(): CredentialRecord {
  return { kind: 'grant', payload: { version: 1, secret: randomBytes(32).toString('base64url') } }
}

function issue(auth: RemoteBrowserAuth, host = 'remote.example', secure = false): { setCookie: string; pair: string; name: string } {
  const setCookie = auth.createSessionCookie({ headers: { host } }, secure)
  if (setCookie === undefined) throw new Error('Expected the test request to identify an audience')
  const pair = setCookie.split(';', 1)[0]!
  return { setCookie, pair, name: pair.slice(0, pair.indexOf('=')) }
}

function signedBody(store: RecordCredentials, name: string, body: string, version = 1): string {
  const record = store.record
  if (record?.kind !== 'grant' || typeof record.payload !== 'object' || record.payload === null) {
    throw new Error('Expected the test credential store to hold a grant')
  }
  const secret: unknown = Reflect.get(record.payload, 'secret')
  if (typeof secret !== 'string') throw new Error('Expected the test grant to hold a signing key')
  const signed = `v${version}.${body}`
  const signature = createHmac('sha256', Buffer.from(secret, 'base64url')).update(signed).digest('base64url')
  return `${name}=${signed}.${signature}`
}

function signedPayload(store: RecordCredentials, name: string, value: unknown, version = 1): string {
  return signedBody(store, name, Buffer.from(JSON.stringify(value)).toString('base64url'), version)
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Remote browser credentials', () => {
  it('reuses the durable Remote key across instances without storing a runtime Peer', async () => {
    const store = new RecordCredentials()
    const first = await RemoteBrowserAuth.create(store, 30)
    const { pair, setCookie } = issue(first)
    expect(setCookie).toContain('; Max-Age=2592000; Path=/; Expires=')
    expect(setCookie).toMatch(/; HttpOnly; SameSite=Strict$/u)
    expect(pair).toMatch(/^dsh-remote-[A-Za-z0-9_-]+=v2\./u)
    expect(store.record).toMatchObject({ kind: 'grant', payload: { version: 1 } })
    const saved = structuredClone(store.record)
    const restarted = await RemoteBrowserAuth.create(store, 30)
    expect(restarted.authenticate({ headers: { host: 'remote.example', cookie: pair } }, false)).toBeDefined()
    expect(restarted.realm).toBe(first.realm)
    expect((await RemoteBrowserAuth.create(new RecordCredentials(), 30)).realm).not.toBe(first.realm)
    expect(store.record).toEqual(saved)
    expect(store.keys).toEqual([RECORD_KEY, RECORD_KEY])
    expect(store.writes).toBe(1)
  })

  it('carries the approved pairing identity to the signed login when a later request reports another OS', async () => {
    const auth = await RemoteBrowserAuth.create(new RecordCredentials(), 1)
    const device = newBrowserIdentity({ headers: { 'user-agent': 'Mozilla/5.0 (iPhone)' } }, false)
    expect(device).toMatchObject({ kind: 'phone', platform: 'ios', secure: false })
    const headers = { host: 'remote.example', 'sec-ch-ua-platform': '"Windows"' }
    const cookie = auth.createSessionCookie({ headers }, false, device)!.split(';', 1)[0]!
    const session = auth.authenticate({ headers: { ...headers, cookie } }, false)
    expect(session?.device).toEqual({ ...device, loginAt: session!.issuedAt })
    expect(session?.expiresAt).toBe(session!.issuedAt + DAY)
    const qrCookie = auth.createSessionCookie({ headers }, false)!.split(';', 1)[0]!
    expect(auth.authenticate({ headers: { host: 'remote.example', cookie: qrCookie } }, false)?.device.platform).toBe('windows')
  })

  it.each([
    ['Electron/33.0 Macintosh', 'desktop', 'macos'], ['Mozilla/5.0 Linux', 'browser', 'linux'],
  ])('records QR display information for %s', (agent, kind, platform) => {
    expect(newBrowserIdentity({ headers: { 'user-agent': agent } }, true)).toMatchObject({ kind, platform, secure: true })
  })

  it('assigns separate device IDs even for redemptions on the same millisecond and rejects edits to a signed ID', async () => {
    vi.useFakeTimers()
    const auth = await RemoteBrowserAuth.create(new RecordCredentials(), 1)
    const { name, pair } = issue(auth)
    const other = issue(auth).pair
    const read = (cookie: string) => auth.authenticate({ headers: { host: 'remote.example', cookie } }, false)
    expect(read(pair)?.device.id).not.toBe(read(other)?.device.id)
    const [prefix, body, signature] = pair.split('.')
    const fields = JSON.parse(Buffer.from(body!, 'base64url').toString()) as Record<string, unknown>
    fields.deviceId = read(other)?.device.id
    const altered = Buffer.from(JSON.stringify(fields)).toString('base64url')
    expect(read(`${prefix}.${altered}.${signature}`)).toBeUndefined()
    expect(read(`${name}=v1.${body}.${signature}`)).toBeUndefined()
  })

  it('preserves unexpired v1 logins with stable distinct device IDs and validates v2 identity fields', async () => {
    const issuedAt = Date.UTC(2026, 0, 1)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(issuedAt + 2)
    const store = new RecordCredentials({ kind: 'grant', payload: { version: 1, secret: Buffer.alloc(32).toString('base64url') } })
    const auth = await RemoteBrowserAuth.create(store, 1)
    const { name } = issue(auth)
    const dates = { authority: 'http://remote.example', issuedAt, expiresAt: issuedAt + DAY }
    const legacy = { version: 1, ...dates }
    const read = (cookie: string) => auth.authenticate({ headers: { host: 'remote.example', cookie, 'user-agent': 'iPhone' } }, false)
    const first = signedPayload(store, name, legacy)
    const second = signedPayload(store, name, { ...legacy, issuedAt: issuedAt + 1 })
    expect(read(first)?.device).toMatchObject({ id: '090365e1-2e22-8e6a-9dea-ca78a32958fb', kind: 'unknown', secure: false, loginAt: issuedAt })
    expect(read(first)?.device.id).not.toBe(read(second)?.device.id)
    const restarted = await RemoteBrowserAuth.create(store, 1)
    expect(restarted.authenticate({ headers: { host: 'remote.example', cookie: first, 'user-agent': 'iPhone' } }, false)).toEqual(read(first))
    const id = read(first)!.device.id
    const withPhoneKind = signedPayload(store, name, { ...dates, version: 2, deviceId: id, deviceKind: 'phone' }, 2)
    expect(read(withPhoneKind)?.device).toEqual({ id, kind: 'phone', secure: false, platform: 'ios', loginAt: issuedAt })
    for (const fields of [
      { deviceId: id, deviceKind: 'owner' }, { deviceId: 'invalid', deviceKind: 'phone' },
      { deviceId: id, deviceKind: 'phone', peerId: id },
    ]) expect(read(signedPayload(store, name, { ...dates, version: 2, ...fields }, 2))).toBeUndefined()
    expect(read(signedPayload(store, name, legacy, 2))).toBeUndefined()
  })

  it.each([1, 2, 3])('retains the same login when renewing a v%s Cookie', async (version) => {
    const issuedAt = Date.UTC(2026, 0, 1)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(issuedAt)
    const store = new RecordCredentials(secretRecord())
    const auth = await RemoteBrowserAuth.create(store, 1)
    const { name, pair } = issue(auth)
    const read = (cookie: string, host = 'remote.example') =>
      auth.authenticate({ headers: { host, cookie, 'user-agent': 'Mozilla/5.0 (iPhone)' } }, false)
    const unrenewed = version === 1
      ? signedPayload(store, name, { version: 1, authority: 'http://remote.example', issuedAt, expiresAt: issuedAt + DAY })
      : pair
    const original = read(unrenewed)!
    expect(original.device.platform).toBe('ios')
    let previous = unrenewed
    if (version === 3) {
      vi.setSystemTime(issuedAt + 1)
      previous = auth.renewSessionCookie(original).cookie.split(';', 1)[0]!
    }
    const renewedAt = issuedAt + 1000
    vi.setSystemTime(renewedAt)
    const renewal = auth.renewSessionCookie(read(previous)!)
    const renewed = renewal.cookie.split(';', 1)[0]!
    expect(renewed).toMatch(/^dsh-remote-[A-Za-z0-9_-]+=v3\./u)
    expect(renewal.expiresAt).toBe(renewedAt + DAY)
    expect(read(renewed)).toEqual({ ...original, renewed: true, issuedAt: renewedAt, expiresAt: renewedAt + DAY })
    expect(read(renewed, 'other.example')).toBeUndefined()
    vi.setSystemTime(issuedAt + DAY + 1)
    expect(read(previous)).toBeUndefined()
    expect(read(renewed)?.fingerprint).toBe(original.fingerprint)
  })

  it('rejects a renewed Cookie whose original login time is later than its issuance', async () => {
    const store = new RecordCredentials(secretRecord())
    const auth = await RemoteBrowserAuth.create(store, 1)
    const { name, pair } = issue(auth)
    const request = (cookie: string) => ({ headers: { host: 'remote.example', cookie } })
    const previous = auth.authenticate(request(pair), false)!
    const malformed = signedPayload(store, name, {
      version: 3, authority: previous.authority, issuedAt: previous.issuedAt, expiresAt: previous.expiresAt,
      deviceId: previous.device.id, deviceKind: previous.device.kind,
      loginKey: previous.fingerprint, loginAt: previous.issuedAt + 1,
    }, 3)
    expect(auth.authenticate(request(malformed), false)).toBeUndefined()
  })

  it('reads Android hardware and browser details from an unreduced user agent when hints are absent', () => {
    const headers = { 'user-agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro Build/AP2A.240805.005) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.7212.17 Mobile Safari/537.36' }
    expect(newBrowserIdentity({ headers }, true)).toMatchObject({
      model: 'Pixel 8 Pro', platform: 'android', platformVersion: '14', browser: { name: 'Chrome', version: '145.0.7212.17' },
    })
  })

  it.each([
    ['Windows NT 10.0; Win64; x64', 'Chrome/145.0.0.0 Safari/537.36 Edg/145.0.0.0', 'Windows', 'Microsoft Edge', '145.0.3737.40'],
    ['Macintosh; Intel Mac OS X 10_15_7', 'Chrome/145.0.0.0 Safari/537.36 OPR/128.0.0.0', 'macOS', 'Opera', '128.0.0.58'],
  ])('uses the matching browser brand version from Client Hints on %s', (system, agent, platform, brand, version) => {
    const headers = new Headers({
      'user-agent': 'Mozilla/5.0 (' + system + ') AppleWebKit/537.36 (KHTML, like Gecko) ' + agent,
      'sec-ch-ua-platform': JSON.stringify(platform),
      'sec-ch-ua-platform-version': platform === 'Windows' ? '"15.0.0"' : '"26.1.0"',
      'sec-ch-ua-full-version-list': '"Chromium";v="145.0.7212.17", "' + brand + '";v="' + version + '"',
    })
    const identity = newBrowserIdentity({ headers }, true)
    expect(identity.browser).toEqual({ name: brand, version })
    expect(identity.platformVersion).toBe(platform === 'Windows' ? undefined : '26.1.0')
  })

  it.each([
    ['Linux; Android 10; K', 'Chrome/145.0.0.0 Mobile Safari/537.36', 'android', 'Chrome', '145'],
    ['Macintosh; Intel Mac OS X 10_15_7', 'Version/26.1 Safari/605.1.15', 'macos', 'Safari', '26.1'],
    ['iPhone; CPU iPhone OS 18_7 like Mac OS X', 'Version/26.1 Mobile/15E148 Safari/604.1', 'ios', 'Safari', '26.1'],
  ])('omits hardware and OS placeholders from %s', (system, agent, platform, name, version) => {
    const headers = { 'user-agent': 'Mozilla/5.0 (' + system + ') AppleWebKit/537.36 (KHTML, like Gecko) ' + agent }
    const identity = newBrowserIdentity({ headers }, true)
    expect(identity).toMatchObject({ platform, browser: { name, version } })
    expect(identity).not.toHaveProperty('platformVersion')
    expect(identity).not.toHaveProperty('model')
  })

  it('uses a valid Chromium version when the full version list has an unusable Chrome entry', () => {
    const headers = {
      'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
      'sec-ch-ua-full-version-list': '"Google Chrome";v="unknown", "Chromium";v="145.0.7212.18"',
    }
    expect(newBrowserIdentity({ headers }, true).browser).toEqual({ name: 'Chrome', version: '145.0.7212.18' })
  })

  it('publishes the reported model for a matching platform other than Android', () => {
    const headers = {
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/145.0.0.0',
      'sec-ch-ua-platform': '"Windows"',
      'sec-ch-ua-model': '"Surface Pro"',
    }
    expect(newBrowserIdentity({ headers }, true)).toMatchObject({ platform: 'windows', model: 'Surface Pro' })
  })

  it('matches the Samsung Internet version hint to the parsed browser name', () => {
    const headers = {
      'user-agent': 'Mozilla/5.0 (Linux; Android 12; SAMSUNG SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36',
      'sec-ch-ua-full-version-list': '"Chromium";v="121.0.6167.178", "Samsung Internet";v="25.0.0.41"',
    }
    expect(newBrowserIdentity({ headers }, true).browser).toEqual({ name: 'Samsung Internet for Android', version: '25.0.0.41' })
  })

  it('reads an iOS version from an embedded Safari user agent with no Safari version', () => {
    const headers = {
      'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari/604.1',
    }
    expect(newBrowserIdentity({ headers }, true)).toMatchObject({
      platform: 'ios', platformVersion: '17.7', browser: { name: 'Safari' },
    })
  })

  it('uses the atomically committed key when two initializations overlap', async () => {
    const store = new RecordCredentials()
    const [first, second] = await Promise.all([
      RemoteBrowserAuth.create(store, 30),
      RemoteBrowserAuth.create(store, 30),
    ])
    expect(store.writes).toBe(1)
    const cookie = issue(first).pair
    expect(second.authenticate({ headers: { host: 'remote.example', cookie } }, false)).toBeDefined()

    const committed = secretRecord()
    const competing = new RecordCredentials()
    vi.spyOn(competing, 'modifyRecord').mockImplementationOnce(async (_key, mutate) => {
      await mutate(undefined)
      return committed
    })
    const winner = await RemoteBrowserAuth.create(new RecordCredentials(committed), 30)
    const loser = await RemoteBrowserAuth.create(competing, 30)
    expect(winner.authenticate({ headers: { host: 'remote.example', cookie: issue(loser).pair } }, false)).toBeDefined()
  })

  it('retains the absolute expiry after verification and process restart', async () => {
    vi.useFakeTimers()
    const now = Date.UTC(2026, 10, 12)
    vi.setSystemTime(now)
    const store = new RecordCredentials()
    const first = await RemoteBrowserAuth.create(store, 1)
    const { pair, setCookie } = issue(first)
    expect(setCookie).toContain(`Expires=${new Date(now + DAY).toUTCString()}`)
    const body = pair.split('.')[1]!
    const details: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    expect(details).toEqual({
      version: 2, authority: 'http://remote.example', issuedAt: now, expiresAt: now + DAY,
      deviceId: first.authenticate({ headers: { host: 'remote.example', cookie: pair } }, false)?.device.id, deviceKind: 'unknown',
    })
    vi.setSystemTime(now + DAY / 2)
    const restarted = await RemoteBrowserAuth.create(store, 1)
    const request = { headers: { host: 'remote.example', cookie: pair } }
    expect(restarted.authenticate(request, false)).toBeDefined()
    vi.setSystemTime(now + DAY - 1)
    expect(restarted.authenticate(request, false)).toBeDefined()
    vi.setSystemTime(now + DAY)
    expect(restarted.authenticate(request, false)).toBeUndefined()
  })

  it('binds both cookie name and signed audience to the listener scheme and normalized Host', async () => {
    const auth = await RemoteBrowserAuth.create(new RecordCredentials(), 30)
    const http = issue(auth, 'Remote.Example:80')
    const https = issue(auth, 'Remote.Example:443', true)
    expect(auth.authenticate({ headers: { host: 'remote.example', cookie: http.pair } }, false)).toBeDefined()
    expect(auth.authenticate({ headers: new Headers({ host: 'REMOTE.EXAMPLE:443', cookie: https.pair }) }, true)).toBeDefined()
    expect(https.setCookie).toMatch(/; Secure$/u)
    expect(https.name).not.toBe(http.name)
    for (const host of ['other.example', 'remote.example:8080']) {
      expect(auth.authenticate({ headers: { host, cookie: http.pair } }, false)).toBeUndefined()
    }
    expect(auth.authenticate({ headers: { host: 'remote.example', cookie: http.pair } }, true)).toBeUndefined()
    expect(auth.authenticate({ headers: { host: 'remote.example', cookie: http.pair.replace(http.name, https.name) } }, true)).toBeUndefined()
    const ipv6 = issue(auth, '[::1]:3080')
    expect(auth.authenticate({ headers: { host: '[0:0:0:0:0:0:0:1]:3080', cookie: ipv6.pair } }, false)).toBeDefined()
  })

  it('rejects ambiguous Cookie entries while ignoring unrelated cookies', async () => {
    const auth = await RemoteBrowserAuth.create(new RecordCredentials(), 30)
    const { pair, name } = issue(auth)
    const request = (cookie: string) => ({ headers: { host: 'remote.example', cookie } })
    expect(auth.authenticate(request(`unrelated=value; ${pair}; ignored`), false)).toBeDefined()
    for (const cookie of [`${pair}; ${pair}`, `${name}=; ${pair}`, `${pair}; ${name}=invalid`, 'unrelated=value']) {
      expect(auth.authenticate(request(cookie), false)).toBeUndefined()
    }
    expect(auth.authenticate({ headers: { host: 'remote.example', cookie: [pair] } }, false)).toBeUndefined()
    expect(auth.authenticate({ headers: { host: 'remote.example' } }, false)).toBeUndefined()
    expect(auth.authenticate({ headers: new Headers({ host: 'remote.example' }) }, false)).toBeUndefined()
  })

  it('refuses missing, malformed, and non-authority Host fields', async () => {
    const auth = await RemoteBrowserAuth.create(new RecordCredentials(), 30)
    const { pair } = issue(auth)
    for (const host of ['', 'remote.example/path', 'remote.example?x', 'remote.example#x', 'user@remote.example', ' remote.example', 'remote.example\\path', '[::1']) {
      expect(auth.createSessionCookie({ headers: { host } }, false)).toBeUndefined()
      expect(auth.authenticate({ headers: { host, cookie: pair } }, false)).toBeUndefined()
    }
    expect(auth.createSessionCookie({ headers: {} }, false)).toBeUndefined()
    expect(auth.createSessionCookie({ headers: { host: ['remote.example'] } }, false)).toBeUndefined()
    expect(auth.authenticate({ headers: { cookie: pair } }, false)).toBeUndefined()
  })

  it('rejects tampering, malformed encodings, and unsupported cookie versions', async () => {
    const store = new RecordCredentials()
    const auth = await RemoteBrowserAuth.create(store, 30)
    const { pair, name } = issue(auth)
    for (const cookie of [
      `${pair}!`, pair.replace('=v2.', '=v3.'), `${pair}.extra`, `${name}=v1`, `${name}=v1.e30`,
      `${name}=v1.e30.AA`, `${name}=v1.e30.`, `${pair}=`,
      pair.replace('=v2.', '=v2.x'), signedBody(store, name, 'a'), signedBody(store, name, 'e30='),
      signedBody(store, name, 'e31'),
      signedBody(store, name, Buffer.from('not JSON').toString('base64url')),
    ]) {
      expect(auth.authenticate({ headers: { host: 'remote.example', cookie } }, false)).toBeUndefined()
    }
    const other = await RemoteBrowserAuth.create(new RecordCredentials(), 30)
    expect(other.authenticate({ headers: { host: 'remote.example', cookie: pair } }, false)).toBeUndefined()
  })

  it('validates signed JSON fields and time bounds before accepting credentials', async () => {
    vi.useFakeTimers()
    const now = Date.UTC(2026, 10, 12)
    vi.setSystemTime(now)
    const store = new RecordCredentials()
    const auth = await RemoteBrowserAuth.create(store, 1)
    const { name } = issue(auth)
    const valid = { version: 1, authority: 'http://remote.example', issuedAt: now, expiresAt: now + DAY }
    for (const payload of [
      null, [], true, 1, 'credential', {}, { ...valid, extra: true }, { ...valid, version: 2 },
      { ...valid, authority: 1 }, { ...valid, authority: 'http://other.example' },
      { ...valid, issuedAt: 'now' }, { ...valid, issuedAt: -1 }, { ...valid, issuedAt: now + 1 },
      { ...valid, issuedAt: now + 0.5 }, { ...valid, issuedAt: Number.MAX_SAFE_INTEGER + 1 },
      { ...valid, expiresAt: 'later' }, { ...valid, expiresAt: null }, { ...valid, expiresAt: now },
      { ...valid, expiresAt: now - 1 }, { ...valid, expiresAt: now + DAY + 1 },
      { ...valid, expiresAt: now + 0.5 }, { ...valid, expiresAt: 8_640_000_000_000_001 },
    ]) {
      const cookie = signedPayload(store, name, payload)
      expect(auth.authenticate({ headers: { host: 'remote.example', cookie } }, false)).toBeUndefined()
    }
    const shortened = await RemoteBrowserAuth.create(store, 1)
    const longer = await RemoteBrowserAuth.create(store, 2)
    expect(shortened.authenticate({ headers: { host: 'remote.example', cookie: issue(longer).pair } }, false)).toBeUndefined()
  })

  it.each<CredentialRecord>([
    { kind: 'api-key', key: 'unrelated' },
    { kind: 'grant', payload: null },
    { kind: 'grant', payload: [] },
    { kind: 'grant', payload: {} },
    { kind: 'grant', payload: { version: 2, secret: randomBytes(32).toString('base64url') } },
    { kind: 'grant', payload: { version: 1, secret: randomBytes(32).toString('base64url'), extra: true } },
    { kind: 'grant', payload: { version: 1, secret: 1 } },
    { kind: 'grant', payload: { version: 1, secret: '' } },
    { kind: 'grant', payload: { version: 1, secret: 'x' } },
    { kind: 'grant', payload: { version: 1, secret: 'AA' } },
    { kind: 'grant', payload: { version: 1, secret: `${randomBytes(32).toString('base64url')}=` } },
  ])('refuses a corrupt stored record without replacing it: %j', async (record) => {
    const store = new RecordCredentials(record)
    await expect(RemoteBrowserAuth.create(store, 30)).rejects.toMatchObject({
      name: 'RemoteAuthenticationError', code: 'REMOTE_AUTH_CREDENTIAL_CORRUPT',
    })
    expect(store.record).toEqual(record)
    expect(store.writes).toBe(0)
  })

  it('reports unavailable storage and preserves structured provider failures', async () => {
    const unavailable = new RecordCredentials()
    vi.spyOn(unavailable, 'modifyRecord').mockResolvedValueOnce(undefined)
    await expect(RemoteBrowserAuth.create(unavailable, 30)).rejects.toMatchObject({
      name: 'RemoteAuthenticationError', code: 'REMOTE_AUTH_CREDENTIAL_UNAVAILABLE',
    })
    const failed = new RecordCredentials()
    const cause = new Error('storage unavailable')
    vi.spyOn(failed, 'modifyRecord').mockRejectedValueOnce(cause)
    await expect(RemoteBrowserAuth.create(failed, 30)).rejects.toMatchObject({
      name: 'RemoteAuthenticationError', code: 'REMOTE_AUTH_CREDENTIAL_FAILED', cause,
    })
    const structured = new RecordCredentials()
    const error = new HarnessError('storage refused the write', 'CREDENTIAL_PERMISSION_DENIED')
    vi.spyOn(structured, 'modifyRecord').mockRejectedValueOnce(error)
    await expect(RemoteBrowserAuth.create(structured, 30)).rejects.toBe(error)
  })

  it.each([0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER])(
    'refuses unsupported lifetimes before touching persistent credentials: %s',
    async (days) => {
      const store = new RecordCredentials()
      await expect(RemoteBrowserAuth.create(store, days)).rejects.toMatchObject({
        name: 'RemoteAuthenticationError', code: 'REMOTE_AUTH_INVALID_LIFETIME',
      })
      expect(store.keys).toEqual([])
    },
  )
})
