/** The Auto mode bundle page edits the review configuration of a real profile through the Host settings service. */
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import {
  captureStableAria, compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, saveFailureShot, writeComposerDraft } from './support.ts'
import { captureAutoReviewState } from './auto-review-fixture.ts'

const BUNDLE = fileURLToPath(new URL('../../../packages/experimental/auto-review', import.meta.url))
const FIXTURE = fileURLToPath(new URL('./fixtures/auto-review-settings/session.v4.jsonl', import.meta.url))
const EXPECTED = fileURLToPath(new URL('./expected/auto-review-settings/settings.expected.md', import.meta.url))
const MODE = webSnapshotMode()
const PROVIDER = 'review-lab'
/** The optional denial rules of a profile that never set them. */
const RULES_OFF = { denyPotentialHarm: false, denyForbidden: false, denyUnrequested: false, denySecretReads: false }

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

  it('offers the review model, safe-call and tool-result switches, and denial rules of a profile that never set them', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-auto-review-settings'))
    // A model that was never set is absent from the Host form; the page shows it as the session model.
    expect(configured()).toEqual({ safeCalls: true, omitToolResults: false, ...RULES_OFF, skipConfirmation: false })
    const section = page.locator('[data-auto-review-settings]')
    const model = section.getByRole('button', { name: 'Review model', exact: true })
    await expect.poll(() => model.textContent(), { timeout: 15_000 }).toBe('Same as conversation')
    expect(await section.getByLabel('Max output tokens', { exact: true }).count()).toBe(0)
    expect(await section.getByRole('switch', { name: 'Allow safe calls without review', exact: true }).getAttribute('aria-checked')).toBe('true')
    expect(await section.getByRole('switch', { name: 'Review without tool results', exact: true }).getAttribute('aria-checked')).toBe('false')
    expect(await section.getByRole('switch', { name: 'Don’t remind before switching to Auto', exact: true }).getAttribute('aria-checked')).toBe('false')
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


    // The unstable rules start folded.
    const rules = section.getByRole('button', { name: /^Stricter rules/u })
    expect(await rules.getAttribute('aria-expanded')).toBe('false')
    await rules.click()
    await section.getByRole('switch', { name: 'Reject calls against your instructions', exact: true }).click()
    await expect.poll(configured).toMatchObject({ denyForbidden: true })

    // Rejecting calls that may read sensitive information holds the safe-call switch off without changing its stored value.
    const safe = section.getByRole('switch', { name: 'Allow safe calls without review', exact: true })
    const secrets = section.getByRole('switch', { name: 'Reject calls that may read sensitive information', exact: true })
    await secrets.click()
    await expect.poll(configured).toMatchObject({ denySecretReads: true, safeCalls: true })
    await expect.poll(() => safe.getAttribute('aria-checked')).toBe('false')
    expect(await safe.isDisabled()).toBe(true)
    await captureAutoReviewState(page, 'settings-secret-reads')
    await secrets.click()
    await expect.poll(() => safe.isDisabled()).toBe(false)
    expect(await safe.getAttribute('aria-checked')).toBe('true')

    await safe.click()
    await expect.poll(configured).toMatchObject({ safeCalls: false })

    await section.getByRole('switch', { name: 'Review without tool results', exact: true }).click()
    await expect.poll(configured).toMatchObject({ omitToolResults: true })

    await section.getByRole('switch', { name: 'Don’t remind before switching to Auto', exact: true }).click()
    await expect.poll(configured).toMatchObject({ skipConfirmation: true })

    await model.click()
    await page.getByRole('menuitem', { name: 'Same as conversation', exact: true }).click()
    await expect.poll(configured).toEqual({
      model: null, safeCalls: false, omitToolResults: true, ...RULES_OFF, denyForbidden: true,
      skipConfirmation: true,
    })
    await expect.poll(() => model.textContent()).toBe('Same as conversation')
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 60_000)

  it('turns the switch back on from the Auto confirmation, after which Auto switches without it', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-auto-review-dont-remind'))
    const skip = page.locator('[data-auto-review-settings]')
      .getByRole('switch', { name: 'Don’t remind before switching to Auto', exact: true })
    await skip.click()
    await expect.poll(configured).toMatchObject({ skipConfirmation: false })

    await connectFreshWorkspace(page, scaffold.workspaceCwd)
    const access = page.locator('button[aria-label^="Access mode"]').first()
    await access.waitFor({ timeout: 10_000 })
    await access.click()
    await page.getByRole('menu').getByRole('menuitem', { name: 'Auto EXP' }).click()
    const dialog = page.getByRole('dialog', { name: 'Enable Auto permission (experimental)?' })
    await dialog.waitFor({ timeout: 10_000 })
    await dialog.getByRole('checkbox', { name: 'Don’t remind me next time' }).check()
    await captureAutoReviewState(page, 'confirmation-dont-remind')
    await dialog.getByRole('checkbox', { name: 'I understand and want to continue' }).check()
    await dialog.getByRole('button', { name: 'Enable Auto' }).click()
    await expect.poll(() => access.getAttribute('aria-label'), { timeout: 10_000 }).toBe('Access mode, current: Auto')
    await expect.poll(configured).toMatchObject({ skipConfirmation: true })

    const input = page.locator('[data-composer-input]').first()
    await writeComposerDraft(page, input, '/permission workspace-write')
    await input.press('Enter')
    await expect.poll(() => access.getAttribute('aria-label'), { timeout: 10_000 }).toBe('Access mode, current: Workspace Write')
    await access.click()
    await page.getByRole('menu').getByRole('menuitem', { name: 'Auto EXP' }).click()
    await expect.poll(() => access.getAttribute('aria-label'), { timeout: 10_000 }).toBe('Access mode, current: Auto')
    expect(await page.getByRole('dialog').count()).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)
})
