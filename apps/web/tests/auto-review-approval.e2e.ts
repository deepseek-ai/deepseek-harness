// Web e2e scenario: a cold recording renders Auto review failures. The user
// allowed one failed review and rejected another, and a later failure under
// the `never` approval policy failed its call, without replaying a reviewer or
// model call. The real persistence reader, shipped Web composition, Auto
// review projection, conversation assembler, and Tool rows all participate.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden,
  launchWebScaffold, seedSession, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { newEnglishPage, saveFailureShot, WEB_FIXTURE_TIME } from './support.ts'

import { AUTO_REVIEW_FIXTURE, captureAutoReviewState } from './auto-review-fixture.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('../../../snapshots/web/auto-review-approval', import.meta.url))
const FIXTURE = fileURLToPath(new URL('../../../snapshots/web/auto-review-approval/session.v4.jsonl', import.meta.url))
const UI_EXPECTED = fileURLToPath(new URL('../../../snapshots/web/auto-review-approval/ui.expected.md', import.meta.url))
const MODE = webSnapshotMode()

/** Visible badge text without the visually hidden "Auto review:" label. */
function badgeText(text: string | null): string | null {
  return text?.replace(/^Auto review:/u, '') ?? null
}
const SEED_ID = 'auto-review-approval-web-e2e'
/** Bash rows: a completed call renders as a command sample, a call that did not run as a tool row. */
const BASH_ROWS = '[data-sample="bash"], [data-tool="bash"]'
const CAUSE = 'the review request to deepseek-official/deepseek-test failed (SERVER: review provider unavailable)'

describe.skipIf(MODE === 'record')('web e2e: cold Auto review failures the user allowed or rejected', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    const fixture = await readFile(FIXTURE, 'utf8')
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
    // Both turns hold calls; expand every collapsed turn process and process group before reading rows.
    await page.locator('[data-chat-turn]').nth(1).waitFor({ state: 'attached', timeout: 15_000 })
    for (const control of await page.locator('[data-turn-process]').all()) {
      if (await control.getAttribute('aria-expanded') === 'false') await control.click()
    }
    for (const header of await page.locator('[data-process-activity]').all()) {
      if (await header.isVisible() && await header.getAttribute('aria-expanded') === 'false') await header.click()
    }
    await page.locator(BASH_ROWS).nth(3).waitFor({ state: 'visible', timeout: 15_000 })
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('shows who decided each unreviewed call and why it did not run', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-auto-review-approval'))
    const calls = page.locator(BASH_ROWS)
    await expect.poll(() => calls.count()).toBe(4)
    const [allowed, rejected, sibling, failed] = [calls.nth(0), calls.nth(1), calls.nth(2), calls.nth(3)]
    const badge = (card: typeof calls, decider: string) => card.locator(`[data-auto-review-badge="${decider}"]`).first()
    for (const card of [allowed, rejected, sibling]) {
      await expect.poll(() => badge(card, 'user').textContent().then(badgeText)).toBe('You · Not reviewed')
    }
    await expect.poll(() => badge(failed, 'nobody').textContent().then(badgeText)).toBe('Not reviewed')

    expect(await allowed.getByText('Rejected by you', { exact: true }).count()).toBe(0)
    expect(await rejected.getByText('Rejected by you', { exact: true }).count()).toBe(1)
    expect(await sibling.getByText('Rejected by you', { exact: true }).count()).toBe(1)
    expect(await failed.getByText('Auto review couldn\'t run', { exact: true }).count()).toBe(1)
    expect(await page.getByText('Rejected by Auto review', { exact: true }).count()).toBe(0)

    const access = page.locator('button[aria-label^="Access mode"]').first()
    await expect.poll(() => access.getAttribute('aria-label'), { timeout: 10_000 })
      .toBe('Access mode, current: Auto review')
    await captureAutoReviewState(page, 'failure-collapsed')
    const collapsed = (await captureStableAria(page, '[class*="centerCol"]', scaffold.workspaceCwd))
      .split(SEED_ID).join('{{seededId}}')

    for (const card of [rejected, failed]) {
      const row = card.locator('[data-expandable]').first()
      await row.click()
      await expect.poll(() => row.getAttribute('aria-expanded')).toBe('true')
    }
    await rejected.getByText(`Auto review couldn't run and you rejected this call, so the tool was not executed. Cause: ${CAUSE}`, { exact: true })
      .waitFor({ state: 'visible' })
    await failed.getByText(`Auto review couldn't review this call, so the tool was not executed. Cause: ${CAUSE}`, { exact: true })
      .waitFor({ state: 'visible' })
    await captureAutoReviewState(page, 'failure-expanded')
    const expanded = (await captureStableAria(page, '[class*="centerCol"]', scaffold.workspaceCwd))
      .split(SEED_ID).join('{{seededId}}')

    await compareOrRefreshGolden(UI_EXPECTED, `## Collapsed\n\n${collapsed.trim()}\n\n## Expanded\n\n${expanded.trim()}`, MODE)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 60_000)

  it('keeps its snapshot inventory closed', async () => {
    await assertFixtureInventory(SNAPSHOT_DIR, [
      'ui.expected.md', 'session.v3.jsonl', 'session.v4.jsonl',
    ])
  })
})
