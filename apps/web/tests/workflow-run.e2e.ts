/** Cold replay of a released workflow Session through the generic tool row. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden,
  launchWebScaffold, seedSession, watchConsole, webSnapshotMode,
  type WebScaffold,
} from './scaffold.ts'
import { expandOwningTurnProcess, newEnglishPage, REPO_ROOT, saveFailureShot } from './support.ts'

const MODE = webSnapshotMode()
const SNAPSHOT_DIR = fileURLToPath(new URL('../../../snapshots/web/workflow-run', import.meta.url))
const PARENT_FIXTURE = join(REPO_ROOT, 'snapshots/session/workflow-run/session.v4.jsonl')

describe.skipIf(MODE === 'record')('web e2e: historical workflow Session', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({})
    const id = await seedSession(scaffold, await readFile(PARENT_FIXTURE, 'utf8'), 'workflow-history-web-e2e')
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.getByRole('treeitem').first().click()
    await page.locator(`[data-row-key="session:${id}"]`).click()
  }, 120_000)

  afterAll(async () => {
    try { await browser?.close() } finally { await scaffold?.close() }
  })

  it('opens the original tool arguments and result from the Session history', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-workflow-history'))
    const call = page.locator('[data-tool="workflow"]')
    await expandOwningTurnProcess(page, call)
    await call.getByRole('button', { expanded: false }).click()
    const text = await call.innerText()
    expect(text).toContain('snapshot-flow')
    expect(text).toContain('WF_CHILD_OK')
    expect(text).toContain('Return value:')
    const snapshot = await captureStableAria(page, '[data-tool="workflow"]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'ui.expected.md'), snapshot, MODE)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
    await assertFixtureInventory(SNAPSHOT_DIR, ['ui.expected.md'])
  })
})
