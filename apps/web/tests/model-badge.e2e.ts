/** Catalog badges reach every selector placement through the Host catalog without changing catalog identity. */
import { fileURLToPath } from 'node:url'
import { LlmAdapter, type LlmModelBadge, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { parseModelListing } from '@deepseek-ai/dsh-llm-deepseek'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  captureStableAria, compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { connectFreshWorkspaceZh, writeComposerDraft, ZH_BROWSER_LOCALE } from './support.ts'

const NAME = 'DeepSeek-V4.1-Flash'
const LONG_NAME = 'DeepSeek model with a very long release and capability description that exceeds the selector width'
const LONG_EFFORT = 'Extended deliberation with additional verification of the proposed solution'
const FIXTURE = fileURLToPath(new URL('./fixtures/model-badge/session.v4.jsonl', import.meta.url))
const EXPECTED = fileURLToPath(new URL('./expected/model-badge/models.expected.md', import.meta.url))
const TEAM_EXPECTED = fileURLToPath(new URL('./expected/model-badge/team.expected.md', import.meta.url))
const MODE = webSnapshotMode()

/** DeepSeek fixture declarations pass through the production wire decoder before replay. */
function listedModel(id: string, name: string, badge: unknown) {
  const entry = parseModelListing({ data: [{ id, name, client_metadata: { 'deepseek-harness': { badge } } }] }).entries[0]!
  return { id, name, ...(entry.badge?.kind === 'badge' ? { badge: entry.badge.badge } : {}) }
}

describe.skipIf(MODE === 'record')('web e2e: catalog model badges', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({
      extraOverlayPath: fileURLToPath(new URL('./fixtures/model-badge/account.overlay.yml', import.meta.url)),
      replayFixture: FIXTURE,
      replayProvidersOnly: true,
      replayProviders: [
        { id: 'deepseek-account', name: 'DeepSeek Account', models: [
          {
            ...listedModel('deepseek-flash', NAME, { text: ' 1017 ', tone: 'info' }),
            reasoningEfforts: ['High', 'Max', LONG_EFFORT], defaultReasoningEffort: 'High',
          },
        ] },
        { id: 'deepseek-official', name: 'DeepSeek', models: [
          listedModel('deepseek-flash', NAME, { text: { en: ' New ', zh: ' 新 ' }, tone: 'success' }),
          { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
          listedModel('long', LONG_NAME, { text: 'Preview', tone: 'future-tone' }),
          listedModel('invalid-badge', 'Invalid badge model', { text: { en: 'New', zh: '\u200b' } }),
        ] },
        { id: 'external', name: 'External', models: [{ id: 'deepseek-flash', name: NAME }] },
      ],
    })
    browser = await chromium.launch()
    page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: ZH_BROWSER_LOCALE })
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await connectFreshWorkspaceZh(page, scaffold.workspaceCwd)
  })

  afterAll(async () => {
    try { await browser?.close() }
    finally { await scaffold?.close() }
  })

  it('shows each catalog badge in all placements while preserving the chosen provider and model id', async () => {
    const trigger = page.getByRole('button', { name: /^选择模型/ })
    await trigger.getByText('新', { exact: true }).waitFor()
    expect(await trigger.textContent()).toContain(`新 ${NAME}`)
    expect(await trigger.getAttribute('aria-label')).toBe(`选择模型，当前 ${NAME}`)
    expect(await trigger.getByText('新', { exact: true }).getAttribute('data-tone')).toBe('success')
    try {
      await trigger.click()
      const current = page.getByRole('menuitem', { name: /^模型/ })
      expect(await current.getByText('新', { exact: true }).count()).toBe(1)
      await current.click()
      const menu = page.getByRole('menu', { name: '模型', exact: true })
      await compareOrRefreshGolden(EXPECTED, await captureStableAria(page, '[role="menu"][aria-label="模型"]', scaffold.workspaceCwd), MODE)
      expect(await menu.getByRole('group', { name: 'External', exact: true }).locator('[data-tone]').count()).toBe(0)
      expect(await menu.getByRole('menuitemradio', { name: 'Invalid badge model', exact: true }).locator('[data-tone]').count()).toBe(0)
      expect(await menu.getByRole('menuitemradio', { name: `${LONG_NAME} Preview`, exact: true }).locator('[data-tone]').getAttribute('data-tone')).toBe('neutral')
      const account = menu.getByRole('group', { name: 'DeepSeek 账号', exact: true })
      expect(await account.getByText('1017', { exact: true }).getAttribute('data-tone')).toBe('info')
      await account.getByRole('menuitemradio', { name: `${NAME} 1017`, exact: true }).click()
      await expect.poll(() => scaffold.ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'deepseek-account', model: 'deepseek-flash' })
      await expect.poll(() => trigger.textContent()).toContain(`1017 ${NAME}`)
      const catalog = await scaffold.ctx.llm.listModels('deepseek-account')
      expect(catalog.map(model => ({ id: model.id, name: model.name }))).toEqual([{ id: 'deepseek-flash', name: NAME }])
    } finally {
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
    }
  })

  it('keeps the Team icon visible and the send button clickable with a long effort name', async () => {
    const trigger = page.getByRole('button', { name: /^选择模型/ })
    const menu = page.locator('[data-model-menu]')
    const summary = menu.getByRole('menuitem', { name: /^智能体团队协作/ })
    const toggle = menu.getByRole('switch', { name: '开启智能体团队协作', disabled: false })
    const effort = menu.getByRole('menuitem', { name: /^推理等级/ })
    await trigger.click()
    await menu.getByRole('menuitem', { name: /^模型/ }).click()
    await page.getByRole('menuitemradio', { name: `${NAME} 1017`, exact: true }).click()
    await trigger.getByText('High', { exact: true }).waitFor()
    await trigger.click()
    await summary.click()
    await toggle.click()
    await expect.poll(() => trigger.getAttribute('aria-label')).toBe('选择模型，当前 DeepSeek-V4.1-Flash · High · Team')
    await toggle.press('Escape')
    await effort.waitFor()
    const enabled = await trigger.ariaSnapshot()
    const settings = await captureStableAria(page, '[data-model-menu]', scaffold.workspaceCwd)

    await effort.click()
    await menu.getByRole('menuitemradio', { name: LONG_EFFORT, exact: true }).click()
    await expect.poll(() => trigger.getAttribute('title')).toBe(`${NAME} · ${LONG_EFFORT} · Team`)
    expect(await trigger.evaluate(button => button.scrollWidth <= button.clientWidth)).toBe(true)
    expect(await trigger.getByText(LONG_EFFORT, { exact: true }).evaluate(text =>
      text.clientWidth > 0 && text.scrollWidth > text.clientWidth && getComputedStyle(text).textOverflow === 'ellipsis')).toBe(true)
    expect((await trigger.locator('svg[data-icon="dsw-icon-agents-outline-regular"]:visible').boundingBox())!.width).toBe(14)
    const longEffort = await trigger.ariaSnapshot()
    const input = page.locator('[data-composer-input]').first()
    try {
      await writeComposerDraft(page, input, 'Test draft')
      await page.getByRole('button', { name: '发送消息', exact: true }).click({ trial: true })
    } finally {
      await writeComposerDraft(page, input, '')
    }

    await trigger.click()
    await effort.click()
    await menu.getByRole('menuitemradio', { name: 'High', exact: true }).click()
    await menu.waitFor({ state: 'hidden' })
    await trigger.click()
    await summary.click()
    await toggle.click()
    await expect.poll(() => trigger.getAttribute('aria-label')).toBe('选择模型，当前 DeepSeek-V4.1-Flash，推理等级 High')
    await trigger.click()
    await compareOrRefreshGolden(TEAM_EXPECTED,
      `## Enabled\n\n${enabled}\n${settings}\n\n## Long effort\n\n${longEffort}\n\n## Disabled\n\n${await trigger.ariaSnapshot()}`, MODE)
  })

  it('updates and clears badges in an already-open page and model menu', async () => {
    const provider = 'live-badge'
    class CatalogAdapter extends LlmAdapter {
      badge: LlmModelBadge | undefined = { text: 'New', tone: 'info' }
      override async listModels(route: string) {
        return [{ provider: route, id: 'live', name: 'Live model', ...(this.badge === undefined ? {} : { badge: this.badge }) }]
      }
      override async *stream(): AsyncIterable<StreamChunk> { throw new Error('catalog-only scenario') }
    }
    const adapter = new CatalogAdapter()
    const unregister = scaffold.ctx.llm.registerAdapter([provider], adapter)
    const trigger = page.getByRole('button', { name: /^选择模型/ })
    try {
      await trigger.click()
      await page.getByRole('menuitem', { name: /^模型/ }).click()
      await page.getByRole('menuitemradio', { name: 'Live model New', exact: true }).click()
      await expect.poll(() => trigger.textContent()).toContain('New Live model')
      await trigger.click()
      await page.getByRole('menuitem', { name: /^模型/ }).click()
      adapter.badge = { text: 'Updated', tone: 'success' }
      scaffold.ctx.emit('llm/models-updated', provider)
      await expect.poll(() => trigger.textContent()).toContain('Updated Live model')
      const updated = page.getByRole('menuitemradio', { name: 'Live model Updated', exact: true })
      await updated.waitFor()
      expect(await updated.locator('[data-tone]').getAttribute('data-tone')).toBe('success')
      adapter.badge = undefined
      scaffold.ctx.emit('llm/models-updated', provider)
      await expect.poll(() => trigger.textContent()).toBe('Live model')
      const cleared = page.getByRole('menuitemradio', { name: 'Live model', exact: true })
      await cleared.waitFor()
      expect(await cleared.locator('[data-tone]').count()).toBe(0)
    } finally {
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await trigger.click()
      await page.getByRole('menuitem', { name: /^模型/ }).click()
      await page.getByRole('menuitemradio', { name: `${NAME} 1017`, exact: true }).click()
      unregister()
    }
  })

  it('ellipsizes long names while keeping badges visible in every placement and both theme palettes', async () => {
    const trigger = page.getByRole('button', { name: /^选择模型/ })
    try {
      await trigger.click()
      await page.getByRole('menuitem', { name: /^模型/ }).click()
      await page.getByRole('menuitemradio', { name: `${LONG_NAME} Preview`, exact: true }).click()
      await expect.poll(() => trigger.textContent()).toBe(`Preview ${LONG_NAME}`)
      const triggerBadge = trigger.getByText('Preview', { exact: true })
      const triggerBox = (await trigger.boundingBox())!
      const triggerBadgeBox = (await triggerBadge.boundingBox())!
      expect(triggerBadgeBox.x).toBeGreaterThanOrEqual(triggerBox.x)
      expect(triggerBadgeBox.x + triggerBadgeBox.width).toBeLessThanOrEqual(triggerBox.x + triggerBox.width)
      const triggerName = trigger.getByText(LONG_NAME, { exact: true })
      expect(await triggerName.evaluate(node => node.scrollWidth > node.clientWidth && getComputedStyle(node).textOverflow === 'ellipsis')).toBe(true)

      await trigger.click()
      await page.getByRole('menuitem', { name: /^智能体团队协作 / }).click()
      await page.getByRole('switch', { name: '开启智能体团队协作' }).click()
      await expect.poll(() => trigger.getAttribute('aria-label')).toBe(`选择模型，当前 ${LONG_NAME} · Team`)
      await trigger.click()
      await page.locator('[data-model-menu]').waitFor({ state: 'hidden' })
      const teamIcon = trigger.locator('svg[data-icon="dsw-icon-agents-outline-regular"]:visible')
      await expect.poll(() => teamIcon.count()).toBe(1)
      expect((await teamIcon.boundingBox())!.width).toBeGreaterThan(0)
      expect((await trigger.boundingBox())!.width).toBeLessThanOrEqual(360)
      expect(await triggerName.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true)
      const teamColor = await teamIcon.evaluate(node => getComputedStyle(node).color)
      const sendColor = await page.getByRole('button', { name: '发送消息', exact: true })
        .evaluate(node => getComputedStyle(node).backgroundColor)
      expect(teamColor).toBe(sendColor)
      const wideIconColors = await trigger.locator('svg[data-icon]:visible').evaluateAll(nodes =>
        nodes.map(node => getComputedStyle(node).color))
      expect(new Set(wideIconColors)).toEqual(new Set([teamColor]))

      await page.setViewportSize({ width: 390, height: 844 })
      await expect.poll(() => triggerName.isVisible()).toBe(false)
      const compactIcon = trigger.locator('svg[data-icon="dsw-icon-agents-outline-regular"]:visible')
      await expect.poll(() => compactIcon.count()).toBe(1)
      expect(await compactIcon.evaluate(node => getComputedStyle(node).color)).toBe(teamColor)
      await trigger.click()
      const current = page.getByRole('menuitem', { name: /^模型/ })
      const rootBadgeBox = (await current.getByText('Preview', { exact: true }).boundingBox())!
      const rootBox = (await current.boundingBox())!
      expect(rootBadgeBox.x).toBeGreaterThanOrEqual(rootBox.x)
      expect(rootBadgeBox.x + rootBadgeBox.width).toBeLessThanOrEqual(rootBox.x + rootBox.width)
      expect(await current.getByText(LONG_NAME, { exact: true }).evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true)
      await current.click()
      const menu = page.getByRole('menu', { name: '模型', exact: true })
      const option = menu.getByRole('menuitemradio', { name: `${LONG_NAME} Preview`, exact: true })
      const badge = option.getByText('Preview', { exact: true })
      const box = await badge.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.x).toBeGreaterThanOrEqual(12)
      expect(box!.x + box!.width).toBeLessThanOrEqual(378)
      expect(await option.getByText(LONG_NAME, { exact: true }).evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true)
      const colors = await badge.evaluate((node) => {
        const body = node.ownerDocument.body
        const previous = body.getAttribute('data-ds-dark-theme')
        try {
          return [false, true].map((dark) => {
            body.toggleAttribute('data-ds-dark-theme', dark)
            const style = getComputedStyle(node)
            return { color: style.color, background: style.backgroundColor }
          })
        } finally {
          if (previous === null) body.removeAttribute('data-ds-dark-theme')
          else body.setAttribute('data-ds-dark-theme', previous)
        }
      })
      expect(colors[0]).not.toEqual(colors[1])
      for (const color of colors) expect(color.color).not.toBe(color.background)
    } finally {
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await page.setViewportSize({ width: 1440, height: 900 })
    }
    expect(tripwire.pageErrors).toEqual([])
  })
})
