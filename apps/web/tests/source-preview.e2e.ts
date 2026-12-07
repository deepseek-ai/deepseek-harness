/** Source-line navigation, wrapping, and virtual viewport restoration through the shipped preview. */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import { expect, it } from 'vitest'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { launchWebScaffold, seedSession, watchConsole } from './scaffold.ts'
import { openSyntheticSession } from './synthetic-session.ts'
import { newEnglishPage } from './support.ts'

/** File links use the same scoped delegate as ordinary assistant Markdown. */
async function navigationFixture(): Promise<string> {
  await using fixture = await openSyntheticSession('source-preview-navigation')
  const { session } = fixture
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'Inspect source locations.' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('assistant/message', {
    stream: [], turn: 1, step: 1,
    message: createAssistantMessage({
      content: [{ type: 'text', text: '[SOURCE_TAIL](source.ts#L180) [SOURCE_START](source.ts#L1)' }],
      source: { provider: 'fixture', model: 'fixture' },
    }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  return [JSON.stringify({ type: 'session', version: SESSION_FORMAT_VERSION, id: '{{sessionId}}', createdAt: 0,
    cwd: '{{cwd}}', isSeeded: false, delegationDepth: 0 }),
  ...session.snapshotEvents().map(event => JSON.stringify(event)), ''].join('\n')
}

it('reveals unloaded source lines and restores their virtual viewport without stealing focus', async () => {
  const scaffold = await launchWebScaffold({
    extraOverlayPath: [
      fileURLToPath(new URL('../../../snapshots/web/document-preview/paging.patch.yml', import.meta.url)),
      fileURLToPath(new URL('../../../packages/client/ui-sidebar-documentpreview/tests/fixtures/new-file-preview.patch.yml', import.meta.url)),
    ],
  })
  let browser: Browser | undefined
  try {
    const source = Array.from({ length: 220 }, (_, index) => index === 0
      ? `const long = "${'source_columns_'.repeat(80)}";` : `const line${index + 1} = ${index + 1};`).join('\n')
    await writeFile(join(scaffold.workspaceCwd, 'source.ts'), source)
    await seedSession(scaffold, await navigationFixture(), 'source-preview-navigation')
    browser = await chromium.launch()
    const page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.locator('[role="treeitem"]').first().click()
    await page.locator('[role="treeitem"]').nth(1).click()
    await page.locator('[data-sidebar-right-expand]').click()
    await page.locator('[data-sidebar-right-guide-entry="files"]').click()
    const jump = page.getByRole('button', { name: 'SOURCE_TAIL', exact: true })
    await jump.click()
    const preview = page.locator('[data-code-preview]')
    const viewport = preview.locator('.cm-scroller')
    const target = preview.locator('[data-textpreview-mark="180"]')
    await target.waitFor()
    await expect.poll(() => target.evaluate((node) => {
      const row = node.getBoundingClientRect()
      const port = node.closest('.cm-scroller')!.getBoundingClientRect()
      return row.top >= port.top - 1 && row.bottom <= port.bottom + 1
    })).toBe(true)
    expect(await preview.locator('.cm-line').count()).toBeLessThan(180)
    expect(await jump.evaluate(node => node === document.activeElement)).toBe(true)
    const saved = await viewport.evaluate(node => node.scrollTop)
    expect(saved).toBeGreaterThan(0)
    await page.locator('[data-dockkit-tab]').filter({ has: page.getByText('Files', { exact: true }) }).click()
    await page.locator('[data-files-entry="file"]').getByRole('button', { name: 'source.ts', exact: true }).click()
    await expect.poll(async () => Math.abs(await viewport.evaluate(node => node.scrollTop) - saved)).toBeLessThanOrEqual(1)
    expect(await preview.locator('[data-textpreview-mark]').count()).toBe(0)
    await page.getByRole('button', { name: 'SOURCE_START', exact: true }).click()
    await preview.locator('[data-textpreview-mark="1"]').waitFor()
    const wrap = page.locator('[data-textpreview-tool="wrap"]')
    await wrap.click()
    await expect.poll(() => viewport.evaluate(node => node.scrollWidth - node.clientWidth)).toBeGreaterThan(100)
    await wrap.click()
    await expect.poll(() => viewport.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    await preview.getByRole('button', { name: 'Find in file' }).click()
    const find = preview.getByRole('textbox', { name: 'Find', exact: true })
    await find.pressSequentially('line180')
    await find.press('Enter')
    await page.setViewportSize({ width: 390, height: 844 })
    expect(await find.evaluate(node => node === document.activeElement)).toBe(true)
    await expect.poll(() => preview.evaluate((node) => {
      const bounds = node.getBoundingClientRect()
      return [...node.querySelectorAll('.cm-search input, .cm-search button, .cm-search label')].every((control) => {
        const box = control.getBoundingClientRect()
        return box.left >= bounds.left && box.right <= bounds.right && box.width > 0
      })
    })).toBe(true)
    await find.press('Escape')
    expect(tripwire.pageErrors).toEqual([])
  } finally {
    try { await browser?.close() } finally { await scaffold.close() }
  }
})
