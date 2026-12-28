// Web e2e scenarios for both steering entry points: QueueDock strictly
// transfers one queued occurrence, while the complementary composer gestures
// choose Queue or Steer. The question tool supplies a deterministic pending-
// steering snapshot before the step can drain.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import type { Browser, Page, WebSocketRoute } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, onTestFinished, type MockInstance } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { parseSessionLog } from '@deepseek-ai/dsh-llm-replay'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { expandAssistantStream, type UserMessage } from '@deepseek-ai/dsh-llm'
import { parseRemoteStreamServerMessage } from '@deepseek-ai/dsh-api-gateway/stream-protocol'
import {
  acknowledgeReloadConnectionLoss, assertFixtureInventory, captureExpandedTurnProcessAria, captureStableAria,
  compareOrRefreshGolden, fixtureUserPrompts,
  launchWebScaffold, recordFixture, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { openSettings, connectFreshWorkspace, newEnglishPage, pinBrowserClock, pinHostClock, saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('../../../snapshots/web/steering', import.meta.url))
const FIXTURE = join(SNAPSHOT_DIR, 'session.v3.jsonl')
// Two goldens pin the transient Host projection and its durable handoff: the
// mid-turn state renders accepted steering from the Session control queue while the
// question blocks admission, then the settled state renders the same message
// from user/message beside the reply that obeys it.
const MID_EXPECTED = join(SNAPSHOT_DIR, 'mid-steer.expected.md')
const SETTLED_EXPECTED = join(SNAPSHOT_DIR, 'settled.expected.md')
const SETTLED_EXPANDED_EXPECTED = join(SNAPSHOT_DIR, 'settled-expanded.expected.md')
const TRAJECTORY_EXPECTED = join(SNAPSHOT_DIR, 'trajectory.expected.md')
const RETAINED_TRAJECTORY_EXPECTED = fileURLToPath(new URL('./expected/retained-steering/trajectory.expected.md', import.meta.url))
const MODE = webSnapshotMode()
// The question composer replaces the textarea, so fill → Queue row → Steer
// starts only after request/context and must finish before the first replay
// chunk. The compact canonical call plus 500 ms pacing gives loaded CI enough
// time without stretching a long provider-authored chunk sequence.
const REPLAY_PACE_MS = 500

const PROMPT = 'Use the ask_user_question tool to ask me exactly one question with id "checkpoint", question "Ready to continue?", header "Checkpoint", and options labeled "Yes" and "No". After I answer, reply with one short sentence acknowledging my answer and stop.'
const STEER = 'Interjection: include the word BANANA in your final reply.'

// Empty-draft flush scenario: an override-only fixture. The whole-script
// replacement answers both model calls of a FRESH session (no recorded
// session.jsonl exists — call 0 keeps the turn open with a question-tool
// call, call 1 is the reply after both steerings drain).
const STEER_ALL_DIR = fileURLToPath(new URL('./expected/steer-all', import.meta.url))
const STEER_ALL_FIXTURE = join(STEER_ALL_DIR, 'session.jsonl')
const STEER_ALL_OVERRIDE = join(STEER_ALL_DIR, 'replay.override.json')
const STEER_ALL_MID = join(STEER_ALL_DIR, 'mid-steer.expected.md')
const STEER_ALL_SETTLED = join(STEER_ALL_DIR, 'settled.expected.md')
const STEER_ALL_SETTLED_EXPANDED = join(STEER_ALL_DIR, 'settled-expanded.expected.md')
const STEER_ONE = 'Interjection: include the word BANANA in your final reply.'
const STEER_TWO = 'Interjection: include the word ORANGE in your final reply.'

/** Concatenated assistant text deltas — the model-visible reply body. */
function assistantText(events: SessionEvent[]): string {
  return events
    .flatMap(e => e.type === 'assistant/message' || e.type === 'assistant/attempt'
      ? expandAssistantStream(e.data.stream)
      : [])
    .map(({ chunk }) => chunk.type === 'text-delta' ? chunk.text : '')
    .join('')
}

/** Claimed user messages whose payload contains the exact scenario text. */
function claimedMessages(events: readonly SessionEvent[], text: string): SessionEvent<'user/message'>[] {
  return events.filter((event): event is SessionEvent<'user/message'> =>
    event.type === 'user/message' && JSON.stringify(event.data.content).includes(text))
}

describe('web e2e: mid-turn steering lands durably and visibly', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>
  let hostClock: MockInstance<typeof Date.now> | undefined
  const sessionEvents: SessionEvent[] = []

  beforeAll(async () => {
    // This scenario types its own messages, so the Host stamps their times: both
    // clocks must read the fixture day or a run across Asia/Shanghai midnight
    // renders the same message with a date prefix.
    hostClock = pinHostClock()
    // Trajectory previews truncate before path normalization; pin the input length across hosts.
    scaffold = await launchWebScaffold({
      workspacePathLength: 112,
      ...(MODE === 'record' ? {} : { replayFixture: FIXTURE, paceMs: REPLAY_PACE_MS, compareReplaySession: true }),
    })
    scaffold.ctx.on('session/event', (_session, event) => { sessionEvents.push(event) })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    await pinBrowserClock(page)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    // Fresh world: connect a Workspace so the composer scenarios start live.
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
  }, 120_000)

  afterAll(async () => {
    try {
      await browser?.close()
      await scaffold?.close()
    } finally {
      // A failing close (unconsumed fixture, mismatched snapshot) must not
      // leave the pinned Host clock running for the suites after this one.
      hostClock?.mockRestore()
    }
  })

  it('strictly steers one queued row and deduplicates its retry after claiming', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-steering'))
    if (MODE !== 'record') {
      // The steer lands as a durable user/message, so the inventory holds
      // both the opening prompt and the later same-turn steer.
      expect(fixtureUserPrompts(await readFile(FIXTURE, 'utf8'))).toEqual([PROMPT, STEER])
    }
    const input = page.locator('[data-composer-input]').first()
    await input.waitFor({ timeout: 10_000 })
    const settled = scaffold.whenTurnSettled(MODE === 'record' ? 180_000 : 30_000)
    await page.locator('[data-composer-input][contenteditable="true"]').first().waitFor({ timeout: 10_000 })
    await input.fill(PROMPT)
    await input.press('Enter')
    await expect.poll(
      () => sessionEvents.some(event => event.type === 'request/context'),
      { timeout: 10_000 },
    ).toBe(true)

    // Enter remains the Queue gesture. In this live window the row action
    // atomically moves this exact occurrence into the current turn's steering outbox.
    await page.locator('[data-composer-input][contenteditable="true"]').first().waitFor({ timeout: 10_000 })
    await input.fill(STEER)
    await input.press('Enter')
    const queuedRow = page.getByRole('listitem').filter({ hasText: STEER })
    await queuedRow.waitFor({ timeout: 10_000 })
    const steerButton = queuedRow.getByRole('button', { name: 'Steer queued message' })
    await expect.poll(() => steerButton.isEnabled(), { timeout: 10_000 }).toBe(true)
    await steerButton.click({ timeout: 10_000 })
    const pendingSteering = page.locator('[data-pending-steering]').filter({ hasText: STEER })
    // A timeout while the Queue row remains means the command observed a
    // stopped Agent (`steer-unavailable`); inspect replay pacing first.
    await pendingSteering.waitFor({ timeout: 10_000 })

    // The blocked composer keeps steering pending long enough to observe the
    // Host-authoritative mirror before the loop admits it durably.
    const composer = page.locator('[data-question-key]')
    await composer.waitFor({ timeout: MODE === 'record' ? 120_000 : 30_000 })

    if (MODE !== 'record') {
      expect(await page.getByText(STEER, { exact: true }).count()).toBe(1)
      expect(await pendingSteering.count()).toBe(1)
      expect(await page.getByRole('button', { name: 'Edit queued message' }).count()).toBe(0)
      // From the prompt down: 16px to the question's process row, although the Turn's duration between them is still
      // empty; 12px and a line to the running status; and nothing to the waiting message.
      expect(await page.locator('[data-chat-running]').evaluate((status) => {
        const rows = [...status.parentElement!.children].map(row => row.getBoundingClientRect()).filter(row => row.height > 0)
        return {
          gaps: rows.slice(1).map((row, index) => row.top - rows[index]!.bottom),
          line: [...status.children].some(child => child.getBoundingClientRect().height < 1 && getComputedStyle(child).opacity === '1'),
        }
      })).toEqual({ gaps: [16, 12, 0], line: true })
      const snapshot = await captureStableAria(page, '[class*="centerCol"]', scaffold.workspaceCwd)
      await compareOrRefreshGolden(MID_EXPECTED, snapshot, MODE)
    }

    const claimed = Promise.withResolvers<{ agent: Agent; message: UserMessage }>()
    const release = Promise.withResolvers<undefined>()
    const stopHolding = scaffold.ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
      const message = messages.find(item => item.content.some(block => block.type === 'text' && block.text === STEER))
      if (message !== undefined) {
        claimed.resolve({ agent, message })
        await release.promise
      }
      return next()
    })
    onTestFinished(() => { release.resolve(undefined); stopHolding() })
    try {
      await composer.getByRole('radio', { name: 'Yes' }).click()
      await composer.getByRole('radio', { name: 'Yes' }).press('Enter')
      const { agent, message } = await claimed.promise
      expect(claimedMessages(sessionEvents, STEER)).toHaveLength(0)
      const source = message.source
      if (source.kind !== 'user' || !('rpcId' in source)) throw new Error('steering input has no request identity')
      await expect(scaffold.ctx.sessionController.prompt({
        sessionId: agent.id, requestId: source.rpcId, mode: 'queue',
        content: [{ type: 'text', text: STEER }],
      }, new AbortController().signal)).resolves.toEqual({ accepted: true })
      expect([...agent.inbox.nextTurn, ...agent.inbox.nextStep]).toEqual([])
    } finally {
      release.resolve(undefined)
      stopHolding()
      await settled
    }

    if (MODE === 'record') {
      const sessionId = await settled
      await recordFixture(scaffold, sessionId, FIXTURE)
      // Fixture honesty: a recording where the live model ignored the steer
      // would replay as a vacuous scenario — reject it and re-record instead.
      const recorded = parseSessionLog(await readFile(FIXTURE, 'utf8'))
      expect(claimedMessages(recorded, STEER)).toHaveLength(1)
      expect(assistantText(recorded)).toContain('BANANA')
      return
    }

    // Durable: exactly one claimed user/message carrying the steering text.
    const steerEvents = claimedMessages(sessionEvents, STEER)
    expect(steerEvents).toHaveLength(1)
    expect(JSON.stringify(steerEvents[0])).toContain('BANANA')
    const turnEnds = sessionEvents.filter(e => e.type === 'turn/end')
    expect(turnEnds).toHaveLength(1)
    expect((turnEnds[0] as SessionEvent & { data: { reason: { kind: string } } }).data.reason.kind).toBe('completed')

    // Visible: the plain steering bubble plus the reply that obeys it
    // (steer text + final reply each contain the marker word).
    await expect.poll(() => page.getByText(STEER, { exact: true }).count(), { timeout: 15_000 }).toBe(1)
    expect(await page.locator('[data-submission-echo]').count()).toBe(0)
    expect(await pendingSteering.count()).toBe(0)
    await expect.poll(() => page.getByText('BANANA', { exact: false }).count(), { timeout: 10_000 }).toBeGreaterThanOrEqual(2)
    expect(await page.locator('[data-question-key]').count()).toBe(0)
    // Settled golden: steer text between the question round trip and the
    // obeying reply, composer takeover gone.
    const snapshot = await captureStableAria(page, '[class*="centerCol"]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(SETTLED_EXPECTED, snapshot, MODE)
    const expanded = await captureExpandedTurnProcessAria(
      page,
      '[class*="centerCol"]',
      scaffold.workspaceCwd,
    )
    await compareOrRefreshGolden(SETTLED_EXPANDED_EXPECTED, expanded, MODE)
    await page.getByRole('tab', { name: 'Trajectory', exact: true }).click()
    await page.locator('[data-trajectory-row-key]').filter({ hasText: STEER }).waitFor({ timeout: 10_000 })
    await compareOrRefreshGolden(
      TRAJECTORY_EXPECTED,
      await captureStableAria(page, '[class*="centerCol"]', scaffold.workspaceCwd),
      MODE,
    )
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 200_000)

  it.skipIf(MODE === 'record')('keeps the fixture inventory closed', async () => {
    await assertFixtureInventory(SNAPSHOT_DIR, [
      'session.v3.jsonl', 'mid-steer.expected.md', 'settled.expected.md', 'settled-expanded.expected.md',
      'trajectory.expected.md',
    ])
  })
})

