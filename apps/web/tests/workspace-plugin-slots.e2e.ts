// Web e2e scenarios: the two lists another package fills around a workspace, each with one occupant of a fixture
// plugin that loads and unloads while the page is open.
// - The sidebar header's action list: without an action the header holds the controls it has without the list; with
//   one the action stands immediately after "Add workspace" in the form of the header's own buttons, the header fits
//   the sidebar's narrowest width, and the action adds a workspace for a directory the sidebar's own directory flow
//   did not pick. An entry that renders nothing leaves the header as it is, and two actions take their room from
//   the section's label.
// - The New Session workspace control's mark list: without a mark the control is the element it is without the
//   list; with one the mark stands inside the control before its folder, and gives way before the title.
// Zero model calls: the Workspace is created over the Host RPC.
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { launchWebScaffold, watchConsole, type WebScaffold } from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

/** The fixture plugin, which registers one sidebar header action and one mark of the workspace control. */
const FIXTURE = '@fixture/workspace-slots'

/** The header's visible buttons while the fixture's action is registered, in layout order. */
const WITH_ACTION = ['Search sessions', 'View options', 'Add workspace', 'Add fixture workspace']

/** The narrowest width the sidebar's resize handle allows, in CSS pixels. */
const SIDEBAR_MIN_WIDTH = 264

/**
 * How long a poll waits for the page to settle after a Host call, a plugin load, or a resize. The page answers
 * within a few frames; the budget is the one the CI lane needs when its runners are contended.
 */
const SETTLE = { timeout: 15_000 }

/**
 * Measure the header of the sidebar's browsing region.
 * @param page - a page that shows the wide sidebar.
 * @returns the accessible names of the header's visible buttons with their boxes relative to the header and the
 *   declarations that give a button its form, the header's width, whether its content is wider than the header,
 *   and the section label's left and right edges, whether it is cut, and how it shows a cut.
 */
async function headerLayout(page: Page) {
  return await page.locator('[data-sidebar-workspace-header]').evaluate((header) => {
    const origin = header.getBoundingClientRect()
    const buttons = [...header.querySelectorAll('button')]
      .filter(button => getComputedStyle(button).visibility === 'visible' && button.getBoundingClientRect().width > 0)
      .map((button) => {
        const box = button.getBoundingClientRect()
        const style = getComputedStyle(button)
        return {
          name: button.getAttribute('aria-label'),
          left: Math.round(box.left - origin.left), right: Math.round(origin.right - box.right),
          top: Math.round(box.top - origin.top), width: Math.round(box.width), height: Math.round(box.height),
          form: [style.color, style.backgroundColor, style.borderRadius, style.padding, style.cursor].join(' | '),
        }
      })
    const label = header.querySelector('span')!
    return {
      buttons,
      width: Math.round(origin.width),
      overflows: header.scrollWidth > header.clientWidth,
      labelLeft: Math.round(label.getBoundingClientRect().left - origin.left),
      labelRight: Math.round(label.getBoundingClientRect().right - origin.left),
      labelCut: label.scrollWidth > label.clientWidth,
      labelOverflow: getComputedStyle(label).textOverflow,
    }
  })
}

/**
 * Describe the New Session workspace control as an element.
 * @param page - a page that shows the New Session row.
 * @returns the control's ARIA attribute names, the tags of its children, and the declarations a mark changes.
 */
async function controlElement(page: Page) {
  return await page.locator('button[aria-label="Choose workspace"]').evaluate((control) => {
    const style = getComputedStyle(control)
    return {
      aria: control.getAttributeNames().filter(name => name.startsWith('aria-')).sort(),
      children: [...control.children].map(child => child.tagName.toLowerCase()),
      minWidth: style.minWidth, maxWidth: style.maxWidth, flexShrink: style.flexShrink,
    }
  })
}

/**
 * Measure the New Session row while its workspace control carries the fixture's mark.
 * @param page - a page whose workspace control shows the mark.
 * @returns the widths of the mark and of the control, and whether the row scrolls, the workspace title is cut, or
 *   the mode control beside the workspace control is cut.
 */
