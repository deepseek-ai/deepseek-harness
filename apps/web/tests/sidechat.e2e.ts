/**
 * Side conversations: `/side` opens the child in the right Sidebar as a sidebar chat with its inherited history
 * folded, the folded tab survives a reload, and the plugin can be disabled and enabled between side conversations.
 * One flow, as each step builds on the numbered titles the earlier ones created.
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { acknowledgeReloadConnectionLoss, launchWebScaffold, seedSession, watchConsole, type WebScaffold } from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const SEED = fileURLToPath(new URL('../../../snapshots/web/seeded-history/session.v3.jsonl', import.meta.url))
const SIDECHAT = fileURLToPath(new URL('../../../packages/experimental/client-ui-sidechat', import.meta.url))
const TITLE = 'Release checklist'
const SIDE_TITLE = 'Side conversation'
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
    // Linux Web leaves `sidechat.new` unbound so browser menu mnemonics win; pin non-macOS hosts to `Win32`
    // so `ControlOrMeta+Alt+KeyS` matches `web:macos` (`Meta+Alt+KeyS`) on macOS and `web:windows` (`Control+Alt+KeyS`) elsewhere.
    const navigatorPlatform = process.platform === 'darwin' ? 'MacIntel' : 'Win32'
    await page.addInitScript(({ sessionId, platform }) => {
      Object.defineProperty(navigator, 'platform', { value: platform })
      localStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId }))
    }, { sessionId: id, platform: navigatorPlatform })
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
    const sideTab = page.getByRole('tab', { name: new RegExp(`^${SIDE_TITLE}(?! \\()`) })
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
    expect(await page.getByRole('tab', { name: `${SIDE_TITLE} (1)` }).count()).toBe(0)
    await expect.poll(() => sideInput.textContent()).toBe('')

    // Adding a post-divider side reply while the right Sidebar is fullscreen quotes it and exits fullscreen.
    const sideAgent = scaffold.ctx.agents.list().find(candidate => candidate.session.header.origin === 'side')!
    const nextTurn = Math.max(
      0,
      ...sideAgent.session.snapshotEvents().flatMap(event => event.type === 'turn/start' ? [event.data.turn] : []),
    ) + 1
    sideAgent.session.append('turn/start', { turn: nextTurn })
    sideAgent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Check the release gate.' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    sideAgent.session.append('step/start', { turn: nextTurn, step: 1 })
    sideAgent.session.append('assistant/message', {
      stream: [],
      turn: nextTurn,
      step: 1,
      message: createAssistantMessage({
        content: [{ type: 'text', text: 'SIDE_CONCLUSION_READY' }],
        source: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      }),
    }, { surfaceOp: 'append' })
    sideAgent.session.append('step/end', { turn: nextTurn, step: 1 })
    sideAgent.session.append('turn/end', { turn: nextTurn, reason: { kind: 'completed' } })

    await sideHistory.getByText('SIDE_CONCLUSION_READY').waitFor()
    const rightPanel = page.locator('[data-sidebar-right-panel]')
    await page.locator('[data-sidebar-right-mode="fullscreen"]').click()
    await expect.poll(() => rightPanel.getAttribute('data-sidebar-right-panel')).toBe('fullscreen')
    await sideHistory.getByText('SIDE_CONCLUSION_READY').hover()
    const addToMain = sideHistory.getByRole('button', { name: 'Add to main conversation', exact: true })
    await addToMain.waitFor()
    expect(await addToMain.locator('svg').getAttribute('data-icon')).toBe('dsw-icon-quote-outline-regular')
    await addToMain.click()
    await expect.poll(() => rightPanel.getAttribute('data-sidebar-right-panel')).toBe('push')
    await expect.poll(() => page.locator('[data-quote-preview-text]').textContent()).toBe('SIDE_CONCLUSION_READY')
    await page.getByRole('button', { name: 'Remove quote' }).click()
    await expect.poll(() => page.locator('[data-quote-preview]').count()).toBe(0)

    const warningStart = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    acknowledgeReloadConnectionLoss(tripwire, warningStart)
    await sideTab.waitFor()
    await sideInput.waitFor()
    await sideHistory.getByRole('separator', { name: 'Inherited history above' }).waitFor()
    expect(await inherited.count()).toBe(0)

    // Later side conversations take `(1)`, `(2)`, … after the unnumbered first one, across disabling and enabling the plugin.
    const numberedSideTabs = page.getByRole('tab', { name: new RegExp(`${SIDE_TITLE} \\(\\d+\\)`) })

    // Start page card replaces the Start tab with `(1)`, and the global shortcut forks `(2)`.
    const addTab = page.locator('[data-sidebar-right-session]:not([hidden]) [data-dockkit-add-tab]')
    await addTab.click()
    const guideCard = page.locator('[data-sidebar-right-guide-entry="sidechat"]')
    await guideCard.waitFor({ state: 'visible' })
    expect(await guideCard.textContent()).toContain('Side conversation')
    await guideCard.click()
    await page.getByRole('tab', { name: `${SIDE_TITLE} (1)` }).waitFor()
    expect(await page.getByRole('tab', { name: 'Start' }).count()).toBe(0)

    await mainEditable.focus()
    await page.keyboard.press('ControlOrMeta+Alt+KeyS')
    await page.getByRole('tab', { name: `${SIDE_TITLE} (2)` }).waitFor()

    // Selecting text in a main conversation message shows `[ Quote text | Side conversation ]`, and clicking
    // `Side conversation` forks `(3)` with the selected excerpt pre-inserted as a quote block in its composer.
    const mainMessage = page.locator('[data-text-interaction-source]:not([data-sidechat] [data-text-interaction-source])')
      .filter({ hasText: INHERITED_PROMPT })
      .first()
    const box = await mainMessage.boundingBox()
    expect(box).not.toBeNull()
    await page.mouse.move(box!.x + 8, box!.y + box!.height / 2)
    await page.mouse.down()
    await page.mouse.move(box!.x + Math.min(180, box!.width - 8), box!.y + box!.height / 2, { steps: 6 })
    await page.mouse.up()
    const selectionBar = page.locator('[data-selection-action-bar]')
    await selectionBar.waitFor({ state: 'visible' })
    await selectionBar.getByRole('button', { name: 'Quote text', exact: true }).waitFor()
    const selectionSideButton = selectionBar.getByRole('button', { name: SIDE_TITLE, exact: true })
    await selectionSideButton.waitFor()
    await selectionSideButton.click()
    await page.getByRole('tab', { name: `${SIDE_TITLE} (3)` }).waitFor()
    const activeSideComposer = page.locator('[data-dockkit-host]:not([hidden]) [data-sidechat] [data-composer-input][contenteditable="true"]')
    await activeSideComposer.locator('[data-composer-quote]').waitFor()
    expect(await selectionBar.count()).toBe(0)
    await expect.poll(() => activeSideComposer.evaluate(el => document.activeElement === el)).toBe(true)
    await page.keyboard.type('Side follow-up')
    await expect.poll(() => activeSideComposer.textContent()).toContain('Side follow-up')

    const allSideTabs = page.getByRole('tab', { name: new RegExp(`^${SIDE_TITLE}`) })
    for (const expectedTotal of [5, 6]) {
      expect(await scaffold.ctx.pluginManager.setBundleEnabled(BUNDLE, false)).toMatchObject({ changed: true, application: 'applied' })
      // Disabling the plugin unmounts the side tab body and live numbered title slot.
      await expect.poll(() => page.locator('[data-sidechat]').count()).toBe(0)
      await expect.poll(() => numberedSideTabs.count()).toBe(0)
      expect(await scaffold.ctx.pluginManager.setBundleEnabled(BUNDLE, true)).toMatchObject({ changed: true, application: 'applied' })
      await expect.poll(() => page.locator('[data-sidechat]').count()).toBe(1)
      await mainEditable.fill('/side')
      await mainEditable.press('Enter')
      await expect.poll(() => allSideTabs.count()).toBe(expectedTotal)
      await expect.poll(() => mainEditable.textContent()).toBe('')
    }
    expect(await allSideTabs.count()).toBe(6)
    expect(await numberedSideTabs.count()).toBeGreaterThanOrEqual(1)

    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })
})
