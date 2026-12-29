/** Keep idle and remote admitting submissions in Chat across independent control and follow streams via inbox.settled. */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import type { AdmittingState, InboxState } from '@deepseek-ai/dsh-agent/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session/types'
import {
  parseRemoteStreamClientMessage, parseRemoteStreamServerMessage,
} from '@deepseek-ai/dsh-api-gateway/stream-protocol'
import { launchWebScaffold, seedSession, watchConsole, webSnapshotMode } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

const FIXTURE = fileURLToPath(new URL('../../../snapshots/web/live-interactions/session.v3.jsonl', import.meta.url))
const SESSION_ID = 'idle-submission-handoff'
const TEXT = 'IDLE_SUBMISSION_HANDOFF Keep this message in the conversation.'
const REMOTE_TEXT = 'REMOTE_TAB_ADMITTING Zero blank frame across follow timeline.'
const HANDOFF_TIMEOUT_MS = 30_000

interface Delivery {
  readonly stream: string
  readonly endpoint: 'session/control' | 'session/follow'
  readonly inbox?: InboxState
  readonly admitting?: AdmittingState
  readonly event?: SessionEvent
  readonly send: () => void
}

function hasText(messages: readonly AdmittingState['admitting'][number][], text: string): boolean {
  return messages.some(message => message.content.some(block => block.type === 'text' && block.text === text))
}

/** Delay real Host frames while preserving FIFO within each logical stream. */
class HistoryDeliveryGate {
  private readonly streams = new Map<string, string>()
  private buffered: Delivery[] = []
  holding = false

  async install(page: Page): Promise<void> {
    await page.routeWebSocket('**/api/remote.mux', (socket) => {
      const server = socket.connectToServer()
      socket.onMessage((message) => {
        const frame = parseRemoteStreamClientMessage(String(message))
        if (frame.type === 'open') this.streams.set(frame.streamId, frame.endpoint)
        server.send(message)
      })
      server.onMessage((message) => {
        const frame = parseRemoteStreamServerMessage(String(message))
        const endpoint = this.streams.get(frame.streamId)
        if (!this.holding || (endpoint !== 'session/control' && endpoint !== 'session/follow')) {
          socket.send(message)
          return
        }
        const payload = frame.type === 'item'
          ? frame.value as { type: string; sessionId?: string; changes?: readonly { key: string; val: unknown }[]; event?: SessionEvent }
          : undefined
        const inbox = endpoint === 'session/control' && payload?.type === 'projection' && payload.sessionId === SESSION_ID
          ? payload.changes?.find(change => change.key === 'inbox')?.val as InboxState | undefined
          : undefined
        const admitting = endpoint === 'session/control' && payload?.type === 'projection' && payload.sessionId === SESSION_ID
          ? payload.changes?.find(change => change.key === 'admitting')?.val as AdmittingState | undefined
          : undefined
        const event = endpoint === 'session/follow' ? payload?.event : undefined
        this.buffered.push({
          stream: frame.streamId,
          endpoint,
          send: () => { socket.send(message) },
          ...event === undefined ? {} : { event },
          ...inbox === undefined ? {} : { inbox },
          ...admitting === undefined ? {} : { admitting },
        })
      })
    })
  }

  controlQueuedDelivery(text = TEXT): Delivery | undefined {
    return this.buffered.find(item => item.endpoint === 'session/control' && item.inbox !== undefined && hasText(item.inbox['next-turn'], text))
  }

  controlAdmittingDelivery(text = TEXT): Delivery | undefined {
    return this.buffered.find(item => item.endpoint === 'session/control' && item.admitting !== undefined && hasText(item.admitting.admitting, text))
  }

  controlAdmittingClearedDelivery(text = TEXT): Delivery | undefined {
    return this.buffered.find(item => item.endpoint === 'session/control' && item.admitting !== undefined
      && !hasText(item.admitting.admitting, text)
      && item.admitting.settled.some(entry => entry.outcome === 'committed'))
  }

  admissionDelivery(text = TEXT): Delivery | undefined {
    return this.buffered.find(item => item.endpoint === 'session/follow' && item.event?.type === 'user/message'
      && item.event.data.content.some(block => block.type === 'text' && block.text === text))
  }

