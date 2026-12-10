// PTC mode browser round trip with nested sub-calls and details selection, for each program format.
// Record: DSH_SNAPSHOT=record writes the current Session generation, then a keyless
// DSH_SNAPSHOT=refresh regenerates ui.expected.md.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import {
  acknowledgeReloadConnectionLoss, captureExpandedTurnProcessAria, captureStableAria, compareOrRefreshGolden, fixtureUserPrompts,
  launchWebScaffold, recordFixture, selectedSessionFixture, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { connectFreshWorkspace, expandOwningTurnProcess, expandProgramCalls, newEnglishPage, openSettings, saveFailureShot } from './support.ts'

const MODE = webSnapshotMode()

// Elicits the successful and failed sub-rows this scenario asserts.
const PROMPT = 'Using ONE run_code program: run bash `echo CODE_ROUND_OK`, then read the file missing.txt '
  + 'catching its error in the program. Use `inspect(...)` to display an object with both outcomes. Then reply DONE and stop.'

const VARIANTS = [
  { executionMode: 'per-call', dir: 'ptc-round', fixture: 'session.v3.jsonl' },
  { executionMode: 'persistent-in-memory', dir: 'ptc-round-scoped', fixture: 'session.v4.jsonl' },
] as const

describe.each(VARIANTS)('web e2e: PTC mode round renders nested sub-calls ($executionMode)', ({ executionMode, dir, fixture }) => {
  const snapshotDir = fileURLToPath(new URL(`../../../snapshots/web/${dir}`, import.meta.url))
  const FIXTURE = join(snapshotDir, fixture)
  const UI_EXPECTED = join(snapshotDir, 'ui.expected.md')
  const TRAJECTORY_EXPECTED = join(snapshotDir, 'trajectory.expected.md')
  const CODE_EXPECTED = join(snapshotDir, 'code.expected.md')
  const PREPARING_EXPECTED = join(snapshotDir, 'preparing.expected.md')
  const REQUEST_LIFECYCLE_EXPECTED = join(snapshotDir, 'request-lifecycle.expected.md')
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>
  const sessionEvents: SessionEvent[] = []
  let releasePreparation: (() => void) | undefined

  beforeAll(async () => {
    scaffold = await launchWebScaffold({
      agentPresets: { default: 'ptc' },
      // per-call programs are async function bodies; persistent-in-memory programs are scoped REPL statements.
      ptcExecutionMode: executionMode,
      compareReplaySession: true,
      ...(MODE === 'record' ? {} : { replayFixture: FIXTURE, paceMs: 15 }),
    })
    scaffold.ctx.on('session/event', (_session, event: SessionEvent) => { sessionEvents.push(event) })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
  }, 120_000)

  afterAll(async () => {
    releasePreparation?.()
    await browser?.close()
    await scaffold?.close()
  })

  it('drives the recorded prompt to a settled turn (all modes)', async () => {
    onTestFailed(() => saveFailureShot(page, `web-e2e-ptc-drive-${executionMode}`))
    const requestStates: string[] = []
    if (MODE !== 'record') {
      expect(fixtureUserPrompts(await readFile(await selectedSessionFixture(FIXTURE), 'utf8'))).toEqual([PROMPT])
    }
    const input = page.locator('[data-composer-input]').first()
    await input.waitFor({ timeout: 10_000 })
    const settled = scaffold.whenTurnSettled()
    const gate = Promise.withResolvers<undefined>()
    const waiting = Promise.withResolvers<undefined>()
    const start = Promise.withResolvers<undefined>()
    const dispose = scaffold.ctx.on('llm/stream', async function* (_options, next) {
      waiting.resolve(undefined)
      await start.promise
      let held = false
      for await (const chunk of next()) {
        yield chunk
        if (!held && chunk.type === 'tool-call-delta' && chunk.name) {
          held = true
          await gate.promise
        }
      }
    }, { prepend: true })
    releasePreparation = () => { start.resolve(undefined); gate.resolve(undefined); dispose() }
    const observePreparation = async () => {
      try {
        await input.fill(PROMPT)
        await input.press('Enter')
        await waiting.promise
        await page.getByRole('tab', { name: 'Trajectory', exact: true }).click()
        const request = page.getByRole('table').getByRole('button', { name: 'Request #1', exact: true })
        await request.click()
        const panel = page.getByRole('tabpanel')
        await panel.locator('dl').first().getByText('Pending', { exact: true }).waitFor()
        expect(await panel.getByRole('button', { name: 'Assistant Message', exact: true }).count()).toBe(0)
        requestStates.push('# Waiting for output', await panel.locator('dl').first().ariaSnapshot())
        await page.getByRole('tab', { name: 'Chat', exact: true }).click()
        start.resolve(undefined)
        const row = page.locator('[data-chat-call-id] [data-state="preparing"]').first()
        await row.waitFor({ state: 'attached', timeout: 30_000 })
        await expandOwningTurnProcess(page, row)
        await row.waitFor({ state: 'visible' })
        await row.getByText('Run bash echo and catch missing file read', { exact: true }).waitFor()
        expect(await row.getAttribute('data-program-call')).toBe('run_code')
        expect(sessionEvents.some(event => event.type === 'tool/call')).toBe(false)
        expect(await row.getByRole('button').count()).toBe(0)
        expect(await row.locator('pre').count()).toBe(0)
        const group = row.locator('xpath=ancestor::*[@data-chat-group-key][1]')
        await compareOrRefreshGolden(PREPARING_EXPECTED, await group.ariaSnapshot(), MODE)
        await page.getByRole('tab', { name: 'Trajectory', exact: true }).click()
        const assistant = page.locator('tr[data-kind="message"][data-running="true"]').first()
        await assistant.click()
        await panel.locator('dl').first().getByText('Pending', { exact: true }).waitFor()
        expect(await panel.getByText('Completed', { exact: true }).count()).toBe(0)
        requestStates.push('# Streaming assistant', await panel.locator('dl').first().ariaSnapshot())
        await panel.getByRole('button', { name: 'Request Timing', exact: true }).click()
        expect(await panel.getByText('Not recorded', { exact: true }).count()).toBe(0)
        expect(await panel.locator('dt').filter({ hasText: /^Started$/ }).locator('..').getByRole('button').count()).toBe(1)
        await request.click()
        await panel.locator('dl').first().getByText('Pending', { exact: true }).waitFor()
        requestStates.push('# Streaming request', await panel.locator('dl').first().ariaSnapshot())
        await page.getByRole('tab', { name: 'Chat', exact: true }).click()
      } finally {
        releasePreparation?.()
      }
    }
    try {
      const [sessionId] = await Promise.all([settled, observePreparation()])
      expect(sessionEvents.filter(event => event.type === 'turn/end')).toMatchObject([
        { data: { reason: { kind: 'completed' } } },
      ])
      await expect.poll(() => page.locator('[data-state="preparing"]').count(), { timeout: 15_000 }).toBe(0)
      if (MODE === 'record') {
        await recordFixture(scaffold, sessionId, FIXTURE)
      } else {
        await page.getByRole('tab', { name: 'Trajectory', exact: true }).click()
        await page.getByRole('table').getByRole('button', { name: 'Request #1', exact: true }).click()
        const panel = page.getByRole('tabpanel')
        await panel.getByText('Completed', { exact: true }).waitFor()
        requestStates.push('# Settled request', await panel.locator('dl').first().ariaSnapshot())
        await panel.getByRole('button', { name: 'Assistant Message', exact: true }).click()
        await panel.getByText('Completed', { exact: true }).waitFor()
        requestStates.push('# Settled assistant', await panel.locator('dl').first().ariaSnapshot())
        await compareOrRefreshGolden(REQUEST_LIFECYCLE_EXPECTED, requestStates.join('\n\n'), MODE)
      }
    } finally {
      releasePreparation?.()
      await page.getByRole('tab', { name: 'Chat', exact: true }).click()
    }
  }, 200_000)

  it.skipIf(MODE === 'record')('the durable log carries run_code with full-content sub-dispatches', () => {
    const calls = sessionEvents.filter(event => event.type === 'tool/call')
    expect(calls.length).toBeGreaterThanOrEqual(1)
    expect(new Set(calls.map(call => (call.data as { name: string }).name))).toEqual(new Set(['run_code']))
    const starts = sessionEvents.filter(event => event.type === 'tool/ptc-dispatch-start')
    const dispatches = sessionEvents.filter(event => event.type === 'tool/ptc-dispatch')
    expect(dispatches.length).toBeGreaterThanOrEqual(2)
    for (const dispatch of dispatches) {
      const data = dispatch.data
      expect(calls.some(call => call.data.callId === data.rootCallId)).toBe(true)
      expect(data.parentCallId).toBe(data.rootCallId)
      expect(starts.filter(start => start.data.subCallId === data.subCallId)).toMatchObject([{
        data: {
          rootCallId: data.rootCallId,
          parentCallId: data.parentCallId,
          subCallId: data.subCallId,
          name: data.name,
          arguments: data.arguments,
        },
      }])
      expect(Array.isArray(data.content)).toBe(true)
      expect(typeof data.isError).toBe('boolean')
    }
    const bash = dispatches.find(dispatch => (dispatch.data as { name: string }).name === 'bash')
    expect(bash).toBeDefined()
    const bashContent = (bash!.data as { content: { type: string; text?: string }[] }).content
    expect(bashContent.filter(block => block.type === 'text').map(block => block.text).join('')).toContain('CODE_ROUND_OK')
  })

  it.skipIf(MODE === 'record')('renders the program header row over the source row and the sub-call rows', async () => {
    onTestFailed(() => saveFailureShot(page, `web-e2e-ptc-rows-${executionMode}`))
    await expect.poll(() => page.getByText('DONE', { exact: true }).count(), { timeout: 15_000 }).toBeGreaterThanOrEqual(1)
    // The header row carries the model-authored description (the presentCall contract) and the
    // sub-call count, and mounts the source row and the sub-call rows only while open.
    const program = page.locator('[data-program-call="run_code"]').first()
    await expandOwningTurnProcess(page, program)
    const nest = program.locator('[data-subcalls]')
    expect(await nest.count()).toBe(0)
    await program.getByRole('button', { name: 'Tool call ×2 Run bash echo and catch missing file read', exact: true }).click()
    await program.locator('[data-variant="code"]').getByRole('button', { name: 'Source code', exact: true }).waitFor()
    await nest.waitFor({ timeout: 10_000 })
    expect(await nest.locator('[data-sample="bash"]').count()).toBeGreaterThanOrEqual(1)
    expect(await nest.locator('[data-state="error"]').count()).toBeGreaterThanOrEqual(1)
  }, 60_000)

  it.skipIf(MODE === 'record')('expands the nested bash terminal inline before and after reload', async () => {
    onTestFailed(() => saveFailureShot(page, `web-e2e-ptc-rightbar-${executionMode}`))
    let liveTerminalAria: string | undefined
    for (const reloaded of [false, true]) {
      if (reloaded) {
        const warningStart = tripwire.warnings.length
        await page.reload({ waitUntil: 'load' })
        acknowledgeReloadConnectionLoss(tripwire, warningStart)
        await page.getByText('DONE', { exact: true }).waitFor({ timeout: 15_000 })
        await expect.poll(() => page.locator('[data-state="preparing"]').count(), { timeout: 15_000 }).toBe(0)
      }
      const nest = page.locator('[data-subcalls]').first()
      const frame = page.locator('[style*="grid-template-columns"]').first()
      expect(await frame.getAttribute('data-rightbar-collapsed')).toBe('true')
      await expandOwningTurnProcess(page, page.locator('[data-program-call]').first())
      await expandProgramCalls(page)
      const call = nest.locator('[data-sample="bash"]').first()
      const row = call.locator('[data-disclosure-row]')
      await expect.poll(() => call.getAttribute('data-state')).toBe('ok')
      await expect.poll(() => row.getAttribute('aria-expanded')).toBe('false')
      await row.click()
      await expect.poll(() => row.getAttribute('aria-expanded')).toBe('true')
      const terminal = call.locator('[data-terminal]')
      await terminal.waitFor()
      await terminal.getByText('echo CODE_ROUND_OK', { exact: true }).waitFor()
      await terminal.getByText('CODE_ROUND_OK', { exact: true }).waitFor()
      await expect.poll(() => terminal.locator('[data-state]').getAttribute('data-state')).toBe('done')
      await expect.poll(() => frame.getAttribute('data-rightbar-collapsed'), { timeout: 5_000 }).toBe('true')
      const aria = await terminal.ariaSnapshot()
      if (reloaded) expect(aria).toBe(liveTerminalAria)
      else liveTerminalAria = aria
    }
  })

  it.skipIf(MODE === 'record')('matches the expanded conversation aria golden with stable anchors', async () => {
    onTestFailed(() => saveFailureShot(page, `web-e2e-ptc-aria-${executionMode}`))
    await expandOwningTurnProcess(page, page.locator('[data-program-call]').first())
    await expandProgramCalls(page)
    const row = page.locator('[data-subcalls] [data-sample="bash"] [data-disclosure-row]').first()
    if (await row.getAttribute('aria-expanded') !== 'true') await row.click()
    const snapshot = await captureExpandedTurnProcessAria(
      page,
      '[class*="centerCol"]',
      scaffold.workspaceCwd,
    )
    await compareOrRefreshGolden(UI_EXPECTED, snapshot, MODE)
  })

  it.skipIf(MODE === 'record')('inspects recorded PTC source, wrapping, and original JSON in the trajectory', async () => {
    onTestFailed(() => saveFailureShot(page, `web-e2e-ptc-inspector-${executionMode}`))
    const call = sessionEvents.find(event => event.type === 'tool/call' && event.data.name === 'run_code')
    if (call?.type !== 'tool/call') throw new Error('recorded PTC call missing')
    const args = JSON.parse(call.data.arguments) as { code: string; description: string }
    await page.getByRole('tab', { name: 'Trajectory', exact: true }).click()
    const row = page.locator('tr[data-kind="tool"]').filter({ hasText: 'run_code' }).first()
    await row.click()
    await page.getByRole('tab', { name: 'Code', exact: true }).waitFor()
    expect(await page.getByRole('tabpanel').textContent()).toContain(args.description)
    expect(await page.getByRole('tabpanel').locator('dl').first().locator('dt').allTextContents())
      .toEqual(['Hierarchy', 'Status'])
    const overview = await Promise.all([1, 2].map(index => captureStableAria(
      page, `[role="tabpanel"] [class*="overviewSections"] > section:nth-child(${index})`, scaffold.workspaceCwd,
    )))
    await compareOrRefreshGolden(TRAJECTORY_EXPECTED, overview.join('\n'), MODE)

    await page.getByRole('button', { name: 'Code', exact: true }).click()
    const source = page.locator('[data-line-numbers] pre')
    await source.waitFor()
    expect(await source.textContent()).toBe(args.code.endsWith('\n') ? args.code.slice(0, -1) : args.code)
    const wrap = page.getByRole('button', { name: 'Wrap lines', exact: true })
    expect(await wrap.getAttribute('aria-pressed')).toBe('false')
    const content = page.locator('[data-wrap]').filter({ has: source })
    expect(await content.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
    await wrap.click()
    expect(await wrap.getAttribute('aria-pressed')).toBe('true')
    await expect.poll(() => content.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
    const code = await captureStableAria(page, '[role="tabpanel"]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(CODE_EXPECTED, code, MODE)

    await page.getByRole('button', { name: 'Original JSON' }).click()
    const json = page.getByRole('tree', { name: 'parameters JSON' })
    await json.waitFor()
    expect(await json.textContent()).toContain(args.description)
    await page.getByRole('button', { name: 'Original JSON' }).click()
    expect(await source.textContent()).toBe(args.code.endsWith('\n') ? args.code.slice(0, -1) : args.code)
    await page.getByRole('tab', { name: 'Summary', exact: true }).click()
    expect(await wrap.getAttribute('aria-pressed')).toBe('true')
  })

  it.skipIf(MODE === 'record')('renders the same recorded tool round in Japanese without translating model or tool data', async () => {
    onTestFailed(() => saveFailureShot(page, `web-e2e-ptc-japanese-${executionMode}`))
    await openSettings(page, 'en')
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    await settings.getByRole('button', { name: 'English', exact: true }).click()
    await page.getByRole('menuitem', { name: '日本語', exact: true }).click()
    await page.getByRole('dialog', { name: '設定', exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('tab', { name: 'チャット', exact: true }).click()
    await page.getByText('DONE', { exact: true }).waitFor()
    expect(await page.evaluate(() => document.documentElement.lang)).toBe('ja')
    await expandOwningTurnProcess(page, page.locator('[data-program-call]').first())
    await expandProgramCalls(page)
    const call = page.locator('[data-subcalls] [data-sample="bash"]').first()
    const row = call.locator('[data-disclosure-row]')
    if (await row.getAttribute('aria-expanded') !== 'true') await row.click()
    await call.getByText('echo CODE_ROUND_OK', { exact: true }).waitFor()
    const snapshot = await captureExpandedTurnProcessAria(page, '[class*="centerCol"]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(
      join(snapshotDir, 'ui-ja.expected.md'), snapshot, MODE,
    )
  })

  it.skipIf(MODE === 'record')('stayed clean: no page errors, no reconnect churn', () => {
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })
})
