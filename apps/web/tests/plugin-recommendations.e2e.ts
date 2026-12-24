/** Replay model output through the shipped Web profile and decide the real card its action-card block offers. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { CONNECTOR_BUNDLES } from '@deepseek-ai/dsh-official-bundles'
import type {} from '@deepseek-ai/dsh-plugin-manager'
import type {} from '@deepseek-ai/dsh-skill'
import {
  acknowledgeReloadConnectionLoss, assertFixtureInventory, captureStableAria, compareOrRefreshGolden,
  fixtureUserPrompts, launchWebScaffold, watchConsole, type WebScaffold,
} from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage } from './support.ts'

const directory = fileURLToPath(new URL('../../../snapshots/web/plugin-recommendations', import.meta.url))
const fixture = join(directory, 'session.v4.jsonl')
const voiceBundle = '@deepseek-ai/dsh-experimental-voice-input-bundle'

describe('official plugin recommendation in a conversation', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let restoreCatalog: (() => void) | undefined

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ replayFixture: fixture, compareReplaySession: true,
      actionCards: true,
    })
    // The recorded conversation exercises voice input; unrelated installed plugins vary by Host.
    // Keep the real inventory read so accidental enablement still changes the observed selection.
    const listBundles = scaffold.ctx.pluginManager.listBundles.bind(scaffold.ctx.pluginManager)
    const catalog = vi.spyOn(scaffold.ctx.pluginManager, 'listBundles')
      .mockImplementation(async (options?: Parameters<typeof listBundles>[0]) =>
        (await listBundles(options)).filter(bundle => bundle.name === voiceBundle))
    restoreCatalog = () => { catalog.mockRestore() }
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
  })

  afterAll(async () => {
    try { await browser?.close() } finally {
      try { await scaffold?.close() } finally { restoreCatalog?.() }
    }
  })

  it('offers one card below the answer and keeps it dismissed after reload', async () => {
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
    const input = page.locator('[data-composer-input]').first()
    const settled = scaffold.whenTurnSettled()
    const prompts = fixtureUserPrompts(await readFile(fixture, 'utf8'))
    await input.fill(prompts[0]!)
    await input.press('Enter')
    await settled
    const card = page.locator('[data-action-card]')
    await card.waitFor({ state: 'visible' })
    expect(await card.count()).toBe(1)
    expect(await page.locator('[data-turn-tail] [data-action-card][data-action="enable_official_plugin"]').count()).toBe(1)
    const answer = page.getByText('Voice input transcribes your recordings locally into the composer. You can enable it below.', { exact: true })
    const answerBox = await answer.boundingBox()
    const cardBox = await card.boundingBox()
    expect(answerBox).not.toBeNull()
    expect(cardBox!.y).toBeGreaterThanOrEqual(answerBox!.y + answerBox!.height)
    expect(await card.evaluate((element) => {
      const tail = element.closest('[data-turn-tail]')!
      const actions = tail.querySelector(':scope > [data-clock="end"]')!
      const gap = () => actions.getBoundingClientRect().top - element.getBoundingClientRect().bottom
      const { marginTop, marginBottom } = getComputedStyle(element)
      const actionsGap = gap()
      const other = document.createElement('div')
      other.setAttribute('data-slot-item', '')
      other.style.display = 'contents'
      const group = document.createElement('div')
      group.setAttribute('data-turn-card', '')
      other.append(group)
      const seat = element.closest('[data-slot-item]')!
      seat.before(other)
      const mixedGap = gap()
      seat.after(other)
      const between = group.getBoundingClientRect().top - element.getBoundingClientRect().bottom
      const lastGap = actions.getBoundingClientRect().top - group.getBoundingClientRect().bottom
      other.remove()
      return { marginTop, marginBottom, actionsGap, mixedGap, between, lastGap }
    })).toEqual({ marginTop: '0px', marginBottom: '0px', actionsGap: 20, mixedGap: 20, between: 10, lastGap: 20 })
    // The answer's action-card block stays hidden; only the card below shows its proposal.
    expect(await page.getByText('enable_official_plugin').count()).toBe(0)
    expect(await page.locator('.md-code-block').count()).toBe(0)
    await card.getByText('Voice input', { exact: true }).waitFor()
    expect(await card.getByRole('button', { name: 'Enable', exact: true }).isEnabled()).toBe(true)
    expect((await scaffold.ctx.pluginManager.listBundles()).find(bundle => bundle.name === voiceBundle)?.enabled).toBe(false)
    await compareOrRefreshGolden(join(directory, 'offered.expected.md'), await captureStableAria(page, '[data-action-card]', scaffold.workspaceCwd), scaffold.mode)
    await page.setViewportSize({ width: 620, height: 900 })
    expect(await card.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    expect(await card.locator('header').count()).toBe(0)
    await card.getByRole('button', { name: 'Not now', exact: true }).click()
    await expect.poll(() => card.getByRole('button').count()).toBe(1)
    const warnings = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    await card.getByRole('button', { name: 'View details: Voice input', exact: true }).waitFor()
    acknowledgeReloadConnectionLoss(tripwire, warnings)
    expect(await card.count()).toBe(1)
    expect(await card.getByRole('button').count()).toBe(1)
    expect(await card.getByRole('status').count()).toBe(0)
    expect((await scaffold.ctx.pluginManager.listBundles()).find(bundle => bundle.name === voiceBundle)?.enabled).toBe(false)
    await compareOrRefreshGolden(join(directory, 'dismissed.expected.md'), await captureStableAria(page, '[data-action-card]', scaffold.workspaceCwd), scaffold.mode)
    const statusSettled = scaffold.whenTurnSettled()
    await input.fill(prompts[1]!)
    await input.press('Enter')
    await statusSettled
    await page.getByText('Voice input is not enabled: you dismissed the card.', { exact: true }).waitFor()
    expect(await card.count()).toBe(1)
    // The card padding is part of the details target.
    await card.click({ position: { x: 12, y: 12 } })
    await page.locator(`[data-plugin-detail="${voiceBundle}"]`).waitFor({ state: 'visible' })
    expect((await scaffold.ctx.pluginManager.listBundles()).find(bundle => bundle.name === voiceBundle)?.enabled).toBe(false)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
    if (scaffold.mode === 'replay') await assertFixtureInventory(directory, [
      'session.v4.jsonl', 'offered.expected.md', 'dismissed.expected.md',
    ])
  })

  it('names for the model only plugins that have an entry in Plugins', async () => {
    // The conversation above narrows the listing to its one plugin; the catalogs and the page read the whole one here.
    restoreCatalog?.()
    const connectors: readonly string[] = CONNECTOR_BUNDLES
    const cataloged: Record<string, string[]> = {}
    for (const [skill, heading] of [
      ['official-plugins', '## Official plugins'], ['personalized-pages', '## Existing capabilities to check against this page plan'],
    ] as const) {
      const definition = await scaffold.ctx.skills.get(skill)
      const entries = JSON.parse(definition!.content.split(`${heading}\n\n`)[1]!) as { name: string }[]
      // A connector the profile lacks is installed from its card, so Plugins lists it only afterwards.
      cataloged[skill] = entries.map(entry => entry.name).filter(name => !connectors.includes(name))
      expect(cataloged[skill]).toContain(voiceBundle)
    }
    const plugins = await newEnglishPage(browser)
    onTestFinished(() => plugins.close())
    const tripwire = watchConsole(plugins)
    await plugins.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await plugins.getByRole('navigation', { name: 'Global panels' }).getByRole('button', { name: 'Plugins', exact: true }).click()
    const experimental = plugins.locator('[data-plugin-panel] [data-mine-group="experimental"]')
    await experimental.getByRole('button', { name: /^Show \d+ more$/ }).click()
    const listed = await plugins.locator('[data-plugin-panel] [data-plugin-package]')
      .evaluateAll(rows => rows.map(row => row.getAttribute('data-plugin-package')))
    for (const names of Object.values(cataloged)) expect(names.filter(name => !listed.includes(name))).toEqual([])
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })
})
