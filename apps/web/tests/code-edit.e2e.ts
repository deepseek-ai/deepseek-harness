/** Editing code files through the shipped Web composition, a replayed Session, and real workspace files. */
import { mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Locator, type Page } from 'playwright'
import { expect, it } from 'vitest'
import { launchWebScaffold, watchConsole, webSnapshotMode } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, saveFailureShot } from './support.ts'

const FIXTURE = fileURLToPath(new URL('../../../snapshots/web/lifecycle-chrome/session.v3.jsonl', import.meta.url))
const PAGING_PATCH = fileURLToPath(new URL('../../../snapshots/web/document-preview/paging.patch.yml', import.meta.url))
const SHOT_DIR = fileURLToPath(new URL('../../../.artifacts/screenshots/code-edit', import.meta.url))
/** More lines than the two pages that `PAGING_PATCH` allows, so a preview starts out incomplete. */
const LINES = Array.from({ length: 130 }, (_, index) => `export const value${index + 1} = '行 ${index + 1}'`)

/** The previewed file and its controls. */
interface Preview {
  readonly page: Page
  readonly cwd: string
  readonly column: Locator
  readonly code: Locator
  readonly source: Locator
  readonly save: Locator
  readonly dirty: Locator
  readonly dialog: Locator
  /** Expand the right sidebar of the Session on screen and show its workspace files. */
  showFiles: () => Promise<void>
  /** Open a workspace file in its own tab. */
  open: (name: string) => Promise<void>
  /** Open a workspace file and start editing it, with the cursor at its start. */
  edit: (name: string) => Promise<void>
  tab: (name: string) => Locator
  disk: (name: string) => Promise<string>
  firstLine: () => Promise<string | null>
}

/** Run `scenario` beside a finished Session whose workspace holds `files`. */
async function withWorkspace(
  name: string, files: Record<string, string | Uint8Array>, scenario: (preview: Preview) => Promise<void>,
): Promise<void> {
  const scaffold = await launchWebScaffold({
    replayFixture: FIXTURE, paceMs: 5, compareReplaySession: false, extraOverlayPath: PAGING_PATCH,
  })
  let browser: Browser | undefined
  try {
    const cwd = join(scaffold.workspaceCwd, 'workspace')
    await mkdir(cwd, { recursive: true })
    for (const [file, content] of Object.entries(files)) await writeFile(join(cwd, file), content)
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
      await settled
      const column = page.locator('[data-rightbar-col]')
      const showFiles = async () => {
        await page.locator('[data-sidebar-right-expand]').click()
        await column.locator('[data-sidebar-right-guide-entry="files"]').click()
      }
      await showFiles()
      const code = column.locator('[data-code-viewer]').filter({ visible: true })
      const source = code.getByRole('textbox', { name: 'Code', exact: true })
      const tab = (title: string) => column.locator('[data-dockkit-tab]').filter({ visible: true, has: page.getByText(title, { exact: true }) })
      const open = async (file: string) => {
        await tab('Files').click()
        await column.locator('[data-files-entry="file"]').getByRole('button', { name: file, exact: true }).click()
        await code.locator('.cm-line').first().waitFor()
      }
      await scenario({
        page, cwd, column, code, source, tab, open, showFiles,
        save: code.locator('[data-code-viewer-save]'),
        dirty: column.locator('[data-dockkit-tab-dirty]'),
        dialog: page.getByRole('dialog', { name: 'Unsaved changes' }),
        edit: async (file) => {
          await open(file)
          await code.locator('[data-code-viewer-edit]').click()
          await code.locator('[data-code-viewer-exit-edit]').waitFor()
          // Edit mode starts with the text focused, so typing needs no click.
          await expect.poll(() => source.evaluate(node => node === document.activeElement)).toBe(true)
          await source.press('ControlOrMeta+Home')
        },
        disk: file => readFile(join(cwd, file), 'utf8'),
        firstLine: () => code.locator('.cm-line').first().textContent(),
      })
      expect(tripwire.pageErrors).toEqual([])
      expect(tripwire.warnings).toEqual([])
    } catch (error) {
      await mkdir(SHOT_DIR, { recursive: true })
      await saveFailureShot(page, `screenshots/code-edit/${name}-failure-${process.pid}`)
      throw error
    }
  } finally {
    try { await browser?.close() } finally { await scaffold.close() }
  }
}

