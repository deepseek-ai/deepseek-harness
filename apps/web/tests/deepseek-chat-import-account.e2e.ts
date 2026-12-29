/**
 * Real-composition acceptance for the account import. The scaffold boots the
 * shipped Web Loader tree, so the real account provider requests the export
 * from a loopback Platform and Harness double, the real import route downloads
 * and imports it, and the real dialog in a real Chromium shows the account and
 * the result. A second scenario signs in from the dialog and stays in it. No
 * model request is made.
 */
import { createServer } from 'node:http'
import type { IncomingHttpHeaders } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import { chromium, type Browser } from 'playwright'
import { expect, it, onTestFailed } from 'vitest'
import type { SessionListValue } from '@deepseek-ai/dsh-api-session-controller/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { launchWebScaffold, watchConsole, type WebScaffold } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, openSettings, saveFailureShot } from './support.ts'

const OVERLAY_TEMPLATE = fileURLToPath(new URL('./fixtures/deepseek-chat-import-account/cordis.patch.yml', import.meta.url))
const TOKEN = 'dsh_account_import_test'
/** Authorization code the double hands to the Host callback. */
const CODE = 'account-import-code'
const ROUTE_TITLE = 'Bus to the city museum'
const PACKING_TITLE = 'Day trip packing list'
/** When the double's export task finished, in Unix seconds: 2026-11-28 13:25:06 UTC. */
const EXPORTED_AT = 1_795_872_306

const BASE = Date.UTC(2026, 10, 11, 2, 0, 0)
const at = (seconds: number): string => new Date(BASE + seconds * 1000).toISOString()

function chat(id: string, title: string, question: string, answer: string, start: number) {
  return {
    id, title, current_message_id: 2, inserted_at: at(start),
    messages: [
      { id: 1, parent_id: null, role: 'USER', status: 'FINISHED', inserted_at: at(start + 10), fragments: [{ type: 'REQUEST', content: question }] },
      { id: 2, parent_id: 1, role: 'ASSISTANT', status: 'FINISHED', inserted_at: at(start + 12), fragments: [{ type: 'RESPONSE', content: answer }] },
    ],
  }
}

const CHATS = [
  chat('museum-route', ROUTE_TITLE, 'Which bus goes from Central Station to the City Museum?', 'Take bus 12 from Central Station.', 0),
  chat('packing-list', PACKING_TITLE, 'List three things to pack for a day trip.', 'Water, a snack, and a phone charger.', -86_400),
]

/** The export ZIP the server would write for the account, with its account details beside the conversations. */
function exportArchive(): Uint8Array<ArrayBuffer> {
  return new Uint8Array(zipSync({
    'manifest.json': strToU8(JSON.stringify({ export_format_version: 3 })),
    'user.json': strToU8(JSON.stringify({ email: 'person@example.invalid' })),
    'chat_session_index.json': strToU8(JSON.stringify(CHATS.map(file => ({
      id: file.id, title: file.title, pinned: false, inserted_at: file.inserted_at,
      updated_at: file.messages[1]?.inserted_at, message_count: file.messages.length,
    })))),
    ...Object.fromEntries(CHATS.map(file => [`chat_sessions/${file.id}.json`, strToU8(JSON.stringify(file))])),
  }))
}

/**
 * Loopback double of the Platform account API, the Harness export API, and the
 * storage host behind the signed export link. The server refuses a new export
 * because it has a recent one, reports that task as running once, then as
 * finished. A sign-in is approved at once: the authorization page returns the
 * browser to the Host callback, and the code exchange answers the token.
 */