  turnStartDelivery(): Delivery | undefined {
    return this.buffered.find(item => item.endpoint === 'session/follow' && item.event?.type === 'turn/start')
  }

  indexOf(target: Delivery): number {
    return this.buffered.indexOf(target)
  }

  releaseThrough(target: Delivery): void {
    let reached = false
    this.buffered = this.buffered.filter((item) => {
      if (reached || item.stream !== target.stream) return true
      item.send()
      reached = item === target
      return false
    })
  }

  releaseAll(): void {
    this.holding = false
    for (const item of this.buffered) item.send()
    this.buffered = []
  }
}

/** Match the scaffold's turn-completion budget for Host frames and browser rendering. */
function poll<T>(read: () => T) {
  return expect.poll(read, { timeout: HANDOFF_TIMEOUT_MS })
}

/** The caller's await reports Turn failure; an earlier assertion may bypass that await. */
function whenTurnSettled(scaffold: Awaited<ReturnType<typeof launchWebScaffold>>) {
  const settled = scaffold.whenTurnSettled(HANDOFF_TIMEOUT_MS)
  void settled.catch(() => undefined)
  return settled
}

interface DomTrace {
  readonly maxDock: number
  readonly minChat: number
  readonly maxChat: number
  readonly mutations: number
}

/** Observe every DOM mutation so transient 1-frame QueueDock flashes or Chat blank gaps cannot hide behind polling. */
async function startDomTrace(page: Page, text: string): Promise<void> {
  await page.evaluate((needle) => {
    const previous: unknown = Reflect.get(window, '__dshStopTrace')
    if (typeof previous === 'function') (previous as () => DomTrace)()
    const count = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
      .filter(element => element.textContent?.includes(needle)).length
    const sampleChat = () => (
      count('[data-chat-flow] [data-submission-echo], [data-chat-flow] [data-inbox-admitting]')
      + count('[data-chat-flow-kind="user"]')
    )
    let maxDock = count('[data-queue-dock] li')
    let minChat = sampleChat()
    let maxChat = minChat
    let mutations = 0
    const observer = new MutationObserver(() => {
      mutations += 1
      const dock = count('[data-queue-dock] li')
      const chat = sampleChat()
      if (dock > maxDock) maxDock = dock
      if (chat < minChat) minChat = chat
      if (chat > maxChat) maxChat = chat
    })
    observer.observe(document.body, { childList: true, subtree: true, attributes: true })
    Reflect.set(window, '__dshStopTrace', (): DomTrace => {
      observer.disconnect()
      return { maxDock, minChat, maxChat, mutations }
    })
  }, text)
}

async function stopDomTrace(page: Page): Promise<DomTrace> {
  return page.evaluate(() => {
    const stop: unknown = Reflect.get(window, '__dshStopTrace')
    Reflect.deleteProperty(window, '__dshStopTrace')
    if (typeof stop !== 'function') throw new Error('DOM trace was not started')
    return (stop as () => DomTrace)()
  })
}

async function placement(page: Page, input = TEXT) {
  return page.evaluate((text) => {
    const matching = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
      .filter(element => element.textContent?.includes(text))
    const dock = matching('[data-queue-dock] li')
    const durable = matching('[data-chat-flow-kind="user"]')
    const admitting = matching('[data-chat-flow] [data-submission-echo], [data-chat-flow] [data-inbox-admitting]')
    return {
      admitting: admitting.length,
      dock: dock.length,
      durable: durable.length,
      messageTop: (admitting[0] ?? durable[0])?.getBoundingClientRect().top ?? null,
      composerTop: document.querySelector('[data-composer-card]')?.getBoundingClientRect().top ?? null,
    }
  }, input)
}

