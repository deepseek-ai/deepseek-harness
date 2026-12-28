import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
// Web e2e scenario: fresh round trip. A real chromium types a prompt into the
// real composer; the wire, Remote gateway, agent loop, and the REAL bash tool (echo
// in the temp workspace) all run; the model adapter is dsh-llm-replay (keyless)
// or the live adapter (record). Drive steps run in every mode and wait only
// on generic completion (whenTurnSettled — never model-content selectors, so
// record cannot hang on a live model answering differently); assertion steps
// run in replay/refresh only. Streaming fidelity is asserted from the durable
// embedded Assistant stream, not transient DOM.
// Record: DSH_SNAPSHOT=record writes the current Session generation, then a keyless
// DSH_SNAPSHOT=refresh regenerates ui.expected.md.
// Suite setup (beforeAll, not per step): one fixed page clock
// (page.clock.setFixedTime) and one routed Remote mux socket
// (page.routeWebSocket) serve every step below, so the reconnect checkpoints
// rely on both without re-pinning or re-routing them.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, Page, Route, WebSocketRoute } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { type ToolCallId, expandAssistantStream } from '@deepseek-ai/dsh-llm'
import type { SessionId, Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionListValue } from '@deepseek-ai/dsh-api-session-controller/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import {
  acknowledgeReloadConnectionLoss, assertFixtureInventory, captureExpandedTurnProcessAria, captureStableAria,
  compareOrRefreshGolden, fixtureUserPrompts,
  launchWebScaffold, recordFixture, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import {
  connectFreshWorkspace, expandTurnProcesses, newEnglishPage, REPO_ROOT, saveFailureShot,
} from './support.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

const SNAPSHOT_DIR = fileURLToPath(new URL('../../../snapshots/web/fresh-round-trip', import.meta.url))
const FIXTURE = fileURLToPath(new URL('../../../snapshots/web/fresh-round-trip/session.v3.jsonl', import.meta.url))
const UI_EXPECTED = fileURLToPath(new URL('../../../snapshots/web/fresh-round-trip/ui.expected.md', import.meta.url))
const ECHO_EXPECTED = fileURLToPath(new URL('../../../snapshots/web/fresh-round-trip/submission-echo.expected.md', import.meta.url))
const ACCEPTED_RECONNECT_EXPECTED = join(SNAPSHOT_DIR, 'accepted-reconnect.expected.md')
const BLANK_EXPECTED = join(SNAPSHOT_DIR, 'blank-reload.expected.md')
const UI_EXPANDED_EXPECTED = fileURLToPath(
  new URL('../../../snapshots/web/fresh-round-trip/ui-expanded.expected.md', import.meta.url),
)
const WEB_CONTEXT_EXPECTED = fileURLToPath(new URL('../../../snapshots/web/fresh-round-trip/web-context.expected.md', import.meta.url))
const MODE = webSnapshotMode()

// The scenario's one drive prompt. Record sends it; replay asserts the
// committed fixture recorded exactly it, so drive script and fixture cannot
// drift apart.
const PROMPT = 'Use the bash tool to run exactly: echo WEB_E2E_OK. Then reply with the single word DONE and stop.'

type SessionListResponse = { result: RemoteResult<SessionListValue> }

/** Rendered text of the system prompt surface node, or undefined when the surface carries none. */
function systemPromptText(session: Session): string | undefined {
  const message = session.deriveMessages().find(candidate => candidate.role === 'system')
  return message?.content.flatMap(block => block.type === 'text' ? [block.text.trim()] : []).filter(Boolean).join('\n\n')
}

