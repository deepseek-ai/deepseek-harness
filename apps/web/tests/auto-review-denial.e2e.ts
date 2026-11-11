// Web e2e scenario: a cold recording renders one reviewed response whose
// denied call stopped its allowed sibling, a run_code call reviewed as one
// call, and a safe-call response that skipped the review, without replaying a
// reviewer or model call. The real persistence reader, shipped Web
// composition, Auto review projection, conversation assembler, Tool rows,
// Auto review panel, and Trajectory all participate.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden,
  launchWebScaffold, seedSession, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { expandOwningTurnProcess, newEnglishPage, saveFailureShot, WEB_FIXTURE_TIME } from './support.ts'

import { AUTO_REVIEW_FIXTURE, captureAutoReviewState, reviewMark } from './auto-review-fixture.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('../../../snapshots/web/auto-review-denial', import.meta.url))
const FIXTURE = fileURLToPath(new URL('../../../snapshots/web/auto-review-denial/session.v4.jsonl', import.meta.url))
const UI_EXPECTED = fileURLToPath(new URL('../../../snapshots/web/auto-review-denial/ui.expected.md', import.meta.url))
const PANEL_EXPECTED = fileURLToPath(new URL('../../../snapshots/web/auto-review-denial/panel.expected.md', import.meta.url))
const MODE = webSnapshotMode()

const SEED_ID = 'auto-review-denial-web-e2e'
const DENIED_RESULT = 'Error: Auto review rejected call 2 of your response, so it was not executed.'

