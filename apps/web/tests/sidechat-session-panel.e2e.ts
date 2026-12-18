/**
 * Side conversations in the Session panel: `/side` lists children, running work lights the Header island, closing an
 * unused or draft-only side tab deletes it silently and frees its numbered title, and a used side tab
 * stays listed, reopens after reload, and its row Delete asks with the side conversation confirmation.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { createUserMessage, LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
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
const SIDE_TITLE = 'Side conversation'
const HOLD_PROVIDER = 'web-test-hold'
const HOLD_MODEL = 'hold'

/** Model stub that holds a side conversation turn open until released or aborted. */
class HoldAdapter extends LlmAdapter {
  activeCalls = 0
  private gate = Promise.withResolvers<undefined>()

  release(): void {
    this.gate.resolve(undefined)
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: HOLD_MODEL, name: HOLD_MODEL }])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 128_000 } })
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const signal = options.signal
    if (signal === undefined) throw new Error('hold Web adapter requires a turn signal')
    this.activeCalls += 1
    try {
      await new Promise<undefined>((resolve, reject) => {
        const abort = (): void => {
          reject(signal.reason instanceof Error ? signal.reason : new Error('holding Web adapter aborted'))
        }
        if (signal.aborted) { abort(); return }
        signal.addEventListener('abort', abort, { once: true })
        void this.gate.promise.then(() => {
          signal.removeEventListener('abort', abort)
          resolve(undefined)
        })
      })
      yield { type: 'finish', reason: { kind: 'stop' } }
    } finally {
      this.activeCalls -= 1
    }
  }
}