it.skipIf(webSnapshotMode() === 'record')(
  'keeps an idle submission in Chat without blank frames even when control clears admitting ahead of durable user/message',
  async () => {
    const scaffold = await launchWebScaffold({ replayFixture: FIXTURE, compareReplaySession: false })
    onTestFinished(() => scaffold.close())
    const gate = new HistoryDeliveryGate()
    try {
      await seedSession(scaffold, await readFile(FIXTURE, 'utf8'), SESSION_ID)
      const browser = await chromium.launch()
      onTestFinished(() => browser.close())
      const page = await newEnglishPage(browser)
      const tripwire = watchConsole(page)
      await gate.install(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.locator('[role="treeitem"]').first().click()
      await page.locator('[role="treeitem"]').nth(1).click()
      await page.locator('[data-chat-flow-kind="user"]').first().waitFor()
      await page.getByRole('button', { name: 'Send message', exact: true }).waitFor()
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 })
      const chatTrace: Array<{ phase: string } & Awaited<ReturnType<typeof placement>>> = []
      gate.holding = true
      const settled = whenTurnSettled(scaffold)
      const input = page.locator('[data-composer-input]').first()
      await input.fill(TEXT)
      await input.press('Enter')

      // Even when the pre-claim `inbox['next-turn']` frame arrives ahead of `admitting`, the idle submission stays in Chat.
      await poll(() => gate.controlQueuedDelivery()).toBeDefined()
      await poll(() => gate.controlAdmittingClearedDelivery()).toBeDefined()
      await poll(() => gate.admissionDelivery()).toBeDefined()
      const queued = gate.controlQueuedDelivery()!
      const admitting = gate.controlAdmittingDelivery()!
      const cleared = gate.controlAdmittingClearedDelivery()!
      const admission = gate.admissionDelivery()!
      const turnStart = gate.turnStartDelivery()!

      gate.releaseThrough(turnStart)
      gate.releaseThrough(queued)
      await page.locator('[data-chat-flow-kind="turn-process"]').last().waitFor({ state: 'attached' })
      await poll(() => placement(page)).toMatchObject({ admitting: 1, dock: 0, durable: 0 })
      chatTrace.push({ phase: 'control-pre-claim-queued', ...await placement(page) })
      gate.releaseThrough(admitting)
      await poll(() => placement(page)).toMatchObject({ admitting: 1, dock: 0, durable: 0 })
      chatTrace.push({ phase: 'control-admitting', ...await placement(page) })
      await startDomTrace(page, TEXT)

      // Release control clearing inbox.admitting (with settled committed) BEFORE durable user/message arrives on follow.
      gate.releaseThrough(cleared)
      await poll(() => placement(page)).toMatchObject({ admitting: 1, dock: 0, durable: 0 })
      chatTrace.push({ phase: 'control-committed-ahead-of-follow', ...await placement(page) })

      gate.releaseThrough(admission)
      await poll(() => placement(page)).toMatchObject({ admitting: 0, dock: 0, durable: 1 })
      chatTrace.push({ phase: 'follow-durable', ...await placement(page) })
      const handoffTrace = await stopDomTrace(page)
      expect(handoffTrace.maxDock).toBe(0)
      expect(handoffTrace.minChat).toBe(1)
      expect(handoffTrace.maxChat).toBe(1)

      gate.releaseAll()
      await poll(() => placement(page)).toMatchObject({ admitting: 0, dock: 0, durable: 1 })
      chatTrace.push({ phase: 'all-released', ...await placement(page) })
      for (const entry of chatTrace) {
        expect(entry.messageTop, entry.phase).toBe(chatTrace[0]?.messageTop)
        expect(entry.composerTop, entry.phase).toBe(chatTrace[0]?.composerTop)
      }
      await settled
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
      await cdp.detach()
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      gate.releaseAll()
    }
  },
)

