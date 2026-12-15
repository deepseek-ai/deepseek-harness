// Web e2e scenario: assistant IconActions belong to the settled answer, so
// they arrive with `turn/end` and not before. The recorded turn narrates in
// plain text before its tool call, which is the event order that would show the
// footer beside mid-turn narration for the seconds a tool runs and then move it
// down. A `hang` sidecar on the SECOND model call parks the turn after the
// narration and the tool result are durable, so the running state is stable by
// construction rather than by timing; stopping from that park writes the
// `turn/end` that hands the footer to the turn's transcript tail.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import type { Browser, Locator, Page } from 'playwright'
import { chromium, devices, webkit } from 'playwright'
import { afterEach, describe, expect, it, onTestFailed, onTestFinished, vi } from 'vitest'
import type { ReplayOverrideDoc } from '@deepseek-ai/dsh-llm-replay'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import {
  acknowledgeReloadConnectionLoss, assertFixtureInventory, captureStableAria, compareOrRefreshGolden, fixtureUserPrompts,
  launchWebScaffold, recordFixture, seedSession, watchConsole, webSnapshotMode, type LaunchOptions, type WebScaffold,
} from './scaffold.ts'
import { createChatScrollFixture } from './chat-scroll-fixture.ts'
import { openSettings, connectFreshWorkspace, expandOwningTurnProcess, newEnglishPage, saveFailureShot, WEB_FIXTURE_TIME } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('../../../snapshots/web/turn-tail-actions', import.meta.url))
const FIXTURE = join(SNAPSHOT_DIR, 'session.v3.jsonl')
// Three goldens for the same message: parked mid-turn, aborted, and completed.
const RUNNING_EXPECTED = join(SNAPSHOT_DIR, 'running.expected.md')
const SETTLED_EXPECTED = join(SNAPSHOT_DIR, 'settled.expected.md')
const USAGE_EXPANDED_EXPECTED = join(SNAPSHOT_DIR, 'usage-expanded.expected.md')
const COMPLETED_EXPECTED = join(SNAPSHOT_DIR, 'completed.expected.md')
const FOCUSED_EXPECTED = join(SNAPSHOT_DIR, 'focused.expected.md')
const MODE = webSnapshotMode()

// The recording must carry text in the SAME assistant message as the tool
// call; a Think-only step would leave nothing for the footer to attach to and
// the scenario would pass against either implementation.
const NARRATION = 'Reading the workspace now.'
const PROMPT = `Begin your reply with the plain sentence "${NARRATION}" as text, and in that same message call the bash tool with the command "echo alpha". After the tool result, reply with the single word DONE and stop.`

/**
 * Focus the Copy IconAction and wait for the tooltip the running golden records.
 *
 * `Tooltip` ignores focus while the last input came from a pointer, and any
 * keydown clears that flag, so a focus that follows this scenario's own clicks
 * raises no bubble. Clear the flag with a key that moves nothing, then focus
 * and wait for the bubble rather than assuming its commit landed.
 * @param page - page containing the Copy button.
 * @param button - the Copy button to focus.
 */
async function expectFocusTooltip(page: Page, button: Locator): Promise<void> {
  await page.keyboard.press('Shift')
  await button.focus()
  await page.getByRole('tooltip', { name: 'Copy', exact: true }).waitFor({ timeout: 10_000 })
}

