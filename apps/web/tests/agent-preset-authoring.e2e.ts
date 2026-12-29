/** The preset settings page selects a preset and shows what it declares; creating one starts a task in Agent Mode. */
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { openSettings, ZH_BROWSER_LOCALE, connectFreshWorkspaceZh, saveFailureShot } from './support.ts'

const EXPECTED = fileURLToPath(new URL('./expected/agent-preset-authoring', import.meta.url))
const mode = webSnapshotMode()

describe('web e2e: preset roster guidance', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>
  beforeAll(async () => {
    scaffold = await launchWebScaffold({ profile: { packages: [] }, agentPresets: { default: 'ptc' } })
    browser = await chromium.launch()
    page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await openSettings(page, 'zh')
    await page.getByRole('dialog', { name: '设置' }).getByRole('button', { name: '会话模式' }).click()
    await page.getByRole('heading', { name: '会话模式' }).waitFor()
  }, 120_000)
  afterAll(async () => { await browser?.close(); await scaffold?.close() })

  it('shows the shipped roster with mode help and a read-only view, and no editing actions', async () => {
    onTestFailed(() => saveFailureShot(page, 'preset-roster-section'))
    await page.getByRole('button', { name: '高级设置', exact: true, expanded: false }).waitFor()
    await expect.poll(() => page.locator('[data-agent-preset-id]').count()).toBe(1)
    const snapshot = await captureStableAria(page, '[role="dialog"]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(join(EXPECTED, 'section.expected.md'), snapshot, mode)
    expect(snapshot).toContain('让 Agent 创建会话模式')
    expect(snapshot).toContain('查看配置: 智能体模式')
    expect(snapshot).not.toContain('启用聊天模式')
    expect(snapshot).not.toContain('设为新任务默认: 聊天模式')
    expect(snapshot).toContain('高级设置')
    expect(snapshot).not.toContain('启用传统模式')
    expect(snapshot).not.toContain('复制预设')
    expect(snapshot).not.toContain('编辑插件')
    expect(snapshot).not.toContain('打开目录')
    expect(snapshot).not.toContain('删除')
  })

  it('lists Chat before Legacy under Advanced settings on a narrow screen', async () => {
    onTestFailed(() => saveFailureShot(page, 'preset-advanced'))
    const viewport = page.viewportSize()!
    const button = page.getByRole('button', { name: '高级设置', exact: true })
    const panel = page.getByRole('dialog', { name: '高级设置', exact: true })
    try {
      await page.setViewportSize({ width: 390, height: 844 })
      await button.press('Enter')
      await expect.poll(() => panel.getByRole('switch').evaluateAll(switches =>
        switches.map(item => [item.getAttribute('aria-label'), item.getAttribute('aria-checked')]),
      )).toEqual([['启用聊天模式', 'false'], ['启用传统模式（原标准模式）', 'false']])
      await panel.getByText('启用后，可在新任务中选择聊天模式。', { exact: true }).waitFor()
      await panel.getByText('启用后，可在新任务中选择传统模式。', { exact: true }).waitFor()
      await expect.poll(() => panel.evaluate((element) => {
        const rect = element.getBoundingClientRect()
        return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight
      })).toBe(true)
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'detached' })
      expect(await button.evaluate(element => document.activeElement === element)).toBe(true)
    } finally {
      await page.setViewportSize(viewport)
    }
  })

  it('reads mode details and examples without changing the new-task default', async () => {
    onTestFailed(() => saveFailureShot(page, 'preset-roster-guide'))
    const settings = page.getByRole('dialog', { name: '设置' })
    const trigger = settings.getByRole('button', { name: '模式说明: 智能体模式', exact: true })
    await trigger.click()
    const guide = page.getByRole('dialog', { name: '智能体模式', exact: true })
    await guide.getByRole('heading', { name: '智能体能做什么', exact: true }).waitFor()
    await guide.getByText(/^编写代码、撰写报告或分析数据/).waitFor()
    await guide.getByText('智能体可以编写代码、运行测试').waitFor()
    await guide.getByText('开启「自动电脑操作」后，智能体可以操作你授权的应用').waitFor()
    await guide.getByRole('tab', { name: '如何使用', exact: true }).click()
    await guide.getByRole('heading', { name: '整理周报', exact: true }).waitFor()
    await guide.getByText('根据本周的会议记录和 sales.csv 写一页周报').waitFor()
    await guide.getByRole('heading', { name: '找时间散步', exact: true }).waitFor()
    await guide.getByText('请查看日历，帮我找两个下周工作日下午能散步一小时的时段，不要改动日程').waitFor()
    await guide.getByRole('tab', { name: '如何使用', exact: true }).press('Escape')
    await guide.waitFor({ state: 'detached' })
    expect(await trigger.evaluate(element => document.activeElement === element)).toBe(true)
    expect(await settings.getByRole('button', { name: '新任务默认: 智能体模式', exact: true }).getAttribute('aria-pressed')).toBe('true')
  })

  it('views a shipped composition read-only', async () => {
    onTestFailed(() => saveFailureShot(page, 'preset-roster-view'))
    const settings = page.getByRole('dialog', { name: '设置' })
    await settings.getByRole('button', { name: '查看配置: 智能体模式', exact: true }).click()
    const viewer = page.getByRole('dialog', { name: '查看配置 · 智能体模式', exact: true })
    await viewer.waitFor({ timeout: 10_000 })
    // The real shipped declaration, not a golden: the viewer shows whatever
    // the deployment ships, and this lane only asserts it is shown read-only
    // in the Loader's own dialect.
    const shown = await viewer.locator('pre').textContent()
    expect(shown).toContain("- id: persona\n  name: '@deepseek-ai/dsh-persona'\n")
    expect(shown).toContain('- id: tool-subagent\n')
    expect(shown).toContain("disabled: !!js process.platform === 'win32'\n")
    expect(shown).not.toContain('__jsExpr')
    expect(await viewer.getByRole('textbox').count()).toBe(0)
    // The header X and the footer button share the 关闭 name; the footer one is last.
    await viewer.getByRole('button', { name: '关闭', exact: true }).last().click()
    await viewer.waitFor({ state: 'detached', timeout: 10_000 })
    expect(await settings.getByRole('button', { name: '新任务默认: 智能体模式', exact: true }).getAttribute('aria-pressed')).toBe('true')
  })

  it('starts a task in Agent Mode from the section entry', async () => {
    onTestFailed(() => saveFailureShot(page, 'preset-roster-creator'))
    await page.getByRole('dialog', { name: '设置' }).getByRole('button', { name: '关闭', exact: true }).last().click()
    await connectFreshWorkspaceZh(page, scaffold.workspaceCwd)
    await openSettings(page, 'zh')
    const settings = page.getByRole('dialog', { name: '设置' })
    await settings.getByRole('button', { name: '会话模式' }).click()
    await settings.getByRole('button', { name: '让 Agent 创建会话模式', exact: true }).click()
    await settings.waitFor({ state: 'detached', timeout: 10_000 })
    const draft = page.locator('[data-composer-input]').filter({ hasText: '帮我创建一个自定义会话模式。' })
    await draft.waitFor()
    const sessionId = await page.locator('[data-conversation-session]').filter({ has: draft }).getAttribute('data-conversation-session')
    expect(sessionId).toBeTruthy()
    await expect.poll(async () => {
      const list = await scaffold.ctx.sessionController.list({}, new AbortController().signal)
      return list.items.find(item => item.sessionId === sessionId)?.projections?.values.agentPreset
    }, { timeout: 15_000 }).toBe('ptc')
  })

  it('runs without page errors or model calls', () => { expect(tripwire.pageErrors).toEqual([]) })
})
