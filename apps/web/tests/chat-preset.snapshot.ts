import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import {
  assertFixtureInventory,
  captureStableAria,
  compareOrRefreshGolden,
  launchWebScaffold,
  watchConsole,
  webSnapshotMode,
  type WebScaffold,
} from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('../../../snapshots/web/chat-preset', import.meta.url))
const FIXTURE = join(SNAPSHOT_DIR, 'session.v4.jsonl')
const UI_EXPECTED = join(SNAPSHOT_DIR, 'ui.expected.md')
const MODE = webSnapshotMode()
const PROMPT = 'Reply exactly CHAT_PRESET_REQUEST_OK and stop.'

describe('chat agent preset', () => {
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
    const hostTool = defineContentToolFixture({
      name: 'host_probe', description: 'Host tool', parameters: {},
      execute: async () => [],
    })
    scaffold.ctx.tools.register(hostTool)
    agentHandle = await scaffold.ctx.agents.create({
      sessionId: brandString<SessionId>('chat-preset-smoke'),
      meta: { cwd: scaffold.workspaceCwd, agentPreset: 'chat' },
      agentOptions: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      setup: agentCtx => scaffold.ctx.agentPresets.mount(agentCtx, 'chat').then(() => undefined),
    })
    agentHandle.agent.ctx.tools.register({ ...hostTool, name: 'agent_probe', description: 'Agent tool' })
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
    if (failures.length > 1) throw new AggregateError(failures, 'chat preset smoke teardown failed')
  })

  it('sends only the two web tools even when the Host and the Agent register additional tools', () => {
    const session = agentHandle.agent.session
    const requestHeader = session.requestHeader()
    if (requestHeader === undefined) throw new Error('the chat agent issued no model request')
    const system = session.deriveMessages().find(candidate => candidate.role === 'system')
    const injected = session.snapshotEvents().flatMap(event => event.type === 'user/message' && event.data.source.kind !== 'user'
      ? [{ kind: event.data.source.kind, text: event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('') }]
      : [])

    expect(system?.content).toEqual([{ type: 'text', text: '该助手为DeepSeek，由深度求索公司创造。' }])
    expect(requestHeader.tools?.map(tool => tool.name)).toEqual(['web_fetch', 'web_search'])
    expect(injected.map(message => message.kind)).toEqual(['runtime-context', 'latest-reminder'])
    expect(injected[1]?.text).toMatch(/^<system-reminder>\n\d{4}-\d{2}-\d{2},[^,\n]+,,Web,[^,\n]+\n<\/system-reminder>$/u)
    expect(scaffold.ctx.agentPresets.serviceFor(agentHandle.agent, 'compaction')).toBeDefined()
    expect(scaffold.ctx.commands.find(agentHandle.agent, 'compact')).toBeDefined()
    expect(scaffold.ctx.commands.find(agentHandle.agent, 'goal')).toBeUndefined()
  })

  it.skipIf(MODE === 'record')('shows the completed reply in the Web conversation', async () => {
    onTestFailed(() => { if (page !== undefined) void saveFailureShot(page, 'web-chat-preset') })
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
    await page.getByText('CHAT_PRESET_REQUEST_OK', { exact: true }).waitFor({ timeout: 15_000 })

    const snapshot = await captureStableAria(page, '[class*="centerCol"]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(UI_EXPECTED, snapshot, MODE)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 60_000)

  it('keeps its snapshot inventory closed', async () => {
    await assertFixtureInventory(SNAPSHOT_DIR, [
      'session.v4.jsonl',
      'system-prompt.expected.md',
      'tool-schemas.expected.json',
      'ui.expected.md',
    ])
  })
})