describe('web e2e: fresh round trip through the real assembly', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>
  let settledSessionId: SessionId | undefined
  let remoteSocket: WebSocketRoute | undefined
  const sessionEvents: SessionEvent[] = []
  const browserNow = Date.now()

  beforeAll(async () => {
    scaffold = await launchWebScaffold({
      compareReplaySession: true,
      ...(MODE === 'record' ? {} : { replayFixture: FIXTURE, paceMs: 15 }),
    })
    scaffold.ctx.on('session/event', (_session, event: SessionEvent) => { sessionEvents.push(event) })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    await page.clock.setFixedTime(browserNow)
    await page.routeWebSocket('**/api/remote.mux', (route) => {
      remoteSocket = route
      route.connectToServer()
    })
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    // Fresh world: connect a Workspace so the composer scenarios start live.
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('drives the recorded prompt to a settled turn (all modes)', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-round-trip'))
    if (MODE !== 'record') {
      // Drift guard: the committed fixture must carry exactly the drive prompt.
      expect(fixtureUserPrompts(await readFile(FIXTURE, 'utf8'))).toEqual([PROMPT])
    }
    const beforeReload = await page.evaluate(() => localStorage.getItem('dsh.sessions.current'))
    expect(beforeReload).not.toBeNull()
    await page.reload({ waitUntil: 'load' })
    await page.locator('[data-composer-input]').first().waitFor({ timeout: 15_000 })
    await page.getByRole('button', { name: 'Standard mode', exact: true }).waitFor({ timeout: 15_000 })
    await page.getByRole('button', { name: 'Select model, current DeepSeek-V4-Flash' }).waitFor({ timeout: 15_000 })
    await expect.poll(() => page.evaluate(() => localStorage.getItem('dsh.sessions.current'))).toBe(beforeReload)
    if (MODE !== 'record') {
      await compareOrRefreshGolden(BLANK_EXPECTED,
        await captureStableAria(page, '[class*="centerCol"]', scaffold.workspaceCwd), MODE)
    }
    const input = page.locator('[data-composer-input]').first()
    await input.waitFor({ timeout: 10_000 })
    const sessionId = await page.evaluate(() => {
      const selected = JSON.parse(localStorage.getItem('dsh.sessions.current')!) as { sessionId: string }
      return selected.sessionId
    }) as SessionId
    const agent = scaffold.ctx.agents.get(sessionId)
    if (agent === undefined) throw new Error('the selected Web Session has no live Agent')
    await agent.whenIdle()
    const release = Promise.withResolvers<undefined>()
    // Maintenance leaves status idle and accepts inbox input without starting a turn.
    const maintenance = agent.runMaintenance(() => release.promise)
    let accepted = false
    try {
      await input.fill(PROMPT)
      // Hold the prompt POST at the browser boundary so the Host cannot accept
      // the message before the pre-accept snapshot is read.
      const promptSent = Promise.withResolvers<undefined>()
      const releasePrompt = Promise.withResolvers<undefined>()
      const holdPrompt = async (route: Route): Promise<void> => {
        promptSent.resolve(undefined)
        await releasePrompt.promise
        await route.continue()
      }
      await page.route('**/api/session/prompt', holdPrompt, { times: 1 })
      const admitted = page.waitForResponse('**/api/session/prompt')
      try {
        const echoCapture = input.evaluate(async (element, prompt) => {
          element.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Enter', code: 'Enter', bubbles: true, cancelable: true,
          }))
          // sendSession registered its paint yield first; this frame observes the
          // composer holding the message while the POST is still held.
          await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve() }) })
          const echo = document.querySelector<HTMLElement>('[data-submission-echo]')
          return [
            `echo: ${echo?.textContent?.includes(prompt) === true ? prompt : '(missing)'}`,
            `composer: ${JSON.stringify(element.textContent ?? '')}`,
            `contenteditable: ${element.getAttribute('contenteditable')}`,
          ].join('\n')
        }, PROMPT)
        await promptSent.promise
        await compareOrRefreshGolden(ECHO_EXPECTED, await echoCapture, MODE)
      } finally {
        releasePrompt.resolve(undefined)
      }
      const response = await admitted
      expect(await response.json()).toMatchObject({ result: { ok: true, value: { accepted: true } } })
      accepted = true
      // Maintenance holds the Agent, so Host places the prompt in next-turn and QueueDock renders it directly.
      const echo = page.locator('[data-chat-flow] [data-submission-echo]', { hasText: PROMPT })
      const queued = page.locator('[data-queue-dock] li', { hasText: PROMPT })
      await queued.getByRole('button', { name: 'Edit queued message', disabled: false }).waitFor()
      expect(await echo.count()).toBe(0)
      await expect.poll(() => input.textContent()).toBe('')
      expect(await input.getAttribute('contenteditable')).toBe('true')
      const row = page.getByRole('tree', { name: 'Sessions', exact: true })
        .locator('[role="treeitem"][aria-selected="true"]')
      await expect.poll(() => row.getAttribute('draggable'), { timeout: 5_000 }).toBe('true')
      expect(sessionEvents.some(event => event.type === 'turn/start')).toBe(false)

      const disconnected = remoteSocket
      if (disconnected === undefined) throw new Error('the Web Remote socket never connected')
      const warningStart = tripwire.warnings.length
      // Only this list response carries the 2d timestamp. Its rendered label
      // confirms the refresh reached the row, without altering blank/running.
      const listUrl = new URL('/api/session/list', scaffold.baseUrl).href
      const markListResponse = async (route: Route): Promise<void> => {
        const response = await route.fetch()
        try {
          const body = await response.json() as SessionListResponse
          if (body.result.ok) {
            body.result = { ...body.result, value: {
              ...body.result.value,
              items: body.result.value.items.map(item => item.sessionId === sessionId
                ? { ...item, updatedAt: browserNow - 2 * 86_400_000 }
                : item),
            } }
          }
          await route.fulfill({ response, json: body })
        } finally {
          await response.dispose()
        }
      }
      await page.route(listUrl, markListResponse, { times: 1 })
      try {
        const refreshing = page.waitForResponse(listUrl)
        const [, refreshed] = await Promise.all([disconnected.close(), refreshing])
        // Cross-network reconnect: allow more than expect.poll's default.
        await expect.poll(() => remoteSocket !== disconnected, { timeout: 15_000 }).toBe(true)
        const baseline = await refreshed.json() as SessionListResponse
        expect(baseline.result.ok).toBe(true)
        if (!baseline.result.ok) throw new Error('the reconnect list request failed')
        const hostSummary = baseline.result.value.items.find(item => item.sessionId === sessionId)
        expect(hostSummary).toMatchObject({ blank: true, running: false })
        await row.getByText('2d', { exact: true }).waitFor()
        // A fresh follow baseline replaces the local echo with the still-unclaimed Host row.
        await queued.getByRole('button', { name: 'Edit queued message', disabled: false }).waitFor()
        expect(await queued.getByRole('button', { name: 'Remove queued message' }).isEnabled()).toBe(true)
        expect(await echo.count()).toBe(0)
        expect(await row.getAttribute('draggable')).toBe('true')
        expect(await row.getByText('New Session', { exact: true }).count()).toBe(0)
        expect(sessionEvents.some(event => event.type === 'turn/start')).toBe(false)
        const checkpoint = [
          `selected sidebar rows: ${await row.count()}`,
          `new-session labels: ${await row.getByText('New Session', { exact: true }).count()}`,
          `row draggable: ${await row.getAttribute('draggable')}`,
          `host history blank: ${hostSummary?.blank}`,
          `composer: ${JSON.stringify(await input.textContent())}`,
          `contenteditable: ${await input.getAttribute('contenteditable')}`,
        ].join('\n')
        await compareOrRefreshGolden(ACCEPTED_RECONNECT_EXPECTED, checkpoint, MODE)
        acknowledgeReloadConnectionLoss(tripwire, warningStart)
      } finally {
        await page.unroute(listUrl, markListResponse)
      }
    } finally {
      // No turn can settle before maintenance releases the accepted input.
      const settled = accepted ? scaffold.whenTurnSettled() : undefined
      release.resolve(undefined)
      await maintenance
      if (settled !== undefined) settledSessionId = await settled
      await agent.whenIdle()
    }
    if (MODE === 'record') {
      await recordFixture(scaffold, sessionId, FIXTURE)
    }
  }, 200_000)

  it('keeps value-free Web guidance in the system prompt and process values in runtime context', async () => {
    if (settledSessionId === undefined) throw new Error('the drive turn did not publish a session id')
    const agent = scaffold.ctx.agents.get(settledSessionId)
    if (agent === undefined) throw new Error(`the settled Web agent ${settledSessionId} is no longer live`)
    const system = systemPromptText(agent.session)
    if (system === undefined) throw new Error('the settled Web request has no system prompt')
    const paragraphs = system.split('\n\n')
    expect(paragraphs.slice(0, 2)).toEqual([
      'You are an AI agent powered by DeepSeek Harness.',
      'You are a coding agent powered by the deepseek-v4-flash model.',
    ])
    const cwd = agent.session.header.cwd
    if (cwd === undefined) throw new Error('the Web session has no working directory')
    expect(system).not.toContain(cwd)
    const userText = agent.session.deriveMessages().filter(message => message.role === 'user')
      .flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : []))
    expect(userText.some(text => text.includes(`Current working directory: ${JSON.stringify(cwd)}.`))).toBe(true)
    expect(system).not.toContain(scaffold.baseUrl)
    expect(userText.some(text => text.includes(`Current DeepSeek Harness Web GUI URL: ${JSON.stringify(scaffold.baseUrl)}.`))).toBe(true)
    const suffix = paragraphs.slice(-2).join('\n\n')
      .split(REPO_ROOT).join('{{sourceRoot}}')
      .split(join(scaffold.workspaceCwd, 'workspace')).join('{{cwd}}')
      .split(scaffold.baseUrl).join('{{webUrl}}')
    await compareOrRefreshGolden(WEB_CONTEXT_EXPECTED, suffix, MODE)
  })

  it('exposes the assembled Web URL to the real bash tool', async () => {
    // This host probe records job events too; keep it out of the shared
    // conversation fixture that other browser scenarios replay.
    const probe = await launchWebScaffold()
    try {
      const handle = await probe.ctx.agents.create({
        sessionId: brandString<SessionId>('web-url-probe'),
        setup: agentCtx => probe.ctx.agentPresets.mount(agentCtx).then(() => undefined),
      })
      try {
        const result = await executeToolFixture(probe.ctx, {
          signal: AbortSignal.timeout(5_000),
          callId: brandString<ToolCallId>('web-url-probe'),
          name: 'bash',
          arguments: {
            command: 'printf \'%s\\n\' "$DSH_WEB_URL"',
            description: 'Print current Web runtime',
          },
          agent: handle.agent,
        })
        expect(result.isError).toBe(false)
        expect(result.content.filter(block => block.type === 'text').map(block => block.text).join(''))
          .toBe(`${probe.baseUrl}\n`)
      } finally {
        await handle.dispose()
      }
    } finally {
      await probe.close()
    }
  })

  it.skipIf(MODE === 'record')('rendered the settled turn: markdown, tool row, composer restore', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-round-trip-settled'))
    // Browser settled-poll after host completion (host strictly precedes render).
    await page.locator('[data-streaming="true"]').waitFor({ state: 'detached', timeout: 15_000 }).catch(() => {
      // Chunks may coalesce into one commit; a never-mounted streaming node is
      // legal — the chunk-event assertions below carry incrementality.
    })
    await expect.poll(() => page.getByText('DONE', { exact: true }).count(), { timeout: 15_000 }).toBeGreaterThanOrEqual(1)
    // World state, not self-report: the real bash executor returned the exact
    // command output, and the turn closed cleanly.
    const bashCall = sessionEvents.find(event => event.type === 'tool/call' && event.data.name === 'bash')
    if (bashCall?.type !== 'tool/call') throw new Error('the replayed turn did not call the bash tool')
    const bashResult = sessionEvents.find(event =>
      event.type === 'tool/result' && event.data.message.source.callId === bashCall.data.callId)
    if (bashResult?.type !== 'tool/result') throw new Error('the bash tool call produced no durable result')
    expect(bashResult.data.message.isError).toBe(false)
    expect(bashResult.data.message.content.filter(block => block.type === 'text').map(block => block.text).join(''))
      .toBe('WEB_E2E_OK\n')
    const turnEnds = sessionEvents.filter(e => e.type === 'turn/end')
    expect(turnEnds.length).toBe(1)
    expect((turnEnds[0] as SessionEvent & { data: { reason: { kind: string } } }).data.reason.kind).toBe('completed')
    // Embedded stream members are the authoritative incrementality proof.
    expect(sessionEvents.flatMap(e => e.type === 'assistant/message' || e.type === 'assistant/attempt'
      ? expandAssistantStream(e.data.stream)
      : []).length).toBeGreaterThan(10)
  }, 60_000)

  it.skipIf(MODE === 'record')('matches the conversation aria golden with stable anchors', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-round-trip-aria'))
    // Anchor assertions survive a semantics-preserving component rewrite even
    // while the whole-region golden churns.
    await expect(page.getByRole('textbox').first().isVisible()).resolves.toBe(true)
    expect(await page.getByText('WEB_E2E_OK', { exact: false }).count()).toBeGreaterThanOrEqual(1)
    await page.getByRole('button', {
      name: 'Select model, current DeepSeek-V4-Flash',
    }).waitFor({ timeout: 10_000 })
    const snapshot = await captureStableAria(page, '[class*="centerCol"]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(UI_EXPECTED, snapshot, MODE)
    const expanded = await captureExpandedTurnProcessAria(
      page,
      '[class*="centerCol"]',
      scaffold.workspaceCwd,
    )
    await compareOrRefreshGolden(UI_EXPANDED_EXPECTED, expanded, MODE)
  })

  it.skipIf(MODE === 'record')('omits system prompt rows even when the Turn process is expanded', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-round-trip-system-prompt'))
    await expandTurnProcesses(page)
    expect(sessionEvents.some(event => event.type === 'system/message')).toBe(true)
    expect(await page.locator('[data-chat-flow-kind="system-prompt"]').count()).toBe(0)
    expect(await page.getByRole('button', { name: 'System prompt', exact: true }).count()).toBe(0)
    expect(await page.locator('[data-system-prompt-body]').count()).toBe(0)
  })

  it.skipIf(MODE === 'record')('expands and collapses the reasoning fold from its click target', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-round-trip-think'))
    // Interaction over the REAL wire-delivered transcript (the fixture-client
    // tier pins the same gesture against RemoteMock; this one runs on
    // follow-stream-fed state). Runs after the golden capture so the committed
    // aria surface stays the untouched settled state.
    await expandTurnProcesses(page)
    const think = page.getByRole('button', { name: /^Think/ }).first()
    expect(await think.getAttribute('aria-expanded')).toBe('false')
    await think.click()
    await expect.poll(() => think.getAttribute('aria-expanded'), { timeout: 5_000 }).toBe('true')
    await think.click()
    await expect.poll(() => think.getAttribute('aria-expanded'), { timeout: 5_000 }).toBe('false')
  })

  it.skipIf(MODE === 'record')('stayed clean after the intentional reconnect: no pageerrors or server errors', async () => {
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
    await assertFixtureInventory(SNAPSHOT_DIR, [
      'blank-reload.expected.md',
      'session.v3.jsonl',
      'accepted-reconnect.expected.md',
      'submission-echo.expected.md',
      'system-prompt.expected.md',
      'tool-schemas.expected.json',
      'web-context.expected.md',
      'ui.expected.md',
      'ui-expanded.expected.md',
    ])
  })
})
