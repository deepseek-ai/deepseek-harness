/** Browser profile identity survives reauthentication and stays separate across browser stores. */
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type { DeviceList, DeviceLogoutResult } from '@deepseek-ai/dsh-device-hub/types'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-user-approval'
import { chromium, devices, type Page, type WebSocket } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchRemoteConnectionFixture } from './remote-connection-fixture.ts'
import { fixtureUserPrompts, launchWebScaffold, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { connectFreshWorkspace, openSettings, ZH_BROWSER_LOCALE } from './support.ts'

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

async function remoteBrowsers(secure = false, locale = 'en-US') {
  const fixture = await launchRemoteConnectionFixture(secure)
  onTestFinished(() => fixture.close())
  const browser = await chromium.launch({
    proxy: { server: 'http://127.0.0.1:9', bypass: '*' },
    args: ['--host-resolver-rules=MAP qr-login.test 127.0.0.1'],
  })
  onTestFinished(() => browser.close())
  const owner = await browser.newPage({ ignoreHTTPSErrors: secure, locale })
  const ownerSocket = await openGateway(owner, fixture.authenticatedUrl)
  const phone = await browser.newContext({ ...devices['Pixel 7'], locale, ignoreHTTPSErrors: secure })
  return { owner, ownerSocket, phone, browser, fixture }
}

async function openRemoteSettings(page: Page) {
  await page.locator('[data-composer-input]').first().waitFor({ state: 'attached' })
  await openSettings(page, 'zh')
  const settings = page.getByRole('dialog', { name: '设置', exact: true })
  await settings.getByRole('button', { name: '远程连接', exact: true }).click()
  return settings
}

it.each(['QR', 'Token'])('keeps one device row while a browser reconnects with its existing %s cookie', async (issuer) => {
  const { owner, phone, browser, fixture } = await remoteBrowsers(false, ZH_BROWSER_LOCALE)
  const url = issuer === 'QR' ? (await webRpc<{ url: string }>(owner, 'remoteConnection/create')).url : fixture.authenticatedUrl
  const profile = await loginProfile(await phone.newPage(), url)
  const signedIn = await phones(owner)
  const [original] = signedIn
  if (!original) throw new Error('Signed-in phone was missing from the device directory')
  expect(signedIn).toMatchObject([{ gateway: 'live' }])

  const storageState = await phone.storageState({ indexedDB: true })
  // Close every carrier of this cookie before loading the same browser profile again.
  await phone.close()
  await expect.poll(() => phones(owner)).toMatchObject([{ id: original.id, gateway: 'disconnected' }])
  const returning = await browser.newPage({ ...devices['Pixel 7'], storageState })
  const release = Promise.withResolvers<undefined>()
  let waitingForPresence = false
  await returning.routeWebSocket('**/api/remote.mux', (client) => {
    const server = client.connectToServer()
    client.onMessage(async (message) => {
      const frame = JSON.parse(String(message)) as { type: string; endpoint?: string }
      if (frame.type === 'open' && frame.endpoint === 'deviceHub/presence') {
        waitingForPresence = true
        await release.promise
      }
      server.send(message)
    })
  })
  const rows = owner.getByRole('region', { name: '设备管理', exact: true }).getByRole('listitem', { name: 'Pixel 7', exact: true })
  try {
    expect((await returning.goto(fixture.url))?.status()).toBe(200)
    await expect.poll(() => waitingForPresence, { timeout: 30_000 }).toBe(true)
    expect((await deviceRpc<DeviceList>(returning, 'list')).currentDeviceId).toBeNull()
    await openRemoteSettings(owner)
    await rows.first().waitFor()
    expect(await rows.count()).toBe(1)
    expect((await phones(owner)).map(device => device.id)).toEqual([original.id])
    const recognized = recognizedProfile(returning)
    release.resolve(undefined)
    expect(await recognized).toBe(profile)
  } finally {
    release.resolve(undefined)
  }

  await expect.poll(() => phones(owner)).toMatchObject([{ id: original.id, gateway: 'live' }])
  await rows.getByText('在线', { exact: true }).waitFor()
  expect(await rows.count()).toBe(1)
})

it('centers the QR sign-in status while the phone exchanges its invitation', async () => {
  const { owner, phone, fixture } = await remoteBrowsers()
  const ticket = await webRpc<{ url: string }>(owner, 'remoteConnection/create')
  const target = await phone.newPage()
  const intercepted = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  await target.route(url => url.pathname === '/' && url.searchParams.get('login') === 'qr', async (route) => {
    if (route.request().method() === 'POST') {
      intercepted.resolve(undefined)
      await release.promise
    }
    await route.continue()
  })
  try {
    await target.goto(ticket.url)
    await intercepted.promise
    const pending = target.locator('#qr-pending')
    await pending.getByText('HARNESS', { exact: true }).waitFor()
    expect(await pending.getByRole('status').innerText()).toBe('Signing in…')
    expect(await pending.locator('.spinner').isVisible()).toBe(true)
    expect(await target.locator('#token-form').isVisible()).toBe(false)
    expect(await target.locator('dsh-device-pairing').isVisible()).toBe(false)
    const screenshots = process.env['DSH_REMOTE_CONNECTION_SCREENSHOTS']
    if (screenshots) await mkdir(screenshots, { recursive: true })
    for (const [width, colorScheme] of [[390, 'light'], [1200, 'dark']] as const) {
      await target.setViewportSize({ width, height: 844 })
      await target.emulateMedia({ colorScheme })
      const position = await pending.evaluate((element) => {
        const box = element.getBoundingClientRect()
        return {
          horizontal: box.x + box.width / 2 - innerWidth / 2,
          vertical: box.y + box.height / 2 - innerHeight / 2,
          overflow: document.documentElement.scrollWidth > innerWidth,
        }
      })
      expect(Math.abs(position.horizontal)).toBeLessThanOrEqual(1)
      expect(Math.abs(position.vertical)).toBeLessThanOrEqual(1)
      expect(position.overflow).toBe(false)
      if (screenshots) await target.screenshot({
        path: join(screenshots, `qr-signing-${width}-${colorScheme}.png`), animations: 'disabled',
      })
    }
    const admitted = Promise.all([gatewayOpened(target), recognizedProfile(target)])
    const exchanged = target.waitForResponse(response => new URL(response.url()).searchParams.get('login') === 'qr'
      && response.request().method() === 'POST')
    release.resolve(undefined)
    const [response] = await Promise.all([exchanged, admitted])
    expect(response.status()).toBe(204)
    expect(target.url()).toBe(fixture.url)
  } finally {
    release.resolve(undefined)
  }
})

it('registers browser-provided device details for Token, QR and pairing over HTTPS', async () => {
  const { owner, browser, fixture } = await remoteBrowsers(true, ZH_BROWSER_LOCALE)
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
  const settings = await openRemoteSettings(owner)
  const row = settings.getByRole('region', { name: '设备管理', exact: true })
    .getByRole('listitem', { name: 'Pixel 9', exact: true })
  const signOut = row.getByRole('button', { name: /退出登录/ })
  await row.getByText('配对中', { exact: true }).waitFor()
  expect(await signOut.count()).toBe(0)
  const screenshots = process.env['DSH_REMOTE_CONNECTION_SCREENSHOTS']
  if (screenshots) {
    await mkdir(screenshots, { recursive: true })
    await row.screenshot({ path: join(screenshots, 'devices-pairing.png'), animations: 'disabled' })
  }
  const approval = settings.getByRole('region', { name: '配对申请', exact: true })
  expect(await approval.getByRole('button', { name: '拒绝', exact: true }).isEnabled()).toBe(true)
  const beforeApproval = Date.now()
  await Promise.all([
    gatewayOpened(applicant), recognizedProfile(applicant), reportedBrowserDetails(applicant),
    approval.getByRole('button', { name: '批准', exact: true }).click(),
  ])
  await recorded('Pixel 9', beforeApproval)
  await row.getByText('在线', { exact: true }).waitFor()
  expect(await row.getByText('配对中', { exact: true }).count()).toBe(0)
  expect(await signOut.isEnabled()).toBe(true)
})

it('updates the device directory in a second browser after a desktop-mode iPad reports details', async () => {
  const { owner, browser, fixture } = await remoteBrowsers(false, ZH_BROWSER_LOCALE)
  const settings = await openRemoteSettings(owner)
  const directory = settings.getByRole('region', { name: '设备管理', exact: true })
  const desktopRow = directory.getByRole('listitem', { name: 'macOS 上的 Safari', exact: true })
  const tabletRow = directory.getByRole('listitem', { name: 'iOS 上的 Safari', exact: true })
  const tablet = await browser.newPage({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 Version/18.6 Safari/605.1.15',
    hasTouch: true,
  })
  await tablet.addInitScript(() => {
    Object.defineProperties(navigator, {
      platform: { value: 'MacIntel' },
      maxTouchPoints: { value: 5 },
      standalone: { value: false },
    })
  })

  const release = Promise.withResolvers<undefined>()
  await tablet.route(isBrowserDetailsEndpoint, async (route) => {
    await release.promise
    await route.continue()
  })
  try {
    const [request] = await Promise.all([
      tablet.waitForRequest(
        candidate => candidate.method() === 'POST' && isBrowserDetailsEndpoint(new URL(candidate.url())),
        { timeout: 30_000 },
      ),
      openGateway(tablet, fixture.authenticatedUrl),
    ])
    expect(request.postDataJSON()).toMatchObject({
      payload: { args: { details: { platform: 'iOS', desktopModeIPad: true, browser: { name: 'Safari', version: '18.6' } } } },
    })

    const { currentDeviceId } = await deviceRpc<DeviceList>(tablet, 'list')
    expect(currentDeviceId).not.toBeNull()
    const safariRows = async () => (await deviceRpc<DeviceList>(owner, 'list')).devices
      .filter(device => device.browser?.name === 'Safari')
    expect(await safariRows()).toMatchObject([{ id: currentDeviceId, kind: 'browser', platform: 'macos', platformVersion: '14.7' }])
    await desktopRow.waitFor()

    const report = reportedBrowserDetails(tablet)
    release.resolve(undefined)
    await report
    await tabletRow.waitFor()
    expect(await desktopRow.count()).toBe(0)
    const enriched = await safariRows()
    expect(enriched).toMatchObject([{ id: currentDeviceId, kind: 'phone', platform: 'iOS', browser: { name: 'Safari', version: '18.6' } }])
    expect(enriched[0]?.platformVersion).toBeUndefined()
  } finally {
    release.resolve(undefined)
    await tablet.unrouteAll({ behavior: 'wait' })
  }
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

it('withdraws the login link from an idle settings panel when another browser signs its device out', async () => {
  const { owner, phone, fixture } = await remoteBrowsers(false, ZH_BROWSER_LOCALE)
  const target = await phone.newPage()
  const ticket = await webRpc<{ url: string }>(owner, 'remoteConnection/create')
  const socket = await openGateway(target, ticket.url)
  const settings = await openRemoteSettings(target)
  const address = settings.getByRole('region', { name: '访问地址', exact: true })
  const preview = address.locator('code')
  const copy = address.getByRole('button', { name: '复制链接', exact: true })
  const hasLoginLink = async () => await preview.textContent() === fixture.authenticatedUrl
  await expect.poll(hasLoginLink).toBe(true)
  expect(await copy.isEnabled()).toBe(true)
  const documentStarted = await target.evaluate(() => performance.timeOrigin)

  const manager = await openRemoteSettings(owner)
  const row = manager.getByRole('region', { name: '设备管理' }).getByRole('listitem', { name: 'Pixel 7', exact: true })
  await row.getByRole('button', { name: /退出登录/ }).click()
  await owner.getByRole('dialog', { name: '退出 Pixel 7 的登录？' }).getByRole('button', { name: '退出登录', exact: true }).click()
  await row.waitFor({ state: 'detached' })

  await expect.poll(() => socket.isClosed()).toBe(true)
  await expect.poll(async () => await preview.textContent() === new URL(fixture.url).origin).toBe(true)
  expect(await copy.isDisabled()).toBe(true)
  expect(await target.getByText('链接已复制', { exact: true }).count()).toBe(0)
  expect(await target.evaluate(() => performance.timeOrigin)).toBe(documentStarted)
  expect(await rootStatus(target)).toBe(401)
  expect(await rootStatus(owner)).toBe(200)
  const directoryError = settings.getByRole('region', { name: '设备管理', exact: true }).getByRole('alert')
  await directoryError.waitFor()
  await directoryError.scrollIntoViewIfNeeded()
  const padding = await directoryError.evaluate((element) => {
    const card = element.parentElement!.getBoundingClientRect()
    const button = element.parentElement!.querySelector('button')!.getBoundingClientRect()
    return { top: button.top - card.top, bottom: card.bottom - button.bottom, buttonHeight: button.height }
  })
  expect(padding.buttonHeight).toBe(28)
  expect(padding.top).toBeGreaterThanOrEqual(16)
  expect(padding.top).toBeLessThanOrEqual(17)
  expect(padding.bottom).toBe(padding.top)
  const screenshots = process.env['DSH_REMOTE_CONNECTION_SCREENSHOTS']
  if (screenshots) {
    await mkdir(screenshots, { recursive: true })
    await target.screenshot({ path: join(screenshots, 'devices-signed-out-mobile.png'), animations: 'disabled' })
    await settings.getByRole('region', { name: '设备管理', exact: true }).screenshot({
      path: join(screenshots, 'devices-signed-out-card-mobile.png'), animations: 'disabled',
    })
  }

  const signedIn = await phone.newPage()
  await openGateway(signedIn, fixture.authenticatedUrl)
  await expect.poll(hasLoginLink, { timeout: 30_000 }).toBe(true)
  expect(await copy.isEnabled()).toBe(true)
})

it('manages a second browser from Remote connection settings on wide and narrow screens', async () => {
  const { owner, ownerSocket, phone, fixture } = await remoteBrowsers(false, ZH_BROWSER_LOCALE)
  const target = await phone.newPage()
  await openGateway(target, fixture.authenticatedUrl)
  const [targetDevice] = await phones(owner)
  if (!targetDevice) throw new Error('Signed-in phone was missing from the device directory')
  const settings = await openRemoteSettings(owner)
  const remoteTab = settings.getByRole('button', { name: '远程连接', exact: true })
  const directory = settings.getByRole('region', { name: '设备管理' })
  const self = directory.getByRole('listitem').first()
  await self.getByText('当前设备', { exact: true }).waitFor()
  expect(await self.getByRole('button').count()).toBe(0)
  const row = directory.getByRole('listitem', { name: 'Pixel 7', exact: true })
  const signOut = row.getByRole('button', { name: /退出登录/ })
  const confirmation = owner.getByRole('dialog', { name: '退出 Pixel 7 的登录？' })
  const confirmSignOut = confirmation.getByRole('button', { name: '退出登录', exact: true })
  const address = settings.getByRole('region', { name: '访问地址', exact: true }).locator('code')
  await row.getByText('在线', { exact: true }).waitFor()
  await expect.poll(() => signOut.isEnabled()).toBe(true)
  const screenshots = process.env['DSH_REMOTE_CONNECTION_SCREENSHOTS']
  if (screenshots) await mkdir(screenshots, { recursive: true })
  for (const [width, colorScheme] of [[1200, 'light'], [390, 'dark']] as const) {
    await owner.setViewportSize({ width, height: 900 })
    await owner.emulateMedia({ colorScheme })
    await remoteTab.scrollIntoViewIfNeeded()
    await signOut.scrollIntoViewIfNeeded()
    await owner.mouse.move(0, 0)
    const geometry = await row.evaluate((element) => {
      const button = element.querySelector('button')!.getBoundingClientRect()
      const time = element.querySelector('time')!.getBoundingClientRect()
      const item = element.getBoundingClientRect()
      return {
        besideRecord: button.left >= time.right,
        width: button.width,
        height: button.height,
        centerOffset: (button.top + button.bottom - item.top - item.bottom) / 2,
      }
    })
    expect(geometry.besideRecord).toBe(true)
    expect(geometry.width).toBeGreaterThanOrEqual(64)
    expect(geometry.height).toBe(28)
    expect(Math.abs(geometry.centerOffset)).toBeLessThanOrEqual(2)
    expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    if (screenshots) await settings.screenshot({
      path: join(screenshots, `devices-${colorScheme}.png`), animations: 'disabled',
      mask: [address], maskColor: '#858991',
    })
    await signOut.hover()
    expect(await signOut.evaluate(element => getComputedStyle(element).backgroundClip)).toBe('padding-box')
    if (screenshots) await directory.screenshot({
      path: join(screenshots, `devices-hover-${colorScheme}.png`), animations: 'disabled',
    })
    await signOut.click()
    const cancel = confirmation.getByRole('button', { name: '取消', exact: true })
    await expect.poll(() => cancel.evaluate(element => element === document.activeElement)).toBe(true)
    if (screenshots) await confirmation.screenshot({
      path: join(screenshots, `devices-confirm-${colorScheme}.png`), animations: 'disabled',
    })
    await cancel.press('Escape')
    await confirmation.waitFor({ state: 'hidden' })
    expect(await signOut.evaluate(element => element === document.activeElement)).toBe(true)
  }

  const phoneSettings = await openRemoteSettings(target)
  const phoneDirectory = phoneSettings.getByRole('region', { name: '设备管理', exact: true })
  const phoneSignOut = phoneDirectory.getByRole('button', { name: /退出登录/ })
  expect(await target.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
  await expect.poll(() => phoneSignOut.isEnabled()).toBe(true)
  await phoneSignOut.scrollIntoViewIfNeeded()
  const phoneButton = await phoneSignOut.boundingBox()
  expect(phoneButton).not.toBeNull()
  expect(phoneButton!.height).toBe(28)
  expect(await target.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(devices['Pixel 7'].viewport.width)
  if (screenshots) await phoneSettings.screenshot({
    path: join(screenshots, 'devices-mobile-touch.png'), animations: 'disabled',
    mask: [phoneSettings.getByRole('region', { name: '访问地址', exact: true }).locator('code')], maskColor: '#858991',
  })
  await target.touchscreen.tap(phoneButton!.x + phoneButton!.width / 2, phoneButton!.y - 7)
  const phoneConfirmation = target.getByRole('dialog').filter({
    has: target.getByRole('button', { name: '退出登录', exact: true }),
  })
  await phoneConfirmation.getByRole('button', { name: '取消', exact: true }).click()
  await phoneConfirmation.waitFor({ state: 'hidden' })

  await target.close()
  await row.getByText('离线', { exact: true }).waitFor()
  expect(await phones(owner)).toMatchObject([{ id: targetDevice.id, gateway: 'disconnected' }])
  await expect.poll(() => signOut.isEnabled()).toBe(true)
  await signOut.press('Enter')
  await confirmSignOut.press('Enter')
  const message = '已退出 Pixel 7 的相关登录'
  const toast = owner.getByRole('alert').filter({ hasText: message })
  await toast.waitFor()
  expect(await row.getByText(message).count()).toBe(0)
  await row.waitFor({ state: 'detached' })
  const heading = directory.getByRole('heading', { name: '设备管理', level: 3 })
  expect(await heading.evaluate(element => element === document.activeElement)).toBe(true)
  expect(await toast.isVisible()).toBe(true)
  if (screenshots) {
    await expect.poll(() => toast.evaluate(element => getComputedStyle(element).opacity)).toBe('1')
    await owner.screenshot({ path: join(screenshots, 'devices-toast-success.png'), mask: [address], maskColor: '#858991' })
  }
  const returning = await phone.newPage()
  expect((await returning.goto(fixture.url))?.status()).toBe(401)
  expect(await phones(owner)).toEqual([])
  expect(ownerSocket.isClosed()).toBe(false)

  await openGateway(owner, fixture.url)
  await openRemoteSettings(owner)
  await self.getByText('当前设备', { exact: true }).waitFor()
  expect(await row.count()).toBe(0)
  expect(await directory.getByRole('listitem').count()).toBe(1)
  await self.scrollIntoViewIfNeeded()
  const compact = await self.evaluate((element) => {
    const item = element.getBoundingClientRect()
    const card = element.closest('ul')!.parentElement!.getBoundingClientRect()
    return { rowHeight: item.height, extraHeight: card.height - item.height }
  })
  expect(compact.rowHeight).toBeLessThanOrEqual(96)
  expect(compact.extraHeight).toBeLessThanOrEqual(2)
  if (screenshots) await settings.screenshot({
    path: join(screenshots, 'devices-only-current-mobile.png'), animations: 'disabled',
    mask: [address], maskColor: '#858991',
  })
  await openGateway(returning, fixture.authenticatedUrl)
  expect(await phones(owner)).toMatchObject([{ id: targetDevice.id, gateway: 'live' }])
  await row.getByText('在线', { exact: true }).waitFor()
  await self.getByText('当前设备', { exact: true }).waitFor()
})
