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
// Distinct lines with tabs, markup characters, CJK text, a non-BMP character, and trailing spaces. Text pages drop a
// final newline, so the file ends without one.
const COPY_LINES = Array.from({ length: 3_000 }, (_, index) =>
  `${'\t'.repeat(index % 3)}export const copy${index + 1} = '<${index + 1} & 行>' // 🧪${' '.repeat(index % 2)}`)
/** Offset of the partial selection's anchor in the first line. */
const COPY_ANCHOR = 4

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
      const code = preview.locator('[data-code-viewer]')
      const source = code.getByRole('textbox', { name: 'Code', exact: true })
      const scroller = code.locator('.cm-scroller')
      const more = preview.locator('[data-textpreview-more]')
      const find = code.getByRole('textbox', { name: 'Find', exact: true })
      const selectedLine = code.locator('.cm-searchMatch-selected').locator('..')
      await code.locator('.cm-line span').first().waitFor()
      expect(await source.getAttribute('aria-readonly')).toBe('true')
      expect(await source.getAttribute('contenteditable')).toBe('false')
      const editorOutline = () => code.locator('.cm-editor').evaluate(node => getComputedStyle(node).outlineStyle)
      // The preview leaves Mod+Home to the browser; ArrowLeft collapses a full selection to the document start.
      const cursorToStart = async () => {
        await source.press('ControlOrMeta+a')
        await source.press('ArrowLeft')
      }
      await source.click()
      expect(await editorOutline()).toBe('none')
      await cursorToStart()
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
      await find.fill('SEARCH_')
      const nextBtn = code.getByRole('button', { name: 'Next', exact: true })
      await nextBtn.hover()
      expect(await nextBtn.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)')
      // Clicking the toolbar search button while open hides the docked find bar.
      await code.getByRole('button', { name: 'Find in file', exact: true }).click()
      await expect.poll(() => find.count()).toBe(0)
      expect(await editorOutline()).toBe('none')
      // Clicking a visible line number focuses `.cm-content` so keyboard shortcuts still target the viewer.
      await code.locator('.cm-lineNumbers .cm-gutterElement').last().click()
      expect(await source.evaluate(node => node === document.activeElement)).toBe(true)
      await cursorToStart()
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
      await find.fill('Source line 1:')
      await find.press('Enter')
      await expect.poll(() => code.evaluate((node) => {
        const panel = node.querySelector('.cm-panels-top')?.getBoundingClientRect()
        const match = node.querySelector('.cm-searchMatch-selected')?.getBoundingClientRect()
        return panel !== undefined && match !== undefined && match.height > 0 && match.top >= panel.bottom - 0.5
      })).toBe(true)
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
      await code.locator('.cm-line span').filter({ hasText: 'Start the app' }).waitFor()
      await code.screenshot({ path: join(SHOT_DIR, `shell-${process.pid}.png`), animations: 'disabled' })
      await filesTab.click()
      await column.getByRole('button', { name: 'delay.patch', exact: true }).click()
      await code.locator('[data-diff-line="hunk"]').waitFor()
      const innerTokens = code.locator('.cm-line span:not([data-diff-marker])')
      await expect.poll(() => innerTokens.allTextContents())
        .toEqual(['const', 'unit', '=', '"ms"', 'const', 'delay', '=', '100', 'const', 'delay', '=', '250'])
      await source.click()
      await source.press('ControlOrMeta+a')
      await expect.poll(() => code.locator('.cm-selectionLayer .cm-selectionBackground').count()).toBeGreaterThan(0)
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme })
        await expect.poll(() => page.locator('body').getAttribute('data-ds-dark-theme')).toBe(colorScheme === 'dark' ? '' : null)
        // Light mode uses CodeMirror defaultHighlightStyle (#708); dark mode uses @codemirror/theme-one-dark (#c678dd, plus cyan `=`).
        await expect.poll(() => innerTokens.first().evaluate(node => getComputedStyle(node).color))
          .toBe(colorScheme === 'dark' ? 'rgb(198, 120, 221)' : 'rgb(119, 0, 136)')
        await expect.poll(() => innerTokens.allTextContents()).toEqual(
          colorScheme === 'dark'
            ? ['const', 'unit', '=', '"ms"', 'const', 'delay', '=', '100', 'const', 'delay', '=', '250']
            : ['const', 'unit', '"ms"', 'const', 'delay', '100', 'const', 'delay', '250'],
        )
        const backgrounds = await code.locator('[data-diff-line]').evaluateAll(rows =>
          rows.map(row => getComputedStyle(row).backgroundColor))
        expect(backgrounds).toHaveLength(6)
        const [header, oldFile, newFile, hunk, removed, added] = backgrounds
        expect([oldFile, newFile, hunk]).toEqual([header, header, header])
        expect(new Set([header, removed, added]).size).toBe(3)
        expect(removed).toMatch(/^rgba\([^)]+,\s*0\.\d+\)$/u)
        expect(added).toMatch(/^rgba\([^)]+,\s*0\.\d+\)$/u)
        expect(await code.evaluate((node) => {
          const pieces = [...node.querySelectorAll<HTMLElement>('.cm-selectionLayer .cm-selectionBackground')]
            .map(piece => piece.getBoundingClientRect())
          const rows = [...node.querySelectorAll<HTMLElement>('[data-diff-line="del"], [data-diff-line="add"]')]
          return pieces.length > 0 && rows.length === 2 && rows.every((row) => {
            const box = row.getBoundingClientRect()
            const midY = (box.top + box.bottom) / 2
            return pieces.some(piece => piece.width > 0 && piece.top <= midY && piece.bottom >= midY)
          })
        })).toBe(true)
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

