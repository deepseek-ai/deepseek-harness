/** Real external settings plugins keep their internal lines and get one line between two registrations. */
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { chromium, type Locator, type Page } from 'playwright'
import { expect, it, onTestFailed, onTestFinished } from 'vitest'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { openSettings, saveFailureShot } from './support.ts'

const FIXTURES = fileURLToPath(new URL('./fixtures/plugins/', import.meta.url))
const CASES = [
  { fixture: 'legacy', slot: 'settings.general.item' },
  { fixture: 'grouped', slot: 'settings.general.group.notifications.item' },
  { fixture: 'custom', slot: 'settings.general.group.repro.item' },
] as const

async function setTheme(page: Page, colorScheme: 'dark' | 'light') {
  await page.emulateMedia({ colorScheme })
  await expect.poll(() => page.locator('body').evaluate(element => element.hasAttribute('data-ds-dark-theme')))
    .toBe(colorScheme === 'dark')
}

/**
 * Assert one line between each two adjacent rows of a card, none above the first row and none below the last.
 * Rows and card have no other vertical space between them, so its height is the line, whichever element draws it.
 */
async function assertLines(outlet: Locator, hairline: string) {
  const { above, between, below } = await outlet.evaluate((element) => {
    const inside = (box: Element) => {
      const { top, bottom } = box.getBoundingClientRect()
      const style = getComputedStyle(box)
      return { top: top + Number.parseFloat(style.borderTopWidth), bottom: bottom - Number.parseFloat(style.borderBottomWidth) }
    }
    const height = (from: number, to: number) => `${String(Math.round((to - from) * 100) / 100)}px`
    const card = inside(element.parentElement!.parentElement!.parentElement!)
    const rows = [...element.querySelectorAll(':scope > [data-slot-item] > *')].map(inside)
    return {
      above: height(card.top, rows[0]!.top),
      between: rows.slice(1).map((row, index) => height(rows[index]!.bottom, row.top)),
      below: height(rows.at(-1)!.bottom, card.bottom),
    }
  })
  expect({ above, below }).toEqual({ above: '0px', below: '0px' })
  expect(between).toEqual(between.map(() => hairline))
}

async function assertBuiltInCardEdges(settings: Locator, hairline: string) {
  // The default composition registers two Data management rows, Session-log upload and the DeepSeek chat import,
  // and one Updates row.
  for (const [group, registrations] of [['data', 2], ['updates', 1]] as const) {
    const outlet = settings.locator(`[data-slot="settings.general.group.${group}.item"]`)
    const roots = outlet.locator(':scope > [data-slot-item] > *')
    await roots.last().waitFor()
    expect(await roots.count()).toBe(registrations)
    await assertLines(outlet, hairline)
    expect(await outlet.evaluate(element => getComputedStyle(element.parentElement!.parentElement!.parentElement!).borderBottomWidth))
      .toBe(hairline)
  }
}

for (const { fixture, slot } of CASES) {
  it(`draws one line between registrations in ${slot} across themes, null output and Loader removal`, async () => {
    const scaffold = await launchWebScaffold({
      extraInstallAnchors: [join(FIXTURES, `fixture-settings-slots-${fixture}`, 'package.json')],
    })
    onTestFinished(() => scaffold.close())
    const entryId = await scaffold.ctx.loader.create({ name: `@fixture/settings-slots-${fixture}` })
    const browser = await chromium.launch()
    onTestFinished(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: 'en-US' })
    const tripwire = watchConsole(page)
    onTestFailed(() => saveFailureShot(page, `web-e2e-settings-dividers-${fixture}`))
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await openSettings(page, 'en')
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    await settings.getByRole('button', { name: 'General', exact: true }).click()
    const outlet = settings.locator(`[data-slot="${slot}"]`)
    const row = (id: string) => outlet.locator(`[data-slot-repro-row="${id}"]`)
    await row('bordered').waitFor()
    expect(await outlet.locator(':scope > [data-slot-item]').count()).toBeGreaterThanOrEqual(6)
    expect(await outlet.locator(':scope > [data-slot-item]:empty').count()).toBe(3)
    expect(await outlet.locator('[data-slot-repro-row]').evaluateAll(elements => elements.map(element => element.getAttribute('data-slot-repro-row'))))
      .toEqual(['single', 'pairA', 'pairB', 'bordered'])
    expect(await row('pairA').locator('..').evaluate(element => [...element.children].map(child => child.getAttribute('data-slot-repro-row'))))
      .toEqual(['pairA', 'pairB'])

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme)
      // Chromium can quantize the fixture's declared 0.5px internal line to one CSS pixel.
      const hairline = await row('pairB').evaluate(element => getComputedStyle(element).borderTopWidth)
      expect(['0.5px', '1px']).toContain(hairline)
      await assertLines(outlet, hairline)
      await assertBuiltInCardEdges(settings, hairline)
    }

    await row('bordered').getByRole('checkbox').click()
    await row('bordered').waitFor({ state: 'detached' })
    await expect.poll(() => outlet.locator(':scope > [data-slot-item]:empty').count()).toBe(4)
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme)
      const hairline = await row('pairB').evaluate(element => getComputedStyle(element).borderTopWidth)
      expect(['0.5px', '1px']).toContain(hairline)
      await assertLines(outlet, hairline)
    }

    scaffold.ctx.loader.remove(entryId)
    await expect.poll(() => settings.locator('[data-slot-repro-row]').count()).toBe(0)
    if (fixture === 'custom') {
      await expect.poll(() => settings.getByRole('heading', { name: 'Plugin divider experiment', exact: true }).count()).toBe(0)
      await expect.poll(() => outlet.count()).toBe(0)
    } else {
      expect(await outlet.count()).toBe(1)
      expect(await outlet.locator(':scope > [data-slot-item]:empty').count()).toBe(0)
    }
    expect(tripwire.pageErrors).toEqual([])
  })
}