describe.skipIf(MODE === 'record')('web e2e: retained steering and a post-stop message', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>
  let hostClock: MockInstance<typeof Date.now> | undefined
  const sessionEvents: SessionEvent[] = []
  const requestInputs: string[][] = []
  let firstRequestSignal: AbortSignal | undefined
  const questionStarted = Promise.withResolvers<undefined>()
  const releaseQuestion = Promise.withResolvers<undefined>()
  const FOLLOWUP = 'Also acknowledge this second message.'
  const RESPONSE = "Great, let's move forward. BANANA!"

  beforeAll(async () => {
    hostClock = pinHostClock()
    scaffold = await launchWebScaffold({
      replayFixture: FIXTURE, compareReplaySession: false, workspacePathLength: 112,
    })
    scaffold.ctx.on('session/event', (_session, event) => { sessionEvents.push(event) })
    scaffold.ctx.on('llm/stream', async function* (options, next) {
      requestInputs.push(options.messages.flatMap(message =>
        message.role === 'user'
          ? message.content.flatMap(block => block.type === 'text' ? [block.text] : [])
          : []))
      if (requestInputs.length === 1) firstRequestSignal = options.signal
      for await (const chunk of next()) {
        yield chunk
        if (requestInputs.length === 1 && chunk.type === 'block-start') {
          questionStarted.resolve(undefined)
          await releaseQuestion.promise
        }
      }
    }, { prepend: true })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    await pinBrowserClock(page)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
  })

  afterAll(async () => {
    releaseQuestion.resolve(undefined)
    try {
      try {
        await browser?.close()
      } finally {
        await scaffold?.close()
      }
    } finally {
      hostClock?.mockRestore()
    }
  })

  it('keeps both inputs before the response in Chat and Trajectory, including after reload', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-trajectory-input-order'))
    const input = page.locator('[data-composer-input][contenteditable="true"]').first()
    await input.fill(PROMPT)
    await input.press('Enter')
    await questionStarted.promise
    await expect.poll(() => requestInputs.length, { timeout: 10_000 }).toBe(1)
    await input.fill(STEER)
    await input.press('Meta+Enter')
    await page.locator('[data-pending-steering]').filter({ hasText: STEER }).waitFor({ timeout: 10_000 })
    await page.getByRole('button', { name: 'Stop generating', exact: true }).click()
    await expect.poll(() => firstRequestSignal?.aborted).toBe(true)
    releaseQuestion.resolve(undefined)
    await expect.poll(() => sessionEvents.filter(event => event.type === 'turn/end').length, { timeout: 10_000 }).toBe(1)
    expect(claimedMessages(sessionEvents, STEER)).toHaveLength(0)

    scaffold.ctx.effect(() => scaffold.ctx.tools.register({
      name: 'trajectory_order_probe',
      description: 'A tool added between requests to exercise the tool catalog update.',
      parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'null' }, render: () => [] },
      async execute() { return null },
    }))
    await input.fill(FOLLOWUP)
    await input.press('Enter')
    await expect.poll(() => sessionEvents.filter(event => event.type === 'turn/end').length, { timeout: 10_000 }).toBe(2)
    const first = claimedMessages(sessionEvents, STEER)
    const second = claimedMessages(sessionEvents, FOLLOWUP)
    const response = sessionEvents.findLast(event => event.type === 'assistant/message')
    expect(first).toHaveLength(1)
    expect(second).toHaveLength(1)
    const loggedInputs = [
      { text: STEER, seq: first[0]!.seq },
      { text: FOLLOWUP, seq: second[0]!.seq },
    ].sort((left, right) => left.seq - right.seq)
    expect(requestInputs.at(-1)?.filter(text => text === STEER || text === FOLLOWUP))
      .toEqual(loggedInputs.map(value => value.text))
    expect(loggedInputs.every(value => value.seq < response!.seq)).toBe(true)

    const expectOrder = async (selector: string, includeTools = false) => {
      await expect.poll(async () => {
        const text = await page.locator(selector).textContent()
        const expected = [
          ...loggedInputs.map(value => value.text),
          ...(includeTools ? ['Tools Updated'] : []),
          RESPONSE,
        ]
        const positions = expected.map(value => text?.indexOf(value) ?? -1)
        return positions.every(position => position >= 0)
          && positions.every((position, index) => index === 0 || positions[index - 1]! < position)
          && expected.every(value => text?.indexOf(value) === text?.lastIndexOf(value))
      }, { timeout: 10_000 }).toBe(true)
    }
    await page.getByText(RESPONSE, { exact: true }).waitFor()
    await expectOrder('[class*="centerCol"]')
    await page.getByRole('tab', { name: 'Trajectory', exact: true }).click()
    await expectOrder('[data-trajectory-scroll]', true)
    await compareOrRefreshGolden(
      RETAINED_TRAJECTORY_EXPECTED,
      await captureStableAria(page, '[data-trajectory-scroll]', scaffold.workspaceCwd),
      MODE,
    )
    const warningStart = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    await page.getByRole('tab', { name: 'Trajectory', exact: true }).click()
    await expectOrder('[data-trajectory-scroll]', true)
    acknowledgeReloadConnectionLoss(tripwire, warningStart)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })
})

