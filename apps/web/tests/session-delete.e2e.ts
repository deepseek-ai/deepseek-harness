// Permanent deletion through the sidebar row menu in two windows, then reload
// from the Host baseline. The deleted Session has a side conversation, a
// subagent, and an ordinary fork; this flow makes no model calls.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { Browser, Locator, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  acknowledgeReloadConnectionLoss, launchWebScaffold, seedSession, watchConsole, type WebScaffold,
} from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

// The seed is another scenario's committed fixture, reused read-only: every
// member only needs one closed recording.
const SEED = fileURLToPath(new URL('../../../snapshots/web/seeded-history/session.v3.jsonl', import.meta.url))
const ROOT = brandString<SessionId>('session-delete-root-web-e2e')
const SIDE = brandString<SessionId>('session-delete-side-web-e2e')
const SUBAGENT = brandString<SessionId>('session-delete-subagent-web-e2e')
const FORK = brandString<SessionId>('session-delete-fork-web-e2e')
const UNOPENED = brandString<SessionId>('session-delete-unopened-web-e2e')
const UNOPENED_TITLE = 'Untitled'

describe('web e2e: deleting a Session from the sidebar removes it with its children', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let other: Page
  let tripwire: ReturnType<typeof watchConsole>
  let otherTripwire: ReturnType<typeof watchConsole>
  let rootTitle: string
  let forkTitle: string

  /**
   * Expand the Ungrouped group when it renders collapsed so its rows are
   * addressable, then return the section holding them.
   * @param target - the window to inspect.
   * @returns the expanded Ungrouped section locator.
   */
  async function ungroupedSection(target: Page): Promise<Locator> {
    const header = target.getByText('Ungrouped', { exact: true })
    const groupRow = header.locator('..').locator('..')
    await expect.poll(async () => {
      if (await groupRow.count() === 0) return 'absent'
      if (await groupRow.getAttribute('aria-expanded') !== 'true') {
        await header.click()
        return 'collapsed'
      }
      return 'expanded'
    }, { timeout: 15_000 }).toBe('expanded')
    return groupRow.locator('..')
  }

  /**
   * Open the row menu of one Session, re-hovering if a projection update
   * replaces the row before its hover-only button becomes visible.
   * @param target - the window holding the row.
   * @param title - the Session's title.
   */
  async function openRowMenu(target: Page, title: string): Promise<void> {
    const row = sessionRow(target, title)
    const button = row.getByRole('button', { name: `Session actions for ${title}` })
    await expect.poll(async () => {
      await row.hover()
      return await button.isVisible()
    }, { timeout: 10_000 }).toBe(true)
    await button.click()
  }

  function sessionRow(target: Page, title: string): Locator {
    return target.getByRole('treeitem').filter({ has: target.getByText(title, { exact: true }) })
  }

  async function storedIds(): Promise<readonly string[]> {
    return (await scaffold.ctx.sessionPersistence.list()).map(snapshot => String(snapshot.header.id)).sort()
  }

  beforeAll(async () => {
    scaffold = await launchWebScaffold({})
    const fixture = await readFile(SEED, 'utf8')
    await seedSession(scaffold, fixture, ROOT)
    await seedSession(scaffold, fixture, SIDE, undefined, { parent: { sessionId: ROOT, origin: 'side' } })
    await seedSession(scaffold, fixture, SUBAGENT, undefined, { parent: { sessionId: ROOT, origin: 'subagent' } })
    await seedSession(scaffold, fixture, FORK, undefined, { parent: { sessionId: ROOT } })
    // Not renamed, opened, or resumed: the sidebar lists it as Untitled.
    await seedSession(scaffold, fixture, UNOPENED)
    rootTitle = (await scaffold.ctx.sessionController.rename({ sessionId: ROOT, title: 'Delete target' })).title
    forkTitle = (await scaffold.ctx.sessionController.rename({ sessionId: FORK, title: 'Fork of the target' })).title
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    other = await newEnglishPage(browser)
    tripwire = watchConsole(page)
    otherTripwire = watchConsole(other)
    for (const target of [page, other]) {
      await target.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await target.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    }
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('deletes the open Session from one window while another window confirms the same deletion', async () => {
    onTestFailed(async () => {
      await saveFailureShot(page, 'web-e2e-session-delete')
      await saveFailureShot(other, 'web-e2e-session-delete-other')
    })
    expect(await storedIds()).toEqual([FORK, ROOT, SIDE, SUBAGENT, UNOPENED].map(String).sort())
    await ungroupedSection(page)
    await ungroupedSection(other)
    const root = sessionRow(page, rootTitle)
    await expect.poll(() => root.count(), { timeout: 10_000 }).toBe(1)
    await root.click()
    await expect.poll(() => root.getAttribute('aria-selected'), { timeout: 10_000 }).toBe('true')

    // The second window opens its confirmation first and keeps it open
    // until the first window's deletion has finished.
    await openRowMenu(other, rootTitle)
    await other.getByRole('menuitem', { name: 'Delete', exact: true }).click()
    const otherDialog = other.getByRole('dialog', { name: 'Delete this session?' })
    await otherDialog.waitFor({ timeout: 10_000 })

    // Delete is the last item, after archive, in the error color.
    await openRowMenu(page, rootTitle)
    // Labels only: the shortcut hint beside a label varies by platform.
    const labels = () => page.getByRole('menuitem').locator('[class*="itemLabel"]').allTextContents()
    await expect.poll(async () => (await labels()).slice(-2), { timeout: 10_000 }).toEqual(['Archive session', 'Delete'])
    const colors = await page.getByRole('menuitem', { name: 'Delete', exact: true }).evaluate((item) => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--dsw-alias-state-error-primary)'
      document.body.append(probe)
      const expected = getComputedStyle(probe).color
      probe.remove()
      return { actual: getComputedStyle(item).color, expected }
    })
    expect(colors.actual).toBe(colors.expected)
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Delete this session?' })
    await dialog.waitFor({ timeout: 10_000 })
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect.poll(() => page.getByRole('dialog').count(), { timeout: 1_000 }).toBe(0)
    await expect.poll(() => page.getByText('Deleted', { exact: true }).count(), { timeout: 10_000 }).toBe(1)

    // The Session, its side conversation, and its subagent are gone from the
    // Host; the fork keeps its own copy, and the registry holds no residue.
    await expect.poll(storedIds, { timeout: 10_000 }).toEqual([FORK, UNOPENED].map(String).sort())
    expect([...scaffold.ctx.workspaceRegistry.archivedSessionIds]).toEqual([])
    await expect.poll(() => root.count(), { timeout: 10_000 }).toBe(0)
    await expect.poll(() => sessionRow(page, forkTitle).count(), { timeout: 10_000 }).toBe(1)
    const current = await page.evaluate(() => localStorage.getItem('dsh.sessions.current'))
    expect(current === null ? undefined : (JSON.parse(current) as { sessionId?: string }).sessionId).toBeUndefined()
    await expect.poll(() => sessionRow(other, rootTitle).count(), { timeout: 10_000 }).toBe(0)

    // The second confirmation finds the Session already gone and reports the
    // same outcome.
    await otherDialog.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect.poll(() => other.getByRole('dialog').count(), { timeout: 1_000 }).toBe(0)
    await expect.poll(() => other.getByText('Deleted', { exact: true }).count(), { timeout: 10_000 }).toBe(1)
    expect(await storedIds()).toEqual([FORK, UNOPENED].map(String).sort())

    // Reload: the rows are rebuilt from the Host baseline.
    const warningStart = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    acknowledgeReloadConnectionLoss(tripwire, warningStart)
    await ungroupedSection(page)
    await expect.poll(() => sessionRow(page, forkTitle).count(), { timeout: 15_000 }).toBe(1)
    expect(await sessionRow(page, rootTitle).count()).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
    expect(otherTripwire.pageErrors).toEqual([])
    expect(otherTripwire.warnings).toEqual([])
  }, 120_000)

  it('deletes a Session that was never opened, without reloading', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-session-delete-unopened'))
    await ungroupedSection(page)
    const row = sessionRow(page, UNOPENED_TITLE)
    await expect.poll(() => row.count(), { timeout: 10_000 }).toBe(1)

    // No rename, open, or resume before the deletion: its Agent has not been
    // restored, so only the forwarded deletion event can remove the row.
    await openRowMenu(page, UNOPENED_TITLE)
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Delete this session?' })
    await dialog.waitFor({ timeout: 10_000 })
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect.poll(() => page.getByText('Deleted', { exact: true }).count(), { timeout: 10_000 }).toBe(1)

    // The forwarded deletion event removes the row without a reload.
    await expect.poll(() => row.count(), { timeout: 10_000 }).toBe(0)
    expect(await storedIds()).toEqual([String(FORK)])
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 120_000)
})
