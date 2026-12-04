// Keyless assembled-browser coverage for the opt-in Statistics view: the
// experimental client plugin is mounted only by the test overlay, so this Web
// composition is the package's user-visible evidence outside the jsdom lane.
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { AttachmentId, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment/types'
import {
  createAssistantMessage, createMessage, createUserMessage, type ToolCallId,
  type AssistantStreamRecord, type TokenUsage,
} from '@deepseek-ai/dsh-llm'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden,
  launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import {
  connectFreshWorkspace, newEnglishPage, pinBrowserClock, pinHostClock, saveFailureShot,
} from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('./snapshots/client-ui-stats-panel', import.meta.url))
const PANEL_EXPECTED = join(SNAPSHOT_DIR, 'panel.expected.md')
const OVERLAY = fileURLToPath(new URL('./client-ui-stats-panel.overlay.yml', import.meta.url))
const INSTALL_ANCHORS = [
  fileURLToPath(new URL('../../../packages/experimental/client-ui-stats/package.json', import.meta.url)),
]
const MODE = webSnapshotMode()

/** Overlay layer entries, for the composition guard below. */
function profileEntries(path: string): unknown[] {
  const parsed = parseEntryYaml(readFileSync(path, 'utf8'))
  if (!Array.isArray(parsed)) throw new Error(`profile layer at ${path} must be a list`)
  return parsed
}

/** Usage one fixture assistant round reports. */
const USAGE: TokenUsage = {
  inputTokens: 1_200,
  outputTokens: 240,
  cacheReadTokens: 3_600,
  cacheWriteTokens: 400,
}

/** Number of images on the trailing fixture turn. */
const IMAGE_COUNT = 3

/** One durable prompt image reference; these scenarios never open its preview. */
function promptImage(index: number): ImageAttachmentRef {
  return {
    attachmentId: brandString<AttachmentId>(`sha256:stats-responsive-${index}`),
    mediaType: 'image/png',
    bytes: 12,
    width: 2,
    height: 2,
  }
}

/** A human prompt longer than the wide table's trigger column, with spaces between words. */
const LONG_PROMPT = Array.from({ length: 4 }, (_, index) => `Compare screenshot ${index + 1} with the checklist`).join(' ')

/** English measurement labels the card layout must attach to its data cells. */
const MEASUREMENT_LABELS = {
  context: 'Context', output: 'Output', cache: 'Cache hit', ttft: 'First token',
  model: 'Model time', tps: 'Output speed', tool: 'Tool time', time: 'Total time',
} as const

/** Compact stream whose first token arrives at the absolute Session time `firstTokenAt`. */
function stream(firstTokenAt: number): AssistantStreamRecord[] {
  return [{ type: 'text-chunks', time0: firstTokenAt, index: 0, dt: [200], texts: ['Ready.'] }]
}

describe('Statistics view overlay', () => {
  it('mounts the experimental client plugin over the shipped Web surface', () => {
    expect(profileEntries(OVERLAY)).toEqual([{
      insert: [{ id: 'ui-client-ui-stats', name: '@deepseek-ai/dsh-experimental-client-ui-stats' }],
    }])
  })
})

