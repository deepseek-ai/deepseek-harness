/**
 * Side conversations: `/side` opens the child in the right Sidebar as a sidebar chat with its inherited history
 * folded, the folded tab survives a reload, and the plugin can be disabled and enabled between side conversations.
 * One flow, as each step builds on the numbered titles the earlier ones created.
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { acknowledgeReloadConnectionLoss, launchWebScaffold, seedSession, watchConsole, type WebScaffold } from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const SEED = fileURLToPath(new URL('../../../snapshots/web/seeded-history/session.v3.jsonl', import.meta.url))
const SIDECHAT = fileURLToPath(new URL('../../../packages/experimental/client-ui-sidechat', import.meta.url))
const TITLE = 'Release checklist'
const SIDE_TITLE = `${TITLE} (1)`
const BUNDLE = '@deepseek-ai/dsh-client-ui-sidechat'
const INHERITED_PROMPT = 'Use the read tool twice in one assistant message'
const SIDE_FLOW = '[data-sidechat] [data-chat-flow]'

describe('web e2e: side conversations', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    // No replay fixture: a bare `/side` forks without a model call, so a stray stream fails loud.
    scaffold = await launchWebScaffold({ profile: { packages: [{ dir: SIDECHAT, enabled: true }] } })
    const workspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd)
    const id = await seedSession(scaffold, await readFile(SEED, 'utf8'), 'sidechat')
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

  it('opens /side with inherited history folded, restores the folded tab after reload, and keeps creating side conversations across disabling and enabling the plugin', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-sidechat'))
    // The main composer excludes sidebar chats, as the other Web specs select it.
    const mainInput = page.locator('[data-composer-input]:not([data-sidebar-chat] [data-composer-input])')
    // Until the stored Session is restored, the same surface is the read-only workspace-picker trigger.
    const mainEditable = mainInput.and(page.locator('[contenteditable="true"]'))
    const sideInput = page.locator('[data-sidechat][data-sidebar-chat] [data-composer-input]')
    const sideTab = page.getByRole('tab', { name: SIDE_TITLE })
    const sideHistory = page.locator(SIDE_FLOW)
    const inherited = sideHistory.getByText(INHERITED_PROMPT)
    const loadEarlier = sideHistory.getByRole('button', { name: 'Load earlier', exact: true })

    await mainEditable.waitFor()
    await page.getByText(INHERITED_PROMPT).first().waitFor()
    await mainEditable.fill('/side')
    await mainEditable.press('Enter')
    await sideTab.waitFor()
    await sideInput.waitFor()
    expect(await mainInput.count()).toBe(1)
    await expect.poll(() => mainInput.textContent()).toBe('')
    // The side tab starts at the divider with no history control, while the main area keeps the inherited rows.
    await sideHistory.getByRole('separator', { name: 'Inherited history above' }).waitFor()
    expect(await inherited.count()).toBe(0)
    expect(await loadEarlier.count()).toBe(0)

    // Side conversations do not nest: `/side` inside one is declined with a notice and opens no tab.
    await sideInput.fill('/side')
    await sideInput.press('Enter')
    await page.getByText('A side conversation cannot start another side conversation.').waitFor()
    expect(await sideTab.count()).toBe(1)
    expect(await page.getByRole('tab', { name: `${TITLE} (2)` }).count()).toBe(0)
    await expect.poll(() => sideInput.textContent()).toBe('')

    const warningStart = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    acknowledgeReloadConnectionLoss(tripwire, warningStart)
    await sideTab.waitFor()
    await sideInput.waitFor()
    await sideHistory.getByRole('separator', { name: 'Inherited history above' }).waitFor()
    expect(await inherited.count()).toBe(0)

    // Later side conversations take the next numbers, across disabling and enabling the plugin.
    const sideTabs = page.getByRole('tab', { name: new RegExp(`${TITLE} \\(\\d+\\)`) })
    const side = async (number: number): Promise<void> => {
      await mainEditable.fill('/side')
      await mainEditable.press('Enter')
      await page.getByRole('tab', { name: `${TITLE} (${String(number)})` }).waitFor()
      await expect.poll(() => mainEditable.textContent()).toBe('')
    }

    await side(2)
    await side(3)
    for (const next of [4, 5]) {
      expect(await scaffold.ctx.pluginManager.setBundleEnabled(BUNDLE, false)).toMatchObject({ changed: true, application: 'applied' })
      // The tab type leaves with the plugin, and so do its tabs.
      await expect.poll(() => sideTabs.count()).toBe(0)
      expect(await scaffold.ctx.pluginManager.setBundleEnabled(BUNDLE, true)).toMatchObject({ changed: true, application: 'applied' })
      await side(next)
    }
    expect(await sideTabs.count()).toBeGreaterThanOrEqual(2)

    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })
})
