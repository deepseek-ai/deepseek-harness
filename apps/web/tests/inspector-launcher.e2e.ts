/** The Inspector's floating launcher, dragged in the shipped Web composition with the optional Inspector bundle. */
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import { expect, it, onTestFailed, onTestFinished } from 'vitest'
import { isDraggableAt } from '@deepseek-ai/dsh-client-web/src/window-drag/regions.ts'
import { launchWebScaffold, watchConsole, type WebScaffold } from './scaffold.ts'
import { collectWindowSurface, saveFailureShot } from './support.ts'

const bundle = fileURLToPath(new URL('../../../packages/experimental/inspector-profile', import.meta.url))

it('drags the launcher, keeps its place across a reload, and holds it inside a smaller window', async () => {
  const resources: { scaffold?: WebScaffold; browser?: Browser } = {}
  onTestFinished(async () => {
    try { await resources.browser?.close() } finally { await resources.scaffold?.close() }
  })
  const scaffold = await launchWebScaffold({
    profile: { packages: [{ dir: bundle, enabled: true }], hmr: false },
    extraOverlayPath: [
      fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
      fileURLToPath(new URL('./fixtures/inspector-launcher.patch.yml', import.meta.url)),
    ],
  })
  resources.scaffold = scaffold
  const browser = await chromium.launch()
  resources.browser = browser
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } })
  const tripwire = watchConsole(page)
  onTestFailed(() => saveFailureShot(page, 'web-e2e-inspector-launcher'))
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  const launcher = page.getByRole('button', { name: 'NodeJS inspector and Host CPU captures', exact: true })
  const menu = page.getByRole('menu')
  await launcher.waitFor()
  /** The launcher's top left corner in the viewport. */
  const corner = async (): Promise<[number, number]> => {
    const box = (await launcher.boundingBox())!
    return [box.x, box.y]
  }
  /** Press the launcher's centre and release the pointer at a viewport point. */
  const drag = async (x: number, y: number): Promise<void> => {
    const box = (await launcher.boundingBox())!
    await page.mouse.move(box.x + 17, box.y + 17)
    await page.mouse.down()
    await page.mouse.move(x, y, { steps: 5 })
    await page.mouse.up()
  }
  expect(await corner()).toEqual([1390, 850])

  // The tooltip leaves when the drag starts, and the release does not open the list.
  await page.mouse.move(1407, 867)
  await page.getByRole('tooltip').waitFor()
  await page.mouse.down()
  await page.mouse.move(1007, 567, { steps: 5 })
  await expect.poll(corner).toEqual([990, 550])
  expect(await page.getByRole('tooltip').count()).toBe(0)
  await page.mouse.up()
  expect(await corner()).toEqual([990, 550])
  expect(await launcher.getAttribute('aria-expanded')).toBe('false')
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('')

  // A press released in place opens the list beside the moved launcher; the open list follows a drag.
  /** The right and bottom edges of the open list. */
  const listEdges = async (): Promise<[number, number]> => {
    const box = (await menu.boundingBox())!
    return [Math.round(box.x + box.width), Math.round(box.y + box.height)]
  }
  await launcher.click()
  await menu.waitFor()
  expect(await listEdges()).toEqual([1024, 546])
  await drag(1107, 667)
  await expect.poll(corner).toEqual([1090, 650])
  await expect.poll(listEdges).toEqual([1124, 646])
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'detached' })

  // Past the top left corner the launcher stops at the viewport margin, where the list opens below it.
  await drag(2, 2)
  await expect.poll(corner).toEqual([16, 16])
  await launcher.click()
  await menu.waitFor()
  const below = (await menu.boundingBox())!
  expect(below.x).toBeGreaterThanOrEqual(12)
  expect(below.y).toBeGreaterThanOrEqual(50)
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'detached' })

  await page.reload({ waitUntil: 'load' })
  await launcher.waitFor()
  expect(await corner()).toEqual([16, 16])
  // The stored distance from the right and bottom edges exceeds a smaller window, which keeps the margin.
  await page.setViewportSize({ width: 900, height: 600 })
  await expect.poll(corner).toEqual([16, 16])
  await drag(600, 300)
  await expect.poll(corner).toEqual([583, 283])
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect.poll(corner).toEqual([1123, 583])
  await page.setViewportSize({ width: 300, height: 200 })
  await expect.poll(corner).toEqual([16, 16])

  // Windows desktop: the launcher stays below the caption row.
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-windows-titlebar', '')
    document.documentElement.style.setProperty('--dsh-windows-titlebar-height', '40px')
  })
  await drag(700, 2)
  await expect.poll(corner).toEqual([683, 56])
  await page.evaluate(() => {
    document.documentElement.removeAttribute('data-windows-titlebar')
    document.documentElement.style.removeProperty('--dsh-windows-titlebar-height')
  })
  await expect.poll(corner).toEqual([683, 16])

  // macOS desktop: parked on a window drag row, the launcher takes the press and the row beside it drags the window.
  await page.evaluate(() => { document.documentElement.setAttribute('data-platform', 'darwin') })
  const row = (await page.locator('header[data-window-drag]').boundingBox())!
  await drag(row.x + row.width / 2, row.y + row.height / 2)
  const [left, top] = await corner()
  /** Whether a press at `x`, 4px below the launcher's top edge, would drag the window. */
  const dragsWindow = async (x: number): Promise<boolean> => isDraggableAt((await collectWindowSurface(page)).regions, x, top + 4)
  expect(top + 4).toBeLessThan(row.y + row.height)
  expect(await dragsWindow(left + 17)).toBe(false)
  expect(await dragsWindow(left + 80)).toBe(true)
  // Electron collects the boxes again only when a computed region changes: a press withdraws the launcher's box.
  await page.mouse.move(left + 17, top + 17)
  await page.mouse.down()
  expect(await dragsWindow(left + 17)).toBe(true)
  await page.mouse.up()
  expect(await dragsWindow(left + 17)).toBe(false)
  expect(tripwire.pageErrors).toEqual([])
})
