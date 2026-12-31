/** Single-Session dual-host (local + remote exec-host) file tree, search, concurrent preview tabs, and `/api/file` E2E verification. */
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, vi } from 'vitest'
import { stringifyEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, type SessionId } from '@deepseek-ai/dsh-session'
import { type Principal } from '@deepseek-ai/dsh-typert-protocol'
import { launchWebScaffold, seedSession, watchConsole, type WebScaffold } from './scaffold.ts'
import { openSyntheticSession } from './synthetic-session.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** Test-only non-owner caller for Gateway resource-access verification. */
    'e2e-dual-host-guest': { readonly kind: 'e2e-dual-host-guest'; readonly id: string }
  }
}

const GUEST: Principal = { kind: 'e2e-dual-host-guest', id: 'outsider' }

const INSTALL_ANCHORS = [
  fileURLToPath(new URL('../../../packages/experimental/client-ui-exec-host/package.json', import.meta.url)),
  fileURLToPath(new URL('../../../packages/experimental/exec-host-local/package.json', import.meta.url)),
]

const SEED_DUAL_ID = 'remote-exec-host-preview-dual-e2e'
const SEED_GUEST_GRANTED_ID = 'remote-exec-host-preview-guest-granted-e2e'
const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16"/></svg>'
/** Distinct valid 1x1 PNG payloads for local vs remote `/api/file` verification. */
const REMOTE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const LOCAL_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

