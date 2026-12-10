/** Side conversations in the Session panel: `/side` lists children, running work lights the Header island, and tabs reopen after reload. */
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

  it('lists the side conversations, surfaces running side work on the Header island, and reopens a closed tab after reload', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-sidechat-session-panel'))
    const section = page.locator('[data-session-panel-activities="sidechat"]')
    const row = section.locator('[data-activity-row]')
      .filter({ has: page.locator('[data-activity-text]', { hasText: new RegExp(`^${SIDE_TITLE}$`) }) })
      .getByRole('button')
    const sideTab = page.getByRole('tab', { name: new RegExp(`^${SIDE_TITLE}(?! \\()`) })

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
    const sideTabs = page.getByRole('tab', { name: SIDE_TITLE })
    await expect.poll(() => sideTabs.count()).toBe(2)
    // The expanded right sidebar leaves the docked panel no room; collapsing it docks the panel again.
    await page.getByRole('button', { name: 'Collapse right sidebar', exact: true }).click()
    await showSessionPanel(page)
    await expect.poll(() => section.locator('[data-activity-row]').count()).toBe(2)
    await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'panel.expected.md'),
      await captureStableAria(page, '[data-session-panel-activities="sidechat"]', scaffold.workspaceCwd, { normalizeAge: true }), MODE)
    // Side conversations stay out of the left sidebar.
    expect(await page.getByRole('treeitem').filter({ hasText: SIDE_TITLE }).count()).toBe(0)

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

    // Expanding the right Sidebar leaves the docked Session panel no room; once it detaches, a running side conversation
    // lights the collapsed Header Session island with its section count until the turn finishes.
    await page.locator('[data-session-panel]').waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'Session panel', exact: true }).waitFor()
    const sideAgent = scaffold.ctx.agents.list().find(agent => agent.session.header.origin === 'side')
    if (sideAgent === undefined) throw new Error('expected a live side conversation Agent')
    sideAgent.model.select({ provider: HOLD_PROVIDER, model: HOLD_MODEL })
    sideAgent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Hold this side turn open.' }],
      source: { kind: 'user' },
    }))
    await expect.poll(() => adapter.activeCalls === 1 && sideAgent.status === 'running', { timeout: 15_000 }).toBe(true)
    await page.getByRole('button', { name: 'Session panel Side conversations 1', exact: true }).waitFor()
    adapter.release()
    await sideAgent.whenIdle()
    await page.getByRole('button', { name: 'Session panel', exact: true }).waitFor()

    await assertFixtureInventory(SNAPSHOT_DIR, ['panel.expected.md'])
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })
})
