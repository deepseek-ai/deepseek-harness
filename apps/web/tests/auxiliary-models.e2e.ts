/** Independent task preferences survive provider replacement, reactivation and shared default edits. */
import { fileURLToPath } from 'node:url'
import { chromium, type Locator } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold, watchConsole, webSnapshotMode } from './scaffold.ts'
import { openSettings, PLUGIN_TOGGLE_SETTLE_MS } from './support.ts'

it.skipIf(webSnapshotMode() === 'record')('edits task models in Plugins and keeps only the shared default in Models', async () => {
  const packages = ['auto-review', 'timeline', 'cot-translation-bundle', 'session-titles-bundle'].map(name => ({
    dir: fileURLToPath(new URL(`../../../packages/experimental/${name}`, import.meta.url)),
    enabled: name !== 'session-titles-bundle',
  }))
  const scaffold = await launchWebScaffold({
    keepSessionTitle: true, profile: { packages },
    replayFixture: fileURLToPath(new URL('./fixtures/model-badge/session.v4.jsonl', import.meta.url)),
    replayProvidersOnly: true,
  })
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 1000 } })
  const choose = async (trigger: Locator, label: string) => {
    await trigger.click()
    await page.getByRole('menuitem', { name: label, exact: true }).click()
  }
  const errors = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl)
  await page.getByRole('button', { name: 'Plugins', exact: true }).click()
  const panel = page.locator('[data-plugin-panel]')
  const settle = { timeout: PLUGIN_TOGGLE_SETTLE_MS }
  const preferences = (ns: string) => {
    const row = scaffold.ctx.settings.describe().find(entry => entry.ns === ns)
    if (!row) throw new Error(`Missing model settings for ${ns}`)
    return { revision: row.revision, value: row.value }
  }
  const shared = () => preferences('auxiliary-model')
  const titles = () => preferences('auxiliary-model-session-title')
  const reviews = () => preferences('auxiliary-model-auto-review')
  const builtin = panel.locator('[data-plugin-item="auxiliary-model:session-title"]')
  const title = panel.locator('[data-plugin-item-detail="auxiliary-model:session-title"] [data-auxiliary-slot="session-title"]')
  const bundle = (name: string) => panel.locator(`[data-plugin-package="@deepseek-ai/dsh-${name}"]`)
  const open = async (name: string, task: string) => {
    await bundle(name).getByRole('button').first().click()
    const tab = panel.locator(`[data-plugin-detail="@deepseek-ai/dsh-${name}"]`).getByRole('tabpanel', { name: 'Settings' })
    const row = tab.locator(`[data-auxiliary-slot="${task}"]`)
    await row.waitFor({ state: 'visible' })
    expect(await tab.locator('[data-auxiliary-slot]').count()).toBe(1)
    return row.locator('button[aria-haspopup="menu"]').first()
  }
  const toggle = async (name: string, enabled: boolean) => {
    await bundle(name).getByRole('button').first().click()
    const control = panel.locator(`[data-plugin-detail="@deepseek-ai/dsh-${name}"]`).getByRole('switch').first()
    await control.click()
    await expect.poll(() => control.getAttribute('aria-checked'), settle).toBe(String(enabled))
  }

  await builtin.getByRole('button', { name: 'Session titles' }).click()
  const initialDefault = shared()
  const initialReview = reviews()
  await choose(title.locator('button[aria-haspopup="menu"]').first(), 'DeepSeek-V4-Flash-Vision-Exp · DeepSeek')
  await choose(title.locator('button[aria-haspopup="menu"]').last(), 'low')
  await expect.poll(() => titles().value, settle).toMatchObject({
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash-vision-exp' }, reasoningEffort: 'low',
  })
  expect(reviews()).toEqual(initialReview)

  await panel.locator('[data-mine-group="experimental"] button[aria-expanded="false"]').click()
  const following = 'experimental-session-titles-bundle'
  await toggle(following, true)
  await builtin.waitFor({ state: 'detached' })
  const allPrompts = await open(following, 'session-title')
  expect(await panel.locator('[data-auxiliary-slot="session-title"]').locator('button[aria-haspopup="menu"]').last().getAttribute('value')).toBe('low')
  await choose(allPrompts, 'Use primary model')
  await expect.poll(() => titles().value, settle).toEqual({ model: 'primary' })
  await toggle(following, false)
  await builtin.getByRole('button').click()
  expect(await title.locator('button[aria-haspopup="menu"]').first().getAttribute('value')).toBe('primary')
  expect(await title.locator('button[aria-haspopup="menu"]').last().getAttribute('value')).toBe('')

  const auto = 'experimental-auto-review'
  const review = await open(auto, 'auto-review')
  expect(await review.getAttribute('value')).toBe('primary')
  const savedTitle = titles()
  await choose(review, 'Use auxiliary model')
  await expect.poll(() => reviews().value, settle).toEqual({ model: 'auxiliary' })
  expect(titles()).toEqual(savedTitle)
  expect(shared()).toEqual(initialDefault)
  await toggle(auto, false)
  await review.waitFor({ state: 'detached' })
  await toggle(auto, true)
  expect(await review.getAttribute('value')).toBe('auxiliary')
  expect(await (await open('timeline', 'timeline-report')).getAttribute('value')).toBe('auxiliary')
  expect(await (await open('experimental-cot-translation-bundle', 'translation')).getAttribute('value')).toBe('auxiliary')

  await openSettings(page, 'en')
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('button', { name: 'Models', exact: true }).click()
  const section = dialog.getByRole('region', { name: 'Auxiliary models' })
  const defaultModel = section.getByLabel('Default auxiliary model', { exact: true })
  expect(await defaultModel.getAttribute('value')).toBe('automatic')
  expect(await section.locator('button[aria-haspopup="menu"]').count()).toBe(2)
  expect(await dialog.locator('[data-auxiliary-slot]').count()).toBe(0)
  await defaultModel.click()
  const automatic = page.getByRole('menuitem', { name: /^Automatic/ })
  expect(await automatic.textContent()).toContain('profile order')
  await page.keyboard.press('Escape')
  expect(await defaultModel.getAttribute('aria-expanded')).toBe('false')
  const savedReview = reviews()
  await choose(defaultModel, 'DeepSeek-V4-Flash-Vision-Exp · DeepSeek')
  await expect.poll(() => shared().value, settle).toMatchObject({
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash-vision-exp' },
  })
  expect(titles()).toEqual(savedTitle)
  expect(reviews()).toEqual(savedReview)
  expect(errors.warnings).toEqual([])
  expect(errors.pageErrors).toEqual([])
})
