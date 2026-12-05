/**
 * Rewind through the retract action: every sent message offers the control,
 * confirming on the first Turn shows the no-completed-turn Toast, and
 * confirming on a later Turn's sent message continues the conversation from
 * before it in a new Session under the same title and archives the source.
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { launchWebScaffold, seedSession, watchConsole, type WebScaffold } from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const SEED = fileURLToPath(new URL('../../../snapshots/web/seeded-history/session.v3.jsonl', import.meta.url))
const REWIND = fileURLToPath(new URL('../../../packages/experimental/client-ui-rewind', import.meta.url))
const TITLE = 'Release checklist'
const RETRACT_LABEL = 'Retract and redo from here'
const CONFIRM_TITLE = 'Confirm retract'
const CONFIRM_ACTION = 'Retract and archive'
const NO_TURN_NOTICE = 'This conversation has no completed turn before this message'
const SECOND_PROMPT = 'Now summarize what you read'

describe('web e2e: rewind', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>
  let source: SessionId

  beforeAll(async () => {
    // No replay fixture: a retraction forks without a model call, so a stray stream fails loud.
    scaffold = await launchWebScaffold({ profile: { packages: [{ dir: REWIND, enabled: true }] } })
    const workspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd)
    source = await seedSession(scaffold, await readFile(SEED, 'utf8'), 'rewind')
    await workspace.attachSession(source)
    await scaffold.ctx.sessionController.rename({ sessionId: source, title: TITLE })
    const resolved = await scaffold.ctx.sessionController.resolveAgent(source)
    if ('error' in resolved) throw resolved.error
    const session = resolved.agent.session
    session.append('turn/start', { turn: 2 })
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: SECOND_PROMPT }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    await page.setViewportSize({ width: 1600, height: 900 })
    tripwire = watchConsole(page)
    await page.addInitScript((sessionId) => {
      localStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId }))
    }, source)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  })

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('shows the no-completed-turn Toast on the first Turn, then confirms and continues from before the second prompt', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-rewind'))
    const mainInput = page.locator('[data-composer-input]')
    const mainEditable = mainInput.and(page.locator('[contenteditable="true"]'))
    await mainEditable.waitFor()

    const retractions = page.locator(`button[aria-label="${RETRACT_LABEL}"]`)
    await expect.poll(() => retractions.count(), { timeout: 10_000 }).toBe(2)

    // Confirming on the first Turn shows the Toast and leaves the conversation unarchived.
    await retractions.first().click()
    const dialog = page.getByRole('dialog', { name: CONFIRM_TITLE })
    await dialog.waitFor()
    await dialog.getByRole('button', { name: CONFIRM_ACTION }).click()
    await page.getByText(NO_TURN_NOTICE).waitFor()
    expect(scaffold.ctx.workspaceRegistry.archivedSessionIds.includes(source)).toBe(false)

    const existing = new Set(scaffold.ctx.sessions.list().map(session => session.id))
    await retractions.nth(1).click()
    await dialog.waitFor()
    await dialog.getByRole('button', { name: CONFIRM_ACTION }).click()
    await expect.poll(() => scaffold.ctx.sessions.list().find(session => !existing.has(session.id)), { timeout: 15_000 }).toBeDefined()
    const child = scaffold.ctx.sessions.list().find(session => !existing.has(session.id))!
    expect(child.header.isSeeded).toBe(true)
    // The child continues from before the retracted message: it inherits the first Turn only.
    expect(child.snapshotEvents().filter(event => event.type === 'turn/start').map(event => event.data.turn)).toEqual([1])
    // The child takes the source's place: it names the source, which is archived with the rewind.
    expect(child.header).toMatchObject({ origin: 'rewind', parentSession: source })
    await expect.poll(() => scaffold.ctx.workspaceRegistry.archivedSessionIds.includes(source), { timeout: 10_000 }).toBe(true)
    // The child opens in the main area under the source's title; the retracted message is gone and the composer stays empty.
    await expect.poll(() => page.locator('[role="treeitem"][aria-selected="true"]').textContent(), { timeout: 10_000 }).toContain(TITLE)
    await expect.poll(() => page.locator('[role="treeitem"][aria-selected="true"]').textContent(), { timeout: 10_000 }).not.toContain(`${TITLE} (`)
    // The archived source leaves the list; the list shows the child only.
    await expect.poll(() => page.locator('[role="treeitem"]', { hasText: TITLE }).count(), { timeout: 10_000 }).toBe(1)
    await expect.poll(() => page.getByText(SECOND_PROMPT).count(), { timeout: 10_000 }).toBe(0)
    expect(await mainEditable.textContent()).toBe('')

    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })
})
