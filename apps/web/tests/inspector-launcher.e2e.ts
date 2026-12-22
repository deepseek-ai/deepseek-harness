/** The Inspector's floating launcher, dragged in the shipped Web composition with the optional Inspector bundle. */
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Locator, type Page } from 'playwright'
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

/** The top left corner of an element in the viewport, to the nearest pixel. */
async function cornerOf(element: Locator): Promise<[number, number]> {
  const box = (await element.boundingBox())!
  return [Math.round(box.x), Math.round(box.y)]
}

/** Press the centre of the 34px launcher with the mouse and release it at a viewport point. */
async function dragWithMouse(page: Page, launcher: Locator, x: number, y: number): Promise<void> {
  const [left, top] = await cornerOf(launcher)
  await page.mouse.move(left + 17, top + 17)
  await page.mouse.down()
  await page.mouse.move(x, y, { steps: 5 })
  await page.mouse.up()
}

// The launcher's track starts 92px below the viewport's top, which is a 76px Session header and a 16px margin, and
// ends 16px above the viewport's bottom. The launcher is 34px wide and 16px from the viewport's right edge.

it('drags the launcher along the right edge and keeps its proportion across a reload and a window resize', async () => {
  const page = await browser!.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } })
  onTestFinished(() => page.close())
  const tripwire = watchConsole(page)
  onTestFailed(() => saveFailureShot(page, 'web-e2e-inspector-launcher'))
  await page.goto(scaffold!.authenticatedUrl, { waitUntil: 'load' })
  const launcher = page.getByRole('button', { name: LAUNCHER, exact: true })
  const menu = page.getByRole('menu')
  await launcher.waitFor()
  const corner = (): Promise<[number, number]> => cornerOf(launcher)
  const drag = (x: number, y: number): Promise<void> => dragWithMouse(page, launcher, x, y)
  expect(await corner()).toEqual([1390, 850])
  // A press in the launcher's column, away from the launcher, reaches the page.
  expect(await launcher.evaluate(node => node.parentElement?.contains(document.elementFromPoint(1407, 300)))).toBe(false)

  // The launcher follows the pointer vertically only. The tooltip leaves when the drag starts, and the release does
  // not open the list.
  await page.mouse.move(1407, 867)
  await page.getByRole('tooltip').waitFor()
  await page.mouse.down()
  await page.mouse.move(1007, 567, { steps: 5 })
  await expect.poll(corner).toEqual([1390, 550])
  expect(await page.getByRole('tooltip').count()).toBe(0)
  await page.mouse.up()
  expect(await corner()).toEqual([1390, 550])
  expect(await launcher.getAttribute('aria-expanded')).toBe('false')
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('')

  // A press released in place opens the list above the launcher, ending at its right edge; a drag closes it.
  await launcher.click()
  await menu.waitFor()
  const above = (await menu.boundingBox())!
  expect([Math.round(above.x + above.width), Math.round(above.y + above.height)]).toEqual([1424, 546])
  await drag(1407, 667)
  await menu.waitFor({ state: 'detached' })
  await expect.poll(corner).toEqual([1390, 650])
  expect(await launcher.getAttribute('aria-expanded')).toBe('false')

  // Past the top of the viewport the launcher stops below the Session header, where the list opens below it.
  await drag(1407, 2)
  await expect.poll(corner).toEqual([1390, 92])
  await launcher.click()
  await menu.waitFor()
  const below = (await menu.boundingBox())!
  expect(below.y).toBeGreaterThanOrEqual(126)
  expect(Math.round(below.x + below.width)).toBe(1424)
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'detached' })
  // Past the bottom of the viewport it stops at the bottom margin.
  await drag(1407, 2000)
  await expect.poll(corner).toEqual([1390, 850])

  // Halfway along the track, the launcher stays halfway after a reload and in windows of other sizes.
  await drag(1407, 488)
  await expect.poll(corner).toEqual([1390, 471])
  await page.reload({ waitUntil: 'load' })
  await launcher.waitFor()
  expect(await corner()).toEqual([1390, 471])
  await page.setViewportSize({ width: 900, height: 600 })
  await expect.poll(corner).toEqual([850, 321])
  await page.setViewportSize({ width: 300, height: 200 })
  await expect.poll(corner).toEqual([250, 121])
  // A window too short for the track keeps the launcher 16px above the bottom edge.
  await page.setViewportSize({ width: 300, height: 120 })
  await expect.poll(corner).toEqual([250, 70])
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect.poll(corner).toEqual([1390, 471])
  // A window that gets shorter during a drag leaves the launcher under the pointer.
  await page.mouse.move(1407, 488)
  await page.mouse.down()
  await page.mouse.move(1407, 300, { steps: 5 })
  await page.setViewportSize({ width: 1440, height: 600 })
  await expect.poll(() => page.evaluate(() => innerHeight)).toBe(600)
  await page.mouse.move(1407, 350, { steps: 2 })
  await page.mouse.up()
  await expect.poll(corner).toEqual([1390, 333])
  expect(tripwire.pageErrors).toEqual([])
})

