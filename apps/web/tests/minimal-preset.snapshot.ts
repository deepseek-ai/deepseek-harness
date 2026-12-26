import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, Locator, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionAttachmentValue } from '@deepseek-ai/dsh-api-session-controller'
import { brandString } from '@deepseek-ai/dsh-brand'
import { type ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { projectToolSchema } from '@deepseek-ai/dsh-tools'
import {
  acknowledgeReloadConnectionLoss,
  assertFixtureInventory,
  captureStableAria,
  compareOrRefreshGolden,
  fixtureUserPrompts,
  launchWebScaffold,
  parseSeedFixture,
  rawSessionLog,
  renderSeedFixture,
  seedSession,
  watchConsole,
  webSnapshotMode,
  type WebScaffold,
} from './scaffold.ts'
import { expandOwningTurnProcess, loadEarlierChatPage, newEnglishPage, saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('../../../snapshots/web/minimal-preset', import.meta.url))
const FIXTURE = join(SNAPSHOT_DIR, 'session.v3.jsonl')
const UI_EXPECTED = join(SNAPSHOT_DIR, 'ui.expected.md')
const MODE = webSnapshotMode()
const PROMPT = "Use the bash tool to run exactly: printf 'MINIMAL_BASH_CARD_OK\\n'. Then reply exactly MINIMAL_PRESET_REQUEST_OK and stop."

/** Rendered text of the system prompt surface node, or undefined when the surface carries none. */
function systemPromptText(session: Session): string | undefined {
  const message = session.deriveMessages().find(candidate => candidate.role === 'system')
  return message?.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
}

describe('minimal agent preset', () => {
  let scaffold: WebScaffold
  let agentHandle: AgentHandle
  let disposeInjectedPrompt: () => void
  let browser: Browser | undefined
  let page: Page | undefined
  let tripwire: ReturnType<typeof watchConsole> | undefined

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ replayFixture: FIXTURE, compareReplaySession: true, paceMs: 10 })
    disposeInjectedPrompt = scaffold.ctx.systemPrompt.section({
      name: 'test:injected-prompt',
      order: 999,
      text: 'THIS TEXT MUST NOT REACH THE MODEL.',
    })
    agentHandle = await scaffold.ctx.agents.create({
      sessionId: brandString<SessionId>('minimal-preset-smoke'),
      meta: { cwd: scaffold.workspaceCwd, agentPreset: 'minimal' },
      agentOptions: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      setup: agentCtx => scaffold.ctx.agentPresets.mount(agentCtx, 'minimal').then(() => undefined),
    })
    agentHandle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: PROMPT }],
      source: { kind: 'user' },
    }))
    await agentHandle.agent.whenIdle()
  })

  afterAll(async () => {
    const failures: unknown[] = []
    await page?.close().catch((error: unknown) => failures.push(error))
    await browser?.close().catch((error: unknown) => failures.push(error))
    await agentHandle?.dispose().catch((error: unknown) => failures.push(error))
    try {
      disposeInjectedPrompt?.()
    } catch (error: unknown) {
      failures.push(error)
    }
    await scaffold?.close().catch((error: unknown) => failures.push(error))
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, 'minimal preset smoke teardown failed')
  })

  it('sends the exact RL prompt with shell and image schemas, then executes the persistent shell', async () => {
    const requestHeader = agentHandle.agent.session.requestHeader()
    if (requestHeader === undefined) throw new Error('the minimal agent issued no model request')
    const systemPrompt = systemPromptText(agentHandle.agent.session)
    if (systemPrompt === undefined) throw new Error('the minimal agent issued no system prompt')
    const runtimeContexts = agentHandle.agent.session.snapshotEvents().flatMap(event => event.type === 'user/message'
      && event.data.source.kind === 'runtime-context'
      ? [event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')]
      : [])
    expect(runtimeContexts).toEqual([
      `<system-reminder>\nThe following information describes your current session:\n\nCurrent working directory: ${JSON.stringify(agentHandle.agent.session.header.cwd)}.\n</system-reminder>`,
    ])
    expect(scaffold.ctx.agentPresets.serviceFor(agentHandle.agent, 'fs')).toBeUndefined()
    expect(scaffold.ctx.agentPresets.serviceFor(agentHandle.agent, 'compaction')).toBeDefined()
    expect(scaffold.ctx.commands.find(agentHandle.agent, 'compact')).toBeDefined()

    const stateDir = join(scaffold.workspaceCwd, 'persistent-state')
    await mkdir(stateDir)
    const signal = new AbortController().signal
    await executeToolFixture(scaffold.ctx, {
      signal,
      callId: brandString<ToolCallId>('minimal-bash-state-setup'),
      name: 'bash',
      arguments: { command: `cd ${JSON.stringify(stateDir)} && export DSH_MINIMAL_STATE=PERSISTED` },
      agent: agentHandle.agent,
    })
    const bash = await executeToolFixture(scaffold.ctx, {
      signal,
      callId: brandString<ToolCallId>('minimal-bash-state-read'),
      name: 'bash',
      arguments: { command: 'printf \'%s:%s\n\' "$DSH_MINIMAL_STATE" "$PWD"' },
      agent: agentHandle.agent,
    })
    const text = (result: typeof bash): string => result.content
      .filter(block => block.type === 'text')
      .map(block => block.text)
      .join('')
      .replaceAll(scaffold.workspaceCwd, '{{cwd}}')
      .trimEnd()

    expect({
      prompt: systemPrompt,
      tools: requestHeader.tools?.map(tool => tool.name),
      goalCommand: scaffold.ctx.commands.find(agentHandle.agent, 'goal') !== undefined,
      bash: text(bash),
    }).toMatchInlineSnapshot(`
      {
        "bash": "PERSISTED:{{cwd}}/persistent-state
      [Command finished with exit code 0]",
        "goalCommand": false,
        "prompt": "You are a helpful software engineer assistant.",
        "tools": [
          "bash",
          "read_image",
        ],
      }
    `)
    const requestedTools = new Set(requestHeader.tools?.map(tool => tool.name))
    expect(requestHeader.tools?.toSorted((left, right) => left.name.localeCompare(right.name)))
      .toEqual(scaffold.ctx.tools.getAll(agentHandle.agent)
        .filter(tool => requestedTools.has(tool.name))
        .map(tool => projectToolSchema(tool, true))
        .toSorted((left, right) => left.name.localeCompare(right.name)))
  })

  it.skipIf(MODE === 'record')('expands the completed persistent Bash call in the Web conversation', async () => {
    onTestFailed(() => { if (page !== undefined) void saveFailureShot(page, 'web-minimal-persistent-bash-card') })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })

    const groupRow = page.locator('[role="treeitem"]').first()
    await groupRow.waitFor({ timeout: 15_000 })
    await groupRow.click()
    const sessionRow = page.locator('[role="treeitem"]').nth(1)
    await sessionRow.waitFor({ timeout: 10_000 })
    await sessionRow.click()
    await page.getByText('MINIMAL_PRESET_REQUEST_OK', { exact: true }).waitFor({ timeout: 15_000 })

    const process = page.locator('[data-turn-process]')
    await process.waitFor({ timeout: 15_000 })
    await expect.poll(() => process.getAttribute('aria-expanded')).toBe('false')
    await process.click()
    await expect.poll(() => process.getAttribute('aria-expanded')).toBe('true')

    const group = page.locator('[data-chat-group-key]').filter({ has: page.locator('[data-sample="bash"]') }).first()
    const groupControl = group.locator('[data-process-activity]')
    await groupControl.waitFor({ timeout: 15_000 })
    await expect.poll(() => groupControl.getAttribute('aria-expanded')).toBe('false')
    const call = group.locator('[data-sample="bash"]').first()
    const row = call.locator('[data-disclosure-row]')
    expect(await row.isVisible()).toBe(false)
    await groupControl.click()
    await expect.poll(() => groupControl.getAttribute('aria-expanded')).toBe('true')
    await row.waitFor({ timeout: 15_000 })
    await expect.poll(() => row.getAttribute('aria-expanded')).toBe('false')
    await row.click()

    await expect.poll(() => row.getAttribute('aria-expanded')).toBe('true')
    await call.getByText('IN', { exact: true }).waitFor()
    await call.getByText('OUT', { exact: true }).waitFor()
    await call.getByText('MINIMAL_BASH_CARD_OK\n[Command finished with exit code 0]', { exact: true }).waitFor()
    await call.getByText(/"command": "printf 'MINIMAL_BASH_CARD_OK/).waitFor()

    const snapshot = await captureStableAria(page, '[class*="centerCol"]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(UI_EXPECTED, snapshot, MODE)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 60_000)

  it('keeps its snapshot inventory closed', async () => {
    await assertFixtureInventory(SNAPSHOT_DIR, [
      'session.v3.jsonl',
      'system-prompt.expected.md',
      'tool-schemas.expected.json',
      'ui.expected.md',
    ])
  })
})

describe('minimal manual compaction', () => {
  const snapshotDir = fileURLToPath(new URL('../../../snapshots/web/minimal-compact', import.meta.url))
  let scaffold: WebScaffold
  let handle: AgentHandle
  let browser: Browser | undefined
  let page: Page | undefined
  const requests: GenerateOptions[] = []

  beforeAll(async () => {
    const fixture = join(snapshotDir, 'session.v4.jsonl')
    const prompts = fixtureUserPrompts(await readFile(fixture, 'utf8'))
    expect(prompts).toHaveLength(2)
    const [initial, continuation] = prompts
    if (initial === undefined || continuation === undefined) throw new Error('minimal compaction fixture requires two user prompts')
    scaffold = await launchWebScaffold({ replayFixture: fixture, compareReplaySession: true, workspacePathLength: 192 })
    scaffold.ctx.on('llm/stream', async function* (options, next) {
      requests.push(options)
      yield* next()
    })
    handle = await scaffold.ctx.agents.create({
      sessionId: brandString<SessionId>('minimal-compact-smoke'),
      meta: { cwd: scaffold.workspaceCwd, agentPreset: 'minimal' },
      agentOptions: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      setup: agentCtx => scaffold.ctx.agentPresets.mount(agentCtx, 'minimal').then(() => undefined),
    })
    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: initial }], source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()
    const session = handle.agent.session
    expect(session.snapshotEvents().some(event => event.type === 'compaction/start')).toBe(false)
    const generation = session.surface.replaceGeneration
    const execution = await scaffold.ctx.commands.execute(handle.agent, '/compact', [], new AbortController().signal)
    expect(execution?.result.kind).toBe('success')
    expect(session.surface.replaceGeneration).toBe(generation + 1)
    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: continuation }], source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()
  })

  afterAll(async () => {
    const failures: unknown[] = []
    await page?.close().catch((error: unknown) => failures.push(error))
    await browser?.close().catch((error: unknown) => failures.push(error))
    await handle?.dispose().catch((error: unknown) => failures.push(error))
    await scaffold?.close().catch((error: unknown) => failures.push(error))
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, 'minimal compaction teardown failed')
  })

  it('records the manual command, summary, and durable history replacement', () => {
    const session = handle.agent.session
    const events = session.snapshotEvents()
    const command = events.find(event => event.type === 'command/run')
    const start = events.find(event => event.type === 'compaction/start')
    const summary = events.find(event => event.type === 'compaction/summary')
    const end = events.find(event => event.type === 'compaction/end')
    const done = events.find(event => event.type === 'command/done')
    expect(command?.data.name).toBe('compact')
    expect(start?.data).toMatchObject({ turn: null, sourceCommandId: command?.data.commandId })
    expect(summary?.data).toMatchObject({ sourceCommandId: command?.data.commandId, llmStreamCall: true })
    expect(end?.data).toEqual(start?.data)
    expect(done?.data).toMatchObject({ kind: 'success', sourceEventSeq: summary?.seq })
    const checkpoint = events.find(event => event.type === 'user/message' && event.data.source.kind === 'compact-checkpoint')
    if (checkpoint?.type !== 'user/message') throw new Error('manual compaction produced no checkpoint')
    expect(checkpoint.surfaceOp).toMatchObject({
      op: 'replace', startSeq: summary?.data.shadowedRange.start, endSeq: summary?.data.shadowedRange.end,
    })
    expect(session.deriveMessages().some(message => message.id === checkpoint.data.id)).toBe(true)
    const original = events.find(event => event.type === 'user/message' && event.data.source.kind === 'user')
    if (original?.type !== 'user/message') throw new Error('minimal compaction has no original user message')
    expect(session.deriveMessages().some(message => message.id === original.data.id)).toBe(false)
  })

  it('continues with the summary and the same minimal prompt and tools', () => {
    expect(requests.map(request => request.purpose)).toEqual([undefined, 'compaction', undefined])
    const summary = handle.agent.session.snapshotEvents().find(event => event.type === 'compaction/summary')
    if (summary === undefined) throw new Error('minimal compaction produced no summary')
    const [initial, , continuation] = requests
    if (initial === undefined || continuation === undefined) throw new Error('minimal compaction did not continue')
    expect(continuation.messages.flatMap(message => message.content)).toEqual(expect.arrayContaining(summary.data.summary))
    expect(continuation.messages[0]).toEqual({
      ...initial.messages[0],
      id: expect.any(String) as string,
      source: { ...initial.messages[0]?.source, reset: true },
    })
    expect(continuation.messages[0]?.id).not.toBe(initial.messages[0]?.id)
    expect(continuation.tools).toEqual(initial.tools)
    // The checkpoint replaces the prompt and its reply. Quoting both would make it no smaller
    // than that span, so the shortened quote holds the reply alone.
    const texts = continuation.messages.flatMap(message => message.content)
      .flatMap(block => block.type === 'text' ? [block.text] : [])
    expect(texts).not.toContain('MINIMAL_COMPACT_READY')
    expect(texts.join('\n')).toContain('<recent-messages>\n[Assistant] MINIMAL_COMPACT_READY\n</recent-messages>')
    expect(handle.agent.session.deriveMessages().at(-1)?.content)
      .toEqual([{ type: 'text', text: 'MINIMAL_COMPACT_OK' }])
  })

  it.skipIf(MODE === 'record')('opens a manual summary and reopens it from the card after reload', async () => {
    onTestFailed(() => { if (page !== undefined) void saveFailureShot(page, 'web-minimal-compact') })
    const checkpoint = handle.agent.session.snapshotEvents().find(event => event.type === 'user/message'
      && event.data.source.kind === 'compact-checkpoint')
    if (checkpoint?.type !== 'user/message') throw new Error('manual compaction produced no checkpoint')
    const summary = handle.agent.session.snapshotEvents().find(event => event.type === 'compaction/summary')
    if (summary === undefined) throw new Error('manual compaction produced no summary')
    const markdown = summary.data.summary.map(block => block.type === 'text' ? block.text : '').join('')
    const summaryPreview = '[data-compaction-preview]'
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    // Capture the final Sidebar layout, not the grid transition.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await page.locator('[role="treeitem"]').first().click()
    await page.locator('[role="treeitem"]').nth(1).click()
    await page.getByText('MINIMAL_COMPACT_OK', { exact: true }).waitFor()
    const card = page.getByRole('button', { name: /^compact Compacted .*View compaction summary in the sidebar$/ })
    expect(await card.getAttribute('data-compaction-seq')).toBe(String(checkpoint.seq))
    await card.click()
    const column = page.locator('[data-rightbar-col]')
    const preview = column.locator(summaryPreview)
    const rendered = preview.locator('[data-document-markdown]')
    await rendered.waitFor({ state: 'visible' })
    expect(await card.getAttribute('aria-expanded')).toBeNull()
    expect(await column.locator('[data-dockkit-tab-title]').allTextContents()).toEqual(['Context summary'])
    expect(await preview.getAttribute('aria-label')).toBe('Context summary')
    expect(await column.locator('[data-dockkit-tab-title] svg[width="16"] [data-file-type-mark]').count()).toBe(1)
    const body = preview.locator('[data-document-markdown]')
    const words = (text: string): string => text.replace(/\s+/g, ' ').trim()
    await expect.poll(async () => words(await body.innerText())).toBe(words(markdown))
    expect(await page.locator('[data-conversation-scroll]').getByText('<compacted-summary>', { exact: false }).count()).toBe(0)
    await compareOrRefreshGolden(join(snapshotDir, 'ui.expected.md'),
      await captureStableAria(page, '[class*="centerCol"]', scaffold.workspaceCwd), MODE)
    const sidebar = await captureStableAria(page, summaryPreview, scaffold.workspaceCwd)
    await compareOrRefreshGolden(join(snapshotDir, 'checkpoint.expected.md'), sidebar, MODE)
    const warningStart = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    acknowledgeReloadConnectionLoss(tripwire, warningStart)
    await card.waitFor()
    expect(await preview.count()).toBe(0)
    expect(await column.locator('[data-dockkit-tab-title]').allTextContents()).not.toContain('Context summary')
    await card.click()
    await rendered.waitFor({ state: 'visible', timeout: 15_000 })
    expect(await column.locator('[data-dockkit-tab-title]').allTextContents()).toEqual(['Context summary'])
    expect(await captureStableAria(page, summaryPreview, scaffold.workspaceCwd)).toBe(sidebar)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })

  it('keeps its snapshot inventory closed', async () => {
    await assertFixtureInventory(snapshotDir, [
      'checkpoint.expected.md', 'session.v4.jsonl', 'tool-schemas.expected.json', 'ui.expected.md',
    ])
  })
})