describe.each(['reconnect', 'delayed-inbox'] as const)('web e2e: composer shortcut steers directly (%s)', (handoff) => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>
  let remoteSocket: WebSocketRoute | undefined
  const sessionEvents: SessionEvent[] = []
  let followSnapshots = 0
  let controlBaselines = 0
  let holdInbox = false
  let heldStream: string | undefined
  let heldControl: (() => void)[] = []
  const releaseInbox = (): void => {
    holdInbox = false
    for (const send of heldControl) send()
    heldControl = []
  }

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ replayFixture: FIXTURE, paceMs: REPLAY_PACE_MS, compareReplaySession: false })
    scaffold.ctx.on('session/event', (_session, event) => { sessionEvents.push(event) })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    await page.routeWebSocket('**/api/remote.mux', (route) => {
      remoteSocket = route
      const server = route.connectToServer()
      server.onMessage((message) => {
        const frame = parseRemoteStreamServerMessage(String(message))
        if (frame.type === 'item') {
          const value = frame.value as { type?: string; projections?: unknown; changes?: readonly { key: string }[] }
          if (value.type === 'snapshot' && value.projections !== undefined) followSnapshots += 1
          if (value.type === 'baseline') controlBaselines += 1
          if (holdInbox && value.type === 'projection'
            && value.changes?.some(change => change.key === 'inbox' || change.key === 'admitting') === true) {
            heldStream = frame.streamId
          }
        }
        // Hold the remaining control stream in FIFO order, while history keeps flowing.
        if (holdInbox && frame.streamId === heldStream) heldControl.push(() => { route.send(message) })
        else route.send(message)
      })
    })
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it.skipIf(MODE === 'record')('uses Cmd+Enter without creating a Queue row', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-composer-steering'))
    expect(fixtureUserPrompts(await readFile(FIXTURE, 'utf8'))).toEqual([PROMPT, STEER])
    const input = page.locator('[data-composer-input]').first()
    await input.waitFor({ timeout: 10_000 })
    const settled = scaffold.whenTurnSettled(30_000)
    await page.locator('[data-composer-input][contenteditable="true"]').first().waitFor({ timeout: 10_000 })
    await input.fill(PROMPT)
    await input.press('Enter')
    await page.getByRole('button', { name: 'Stop generating' }).waitFor({ timeout: 10_000 })
    await expect.poll(() => sessionEvents.some(event => event.type === 'request/context'), { timeout: 10_000 }).toBe(true)

    await page.locator('[data-composer-input][contenteditable="true"]').first().waitFor({ timeout: 10_000 })
    await input.fill(STEER)
    await input.press('Meta+Enter')
    await expect.poll(() => input.textContent(), { timeout: 5_000 }).toBe('')
    expect(await page.locator('[data-queue-dock]').count()).toBe(0)

    const composer = page.locator('[data-question-key]')
    await composer.waitFor({ timeout: 30_000 })
    const pendingSteering = page.locator('[data-pending-steering]').filter({ hasText: STEER })
    await pendingSteering.waitFor({ timeout: 10_000 })
    const admission = Promise.withResolvers<undefined>()
    let claimed = false
    const stopHolding = scaffold.ctx.on('agent/pre-step', async (payload, next) => {
      if (payload.messages.some(message => message.content.some(block => block.type === 'text' && block.text === STEER))) {
        claimed = true
        await admission.promise
      }
      return next()
    })
    try {
      holdInbox = handoff === 'delayed-inbox'
      await composer.getByRole('radio', { name: 'Yes' }).click()
      await composer.getByRole('radio', { name: 'Yes' }).press('Enter')
      await expect.poll(() => claimed, { timeout: 10_000 }).toBe(true)
      await page.evaluate(() => new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => { resolve() }))
      }))
      expect(await page.getByText(STEER, { exact: true }).count()).toBe(1)
      expect(await page.locator('[data-submission-echo]').filter({ hasText: STEER }).count()).toBe(1)
      if (handoff === 'reconnect') {
        const socket = remoteSocket
        if (socket === undefined) throw new Error('steering page has no Remote connection')
        const warningStart = tripwire.warnings.length
        const prevFollowSnapshots = followSnapshots
        const prevControlBaselines = controlBaselines
        await socket.close({ code: 1012, reason: 'steering reconnect checkpoint' })
        await expect.poll(
          () => remoteSocket !== socket && followSnapshots > prevFollowSnapshots && controlBaselines > prevControlBaselines,
          { timeout: 10_000 },
        ).toBe(true)
        await page.evaluate(() => new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => { resolve() }))
        }))
        // Reconnect baseline keeps the local echo alive while Host inbox.admitting still holds it, without duplicating the bubble.
        expect(await page.locator('[data-submission-echo]').filter({ hasText: STEER }).count()).toBe(1)
        expect(await page.getByText(STEER, { exact: true }).count()).toBe(1)
        acknowledgeReloadConnectionLoss(tripwire, warningStart)
      } else {
        await expect.poll(() => heldControl.length, { timeout: 10_000 }).toBeGreaterThan(0)
        admission.resolve(undefined)
        await page.locator('[data-chat-flow-kind="steering"]').filter({ hasText: STEER }).waitFor({ timeout: 10_000 })
        expect(await page.getByText(STEER, { exact: true }).count()).toBe(1)
        expect(await pendingSteering.count()).toBe(0)
      }
    } finally {
      admission.resolve(undefined)
      releaseInbox()
      stopHolding()
      await settled
    }

    const steerEvents = claimedMessages(sessionEvents, STEER)
    expect(steerEvents).toHaveLength(1)
    await expect.poll(() => page.getByText(STEER, { exact: true }).count(), { timeout: 15_000 }).toBe(1)
    expect(await page.locator('[data-submission-echo]').count()).toBe(0)
    expect(await pendingSteering.count()).toBe(0)
    await expect.poll(() => page.getByText('BANANA', { exact: false }).count(), { timeout: 10_000 })
      .toBeGreaterThanOrEqual(2)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 90_000)
})