it.skipIf(webSnapshotMode() === 'record')('copies editor text beyond the rendered lines with Mod+C and the copy event, and ignores Mod+V', async () => {
  const scaffold = await launchWebScaffold({ replayFixture: FIXTURE, paceMs: 5, compareReplaySession: false })
  let browser: Browser | undefined
  try {
    const cwd = join(scaffold.workspaceCwd, 'workspace')
    await mkdir(cwd, { recursive: true })
    const sourcePath = join(cwd, 'copy-source.ts')
    const text = COPY_LINES.join('\n')
    await writeFile(sourcePath, text)
    browser = await chromium.launch()
    const page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    try {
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
      await column.locator('[data-files-entry="file"]').getByRole('button', { name: 'copy-source.ts', exact: true }).click()
      const preview = column.locator('[data-textpreview-url]')
      const code = preview.locator('[data-code-viewer]')
      const source = code.getByRole('textbox', { name: 'Code', exact: true })
      const scroller = code.locator('.cm-scroller')
      const rendered = code.locator('.cm-line')
      const lastRenderedLine = async () => Number(await code.locator('.cm-lineNumbers .cm-gutterElement').last().textContent())
      await code.locator('.cm-line span').first().waitFor()
      // The default page cap holds the whole file.
      expect(await preview.locator('[data-textpreview-more]').count()).toBe(0)
      expect(await code.getByText('Search includes loaded content only', { exact: true }).count()).toBe(0)
      const initialRendered = await rendered.count()
      const initialLastLine = await lastRenderedLine()
      expect(initialRendered).toBeLessThan(COPY_LINES.length / 4)
      expect(await source.textContent()).not.toContain(COPY_LINES[COPY_LINES.length / 2])

      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin })
      // Chromium exposes native CRLFs when the Windows clipboard carries multiple lines.
      const clipboard = () => page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll('\r\n', '\n'))
      const setClipboard = (value: string) => page.evaluate(next => navigator.clipboard.writeText(next), value)
      // Mod+C writes through the asynchronous clipboard API; CodeMirror answers copy events, as from the context menu.
      await page.evaluate(() => {
        const counts = { copy: 0, paste: 0 }
        Object.assign(window, { clipboardEvents: counts })
        document.addEventListener('copy', () => { counts.copy += 1 }, true)
        document.addEventListener('paste', () => { counts.paste += 1 }, true)
      })
      const clipboardEvents = () => page.evaluate(() =>
        (window as Window & { clipboardEvents?: { copy: number; paste: number } }).clipboardEvents)
      await source.click({ position: { x: 24, y: 8 } })
      await setClipboard('not copied yet')
      await source.press('ControlOrMeta+a')
      await source.press('ControlOrMeta+c')
      await expect.poll(clipboard).toBe(text)

      await source.press('ArrowLeft')
      for (let step = 0; step < COPY_ANCHOR; step++) await source.press('ArrowRight')
      const pageLines = await scroller.evaluate((node) => {
        const line = node.querySelector('.cm-line')
        if (line === null) throw new Error('source renders no line')
        return Math.floor(node.clientHeight / line.getBoundingClientRect().height)
      })
      // Extend the selection past the initially rendered lines, then three more pages.
      const presses = Math.ceil(initialLastLine / pageLines) + 3
      for (let press = 0; press < presses; press++) await source.press('Shift+PageDown')
      await setClipboard('not copied yet')
      await source.press('ControlOrMeta+c')
      await expect.poll(clipboard).not.toBe('not copied yet')
      const partial = await clipboard()
      const partialLines = partial.split('\n').length
      const renderedLines = await rendered.count()
      const domSelection = await page.evaluate(() => getSelection()?.toString() ?? '')
      expect(text.slice(COPY_ANCHOR, COPY_ANCHOR + partial.length)).toBe(partial)
      expect(partialLines).toBeGreaterThan(initialLastLine + 2 * pageLines)
      expect(partialLines).toBeGreaterThan(renderedLines)
      expect(domSelection.length).toBeGreaterThan(0)
      expect(partial.length).toBeGreaterThan(domSelection.length)
      expect(await clipboardEvents()).toEqual({ copy: 0, paste: 0 })
      await setClipboard('not copied yet')
      // oxlint-disable-next-line typescript/no-deprecated -- Only execCommand gives script the copy event of the context and Edit menus.
      expect(await page.evaluate(() => document.execCommand('copy'))).toBe(true)
      await expect.poll(clipboard).toBe(partial)
      expect(await clipboardEvents()).toEqual({ copy: 1, paste: 0 })
      await mkdir(SHOT_DIR, { recursive: true })
      await code.screenshot({ path: join(SHOT_DIR, `copy-selection-${process.pid}.png`) })

      await setClipboard('PASTED_FIRST\nPASTED_SECOND')
      await source.press('ControlOrMeta+v')
      expect(await clipboardEvents()).toEqual({ copy: 1, paste: 0 })
      expect(await source.textContent()).not.toContain('PASTED_')
      expect(await readFile(sourcePath, 'utf8')).toBe(text)
      await setClipboard('not copied yet')
      await source.press('ControlOrMeta+a')
      await source.press('ControlOrMeta+c')
      await expect.poll(clipboard).toBe(text)
      await scroller.evaluate((node) => { node.scrollTop = node.scrollHeight })
      await expect.poll(lastRenderedLine).toBe(COPY_LINES.length)
      await writeFile(join(SHOT_DIR, `copy-${process.pid}.json`), JSON.stringify({
        fileLines: COPY_LINES.length, fileChars: text.length, initialRendered, initialLastLine, pageLines, presses,
        partialChars: partial.length, partialLines, renderedLines, domSelectionChars: domSelection.length,
      }, null, 2) + '\n')
      expect(tripwire.pageErrors).toEqual([])
      expect(tripwire.warnings).toEqual([])
    } catch (error) {
      await mkdir(SHOT_DIR, { recursive: true })
      await saveFailureShot(page, `screenshots/code-preview/copy-failure-${process.pid}`)
      await writeFile(join(SHOT_DIR, `copy-failure-${process.pid}.json`), JSON.stringify({
        url: page.url(), pageErrors: tripwire.pageErrors, warnings: tripwire.warnings,
        aria: await page.locator('body').ariaSnapshot(),
      }, null, 2) + '\n')
      throw error
    }
  } finally {
    try { await browser?.close() } finally { await scaffold.close() }
  }
})
