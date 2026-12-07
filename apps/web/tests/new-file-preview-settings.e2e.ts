/** The General settings switch replaces the Code preview's editor through the shipped Web composition and persists it. */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold, watchConsole, webSnapshotMode } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, openSettings } from './support.ts'

const FIXTURE = fileURLToPath(new URL('../../../snapshots/web/lifecycle-chrome/session.v3.jsonl', import.meta.url))

it.skipIf(webSnapshotMode() === 'record')('switches open code previews between the default and new editors from General settings', async () => {
  const scaffold = await launchWebScaffold({ replayFixture: FIXTURE, paceMs: 5, compareReplaySession: false })
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const cwd = join(scaffold.workspaceCwd, 'workspace')
  await mkdir(cwd, { recursive: true })
  await writeFile(join(cwd, 'sample.ts'), 'const answer = 42\nexport { answer }\n')
  const page = await newEnglishPage(browser)
  const tripwire = watchConsole(page)
  const patch = () => readFile(join(scaffold.harnessHome, 'profiles', 'scaffold', 'cordis.patch.yml'), 'utf8')
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  const toggle = settings.getByRole('switch', { name: 'Enable new file preview', exact: true })
  const setNewPreview = async (enabled: boolean) => {
    await openSettings(page, 'en')
    await expect.poll(() => toggle.isEnabled()).toBe(true)
    expect(await toggle.getAttribute('aria-checked')).toBe(String(!enabled))
    await toggle.click()
    await expect.poll(() => toggle.getAttribute('aria-checked')).toBe(String(enabled))
    await expect.poll(patch).toContain(`newFilePreview: ${String(enabled)}`)
    await settings.getByRole('button', { name: 'Close', exact: true }).last().click()
    await settings.waitFor({ state: 'detached' })
  }

  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await openSettings(page, 'en')
  await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('false')
  await settings.getByRole('button', { name: 'Close', exact: true }).last().click()
  await settings.waitFor({ state: 'detached' })

  await connectFreshWorkspace(page, scaffold.workspaceCwd)
  const settled = scaffold.whenTurnSettled()
  const input = page.locator('[data-composer-input]').first()
  await input.fill('Reply with the single word LIGHTHOUSE and stop.')
  await input.press('Enter')
  await settled
  await page.getByText('LIGHTHOUSE', { exact: true }).waitFor()
  await page.locator('[data-sidebar-right-expand]').click()
  await page.locator('[data-sidebar-right-guide-entry="files"]').click()
  const column = page.locator('[data-rightbar-col]')
  await column.locator('[data-files-entry="file"]').getByRole('button', { name: 'sample.ts', exact: true }).click()
  const preview = column.locator('[data-textpreview-url]')
  const viewer = preview.locator('[data-document-viewer-menu]')
  const code = preview.locator('[data-code-preview]')
  const viewerChoices = async () => {
    await viewer.click()
    const choices = await page.getByRole('menuitem').allInnerTexts()
    await page.keyboard.press('Escape')
    return choices
  }
  await code.locator('.md-code-block').waitFor()
  expect(await code.locator('.cm-editor').count()).toBe(0)
  expect(await viewer.innerText()).toBe('Code')
  expect(await viewerChoices()).toEqual(['Code', 'Plain text'])

  await setNewPreview(true)
  await code.locator('.cm-editor').waitFor()
  expect(await code.getByRole('textbox', { name: 'Code', exact: true }).getAttribute('aria-readonly')).toBe('true')
  expect(await code.getByRole('button', { name: 'Find in file', exact: true }).count()).toBe(1)
  expect(await viewer.innerText()).toBe('Code')
  expect(await viewerChoices()).toEqual(['Code', 'Plain text'])

  await setNewPreview(false)
  await code.locator('.md-code-block').waitFor()
  expect(await code.locator('.cm-editor').count()).toBe(0)
  await expect.poll(() => viewer.innerText()).toBe('Code')
  expect(await viewerChoices()).toEqual(['Code', 'Plain text'])
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})
