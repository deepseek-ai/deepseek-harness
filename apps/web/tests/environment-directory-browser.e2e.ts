/**
 * The New Session execution-environment option alongside the adaptive directory picker. The scaffold makes the
 * adaptive row resolve browse through a test-only trusted host, so no OS chooser can open on any host. Both picking
 * surfaces are always-registered Factory providers in this architecture; only the browse backend is mounted. The
 * option loads, and choosing an environment opens its own directory browser through the reusable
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
  fileURLToPath(new URL('../../../packages/experimental/client-ui-environment/package.json', import.meta.url)),
  fileURLToPath(new URL('../../../packages/experimental/environment-local/package.json', import.meta.url)),
  fileURLToPath(new URL('../../../packages/experimental/environment-ssh/package.json', import.meta.url)),
]

const ENVIRONMENT = 'Build machine'
const SSH_ENVIRONMENT = 'SSH build machine'
const FAILURE_EXPECTED = fileURLToPath(new URL('./expected/environment-directory-browser/missing-node.expected.md', import.meta.url))
const FAKE_OPENSSH = fileURLToPath(new URL('../../../packages/experimental/environment-ssh/tests/fixtures/fake-openssh.ts', import.meta.url))

/**
 * The option's rows with a local execution environment and a simulated SSH destination missing its Node.js binary.
 * @param cwd - working directory of the environment's execution process.
 * @returns the overlay patches.
 */
async function environmentRows(cwd: string): Promise<PatchOptions[]> {
  const rows: PatchOptions[] = [{
    insert: [
      { id: 'environment', name: '@deepseek-ai/dsh-environment' },
      { id: 'environment-local', name: '@deepseek-ai/dsh-environment-local', config: { handle: 'build', displayName: ENVIRONMENT, cwd } },
      { id: 'tool-environment', name: '@deepseek-ai/dsh-tool-environment' },
      { id: 'client-ui-environment', name: '@deepseek-ai/dsh-client-ui-environment' },
    ],
  }]
  if (process.platform === 'win32') return rows
  const knownHostsFile = join(cwd, 'known_hosts')
  const state = join(cwd, 'fake-ssh.json')
  const keyBase64 = Buffer.alloc(32, 1).toString('base64')
  await writeFile(knownHostsFile, `build.example ssh-ed25519 ${keyBase64}\n`)
  await writeFile(state, JSON.stringify({ hostname: 'build.example', port: '22', userKnownHosts: knownHostsFile, keyType: 'ssh-ed25519', keyBase64 }))
  rows.push({
    insert: [
      { id: 'environment-ssh', name: '@deepseek-ai/dsh-environment-ssh', config: {
        host: 'build.example', displayName: SSH_ENVIRONMENT, knownHostsFile,
        node: join(cwd, 'missing-node'),
        ssh: [process.execPath, FAKE_OPENSSH, 'ssh', state],
        sshKeygen: [process.execPath, FAKE_OPENSSH, 'keygen', state],
      } },
    ],
  })
  return rows
}

describe('web e2e: environment option alongside the adaptive directory picker', () => {
  let world: string | undefined
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page

  beforeAll(async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-web-e2e-environment-')))
    world = root
    const overlay = join(root, 'environment.overlay.yml')
    await writeFile(overlay, stringifyEntryYaml(await environmentRows(root)))
    scaffold = await launchWebScaffold({ extraOverlayPath: overlay, extraInstallAnchors: INSTALL_ANCHORS })
    const workspace = join(scaffold.workspaceCwd, 'workspace')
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

  it('opens the environment directory browser while the adaptive row serves browse', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-environment-directory-browser'))
    const mounted = [...scaffold.ctx.loader.entries()].filter(entry => entry.fiber !== undefined).map(entry => entry.options.name)
    expect(mounted).toEqual(expect.arrayContaining([
      '@deepseek-ai/dsh-host-directory-picker-auto',
      '@deepseek-ai/dsh-host-directory-picker-browse',
      '@deepseek-ai/dsh-client-ui-directory-picker-browse',
      '@deepseek-ai/dsh-client-ui-directory-picker-native',
      '@deepseek-ai/dsh-client-ui-environment',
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
    const option = page.locator('[data-environment] button')
    // A boot failure ends the race first; the pending wait then rejects after teardown, which this test has already failed.
    await Promise.race([option.waitFor({ timeout: 30_000 }).catch(() => {}), bootFailed])
    expect(bootFailures).toEqual([])
    expect(await option.textContent()).toContain('Local machine')

    // Choosing the environment opens the directory browser on the Session's directory, listed by that environment.
    await option.click()
    await page.getByRole('menuitem', { name: ENVIRONMENT, exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Select Workspace Directory' })
    await dialog.waitFor({ timeout: 15_000 })
    await dialog.getByRole('button', { name: 'alpha' }).waitFor({ timeout: 15_000 })
    // The option creates no folders, so the dialog offers no New folder action.
    expect(await dialog.getByRole('button', { name: 'New folder' }).count()).toBe(0)
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    expect(await option.textContent()).toContain('Local machine')

    expect(bootFailures).toEqual([])
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 60_000)

  // The fake OpenSSH runs the remote command in /bin/sh.
  it.skipIf(process.platform === 'win32')('shows Chinese recovery instructions when Node.js is missing from the SSH destination', async () => {
    const chinesePage = await browser.newPage({ locale: 'zh-CN' })
    onTestFinished(() => chinesePage.close())
    onTestFailed(() => saveFailureShot(chinesePage, 'web-e2e-environment-missing-node'))
    const tripwire = watchConsole(chinesePage)
    await chinesePage.goto(scaffold.authenticatedUrl)
    const option = chinesePage.locator('[data-environment] button')
    await option.click({ timeout: 30_000 })
    await chinesePage.getByRole('menuitem', { name: SSH_ENVIRONMENT, exact: true }).click()
    const dialog = chinesePage.getByRole('dialog', { name: '选择工作区目录' })
    const notice = dialog.getByRole('alert')
    await notice.getByText(/未找到 Node\.js/u).waitFor({ timeout: 15_000 })
    await compareOrRefreshGolden(FAILURE_EXPECTED, await notice.ariaSnapshot(), webSnapshotMode())
    expect(await dialog.textContent()).not.toContain('missing-node')
    expect(await dialog.getByRole('button', { name: '打开', exact: true }).isDisabled()).toBe(true)
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    expect(await option.textContent()).toContain('本机')
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })
})