describe('web e2e: assistant IconActions wait for the turn to end', () => {
  let scaffold: WebScaffold | undefined
  let browser: Browser | undefined
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>
  let sessionEvents: SessionEvent[]
  let sidecarDir: string | undefined

  afterEach(async () => {
    // close() carries the fixture-consumption tripwire, so its failure is the
    // scenario's failure; run every teardown step, then rethrow what failed.
    const failures: unknown[] = []
    await browser?.close().catch((error: unknown) => failures.push(error))
    browser = undefined
    const closing = scaffold
    scaffold = undefined
    await closing?.close().catch((error: unknown) => failures.push(error))
    if (sidecarDir !== undefined) await rm(sidecarDir, { recursive: true, force: true }).catch((error: unknown) => failures.push(error))
    sidecarDir = undefined
    vi.restoreAllMocks()
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, 'turn-tail-actions teardown failed')
  })

  /** Boot scaffold + page, materializing the sidecar before the replay row installs. */
  async function launch(options: Pick<LaunchOptions, 'paceMs' | 'extraOverlayPath'> & {
    buildOverride?: (sidecarHome: string) => ReplayOverrideDoc
  } = {}): Promise<void> {
    const { buildOverride, ...replayOptions } = options
    sessionEvents = []
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    if (MODE !== 'record') {
      // Playwright records real installation time; align Host time before booting it.
      await page.clock.install({ time: WEB_FIXTURE_TIME })
      const now = await page.evaluate(() => Date.now())
      const startedAt = performance.now()
      vi.spyOn(Date, 'now').mockImplementation(() => now + Math.floor(performance.now() - startedAt))
    }
    let overridePath: string | undefined
    if (buildOverride !== undefined) {
      sidecarDir = await mkdtemp(join(tmpdir(), 'dsh-web-e2e-sidecar-'))
      overridePath = join(sidecarDir, 'replay.override.json')
      await writeFile(overridePath, JSON.stringify(buildOverride(sidecarDir)))
    }
    const replay = {
      replayFixture: FIXTURE,
      ...overridePath === undefined ? {} : { replayOverride: overridePath },
      compareReplaySession: overridePath === undefined,
      // Throughput snapshots require a nonzero interval between replayed chunks.
      paceMs: 1,
      ...replayOptions,
    }
    scaffold = await launchWebScaffold(MODE === 'record' ? {} : replay)
    scaffold.ctx.on('session/event', (_session, event: SessionEvent) => { sessionEvents.push(event) })
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
  }

  /** Send the recorded prompt with the settled barrier pre-armed (returned wrapped so the caller can act mid-turn). */
  async function sendPrompt(timeoutMs?: number): Promise<{ settled: ReturnType<WebScaffold['whenTurnSettled']> }> {
    const input = page.locator('[data-composer-input]').first()
    await input.waitFor({ timeout: 10_000 })
    const settled = scaffold!.whenTurnSettled(timeoutMs)
    await input.fill(PROMPT)
    await input.press('Enter')
    return { settled }
  }

  it.skipIf(MODE !== 'record')('records the narrate-then-call turn live through the composer', async () => {
    await launch()
    onTestFailed(() => saveFailureShot(page, 'web-e2e-turn-tail-actions-record'))
    const { settled } = await sendPrompt(180_000)
    const sessionId = await settled
    await recordFixture(scaffold!, sessionId, FIXTURE)
  }, 200_000)

  it.skipIf(MODE === 'record')('matches the canonical persisted session', async () => {
    await launch()
    const { settled } = await sendPrompt(30_000)
    await settled
  })

  it.skipIf(MODE === 'record')('keeps usage without estimating activity from a loaded reply', async () => {
    await launch({ extraOverlayPath: fileURLToPath(new URL('./no-session-stats.overlay.yml', import.meta.url)) })
    onTestFailed(() => saveFailureShot(page, 'web-e2e-usage-only'))
    const { settled } = await sendPrompt()
    await settled
    await page.getByText('DONE', { exact: true }).waitFor()
    const dock = page.locator('[data-composer-dock]')
    await dock.getByRole('button', { name: '15.8K tok · Cache hit 50%' }).waitFor()
    expect(await dock.locator('[data-composer-stat="activity"]').count()).toBe(0)
    const reading = await captureStableAria(page, '[data-composer-dock]', scaffold!.workspaceCwd)
    await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'usage-only.expected.md'), reading, MODE)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })

  it.skipIf(MODE === 'record')('withholds the footer while the turn runs and grants it at turn/end', async () => {
    expect(fixtureUserPrompts(await readFile(FIXTURE, 'utf8'))).toEqual([PROMPT])
    let marker = ''
    // Patch the SECOND call: the first one delivers the narration and the tool
    // call as recorded, so the park happens with a durable mid-turn message.
    await launch({
      buildOverride: (sidecarHome) => {
        marker = join(sidecarHome, '.hang-ready')
        return { patches: [{ at: 1, entry: { kind: 'hang', readyFile: marker } }] }
      },
    })
    onTestFailed(() => saveFailureShot(page, 'web-e2e-turn-tail-actions'))
    // The barrier is armed before the park and awaited only after the stop
    // click, so its budget must cover the whole parked phase: marker poll,
    // live-state polls, and two captures with their stability windows. The
    // replay default (30s) leaves no headroom on a slow runner.
    const { settled } = await sendPrompt(120_000)
    // The marker IS the synchronization: the second call is provably parked,
    // so the first step's message and tool result are already durable.
    await expect.poll(() => existsSync(marker), { timeout: 20_000 }).toBe(true)
    const runningProcess = page.locator('[data-turn-process]')
    expect(await runningProcess.count()).toBe(0)
    await expect.poll(
      () => page.getByRole('status').filter({ hasText: 'Deep diving' }).isVisible(),
      { timeout: 10_000 },
    ).toBe(true)
    await page.locator('[data-streaming="true"]')
      .getByText('partial', { exact: true })
      .waitFor({ timeout: 10_000 })
    // Only the user bubble owns a footer (clock + copy; user bubbles carry no
    // branch action): the narration is not the answer yet.
    const copyButtons = page.getByRole('button', { name: 'Copy' })
    await expect.poll(() => copyButtons.count(), { timeout: 10_000 }).toBe(1)
    expect(await page.getByRole('button', { name: 'Branch into a new conversation' }).count()).toBe(0)
    await expectFocusTooltip(page, copyButtons.first())
    const running = await captureStableAria(page, '[class*="centerCol"]', scaffold!.workspaceCwd)
    await compareOrRefreshGolden(RUNNING_EXPECTED, running, MODE)

    // Closing the turn from the park is the state change under test: an
    // aborted turn is durably closed, so its transcript tail (the frozen
    // partial) takes the seat while the mid-turn narration keeps none.
    await page.getByRole('button', { name: 'Stop generating' }).click()
    await settled
    expect(sessionEvents.filter(e => e.type === 'turn/end').map(e => e.data.reason.kind)).toEqual(['aborted'])
    await page.locator('[data-turn-process]').waitFor({ timeout: 10_000 })
    await expect.poll(() => copyButtons.count(), { timeout: 10_000 }).toBe(2)
    await expect.poll(() => page.locator('[data-streaming="true"]').count(), { timeout: 10_000 }).toBe(0)
    // The settled golden records no bubble: this focus follows the Stop click,
    // which leaves the pointer owning the last input.
    await copyButtons.last().focus()
    const settledAria = await captureStableAria(page, '[class*="centerCol"]', scaffold!.workspaceCwd)
    await compareOrRefreshGolden(SETTLED_EXPECTED, settledAria, MODE)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 120_000)

  it.skipIf(MODE === 'record')('shows exact completed-Turn usage and expands its available facts', async () => {
    await launch({ paceMs: 5 })
    onTestFailed(() => saveFailureShot(page, 'web-e2e-turn-usage-expanded'))
    const { settled } = await sendPrompt(120_000)
    await settled

    const trigger = page.getByRole('button', { name: /Usage 15\.8K tok/ })
    await expect.poll(() => trigger.count(), { timeout: 10_000 }).toBe(1)
    expect(await trigger.getAttribute('aria-expanded')).toBe('false')
    expect(await trigger.textContent()).toBe('Usage 15.8K tok')
    const timeTrigger = page.getByRole('button', { name: /^Ran for \S+$/ })
    expect(await timeTrigger.count()).toBe(0)
    expect(await page.locator('[data-turn-tail]').getByText(/tok\/s|TTFT/).count()).toBe(0)
    expect(await page.getByRole('dialog').count()).toBe(0)

    await trigger.click()
    expect(await trigger.getAttribute('aria-expanded')).toBe('true')
    const dialog = page.getByRole('dialog', { name: 'Turn usage' })
    expect(await dialog.count()).toBe(1)
    expect(await dialog.getByText('deepseek-official/deepseek-v4-flash', { exact: true }).count()).toBe(1)
    expect(await dialog.getByText('49.7%', { exact: true }).count()).toBe(1)
    expect(await dialog.getByText('7,891 tok', { exact: true }).count()).toBe(1)
    expect(await dialog.getByText('7,808 tok', { exact: true }).count()).toBe(1)
    expect(await dialog.getByText('112 tok (42 tok reasoning)', { exact: true }).count()).toBe(1)
    expect(await dialog.getByText('15,811 tok', { exact: true }).count()).toBe(1)
    await page.keyboard.press('Escape')
    expect(await page.getByRole('dialog').count()).toBe(0)

    await trigger.click()

    const expanded = await captureStableAria(page, '[class*="centerCol"]', scaffold!.workspaceCwd)
    await compareOrRefreshGolden(USAGE_EXPANDED_EXPECTED, expanded, MODE)

    const warningStart = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    await expect.poll(() => trigger.count(), { timeout: 15_000 }).toBe(1)
    acknowledgeReloadConnectionLoss(tripwire, warningStart)
    expect(await timeTrigger.count()).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 120_000)

  it.skipIf(MODE === 'record')('folds the Turn process after the completed reply becomes the answer', async () => {
    await launch({ paceMs: 5 })
    onTestFailed(() => saveFailureShot(page, 'web-e2e-turn-tail-actions-completed'))
    const { settled } = await sendPrompt()
    await settled
    await expect.poll(() => page.getByText('DONE', { exact: true }).count(), { timeout: 10_000 }).toBe(1)
    const process = page.locator('[data-turn-process]')
    await expect.poll(() => process.count(), { timeout: 10_000 }).toBe(1)
    expect(await process.getAttribute('aria-expanded')).toBe('false')
    expect(await process.evaluate(element => getComputedStyle(element).borderBottomWidth)).toBe('1px')
    const processBottom = await process.evaluate(element =>
      element.closest<HTMLElement>('[data-chat-flow-kind="turn-process"]')?.getBoundingClientRect().bottom)
    // The hidden reasoning row separates the folded control from the intermediate reply, so it keeps the 12px reply gap.
    const leadTop = await page.getByText('Reading the workspace now.', { exact: true }).evaluate(element =>
      element.closest<HTMLElement>('[data-chat-flow-kind="assistant-step"]')?.getBoundingClientRect().top)
    expect(leadTop).toBe((processBottom ?? 0) + 12)
    await process.focus()
    const completed = await captureStableAria(page, '[class*="centerCol"]', scaffold!.workspaceCwd)
    await compareOrRefreshGolden(COMPLETED_EXPECTED, completed, MODE)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 60_000)

  it.skipIf(MODE === 'record').each([
    ['compact', 'Compact'], ['standard', 'Standard'], ['verbose', 'Verbose'],
  ] as const)('applies whole-Turn presentation in %s mode', async (mode, label) => {
    await launch()
    onTestFailed(() => saveFailureShot(page, 'web-e2e-turn-process-setting'))
    const { settled } = await sendPrompt()
    await settled
    const process = page.locator('[data-turn-process]')
    const tool = page.getByRole('button', { name: 'Bash Print alpha to stdout' })
    await process.waitFor({ timeout: 10_000 })
    expect(await process.getAttribute('aria-expanded')).toBe('false')
    expect(await tool.isVisible()).toBe(false)

    await openSettings(page, 'en')
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    await dialog.getByText('Work details', { exact: true }).locator('../..')
      .getByRole('button', { name: 'Detailed', exact: true }).click()
    await page.getByRole('menuitem', { name: label, exact: true }).click()
    await page.keyboard.press('Escape')

    expect(await process.count()).toBe(1)
    await expect.poll(async () => readFile(join(scaffold!.harnessHome, 'profiles', 'scaffold', 'cordis.patch.yml'), 'utf8'), { timeout: 5_000 })
      .toContain(`transcriptView: ${mode}`)

    const group = page.locator('[data-sample="bash"]').first().locator('xpath=ancestor::*[@data-chat-group-key]')
    const groupControl = group.locator('[data-process-activity]')
    if (mode === 'verbose') {
      expect(await process.isDisabled()).toBe(true)
      expect(await process.getAttribute('aria-expanded')).toBe('true')
      expect(await groupControl.isVisible()).toBe(false)
      expect(await tool.isVisible()).toBe(true)
    } else {
      expect(await process.getAttribute('aria-expanded')).toBe('false')
      expect(await tool.isVisible()).toBe(false)
      await process.click()
      expect(await groupControl.isVisible()).toBe(true)
      expect(await groupControl.getAttribute('aria-expanded')).toBe('false')
      expect(await tool.isVisible()).toBe(false)
      await groupControl.click()
      expect(await tool.isVisible()).toBe(true)
      await process.click()
    }

    await openSettings(page, 'en')
    const restored = page.getByRole('dialog', { name: 'Settings' })
    await restored.getByText('Work details', { exact: true }).locator('../..')
      .getByRole('button', { name: label, exact: true }).click()
    await page.getByRole('menuitem', { name: 'Standard', exact: true }).click()
    await page.keyboard.press('Escape')
    await process.waitFor({ timeout: 10_000 })
    expect(await process.getAttribute('aria-expanded')).toBe('false')
    expect(await tool.isVisible()).toBe(false)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 60_000)

  it.skipIf(MODE === 'record')('keeps a focused process member open when the completed reply arrives', async () => {
    await launch({ paceMs: 200 })
    onTestFailed(() => saveFailureShot(page, 'web-e2e-turn-tail-actions-focused'))
    const { settled } = await sendPrompt()
    const tool = page.getByRole('button', { name: 'Bash Print alpha to stdout' })
    await expandOwningTurnProcess(page, page.locator('[data-sample="bash"]').first())
    await tool.waitFor({ timeout: 30_000 })
    await tool.focus()
    expect(await tool.evaluate(element => element.ownerDocument.activeElement === element)).toBe(true)
    await settled
    await expect.poll(() => page.getByText('DONE', { exact: true }).count(), { timeout: 10_000 }).toBe(1)
    const process = page.locator('[data-turn-process]')
    await expect.poll(() => process.count(), { timeout: 10_000 }).toBe(1)
    expect(await process.getAttribute('aria-expanded')).toBe('true')
    expect(await tool.evaluate(element => element.ownerDocument.activeElement === element)).toBe(true)
    const focused = await captureStableAria(page, '[class*="centerCol"]', scaffold!.workspaceCwd)
    await compareOrRefreshGolden(FOCUSED_EXPECTED, focused, MODE)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 60_000)

  it.skipIf(MODE === 'record')('keeps a closed fixture inventory', async () => {
    await assertFixtureInventory(
      SNAPSHOT_DIR,
      [
        'completed.expected.md', 'focused.expected.md', 'running.expected.md', 'session.v3.jsonl',
        'settled.expected.md', 'usage-expanded.expected.md', 'usage-only.expected.md',
      ],
    )
  })
})

it('keeps copy tooltips hidden during a WebKit touch copy', async () => {
  const scaffold = await launchWebScaffold({})
  const browserPromise = webkit.launch()
  onTestFinished(async () => {
    try { await (await browserPromise).close() }
    finally { await scaffold.close() }
  })
  const browser = await browserPromise
  const context = await browser.newContext({
    ...devices['iPhone 13'], locale: 'en-US', viewport: { width: 1280, height: 900 },
  })
  const page = await context.newPage()
  // LAN HTTP pages use the clipboard fallback on iOS.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
  })
  const fixture = await createChatScrollFixture({ markerPrefix: 'TOOLTIP_TOUCH', title: 'Touch tooltips', turns: 1 })
  await seedSession(scaffold, fixture.log, 'tooltip-touch-web-e2e')
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await connectFreshWorkspace(page, scaffold.workspaceCwd, 'tooltip-touch')
  await page.getByRole('button', { name: 'Search sessions' }).click()
  await page.getByRole('textbox', { name: 'Search session names', exact: true }).fill(fixture.markers.user(1))
  const result = page.getByRole('tree', { name: 'Search results' }).getByRole('treeitem')
  await expect.poll(() => result.count(), { timeout: 60_000 }).toBe(1)
  await result.click()
  await page.getByText(fixture.markers.assistant(1), { exact: false }).last().waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => matchMedia('(any-hover: hover)').matches)).toBe(false)
  const copy = page.getByRole('button', { name: 'Copy', exact: true }).last()
  await copy.tap()
  await expect.poll(() => page.getByRole('button', { name: 'Copied', exact: true }).count()).toBe(1)
  const duringCopy = await page.getByRole('tooltip').count()
  expect(duringCopy).toBe(0)
  await expect.poll(() => page.getByRole('button', { name: 'Copied', exact: true }).count(), { timeout: 10_000 }).toBe(0)
  // iOS may synthesize mouse entry when the checkmark is replaced by the copy icon.
  await copy.dispatchEvent('pointerover', { pointerType: 'mouse', bubbles: true })
  const afterCopy = await page.getByRole('tooltip').count()
  expect(afterCopy).toBe(0)
  await compareOrRefreshGolden(
    fileURLToPath(new URL('./expected/tooltip-touch/copy.expected.md', import.meta.url)),
    ['# Touch copy feedback', '', 'Copy succeeds and the button returns from Copied to Copy.',
      `Tooltips during copy feedback: ${duringCopy}`, `Tooltips after emulated mouse entry: ${afterCopy}`].join('\n'),
    webSnapshotMode(),
  )
})