it.skipIf(webSnapshotMode() === 'record')('edits a complete file after previewing part of it, and saves it with its BOM and line endings', async () => {
  const long = `\ufeff${LINES.join('\r\n')}\r\n`
  // The GBK bytes come long after the first page, which therefore still shows.
  const legacy = Buffer.concat([Buffer.from('const ascii = 0\n'.repeat(20_000)), Buffer.of(0xd6, 0xd0)])
  await withWorkspace('save', { 'long.ts': long, 'legacy.ts': legacy }, async (preview) => {
    const { page, column, code, source, save, dirty, tab, open, edit, disk, firstLine } = preview
    await open('long.ts')
    await column.locator('[data-textpreview-more]').waitFor()
    await edit('long.ts')
    expect(await column.locator('[data-textpreview-more]').count()).toBe(0)
    expect(await save.isDisabled()).toBe(true)
    expect(await dirty.count()).toBe(0)

    await page.keyboard.type('// edited')
    await source.press('Enter')
    await dirty.waitFor()
    expect(await code.locator('[data-code-viewer-dirty]').count()).toBe(0)
    await mkdir(SHOT_DIR, { recursive: true })
    await column.screenshot({ path: join(SHOT_DIR, `editing-${process.pid}.png`) })
    await source.press('ControlOrMeta+s')
    await expect.poll(() => disk('long.ts')).toBe(`\ufeff// edited\r\n${LINES.join('\r\n')}\r\n`)
    await expect.poll(() => dirty.count()).toBe(0)

    // A key of the app's shortcuts reaches the app instead of the text.
    await source.press('ControlOrMeta+/')
    const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
    await shortcuts.waitFor()
    await page.keyboard.press('Escape')
    await expect.poll(() => shortcuts.count()).toBe(0)
    expect(await firstLine()).toBe('// edited')
    await source.focus()

    // Undo stops at the saved text first; the text there is clean, and on both sides of it is not.
    await page.keyboard.type('x')
    await dirty.waitFor()
    await source.press('ControlOrMeta+z')
    await expect.poll(() => dirty.count()).toBe(0)
    await source.press('ControlOrMeta+z')
    await dirty.waitFor()
    await source.press('ControlOrMeta+Shift+Z')
    await expect.poll(() => dirty.count()).toBe(0)

    // Unsaved text, its undo history, and the find panel survive hiding the tab.
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin })
    await page.evaluate(() => navigator.clipboard.writeText('// pasted\r\n// twice\r\n'))
    await source.press('ControlOrMeta+Home')
    await source.press('ControlOrMeta+v')
    await dirty.waitFor()
    await source.press('ControlOrMeta+f')
    const find = code.getByRole('textbox', { name: 'Find', exact: true })
    await find.fill('twice')
    await tab('Files').click()
    await expect.poll(() => code.count()).toBe(0)
    expect(await tab('long.ts').getAttribute('data-dockkit-tab-dirty')).not.toBeNull()
    await tab('long.ts').click()
    await dirty.waitFor()
    expect(await firstLine()).toBe('// pasted')
    expect(await find.inputValue()).toBe('twice')
    await find.press('ControlOrMeta+s')
    await expect.poll(() => disk('long.ts')).toBe(`\ufeff// pasted\r\n// twice\r\n// edited\r\n${LINES.join('\r\n')}\r\n`)
    await expect.poll(() => dirty.count()).toBe(0)
    await source.press('ControlOrMeta+z')
    await dirty.waitFor()
    expect(await firstLine()).toBe('// edited')

    await open('legacy.ts')
    await code.locator('[data-code-viewer-edit]').click()
    await page.getByRole('alert').filter({ hasText: 'Not a UTF-8 text file, so it cannot be edited.' }).waitFor()
    await expect.poll(() => code.locator('[data-code-viewer-edit]').count()).toBe(0)
    expect(await source.getAttribute('aria-readonly')).toBe('true')
    await writeFile(join(preview.cwd, 'legacy.ts'), 'export const fixed = 1\n')
    await code.locator('[data-code-viewer-edit]').waitFor()
  })
})

