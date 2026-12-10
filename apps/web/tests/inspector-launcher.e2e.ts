/** The Inspector's floating launcher, dragged in the shipped Web composition with the optional Inspector bundle. */
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Locator } from 'playwright'
import { afterAll, beforeAll, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { isDraggableAt } from '@deepseek-ai/dsh-client-web/src/window-drag/regions.ts'
import { launchWebScaffold, watchConsole, type WebScaffold } from './scaffold.ts'
import { collectWindowSurface, saveFailureShot } from './support.ts'

const bundle = fileURLToPath(new URL('../../../packages/experimental/inspector-profile', import.meta.url))
const LAUNCHER = 'NodeJS inspector and Host CPU captures'

let browser: Browser | undefined
let scaffold: WebScaffold | undefined

beforeAll(async () => {
  scaffold = await launchWebScaffold({
    profile: { packages: [{ dir: bundle, enabled: true }], hmr: false },
    extraOverlayPath: [
      fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
      fileURLToPath(new URL('./fixtures/inspector-launcher.patch.yml', import.meta.url)),
    ],
  })
  browser = await chromium.launch()
})

afterAll(async () => {
  try { await browser?.close() } finally { await scaffold?.close() }
})

/** The top left corner of an element in the viewport. */
async function cornerOf(element: Locator): Promise<[number, number]> {
  const box = (await element.boundingBox())!
  return [box.x, box.y]
}

it('drags the launcher, keeps its place across a reload, and holds it inside a smaller window', async () => {
  const page = await browser!.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } })
  onTestFinished(() => page.close())
  const tripwire = watchConsole(page)
  onTestFailed(() => saveFailureShot(page, 'web-e2e-inspector-launcher'))
  await page.goto(scaffold!.authenticatedUrl, { waitUntil: 'load' })
  const launcher = page.getByRole('button', { name: LAUNCHER, exact: true })
  const menu = page.getByRole('menu')
  await launcher.waitFor()
  const corner = (): Promise<[number, number]> => cornerOf(launcher)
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

it('drags the launcher by touch in a phone viewport, where a tap still opens the list', async () => {
  const page = await browser!.newPage({ locale: 'en-US', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  onTestFinished(() => page.close())
  const tripwire = watchConsole(page)
  onTestFailed(() => saveFailureShot(page, 'web-e2e-inspector-launcher-touch'))
  await page.goto(scaffold!.authenticatedUrl, { waitUntil: 'load' })
  const launcher = page.getByRole('button', { name: LAUNCHER, exact: true })
  const menu = page.getByRole('menu')
  await launcher.waitFor()
  const corner = (): Promise<[number, number]> => cornerOf(launcher)
  const session = await page.context().newCDPSession(page)
  /** Place, move, or lift one finger; no point lifts it. */
  const touch = async (type: 'touchStart' | 'touchMove' | 'touchEnd', point?: { x: number; y: number }): Promise<void> => {
    await session.send('Input.dispatchTouchEvent', { type, touchPoints: point === undefined ? [] : [point] })
  }
  /** Put one finger on the launcher's centre, move it to a viewport point, rest it there, and lift it. */
  const swipe = async (x: number, y: number): Promise<void> => {
    const box = (await launcher.boundingBox())!
    const from = { x: box.x + 17, y: box.y + 17 }
    await touch('touchStart', from)
    for (let step = 1; step <= 5; step += 1) {
      await touch('touchMove', { x: from.x + (x - from.x) * step / 5, y: from.y + (y - from.y) * step / 5 })
    }
    // A finger that rests before it lifts ends the gesture without a fling, which would suppress the next tap.
    await page.waitForTimeout(150)
    await touch('touchEnd')
  }
  try {
    expect(await corner()).toEqual([340, 794])

    // A tap opens the list above the launcher, inside the viewport, and shows no tooltip.
    await launcher.tap()
    await menu.waitFor()
    const list = (await menu.boundingBox())!
    expect(list.x).toBeGreaterThanOrEqual(12)
    expect(list.x + list.width).toBeLessThanOrEqual(378)
    expect(list.y + list.height).toBeCloseTo(790, 0)
    expect(await page.getByRole('tooltip').count()).toBe(0)
    // A finger that slides 6px during a tap still taps: the list closes and the launcher stays.
    await touch('touchStart', { x: 357, y: 811 })
    await touch('touchMove', { x: 351, y: 811 })
    await touch('touchEnd')
    await menu.waitFor({ state: 'detached' })
    expect(await corner()).toEqual([340, 794])

    // Lifting the finger after a drag opens no list; the next tap does.
    await swipe(197, 431)
    await expect.poll(corner).toEqual([180, 414])
    expect(await launcher.getAttribute('aria-expanded')).toBe('false')
    await launcher.tap()
    await menu.waitFor()
    await launcher.tap()
    await menu.waitFor({ state: 'detached' })

    await page.reload({ waitUntil: 'load' })
    await launcher.waitFor()
    expect(await corner()).toEqual([180, 414])
    // A finger lifted at the viewport's corner leaves the launcher at the margin.
    await swipe(389, 843)
    await expect.poll(corner).toEqual([340, 794])
    expect(tripwire.pageErrors).toEqual([])
  } catch (error) {
    throw new Error(JSON.stringify({
      corner: await corner(), expanded: await launcher.getAttribute('aria-expanded'), menus: await menu.count(),
      stored: await page.evaluate(() => localStorage.getItem('dsh.experimental-inspector.launcher-position.v0')),
    }), { cause: error })
  }
})