async function mockAccountServer() {
  const requests: Array<{ path: string; headers: IncomingHttpHeaders }> = []
  let taskReads = 0
  let origin = ''
  let signIn: { state: string; redirectUri: string } | undefined
  const archive = exportArchive()
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    requests.push({ path: url.pathname, headers: req.headers })
    const reply = (bizCode: number, bizData: unknown): void => {
      res.writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ code: 0, msg: '', data: { biz_code: bizCode, biz_msg: '', biz_data: bizData } }))
    }
    if (url.pathname === '/files/export.zip') {
      res.writeHead(200, { 'content-type': 'application/zip', 'content-length': String(archive.byteLength) }).end(archive)
      return
    }
    if (url.pathname === '/dsh/authorize') {
      const callback = new URL(signIn?.redirectUri ?? '/')
      callback.searchParams.set('code', CODE)
      callback.searchParams.set('state', signIn?.state ?? '')
      res.writeHead(302, { location: callback.href }).end()
      return
    }
    if (url.pathname === '/dsh/authorized') {
      res.writeHead(200, { 'content-type': 'text/html' }).end('<title>Authorized</title>')
      return
    }
    if (req.method === 'POST' && url.pathname.startsWith('/auth-api/v0/dsh/')) {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', (chunk: string) => { body += chunk })
      req.on('end', () => {
        const payload = JSON.parse(body) as Record<string, unknown>
        if (url.pathname === '/auth-api/v0/dsh/auth_init') {
          signIn = { state: String(payload.state), redirectUri: String(payload.redirect_uri) }
          reply(0, { authorize_url: `${origin}/dsh/authorize?authorize_id=web`, authorize_id: 'web', expires_in: 300 })
          return
        }
        if (url.pathname === '/auth-api/v0/dsh/auth_exchange' && payload.code === CODE) {
          reply(0, { token: TOKEN, authorized_url: `${origin}/dsh/authorized` })
          return
        }
        res.writeHead(404).end()
      })
      return
    }
    if (req.headers['x-dsh-auth-token'] !== TOKEN) { res.writeHead(401).end(); return }
    switch (url.pathname) {
      case '/auth-api/v0/users/current':
        reply(0, { id: 'import-user', email: 'a***@example.invalid', id_profile: { name: 'Ada', picture: null } })
        return
      case '/api/v0/users/get_user_summary':
        reply(0, { normal_wallets: [{ currency: 'CNY', balance: '1.00' }], bonus_wallets: [] })
        return
      case '/api/v0/users/notifications/list':
        reply(0, { next_poll_after: 300, notifications: [] })
        return
      case '/api/v0/chat_history/export':
        reply(2, null)
        return
      case '/api/v0/chat_history/download':
        taskReads++
        reply(0, taskReads === 1
          ? { status: 'PENDING', history_download_url: null, exported_at: null, expires_at: null }
          : { status: 'FINISHED', history_download_url: `${origin}/files/export.zip?Signature=test`, exported_at: EXPORTED_AT, expires_at: EXPORTED_AT + 604_800 })
        return
      default:
        res.writeHead(404).end()
    }
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('account import: missing mock listener')
  origin = `http://127.0.0.1:${address.port}`
  return {
    origin, requests,
    close: () => new Promise<void>((resolve) => { server.close(() => { resolve() }); server.closeAllConnections() }),
  }
}

