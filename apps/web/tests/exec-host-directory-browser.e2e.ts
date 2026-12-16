/**
 * The New Session execution-host option alongside the adaptive directory picker. The scaffold makes the
 * adaptive row resolve browse through a test-only trusted host, so no OS chooser can open on any host. Both picking
 * surfaces are always-registered Factory providers in this architecture; only the browse backend is mounted. The
 * option loads, and choosing an execution host opens its own directory browser through the reusable
 * directory.browser.dialog Factory. The scenario never starts a Workspace directory flow.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { stringifyEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const INSTALL_ANCHORS = [
  fileURLToPath(new URL('../../../packages/experimental/client-ui-exec-host/package.json', import.meta.url)),
  fileURLToPath(new URL('../../../packages/experimental/exec-host-local/package.json', import.meta.url)),
  fileURLToPath(new URL('../../../packages/experimental/exec-host-ssh/package.json', import.meta.url)),
]

const EXEC_HOST = 'Build machine'
const SSH_EXEC_HOST = 'SSH build machine'
const MANAGED_SSH_EXEC_HOST = 'SSH managed runtime'
const FAILURE_EXPECTED = fileURLToPath(new URL('./expected/exec-host-directory-browser/missing-node.expected.md', import.meta.url))
const RUNTIME_FAILURE_EXPECTED = fileURLToPath(new URL('./expected/exec-host-directory-browser/runtime-install.expected.md', import.meta.url))
const FAKE_OPENSSH = fileURLToPath(new URL('../../../packages/experimental/exec-host-ssh/tests/fixtures/fake-openssh.ts', import.meta.url))

/**
 * The option's rows with a local execution host and a simulated SSH destination missing its Node.js binary.
 * @param cwd - working directory of the execution host's daemon process.
 * @returns the overlay patches.
 */
async function execHostRows(cwd: string): Promise<PatchOptions[]> {
  const rows: PatchOptions[] = [{
    insert: [
      { id: 'exec-host', name: '@deepseek-ai/dsh-exec-host' },
      { id: 'exec-host-local', name: '@deepseek-ai/dsh-exec-host-local', config: { handle: 'build', displayName: EXEC_HOST, cwd } },
      { id: 'exec-host-policy', name: '@deepseek-ai/dsh-exec-host-policy' },
      { id: 'client-ui-exec-host', name: '@deepseek-ai/dsh-client-ui-exec-host' },
    ],
  }]
  if (process.platform === 'win32') return rows
  const knownHostsFile = join(cwd, 'known_hosts')
  const state = join(cwd, 'fake-ssh.json')
  const keyBase64 = Buffer.alloc(32, 1).toString('base64')
  await writeFile(knownHostsFile, `build.example ssh-ed25519 ${keyBase64}\n`)
  await writeFile(state, JSON.stringify({ hostname: 'build.example', port: '22', userKnownHosts: knownHostsFile, keyType: 'ssh-ed25519', keyBase64, home: cwd }))
  const ssh = {
    host: 'build.example', knownHostsFile,
    ssh: [process.execPath, FAKE_OPENSSH, 'ssh', state], sshKeygen: [process.execPath, FAKE_OPENSSH, 'keygen', state],
  }
  rows.push({
    insert: [
      { id: 'exec-host-ssh', name: '@deepseek-ai/dsh-exec-host-ssh', config: {
        ...ssh, displayName: SSH_EXEC_HOST, node: join(cwd, 'missing-node'),
      } },
      { id: 'exec-host-ssh-managed', name: '@deepseek-ai/dsh-exec-host-ssh', config: {
        ...ssh, handle: 'ssh-managed', displayName: MANAGED_SSH_EXEC_HOST, bootstrap: { node: { version: '1.0.0' } },
      } },
    ],
  })
  return rows
}