describe('web e2e: side conversations in the Session panel', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let adapter: HoldAdapter
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    // No replay fixture: `/side` forks without a model call, and the running-badge check uses its own held adapter.
    scaffold = await launchWebScaffold({ profile: { packages: [{ dir: SIDECHAT, enabled: true }] } })
    adapter = new HoldAdapter()
    scaffold.ctx.effect(
      () => scaffold.ctx.llm.registerAdapter([HOLD_PROVIDER], adapter),
      'sidechat session panel held adapter',
    )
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
    adapter?.release()
    await browser?.close()
    await scaffold?.close()
  })

  it('hides unused side tabs from the Session panel, silently deletes them on close while reclaiming unrecorded numbers, and lists used ones across reload', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-sidechat-session-panel'))
    const section = page.locator('[data-session-panel-activities="sidechat"]')
    const row = section.locator('[data-activity-row]')
      .filter({ has: page.locator('[data-activity-text]', { hasText: new RegExp(`^${SIDE_TITLE}$`) }) })
      .getByRole('button')
    const sideTab = page.getByRole('tab', { name: new RegExp(`^${SIDE_TITLE}(?! \\()`) })
    const secondSideTab = page.getByRole('tab', { name: `${SIDE_TITLE} (1)` })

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
    await secondSideTab.waitFor()
    const sideTabs = page.getByRole('tab', { name: SIDE_TITLE })
    await expect.poll(() => sideTabs.count()).toBe(2)

    // Leave unsent draft text in `Side conversation (1)` before checking the Session panel and closing the tab.
    const activeSideComposer = page.locator('[data-dockkit-host]:not([hidden]) [data-sidechat] [data-composer-input][contenteditable="true"]')
    await activeSideComposer.waitFor()
    await activeSideComposer.fill('Unsent draft note')
    await expect.poll(() => activeSideComposer.textContent()).toContain('Unsent draft note')

    // Unused / draft-only side conversations stay out of both the Session panel and the left sidebar.
    await page.getByRole('button', { name: 'Collapse right sidebar', exact: true }).click()
    await showSessionPanel(page)
    expect(await section.count()).toBe(0)
    expect(await page.getByRole('treeitem').filter({ hasText: SIDE_TITLE }).count()).toBe(0)

    await page.getByRole('button', { name: 'Open right sidebar', exact: true }).click()
    await page.locator('[data-session-panel]').waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'Session panel', exact: true }).waitFor()
    const initialSideAgents = scaffold.ctx.agents.list().filter(agent => agent.session.header.origin === 'side')
    const [firstSideAgent, unusedSecondAgent] = initialSideAgents
    if (firstSideAgent === undefined || unusedSecondAgent === undefined) {
      throw new Error('expected two live side conversation Agents')
    }

    // Closing the draft-only `Side conversation (1)` tab via `×` silently deletes it without a Toast (even after a
    // restore `session/end-seed` marker and model change), and the next `/side` reuses the unrecorded `(1)` slot.
    unusedSecondAgent.session.append('session/end-seed', {})
    unusedSecondAgent.model.select({ provider: HOLD_PROVIDER, model: HOLD_MODEL })
    await secondSideTab.hover()
    await secondSideTab.getByRole('button', { name: 'Close', exact: true }).click()
    await expect.poll(() => sideTabs.count()).toBe(1)
    const storedIds = async (): Promise<readonly string[]> =>
      (await scaffold.ctx.sessionPersistence.list()).map(snapshot => String(snapshot.header.id))
    await expect.poll(async () => (await storedIds()).includes(String(unusedSecondAgent.session.id)), { timeout: 10_000 }).toBe(false)
    expect(scaffold.ctx.workspaceRegistry.archivedSessionIds).toEqual([])
    expect(await page.locator('[role="status"]').filter({ hasText: /deleted/i }).count()).toBe(0)

    await input.fill('/side ')
    await input.press('Enter')
    await secondSideTab.waitFor()
    await expect.poll(() => sideTabs.count()).toBe(2)
    const reusedSecondAgent = scaffold.ctx.agents.list().find(
      agent => agent.session.header.origin === 'side'
        && agent.id !== firstSideAgent.id
        && agent.id !== unusedSecondAgent.id,
    )
    if (reusedSecondAgent === undefined) {
      throw new Error('expected replacement Side conversation (1) Agent')
    }

    // Running a turn in the first side conversation records it on the source and lights the collapsed Header Session
    // island until the turn finishes; running a turn in the second records it too so both appear in recency order.
    firstSideAgent.model.select({ provider: HOLD_PROVIDER, model: HOLD_MODEL })
    firstSideAgent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Hold this side turn open.' }],
      source: { kind: 'user' },
    }))
    await expect.poll(() => adapter.activeCalls === 1 && firstSideAgent.status === 'running', { timeout: 15_000 }).toBe(true)
    await page.getByRole('button', { name: 'Session panel Side conversations 1', exact: true }).waitFor()
    await sideTab.locator('[data-state="ongoing"]').waitFor()
    adapter.release()
    await firstSideAgent.whenIdle()
    await page.getByRole('button', { name: 'Session panel', exact: true }).waitFor()
    await sideTab.locator('svg[data-icon="dsw-icon-queue-outline-regular"]').waitFor()

    reusedSecondAgent.model.select({ provider: HOLD_PROVIDER, model: HOLD_MODEL })
    reusedSecondAgent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Second used side turn.' }],
      source: { kind: 'user' },
    }))
    await reusedSecondAgent.whenIdle()

    await page.getByRole('button', { name: 'Collapse right sidebar', exact: true }).click()
    await showSessionPanel(page)
    await expect.poll(() => section.locator('[data-activity-row]').count()).toBe(2)
    await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'panel.expected.md'),
      await captureStableAria(page, '[data-session-panel-activities="sidechat"]', scaffold.workspaceCwd, { normalizeAge: true }), MODE)

    // Closing both used tabs keeps them stored and unarchived so the Session panel still lists and reopens them after reload.
    await page.getByRole('button', { name: 'Open right sidebar', exact: true }).click()
    await secondSideTab.click({ button: 'middle' })
    await sideTab.click({ button: 'middle' })
    await expect.poll(() => sideTabs.count()).toBe(0)
    expect(scaffold.ctx.workspaceRegistry.archivedSessionIds).toEqual([])
    expect(await storedIds()).toEqual(expect.arrayContaining([String(firstSideAgent.session.id), String(reusedSecondAgent.session.id)]))

    const warningStart = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    acknowledgeReloadConnectionLoss(tripwire, warningStart)
    await showSessionPanel(page)
    await expect.poll(() => section.locator('[data-activity-row]').count()).toBe(2)
    await row.click()
    await sideTab.waitFor()
    expect(await page.locator('[data-sidechat]').count()).toBe(1)

    // The row menu's Delete raises the side conversation confirmation; confirming deletes only that child.
    await page.getByRole('button', { name: 'Collapse right sidebar', exact: true }).click()
    await showSessionPanel(page)
    const secondRow = section.locator('[data-activity-row]')
      .filter({ has: page.locator('[data-activity-text]', { hasText: `${SIDE_TITLE} (1)` }) })
    await secondRow.click({ button: 'right' })
    await page.getByRole('menu').getByRole('menuitem', { name: 'Delete', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Delete this side conversation?' })
    await dialog.waitFor({ timeout: 10_000 })
    expect(await dialog.textContent()).toContain('the main conversation it came from is not affected')
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect.poll(async () => (await storedIds()).includes(String(reusedSecondAgent.session.id)), { timeout: 10_000 }).toBe(false)
    expect(await storedIds()).toEqual(expect.arrayContaining([String(firstSideAgent.session.id)]))
    await expect.poll(() => section.locator('[data-activity-row]').count()).toBe(1)

    await assertFixtureInventory(SNAPSHOT_DIR, ['panel.expected.md'])
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })
})