it.skipIf(webSnapshotMode() === 'record')('asks before an outside change, a closed tab, or a reloaded page drops unsaved text', async () => {
  await withWorkspace('keep', { 'draft.ts': 'export const value = 1\n', 'other.ts': 'export const other = 2\n' }, async (preview) => {
    const { page, cwd, column, source, save, dirty, dialog, tab, open, edit, disk, firstLine } = preview
    const write = (content: string) => writeFile(join(cwd, 'draft.ts'), content)
    const conflict = column.locator('[data-textpreview-conflict]')
    await edit('draft.ts')

    // Nothing is unsaved, so the outside change replaces the text and edit mode goes on.
    await write('// theirs 1\n')
    await expect.poll(firstLine).toBe('// theirs 1')
    expect(await source.getAttribute('aria-readonly')).toBe('false')

    await page.keyboard.type('/* mine */ ')
    await dirty.waitFor()
    await write('// theirs 2\n')
    await conflict.filter({ hasText: 'The file on disk was modified' }).waitFor()
    expect(await save.isDisabled()).toBe(false)
    expect(await conflict.locator('button').count()).toBe(0)
    expect(await source.evaluate(node => node === document.activeElement)).toBe(true)
    await mkdir(SHOT_DIR, { recursive: true })
    await column.screenshot({ path: join(SHOT_DIR, `conflict-${process.pid}.png`) })
    expect(await disk('draft.ts')).toBe('// theirs 2\n')

    // Saving over a changed file asks before force saving.
    await save.click()
    const forceDialog = page.getByRole('dialog', { name: 'The file on disk was modified' })
    await forceDialog.waitFor()
    await forceDialog.getByRole('button', { name: 'Force save' }).click()
    await expect.poll(() => disk('draft.ts')).toBe('/* mine */ // theirs 1\n')
    await expect.poll(() => dirty.count()).toBe(0)
    expect(await conflict.count()).toBe(0)

    await source.click()
    await source.press('ControlOrMeta+Home')
    await page.keyboard.type('again ')
    await rm(join(cwd, 'draft.ts'))
    await column.locator('[data-textpreview-meta-failed]').waitFor()
    await save.click()
    const deletedDialog = page.getByRole('dialog', { name: 'The file on disk was deleted' })
    await deletedDialog.waitFor()
    await deletedDialog.getByRole('button', { name: 'Force save' }).click()
    await expect.poll(() => disk('draft.ts').catch(() => undefined)).toBe('again /* mine */ // theirs 1\n')
    await expect.poll(() => dirty.count()).toBe(0)

    await source.click()
    await page.keyboard.type('dropped ')
    await write('// theirs 3\n')
    await conflict.filter({ hasText: 'The file on disk was modified' }).waitFor()
    await column.locator('[data-textpreview-tool="reload"]').click()
    await dialog.getByRole('button', { name: 'Discard', exact: true }).click()
    await expect.poll(firstLine).toBe('// theirs 3')
    expect(await dirty.count()).toBe(0)

    // Closing the hidden tab selects it to ask.
    await source.press('ControlOrMeta+Home')
    await page.keyboard.type('// kept ')
    await open('other.ts')
    await tab('draft.ts').hover()
    await tab('draft.ts').locator('[data-dockkit-tab-close]').click()
    await dialog.waitFor()
    await page.screenshot({ path: join(SHOT_DIR, `close-${process.pid}.png`) })
    await dialog.getByRole('button', { name: 'Cancel' }).last().click()
    await expect.poll(() => dialog.count()).toBe(0)
    expect(await firstLine()).toBe('// kept // theirs 3')

    // The page asks before it unloads.
    await source.click()
    const leaving = page.waitForEvent('dialog')
    await page.evaluate(() => { setTimeout(() => { location.reload() }) })
    const question = await leaving
    expect(question.type()).toBe('beforeunload')
    await question.dismiss()
    expect(await firstLine()).toBe('// kept // theirs 3')

    // Discarding closes the tab, and the disk keeps the last saved text.
    await tab('draft.ts').hover()
    await tab('draft.ts').locator('[data-dockkit-tab-close]').click()
    await dialog.getByRole('button', { name: 'Discard', exact: true }).click()
    await expect.poll(() => tab('draft.ts').count()).toBe(0)
    expect(await disk('draft.ts')).toBe('// theirs 3\n')
  })
})