describe('minimal image reading', () => {
  const snapshotDir = fileURLToPath(new URL('../../../snapshots/web/minimal-read-image', import.meta.url))
  const prompt = 'Use read_image to inspect red.png. Then reply exactly MINIMAL_IMAGE_OK and stop.'
  let scaffold: WebScaffold
  let handle: AgentHandle
  let browser: Browser | undefined
  let page: Page | undefined

  async function openSession(id: SessionId): Promise<Page> {
    if (browser === undefined) throw new Error('image scenario browser has not started')
    await page?.close()
    page = await newEnglishPage(browser)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.locator('[role="treeitem"]').first().click()
    await page.locator(`[data-row-key="session:${id}"]`).click()
    return page
  }

  /** The read_image row, revealed from its folded Turn but not opened. */
  async function collapsedImageRow(current: Page): Promise<Locator> {
    const card = current.locator('[data-tool="read_image"]').first()
    await card.waitFor({ state: 'attached' })
    await expandOwningTurnProcess(current, card)
    expect(await card.locator('[data-disclosure-row]').getAttribute('aria-expanded')).toBe('false')
    return card
  }

  async function imageCard(current: Page): Promise<Locator> {
    const card = await collapsedImageRow(current)
    const row = card.locator('[data-disclosure-row]')
    if (await row.getAttribute('aria-expanded') === 'false') await row.click()
    return card
  }

  function interruptedTurn(turn: number, text: string): string {
    return [
      { type: 'turn/start', data: { turn } },
      { type: 'step/start', data: { turn, step: 1 } },
      {
        type: 'user/message', surfaceOp: 'append',
        data: createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }),
      },
      { type: 'step/end', data: { turn, step: 1 } },
      { type: 'turn/end', data: { turn, reason: { kind: 'interrupted' } } },
    ].map(event => JSON.stringify(event)).join('\n')
  }

  beforeAll(async () => {
    scaffold = await launchWebScaffold({
      replayFixture: join(snapshotDir, 'session.v4.jsonl'), compareReplaySession: true, paceMs: 10,
    })
    await writeFile(join(scaffold.workspaceCwd, 'red.png'), Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64',
    ))
    handle = await scaffold.ctx.agents.create({
      sessionId: brandString<SessionId>('minimal-image-smoke'),
      meta: { cwd: scaffold.workspaceCwd, agentPreset: 'minimal' },
      agentOptions: { provider: 'deepseek-official', model: 'deepseek-v4-flash-vision-exp' },
      setup: agentCtx => scaffold.ctx.agentPresets.mount(agentCtx, 'minimal').then(() => undefined),
    })
    handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } }))
    await handle.agent.whenIdle()
    if (MODE !== 'record') browser = await chromium.launch()
  })

  afterAll(async () => {
    const failures: unknown[] = []
    await page?.close().catch((error: unknown) => failures.push(error))
    await browser?.close().catch((error: unknown) => failures.push(error))
    await handle?.dispose().catch((error: unknown) => failures.push(error))
    await scaffold?.close().catch((error: unknown) => failures.push(error))
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, 'minimal image teardown failed')
  })

  it('logs a durable image with the minimal tool roster', async () => {
    const session = handle.agent.session
    expect(session.requestHeader()?.tools?.map(tool => tool.name)).toEqual(['bash', 'read_image'])
    const result = session.snapshotEvents().find(event => event.type === 'tool/result')
    expect(result?.data.message.isError).toBe(false)
    expect(result?.data.meta).toEqual({ path: join(scaffold.workspaceCwd, 'red.png') })
    const image = session.deriveMessages().flatMap(message => message.content).find(block => block.type === 'image')
    if (image?.type !== 'image') throw new Error('minimal read_image produced no durable image')
    expect(image.attachment).toMatchObject({ mediaType: 'image/png', width: 1, height: 1, bytes: 69 })
    expect((await scaffold.ctx.attachments.readImage(image.attachment)).data.byteLength).toBe(69)
  })

  it.skipIf(MODE === 'record')('previews the image beside the collapsed group title and row, reading its bytes only once shown', async () => {
    onTestFailed(() => { if (page !== undefined) void saveFailureShot(page, 'web-collapsed-read-image') })
    if (browser === undefined) throw new Error('image scenario browser has not started')
    await page?.close()
    page = await newEnglishPage(browser)
    let reads = 0
    page.on('request', (request) => { if (new URL(request.url()).pathname === '/api/session/attachment') reads += 1 })
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.locator('[role="treeitem"]').first().click()
    await page.locator(`[data-row-key="session:${handle.agent.session.id}"]`).click()
    await page.getByText('MINIMAL_IMAGE_OK', { exact: true }).waitFor()
    // The finished Turn folds the group and its row, which stay mounted.
    const card = page.locator('[data-tool="read_image"]').first()
    await card.waitFor({ state: 'attached' })
    expect(await card.isVisible()).toBe(false)
    await page.evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => { requestAnimationFrame(resolve) }) }))
    expect(reads).toBe(0)

    const group = page.locator('[data-chat-group-key]').filter({ has: card })
    const thumbnail = (within: Locator) => within.getByRole('button', { name: 'red.png, click to view original', exact: true })
    const loaded = (image: Locator) => expect.poll(() => image.locator('img')
      .evaluate(img => img instanceof HTMLImageElement && img.naturalWidth)).toBe(1)
    await page.locator('[data-turn-process]').first().click()
    const title = group.locator('[data-process-activity]')
    await title.waitFor()
    expect(await title.getAttribute('aria-expanded')).toBe('false')
    await loaded(thumbnail(group))
    expect(reads).toBe(1)
    expect((await title.locator('xpath=..').boundingBox())?.height).toBe((await title.boundingBox())?.height)

    // Opening the group moves the thumbnail from its title to the row, without another read.
    await title.click()
    const collapsed = await collapsedImageRow(page)
    await expect.poll(() => thumbnail(group).count()).toBe(1)
    await loaded(thumbnail(collapsed))
    expect(reads).toBe(1)
    const row = collapsed.locator('[data-disclosure-row]')
    expect((await collapsed.boundingBox())?.height).toBe((await row.boundingBox())?.height)

    // Pointing at the thumbnail magnifies the image; activating it opens the original and leaves the row closed.
    await thumbnail(collapsed).hover()
    expect(await thumbnail(collapsed).evaluate(element => getComputedStyle(element).cursor)).toBe('zoom-in')
    const caption = page.getByText('red.png', { exact: true }).and(page.locator('body > span *'))
    await caption.waitFor()
    // The card stays clear of the rows that follow.
    const [captionBox, thumbnailBox] = [await caption.boundingBox(), await thumbnail(collapsed).boundingBox()]
    expect(captionBox!.y + captionBox!.height).toBeLessThan(thumbnailBox!.y)
    await thumbnail(collapsed).click()
    const lightbox = page.getByRole('dialog')
    await lightbox.waitFor()
    await caption.waitFor({ state: 'detached' })
    // Closing the original returns focus to the thumbnail without magnifying it again.
    await page.mouse.move(2, 2)
    await page.keyboard.press('Escape')
    await lightbox.waitFor({ state: 'detached' })
    await expect.poll(() => thumbnail(collapsed).evaluate(element => element === document.activeElement)).toBe(true)
    expect(await caption.count()).toBe(0)
    expect(await row.getAttribute('aria-expanded')).toBe('false')
  })

  it.skipIf(MODE === 'record')('renders the existing image tool card and preview', async () => {
    onTestFailed(() => { if (page !== undefined) void saveFailureShot(page, 'web-minimal-read-image') })
    page = await openSession(handle.agent.session.id)
    const tripwire = watchConsole(page)
    await page.getByText('MINIMAL_IMAGE_OK', { exact: true }).waitFor()
    const card = await imageCard(page)
    const preview = card.locator('img').first()
    await preview.waitFor()
    await expect.poll(() => preview.evaluate(img => img instanceof HTMLImageElement && img.naturalWidth)).toBe(1)
    await compareOrRefreshGolden(join(snapshotDir, 'ui.expected.md'),
      await captureStableAria(page, '[class*="centerCol"]', scaffold.workspaceCwd), MODE)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })

  it.skipIf(MODE === 'record')('reads image bytes and preserves the supplied reference with another Session as the gateway scope', async () => {
    const image = handle.agent.session.deriveMessages().flatMap(message => message.content).find(block => block.type === 'image')
    if (image?.type !== 'image') throw new Error('minimal read_image produced no durable image')
    const unrelated = await scaffold.ctx.agents.create({ sessionId: brandString<SessionId>('minimal-image-unrelated') })
    try {
      expect(unrelated.agent.session.deriveMessages().flatMap(message => message.content).some(block => block.type === 'image')).toBe(false)
      const read = async (attachment: unknown, rpcId: string) => {
        const response = await scaffold.hostFetch('/api/session/attachment', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            type: 'client-request', rpcId, method: 'session/attachment',
            payload: { args: { request: { sessionId: unrelated.agent.session.id, attachment } } },
          }),
        })
        expect(response.ok).toBe(true)
        return await response.json() as { result: { ok: boolean; value?: SessionAttachmentValue; error?: { code: string } } }
      }
      const reference = { ...image.attachment, name: 'caller-preview.png' }
      const body = await read(reference, 'minimal-image-unrelated')
      const stored = await scaffold.ctx.attachments.readImage(image.attachment)
      expect(body.result).toEqual({
        ok: true,
        value: { attachment: reference, data: Buffer.from(stored.data).toString('base64') },
      })
      const mismatches = [
        { mediaType: 'image/jpeg' }, { bytes: reference.bytes + 1 },
        { width: reference.width + 1 }, { height: reference.height + 1 },
      ]
      for (const [index, mismatch] of mismatches.entries()) {
        const rejected = await read({ ...reference, ...mismatch }, `minimal-image-mismatch-${index}`)
        expect(rejected.result).toMatchObject({
          ok: false, error: { code: 'session/attachment-invalid', details: { reason: 'ATTACHMENT_CORRUPT' } },
        })
        expect(rejected.result.value).toBeUndefined()
      }
      const invalidFields = [
        { mediaType: 'image/svg+xml' }, { bytes: String(reference.bytes) },
        { width: String(reference.width) }, { height: String(reference.height) },
      ]
      for (const [index, invalid] of invalidFields.entries()) {
        const rejected = await read({ ...reference, ...invalid }, `minimal-image-schema-${index}`)
        expect(rejected.result).toMatchObject({ ok: false, error: { code: 'gateway/input-invalid' } })
        expect(rejected.result.value).toBeUndefined()
      }
    } finally {
      await unrelated.dispose()
    }
  })

  it.skipIf(MODE === 'record')('loads persisted images after opening, paging older history, and forking', async () => {
    onTestFailed(() => { if (page !== undefined) void saveFailureShot(page, 'web-historical-read-image') })
    const { headerLine, events } = parseSeedFixture(rawSessionLog(handle.agent.session))
    const recorded = renderSeedFixture(headerLine, events)
    // User-only interrupted turns move the recorded image beyond the 50-message initial page without inventing model output.
    const laterTurns = Array.from({ length: 52 }, (_, index) =>
      interruptedTurn(index + 2, `Later image-history message ${index + 2}`))
    const historicalId = brandString<SessionId>('minimal-image-cold')
    await seedSession(scaffold, `${recorded}${laterTurns[0]}\n`, historicalId, 'minimal')
    expect(scaffold.ctx.agents.get(historicalId)).toBeUndefined()
    page = await openSession(historicalId)
    let card = await imageCard(page)
    await expect.poll(() => card.locator('img').first().evaluate(img => img instanceof HTMLImageElement && img.naturalWidth)).toBe(1)

    const pagedId = await seedSession(scaffold, `${recorded}${laterTurns.join('\n')}\n`, 'minimal-image-paged', 'minimal')
    expect(scaffold.ctx.agents.get(pagedId)).toBeUndefined()
    page = await openSession(pagedId)
    await page.getByText('Later image-history message 53', { exact: true }).waitFor()
    expect(await page.locator('[data-tool="read_image"]').count()).toBe(0)
    await loadEarlierChatPage(page)
    card = await imageCard(page)
    await expect.poll(() => card.locator('img').first().evaluate(img => img instanceof HTMLImageElement && img.naturalWidth)).toBe(1)

    const response = await scaffold.hostFetch('/api/session/fork', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'client-request', rpcId: 'minimal-image-fork', method: 'session/fork',
        payload: { args: { request: { sessionId: historicalId } } },
      }),
    })
    expect(response.ok).toBe(true)
    const body = await response.json() as { result: { ok: boolean; value?: { sessionId: string } } }
    expect(body.result.ok).toBe(true)
    if (body.result.value === undefined) throw new Error('image fork did not return a Session ID')
    page = await openSession(brandString<SessionId>(body.result.value.sessionId))
    card = await imageCard(page)
    await expect.poll(() => card.locator('img').first().evaluate(img => img instanceof HTMLImageElement && img.naturalWidth)).toBe(1)
  })

  it.skipIf(MODE === 'record')('ends loading with a retryable failure when the persisted image is missing', async () => {
    onTestFailed(() => { if (page !== undefined) void saveFailureShot(page, 'web-missing-read-image') })
    const image = handle.agent.session.deriveMessages().flatMap(message => message.content).find(block => block.type === 'image')
    if (image?.type !== 'image') throw new Error('minimal read_image produced no durable image')
    // The blue pixel owns a different storage object from the recorded red pixel.
    const missingImage = await scaffold.ctx.attachments.saveImage({
      data: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC', 'base64'),
      mediaType: 'image/png', name: 'red.png',
    })
    expect(missingImage.attachmentId).not.toBe(image.attachment.attachmentId)
    const { headerLine, events } = parseSeedFixture(rawSessionLog(handle.agent.session))
    const missingEvents = events.map(event => event.type === 'tool/result'
      ? {
        ...event,
        data: {
          ...event.data,
          message: {
            ...event.data.message,
            content: event.data.message.content.map(block => block.type === 'image'
              ? { ...block, attachment: missingImage }
              : block),
          },
        },
      }
      : event)
    const missingId = await seedSession(scaffold,
      `${renderSeedFixture(headerLine, missingEvents)}${interruptedTurn(2, 'Check the missing image')}\n`,
      'minimal-image-missing', 'minimal')
    const stored = await scaffold.ctx.attachments.readImage(missingImage)
    const path = scaffold.ctx.attachments.imageHostPath(missingImage)
    if (path === undefined) throw new Error('local attachment store did not return the stored image path')
    await unlink(path)
    try {
      page = await openSession(missingId)
      const collapsed = await collapsedImageRow(page)
      await collapsed.getByRole('button', { name: 'Image failed to load; click to retry', exact: true }).waitFor()
      const card = await imageCard(page)
      await card.getByRole('button', { name: 'Image failed to load; click to retry', exact: true }).waitFor()
      expect(await card.getByText('Loading image…', { exact: true }).count()).toBe(0)
      expect(await card.locator('[aria-busy="true"]').count()).toBe(0)
      expect(await card.locator('img').count()).toBe(0)
      await compareOrRefreshGolden(join(snapshotDir, 'missing-image.expected.md'),
        await captureStableAria(page, '[data-tool="read_image"]', scaffold.workspaceCwd), MODE)
    } finally {
      await scaffold.ctx.attachments.saveImage({ data: stored.data, mediaType: stored.ref.mediaType })
    }
  })

  it('keeps its snapshot inventory closed', async () => {
    await assertFixtureInventory(snapshotDir, [
      'session.v4.jsonl', 'ui.expected.md', 'missing-image.expected.md',
    ])
  })
})
