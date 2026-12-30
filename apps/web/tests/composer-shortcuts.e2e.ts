/** Enter handling across composer sizes, suggestion menus and application shortcuts. */
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from 'playwright'
import { expect, it, onTestFailed, onTestFinished } from 'vitest'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { launchWebScaffold, watchConsole, webSnapshotMode } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, saveFailureShot, writeComposerDraft } from './support.ts'

it('preserves the composer draft and menu for application Enter combinations', async () => {
  const scaffold = await launchWebScaffold({})
  const events: SessionEvent[] = []
  const off = scaffold.ctx.on('session/event', (_session, event) => { events.push(event) })
  try {
    const browser = await chromium.launch()
    let failurePage: Page | undefined
    try {
      const page = await newEnglishPage(browser)
      failurePage = page
      const tripwire = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl)
      await connectFreshWorkspace(page, scaffold.workspaceCwd, 'composer-shortcuts')
      const input = page.locator('[data-composer-input][contenteditable="true"]').first()
      for (const draft of ['unsent draft', '/']) {
        await writeComposerDraft(page, input, draft)
        const markup = await input.innerHTML()
        for (const chord of ['Alt+Enter', 'Meta+Alt+Enter', 'Control+Alt+Enter', 'Control+Meta+Enter', 'Meta+Shift+Enter', 'Control+Shift+Enter']) {
          await input.press(chord)
          expect(await input.innerHTML(), `${draft}: ${chord}`).toBe(markup)
        }
        await input.press('Escape')
      }
      await writeComposerDraft(page, input, 'first line')
      await input.press('Shift+Enter')
      await page.keyboard.type('second line')
      expect(await input.innerText()).toBe('first line\nsecond line')
      expect(events.filter(event => event.type === 'user/message')).toHaveLength(0)
      expect(tripwire.pageErrors).toEqual([])
      expect(tripwire.warnings).toEqual([])
    } catch (error) {
      if (failurePage !== undefined) await saveFailureShot(failurePage, 'web-e2e-composer-shortcuts')
      throw error
    } finally {
      await browser.close()
    }
  } finally {
    off()
    await scaffold.close()
  }
})

it.skipIf(webSnapshotMode() === 'record')('resizing closes suggestions and preserves a multiline message through submission', async () => {
  const scaffold = await launchWebScaffold({
    replayFixture: fileURLToPath(new URL('../../../snapshots/web/live-interactions/session.v4.jsonl', import.meta.url)),
    compareReplaySession: false,
  })
  const events: SessionEvent[] = []
  const off = scaffold.ctx.on('session/event', (_session, event) => { events.push(event) })
  const browserPromise = chromium.launch()
  onTestFinished(async () => {
    off()
    try { await (await browserPromise).close() }
    finally { await scaffold.close() }
  })
  const page = await newEnglishPage(await browserPromise)
  onTestFailed(() => saveFailureShot(page, 'web-e2e-composer-expand'))
  const tripwire = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspace(page, scaffold.workspaceCwd, 'composer-expand')
  const card = page.locator('[data-composer-card]')
  const input = card.locator('[data-composer-input]')
  const expand = card.getByRole('button', { name: 'Expand composer', exact: true })
  const collapse = card.getByRole('button', { name: 'Collapse composer', exact: true })
  const menu = page.getByRole('listbox', { name: 'Trigger suggestions' })
  const sent = () => events.filter(event => event.type === 'user/message' && event.data.source.kind === 'user')

  const first = 'Reply with a one-sentence description of event sourcing,'
  const second = 'then stop.'
  const writeThreeLines = async (last: string): Promise<void> => {
    await writeComposerDraft(page, input, 'one')
    await input.press('Shift+Enter')
    await page.keyboard.type('two')
    await input.press('Shift+Enter')
    await page.keyboard.type(last)
  }
  await writeThreeLines('three')
  await expand.click()
  await writeComposerDraft(page, input, first)
  await page.keyboard.press('Enter')
  await page.keyboard.type(second)
  const draft = `${first}\n${second}`
  await expect.poll(() => input.innerText()).toBe(draft)
  expect(sent()).toHaveLength(0)
  await collapse.click()
  await input.press('Enter')
  await expect.poll(() => events.find(event => event.type === 'turn/end')?.data.reason.kind, { timeout: 30_000 })
    .toBe('completed')
  expect(sent()).toMatchObject([{ data: { content: [{ type: 'text', text: draft }] } }])
  await expect.poll(() => input.textContent()).toBe('')

  for (const toggle of [expand, collapse]) {
    await writeThreeLines('@')
    await menu.waitFor()
    await toggle.click()
    await menu.waitFor({ state: 'hidden' })
    expect(await input.innerText()).toBe('one\ntwo\n@')
    await writeComposerDraft(page, input, '')
  }

  await writeThreeLines('three')
  await expand.click()
  await writeComposerDraft(page, input, '/go')
  await menu.getByRole('option', { name: /^Goal Set or view the goal/, selected: true }).waitFor()
  await input.press('Enter')
  await menu.waitFor({ state: 'hidden' })
  await expect.poll(() => input.textContent()).toBe('/goal ')
  expect(sent()).toHaveLength(1)
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
}, 60_000)