it.skipIf(webSnapshotMode() === 'record')(
  'transitions a Host-submitted admitting row to durable user/message with zero blank frames even when control clears first',
  async () => {
    const scaffold = await launchWebScaffold({ replayFixture: FIXTURE, compareReplaySession: false })
    onTestFinished(() => scaffold.close())
    const gate = new HistoryDeliveryGate()
    try {
      await seedSession(scaffold, await readFile(FIXTURE, 'utf8'), SESSION_ID)
      const browser = await chromium.launch()
      onTestFinished(() => browser.close())
      const page = await newEnglishPage(browser)
      const tripwire = watchConsole(page)
      await gate.install(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.locator('[role="treeitem"]').first().click()
      await page.locator('[role="treeitem"]').nth(1).click()
      await page.locator('[data-chat-flow-kind="user"]').first().waitFor()
      await page.getByRole('button', { name: 'Send message', exact: true }).waitFor()

      gate.holding = true
      const settled = whenTurnSettled(scaffold)
      // Submit directly on Host (simulating another tab) so this browser has no local submission echo.
      await scaffold.ctx.sessionController.prompt({
        requestId: brandString<SessionRequestId>('remote-tab-settled-handoff'),
        sessionId: brandString<SessionId>(SESSION_ID),
        mode: 'queue',
        content: [{ type: 'text', text: REMOTE_TEXT }],
      }, new AbortController().signal)

      await poll(() => gate.controlAdmittingClearedDelivery(REMOTE_TEXT)).toBeDefined()
      await poll(() => gate.admissionDelivery(REMOTE_TEXT)).toBeDefined()
      const admitting = gate.controlAdmittingDelivery(REMOTE_TEXT)!
      const cleared = gate.controlAdmittingClearedDelivery(REMOTE_TEXT)!
      const admission = gate.admissionDelivery(REMOTE_TEXT)!

      gate.releaseThrough(admitting)
      await poll(() => placement(page, REMOTE_TEXT)).toMatchObject({ admitting: 1, dock: 0, durable: 0 })
      const admittingPos = await placement(page, REMOTE_TEXT)

      // Release control's committed settlement BEFORE follow delivers durable user/message:
      // retained admitting row must remain visible in place with zero blank frames.
      gate.releaseThrough(cleared)
      await poll(() => placement(page, REMOTE_TEXT)).toMatchObject({ admitting: 1, dock: 0, durable: 0 })
      const committedPos = await placement(page, REMOTE_TEXT)

      gate.releaseThrough(admission)
      await poll(() => placement(page, REMOTE_TEXT)).toMatchObject({ admitting: 0, dock: 0, durable: 1 })
      const durablePos = await placement(page, REMOTE_TEXT)

      gate.releaseAll()
      expect(committedPos.messageTop).toBe(admittingPos.messageTop)
      expect(durablePos.messageTop).toBe(admittingPos.messageTop)
      expect(committedPos.composerTop).toBe(admittingPos.composerTop)
      expect(durablePos.composerTop).toBe(admittingPos.composerTop)
      await settled
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      gate.releaseAll()
    }
  },
)

it.skipIf(webSnapshotMode() === 'record')(
  'hands an idle admitting echo back to QueueDock when pre-step fails and Host returns the message to next-turn',
  { timeout: 60_000 },
  async () => {
    const failedText = 'PRE_STEP_FAILURE_RETURNED Keep editable in queue dock.'
    const scaffold = await launchWebScaffold()
    onTestFinished(() => scaffold.close())
    await seedSession(scaffold, await readFile(FIXTURE, 'utf8'), SESSION_ID)
    const disposePreStep = scaffold.ctx.on('agent/pre-step', async ({ agent }, next) => {
      if (agent.id === SESSION_ID) throw new Error('simulated pre-step failure')
      return await next()
    })
    onTestFinished(() => { disposePreStep() })

    const browser = await chromium.launch()
    onTestFinished(() => browser.close())
    const page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.locator('[role="treeitem"]').first().click()
    await page.locator('[role="treeitem"]').nth(1).click()
    await page.locator('[data-chat-flow-kind="user"]').first().waitFor()

    const settled = whenTurnSettled(scaffold)
    const input = page.locator('[data-composer-input][contenteditable="true"]')
    await input.fill(failedText)
    await page.getByRole('button', { name: 'Send message', exact: true }).click()
    await settled.catch((_error: unknown) => {
      // Expected: simulated pre-step failure terminates the turn with an error before step/start.
    })

    // Chat must not retain the returned message as a stuck admitting/echo bubble;
    // QueueDock must show it and allow deletion.
    await poll(() => placement(page, failedText)).toMatchObject({ admitting: 0, dock: 1, durable: 0 })
    await page.locator('[data-queue-dock]').getByRole('button', { name: /remove|delete/i }).first().click()
    await poll(() => placement(page, failedText)).toMatchObject({ admitting: 0, dock: 0, durable: 0 })
    expect(tripwire.pageErrors).toEqual([])
  },
)
