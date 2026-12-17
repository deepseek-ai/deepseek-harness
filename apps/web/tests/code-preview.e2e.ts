/** CodeMirror interaction through the shipped Web composition, a replayed Session, and real workspace files. */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import { expect, it } from 'vitest'
import { launchWebScaffold, watchConsole, webSnapshotMode } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, saveFailureShot } from './support.ts'

const FIXTURE = fileURLToPath(new URL('../../../snapshots/web/lifecycle-chrome/session.v3.jsonl', import.meta.url))
const PAGING_PATCH = fileURLToPath(new URL('../../../snapshots/web/document-preview/paging.patch.yml', import.meta.url))
const SHOT_DIR = fileURLToPath(new URL('../../../.artifacts/screenshots/code-preview', import.meta.url))
const PAGE_LINES = 64
const LINES = Array.from({ length: PAGE_LINES * 2 + 21 }, (_, index) => {
  if (index === 2) return 'const first = "SEARCH_FIRST";'
  if (index === 18) return 'const second = "SEARCH_SECOND";'
  if (index === PAGE_LINES * 2 + 6) return 'const tail = "SEARCH_TAIL";'
  return `// Source line ${index + 1}: ${'read-only source '.repeat(8)}`
})

it.skipIf(webSnapshotMode() === 'record')('searches, pages, selects, and restores a read-only code preview in narrow light and dark themes', async () => {
  const scaffold = await launchWebScaffold({
    replayFixture: FIXTURE, paceMs: 5, compareReplaySession: false, extraOverlayPath: PAGING_PATCH,
  })
  let browser: Browser | undefined
  try {
    const cwd = join(scaffold.workspaceCwd, 'workspace')
    await mkdir(cwd, { recursive: true })
    const sourcePath = join(cwd, 'long-source.ts')
    await writeFile(sourcePath, LINES.join('\n'))
    const patch = ['diff --git a/app.ts b/app.ts', '--- a/app.ts', '+++ b/app.ts', '@@ -1,2 +1,2 @@',
      ' const unit = "ms"', '-const delay = 100', '+const delay = 250'].join('\n')
    await writeFile(join(cwd, 'delay.patch'), patch)
    await writeFile(join(cwd, 'start.zsh'), '# Start the app\necho "$HOME"')
    browser = await chromium.launch()
    const page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    try {
      await page.emulateMedia({ colorScheme: 'light' })
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await connectFreshWorkspace(page, scaffold.workspaceCwd)
      const settled = scaffold.whenTurnSettled()
      const input = page.locator('[data-composer-input]').first()
      await input.fill('Reply with the single word LIGHTHOUSE and stop.')
      await input.press('Enter')
      const sessionId = await settled
      expect(scaffold.ctx.agents.get(sessionId)?.session.header.cwd).toBe(cwd)
      await page.getByText('LIGHTHOUSE', { exact: true }).waitFor()
      await page.locator('[data-sidebar-right-expand]').click()
      await page.locator('[data-sidebar-right-guide-entry="files"]').click()
      const column = page.locator('[data-rightbar-col]')
      const filesTab = column.locator('[data-dockkit-tab]').filter({ has: page.getByText('Files', { exact: true }) })
      const file = column.locator('[data-files-entry="file"]').getByRole('button', { name: 'long-source.ts', exact: true })
      await file.click()
      const preview = column.locator('[data-textpreview-url]')
      const code = preview.locator('[data-code-preview]')
      const source = code.getByRole('textbox', { name: 'Code', exact: true })
      const scroller = code.locator('.cm-scroller')
      const more = preview.locator('[data-textpreview-more]')
      const find = code.getByRole('textbox', { name: 'Find', exact: true })
      const selectedLine = code.locator('.cm-searchMatch-selected').locator('..')
      await code.locator('.tok-keyword').first().waitFor()
      expect(await source.getAttribute('aria-readonly')).toBe('true')
      expect(await source.getAttribute('contenteditable')).toBe('false')
      const editorOutline = () => code.locator('.cm-editor').evaluate(node => getComputedStyle(node).outlineStyle)
      await source.click()
      expect(await editorOutline()).toBe('none')
      await source.press('ControlOrMeta+Home')
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin })
      // Chromium exposes native CRLFs when the Windows clipboard carries multiple lines.
      const clipboard = () => page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll('\r\n', '\n'))
      const expectCopiedPrefix = async (lines: number) => {
        await code.getByRole('button', { name: /^(Copy|Copied)$/ }).click()
        await expect.poll(clipboard).toBe(LINES.slice(0, lines).join('\n'))
      }
      await expectCopiedPrefix(PAGE_LINES)
      await code.getByRole('button', { name: 'Find in file', exact: true }).click()
      await find.pressSequentially('SEARCH_')
      await find.press('Enter')
      await expect.poll(() => selectedLine.textContent()).toBe(LINES[2])
      await code.getByRole('button', { name: 'Next', exact: true }).click()
      await expect.poll(() => selectedLine.textContent()).toBe(LINES[18])
      await code.getByRole('button', { name: 'Previous', exact: true }).click()
      await expect.poll(() => selectedLine.textContent()).toBe(LINES[2])
      expect(await code.getByText('Search includes loaded content only', { exact: true }).count()).toBe(1)

      // Keep the live node handle to distinguish an append from an editor remount.
      const initialEditor = await source.elementHandle()
      if (initialEditor === null) throw new Error('source editor did not mount')
      await more.click()
      await expectCopiedPrefix(PAGE_LINES * 2)
      expect(await initialEditor.evaluate(node => node.isConnected)).toBe(true)
      expect(await find.inputValue()).toBe('SEARCH_')
      await expect.poll(() => selectedLine.textContent()).toBe(LINES[2])
      await scroller.evaluate((node) => {
        if (node.scrollHeight <= node.clientHeight) throw new Error('long source does not overflow')
        node.scrollTop = node.scrollHeight
      })
      await expect.poll(() => more.count()).toBe(0)
      await expectCopiedPrefix(LINES.length)
      expect(await find.inputValue()).toBe('SEARCH_')
      expect(await code.getByText('Search includes loaded content only', { exact: true }).count()).toBe(0)
      await find.press('Enter')
      await expect.poll(() => selectedLine.textContent()).toBe(LINES[18])
      await find.press('Enter')
      await expect.poll(() => selectedLine.textContent()).toBe(LINES[PAGE_LINES * 2 + 6])
      await find.press('Shift+Enter')
      await expect.poll(() => selectedLine.textContent()).toBe(LINES[18])
      await find.press('Escape')
      await expect.poll(() => find.count()).toBe(0)
      expect(await source.evaluate(node => node === document.activeElement)).toBe(true)

      await source.press('ControlOrMeta+f')
      await find.waitFor()
      expect(await find.evaluate(node => node === document.activeElement)).toBe(true)
      expect(await code.locator('[data-search-field]').evaluate(node => getComputedStyle(node).outlineStyle)).toBe('solid')
      await find.press('Escape')
      await expect.poll(() => find.count()).toBe(0)
      expect(await editorOutline()).toBe('none')
      await source.press('ControlOrMeta+Home')
      await source.press('Shift+ArrowRight')
      await source.press('ControlOrMeta+c')
      await expect.poll(clipboard).toBe('/')
      await source.press('ControlOrMeta+a')
      await source.press('ControlOrMeta+c')
      await expect.poll(clipboard).toBe(LINES.join('\n'))
      await source.press('Backspace')
      await source.press('x')
      await page.evaluate(() => navigator.clipboard.writeText('not copied yet'))
      await source.press('ControlOrMeta+a')
      await source.press('ControlOrMeta+c')
      await expect.poll(clipboard).toBe(LINES.join('\n'))
      expect(await readFile(sourcePath, 'utf8')).toBe(LINES.join('\n'))
      await source.press('ArrowLeft')
      expect(await source.evaluate(node => node.matches(':focus-visible'))).toBe(true)
      expect(await editorOutline()).toBe('none')
      await expect.poll(() => code.locator('.cm-cursor').isVisible()).toBe(true)
      const wideWidth = await code.evaluate(node => node.getBoundingClientRect().width)
      await mkdir(SHOT_DIR, { recursive: true })
      await code.screenshot({ path: join(SHOT_DIR, `focused-${process.pid}.png`) })

      await page.setViewportSize({ width: 390, height: 844 })
      await code.getByRole('button', { name: 'Find in file', exact: true }).click()
      await find.fill('SEARCH_')
      await find.press('Enter')
      const colors: string[] = []
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme })
        await expect.poll(() => page.locator('body').getAttribute('data-ds-dark-theme')).toBe(colorScheme === 'dark' ? '' : null)
        await expect.poll(() => code.evaluate((node) => {
          const bounds = node.getBoundingClientRect()
          return bounds.width > 0 && bounds.width <= 390 && bounds.left >= 0 && bounds.right <= window.innerWidth
            && [...node.querySelectorAll('.cm-search input, .cm-search button, .cm-search [data-search-count]')].every((control) => {
              const box = control.getBoundingClientRect()
              return box.width > 0 && box.left >= bounds.left && box.right <= bounds.right
            })
        })).toBe(true)
        colors.push(await source.evaluate(node => getComputedStyle(node).color))
        await code.getByRole('button', { name: 'Next', exact: true }).click()
        await expect.poll(() => selectedLine.textContent()).toBe(LINES[18])
        await code.getByRole('button', { name: 'Previous', exact: true }).click()
        await expect.poll(() => selectedLine.textContent()).toBe(LINES[2])
        await page.screenshot({ path: join(SHOT_DIR, `narrow-${colorScheme}-${process.pid}.png`), fullPage: true })
      }
      expect(colors[0]).not.toBe(colors[1])
      await find.press('Escape')
      await page.setViewportSize({ width: 1680, height: 1000 })
      await expect.poll(() => code.evaluate(node => node.getBoundingClientRect().width)).toBe(wideWidth)
      const scrollTop = await scroller.evaluate(async (node) => {
        node.scrollTop = Math.floor((node.scrollHeight - node.clientHeight) / 2)
        // CodeMirror measures newly visible wrapped lines on the next animation frame.
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => { resolve() })))
        return node.scrollTop
      })
      expect(scrollTop).toBeGreaterThan(0)
      await filesTab.click()
      await expect.poll(() => code.count()).toBe(0)
      expect(await initialEditor.evaluate(node => node.isConnected)).toBe(false)
      await initialEditor.dispose()
      await file.click()
      await expect.poll(async () => Math.abs(await scroller.evaluate(async (node) => {
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => { resolve() })))
        return node.scrollTop
      }) - scrollTop)).toBeLessThanOrEqual(1)
      await expectCopiedPrefix(LINES.length)
      await page.screenshot({ path: join(SHOT_DIR, `restored-scroll-${process.pid}.png`), fullPage: true })
      const viewer = preview.locator('[data-document-viewer-menu]')
      expect(await viewer.innerText()).toBe('Code')
      await viewer.click()
      expect(await page.getByRole('menuitem').allInnerTexts()).toEqual(['Code', 'Plain text'])
      await page.keyboard.press('Escape')

      await filesTab.click()
      await column.getByRole('button', { name: 'start.zsh', exact: true }).click()
      await code.locator('.tok-comment').filter({ hasText: 'Start the app' }).waitFor()
      await code.screenshot({ path: join(SHOT_DIR, `shell-${process.pid}.png`), animations: 'disabled' })
      await filesTab.click()
      await column.getByRole('button', { name: 'delay.patch', exact: true }).click()
      await code.locator('[data-diff-line="hunk"]').waitFor()
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme })
        await expect.poll(() => page.locator('body').getAttribute('data-ds-dark-theme')).toBe(colorScheme === 'dark' ? '' : null)
        const backgrounds = await code.locator('[data-diff-line]').evaluateAll(rows =>
          rows.map(row => getComputedStyle(row).backgroundColor))
        expect(backgrounds).toHaveLength(6)
        const [header, oldFile, newFile, hunk, removed, added] = backgrounds
        expect([oldFile, newFile, hunk]).toEqual([header, header, header])
        expect(new Set([header, removed, added]).size).toBe(3)
        expect(await code.locator('[data-diff-marker]').allTextContents()).toEqual([' ', '-', '+'])
        await code.screenshot({ path: join(SHOT_DIR, `patch-${colorScheme}-${process.pid}.png`), animations: 'disabled' })
      }
      await code.getByRole('button', { name: 'Copy', exact: true }).click()
      await expect.poll(clipboard).toBe(patch)
      expect(tripwire.pageErrors).toEqual([])
      expect(tripwire.warnings).toEqual([])
    } catch (error) {
      await mkdir(SHOT_DIR, { recursive: true })
      await saveFailureShot(page, `screenshots/code-preview/failure-${process.pid}`)
      await writeFile(join(SHOT_DIR, `failure-${process.pid}.json`), JSON.stringify({
        url: page.url(), pageErrors: tripwire.pageErrors, warnings: tripwire.warnings,
        aria: await page.locator('body').ariaSnapshot(),
      }, null, 2) + '\n')
      throw error
    }
  } finally {
    try { await browser?.close() } finally { await scaffold.close() }
  }
})