describe('web e2e: composer shortcut follows the swapped busy behavior', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>
  const sessionEvents: SessionEvent[] = []

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ replayFixture: FIXTURE, paceMs: REPLAY_PACE_MS, compareReplaySession: false })
    scaffold.ctx.on('session/event', (_session, event) => { sessionEvents.push(event) })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it.skipIf(MODE === 'record')('queues Cmd+Enter when plain Enter is configured to Steer', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-composer-swapped-shortcut'))
    await openSettings(page, 'en')
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    await dialog.getByRole('button', { name: 'Queue' }).click()
    await page.getByRole('menuitem', { name: 'Steer' }).click()
    await dialog.getByRole('button', { name: 'Steer' }).waitFor({ timeout: 10_000 })
    await page.keyboard.press('Escape')

    const input = page.locator('[data-composer-input]').first()
    const settled = scaffold.whenTurnSettled(30_000)
    await page.locator('[data-composer-input][contenteditable="true"]').first().waitFor({ timeout: 10_000 })
    await input.fill(PROMPT)
    await input.press('Enter')
    await page.getByRole('button', { name: 'Stop generating' }).waitFor({ timeout: 10_000 })

    const queuedText = 'Queued by the complementary Cmd+Enter shortcut.'
    await page.locator('[data-composer-input][contenteditable="true"]').first().waitFor({ timeout: 10_000 })
    await input.fill(queuedText)
    await input.press('Meta+Enter')
    const queuedRow = page.locator('[data-queue-dock]').getByRole('listitem').filter({ hasText: queuedText })
    await queuedRow.getByText(queuedText, { exact: true }).waitFor({ timeout: 10_000 })
    expect(await page.locator('[data-pending-steering]').filter({ hasText: queuedText }).count()).toBe(0)
    expect(claimedMessages(sessionEvents, queuedText)).toHaveLength(0)

    // Remove the asserted Queue row, then finish the recorded question turn
    // so replay teardown still proves that every fixture call was consumed.
    await queuedRow.getByRole('button', { name: 'Remove queued message' }).click()
    const composer = page.locator('[data-question-key]')
    await composer.waitFor({ timeout: 30_000 })
    await composer.getByRole('radio', { name: 'Yes' }).click()
    await composer.getByRole('radio', { name: 'Yes' }).press('Enter')
    await settled
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 90_000)
})