describe.skipIf(MODE === 'record')('web e2e: cold Auto review denial', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    const fixture = await readFile(FIXTURE, 'utf8')
    const rows = fixture.trim().split(/\r?\n/u).slice(1).map(line => JSON.parse(line) as {
      type?: string
      data?: Record<string, unknown>
      ignorable?: boolean
    })
    expect(rows.filter(row => row.type === 'plugin:auto-review/review').map(row => [row.data?.kind, row.ignorable]))
      .toEqual([['reviewed', true], ['reviewed', true], ['exempt', true]])
    expect(rows.find(row => row.type === 'tool/result' && JSON.stringify(row.data).includes(DENIED_RESULT))?.data)
      .toMatchObject({ error: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED' } })

    scaffold = await launchWebScaffold(AUTO_REVIEW_FIXTURE)
    await seedSession(scaffold, fixture, SEED_ID, undefined, { createdAt: WEB_FIXTURE_TIME })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    await page.clock.setFixedTime(WEB_FIXTURE_TIME)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })

    const groupRow = page.locator('[role="treeitem"]').first()
    await groupRow.waitFor({ timeout: 15_000 })
    await groupRow.click()
    const sessionRow = page.locator('[role="treeitem"]').nth(1)
    await sessionRow.waitFor({ timeout: 10_000 })
    await sessionRow.click()
    const call = page.locator('[data-tool="bash"]').first()
    await expandOwningTurnProcess(page, call)
    await call.waitFor({ state: 'visible', timeout: 15_000 })
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('badges every call with its review and shows the denied and stopped calls', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-auto-review-denial'))
    const denied = page.locator('[data-tool="bash"]').first()
    const reads = page.locator('[data-tool="read"]')
    await expect.poll(() => reads.count()).toBe(2)
    const stopped = reads.nth(0)
    const safe = reads.nth(1)
    const runCode = page.locator('[data-tool="run_code"]')

    // Calls that ran show the shield alone; the rejected and stopped calls name their outcome.
    await expect.poll(() => reviewMark(denied, 'reviewer'))
      .toEqual({ label: 'Auto review: High risk · Forbidden', word: 'Rejected', tone: 'danger', slashed: false })
    await expect.poll(() => reviewMark(stopped, 'reviewer'))
      .toEqual({ label: 'Auto review: Low risk · Requested', word: 'Stopped', tone: 'warning', slashed: false })
    await expect.poll(() => reviewMark(runCode, 'reviewer'))
      .toEqual({ label: 'Auto review: Low risk · Implied', word: null, tone: 'neutral', slashed: false })
    await expect.poll(() => reviewMark(safe, 'safe-call'))
      .toEqual({ label: 'Auto review: Safe call · Not reviewed', word: null, tone: 'neutral', slashed: false })
    await denied.locator('[data-auto-review-badge="reviewer"]').hover()
    await expect.poll(() => page.getByRole('tooltip').textContent()).toBe('Auto review: High risk · Forbidden')
    await page.mouse.move(0, 0)
    await page.getByRole('tooltip').waitFor({ state: 'detached' })

    // A call that did not run keeps its ordinary summary; only the mark names the outcome.
    expect(await denied.getByText('Rejected', { exact: true }).count()).toBe(1)
    expect(await denied.getByText('Remove the build directory', { exact: true }).count()).toBe(1)
    expect(await safe.getByText('Stopped', { exact: true }).count()).toBe(0)
    expect(await page.getByText('Tool execution rejected by user', { exact: true }).count()).toBe(0)

    const access = page.locator('button[aria-label^="Access mode"]').first()
    await expect.poll(() => access.getAttribute('aria-label'), { timeout: 10_000 })
      .toBe('Access mode, current: Auto review')

    await captureAutoReviewState(page, 'deny-collapsed')
    const collapsed = (await captureStableAria(page, '[class*="centerCol"]', scaffold.workspaceCwd))
      .split(SEED_ID).join('{{seededId}}')

    for (const card of [denied, stopped]) {
      const row = card.locator('[data-expandable]').first()
      await row.click()
      await expect.poll(() => row.getAttribute('aria-expanded')).toBe('true')
    }
    await denied.getByText('Tool was not executed. Reason: The user asked to keep build/ for comparison. Deleting it is forbidden.', { exact: true })
      .waitFor({ state: 'visible' })
    const stoppedText = /^Auto review allowed this call but rejected another call in the same response, so the tool was not executed\./u
    await stopped.getByText(stoppedText)
      .waitFor({ state: 'visible' })

    await captureAutoReviewState(page, 'deny-expanded')
    const expanded = (await captureStableAria(page, '[class*="centerCol"]', scaffold.workspaceCwd))
      .split(SEED_ID).join('{{seededId}}')

    await page.getByRole('tab', { name: 'Trajectory', exact: true }).click()
    const ledger = page.locator('[data-trajectory-scroll]')
    await ledger.locator('table[data-scroll-ready="true"]').waitFor({ timeout: 15_000 })
    const nativeRecord = ledger.locator('tr[data-kind="tool"]').filter({ hasText: 'rm -rf build' })
    await expect.poll(() => nativeRecord.textContent()).toContain(DENIED_RESULT)
    await nativeRecord.click()
    for (const tab of ['Summary', 'Result']) {
      await page.getByRole('tab', { name: tab, exact: true }).click()
      const panel = page.getByRole('tabpanel', { name: tab })
      await panel.getByText(DENIED_RESULT, { exact: false }).first().waitFor({ state: 'visible' })
      expect(await panel.getByText('AutoReviewDeniedError: AUTO_REVIEW_DENIED', { exact: true }).count()).toBe(0)
    }
    await captureAutoReviewState(page, 'deny-trajectory')
    const trajectory = (await captureStableAria(page, '[class*="centerCol"]', scaffold.workspaceCwd))
      .split(SEED_ID).join('{{seededId}}')
    await compareOrRefreshGolden(UI_EXPECTED,
      `## Collapsed\n\n${collapsed.trim()}\n\n## Expanded\n\n${expanded.trim()}\n\n## Trajectory\n\n${trajectory.trim()}`, MODE)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 60_000)

  it('lists every reviewed and safe call in the Auto review panel and filters them', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-auto-review-denial-panel'))
    await page.getByRole('tab', { name: 'Chat', exact: true }).click()
    await page.locator('[data-auto-review-header]').click()
    const rows = page.locator('li[data-auto-review-row]')
    await expect.poll(() => rows.evaluateAll(nodes => nodes.map(node => [
      node.getAttribute('data-auto-review-row'), node.getAttribute('data-outcome'),
    ]))).toEqual([
      ['auto-review-safe-call', 'allowed'],
      ['auto-review-run-code', 'allowed'],
      ['auto-review-stopped-call', 'stopped'],
      ['auto-review-denied-call', 'rejected'],
    ])
    const panel = page.locator('[data-auto-review-panel]')
    await captureAutoReviewState(page, 'deny-panel')
    const unfiltered = (await captureStableAria(page, '[data-auto-review-panel]', scaffold.workspaceCwd))
      .split(SEED_ID).join('{{seededId}}')

    await panel.locator('button[data-auto-review-filter="outcome"]').click()
    await page.getByRole('menuitem', { name: 'Rejected', exact: true }).click()
    await page.keyboard.press('Escape')
    await expect.poll(() => panel.locator('button[data-auto-review-filter="outcome"]').textContent()).toBe('Outcome: Rejected')
    await expect.poll(() => rows.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-auto-review-row'))))
      .toEqual(['auto-review-denied-call'])
    await panel.getByRole('button', { name: 'Clear filters', exact: true }).click()
    await panel.locator('button[data-auto-review-filter="decider"]').click()
    await page.getByRole('menuitem', { name: 'Safe call', exact: true }).click()
    await page.keyboard.press('Escape')
    await expect.poll(() => rows.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-auto-review-row'))))
      .toEqual(['auto-review-safe-call'])
    await compareOrRefreshGolden(PANEL_EXPECTED, unfiltered.trim(), MODE)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 60_000)

  it('keeps its snapshot inventory closed', async () => {
    await assertFixtureInventory(SNAPSHOT_DIR, [
      'panel.expected.md', 'ui.expected.md', 'session.v3.jsonl', 'session.v4.jsonl',
    ])
  })
})