describe('web e2e: Statistics view', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>
  let clock: ReturnType<typeof pinHostClock>

  beforeAll(async () => {
    clock = pinHostClock()
    scaffold = await launchWebScaffold({ extraOverlayPath: OVERLAY, extraInstallAnchors: INSTALL_ANCHORS })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    await pinBrowserClock(page)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
    const agent = scaffold.ctx.agents.list()[0]
    if (agent === undefined) throw new Error('connected workspace did not create an Agent')
    agent.session.append('turn/start', { turn: 1 })
    agent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Show the measured round.' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    agent.session.append('step/start', { turn: 1, step: 1 })
    await new Promise((resolve) => { setTimeout(resolve, 60) })
    // Real timestamps: the compact stream's time0 is an absolute Session time,
    // so the measured first token must sit between this step's start and the
    // settled message, exactly as a live round records them.
    const firstTokenAt = Date.now() - 10
    agent.session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: createAssistantMessage({
        content: [{ type: 'text', text: 'Ready.' }],
        source: { provider: 'fixture', model: 'fixture' },
      }),
      stream: stream(firstTokenAt),
      usage: USAGE,
    }, { surfaceOp: 'append' })
    agent.session.append('tool/call', {
      turn: 1,
      step: 1,
      callId: brandString<ToolCallId>('call-1'),
      name: 'read',
      arguments: JSON.stringify({ file_path: '/work/notes.md' }),
    })
    agent.session.append('tool/result', {
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'tool',
        content: [{ type: 'text', text: 'one\ntwo' }],
        source: { kind: 'tool', callId: brandString<ToolCallId>('call-1') },
        toolCallId: brandString<ToolCallId>('call-1'),
      }),
    }, { surfaceOp: 'append' })
    agent.session.append('step/end', { turn: 1, step: 1 })
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await scaffold.ctx.sessions.flush(agent.session)
    await page.getByText('Ready.').waitFor({ timeout: 10_000 })
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    clock?.mockRestore()
    await scaffold?.close()
  })

  it('renders the measured context, timing, cache, and tool columns', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-client-ui-stats-panel'))
    await page.getByRole('tab', { name: 'Statistics', exact: true }).click()
    const table = page.locator('table[aria-label="Statistics"]')
    await table.waitFor({ timeout: 10_000 })
    expect(await table.getByRole('columnheader', { name: 'Context', exact: true }).count()).toBe(1)
    expect(await table.getByRole('columnheader', { name: 'Output', exact: true }).count()).toBe(1)
    expect(await table.getByRole('columnheader', { name: 'Cache hit', exact: true }).count()).toBe(1)
    expect(await table.getByText('Turn 1', { exact: false }).count()).toBeGreaterThan(0)
    expect(await table.getByText('Step 1', { exact: false }).count()).toBeGreaterThan(0)
    expect(await table.getByText('read ×1', { exact: false }).count()).toBeGreaterThan(0)
    // The measured columns carry the fixture's real accounting, and the timing
    // columns are measured rather than the dash placeholder. Durations and the
    // derived throughput/clock vary with the run, so the golden tokenizes them.
    const cells = await table.locator('tbody tr').first().locator('td').allInnerTexts()
    expect(cells[3]).toBe('5.2K')
    expect(cells[4]).toBe('0.24K')
    expect(cells[5]).toBe('69.23%')
    expect(cells[6]).not.toBe('—')
    expect(cells[8]).not.toBe('—')
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
    const snapshot = await captureStableAria(page, 'table[aria-label="Statistics"]', scaffold.workspaceCwd, {
      replacements: [[cells[6]!, '{{ttft}}'], [cells[8]!, '{{tps}}']],
    })
    await compareOrRefreshGolden(PANEL_EXPECTED, snapshot, MODE)
  }, 60_000)

  /** Open the Statistics view from the conversation tab row and wait for its table. */
  async function showStatistics() {
    const table = page.locator('table[aria-label="Statistics"]')
    if (!await table.isVisible().catch(() => false)) {
      const tab = page.getByRole('tab', { name: 'Statistics', exact: true })
      if (await tab.isVisible().catch(() => false)) {
        await tab.click()
      } else {
        // Phone widths keep the active view reachable through the tabs overflow menu.
        await page.getByRole('button', { name: 'More conversation views', exact: true }).click()
        await page.getByRole('menuitemradio', { name: 'Statistics', exact: true }).click()
      }
    }
    await table.waitFor({ timeout: 10_000 })
    return table
  }

  it('keeps the prompt image entry visible beside a long ordinary prompt on the wide table', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-client-ui-stats-wide-prompt-image'))
    await page.setViewportSize({ width: 2160, height: 1000 })
    const table = await showStatistics()
    const agent = scaffold.ctx.agents.list()[0]
    if (agent === undefined) throw new Error('Statistics fixture lost its Agent')
    agent.session.append('turn/start', { turn: 2 })
    agent.session.append('user/message', createUserMessage({
      content: [
        { type: 'text', text: LONG_PROMPT },
        ...Array.from({ length: IMAGE_COUNT }, (_, index) => ({ type: 'image' as const, attachment: promptImage(index) })),
      ],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    agent.session.append('step/start', { turn: 2, step: 1 })
    await new Promise((resolve) => { setTimeout(resolve, 60) })
    agent.session.append('assistant/message', {
      turn: 2,
      step: 1,
      message: createAssistantMessage({
        content: [{ type: 'text', text: 'Compared.' }],
        source: { provider: 'fixture', model: 'fixture' },
      }),
      stream: stream(Date.now() - 10),
      usage: USAGE,
    }, { surfaceOp: 'append' })
    agent.session.append('step/end', { turn: 2, step: 1 })
    agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    await scaffold.ctx.sessions.flush(agent.session)

    const turnRow = table.locator('tr[data-turn="2"]')
    await expect.poll(async () => turnRow.count(), { timeout: 10_000 }).toBe(1)
    const promptCell = turnRow.locator('td').nth(1)
    expect(await promptCell.getAttribute('title')).toBe(LONG_PROMPT)
    const pill = promptCell.getByRole('button', { name: `${IMAGE_COUNT} images`, exact: true })
    expect(await pill.count()).toBe(1)
    const geometry = await promptCell.evaluate((cell) => {
      const style = getComputedStyle(cell)
      const rect = cell.getBoundingClientRect()
      const button = cell.querySelector('button')?.getBoundingClientRect()
      const text = Array.from(cell.querySelectorAll('span')).find(span => span.className.includes('promptText'))
      const textRect = text?.getBoundingClientRect()
      return {
        contentLeft: rect.left + parseFloat(style.paddingLeft),
        contentRight: rect.right - parseFloat(style.paddingRight),
        buttonLeft: button?.left ?? null,
        buttonRight: button?.right ?? null,
        buttonWidth: button?.width ?? 0,
        textLeft: textRect?.left ?? null,
        textRight: textRect?.right ?? null,
        textClientWidth: text?.clientWidth ?? 0,
        textScrollWidth: text?.scrollWidth ?? 0,
        textOverflow: text === undefined ? null : getComputedStyle(text).textOverflow,
      }
    })
    expect(geometry.buttonWidth).toBeGreaterThan(0)
    expect(geometry.buttonLeft).toBeGreaterThanOrEqual(geometry.contentLeft - 0.5)
    expect(geometry.buttonRight).toBeLessThanOrEqual(geometry.contentRight + 0.5)
    expect(geometry.textLeft).toBeGreaterThanOrEqual(geometry.contentLeft - 0.5)
    expect(geometry.textRight).toBeLessThanOrEqual(geometry.buttonLeft! + 0.5)
    expect(geometry.textScrollWidth).toBeGreaterThan(geometry.textClientWidth)
    expect(geometry.textOverflow).toBe('ellipsis')
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 60_000)

  it('lays out labelled measurement cards without horizontal overflow at phone width', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-client-ui-stats-phone-cards'))
    await page.setViewportSize({ width: 390, height: 844 })
    const table = await showStatistics()
    const region = page.locator('[role="region"][aria-label="Statistics"]')
    await expect.poll(async () => table.locator('thead').evaluate(head => getComputedStyle(head).display)).toBe('none')
    expect(await table.getByRole('columnheader').count()).toBe(0)
    const measured = await table.locator('td[data-column]').evaluateAll(cells => cells.map(cell => [
      (cell as HTMLElement).dataset.column, (cell as HTMLElement).dataset.label,
    ]))
    expect([...new Set(measured.map(pair => pair[0]))].sort()).toEqual(Object.keys(MEASUREMENT_LABELS).sort())
    for (const [column, label] of measured) expect(label).toBe(MEASUREMENT_LABELS[column as keyof typeof MEASUREMENT_LABELS])
    const overflow = await region.evaluate(element => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }))
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth)
    expect(await page.getByRole('button', { name: 'Display options', exact: true }).isVisible()).toBe(true)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('uses the compact table with complete measurement text at a laptop width', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-client-ui-stats-compact-table'))
    await page.setViewportSize({ width: 1440, height: 900 })
    const table = await showStatistics()
    const contextCells = table.locator('tbody td[data-column="context"]')
    await expect.poll(async () => contextCells.first().evaluate(cell => getComputedStyle(cell).paddingLeft)).toBe('4px')
    expect(await table.getByRole('columnheader', { name: 'Context', exact: true }).count()).toBe(1)
    expect(await page.getByRole('button', { name: 'Display options', exact: true }).isVisible()).toBe(false)
    const clipped = await table.locator('tbody td[data-column]:not([data-column="time"])').evaluateAll((cells) => {
      const failures: string[] = []
      for (const cell of cells) {
        const style = getComputedStyle(cell)
        const rect = cell.getBoundingClientRect()
        const left = rect.left + parseFloat(style.paddingLeft)
        const right = rect.right - parseFloat(style.paddingRight)
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
          const text = node.textContent?.trim() ?? ''
          if (text === '') continue
          const range = document.createRange()
          range.selectNodeContents(node)
          for (const box of range.getClientRects()) {
            if (box.width > 0 && (box.left < left - 0.5 || box.right > right + 0.5)) {
              failures.push(`${(cell as HTMLElement).dataset.column ?? ''}: ${text}`)
            }
          }
        }
      }
      return failures
    })
    expect(clipped).toEqual([])
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it.skipIf(MODE === 'record')('keeps the fixture inventory closed', async () => {
    await assertFixtureInventory(SNAPSHOT_DIR, ['panel.expected.md'])
  })
})
