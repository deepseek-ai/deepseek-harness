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
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { stringifyEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { launchWebScaffold, watchConsole, type WebScaffold } from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const INSTALL_ANCHORS = [
  fileURLToPath(new URL('../../../packages/experimental/client-ui-environment/package.json', import.meta.url)),
  fileURLToPath(new URL('../../../packages/experimental/environment-local/package.json', import.meta.url)),
]

/** Display name of the one registered execution environment. */
const ENVIRONMENT = 'Build machine'

/**
 * The option's rows without SSH discovery, plus one local execution environment, so the menu lists exactly one
 * environment on every Host.
 * @param cwd - working directory of the environment's execution process.
 * @returns the overlay patches.
 */
function environmentRows(cwd: string): PatchOptions[] {
  return [{
    insert: [
      { id: 'environment', name: '@deepseek-ai/dsh-environment' },
      { id: 'environment-local', name: '@deepseek-ai/dsh-environment-local', config: { handle: 'build', displayName: ENVIRONMENT, cwd } },
      { id: 'tool-environment', name: '@deepseek-ai/dsh-tool-environment' },
      { id: 'client-ui-environment', name: '@deepseek-ai/dsh-client-ui-environment' },
    ],
  }]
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
    await writeFile(overlay, stringifyEntryYaml(environmentRows(root)))
    scaffold = await launchWebScaffold({ extraOverlayPath: overlay, extraInstallAnchors: INSTALL_ANCHORS })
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

    // A Workspace with one folder, created without a directory flow, which would open the native chooser.
    const workspace = join(scaffold.workspaceCwd, 'workspace')
    await mkdir(join(workspace, 'alpha'), { recursive: true })
    await scaffold.ctx.workspaceRegistry.create(workspace)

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
    await page.getByRole('menuitem', { name: ENVIRONMENT }).click()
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
})