describe('web e2e: empty-draft Cmd+Enter steers the whole queue', () => {
  const releaseReplay = Promise.withResolvers<undefined>()
  const releaseQuestion = Promise.withResolvers<undefined>()
  let disposeReplayBarrier: (() => void) | undefined
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>
  let hostClock: MockInstance<typeof Date.now> | undefined
  const sessionEvents: SessionEvent[] = []

  beforeAll(async () => {
    hostClock = pinHostClock()
    // The scenario boots a fresh session against the override-only fixture;
    // the replay.override.json sidecar replaces the derived script, so the
    // (deliberately absent) session.jsonl is never read.
    scaffold = await launchWebScaffold({
      replayFixture: STEER_ALL_FIXTURE,
      replayOverride: STEER_ALL_OVERRIDE,
      paceMs: REPLAY_PACE_MS,
    })
    disposeReplayBarrier = scaffold.ctx.on('llm/stream', async function* (_options, next) {
      await releaseReplay.promise
      for await (const chunk of next()) {
        yield chunk
        if (chunk.type === 'block-start' && chunk.blockType === 'tool-call') await releaseQuestion.promise
      }
    }, { prepend: true })
    scaffold.ctx.on('session/event', (_session, event) => { sessionEvents.push(event) })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    await pinBrowserClock(page)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
    await page.getByText('Standard mode', { exact: true }).waitFor({ timeout: 10_000 })
  }, 120_000)

  afterAll(async () => {
    releaseReplay.resolve(undefined)
    releaseQuestion.resolve(undefined)
    disposeReplayBarrier?.()
    try {
      await browser?.close()
      await scaffold?.close()
    } finally {
      hostClock?.mockRestore()
    }
  })

  it.skipIf(MODE === 'record')('queues two messages, then flushes both with an empty-draft Cmd+Enter', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-steer-all'))
    const input = page.locator('[data-composer-input]').first()
    await input.waitFor({ timeout: 10_000 })

    // Hold the question-tool stream until both rows have been steered, so
    // question-composer takeover cannot race queue publication or the shortcut.
    await page.locator('[data-composer-input][contenteditable="true"]').first().waitFor({ timeout: 10_000 })
    await input.fill(PROMPT)
    await input.press('Enter')
    // The turn must report busy before the next two sends: Enter's queue gesture
    // resolved against a not-yet-running agent admits the message into the turn
    // instead of publishing a Queue row.
    await page.getByRole('button', { name: 'Stop generating' }).waitFor({ timeout: 10_000 })
    await page.locator('[data-composer-input][contenteditable="true"]').first().waitFor({ timeout: 10_000 })
    await input.fill(STEER_ONE)
    await input.press('Enter')
    await page.locator('[data-composer-input][contenteditable="true"]').first().waitFor({ timeout: 10_000 })
    await input.fill(STEER_TWO)
    await input.press('Enter')
    const dock = page.locator('[data-queue-dock]')
    // Both messages queued: the two-row dock is collapsed, so it renders the
    // count header and no rows. Expand it through the header, then assert each
    // row's content. Target the header by its accessible name: every visible row
    // renders its own Edit/Remove/Steer buttons, so a bare button role query also
    // matches those while a row is rendered.
    const queueHeader = dock.getByRole('button', { name: '2 queued messages' })
    await queueHeader.waitFor({ timeout: 10_000 })
    await expect.poll(() => queueHeader.getAttribute('aria-expanded'), { timeout: 10_000 }).toBe('false')
    await queueHeader.click()
    await dock.getByText(STEER_ONE, { exact: true }).waitFor({ timeout: 10_000 })
    await dock.getByText(STEER_TWO, { exact: true }).waitFor({ timeout: 10_000 })
    expect(await page.locator('[data-pending-steering]').count()).toBe(0)

    // Submission echoes carry the same text before the Host queue publishes.
    await expect.poll(
      () => dock.getByRole('button', { name: 'Steer queued message', disabled: false }).count(),
      { timeout: 10_000 },
    ).toBe(2)
    await page.getByRole('textbox', { name: 'Cmd/Ctrl+Enter steers all queued messages', exact: true })
      .waitFor({ timeout: 10_000 })

    // Empty draft + Cmd+Enter: both queued rows steer in FIFO order, the dock
    // empties, and the pending steering renders at the conversation tail.
    await input.press('Meta+Enter')
    await expect.poll(
      () => page.locator('[data-pending-steering]').filter({ hasText: /BANANA|ORANGE/ }).count(),
      { timeout: 10_000 },
    ).toBe(2)
    releaseReplay.resolve(undefined)
    expect(await page.locator('[data-queue-dock]').count()).toBe(0)
    // The unnamed tool block makes the reasoning row non-running. Its name and
    // arguments stay gated so the mid snapshot cannot acquire a preparation row.
    await page.locator('[data-variant="think"][data-state="ok"]').first().waitFor({ state: 'attached', timeout: 10_000 })
    expect(await page.locator('[data-tool="ask_user_question"][data-state="preparing"]').count()).toBe(0)
    const mid = await captureStableAria(page, '[class*="centerCol"]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(STEER_ALL_MID, mid, MODE)

    // Answer the question; the step closes, the loop drains both steerings
    // into one next-step request, and the final reply obeys both markers.
    const settled = scaffold.whenTurnSettled(30_000)
    releaseQuestion.resolve(undefined)
    const composer = page.locator('[data-question-key]')
    await composer.waitFor({ timeout: 30_000 })
    await composer.getByRole('radio', { name: 'Yes' }).click()
    await composer.getByRole('radio', { name: 'Yes' }).press('Enter')
    await settled

    const first = claimedMessages(sessionEvents, STEER_ONE)
    const second = claimedMessages(sessionEvents, STEER_TWO)
    expect(first).toHaveLength(1)
    expect(second).toHaveLength(1)
    expect(assistantText(sessionEvents)).toContain('BANANA')
    expect(assistantText(sessionEvents)).toContain('ORANGE')
    await expect.poll(() => page.getByText(STEER_ONE, { exact: true }).count(), { timeout: 15_000 }).toBe(1)
    await expect.poll(() => page.getByText(STEER_TWO, { exact: true }).count(), { timeout: 15_000 }).toBe(1)
    expect(await page.locator('[data-pending-steering]').count()).toBe(0)
    const snapshot = await captureStableAria(page, '[class*="centerCol"]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(STEER_ALL_SETTLED, snapshot, MODE)
    const expanded = await captureExpandedTurnProcessAria(
      page,
      '[class*="centerCol"]',
      scaffold.workspaceCwd,
    )
    await compareOrRefreshGolden(STEER_ALL_SETTLED_EXPANDED, expanded, MODE)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 200_000)

  it.skipIf(MODE === 'record')('keeps the fixture inventory closed', async () => {
    await assertFixtureInventory(STEER_ALL_DIR, [
      'replay.override.json', 'mid-steer.expected.md',
      'settled.expected.md', 'settled-expanded.expected.md',
    ])
  })
})