async function markedRow(page: Page) {
  return await page.locator('[data-fixture-workspace-mark]').evaluate((mark) => {
    const control = mark.closest('button')!
    const row = control.parentElement!
    const title = control.querySelector<HTMLElement>(':scope > span:last-of-type')!
    const mode = row.querySelector('[data-slot="conversation.hero.agentPreset"] button')!
    return {
      mark: Math.round(mark.getBoundingClientRect().width),
      markCut: mark.scrollWidth > mark.clientWidth,
      control: Math.round(control.getBoundingClientRect().width),
      scrolls: row.scrollWidth > row.clientWidth,
      titleCut: title.scrollWidth > title.clientWidth,
      modeControlCut: [...mode.querySelectorAll<HTMLElement>('span')].some(text => text.scrollWidth > text.clientWidth),
    }
  })
}

describe('web e2e: lists another package fills around a workspace', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({
      // The page opens on a Session in the default Workspace, so the workspace control names a workspace.
      firstUse: true,
      extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
      extraInstallAnchors: [fileURLToPath(new URL('./fixtures/plugins/fixture-workspace-slots/package.json', import.meta.url))],
    })
    browser = await chromium.launch()
    page = await newEnglishPage(browser, 800)
    await page.setViewportSize({ width: 1280, height: 800 })
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.getByRole('button', { name: 'Add workspace', exact: true }).waitFor({ timeout: 60_000 })
    await page.getByRole('button', { name: 'Choose workspace', exact: true })
      .getByText('Default workspace', { exact: true }).waitFor({ timeout: 60_000 })
  })
  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  /**
   * Load the fixture plugin for the running test.
   * @returns a function that unloads it; the test's end unloads a plugin the test left loaded.
   */
  async function loadFixture(): Promise<() => void> {
    const entryId = await scaffold.ctx.loader.create({ name: FIXTURE })
    let loaded = true
    const unload = (): void => {
      if (!loaded) return
      loaded = false
      scaffold.ctx.loader.remove(entryId)
    }
    onTestFinished(unload)
    return unload
  }

  /** Drag the sidebar's resize handle as far left as it goes, and wait for the narrowest sidebar. */
  async function narrowSidebar(): Promise<void> {
    const grip = (await page.locator('[data-side="sidebar"]').boundingBox())!
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(40, grip.y + grip.height / 2, { steps: 8 })
    await page.mouse.up()
    // The app frame is the one element with an inline grid track template; its first track is the sidebar.
    await expect.poll(() => page.locator('[style*="grid-template-columns"]').first()
      .evaluate(frame => Number.parseFloat(getComputedStyle(frame).gridTemplateColumns)), SETTLE).toBe(SIDEBAR_MIN_WIDTH)
  }

  it('stands a registered header action after Add workspace, and adds a workspace for the action\'s own directory', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-workspace-header-action'))
    const add = page.getByRole('button', { name: 'Add workspace', exact: true })
    const action = page.getByRole('button', { name: 'Add fixture workspace', exact: true })
    await expect.poll(async () => (await headerLayout(page)).buttons.length, SETTLE).toBe(3)

    // No action is registered: the header holds its three controls, and no element for the list.
    const plain = await headerLayout(page)
    expect(plain.buttons.map(button => button.name)).toEqual(['Search sessions', 'View options', 'Add workspace'])
    expect(await page.locator('[data-sidebar-workspace-header] [data-slot="sidebar.workspaces.header.action"]').count()).toBe(0)
    const plainChildren = await page.locator('[data-sidebar-workspace-header]').evaluate(header => header.children.length)

    // The plugin loads while the page is open. Its action is a plain button, which the header gives the size and
    // form of its own buttons, 4px after "Add workspace", at the header's end.
    const unload = await loadFixture()
    await action.waitFor({ timeout: 30_000 })
    const marked = await headerLayout(page)
    expect(marked.buttons.map(button => button.name)).toEqual(WITH_ACTION)
    const addBox = marked.buttons[2]!
    const actionBox = marked.buttons[3]!
    expect({ width: actionBox.width, height: actionBox.height, top: actionBox.top, form: actionBox.form })
      .toEqual({ width: addBox.width, height: addBox.height, top: addBox.top, form: addBox.form })
    expect(actionBox.left - (addBox.left + addBox.width)).toBe(4)
    expect(actionBox.right).toBe(plain.buttons[2]!.right)
    // The header's own controls moved left by the action's width and its gap, and kept their spacing.
    expect(marked.buttons.slice(0, 3).map(button => button.left))
      .toEqual(plain.buttons.map(button => button.left - actionBox.width - 4))
    expect(marked.overflows).toBe(false)
    // Tab reaches the action after "Add workspace". A page that is still starting moves the focus to its composer,
    // so the step is repeated until the focus stays.
    await expect.poll(async () => {
      await add.focus()
      await page.keyboard.press('Tab')
      return await action.evaluate(button => button === document.activeElement)
    }, SETTLE).toBe(true)
    // The focus ring is the header's: a solid line inside the button, because the header clips its actions.
    expect(await action.evaluate((button) => {
      const style = getComputedStyle(button)
      return `${style.outlineStyle} ${style.outlineOffset}`
    })).toBe('solid -2px')

    // The header with the action fits the sidebar at its narrowest, with the section's label whole.
    await narrowSidebar()
    const narrow = await headerLayout(page)
    expect(narrow.width).toBeLessThan(marked.width)
    expect(narrow.buttons.map(button => button.name)).toEqual(WITH_ACTION)
    expect({ overflows: narrow.overflows, labelCut: narrow.labelCut }).toEqual({ overflows: false, labelCut: false })

    // The expanded search hides the action with the header's own buttons, and gives it back.
    await page.getByRole('button', { name: 'Search sessions', exact: true }).click()
    await expect.poll(async () => (await headerLayout(page)).buttons.map(button => button.name), SETTLE)
      .toEqual(['Search sessions', 'Clear search'])
    await page.getByRole('button', { name: 'Clear search', exact: true }).click()
    await expect.poll(async () => (await headerLayout(page)).buttons.map(button => button.name), SETTLE).toEqual(WITH_ACTION)

    // The action adds a workspace for a directory it names itself: the Workspace appears with a new Session in it.
    const directory = join(scaffold.workspaceCwd, 'added-by-the-action')
    await mkdir(directory)
    await page.evaluate((path) => { document.documentElement.dataset.fixtureWorkspacePath = path }, directory)
    await action.click()
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.fixtureWorkspaceAdded), SETTLE).toBe('true')
    await page.getByRole('treeitem').filter({ hasText: 'added-by-the-action' }).waitFor()
    // The fixture's mark starts the control's accessible name, so the control is found by its own label.
    await page.locator('button[aria-label="Choose workspace"]').getByText('added-by-the-action', { exact: true }).waitFor()
    const registry = scaffold.ctx.workspaceRegistry
    expect(registry.list().map(workspace => registry.environments.mainDirectory(workspace.defaultEnvironmentId))).toContain(directory)

    // A directory that does not exist fails in the header's folder-error dialog, which offers no retry for it.
    await page.evaluate((path) => {
      document.documentElement.dataset.fixtureWorkspacePath = path
      delete document.documentElement.dataset.fixtureWorkspaceAdded
    }, join(scaffold.workspaceCwd, 'missing'))
    await action.click()
    const failure = page.getByRole('dialog', { name: 'Couldn’t open folder', exact: true })
    await failure.waitFor()
    expect(await page.evaluate(() => document.documentElement.dataset.fixtureWorkspaceAdded)).toBe('false')
    expect(await failure.getByRole('button', { name: 'Choose again', exact: true }).count()).toBe(0)
    await failure.getByRole('button', { name: 'Cancel', exact: true }).click()
    await failure.waitFor({ state: 'detached' })

    // The plugin unloads: its action leaves, and the header is the one it was before the plugin loaded.
    unload()
    await action.waitFor({ state: 'detached', timeout: 30_000 })
    const restored = await headerLayout(page)
    expect(restored.buttons.map(button => button.name)).toEqual(['Search sessions', 'View options', 'Add workspace'])
    expect(restored.buttons.map(({ right, width, height, top }) => ({ right, width, height, top })))
      .toEqual(plain.buttons.map(({ right, width, height, top }) => ({ right, width, height, top })))
    expect(await page.locator('[data-sidebar-workspace-header]').evaluate(header => header.children.length)).toBe(plainChildren)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })

  it('leaves the header as it is for an entry that renders nothing, and takes the room of two actions from the label', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-workspace-header-actions-room'))
    const list = page.locator('[data-sidebar-workspace-header] [data-slot="sidebar.workspaces.header.action"]')
    const shown = async (count: number): Promise<void> => {
      await page.evaluate((value) => { document.documentElement.dataset.fixtureHeaderActions = value }, String(count))
    }
    onTestFinished(() => page.evaluate(() => { delete document.documentElement.dataset.fixtureHeaderActions }))
    await narrowSidebar()
    await expect.poll(async () => (await headerLayout(page)).buttons.length, SETTLE).toBe(3)
    const plain = await headerLayout(page)

    // Both of the plugin's entries render nothing: the list is in the document and takes no room, so the header's
    // own controls stand where they stood.
    await shown(0)
    const unloadEmpty = await loadFixture()
    await list.waitFor({ state: 'attached', timeout: 30_000 })
    expect(await list.evaluate(outlet => getComputedStyle(outlet.parentElement!).display)).toBe('none')
    expect(await headerLayout(page)).toEqual(plain)
    unloadEmpty()
    await list.waitFor({ state: 'detached', timeout: 30_000 })

    // Both render a button. At the narrowest sidebar the controls stand 4px apart inside the header, none over
    // another. The label starts where it started and ends 4px before the first of them: where the header is short
    // of room, the label is what shortens, to an ellipsis.
    await shown(2)
    await loadFixture()
    await page.getByRole('button', { name: 'Second fixture action', exact: true }).waitFor({ timeout: 30_000 })
    const two = await headerLayout(page)
    expect(two.buttons.map(button => button.name)).toEqual([...WITH_ACTION, 'Second fixture action'])
    expect(two.buttons.map(button => button.width)).toEqual([28, 28, 28, 28, 28])
    expect(two.buttons.slice(1).map((button, index) => button.left - (two.buttons[index]!.left + two.buttons[index]!.width)))
      .toEqual([4, 4, 4, 4])
    expect(two.buttons.at(-1)!.right).toBe(plain.buttons.at(-1)!.right)
    expect(two.labelLeft).toBe(plain.labelLeft)
    expect(two.labelRight).toBeLessThanOrEqual(two.buttons[0]!.left - 4)
    expect({ overflows: two.overflows, labelOverflow: two.labelOverflow }).toEqual({ overflows: false, labelOverflow: 'ellipsis' })
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })

  it('seats a registered mark inside the workspace control, where it gives way before the title', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-workspace-control-mark'))
    // No mark is registered: the control is the button with a folder, a title, and a chevron, sized by its title.
    const control = page.getByRole('button', { name: 'Choose workspace', exact: true })
    await control.waitFor({ timeout: 30_000 })
    const title = await control.locator(':scope > span').last().textContent()
    const plain = await controlElement(page)
    expect(plain).toEqual({
      aria: ['aria-expanded', 'aria-haspopup', 'aria-label'],
      children: ['svg', 'span', 'svg'],
      minWidth: 'auto', maxWidth: 'min(100%, 360px)', flexShrink: '1',
    })

    const unload = await loadFixture()
    const marked = page.getByRole('button', { name: 'A fixture machine with a long name Choose workspace', exact: true })
    await marked.waitFor({ timeout: 30_000 })
    // One control: the mark is content of the button, before its folder, and adds no tab stop. The control may
    // now give way below its title's width, and is not held to the width of a control without a mark.
    expect(await controlElement(page)).toEqual({
      aria: ['aria-expanded', 'aria-haspopup', 'aria-label', 'aria-labelledby'],
      children: ['span', 'svg', 'span', 'svg'],
      minWidth: '0px', maxWidth: '100%', flexShrink: '1e+06',
    })
    expect(await marked.locator('button, [tabindex]').count()).toBe(0)
    expect(await marked.locator(':scope > span').last().textContent()).toBe(title)
    // A click on the mark is the control's one action.
    await marked.locator('[data-fixture-workspace-mark]').click()
    await page.getByRole('menu').waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('menu').waitFor({ state: 'detached' })

    // A row with room shows the mark whole beside the title. A row short of room takes the room from the mark, down
    // to the nothing this mark allows, and from nothing else.
    const wide = await markedRow(page)
    expect(wide).toMatchObject({ markCut: false, scrolls: false, titleCut: false, modeControlCut: false })
    // The page lays the narrow row out over several frames, so the settled row is awaited.
    await page.setViewportSize({ width: 390, height: 800 })
    await expect.poll(() => markedRow(page), SETTLE)
      .toMatchObject({ markCut: true, scrolls: false, titleCut: false, modeControlCut: false })
    const narrow = await markedRow(page)
    expect(narrow.mark).toBeLessThan(wide.mark)
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect.poll(() => markedRow(page), SETTLE).toEqual(wide)

    // The plugin unloads: the control is the element it was.
    unload()
    await control.waitFor({ timeout: 30_000 })
    expect(await controlElement(page)).toEqual(plain)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })
})
