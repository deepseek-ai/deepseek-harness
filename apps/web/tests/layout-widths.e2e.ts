/** Saved sidebar and right panel widths across a reload in the shipped Web composition. */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from 'playwright'
import { expect, it } from 'vitest'
import { acknowledgeReloadConnectionLoss, launchWebScaffold, seedSession, watchConsole } from './scaffold.ts'

const SEED = fileURLToPath(new URL('../../../snapshots/web/seeded-history/session.v3.jsonl', import.meta.url))

/** Rendered widths of the sidebar and right columns. */
async function widths(page: Page): Promise<{ sidebar: number; rightbar: number }> {
  return page.evaluate(() => ({
    sidebar: document.querySelector('[data-slot="sidebar"]')!.parentElement!.getBoundingClientRect().width,
    rightbar: document.querySelector('[data-rightbar-col]')!.getBoundingClientRect().width,
  }))
}

/** Drag one frame resize handle horizontally by `dx` px. */
async function drag(page: Page, side: 'sidebar' | 'rightbar', dx: number): Promise<void> {
  const box = await page.locator(`[data-side="${side}"]`).boundingBox()
  if (box === null) throw new Error(`the ${side} handle is not rendered`)
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y, { steps: 8 })
  await page.mouse.up()
}

/** Open the right panel unless the Session already shows it. */
async function openRightPanel(page: Page): Promise<void> {
  if (await page.locator('[data-side="rightbar"]').count() > 0) return
  await page.locator('[data-sidebar-right-expand]').click()
  await page.locator('[data-side="rightbar"]').waitFor()
}

/** Open the seeded Session, whose header carries the right panel's expand control. */
async function openSession(page: Page): Promise<void> {
  await page.locator('[role="treeitem"]').first().click()
  await page.locator('[role="treeitem"]').nth(1).click()
  await page.locator('[data-sidebar-right-expand], [data-side="rightbar"]').first().waitFor()
}

it('restores dragged sidebar and right panel widths after a reload', async () => {
  const scaffold = await launchWebScaffold({
    extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
  })
  try {
    await seedSession(scaffold, await readFile(SEED, 'utf8'), 'layout-widths')
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ viewport: { width: 1680, height: 900 }, locale: 'en-US' })
      const console = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl)
      await openSession(page)
      await expect.poll(async () => (await widths(page)).sidebar).toBe(280)
      await drag(page, 'sidebar', 80)
      await expect.poll(async () => (await widths(page)).sidebar).toBe(360)
      await openRightPanel(page)
      // The first opening takes 45% of the 1680px frame.
      await expect.poll(async () => (await widths(page)).rightbar).toBe(756)
      // The handle sits on the panel's left edge, so widening drags left.
      await drag(page, 'rightbar', -100)
      await expect.poll(async () => (await widths(page)).rightbar).toBe(856)

      const warningStart = console.warnings.length
      await page.reload({ waitUntil: 'load' })
      acknowledgeReloadConnectionLoss(console, warningStart)
      // The reload reopens the current Session with its right panel expanded.
      await page.locator('[data-side="rightbar"]').waitFor()
      await expect.poll(async () => (await widths(page)).sidebar).toBe(360)
      await expect.poll(async () => (await widths(page)).rightbar).toBe(856)
      expect(console.pageErrors).toEqual([])
      expect(console.warnings).toEqual([])
    } finally { await browser.close() }
  } finally { await scaffold.close() }
})
