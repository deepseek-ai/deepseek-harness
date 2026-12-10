/** Browser profile identity survives reauthentication and stays separate across browser stores. */
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type { DeviceList, DeviceLogoutResult } from '@deepseek-ai/dsh-device-hub/types'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-user-approval'
import { chromium, devices, type Page, type WebSocket } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchRemoteConnectionFixture } from './remote-connection-fixture.ts'
import { fixtureUserPrompts, launchWebScaffold, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { connectFreshWorkspace } from './support.ts'

it.skipIf(webSnapshotMode() === 'record').each(['Token', 'QR'] as const)('acknowledges a pending event after another tab renews the %s cookie', async (method) => {
  const fixture = fileURLToPath(new URL('../../../snapshots/web/approval-composer/session.v3.jsonl', import.meta.url))
  const scaffold = await launchWebScaffold({
    replayFixture: fixture, compareReplaySession: false,
    ...(method === 'QR' ? {
      remoteAuthority: 'qr-login.test',
      extraOverlayPath: fileURLToPath(new URL('./remote-connection-reachable.overlay.yml', import.meta.url)),
    } : {}),
  })
  onTestFinished(() => scaffold.close())
  const decisions: string[] = []
  const turnEnd = Promise.withResolvers<undefined>()
  scaffold.ctx.on('session/event', (_session, event: SessionEvent) => {
    if (event.type === 'approval/decided') decisions.push(event.data.outcome)
    if (event.type === 'turn/end') turnEnd.resolve(undefined)
  })
  const browser = await chromium.launch(method === 'QR' ? {
    proxy: { server: 'http://127.0.0.1:9', bypass: '*' },
    args: ['--host-resolver-rules=MAP qr-login.test 127.0.0.1'],
  } : {})
  onTestFinished(() => browser.close())
  const owner = method === 'QR' ? await browser.newPage() : undefined
  if (owner) await openGateway(owner, scaffold.authenticatedUrl)
  const loginUrl = async () => owner === undefined
    ? scaffold.authenticatedUrl : (await webRpc<{ url: string }>(owner, 'remoteConnection/create')).url
  const context = await browser.newContext({ viewport: { width: 1680, height: 1000 }, locale: 'en-US' })
  const first = await context.newPage()
  const initialUrl = await loginUrl()
  const [socket] = await Promise.all([
    gatewayOpened(first),
    first.goto(initialUrl),
  ])
  await connectFreshWorkspace(first, scaffold.workspaceCwd)
  await first.locator('[aria-label^="Access mode"]').click()
  await first.getByRole('menuitem', { name: 'Read Only' }).click()
  await first.locator('[aria-label="Access mode, current: Read Only"]').waitFor()
  const [prompt] = fixtureUserPrompts(await readFile(fixture, 'utf8'))
  if (prompt === undefined) throw new Error('Approval fixture has no user prompt')
  const composer = first.locator('[data-composer-input]').first()
  await composer.fill(prompt)
  await composer.press('Enter')
  const reject = first.locator('[data-approval-key]').getByRole('button', { name: 'Reject', exact: true })
  await reject.waitFor()

  const cookiePrefix = method === 'QR' ? 'dsh-remote-' : 'dsh-auth-'
  const loginCookie = async () => (await context.cookies(scaffold.baseUrl)).find(cookie => cookie.name.startsWith(cookiePrefix))?.value
  const before = await loginCookie()
  const second = await context.newPage()
  const renewalUrl = await loginUrl()
  if (method === 'QR') await openGateway(second, renewalUrl)
  else await second.goto(renewalUrl, { waitUntil: 'commit' })
  await second.close()
  const renewed = await loginCookie()
  expect(typeof before === 'string' && typeof renewed === 'string' && before !== renewed).toBe(true)

  const [receipt] = await Promise.all([first.waitForResponse('**/api/$events/result'), reject.click()])
  const { result } = await receipt.json() as { result: unknown }
  expect(result).toEqual({ ok: true })
  expect(socket.isClosed()).toBe(false)
  await turnEnd.promise
  expect(decisions).toEqual(['rejected'])
})

async function webRpc<T>(page: Page, method: string, args: object = {}): Promise<T> {
  return page.evaluate(async ({ rpcId, method, args }) => {
    const response = await fetch(`/api/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }),
    })
    if (!response.ok) throw new Error(`${method} failed (HTTP ${String(response.status)})`)
    const { result } = await response.json() as { result: { ok: true; value: T } | { ok: false; error: { message: string } } }
    if (!result.ok) throw new Error(result.error.message)
    return result.value
  }, { rpcId: randomUUID(), method, args })
}

function deviceRpc<T>(page: Page, action: string, args: object = {}): Promise<T> {
  return webRpc<T>(page, `deviceHub/${action}`, args)
}

async function phones(observer: Page) {
  const directory = await deviceRpc<DeviceList>(observer, 'list')
  return directory.devices.filter(device => device.kind === 'phone').map(device => ({
    id: device.id,
    platform: device.platform,
    secure: device.secure,
    gateway: device.states.find(state => state.source === 'dsh/gateway')?.status,
  }))
}

async function recognizedProfile(page: Page): Promise<string> {
  const response = await page.waitForResponse(async (candidate) => {
    if (new URL(candidate.url()).pathname !== '/api/deviceHub/reportRecognition' || !candidate.ok()) return false
    const { result } = await candidate.json() as { result: { ok: boolean } }
    return result.ok
  }, { timeout: 30_000 })
  const { payload: { args } } = response.request().postDataJSON() as { payload: { args: { source: string; evidence: string } } }
  expect(args.source).toBe('browser-profile')
  expect(typeof args.evidence).toBe('string')
  return args.evidence
}

function isBrowserDetailsEndpoint(url: URL): boolean {
  return url.pathname === '/api/deviceHub/reportBrowserDetails'
}

async function reportedBrowserDetails(page: Page): Promise<void> {
  const response = await page.waitForResponse(
    candidate => candidate.request().method() === 'POST' && isBrowserDetailsEndpoint(new URL(candidate.url())),
    { timeout: 30_000 },
  )
  expect(response.status()).toBe(200)
  expect(await response.json()).toMatchObject({ result: { ok: true } })
}

function gatewayOpened(page: Page): Promise<WebSocket> {
  return page.waitForEvent('websocket', ws => new URL(ws.url()).pathname === '/api/remote.mux')
}

async function openGateway(page: Page, url: string): Promise<WebSocket> {
  const [socket, , navigation] = await Promise.all([gatewayOpened(page), recognizedProfile(page), page.goto(url)])
  expect(navigation?.status()).toBe(200)
  return socket
}

async function loginProfile(page: Page, url: string): Promise<string> {
  const [key] = await Promise.all([recognizedProfile(page), page.goto(url)])
  return key
}

it('accepts and renews the default Web cookie after Token restarts with login storage offline', async () => {
  const scaffold = await launchWebScaffold()
  onTestFinished(() => scaffold.close())
  const entries = [...scaffold.ctx.loader.entries()]
  const storage = entries.find(entry => entry.options.id === 'storage-domain')!.fiber!
  const token = entries.find(entry => entry.options.id === 'authentication-token')!.fiber!
  await storage.dispose()
  await token.restart()
  expect(scaffold.ctx.get('storageDomain')).toBeUndefined()

  expect((await fetch(scaffold.baseUrl)).status).toBe(401)
  expect((await scaffold.hostFetch('/')).status).toBe(200)
  const renewal = await scaffold.hostFetch(scaffold.authenticatedUrl, { redirect: 'manual' })
  expect(renewal.status).toBe(303)
  const [setCookie] = renewal.headers.getSetCookie()
  expect(setCookie).toMatch(/^dsh-auth-[^=]+=v1\./u)
  const cookie = setCookie!.split(';', 1)[0]!
  expect((await fetch(scaffold.baseUrl, { headers: { cookie } })).status).toBe(200)
})

async function releasedBrowserCookie(scaffold: WebScaffold) {
  const record = await scaffold.ctx.credentials.readRecord(credentialKey('client-connection', 'browser-session'))
  if (record?.kind !== 'grant' || typeof record.payload !== 'object' || record.payload === null
    || !('secret' in record.payload) || typeof record.payload.secret !== 'string') {
    throw new Error('Token signing key missing from Web fixture')
  }
  const authority = new URL(scaffold.baseUrl).host
  const issuedAt = Date.now()
  const body = Buffer.from(JSON.stringify({ version: 1, authority, issuedAt, expiresAt: issuedAt + 3_600_000 })).toString('base64url')
  const signature = createHmac('sha256', Buffer.from(record.payload.secret, 'base64url')).update(body).digest('base64url')
  const name = `dsh-auth-${createHash('sha256').update(authority).digest('base64url')}`
  return { name, value: `v1.${body}.${signature}`, url: scaffold.baseUrl, httpOnly: true, sameSite: 'Strict' as const }
}

it('signs out both Token tabs and revokes a later login after its last tab closes', async () => {
  const scaffold = await launchWebScaffold()
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const observer = await browser.newPage()
  const target = await browser.newContext(devices['Pixel 7'])
  const observerSocket = await openGateway(observer, scaffold.authenticatedUrl)
  const existingCookie = await releasedBrowserCookie(scaffold)
  await target.addCookies([existingCookie])
  const first = await target.newPage()
  const second = await target.newPage()
  const firstSocket = await openGateway(first, scaffold.baseUrl)
  const secondSocket = await openGateway(second, scaffold.baseUrl)
  const { currentDeviceId } = await deviceRpc<DeviceList>(first, 'list')
  if (currentDeviceId === null) throw new Error('Signed-in phone was missing from the device directory')
  const args = { deviceId: currentDeviceId }
  const logout = () => deviceRpc<DeviceLogoutResult>(observer, 'requestLogout', args)
  expect(await logout()).toMatchObject({ status: 'completed', issuers: [{ issuer: 'host-authentication-token', state: 'revoked' }] })
  await expect.poll(() => firstSocket.isClosed() && secondSocket.isClosed()).toBe(true)
  for (const page of [first, second]) {
    expect(await page.evaluate(async () => (await fetch('./', { cache: 'no-store' })).status)).toBe(401)
    await page.close()
  }
  expect(observerSocket.isClosed()).toBe(false)

  const returning = await target.newPage()
  await openGateway(returning, scaffold.authenticatedUrl)
  expect(await phones(observer)).toMatchObject([{ id: currentDeviceId, gateway: 'live' }])
  await returning.close()
  await expect.poll(() => phones(observer)).toMatchObject([{ id: currentDeviceId, gateway: 'disconnected' }])
  const replacementCookie = (await target.cookies(scaffold.baseUrl)).find(cookie => cookie.name === existingCookie.name)
  if (!replacementCookie) throw new Error('Token login cookie missing after reauthentication')
  expect(await logout()).toMatchObject({ status: 'completed', issuers: [{ issuer: 'host-authentication-token', state: 'revoked' }] })
  expect(await phones(observer)).toEqual([])
  const resumed = await target.newPage()
  expect((await resumed.goto(scaffold.baseUrl))?.status()).toBe(401)
  await resumed.close()
  const after = await target.newPage()
  await openGateway(after, scaffold.authenticatedUrl)
  expect(await phones(observer)).toMatchObject([{ id: currentDeviceId, gateway: 'live' }])

  const token = [...scaffold.ctx.loader.entries()].find(entry => entry.options.id === 'authentication-token')!.fiber!
  await token.restart()
  expect((await fetch(scaffold.baseUrl, { headers: { cookie: `${replacementCookie.name}=${replacementCookie.value}` } })).status).toBe(401)
  expect((await fetch(scaffold.baseUrl, { headers: { cookie: `${existingCookie.name}=${existingCookie.value}` } })).status).toBe(401)
  expect((await observer.request.get(scaffold.baseUrl)).status()).toBe(200)
})

it('restores live browser presence on the original WebSocket when only Device Hub reloads', async () => {
  const scaffold = await launchWebScaffold()
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage(devices['Pixel 7'])
  const sockets: WebSocket[] = []
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname === '/api/remote.mux') sockets.push(socket)
  })
  const [, original] = await Promise.all([reportedBrowserDetails(page), openGateway(page, scaffold.authenticatedUrl)])
  const before = await phones(page)
  expect(before).toMatchObject([{ gateway: 'live', platform: 'Android' }])

  const hub = [...scaffold.ctx.loader.entries()].find(entry => entry.options.id === 'device-hub')!.fiber!
  const expectRestored = () => {
    expect(sockets).toEqual([original])
    expect(original.isClosed()).toBe(false)
    const device = scaffold.ctx.deviceHub.get(before[0]!.id)
    expect(device?.states).toContainEqual({ source: 'dsh/gateway', status: 'live' })
  }
  // Wait for a failed reopen on the original socket before allowing the replacement Hub to mount.
  let reopening: string | undefined
  original.on('framesent', ({ payload }) => {
    const frame = JSON.parse(payload.toString()) as { type: string; endpoint?: string; streamId: string }
    if (frame.type === 'open' && frame.endpoint === 'deviceHub/presence') reopening = frame.streamId
  })
  const unavailable = original.waitForEvent('framereceived', {
    predicate: ({ payload }) => {
      const frame = JSON.parse(payload.toString()) as { type: string; streamId: string }
      return frame.type === 'error' && frame.streamId === reopening
    },
    timeout: 30_000,
  })
  const resume = Promise.withResolvers<undefined>()
  hub.ctx.effect(() => () => resume.promise)
  const restarted = hub.restart()
  try {
    await unavailable
    expect(original.isClosed()).toBe(false)
  } finally {
    const restored = Promise.all([restarted, recognizedProfile(page), reportedBrowserDetails(page)])
    resume.resolve(undefined)
    await restored
  }
  expectRestored()
  await Promise.all([recognizedProfile(page), reportedBrowserDetails(page), hub.restart()])
  expectRestored()
  expect(await phones(page)).toEqual(before)
})

it('keeps one row after login Cookie removal and separates browser profiles on the same phone', async () => {
  const fixture = await launchRemoteConnectionFixture(false)
  try {
    const browser = await chromium.launch({
      proxy: { server: 'http://127.0.0.1:9', bypass: '*' },
      args: ['--host-resolver-rules=MAP qr-login.test 127.0.0.1'],
    })
    try {
      const observer = await browser.newPage()
      await observer.goto(fixture.authenticatedUrl)
      const phone = await browser.newContext(devices['Pixel 7'])
      const firstTab = await phone.newPage()
      const secondTab = await phone.newPage()
      const [first, second] = await Promise.all([
        loginProfile(firstTab, fixture.authenticatedUrl), loginProfile(secondTab, fixture.authenticatedUrl),
      ])
      expect(first).toBe(second)
      // Concurrent token exchanges can leave an HTTP-only login until its keep-alive socket closes.
      await expect.poll(() => phones(observer), { timeout: 30_000 })
        .toMatchObject([{ platform: 'Android', gateway: 'live', secure: false }])
      const [initial] = await phones(observer)
      const originalId = initial!.id
      expect(originalId).not.toBe(first)
      await firstTab.close()
      expect(await phones(observer)).toMatchObject([{ id: originalId, gateway: 'live' }])
      await secondTab.close()
      await expect.poll(() => phones(observer)).toMatchObject([{ id: originalId, gateway: 'disconnected' }])

      expect((await phone.cookies()).map(cookie => cookie.name)).toEqual([expect.stringMatching(/^dsh-auth-/u)])
      await phone.clearCookies()
      const returning = await phone.newPage()
      expect((await returning.goto(fixture.url))?.status()).toBe(401)
      expect(await loginProfile(returning, fixture.authenticatedUrl)).toBe(first)
      await expect.poll(() => phones(observer)).toMatchObject([{ id: originalId, platform: 'Android', gateway: 'live' }])

      const otherBrowser = await browser.newPage(devices['Pixel 7'])
      const other = await loginProfile(otherBrowser, fixture.authenticatedUrl)
      expect(other).not.toBe(first)
      const withOther = await phones(observer)
      expect(withOther).toHaveLength(2)
      const temporary = withOther.find(device => device.id !== originalId)!
      expect(temporary.gateway).toBe('live')
      await otherBrowser.close()
      await expect.poll(async () => (await phones(observer)).find(device => device.id === temporary.id)?.gateway).toBe('disconnected')

      const newPrivateSession = await browser.newPage(devices['Pixel 7'])
      expect(await loginProfile(newPrivateSession, fixture.authenticatedUrl)).not.toBe(other)
      const final = await phones(observer)
      expect(new Set(final.map(device => device.id)).size).toBe(3)
      expect(final.filter(device => device.gateway === 'live')).toHaveLength(2)
    } finally {
      await browser.close()
    }
  } finally {
    await fixture.close()
  }
})

async function remoteBrowsers(secure = false) {
  const fixture = await launchRemoteConnectionFixture(secure)
  onTestFinished(() => fixture.close())
  const browser = await chromium.launch({
    proxy: { server: 'http://127.0.0.1:9', bypass: '*' },
    args: ['--host-resolver-rules=MAP qr-login.test 127.0.0.1'],
  })
  onTestFinished(() => browser.close())
  const owner = await browser.newPage({ ignoreHTTPSErrors: secure })
  const ownerSocket = await openGateway(owner, fixture.authenticatedUrl)
  const phone = await browser.newContext(devices['Pixel 7'])
  return { owner, ownerSocket, phone, browser, fixture }
}

it('registers browser-provided device details for Token, QR and pairing over HTTPS', async () => {
  const { owner, browser, fixture } = await remoteBrowsers(true)
  const android = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36'
  const reported = {
    kind: 'phone', platformVersion: '15.0.0', browser: { name: 'Chrome', version: '130.0.6723.58' },
  }
  async function phonePage(model: string) {
    const context = await browser.newContext({ ...devices['Pixel 7'], ignoreHTTPSErrors: true })
    const page = await context.newPage()
    const session = await context.newCDPSession(page)
    await session.send('Emulation.setUserAgentOverride', {
      userAgent: android,
      userAgentMetadata: {
        brands: [{ brand: 'Chromium', version: '130' }, { brand: 'Google Chrome', version: '130' }],
        fullVersionList: [{ brand: 'Chromium', version: '130.0.6723.58' }, { brand: 'Google Chrome', version: '130.0.6723.58' }],
        platform: 'Android', platformVersion: '15.0.0', architecture: 'arm', model, mobile: true,
      },
    })
    return page
  }
  async function recorded(model: string, earliestLogin: number) {
    const { devices } = await deviceRpc<DeviceList>(owner, 'list')
    const device = devices.find(candidate => candidate.model === model)
    expect(device).toMatchObject({ ...reported, model, platform: 'Android' })
    expect(device?.lastLoginAt).toBeGreaterThanOrEqual(earliestLogin)
    expect(device?.lastLoginAt).toBeLessThanOrEqual(Date.now())
  }

  const token = await phonePage('Pixel 7')
  const beforeToken = Date.now()
  await Promise.all([reportedBrowserDetails(token), openGateway(token, fixture.authenticatedUrl)])
  await recorded('Pixel 7', beforeToken)

  const qr = await phonePage('Pixel 8')
  const ticket = await webRpc<{ url: string }>(owner, 'remoteConnection/create')
  const beforeQr = Date.now()
  await Promise.all([reportedBrowserDetails(qr), openGateway(qr, ticket.url)])
  await recorded('Pixel 8', beforeQr)

  const applicant = await phonePage('Pixel 9')
  expect((await applicant.goto(fixture.url))?.status()).toBe(401)
  await applicant.locator('#auth-pair-request').click()
  await applicant.locator('#auth-pair-panel[data-state="waiting"]').waitFor()
  const { requests } = await webRpc<{ requests: { id: string }[] }>(owner, 'remoteConnection/pairingRequests')
  expect(requests).toHaveLength(1)
  const { devices: pending } = await deviceRpc<DeviceList>(owner, 'list')
  const pendingPhone = pending.find(device => device.model === 'Pixel 9')
  expect(pendingPhone).toMatchObject({ ...reported, platform: 'android', states: [{ source: 'dsh/admission', status: 'pending' }] })
  expect(pendingPhone?.lastLoginAt).toBeUndefined()
  const beforeApproval = Date.now()
  await Promise.all([
    gatewayOpened(applicant), recognizedProfile(applicant), reportedBrowserDetails(applicant),
    webRpc(owner, 'remoteConnection/decidePairing', { id: requests[0]!.id, decision: 'allow' }),
  ])
  await recorded('Pixel 9', beforeApproval)
})

async function rootStatus(page: Page): Promise<number> {
  return page.evaluate(async () => (await fetch('./', { cache: 'no-store' })).status)
}

it('signs out pairing, QR and Token credentials registered to the same browser profile', async () => {
  const { owner, ownerSocket, phone, fixture } = await remoteBrowsers()
  const applicant = await phone.newPage()

  expect((await applicant.goto(fixture.url))?.status()).toBe(401)
  await applicant.locator('#auth-pair-request').click()
  await applicant.locator('#auth-pair-panel[data-state="waiting"]').waitFor()
  const { requests } = await webRpc<{ requests: { id: string }[] }>(owner, 'remoteConnection/pairingRequests')
  expect(requests).toHaveLength(1)
  const pending = await deviceRpc<DeviceList>(owner, 'list')
  expect(pending.devices.filter(device => device.states.some(state => state.status === 'pending'))).toHaveLength(1)
  const [pairedSocket] = await Promise.all([
    gatewayOpened(applicant), recognizedProfile(applicant), reportedBrowserDetails(applicant),
    webRpc(owner, 'remoteConnection/decidePairing', { id: requests[0]!.id, decision: 'allow' }),
  ])
  const paired = await phones(owner)
  expect(paired).toMatchObject([{ platform: 'Android', gateway: 'live', secure: false }])
  const deviceId = paired[0]!.id
  const remoteCookie = async () => {
    const cookie = (await phone.cookies(fixture.url)).find(row => row.name.startsWith('dsh-remote-'))
    if (!cookie) throw new Error('Remote did not issue a browser cookie')
    return cookie
  }
  const pairingCookie = await remoteCookie()
  const siblingSocket = await openGateway(await phone.newPage(), fixture.url)

  const ticket = await webRpc<{ url: string }>(owner, 'remoteConnection/create')
  const qr = await phone.newPage()
  const qrSocket = await openGateway(qr, ticket.url)
  const qrCookie = await remoteCookie()
  expect(qrCookie.value === pairingCookie.value).toBe(false)

  // Receive Token's Cookie while the Remote Cookie is present, then admit a tab with Token alone.
  await qr.evaluate(async (url) => { await fetch(url, { redirect: 'manual' }) }, fixture.authenticatedUrl)
  const cookies = await phone.cookies(fixture.url)
  expect(cookies.map(cookie => cookie.name)).toEqual(expect.arrayContaining([qrCookie.name, expect.stringMatching(/^dsh-auth-/u)]))
  await phone.clearCookies({ name: qrCookie.name })
  const tokenSocket = await openGateway(await phone.newPage(), fixture.url)
  await phone.addCookies([qrCookie])
  expect(await phones(owner)).toEqual(paired)

  const result = await deviceRpc<DeviceLogoutResult>(owner, 'requestLogout', { deviceId })
  if (result.status !== 'completed') throw new Error(`Expected completed logout, got ${result.status}`)
  expect(result.issuers).toContainEqual(expect.objectContaining({ issuer: 'client-remote-connection', state: 'revoked' }))
  expect(result.issuers).toContainEqual(expect.objectContaining({ issuer: 'host-authentication-token', state: 'revoked' }))
  await expect.poll(() => [pairedSocket, siblingSocket, qrSocket, tokenSocket].every(socket => socket.isClosed())).toBe(true)
  expect(await rootStatus(qr)).toBe(401)
  await phone.addCookies([pairingCookie])
  expect(await rootStatus(applicant)).toBe(401)
  expect(await rootStatus(owner)).toBe(200)
  expect(ownerSocket.isClosed()).toBe(false)
})

it('revokes a QR login while its phone is offline and refuses the returning browser', async () => {
  const { owner, phone, browser, fixture } = await remoteBrowsers()
  const manager = await browser.newPage()
  const invitation = (page: Page) => webRpc<{ url: string }>(page, 'remoteConnection/create')
  const managerSocket = await openGateway(manager, (await invitation(owner)).url)
  const target = await phone.newPage()
  await openGateway(target, (await invitation(manager)).url)
  const [device] = await phones(manager)
  if (!device) throw new Error('QR device was missing from the directory')
  const args = { deviceId: device.id }
  const logout = () => deviceRpc<DeviceLogoutResult>(manager, 'requestLogout', args)
  await target.close()
  await expect.poll(() => phones(manager)).toMatchObject([{ id: device.id, gateway: 'disconnected' }])
  expect(await logout()).toMatchObject({ status: 'completed', issuers: [{ issuer: 'client-remote-connection', state: 'revoked' }] })
  expect(await phones(manager)).toEqual([])
  const returning = await phone.newPage()
  expect((await returning.goto(fixture.url))?.status()).toBe(401)
  expect(await rootStatus(manager)).toBe(200)
  expect(managerSocket.isClosed()).toBe(false)
})
