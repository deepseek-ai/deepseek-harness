// Web e2e scenario: a cold recording renders one reviewed response whose
// denied call stopped its allowed sibling, a run_code call reviewed as one
// call, and a safe-call response that skipped the review, without replaying a
// reviewer or model call. The real persistence reader, shipped Web
// composition, Auto mode projection, conversation assembler, Tool rows,
// and Trajectory all participate.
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

import { AUTO_REVIEW_FIXTURE, callOf, captureAutoReviewState, gapToMark, lineBlank, reviewMark } from './auto-review-fixture.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('../../../snapshots/web/auto-review-denial', import.meta.url))
const FIXTURE = fileURLToPath(new URL('../../../snapshots/web/auto-review-denial/session.v4.jsonl', import.meta.url))
const UI_EXPECTED = fileURLToPath(new URL('../../../snapshots/web/auto-review-denial/ui.expected.md', import.meta.url))
const MODE = webSnapshotMode()

const SEED_ID = 'auto-review-denial-web-e2e'
const DENIED_RESULT = 'Error: The auto-permission reviewer rejected call 2 of your response, so it was not executed.'

describe.skipIf(MODE === 'record')('web e2e: cold Auto mode denial', () => {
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
    const denied = callOf(page.locator('[data-tool="bash"]').first())
    const reads = page.locator('[data-tool="read"]')
    await expect.poll(() => reads.count()).toBe(2)
    const stopped = callOf(reads.nth(0))
    const safe = callOf(reads.nth(1))
    const runCode = callOf(page.locator('[data-program-call="run_code"]'))

    // Calls that ran show the shield alone; the rejected and stopped calls name their outcome.
    await expect.poll(() => reviewMark(denied, 'reviewer'))
      .toEqual({ label: 'Rejected: conflicts with instructions', word: 'Rejected', tone: 'danger', slashed: false })
    await expect.poll(() => reviewMark(stopped, 'reviewer'))
      .toEqual({ label: 'Stopped: another call was rejected', word: 'Stopped', tone: 'warning', slashed: false })
    await expect.poll(() => reviewMark(runCode, 'reviewer'))
      .toEqual({ label: 'Allowed: low risk', word: null, tone: 'neutral', slashed: false })
    await expect.poll(() => reviewMark(safe, 'safe-call'))
      .toEqual({ label: 'Allowed: safe action', word: null, tone: null, slashed: false })
    // Each mark follows its row's summary line.
    for (const call of [denied, stopped, runCode, safe]) expect(await gapToMark(call)).toBe(8)
    // The blank end of a line opens and closes its row, and shows the row as hovered, with a mark and
    // without one. A sub-call is reviewed with its program call, so its row has no mark.
    const program = runCode.locator('[data-disclosure-row]').first()
    const programBlank = await lineBlank(runCode)
    // The row changes color through a transition; read the color it ends at.
    const rowColor = () => program.evaluate(async (row) => {
      await Promise.all(row.getAnimations().map(animation => animation.finished))
      return getComputedStyle(row).color
    })
    const idle = await rowColor()
    await program.hover()
    const hovered = await rowColor()
    expect(hovered).not.toBe(idle)
    await page.mouse.move(0, 0)
    expect(await rowColor()).toBe(idle)
    await programBlank.header.hover({ position: programBlank.position })
    expect(await rowColor()).toBe(hovered)
    await programBlank.header.click({ position: programBlank.position })
    await expect.poll(() => program.getAttribute('aria-expanded')).toBe('true')
    const subCall = callOf(page.locator('[data-subcalls] [data-sample="bash"]'))
    expect(await gapToMark(subCall)).toBeNull()
    const subCallRow = subCall.locator('[data-disclosure-row]').first()
    const subCallBlank = await lineBlank(subCall)
    for (const open of ['true', 'false']) {
      await subCallBlank.header.click({ position: subCallBlank.position })
      await expect.poll(() => subCallRow.getAttribute('aria-expanded')).toBe(open)
    }
    await programBlank.header.click({ position: programBlank.position })
    await expect.poll(() => program.getAttribute('aria-expanded')).toBe('false')
    await denied.locator('[data-auto-review-badge="reviewer"]').hover()
    await expect.poll(() => page.getByRole('tooltip').textContent()).toBe('Rejected: conflicts with instructions')
    await page.mouse.move(0, 0)
    await page.getByRole('tooltip').waitFor({ state: 'detached' })

    // A call that did not run keeps its ordinary summary; only the mark names the outcome.
    expect(await denied.getByText('Rejected', { exact: true }).count()).toBe(1)
    expect(await denied.getByText('Remove the build directory', { exact: true }).count()).toBe(1)
    expect(await safe.getByText('Stopped', { exact: true }).count()).toBe(0)
    expect(await page.getByText('Tool execution rejected by user', { exact: true }).count()).toBe(0)

    const access = page.locator('button[aria-label^="Access mode"]').first()
    await expect.poll(() => access.getAttribute('aria-label'), { timeout: 10_000 })
      .toBe('Access mode, current: Auto')

    expect(await page.getByRole('button', { name: 'Open Auto mode', exact: true }).count()).toBe(0)
    expect(await page.locator('[data-auto-review-header]').count()).toBe(0)
    await page.getByRole('button', { name: 'Open right sidebar', exact: true }).click()
    await page.locator('[data-sidebar-right-guide]').waitFor({ state: 'visible' })
    expect(await page.locator('[data-sidebar-right-guide-entry="auto-review"]').count()).toBe(0)
    expect(await page.locator('[data-auto-review-panel]').count()).toBe(0)
    await captureAutoReviewState(page, 'sidebar-without-auto-review')
    await page.getByRole('button', { name: 'Collapse right sidebar', exact: true }).click()
    await page.locator('[data-sidebar-right-guide]').waitFor({ state: 'hidden' })
    await page.mouse.move(0, 0)
    await page.getByRole('tooltip').waitFor({ state: 'detached' })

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
    const stoppedText = /^Auto mode allowed this call but rejected another call in the same response, so the tool was not executed\./u
    await stopped.getByText(stoppedText)
      .waitFor({ state: 'visible' })
    for (const call of [denied, stopped]) expect(await gapToMark(call)).toBe(8)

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

  it('keeps its snapshot inventory closed', async () => {
    await assertFixtureInventory(SNAPSHOT_DIR, [
      'ui.expected.md', 'session.v3.jsonl', 'session.v4.jsonl',
    ])
  })
})