it.skipIf(webSnapshotMode() === 'record')('keeps unsaved text and saved undo history while another session shows', async () => {
  await withWorkspace('switch', { 'draft.txt': 'export const value = 1\n' }, async (preview) => {
    const { page, source, dirty, dialog, tab, showFiles, edit, disk, firstLine } = preview
    const finished = page.getByRole('treeitem').filter({ hasText: 'Reply with the single word' }).last()
    // No recent view keeps a session without messages, so only its edited tab does.
    const blank = page.getByRole('button', { name: 'New session', exact: true }).last()
    await blank.click()
    await expect.poll(() => finished.getAttribute('aria-selected')).toBe('false')
    await showFiles()
    await edit('draft.txt')
    await page.keyboard.type('// kept ')
    await dirty.waitFor()

    await finished.click()
    await expect.poll(() => tab('draft.txt').count()).toBe(0)
    await blank.click()
    await dirty.waitFor()
    expect(await firstLine()).toBe('// kept export const value = 1')
    await source.press('ControlOrMeta+s')
    await expect.poll(() => disk('draft.txt')).toBe('// kept export const value = 1\n')
    await expect.poll(() => dirty.count()).toBe(0)

    // Clean edit mode still keeps the editor and its undo history across a Session switch.
    await finished.click()
    await expect.poll(() => tab('draft.txt').count()).toBe(0)
    await blank.click()
    await source.focus()
    await source.press('ControlOrMeta+z')
    await dirty.waitFor()
    expect(await firstLine()).toBe('export const value = 1')

    await tab('draft.txt').hover()
    await tab('draft.txt').locator('[data-dockkit-tab-close]').click()
    await dialog.getByRole('button', { name: 'Discard', exact: true }).click()
    await expect.poll(() => tab('draft.txt').count()).toBe(0)
  })
})

it.skipIf(webSnapshotMode() === 'record')('keeps the text in place while edit mode starts, saves, follows a touched file, and ends', async () => {
  await withWorkspace('steady', { 'steady.ts': 'export const value = 1\nexport const next = 2\n' }, async (preview) => {
    const { page, cwd, column, code, source, dirty, open, disk, firstLine } = preview
    await open('steady.ts')
    // A hover waits until the sidebar has stopped moving.
    await code.locator('[data-code-viewer-edit]').hover()
    // A save on this machine takes one or two frames, so only a look at every frame notices what it moves.
    await page.evaluate(() => {
      const places = new Set<string>()
      Object.assign(globalThis, { places })
      const look = (): void => {
        const text = document.createRange()
        text.selectNodeContents(document.querySelector('.cm-line')!)
        const { x, y } = text.getBoundingClientRect()
        places.add(`${Math.round(x)}, ${Math.round(y)}`)
        requestAnimationFrame(look)
      }
      look()
    })
    await code.locator('[data-code-viewer-edit]').click()
    await code.locator('[data-code-viewer-exit-edit]').waitFor()
    await source.press('ControlOrMeta+Home')
    await page.keyboard.type('/* mine */ ')
    await source.press('ControlOrMeta+s')
    await expect.poll(() => dirty.count()).toBe(0)

    // Touching the file changes its version, not its content.
    let read = false
    page.on('response', (response) => { read ||= response.url().includes('workspaceFiles/readBytes') })
    await expect.poll(async () => {
      // The Host's watcher drops a change that follows another one, such as the save, within 50 ms.
      await utimes(join(cwd, 'steady.ts'), new Date(), new Date())
      return read
    }).toBe(true)
    await source.press('ControlOrMeta+z')
    await dirty.waitFor()
    expect(await firstLine()).toBe('export const value = 1')
    await source.press('ControlOrMeta+s')
    await expect.poll(() => disk('steady.ts')).toBe('export const value = 1\nexport const next = 2\n')
    await expect.poll(() => dirty.count()).toBe(0)
    expect(await column.locator('[data-textpreview-conflict]').count()).toBe(0)

    await code.locator('[data-code-viewer-exit-edit]').click()
    await code.locator('[data-code-viewer-edit]').waitFor()
    expect(await page.evaluate(() => [...(globalThis as typeof globalThis & { places: Set<string> }).places])).toHaveLength(1)
  })
})