describe('web e2e: exec-host option alongside the adaptive directory picker', () => {
  let world: string | undefined
  let workspace: string
  let stagedHome: string
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page

  beforeAll(async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-web-e2e-exec-host-')))
    world = root
    stagedHome = join(root, 'home')
    await mkdir(join(stagedHome, 'home-project'), { recursive: true })
    const overlay = join(root, 'exec-host.overlay.yml')
    await writeFile(overlay, stringifyEntryYaml(await execHostRows(root)))
    scaffold = await launchWebScaffold({ extraOverlayPath: overlay, extraInstallAnchors: INSTALL_ANCHORS })
    workspace = join(scaffold.workspaceCwd, 'workspace')
    await mkdir(join(workspace, 'alpha'), { recursive: true })
    await scaffold.ctx.workspaceRegistry.create(workspace)
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
    if (world !== undefined) await rm(world, { recursive: true, force: true })
  })

  it('opens the execution-host directory browser while the adaptive row serves browse', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-exec-host-directory-browser'))
    const mounted = [...scaffold.ctx.loader.entries()].filter(entry => entry.fiber !== undefined).map(entry => entry.options.name)
    expect(mounted).toEqual(expect.arrayContaining([
      '@deepseek-ai/dsh-host-directory-picker-auto',
      '@deepseek-ai/dsh-host-directory-picker-browse',
      '@deepseek-ai/dsh-client-ui-directory-picker-browse',
      '@deepseek-ai/dsh-client-ui-directory-picker-native',
      '@deepseek-ai/dsh-client-ui-exec-host',
    ]))
    expect(mounted).not.toContain('@deepseek-ai/dsh-host-directory-picker-native')

    const tripwire = watchConsole(page)
    // The browser's boot audit reports an entry that did not activate, such as a bundle whose import missed the module
    // table, as a console message; the option never renders then, so the first such report ends the wait below.
    const bootFailures: string[] = []
    let reportBootFailure = (): void => {}
    const bootFailed = new Promise<void>((resolve) => { reportBootFailure = resolve })
    page.on('console', (message) => {
      if (!/did not activate|client-modules/u.test(message.text())) return
      bootFailures.push(message.text())
      reportBootFailure()
    })
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })

    // The option renders in the New Session row, still on the local machine.
    const option = page.locator('[data-exec-host] button')
    // A boot failure ends the race first; the pending wait then rejects after teardown, which this test has already failed.
    await Promise.race([option.waitFor({ timeout: 30_000 }).catch(() => {}), bootFailed])
    expect(bootFailures).toEqual([])
    expect(await option.textContent()).toContain('Local machine')

    // Choosing the execution host opens the directory browser on that host's home directory.
    // Stage HOME/USERPROFILE so the spawned local daemon reports a deterministic home instead of the ambient user's.
    const realHome = process.env.HOME
    const realUserProfile = process.env.USERPROFILE
    process.env.HOME = stagedHome
    process.env.USERPROFILE = stagedHome
    try {
      await option.click()
      await page.getByRole('menuitem', { name: EXEC_HOST, exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'Select Workspace Directory' })
      await dialog.waitFor({ timeout: 15_000 })
      await dialog.getByRole('button', { name: 'Home', exact: true }).waitFor({ timeout: 15_000 })
      await dialog.getByRole('button', { name: 'home-project' }).waitFor({ timeout: 15_000 })
      // Navigating to a directory on the execution host lists its subdirectories.
      await dialog.getByRole('button', { name: 'Edit path' }).click()
      const pathInput = dialog.getByRole('textbox', { name: 'Edit path' })
      await pathInput.fill(workspace)
      await pathInput.press('Enter')
      await dialog.getByRole('button', { name: 'alpha' }).waitFor({ timeout: 15_000 })
      // The option creates no folders, so the dialog offers no New folder action.
      expect(await dialog.getByRole('button', { name: 'New folder' }).count()).toBe(0)
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      await dialog.waitFor({ state: 'detached' })
    } finally {
      if (realHome === undefined) delete process.env.HOME
      else process.env.HOME = realHome
      if (realUserProfile === undefined) delete process.env.USERPROFILE
      else process.env.USERPROFILE = realUserProfile
    }
    expect(await option.textContent()).toContain('Local machine')

    expect(bootFailures).toEqual([])
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 60_000)

  // The fake OpenSSH runs the remote command in /bin/sh.
  it.skipIf(process.platform === 'win32')('shows Chinese recovery instructions when Node.js is missing from the SSH destination', async () => {
    const chinesePage = await browser.newPage({ locale: 'zh-CN' })
    onTestFinished(() => chinesePage.close())
    onTestFailed(() => saveFailureShot(chinesePage, 'web-e2e-exec-host-missing-node'))
    const tripwire = watchConsole(chinesePage)
    await chinesePage.goto(scaffold.authenticatedUrl)
    const option = chinesePage.locator('[data-exec-host] button')
    await option.click({ timeout: 30_000 })
    await chinesePage.getByRole('menuitem', { name: SSH_EXEC_HOST, exact: true }).click()
    const dialog = chinesePage.getByRole('dialog', { name: `无法连接到 ${SSH_EXEC_HOST}` })
    const notice = dialog.getByRole('alert')
    await notice.getByText(/未找到 Node\.js/u).waitFor({ timeout: 15_000 })
    await compareOrRefreshGolden(FAILURE_EXPECTED, await notice.ariaSnapshot(), webSnapshotMode())
    // The failure replaces the stage and its bar; the diagnostic log stays, in the shared code card.
    expect(await dialog.getByRole('progressbar').count()).toBe(0)
    expect(await dialog.textContent()).toContain('连接日志')
    expect(await dialog.locator('pre').textContent()).toContain('missing-node')
    expect(await dialog.getByRole('button', { name: '复制', exact: true }).isVisible()).toBe(true)
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    expect(await option.textContent()).toContain('本机')
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('explains how to recover when managed Node installation fails', async () => {
    const runtimePage = await newEnglishPage(browser)
    onTestFinished(() => runtimePage.close())
    onTestFailed(() => saveFailureShot(runtimePage, 'web-e2e-host-runtime-install'))
    await runtimePage.goto(scaffold.authenticatedUrl)
    const option = runtimePage.locator('[data-exec-host] button')
    await option.click({ timeout: 30_000 })
    await runtimePage.getByRole('menuitem', { name: MANAGED_SSH_EXEC_HOST, exact: true }).click()
    const dialog = runtimePage.getByRole('dialog', { name: `Couldn’t connect to ${MANAGED_SSH_EXEC_HOST}` })
    const notice = dialog.getByRole('alert').filter({ hasText: 'bootstrap.node.sources' })
    await notice.waitFor({ timeout: 15_000 })
    await compareOrRefreshGolden(RUNTIME_FAILURE_EXPECTED, await notice.ariaSnapshot(), webSnapshotMode())
    expect(await dialog.locator('pre').textContent()).toContain('error: ')
    expect(await dialog.getByRole('button', { name: 'Retry', exact: true }).isVisible()).toBe(true)
    expect(await dialog.getByRole('button', { name: 'Open', exact: true }).count()).toBe(0)
  })
})