it('stays below the Windows caption row and takes the press over a macOS window drag row', async () => {
  const page = await browser!.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } })
  onTestFinished(() => page.close())
  const tripwire = watchConsole(page)
  onTestFailed(() => saveFailureShot(page, 'web-e2e-inspector-launcher-desktop'))
  await page.goto(scaffold!.authenticatedUrl, { waitUntil: 'load' })
  const launcher = page.getByRole('button', { name: LAUNCHER, exact: true })
  await launcher.waitFor()
  const corner = (): Promise<[number, number]> => cornerOf(launcher)
  const drag = (x: number, y: number): Promise<void> => dragWithMouse(page, launcher, x, y)
  /** Set or remove an attribute of the root element, as the Desktop shell does. */
  const mark = (name: string, value: string | null): Promise<void> => page.evaluate(([attribute, next]) => {
    if (next === null) document.documentElement.removeAttribute(attribute)
    else document.documentElement.setAttribute(attribute, next)
  }, [name, value] as const)

  // Windows: the frame, and with it the Session header, starts below the 40px caption row, also in fullscreen.
  await mark('data-windows-titlebar', '')
  await page.evaluate(() => { document.documentElement.style.setProperty('--dsh-windows-titlebar-height', '40px') })
  await drag(1407, 2)
  await expect.poll(corner).toEqual([1390, 132])
  await mark('data-fullscreen', '')
  expect(await corner()).toEqual([1390, 132])
  await mark('data-fullscreen', null)
  await mark('data-windows-titlebar', null)
  await page.evaluate(() => { document.documentElement.style.removeProperty('--dsh-windows-titlebar-height') })
  await expect.poll(corner).toEqual([1390, 92])

  // macOS: the Plugins page head owns window drag over its own box. A window too short for the launcher's track keeps
  // the launcher 16px above the bottom edge, which puts its top over that drag row, so the launcher's left edge decides
  // whether a press drags the window or reaches the button.
  await mark('data-platform', 'darwin')
  await page.getByRole('navigation', { name: 'Global panels' }).getByRole('button', { name: 'Plugins', exact: true }).click()
  const pluginPanel = page.locator('[data-plugin-panel]')
  await pluginPanel.waitFor()
  const pageHead = pluginPanel.locator('[data-plugin-bar] > header')
  await pageHead.waitFor()
  // Electron collects the window drag boxes again only when a computed region changes. The launcher withdraws its
  // box for the time of a window resize and declares it again where the resize left it.
  await launcher.evaluate((node) => {
    const regions: string[] = []
    Reflect.set(window, '__launcherRegions', regions)
    new MutationObserver(() => { regions.push(getComputedStyle(node).getPropertyValue('-webkit-app-region')) })
      .observe(node, { attributes: true, attributeFilter: ['data-resizing'] })
  })
  /** Resize the viewport and wait until the launcher has withdrawn and declared its box again. */
  const resize = async (width: number, height: number): Promise<void> => {
    await page.evaluate(() => { (Reflect.get(window, '__launcherRegions') as string[]).length = 0 })
    await page.setViewportSize({ width, height })
    await expect.poll(() => page.evaluate((): unknown => Reflect.get(window, '__launcherRegions'))).toEqual(['none', 'no-drag'])
  }
  await resize(900, 900)
  expect(await corner()).toEqual([850, 92])
  await drag(867, 117)
  await expect.poll(corner).toEqual([850, 100])
  // At 50px high the track has no travel: the launcher starts at the viewport's top edge, over the page head.
  await resize(900, 50)
  const headBox = (await pageHead.boundingBox())!
  const launcherBox = (await launcher.boundingBox())!
  const probeY = Math.round(headBox.y + 4)
  expect(probeY).toBeGreaterThanOrEqual(Math.ceil(launcherBox.y))
  expect(probeY).toBeLessThan(Math.floor(launcherBox.y + launcherBox.height))
  /** Whether a press at the page head's top inset would drag the window. */
  const dragsWindow = async (x: number): Promise<boolean> => isDraggableAt((await collectWindowSurface(page)).regions, x, probeY)
  expect(await dragsWindow(840)).toBe(true)
  expect(await dragsWindow(855)).toBe(false)
  // A press withdraws the launcher's box as well, and the release declares it again.
  await page.mouse.move(855, probeY)
  await page.mouse.down()
  expect(await dragsWindow(855)).toBe(true)
  await page.mouse.up()
  expect(await dragsWindow(855)).toBe(false)
  await page.keyboard.press('Escape')
  await page.getByRole('menu').waitFor({ state: 'detached' })
  // A resize that changes only the height moves the launcher and no drag row, while the launcher still takes the press
  // over the row.
  await resize(900, 52)
  expect(await corner()).toEqual([850, 2])
  expect(await dragsWindow(840)).toBe(true)
  expect(await dragsWindow(855)).toBe(false)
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
    const [left, top] = await corner()
    const from = { x: left + 17, y: top + 17 }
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
    expect(Math.round(list.x + list.width)).toBe(374)
    expect(Math.round(list.y + list.height)).toBe(790)
    expect(await page.getByRole('tooltip').count()).toBe(0)
    // A finger that slides 6px during a tap still taps: the list closes and the launcher stays.
    await touch('touchStart', { x: 357, y: 811 })
    await touch('touchMove', { x: 357, y: 805 })
    await touch('touchEnd')
    await menu.waitFor({ state: 'detached' })
    expect(await corner()).toEqual([340, 794])

    // Lifting the finger after a drag opens no list; the next tap does.
    await swipe(197, 431)
    await expect.poll(corner).toEqual([340, 414])
    expect(await launcher.getAttribute('aria-expanded')).toBe('false')
    await launcher.tap()
    await menu.waitFor()
    await launcher.tap()
    await menu.waitFor({ state: 'detached' })

    await page.reload({ waitUntil: 'load' })
    await launcher.waitFor()
    expect(await corner()).toEqual([340, 414])
    // A finger lifted below the viewport's bottom margin leaves the launcher at the margin.
    await swipe(357, 843)
    await expect.poll(corner).toEqual([340, 794])
    expect(tripwire.pageErrors).toEqual([])
  } catch (error) {
    throw new Error(JSON.stringify({
      corner: await corner(), expanded: await launcher.getAttribute('aria-expanded'), menus: await menu.count(),
      stored: await page.evaluate(() => localStorage.getItem('dsh.experimental-inspector.launcher-position.v0')),
    }), { cause: error })
  }
})