async function syntheticSeed(name: string, prompt: string, reply: string): Promise<string> {
  await using fixture = await openSyntheticSession(name)
  const { session } = fixture
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: prompt }],
    source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('assistant/message', {
    stream: [],
    turn: 1,
    step: 1,
    message: createAssistantMessage({
      content: [{ type: 'text', text: reply }],
      source: { provider: 'fixture', model: 'fixture' },
    }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  return [
    JSON.stringify({
      type: 'session',
      version: SESSION_FORMAT_VERSION,
      id: '{{sessionId}}',
      createdAt: 0,
      cwd: '{{cwd}}',
      isSeeded: false,
      delegationDepth: 0,
    }),
    ...session.snapshotEvents().map(event => JSON.stringify(event)),
    '',
  ].join('\n')
}

describe('web e2e: single-Session dual-host (local + remote exec-host) preview and file tree', () => {
  let world: string | undefined
  let remoteCwd: string
  let dualSessionId: SessionId
  let guestGrantedSessionId: SessionId
  let lookupCalls = 0
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-web-e2e-remote-preview-')))
    world = root
    remoteCwd = join(root, 'remote-build')
    await writeFile(join(root, 'exec-host.overlay.yml'), stringifyEntryYaml([{
      insert: [
        { id: 'exec-host', name: '@deepseek-ai/dsh-exec-host' },
        { id: 'exec-host-local', name: '@deepseek-ai/dsh-exec-host-local', config: { handle: 'build', displayName: 'Build machine', cwd: remoteCwd } },
        { id: 'exec-host-policy', name: '@deepseek-ai/dsh-exec-host-policy' },
        { id: 'client-ui-exec-host', name: '@deepseek-ai/dsh-client-ui-exec-host', config: { workspaces: join(root, 'workspaces') } },
      ],
    }] satisfies PatchOptions[]))
    await mkdir(remoteCwd, { recursive: true })
    await writeFile(join(remoteCwd, 'a.txt'), 'REMOTE BUILD ALPHA CONTENT\n')
    await writeFile(join(remoteCwd, 'remote-only.txt'), 'REMOTE ONLY FILE\n')
    await writeFile(join(remoteCwd, 'pixel.png'), REMOTE_PIXEL_PNG)
    await writeFile(join(remoteCwd, 'doc.md'), '# Remote Doc\n\n![remote pixel](./pixel.png)\n')

    scaffold = await launchWebScaffold({
      extraOverlayPath: join(root, 'exec-host.overlay.yml'),
      extraInstallAnchors: INSTALL_ANCHORS,
      openInAppEnvironment: createLaunchEnvironmentSnapshot([]),
    })
    vi.spyOn(scaffold.ctx.desktopFiles, 'canOpen').mockReturnValue(true)
    vi.spyOn(scaffold.ctx.desktopFiles, 'applications').mockResolvedValue([
      { id: 'test-editor', name: 'Test editor', default: true, icon: null },
    ])
    await writeFile(join(scaffold.workspaceCwd, 'a.txt'), 'LOCAL ALPHA CONTENT\n')
    await writeFile(join(scaffold.workspaceCwd, 'local-only.txt'), 'LOCAL ONLY FILE\n')
    await writeFile(join(scaffold.workspaceCwd, 'pixel.png'), LOCAL_PIXEL_PNG)

    const dualSeed = await syntheticSeed('dual-host-seed', 'Dual host session', 'DUAL_HOST_READY\n\n![chat pixel](./pixel.png?v=1)')
    dualSessionId = await seedSession(scaffold, dualSeed, SEED_DUAL_ID, undefined, { createdAt: Date.now() - 60_000 })
    const guestSeed = await syntheticSeed('guest-granted-seed', 'Guest granted session', 'GUEST_GRANTED')
    guestGrantedSessionId = await seedSession(scaffold, guestSeed, SEED_GUEST_GRANTED_ID, undefined, { createdAt: Date.now() - 120_000 })

    // Grant the test guest access ONLY to `guestGrantedSessionId`, never to `dualSessionId`.
    scaffold.ctx.remoteAccess.registerPolicy('e2e-dual-host-guest', {
      bindings: () => [{
        role: {
          name: 'test:e2e-session-files',
          resource: 'session',
          actions: ['workspaceFiles/read', 'workspaceFiles/list'],
        },
        resource: { kind: 'session', id: guestGrantedSessionId },
      }],
    })

    // Authorize both local and `build` roots under each seeded session through the single Typert lookup.
    scaffold.ctx.typert.lookups.configure('workspaceFileScope', async (sessionId: SessionId) => {
      lookupCalls += 1
      if (sessionId !== dualSessionId && sessionId !== guestGrantedSessionId) return undefined
      return {
        sessionId,
        roots: [
          { host: { kind: 'local' }, rootDir: scaffold.workspaceCwd },
          { host: { kind: 'exec-host', id: 'build' }, rootDir: remoteCwd },
        ],
      }
    })

    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    await page.route('**/open-in-app/apps', route => route.fulfill({ json: { apps: ['finder', 'terminal'] } }))
    await page.route('**/open-in-app/icon/*', route => route.fulfill({ body: ICON, contentType: 'image/svg+xml' }))
    tripwire = watchConsole(page)
  }, 120_000)

  afterAll(async () => {
    vi.restoreAllMocks()
    const failures: unknown[] = []
    await browser?.close().catch((error: unknown) => failures.push(error))
    await scaffold?.close().catch((error: unknown) => failures.push(error))
    if (world !== undefined) await rm(world, { recursive: true, force: true }).catch((error: unknown) => failures.push(error))
    if (failures.length > 0) throw new AggregateError(failures, 'Remote execution-host preview teardown failed')
  })

  it('keeps concurrent local and remote preview tabs, search, images, and /api/file isolated under one sessionId and refuses guests', async () => {
    onTestFailed(async () => {
      console.error('E2E pageErrors:', tripwire.pageErrors)
      console.error('E2E warnings:', tripwire.warnings)
      await saveFailureShot(page, 'web-e2e-remote-exec-host-preview')
    })
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    const group = page.getByRole('treeitem').first()
    await group.waitFor({ timeout: 30_000 })
    if (await group.getAttribute('aria-expanded') !== 'true') await group.click()

    const localPath = join(scaffold.workspaceCwd, 'a.txt')
    const localOnlyPath = join(scaffold.workspaceCwd, 'local-only.txt')
    const localPixelPath = join(scaffold.workspaceCwd, 'pixel.png')
    const remotePath = join(remoteCwd, 'a.txt')
    const remoteOnlyPath = join(remoteCwd, 'remote-only.txt')
    const remoteDocPath = join(remoteCwd, 'doc.md')
    const remotePixelPath = join(remoteCwd, 'pixel.png')

    // The daemon shares the test machine's disk. Give the local provider a different PNG at the same absolute path.
    const localFs = scaffold.ctx.fs
    const resolveLocal = localFs.resolve.bind(localFs)
    let localPixelLookups = 0
    vi.spyOn(localFs, 'resolve').mockImplementation((path, options) => {
      if (normalize(path) !== remotePixelPath) return resolveLocal(path, options)
      localPixelLookups += 1
      return resolveLocal(localPixelPath, options)
    })

    // Open the session while local and open local a.txt in the first preview tab.
    await page.getByRole('treeitem').nth(1).click()
    await page.getByText('DUAL_HOST_READY', { exact: true }).waitFor({ timeout: 15_000 })
    const chatImage = page.locator('img[alt="chat pixel"]')
    await chatImage.waitFor({ timeout: 15_000 })
    const localChatUrl = new URL(await chatImage.evaluate((el: HTMLImageElement) => el.src))
    expect(localChatUrl.searchParams.get('path')).toBe(localPixelPath)
    expect(localChatUrl.searchParams.has('host')).toBe(false)
    await page.locator('[data-sidebar-right-expand]').click()
    const column = page.locator('[data-rightbar-col]')
    await column.locator('[data-sidebar-right-guide-entry="files"]').click()
    await column.locator('[data-files-page]').waitFor({ timeout: 15_000 })
    await expect.poll(() => column.locator('[data-files-navigator]').getAttribute('data-files-root'), { timeout: 15_000 })
      .toBe(scaffold.workspaceCwd)
    await column.locator(`[data-files-entry="file"][data-files-path="${localOnlyPath}"]`).waitFor({ timeout: 15_000 })
    await column.locator('[data-open-target="directory"]').waitFor({ timeout: 15_000 })

    // Local file context menu under dualSessionId shows native reveal/open and downloads local bytes.
    await column.locator(`[data-files-entry="file"][data-files-path="${localPath}"] button`).first().click({ button: 'right' })
    const localMenu = page.getByRole('menu')
    await localMenu.waitFor({ timeout: 15_000 })
    await localMenu.getByRole('menuitem', { name: /Show in Finder|Show in folder/ }).waitFor({ timeout: 15_000 })
    await localMenu.getByRole('menuitem', { name: /Test editor|default application/i }).waitFor({ timeout: 15_000 })
    const localDownloadPromise = page.waitForEvent('download')
    await localMenu.getByRole('menuitem', { name: 'Download', exact: true }).click()
    const localDownload = await localDownloadPromise
    expect(await readFile(await localDownload.path(), 'utf8')).toBe('LOCAL ALPHA CONTENT\n')

    await column.locator(`[data-files-entry="file"][data-files-path="${localPath}"] button`).first().click()
    await expect.poll(() => column.locator('[data-textpreview-path]').textContent(), { timeout: 15_000 }).toBe(localPath)
    await expect.poll(() => column.locator('[data-code-viewer] .cm-line').first().textContent(), { timeout: 15_000 })
      .toBe('LOCAL ALPHA CONTENT')
    await column.locator('[data-open-path-open]').waitFor({ timeout: 15_000 })

    // Move the live session to execution host `build` and open remote a.txt in a second preview tab.
    await column.getByRole('tab', { name: 'Files' }).click()
    await column.locator('[data-files-page]').waitFor({ timeout: 15_000 })
    const live = scaffold.ctx.sessions.get(dualSessionId)
    expect(live).toBeDefined()
    live!.append('workspace-root/change', { cwd: scaffold.workspaceCwd, host: { id: 'build', cwd: remoteCwd } })
    await expect.poll(() => column.locator('[data-files-navigator]').getAttribute('data-files-root'), { timeout: 15_000 })
      .toBe(remoteCwd)
    await column.locator(`[data-files-entry="file"][data-files-path="${remoteOnlyPath}"]`).waitFor({ timeout: 15_000 })
    expect(await column.locator(`[data-files-entry="file"][data-files-path="${localOnlyPath}"]`).count()).toBe(0)
    expect(await column.locator('[data-open-target="directory"]').count()).toBe(0)

    // Remote search runs on `build` and finds remote-only.txt.
    await column.locator('[data-files-search-toggle]').click()
    await column.locator('[data-files-search]').fill('remote-only')
    await column.locator(`[data-files-view="search"] [data-files-entry="file"][data-files-path="${remoteOnlyPath}"]`)
      .waitFor({ timeout: 15_000 })
    await column.locator('[data-files-search-clear]').click()

    // Remote file context menu under the SAME dualSessionId hides native reveal/open and downloads remote bytes.
    await column.locator(`[data-files-entry="file"][data-files-path="${remotePath}"] button`).first().click({ button: 'right' })
    const remoteMenu = page.getByRole('menu')
    await remoteMenu.waitFor({ timeout: 15_000 })
    await remoteMenu.getByRole('menuitem', { name: 'Download', exact: true }).waitFor({ timeout: 15_000 })
    await remoteMenu.getByRole('menuitem', { name: /Copy file path/i }).waitFor({ timeout: 15_000 })
    expect(await remoteMenu.getByRole('menuitem', { name: /Show in Finder|Show in folder/ }).count()).toBe(0)
    expect(await remoteMenu.getByRole('menuitem', { name: /Test editor|default application/i }).count()).toBe(0)
    const remoteDownloadPromise = page.waitForEvent('download')
    await remoteMenu.getByRole('menuitem', { name: 'Download', exact: true }).click()
    const remoteDownload = await remoteDownloadPromise
    expect(await readFile(await remoteDownload.path(), 'utf8')).toBe('REMOTE BUILD ALPHA CONTENT\n')

    // Open remote a.txt in a second preview tab while Tab 1 (local a.txt) remains open under the SAME sessionId.
    await column.locator(`[data-files-entry="file"][data-files-path="${remotePath}"] button`).first().click()
    await expect.poll(() => column.locator('[data-textpreview-path]').textContent(), { timeout: 15_000 }).toBe(remotePath)
    await expect.poll(() => column.locator('[data-code-viewer] .cm-line').first().textContent(), { timeout: 15_000 })
      .toBe('REMOTE BUILD ALPHA CONTENT')
    expect(await column.locator('[data-open-path-open]').count()).toBe(0)
    expect(await column.locator('[data-open-target="file"]').count()).toBe(0)

    // Verify both concurrent `a.txt` preview tabs retain independent host content and native-open controls.
    const alphaTabs = column.getByRole('tab', { name: 'a.txt' })
    await expect.poll(() => alphaTabs.allTextContents(), { timeout: 15_000 }).toEqual(['a.txt', 'a.txt'])
    await alphaTabs.nth(0).click()
    await expect.poll(() => column.locator('[data-textpreview-path]').textContent(), { timeout: 15_000 }).toBe(localPath)
    await expect.poll(() => column.locator('[data-code-viewer] .cm-line').first().textContent(), { timeout: 15_000 })
      .toBe('LOCAL ALPHA CONTENT')
    await column.locator('[data-open-path-open]').waitFor({ timeout: 15_000 })

    await alphaTabs.nth(1).click()
    await expect.poll(() => column.locator('[data-textpreview-path]').textContent(), { timeout: 15_000 }).toBe(remotePath)
    await expect.poll(() => column.locator('[data-code-viewer] .cm-line').first().textContent(), { timeout: 15_000 })
      .toBe('REMOTE BUILD ALPHA CONTENT')
    expect(await column.locator('[data-open-path-open]').count()).toBe(0)

    // Open doc.md on `build` so the Markdown image loads through `/api/file?...&host=build`.
    await column.locator('[data-files-navigator-toggle]').click()
    await column.locator(`[data-files-entry="file"][data-files-path="${remoteDocPath}"] button`).first().click()
    await expect.poll(() => column.locator('[data-textpreview-path]').textContent(), { timeout: 15_000 }).toBe(remoteDocPath)
    for (const img of [chatImage, column.locator('img[alt="remote pixel"]')]) {
      await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0), { timeout: 15_000 })
        .toBe(true)
      const src = new URL(await img.evaluate((el: HTMLImageElement) => el.src))
      expect(src.pathname).toMatch(/\/api\/file$/u)
      expect(normalize(src.searchParams.get('path')!)).toBe(remotePixelPath)
      expect(src.searchParams.get('host')).toBe('build')
      expect(src.searchParams.get('sessionId')).toBe(dualSessionId)
      const response = await page.request.get(src.href)
      expect(response.status()).toBe(200)
      expect(await response.body()).toEqual(REMOTE_PIXEL_PNG)
    }
    expect(localPixelLookups).toBe(0)

    const control = new URL(await chatImage.evaluate((el: HTMLImageElement) => el.src))
    control.searchParams.delete('host')
    expect((await page.request.get(control.href)).status()).toBe(403)
    expect(localPixelLookups).toBe(0)
    control.searchParams.delete('sessionId')
    const local = await page.request.get(control.href)
    expect(local.status()).toBe(200)
    expect(await local.body()).toEqual(LOCAL_PIXEL_PNG)
    expect(localPixelLookups).toBeGreaterThan(0)
    control.searchParams.set('sessionId', dualSessionId)
    control.searchParams.set('host', 'denied')
    expect((await page.request.get(control.href)).status()).toBe(403)
    control.searchParams.set('host', 'build')
    control.searchParams.delete('sessionId')
    expect((await page.request.get(control.href)).status()).toBe(400)

    // Guest granted only on guestGrantedSessionId succeeds there and is refused on dualSessionId before lookup runs.
    const guestPeer = new Peer(scaffold.ctx, { principal: GUEST })
    await expect(scaffold.ctx.typertGateway.invoke({
      namespace: 'workspaceFiles',
      method: 'read',
      args: { workspaceFileScopeId: guestGrantedSessionId, location: { hostId: 'build', path: remotePath }, range: {} },
      peer: guestPeer,
    })).resolves.toMatchObject({ text: 'REMOTE BUILD ALPHA CONTENT' })
    await expect(scaffold.ctx.typertGateway.invoke({
      namespace: 'workspaceFiles',
      method: 'list',
      args: { workspaceFileScopeId: guestGrantedSessionId, location: { hostId: 'build', path: remoteCwd } },
      peer: guestPeer,
    })).resolves.toMatchObject({ path: '' })

    const callsBeforeDeny = lookupCalls
    await expect(scaffold.ctx.typertGateway.invoke({
      namespace: 'workspaceFiles',
      method: 'read',
      args: { workspaceFileScopeId: dualSessionId, location: { hostId: 'build', path: remotePath }, range: {} },
      peer: guestPeer,
    })).rejects.toMatchObject({ code: 'remote-access/denied' })
    await expect(scaffold.ctx.typertGateway.invoke({
      namespace: 'workspaceFiles',
      method: 'list',
      args: { workspaceFileScopeId: dualSessionId, location: { hostId: 'build', path: remoteCwd } },
      peer: guestPeer,
    })).rejects.toMatchObject({ code: 'remote-access/denied' })
    expect(lookupCalls).toBe(callsBeforeDeny)

    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 60_000)
})
