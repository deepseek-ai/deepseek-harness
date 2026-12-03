/** The Auto mode bundle page edits the review configuration of a real profile through the Host settings service. */
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import {
  captureStableAria, compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'
import { captureAutoReviewState } from './auto-review-fixture.ts'

const BUNDLE = fileURLToPath(new URL('../../../packages/experimental/auto-review', import.meta.url))
const FIXTURE = fileURLToPath(new URL('./fixtures/auto-review-settings/session.v4.jsonl', import.meta.url))
const EXPECTED = fileURLToPath(new URL('./expected/auto-review-settings/settings.expected.md', import.meta.url))
const MODE = webSnapshotMode()
const PROVIDER = 'review-lab'

describe.skipIf(MODE === 'record')('web e2e: Auto mode settings', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  /** The live fields the Host reports for the `auto-review` row. */
  const configured = (): unknown => scaffold.ctx.settings.describe().find(row => row.ns === 'auto-review')?.value

  beforeAll(async () => {
    scaffold = await launchWebScaffold({
      profile: { packages: [{ dir: BUNDLE, enabled: true }] },
      replayFixture: FIXTURE,
      replayProvidersOnly: true,
      replayProviders: [{ id: PROVIDER, name: 'Review Lab', models: [
        { id: 'fast', name: 'Fast reviewer' },
        { id: 'careful', name: 'Careful reviewer' },
      ] }],
    })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.getByRole('button', { name: 'Plugins', exact: true }).click()
    await page.getByRole('button', { name: 'View Auto permission mode', exact: true }).click()
  }, 120_000)

  afterAll(async () => {
    try { await browser?.close() } finally { await scaffold?.close() }
  })

  it('offers the review model and the safe-call and tool-result switches of a profile that never set them', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-auto-review-settings'))
    // A model that was never set is absent from the Host form; the page shows it as the session model.
    expect(configured()).toEqual({ safeCalls: true, omitToolResults: false })
    const section = page.locator('[data-auto-review-settings]')
    const model = section.getByRole('button', { name: 'Review model', exact: true })
    await expect.poll(() => model.textContent(), { timeout: 15_000 }).toBe('Same as conversation')
    expect(await section.getByLabel('Max output tokens', { exact: true }).count()).toBe(0)
    // The session model brings its own effort.
    expect(await section.getByRole('button', { name: 'Reasoning effort', exact: true }).count()).toBe(0)
    expect(await section.getByRole('switch', { name: 'Allow safe calls without review', exact: true }).getAttribute('aria-checked')).toBe('true')
    expect(await section.getByRole('switch', { name: 'Review without tool results', exact: true }).getAttribute('aria-checked')).toBe('false')
    await captureAutoReviewState(page, 'settings')
    await compareOrRefreshGolden(EXPECTED, await captureStableAria(page, '[data-auto-review-settings]', scaffold.workspaceCwd), MODE)
  }, 60_000)

  it('saves each field to the profile as it changes', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-auto-review-settings-save'))
    const section = page.locator('[data-auto-review-settings]')
    const model = section.getByRole('button', { name: 'Review model', exact: true })
    await model.click()
    await captureAutoReviewState(page, 'settings-model-menu')
    await page.getByRole('menuitem', { name: 'Careful reviewer', exact: true }).click()
    await expect.poll(configured).toMatchObject({ model: { provider: PROVIDER, model: 'careful' } })
    await expect.poll(() => model.textContent()).toBe('Careful reviewer')
    // The catalog lists no reasoning efforts for this model.
    expect(await section.getByRole('button', { name: 'Reasoning effort', exact: true }).count()).toBe(0)

    const safe = section.getByRole('switch', { name: 'Allow safe calls without review', exact: true })
    await safe.click()
    await expect.poll(configured).toMatchObject({ safeCalls: false })

    await section.getByRole('switch', { name: 'Review without tool results', exact: true }).click()
    await expect.poll(configured).toMatchObject({ omitToolResults: true })

    await model.click()
    await page.getByRole('menuitem', { name: 'Same as conversation', exact: true }).click()
    await expect.poll(configured).toEqual({
      model: null, safeCalls: false, omitToolResults: true,
    })
    await expect.poll(() => model.textContent()).toBe('Same as conversation')
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 60_000)
})
