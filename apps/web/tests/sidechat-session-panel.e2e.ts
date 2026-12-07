/** Side conversations in the Session panel: `/side` lists the child there, and a closed tab reopens from it after reload. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import {
  acknowledgeReloadConnectionLoss, assertFixtureInventory, captureStableAria, compareOrRefreshGolden,
  launchWebScaffold, seedSession, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { newEnglishPage, saveFailureShot, showSessionPanel } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('../../../snapshots/web/sidechat-session-panel', import.meta.url))
const SEED = fileURLToPath(new URL('../../../snapshots/web/seeded-history/session.v3.jsonl', import.meta.url))
const SIDECHAT = fileURLToPath(new URL('../../../packages/experimental/client-ui-sidechat', import.meta.url))
const MODE = webSnapshotMode()
const TITLE = 'Release checklist'
const SIDE_TITLE = `${TITLE} (1)`

describe('web e2e: side conversations in the Session panel', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    // No replay fixture: a bare `/side` forks without a model call, so a stray stream fails loud.
    scaffold = await launchWebScaffold({ profile: { packages: [{ dir: SIDECHAT, enabled: true }] } })
    const workspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd)
    const id = await seedSession(scaffold, await readFile(SEED, 'utf8'), 'sidechat-session-panel')
    await workspace.attachSession(id)
    await scaffold.ctx.sessionController.rename({ sessionId: id, title: TITLE })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    await page.setViewportSize({ width: 1600, height: 900 })
    tripwire = watchConsole(page)
    await page.addInitScript((sessionId) => {
      localStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId }))
    }, id)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  })

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('lists the side conversations and reopens a closed tab after reload', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-sidechat-session-panel'))
    const section = page.locator('[data-sidechat-section]')
    const row = section.getByRole('button', { name: `${SIDE_TITLE}, not running, open in the right sidebar`, exact: true })
    const sideTab = page.getByRole('tab', { name: SIDE_TITLE })

    // The main composer excludes sidebar chats, which have their own composer once a side tab is open.
    const input = page.locator('[data-composer-input]:not([data-sidebar-chat] [data-composer-input])')
    await input.waitFor()
    await showSessionPanel(page)
    expect(await section.count()).toBe(0)
    await input.fill('/side ')
    await input.press('Enter')
    await sideTab.waitFor()
    await input.fill('/side ')
    await input.press('Enter')
    const sideTabs = page.getByRole('tab', { name: `${TITLE} (` })
    await expect.poll(() => sideTabs.count()).toBe(2)
    // The expanded right sidebar leaves the docked panel no room; collapsing it docks the panel again.
    await page.getByRole('button', { name: 'Collapse right sidebar', exact: true }).click()
    await showSessionPanel(page)
    await expect.poll(() => section.locator('[data-session-panel-row]').count()).toBe(2)
    await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'panel.expected.md'),
      await captureStableAria(page, '[data-sidechat-section]', scaffold.workspaceCwd), MODE)
    // Side conversations stay out of the left sidebar.
    expect(await page.getByRole('treeitem').filter({ hasText: `${TITLE} (` }).count()).toBe(0)

    // Closing every tab empties the right Sidebar; the panel row still reopens the conversation after reload.
    await page.getByRole('button', { name: 'Open right sidebar', exact: true }).click()
    await sideTabs.first().click({ button: 'middle' })
    await expect.poll(() => sideTabs.count()).toBe(1)
    await sideTabs.first().click({ button: 'middle' })
    await expect.poll(() => sideTabs.count()).toBe(0)
    const warningStart = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    acknowledgeReloadConnectionLoss(tripwire, warningStart)
    await showSessionPanel(page)
    await row.click()
    await sideTab.waitFor()
    expect(await page.locator('[data-sidechat]').count()).toBe(1)

    await assertFixtureInventory(SNAPSHOT_DIR, ['panel.expected.md'])
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })
})