it('refreshes the Session list after account import and shows both titles after reload', async () => {
  const account = await mockAccountServer()
  const root = await mkdtemp(join(tmpdir(), 'dsh-account-import-'))
  let scaffold: WebScaffold | undefined
  let browser: Browser | undefined
  try {
    const home = join(root, 'home')
    await mkdir(home, { recursive: true })
    // A stored grant bound to the double's origin starts the account signed in without the browser sign-in flow.
    await writeFile(join(home, '.credentials.yaml'),
      `version: 1\nrefs: {}\nrecords:\n  deepseek-account-platform/default:\n    kind: grant\n    payload:\n      version: 1\n      token: ${TOKEN}\n      issuer: ${account.origin}\n`,
      { mode: 0o600 })
    const overlay = join(root, 'account-import.overlay.yml')
    await writeFile(overlay, (await readFile(OVERLAY_TEMPLATE, 'utf8')).replaceAll('{{origin}}', account.origin))
    scaffold = await launchWebScaffold({ harnessHome: home, extraOverlayPath: overlay, agentPresets: { default: 'ptc' } })

    browser = await chromium.launch()
    const page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    onTestFailed(() => saveFailureShot(page, 'web-e2e-deepseek-chat-import-account'))
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    // The dialog preselects the Workspace of the Session in view, so the scenario starts in one.
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
    const rows = page.getByRole('treeitem')
    await rows.filter({ has: page.getByText('New Session', { exact: true }) }).waitFor({ timeout: 15_000 })
    const picker = page.getByRole('button', { name: 'Agent Mode', exact: true })
    const profileSettings = scaffold.ctx.settings
    const preferences = () => profileSettings.describe().find(row => row.ns === 'ui-agent-preset')?.value
    expect(preferences()).not.toHaveProperty('chatEnabled')
    expect(await picker.count()).toBe(0)
    await openSettings(page, 'en')
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('button', { name: 'General', exact: true }).click()
    await settings.getByText('Import DeepSeek chats', { exact: true }).waitFor({ timeout: 15_000 })
    await settings.getByRole('button', { name: 'Import', exact: true }).click()

    const dialog = page.getByRole('dialog', { name: 'Import DeepSeek chats', exact: true })
    // The Host has the account service and the page has the account UI, so the dialog offers the account and,
    // with a stored sign-in, opens on it.
    await expect.poll(() => dialog.getByRole('tab', { selected: true }).textContent(), { timeout: 15_000 }).toBe('From account')
    // The card names the account from the Platform profile, which the page reads through the account Remote.
    await dialog.getByText('Ada', { exact: true }).waitFor({ timeout: 15_000 })
    await dialog.getByText('a***@example.invalid', { exact: true }).waitFor()

    const [refresh] = await Promise.all([
      page.waitForResponse('**/api/session/list', { timeout: 60_000 }),
      dialog.getByRole('button', { name: 'Import', exact: true }).click(),
      dialog.getByRole('button', { name: 'Done', exact: true }).waitFor({ timeout: 60_000 }),
    ])
    const summary = await dialog.getByRole('status').textContent()
    // The server refused a new export, so the summary names when the downloaded one was written.
    expect(summary).toMatch(/^Imported 2 sessions into workspace\.This export was created on .*2026.*\. Later chats are not included\.$/u)
    await dialog.getByRole('button', { name: 'Done', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    await page.keyboard.press('Escape')
    await settings.waitFor({ state: 'detached', timeout: 10_000 })
    expect(await picker.count()).toBe(0)

    const stored = await scaffold.ctx.sessionPersistence.list()
    const imported = stored.filter(snapshot => snapshot.header.createdAt < Date.UTC(2026, 10, 12))
    expect(imported).toHaveLength(2)
    // A late api-session/removed event can hide a stored Session even when the import refresh returned both IDs.
    const { result } = await refresh.json() as { result: RemoteResult<SessionListValue> }
    if (!result.ok) throw new Error(`session/list failed: ${result.error.message}`)
    const listedIds = result.value.items.map(item => item.sessionId)
    for (const { header } of imported) expect(listedIds).toContain(header.id)
    // TODO(import-title-race): a list read made before the projection cache has stored an imported Session's
    // checkpoint returns its row without the title, and the page keeps that row until it reads the list again
    // (Issue 10215). The titles are asserted on a list read made after both checkpoints are stored.
    const projections = scaffold.ctx.sessionProjections
    await expect.poll(
      () => imported.map(snapshot => projections.getProjectionsFromCache(snapshot.header, ['title'])?.values.title).toSorted(),
      { timeout: 20_000 },
    ).toEqual([ROUTE_TITLE, PACKING_TITLE].toSorted())
    await page.reload({ waitUntil: 'load' })
    for (const title of [ROUTE_TITLE, PACKING_TITLE]) {
      await rows.filter({ has: page.getByText(title, { exact: true }) }).waitFor({ timeout: 20_000 })
    }
    for (const snapshot of imported) {
      const handle = await scaffold.ctx.sessionPersistence.open(snapshot.header.id, 'read')
      try {
        // Account details in the export are not part of any Session.
        expect(JSON.stringify((await handle.read()).events)).not.toContain('person@example.invalid')
      } finally {
        await handle.close()
      }
    }

    expect(preferences()).not.toHaveProperty('chatEnabled')
    await rows.filter({ has: page.getByText(ROUTE_TITLE, { exact: true }) }).click()
    await page.getByRole('button', { name: 'Session mode: Agent Mode', exact: true }).click({ timeout: 15_000 })
    await page.getByRole('menuitem', { name: /^Chat mode/ }).waitFor()
    await page.keyboard.press('Escape')
    expect(preferences()).toMatchObject({ chatEnabled: true })
    expect(scaffold.ctx.agentPresets.defaultId).toBe('ptc')

    const exportRequests = account.requests.filter(request => request.path.startsWith('/api/v0/chat_history/'))
    expect(exportRequests.map(request => request.path)).toEqual([
      '/api/v0/chat_history/export', '/api/v0/chat_history/download', '/api/v0/chat_history/download',
    ])
    for (const request of exportRequests) {
      // The page's identity reaches the Harness API as the account service's client headers. The platform header
      // follows the operating system the scaffold runs on, so only its presence is asserted.
      expect([request.headers['x-dsh-auth-token'], request.headers['x-client-locale']]).toEqual([TOKEN, 'en_US'])
      expect(request.headers['x-client-platform']).toBeTypeOf('string')
    }
    const download = account.requests.filter(request => request.path === '/files/export.zip')
    expect(download).toHaveLength(1)
    // The signed link is fetched without the account token or the client identity.
    expect(Object.keys(download[0]?.headers ?? {}).filter(name => name.startsWith('x-') || name === 'cookie')).toEqual([])
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  } finally {
    try {
      await browser?.close()
    } finally {
      await scaffold?.close()
      await account.close()
      await rm(root, { recursive: true, force: true })
    }
  }
}, 240_000)

it('stays in the import dialog while the account signs in from it', async () => {
  const account = await mockAccountServer()
  const root = await mkdtemp(join(tmpdir(), 'dsh-account-import-sign-in-'))
  let scaffold: WebScaffold | undefined
  let browser: Browser | undefined
  try {
    const home = join(root, 'home')
    await mkdir(home, { recursive: true })
    const overlay = join(root, 'account-import.overlay.yml')
    await writeFile(overlay, (await readFile(OVERLAY_TEMPLATE, 'utf8')).replaceAll('{{origin}}', account.origin))
    // No stored grant: the account starts signed out.
    scaffold = await launchWebScaffold({ harnessHome: home, extraOverlayPath: overlay })

    browser = await chromium.launch()
    const page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    onTestFailed(() => saveFailureShot(page, 'web-e2e-deepseek-chat-import-sign-in'))
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
    // Signed out, Settings has no Account section, so it opens on General; no section is chosen by hand.
    await openSettings(page, 'en')
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByText('Import DeepSeek chats', { exact: true }).waitFor({ timeout: 15_000 })
    expect(await settings.getByRole('button', { name: 'Account', exact: true }).count()).toBe(0)
    await settings.getByRole('button', { name: 'Import', exact: true }).click()

    const dialog = page.getByRole('dialog', { name: 'Import DeepSeek chats', exact: true })
    await expect.poll(() => dialog.getByRole('tab', { selected: true }).textContent(), { timeout: 15_000 }).toBe('From account')
    expect(await dialog.getByRole('button', { name: 'Import', exact: true }).isDisabled()).toBe(true)
    // The double approves in the tab the page opens; the Account section then joins Settings ahead of General.
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).click()
    await settings.getByRole('button', { name: 'Account', exact: true }).waitFor({ timeout: 30_000 })

    // Settings stays on General, so the dialog is still open and now names the account it can import.
    await dialog.getByText('Ada', { exact: true }).waitFor({ timeout: 15_000 })
    expect(await settings.getByRole('button', { name: 'General', exact: true }).getAttribute('aria-current')).toBe('true')
    expect(await settings.getByRole('button', { name: 'Account', exact: true }).getAttribute('aria-current')).toBeNull()
    await expect.poll(() => dialog.getByRole('button', { name: 'Import', exact: true }).isEnabled(), { timeout: 15_000 }).toBe(true)
    expect(tripwire.pageErrors).toEqual([])
  } finally {
    try {
      await browser?.close()
    } finally {
      await scaffold?.close()
      await account.close()
      await rm(root, { recursive: true, force: true })
    }
  }
}, 240_000)
