// Web e2e scenario: agent-preset selection. Every lane mounts the plugin's
// own shipped presets; this is the lane that puts them in front of a browser.
//
// Three surfaces, one host rule: a session's composition is fixed when a turn
// starts under its recorded preset. Before that, the new-session chip stages
// the choice beside the workspace picker. After it, the session header names
// what the session runs and offers no control at all, because the host
// answers `agent-preset/locked` to anything else. A session that already has
// turns and records no preset still has the choice, in its composer.
//
// Zero model calls, except the first-prompt scenario and its one scripted reply: no replay fixture mounts
// elsewhere, so a stray stream fails loud.
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Locator, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import {
  SESSION_FORMAT_VERSION, type SessionId as sessionId, type SessionEvent, type SessionHeader, type SessionId,
} from '@deepseek-ai/dsh-session'
import { SUBAGENT_DESCRIPTOR_VERSION } from '@deepseek-ai/dsh-subagent'
import { createSystemMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ReplayOverrideDoc } from '@deepseek-ai/dsh-llm-replay'
import {
  captureStableAria, compareOrRefreshGolden, launchWebScaffold, seedSession, watchConsole,
  webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { openSettings,
  COMPOSER_PRESET_NOTICE_DISMISSED_KEY, connectFreshWorkspace, newEnglishPage, saveFailureShot, writeComposerDraft,
} from './support.ts'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { brandString } from '@deepseek-ai/dsh-brand'

const SNAPSHOT_DIR = fileURLToPath(new URL('./expected/agent-preset-selection', import.meta.url))
const HERO_EXPECTED = join(SNAPSHOT_DIR, 'hero.expected.md')
const MENU_EXPECTED = join(SNAPSHOT_DIR, 'menu.expected.md')
const HEADER_EXPECTED = join(SNAPSHOT_DIR, 'header.expected.md')
const MODE = webSnapshotMode()
const SEED_ID = 'agent-preset-selection-web-e2e'
const SEED_TIME = 1784974100000
const SEEDED_CHILD_ID = brandString<sessionId>('agent-preset-selection-child')
const SEEDED_CHILD_CREATED_AT = 1784974100100
/** A project skill only a preset that mounts `skill-filesystem` can discover. */
const SKILL_NAME = 'preset-catalog-demo'
/** The preset whose rows resolve and then refuse to start. */
const REFUSING_ID = 'zz-refusing'

/** Write the fixture module whose declaration fails during eager activation.
 * @param root Temporary directory holding the fixture module.
 */
async function seedRefusingPreset(root: string): Promise<void> {
  const directory = join(root, REFUSING_ID)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'refuses.mjs'),
    'export const name = \'refuses\'\nexport function apply() { throw new Error(\'this row refuses to start\') }\n')

}

/**
 * Seed one project skill under the connected workspace.
 *
 * Local skill discovery is a PRESET row, so this file is visible through
 * `ptc` and invisible through `chat` — which makes the '/' menu's
 * skill group a statement about the session's composition.
 * @param workspaceCwd - the scaffold's temp project parent.
 */
async function seedWorkspaceSkill(workspaceCwd: string): Promise<void> {
  const directory = join(workspaceCwd, 'workspace', '.agents', 'skills', SKILL_NAME)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'SKILL.md'), [
    '---',
    `name: ${SKILL_NAME}`,
    'description: Prove the slash catalog follows the session composition',
    '---',
    '',
    'Body.',
    '',
  ].join('\n'))
}

/**
 * A settled one-turn session with no model content: this lane asserts chrome
 * around a conversation, not a conversation, and a recorded turn would tie
 * the golden to a provider's wording for no gain. Its empty system head
 * belongs to the first step, before the user message.
 * @param subagent - whether the turn catalogs the seeded child, which only the lane that also seeds it can show.
 * @returns a tokenized session log ending on a closed turn.
 */
function seedLog(subagent = true): string {
  const at = (index: number, event: Record<string, unknown>): string =>
    JSON.stringify({ ...event, seq: index, time: SEED_TIME + index })
  return [
    JSON.stringify({
      type: 'session', version: SESSION_FORMAT_VERSION, id: '{{sessionId}}',
      createdAt: SEED_TIME, cwd: '{{cwd}}/workspace', isSeeded: false, delegationDepth: 0,
    }),
    at(0, { type: 'turn/start', data: { turn: 1, trigger: { kind: 'message', source: { kind: 'user', rpcId: 'seed' } } } }),
    at(1, { type: 'step/start', data: { turn: 1, step: 1 } }),
    at(2, {
      type: 'system/message',
      data: { turn: 1, step: 1, message: createSystemMessage('') },
      surfaceOp: 'append',
    }),
    at(3, {
      type: 'user/message',
      data: {
        id: '00000000-0000-4000-9000-000000000001',
        role: 'user',
        content: [{ type: 'text', text: 'Seeded turn.' }],
        source: { kind: 'user', rpcId: 'seed' },
      },
      surfaceOp: 'append',
    }),
    at(4, { type: 'session/title', data: { title: 'Seeded turn', messageSeqs: [3], source: { kind: 'fallback' } } }),
    at(5, {
      type: 'request/header',
      data: { header: { config: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } }, reason: 'initial' },
    }),
    at(6, { type: 'step/end', data: { turn: 1, step: 1 } }),
    ...subagent
      ? [at(7, {
        type: 'subagent/catalog',
        data: {
          version: 0,
          childId: SEEDED_CHILD_ID,
          childCreatedAt: SEEDED_CHILD_CREATED_AT,
          mode: 'one-shot',
          label: 'header order probe',
        },
      })]
      : [],
    at(subagent ? 8 : 7, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }),
  ].join('\n')
}

/**
 * Persist one child so the assembled header snapshot exercises both action
 * contributors whose relative order is the product contract under test.
 * @param scaffold - the booted Web scaffold.
 * @param parentId - the seeded session whose header the browser opens.
 */
async function seedSubagent(scaffold: WebScaffold, parentId: SessionId): Promise<void> {
  const header: SessionHeader = {
    version: SESSION_FORMAT_VERSION,
    id: SEEDED_CHILD_ID,
    isSeeded: false,
    createdAt: SEEDED_CHILD_CREATED_AT,
    cwd: scaffold.workspaceCwd,
    parentSession: parentId,
    origin: 'subagent',
    delegationDepth: 1,
    agentPreset: 'minimal',
  }
  const handle = await scaffold.ctx.sessionPersistence.create(header)
  await handle.append([
    {
      type: 'turn/start',
      seq: 0,
      time: SEEDED_CHILD_CREATED_AT,
      data: { turn: 1, trigger: { kind: 'message', source: { kind: 'user' } } },
    },
    {
      type: 'user/message',
      seq: 1,
      time: SEEDED_CHILD_CREATED_AT + 1,
      data: createUserMessage({
        content: [{ type: 'text', text: 'Check the session-header action order.' }],
        source: { kind: 'user' },
      }),
      surfaceOp: 'append',
    },
    {
      type: 'subagent/descriptor',
      seq: 2,
      time: SEEDED_CHILD_CREATED_AT + 2,
      data: {
        version: SUBAGENT_DESCRIPTOR_VERSION,
        mode: 'one-shot', provider: 'spawn', label: 'header order probe',
      },
    },
    {
      type: 'turn/end',
      seq: 3,
      time: SEEDED_CHILD_CREATED_AT + 3,
      data: { turn: 1, reason: { kind: 'completed' } },
    },
  ] as SessionEvent[])
  await handle.close()
}

/**
 * The preset the host reports for the blank session the workspace connect
 * produced. Addressed by id rather than by scanning the serialized list: the
 * seeded session records `minimal` too, so a substring match over the whole
 * list answers before the switch has landed.
 * @param scaffold - authenticated Web Host scaffold.
 * @param targetId - exact Session to inspect after several Sessions have been created.
 * @returns the live session's preset, or undefined before it is listed.
 */
async function livePreset(scaffold: WebScaffold, targetId?: SessionId): Promise<string | undefined> {
  const response = await scaffold.hostFetch('/api/session/list', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'client-request', rpcId: 'agent-preset-live', method: 'session/list',
      payload: { args: { _request: {} } },
    }),
  })
  const body = await response.json() as {
    result: {
      value?: {
        items: {
          sessionId: string
          projections?: { values: { agentPreset?: string | null } }
        }[]
      }
    }
  }
  const preset = body.result.value?.items.find(item => targetId === undefined ? item.sessionId !== SEED_ID : item.sessionId === targetId)
    ?.projections?.values.agentPreset
  return typeof preset === 'string' ? preset : undefined
}

/** Every option label the trigger menu currently lists. */
async function menuOptions(page: Page): Promise<string[]> {
  const menu = page.getByRole('listbox', { name: 'Trigger suggestions' })
  await menu.waitFor({ timeout: 10_000 })
  return await menu.getByRole('option').allTextContents()
}

/** The mode switches live in a portal outside the Settings dialog. */
async function openAdvancedSettings(page: Page) {
  await page.getByRole('button', { name: 'Advanced settings', exact: true }).click()
  const panel = page.getByRole('dialog', { name: 'Advanced settings', exact: true })
  const chat = panel.getByRole('switch', { name: 'Enable Chat mode', exact: true })
  await chat.waitFor()
  const close = async (): Promise<void> => {
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'detached' })
  }
  return { panel, chat, close }
}

describe('web e2e: agent-preset selection', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>
  let fixtureRoot: string

  beforeAll(async () => {
    // The failed declaration remains in the registry, outside the selectable options.
    fixtureRoot = await realpath(await mkdtemp(join(tmpdir(), 'dsh-web-e2e-refusing-')))
    await seedRefusingPreset(fixtureRoot)
    scaffold = await launchWebScaffold({
      agentPresets: { default: 'ptc', definitions: [{ id: REFUSING_ID, name: 'Refusing mode', description: 'Refuses to start.', plugins: [{ name: pathToFileURL(join(fixtureRoot, REFUSING_ID, 'refuses.mjs')).href }] }] },
    })
    await scaffold.ctx.settings.update('ui-agent-preset', { chatEnabled: true })
    // A resumed session runs what it was created with; seeding one that
    // records `minimal` is what makes the header label a claim about the
    // session rather than an echo of the current default.
    const seededId = await seedSession(scaffold, seedLog(), SEED_ID, 'minimal')
    await seedSubagent(scaffold, seededId)
    await seedWorkspaceSkill(scaffold.workspaceCwd)
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
    await rm(fixtureRoot, { recursive: true, force: true })
  })

  it('keeps a staged Chat choice when Coding Tools turns off', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-agent-preset-hero'))
    expect(await livePreset(scaffold)).toBeUndefined()
    await page.getByRole('button', { name: 'Agent Mode', exact: true }).click()
    await page.getByRole('menuitem', { name: /^Chat mode/ }).click()
    await page.getByRole('button', { name: 'Chat mode', exact: true }).waitFor()
    await openSettings(page, 'en')
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    const codingTools = dialog.getByRole('switch', { name: 'Show coding view' })
    await codingTools.click()
    await expect.poll(() => codingTools.getAttribute('aria-checked')).toBe('false')
    await dialog.getByRole('button', { name: 'Close' }).last().click()
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
    await expect.poll(() => livePreset(scaffold)).toBe('chat')
    await page.getByRole('button', { name: 'Chat mode', exact: true }).click()
    await page.getByRole('menuitem', { name: /^Agent Mode/ }).click()
    await expect.poll(() => livePreset(scaffold)).toBe('ptc')

    await openSettings(page, 'en')
    await codingTools.click()
    await expect.poll(() => codingTools.getAttribute('aria-checked')).toBe('true')
    await dialog.getByRole('button', { name: 'Session modes' }).click()
    await dialog.getByRole('button', { name: 'New task default: Agent Mode' }).waitFor({ timeout: 10_000 })
    const advanced = dialog.getByRole('button', { name: 'Advanced settings', exact: true })
    expect(await advanced.getAttribute('aria-expanded')).toBe('false')
    await dialog.getByRole('button', { name: 'Set as new task default: Chat mode' }).waitFor({ timeout: 10_000 })
    await dialog.getByRole('button', { name: 'Close' }).last().click()

    const snapshot = await captureStableAria(page, '[class*="heroWorkspaceRow"]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(HERO_EXPECTED, snapshot, MODE)
    expect(snapshot).toContain('Agent Mode')
  })

  it('names every preset and what it is for', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-agent-preset-menu'))
    await page.getByRole('button', { name: 'Agent Mode' }).click()
    const menu = page.getByRole('menu')
    await menu.waitFor({ timeout: 10_000 })

    const snapshot = await captureStableAria(page, '[role="menu"]', scaffold.workspaceCwd)

    await compareOrRefreshGolden(MENU_EXPECTED, snapshot, MODE)
    expect(snapshot).toContain('Chat mode')
    expect(snapshot).toContain('Agent Mode Write code, draft documents, and analyze data.')
    expect(snapshot).toContain('With Computer Use enabled, the agent can work in apps you authorize.')
    expect(snapshot).not.toMatch(/Legacy mode|Minimal mode|Creator mode/)
    await page.keyboard.press('Escape')
  })

  it('applies the staged pick to the blank session, and the host honors it', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-agent-preset-stage'))
    await page.getByRole('button', { name: 'Agent Mode' }).click()
    await page.getByRole('menuitem', { name: /Chat mode/ }).click()

    // The chip stages; the blank session the workspace connect produced is
    // what the stage lands on. The host's own answer is what comes back.
    await expect.poll(() => livePreset(scaffold), { timeout: 15_000 }).toBe('chat')
    const roster = await scaffold.ctx.agentPresets.remoteExportList()
    expect(roster.presets.find(preset => preset.isDefault)?.id).toBe('ptc')
  })

  it('omits eagerly failed presets from selection and retains their diagnostics', async () => {
    await page.getByRole('button', { name: 'Chat mode' }).click()
    await page.getByRole('menu').waitFor()
    expect(await page.getByRole('menuitem', { name: /Refusing mode/ }).count()).toBe(0)
    await page.keyboard.press('Escape')
    expect((await scaffold.ctx.agentPresets.resolve(REFUSING_ID)).broken).toContain('this row refuses to start')
  })

  it('re-reads the slash catalog through the composition the switch installed', async () => {
    // Continues 'applies the staged pick': the chip has already applied `chat` to
    // the blank session, and this one reads the menu that switch left behind.
    onTestFailed(() => saveFailureShot(page, 'web-e2e-agent-preset-slash-catalog'))
    const composer = page.locator('[data-composer-input][contenteditable="true"]').last()

    // `chat` mounts compaction, but neither plan mode nor local
    // skill discovery, so the catalog the composer warmed under the
    // deployment default must not survive the switch.
    await writeComposerDraft(page, composer, '/')
    await expect.poll(() => menuOptions(page), { timeout: 15_000 })
      .not.toEqual(expect.arrayContaining([expect.stringContaining(SKILL_NAME)]))
    // Rows read as `Title Description`; the title is the capitalized command name.
    const inChatMode = (await menuOptions(page)).map(option => option.toLowerCase())
    expect(inChatMode.some(option => option.startsWith('compact'))).toBe(true)
    expect(inChatMode.some(option => option.startsWith('plan'))).toBe(false)
    // Preset-scoped commands follow the switch; the client's own model command
    // remains outside every preset.
    expect(inChatMode.some(option => option.startsWith('goal'))).toBe(false)
    expect(inChatMode.some(option => option.startsWith('model'))).toBe(true)
    await writeComposerDraft(page, composer, '')

    // Switching back up reaches the host at all — the chip compares the pick
    // against its list row, so a row that never reprojected the first switch
    // answers "already ptc" and sends nothing — and restores the catalog
    // instead of leaving the session reading the narrower composition.
    await page.getByRole('button', { name: 'Chat mode' }).click()
    await page.getByRole('menuitem', { name: /^Agent Mode/ }).first().click()
    await expect.poll(() => livePreset(scaffold), { timeout: 15_000 }).toBe('ptc')

    await writeComposerDraft(page, composer, '/')
    await expect.poll(() => menuOptions(page), { timeout: 15_000 })
      .toEqual(expect.arrayContaining([expect.stringContaining(SKILL_NAME)]))
    const inAgentMode = (await menuOptions(page)).map(option => option.toLowerCase())
    expect(inAgentMode.some(option => option.startsWith('compact'))).toBe(true)
    expect(inAgentMode.some(option => option.startsWith('goal'))).toBe(true)
    expect(inAgentMode.some(option => option.startsWith('plan'))).toBe(true)
    await writeComposerDraft(page, composer, '')
  }, 90_000)

  it('preserves a Chat default across coding view changes and blank reuse', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-agent-preset-disabled'))
    await expect.poll(() => livePreset(scaffold), { timeout: 15_000 }).toBe('ptc')

    await openSettings(page, 'en')
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    await dialog.getByRole('button', { name: 'Session modes' }).click()
    await dialog.getByRole('button', { name: 'Set as new task default: Chat mode' }).click()
    await dialog.getByRole('button', { name: 'New task default: Chat mode' }).waitFor({ timeout: 10_000 })
    await expect.poll(() => livePreset(scaffold), { timeout: 15_000 }).toBe('chat')
    const advanced = await openAdvancedSettings(page)
    await advanced.panel.getByText('Choose another default mode before turning off Chat.', { exact: true }).waitFor()
    expect(await advanced.chat.getAttribute('aria-checked')).toBe('true')
    expect(await advanced.chat.isDisabled()).toBe(true)
    await advanced.close()
    await dialog.getByRole('button', { name: 'General', exact: true }).click()
    const developerTools = dialog.getByRole('switch', { name: 'Show coding view' })
    await developerTools.click()
    await expect.poll(() => developerTools.getAttribute('aria-checked')).toBe('false')
    await dialog.getByRole('button', { name: 'Close' }).last().click()

    await expect.poll(() => livePreset(scaffold), { timeout: 15_000 }).toBe('chat')
    await page.getByRole('button', { name: 'Chat mode', exact: true }).click()
    await page.getByRole('menu').waitFor()
    expect(await page.getByRole('menuitem').count()).toBe(2)
    expect(await page.getByRole('menuitem', { name: /^Agent Mode/ }).count()).toBe(1)
    expect(await page.getByRole('menuitem', { name: /^Chat mode/ }).count()).toBe(1)
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await scaffold.ctx.agentPresets.remoteExportList()).presets.find(preset => preset.isDefault)?.id).toBe('chat')

    // The current Session is still the Workspace's only blank, so New Session names it for
    // reuse and the Host runs it under the saved Chat default.
    const currentSessionId = await page.evaluate(() =>
      (JSON.parse(localStorage.getItem('dsh.sessions.current') ?? '{}') as { sessionId?: string }).sessionId)
    expect(currentSessionId).toBeDefined()
    const creation = page.waitForResponse('**/api/session/create')
    await page.getByRole('button', { name: 'New session', exact: true }).last().click()
    const created = await creation
    expect(created.request().postDataJSON()).toHaveProperty('payload.args.request.sessionId', currentSessionId)
    expect(created.request().postDataJSON()).not.toHaveProperty('payload.args.request.agentPreset')
    const createdBody = await created.json() as { result: { value: { sessionId: SessionId; agentPreset: string } } }
    expect(createdBody).toMatchObject({ result: { ok: true, value: { sessionId: currentSessionId, agentPreset: 'chat' } } })
    const newSessionId = createdBody.result.value.sessionId
    const newConversation = page.locator(`[data-conversation-session="${newSessionId}"]`)
    await newConversation.waitFor()
    await page.reload()
    await newConversation.waitFor()
    await page.getByRole('button', { name: 'Chat mode', exact: true }).waitFor()

    await openSettings(page, 'en')
    const reopened = page.getByRole('dialog', { name: 'Settings' })
    await reopened.getByRole('button', { name: 'General', exact: true }).click()
    const reopenedDeveloperTools = reopened.getByRole('switch', { name: 'Show coding view' })
    await expect.poll(() => reopenedDeveloperTools.getAttribute('aria-checked')).toBe('false')
    await reopenedDeveloperTools.click()
    await expect.poll(() => reopenedDeveloperTools.getAttribute('aria-checked')).toBe('true')
    await reopened.getByRole('button', { name: 'Session modes' }).click()
    await reopened.getByRole('button', { name: 'New task default: Chat mode' }).waitFor({ timeout: 10_000 })
    await reopened.getByRole('button', { name: 'Set as new task default: Agent Mode' }).waitFor({ timeout: 10_000 })
    await reopened.getByRole('button', { name: 'Close' }).last().click()
    await expect.poll(() => livePreset(scaffold, newSessionId), { timeout: 15_000 }).toBe('chat')
    await page.getByRole('button', { name: 'Chat mode' }).waitFor({ timeout: 10_000 })
  })

  it('labels a resumed session with the preset it was created under', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-agent-preset-header'))
    // The seeded session's cwd is the scaffold root rather than the connected
    // workspace, so it lists under Ungrouped; the group collapses by default.
    await page.getByRole('treeitem', { name: /^Ungrouped/ }).click()
    await page.locator('[role="treeitem"]').last().click()
    await page.getByText('Seeded turn.').waitFor({ timeout: 15_000 })

    const snapshot = await captureStableAria(page, '[class*="titleRow"]', scaffold.workspaceCwd)

    await compareOrRefreshGolden(HEADER_EXPECTED, snapshot, MODE)
    expect(snapshot).toContain('Minimal mode')
    // The Session's subagents live in the Session panel, whose toggle follows the preset label.
    expect(snapshot).not.toContain('button "1 subagent"')
    expect(snapshot.indexOf('Minimal mode')).toBeLessThan(snapshot.indexOf('button "Session panel"'))
    expect(snapshot.indexOf('button "Session panel"')).toBeLessThan(snapshot.indexOf('button "More actions"'))
    // Static chrome, not a control: the header can only report a composition
    // the host would refuse to change.
    expect(snapshot).not.toContain('button "Minimal mode"')
  })

  it('keeps the preset glyph in a phone-width header, where a press names the preset', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-agent-preset-header-phone'))
    // Continues 'labels a resumed session': the seeded session is open.
    const viewport = page.viewportSize()!
    const name = page.locator('[class*="titleRow"]').getByText('Minimal mode', { exact: true })
    const label = name.locator('xpath=..')
    await page.setViewportSize({ width: 390, height: 844 })
    try {
      // The name is clipped rather than removed, and the glyph keeps a box to press.
      await expect.poll(async () => (await name.boundingBox())?.width).toBe(1)
      expect(await label.boundingBox()).toMatchObject({ width: 28, height: 28 })

      await label.click()
      const tooltip = page.getByRole('tooltip')
      await tooltip.waitFor({ timeout: 10_000 })
      expect(await tooltip.textContent()).toMatch(/^Minimal mode\n.+/)
      await page.keyboard.press('Escape')
      await tooltip.waitFor({ state: 'detached', timeout: 10_000 })
    } finally {
      await page.setViewportSize(viewport)
    }
  })

  it('drove every surface without a page error or a stream warning', () => {
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })
})

const COMPOSER_NOTICE_TITLE = 'You can switch modes before starting the conversation'

it('offers Chat after opening a stored Chat session and remembers when the user turns it off', async () => {
  const scaffold = await launchWebScaffold({ agentPresets: { default: 'ptc' } })
  onTestFinished(() => scaffold.close())
  const first = await seedSession(scaffold, seedLog(false), 'historical-chat', 'chat')
  const second = await seedSession(scaffold, seedLog(false).replaceAll('Seeded turn', 'Other seeded turn'), 'other-chat', 'chat')
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  onTestFailed(() => saveFailureShot(page, 'web-e2e-agent-preset-stored-chat'))
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await page.getByRole('treeitem', { name: /^Ungrouped/ }).click({ timeout: 30_000 })
  const preferences = () => scaffold.ctx.settings.describe().find(row => row.ns === 'ui-agent-preset')?.value
  expect(preferences()).not.toHaveProperty('chatEnabled')
  await page.locator(`[data-row-key="session:${first}"]`).click()
  await page.getByText('Seeded turn.', { exact: true }).waitFor({ timeout: 15_000 })
  const label = page.locator('[class*="titleRow"]').getByText('Chat mode', { exact: true })
  await label.waitFor()
  await expect.poll(preferences).toMatchObject({ chatEnabled: true })
  await openSettings(page, 'en')
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('button', { name: 'Session modes' }).click()
  const card = dialog.getByRole('button', { name: 'Set as new task default: Chat mode' })
  await card.waitFor({ timeout: 15_000 })
  expect(scaffold.ctx.agentPresets.defaultId).toBe('ptc')
  const advanced = await openAdvancedSettings(page)
  await advanced.chat.click()
  await expect.poll(() => advanced.chat.getAttribute('aria-checked')).toBe('false')
  await advanced.close()
  await card.waitFor({ state: 'detached' })
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click()
  await page.locator(`[data-row-key="session:${second}"]`).click()
  await page.getByText('Other seeded turn.', { exact: true }).waitFor({ timeout: 15_000 })
  await label.waitFor()
  expect(preferences()).toMatchObject({ chatEnabled: false })
}, 120_000)

it('shows the composer preset notice in each Session that can still choose, until it is closed once', async () => {
  const scaffold = await launchWebScaffold({ agentPresets: { default: 'ptc' } })
  let browser: Browser | undefined
  try {
    await scaffold.ctx.settings.update('ui-agent-preset', { chatEnabled: true })
    await seedSession(scaffold, seedLog(false), 'agent-preset-notice-first-web-e2e')
    await seedSession(scaffold, seedLog(false).replaceAll('Seeded turn', 'Other seeded turn'), 'agent-preset-notice-other-web-e2e')
    browser = await chromium.launch()
    const page = await newEnglishPage(browser, undefined, { composerPresetNotice: 'pending' })
    const tripwire = watchConsole(page)
    onTestFailed(() => saveFailureShot(page, 'web-e2e-agent-preset-composer-notice'))
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.getByRole('treeitem', { name: /^Ungrouped/ }).click({ timeout: 30_000 })
    // Seeded rows carry no title until their Session opens, so the two rows are told apart by position and message.
    const rows = page.locator('[role="treeitem"]')
    const chip = page.getByRole('button', { name: 'Session mode: Agent Mode', exact: true })
    const notice = page.getByRole('note', { name: COMPOSER_NOTICE_TITLE })
    const editor = page.locator('[data-composer-input][contenteditable="true"]').first()
    const stored = () => page.evaluate(key => localStorage.getItem(key), COMPOSER_PRESET_NOTICE_DISMISSED_KEY)
    const open = async (row: Locator, text: string): Promise<void> => {
      await row.click()
      await page.getByText(text, { exact: true }).waitFor({ timeout: 15_000 })
      await chip.waitFor({ timeout: 15_000 })
    }

    await rows.last().click()
    await chip.waitFor({ timeout: 15_000 })
    const first = await page.getByText('Other seeded turn.', { exact: true }).count() > 0 ? 'Other seeded turn.' : 'Seeded turn.'
    const other = first === 'Seeded turn.' ? 'Other seeded turn.' : 'Seeded turn.'
    await notice.waitFor({ timeout: 15_000 })

    // The notice covers part of the editor, so typing there hides it in this Session without dismissing it.
    await editor.fill('A draft under the notice')
    await notice.waitFor({ state: 'detached', timeout: 15_000 })
    await open(rows.nth(-2), other)
    await notice.waitFor({ timeout: 15_000 })
    await open(rows.last(), first)
    expect(await notice.count()).toBe(0)

    // A click on the notice lands where the editor is, and goes to it.
    await open(rows.nth(-2), other)
    await notice.click()
    await notice.waitFor({ state: 'detached', timeout: 15_000 })
    expect(await editor.evaluate(element => element === document.activeElement)).toBe(true)
    expect(await stored()).toBeNull()

    // Neither was a dismissal: a reload shows the notice again, and its close button ends it for every Session.
    await page.reload({ waitUntil: 'load' })
    await chip.waitFor({ timeout: 30_000 })
    await notice.waitFor({ timeout: 15_000 })
    await notice.getByRole('button', { name: 'Close', exact: true }).click()
    await notice.waitFor({ state: 'detached', timeout: 15_000 })
    expect(await stored()).toBe('true')
    await page.reload({ waitUntil: 'load' })
    // The chip renders with or without its notice, so the chip alone shows the notice stayed away.
    await chip.waitFor({ timeout: 30_000 })
    expect(await notice.count()).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  } finally {
    try {
      await browser?.close()
    } finally {
      await scaffold.close()
    }
  }
}, 120_000)

it('offers a started Session that records no preset its choice in the composer until a turn starts under one', async () => {
  const scaffold = await launchWebScaffold({ agentPresets: { default: 'ptc' } })
  let browser: Browser | undefined
  try {
    // SDK and headless can record a model request without a preset.
    const sessionId = await seedSession(scaffold, seedLog(false), 'agent-preset-unrecorded-web-e2e')
    browser = await chromium.launch()
    const page = await newEnglishPage(browser, undefined, { composerPresetNotice: 'pending' })
    const tripwire = watchConsole(page)
    onTestFailed(() => saveFailureShot(page, 'web-e2e-agent-preset-composer'))
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.getByRole('treeitem', { name: /^Ungrouped/ }).click({ timeout: 30_000 })
    await page.locator('[role="treeitem"]').last().click()
    await page.getByText('Seeded turn.').waitFor({ timeout: 15_000 })

    const chip = (name: string) => page.getByRole('button', { name: `Session mode: ${name}`, exact: true })
    const titleRow = page.locator('[class*="titleRow"]')
    expect(scaffold.ctx.settings.describe().find(row => row.ns === 'ui-agent-preset')?.value).not.toHaveProperty('chatEnabled')
    expect(await chip('Agent Mode').count()).toBe(0)
    await scaffold.ctx.sessionController.create({ cwd: scaffold.workspaceCwd, agentPreset: 'chat' })
    await chip('Agent Mode').waitFor({ timeout: 15_000 })
    // Nothing else says the preset can still change, so a notice above the chip says it.
    const notice = page.getByRole('note', { name: COMPOSER_NOTICE_TITLE })
    await notice.waitFor({ timeout: 15_000 })
    const agent = scaffold.ctx.agents.get(sessionId)
    if (agent === undefined) throw new Error('Opening the seeded Session did not resume its Agent')
    const presets = scaffold.ctx.agentPresets
    // Opening composes the default without recording it, so the header has nothing to name yet.
    expect(presets.presetForSession(agent.session)).toBeNull()
    expect(presets.composedPreset(agent.ctx)).toBe('ptc')
    expect(await titleRow.getByText('Agent Mode', { exact: true }).count()).toBe(0)

    await chip('Agent Mode').click()
    // The menu opens where the notice was.
    await page.getByRole('menu').waitFor({ timeout: 15_000 })
    expect(await notice.count()).toBe(0)
    await page.getByRole('menuitem', { name: /^Chat mode/ }).click()
    await chip('Chat mode').waitFor({ timeout: 15_000 })
    // A pick from the chip dismisses the notice for good.
    expect(await notice.count()).toBe(0)
    expect(await page.evaluate(key => localStorage.getItem(key), COMPOSER_PRESET_NOTICE_DISMISSED_KEY)).toBe('true')
    expect(presets.presetForSession(agent.session)).toBe('chat')
    expect(presets.composedPreset(agent.ctx)).toBe('chat')
    // The pick can still change, and the composer stays the one place that names it.
    expect(await titleRow.getByText('Chat mode', { exact: true }).count()).toBe(0)
    await chip('Chat mode').click()
    await page.getByRole('menuitem', { name: /^Agent Mode/ }).click()
    await chip('Agent Mode').waitFor({ timeout: 15_000 })
    expect(agent.session.snapshotEvents().filter(event => event.type === 'agent-preset/selected').map(event => event.data.agentPreset))
      .toEqual(['chat', 'ptc'])

    // Close a fixture turn under the recorded preset without requesting a model.
    agent.session.append('turn/start', { turn: 2 })
    agent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Continued without a model call.' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    await scaffold.ctx.sessions.flush(agent.session)
    await page.getByText('Continued without a model call.', { exact: true }).waitFor({ timeout: 15_000 })

    await titleRow.getByText('Agent Mode', { exact: true }).waitFor({ timeout: 15_000 })
    expect(await page.getByRole('button', { name: /^Session mode: / }).count()).toBe(0)
    await expect(presets.select(agent, 'chat')).rejects.toMatchObject({ code: 'agent-preset/locked' })
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  } finally {
    try {
      await browser?.close()
    } finally {
      await scaffold.close()
    }
  }
}, 120_000)

it.skipIf(MODE === 'record')('shows the picker after enabling Chat and keeps it out of the composer during the first prompt', async () => {
  const replayDir = await mkdtemp(join(tmpdir(), 'dsh-web-e2e-preset-first-prompt-'))
  const replayOverride = join(replayDir, 'replay.override.json')
  const doc: ReplayOverrideDoc = [{
    kind: 'chunks',
    chunks: [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: 'Scripted reply.' },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'Scripted reply.' } },
      { type: 'usage', usage: { inputTokens: 16, outputTokens: 4 } },
      { type: 'finish', reason: { kind: 'stop' } },
    ],
  }]
  await writeFile(replayOverride, JSON.stringify(doc))
  const scaffold = await launchWebScaffold({
    agentPresets: { default: 'ptc' }, replayFixture: join(replayDir, 'override-only.jsonl'), replayOverride,
  })
  let browser: Browser | undefined
  try {
    browser = await chromium.launch()
    const page = await newEnglishPage(browser, undefined, { composerPresetNotice: 'pending' })
    const tripwire = watchConsole(page)
    onTestFailed(() => saveFailureShot(page, 'web-e2e-agent-preset-first-prompt'))
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await connectFreshWorkspace(page, scaffold.workspaceCwd, 'agent-preset-first-prompt')
    const hero = page.locator('[data-slot="conversation.hero.agentPreset"]')
    await openSettings(page, 'en')
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('button', { name: 'Session modes' }).click()
    const advanced = await openAdvancedSettings(page)
    expect(await hero.locator('button').count()).toBe(0)
    await advanced.chat.click()
    await expect.poll(() => advanced.chat.getAttribute('aria-checked')).toBe('true')
    await advanced.close()
    await settings.getByRole('button', { name: 'Set as new task default: Chat mode' }).waitFor()
    await settings.getByRole('button', { name: 'Close', exact: true }).last().click()
    await hero.getByRole('button', { name: 'Agent Mode', exact: true }).click()
    await page.getByRole('menuitem', { name: /^Chat mode/ }).waitFor()
    await page.keyboard.press('Escape')
    expect(scaffold.ctx.agentPresets.defaultId).toBe('ptc')
    const composer = page.locator('[data-composer-input][contenteditable="true"]').last()

    // A new Session records its preset and can change it until its first turn starts, and the page stops
    // treating the Session as blank once the prompt is accepted. The chip must stay out in between, so every
    // element added under the composer card is checked, however briefly it is attached.
    await page.evaluate(() => {
      const seen: string[] = []
      const selector = 'button[aria-label^="Session mode: "], [role="note"]'
      new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (!(node instanceof Element) || node.closest('[data-composer-card]') === null) continue
            const found = node.matches(selector) ? [node] : [...node.querySelectorAll(selector)]
            for (const element of found) seen.push(element.getAttribute('aria-label') ?? element.getAttribute('role') ?? '')
          }
        }
      }).observe(document.body, { subtree: true, childList: true })
      Object.assign(window, { composerPresetElementsAdded: seen })
    })
    const settled = scaffold.whenTurnSettled(30_000)
    await composer.fill('First prompt of a new Session')
    await composer.press('Enter')
    await page.getByText('Scripted reply.', { exact: true }).waitFor({ timeout: 15_000 })
    await settled

    const added = await page.evaluate(() => (window as Window & { composerPresetElementsAdded?: string[] }).composerPresetElementsAdded)
    expect(added).toEqual([])
    // The preset is fixed from that turn on, and only the header names it.
    await page.locator('[class*="titleRow"]').getByText('Agent Mode', { exact: true }).waitFor({ timeout: 15_000 })
    expect(await page.getByRole('button', { name: /^Session mode: / }).count()).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  } finally {
    try {
      await browser?.close()
    } finally {
      try {
        await scaffold.close()
      } finally {
        await rm(replayDir, { recursive: true, force: true })
      }
    }
  }
}, 120_000)

it.each([false, true])('starts Agent Mode from Plugins with Coding Tools=%s without changing drafts or defaults', async (developerTools) => {
  const scaffold = await launchWebScaffold({ developerTools, agentPresets: { default: 'chat' } })
  let browser: Browser | undefined
  try {
    browser = await chromium.launch()
    const page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-creator'))
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
    const chat = scaffold.ctx.agents.list()[0]
    if (chat === undefined) throw new Error('Connecting the workspace did not create a Session')
    expect(scaffold.ctx.agentPresets.composedPreset(chat.ctx)).toBe('chat')
    await page.getByRole('button', { name: 'Chat mode', exact: true }).waitFor()
    const composerOf = (sessionId: SessionId) =>
      page.locator(`[data-conversation-session="${sessionId}"] [data-composer-input][contenteditable="true"]`)
    const draft = 'Keep this unsent plugin idea.'
    await writeComposerDraft(page, composerOf(chat.id), draft)

    await page.getByRole('navigation', { name: 'Global panels' }).getByRole('button', { name: 'Plugins', exact: true }).click()
    await page.getByRole('button', { name: 'Choose how to add a plugin', exact: true }).click()
    // The existing draft uses Chat mode, so the Host opens a separate Session in Agent Mode.
    const [creation] = await Promise.all([
      page.waitForResponse('**/api/session/create'),
      page.getByRole('menuitem', { name: /^Let the agent create a plugin/ }).click(),
    ])
    expect(creation.request().postDataJSON()).toHaveProperty('payload.args.request.agentPreset', 'ptc')
    expect(creation.request().postDataJSON()).not.toHaveProperty('payload.args.request.sessionId')
    const creationBody = await creation.json() as { result: { ok: boolean; value: { sessionId: SessionId; agentPreset: string } } }
    expect(creationBody).toMatchObject({ result: { ok: true, value: { agentPreset: 'ptc' } } })
    const creator = scaffold.ctx.agents.get(creationBody.result.value.sessionId)
    if (creator === undefined) throw new Error('The Agent Mode entry did not publish its Session')
    expect(creator.id).not.toBe(chat.id)
    const picker = page.getByTitle('Choose a mode for your new task', { exact: true }).filter({ hasText: 'Agent Mode' })
    await picker.waitFor()
    const creatorComposer = composerOf(creator.id)
    await creatorComposer.waitFor()
    expect((await creatorComposer.innerText()).trim()).toBe('Help me create a DSH plugin.')
    expect(await picker.getAttribute('aria-haspopup')).toBe('menu')
    expect(await page.getByRole('dialog', { name: 'Add plugin', exact: true }).count()).toBe(0)
    expect(creator.session.header.agentPreset).toBe('ptc')
    expect(creator.session.readonlyView().getState('agentPreset')?.value).toBe('ptc')
    expect(scaffold.ctx.agentPresets.composedPreset(creator.ctx)).toBe('ptc')
    const assembly = await scaffold.ctx.systemPrompt.assemble({
      scope: creator, toolStep: ToolStep.capture(scaffold.ctx.tools, creator),
    })
    expect(assembly.tools.map(tool => tool.name)).toEqual(['run_code'])
    const sdk = assembly.sections.find(section => section.name === 'tools:sdk')?.text
    expect(sdk).toContain('tools.cordis_inspect:')
    expect(sdk).toContain('tools.plugin_manager:')
    // The Session starts in Agent Mode. Selecting it again after the list updates records no switch.
    expect(creator.session.snapshotEvents().filter(event => event.type === 'agent-preset/selected')).toEqual([])
    expect(creator.session.snapshotEvents().some(event => event.type === 'user/message' || event.type === 'turn/start')).toBe(false)
    // The draft's blank keeps its preset and starts no turn.
    expect(chat.session.readonlyView().getState('agentPreset')?.value).toBe('chat')
    expect(scaffold.ctx.agentPresets.composedPreset(chat.ctx)).toBe('chat')
    expect(chat.session.snapshotEvents().some(event => event.type === 'agent-preset/selected'
      || event.type === 'user/message' || event.type === 'turn/start')).toBe(false)
    expect(scaffold.ctx.settings.describe().find(row => row.ns === 'ui-settings')?.value).toMatchObject({ enabled: developerTools })
    expect(scaffold.ctx.agentPresets.defaultId).toBe('chat')

    // Close a fixture turn in Agent Mode without requesting a model.
    creator.session.append('turn/start', { turn: 1 })
    creator.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Agent Mode fixture completed without a model call.' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    creator.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await scaffold.ctx.sessions.flush(creator.session)
    await page.getByText('Agent Mode fixture completed without a model call.', { exact: true }).waitFor()
    // New Session returns to the Chat blank and its unsent draft.
    const newSession = page.getByRole('button', { name: 'New session', exact: true }).filter({ hasText: 'New Session' })
    const [reopening] = await Promise.all([page.waitForResponse('**/api/session/create'), newSession.click()])
    expect(reopening.request().postDataJSON()).toHaveProperty('payload.args.request.sessionId', chat.id)
    expect(await reopening.json()).toMatchObject({ result: { ok: true, value: { sessionId: chat.id, agentPreset: 'chat' } } })
    await composerOf(chat.id).filter({ hasText: draft }).waitFor()
    expect(await composerOf(chat.id).innerText()).toBe(draft)
    const reopened = scaffold.ctx.agents.get(chat.id)
    if (reopened === undefined) throw new Error('New Session did not keep the Chat blank live')
    expect(reopened.session.header.agentPreset).toBe('chat')
    expect(reopened.session.readonlyView().getState('agentPreset')?.value).toBe('chat')
    expect(scaffold.ctx.agentPresets.composedPreset(reopened.ctx)).toBe('chat')
    expect(creator.session.readonlyView().getState('agentPreset')?.value).toBe('ptc')
    await page.getByRole('button', { name: 'Chat mode', exact: true }).waitFor()
    expect(scaffold.ctx.settings.describe().find(row => row.ns === 'ui-settings')?.value).toMatchObject({ enabled: developerTools })
    expect(scaffold.ctx.agentPresets.defaultId).toBe('chat')
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  } finally {
    await browser?.close()
    await scaffold.close()
  }
})

it('restores and forks a Creator session as Legacy without offering Legacy to new tasks', async () => {
  const scaffold = await launchWebScaffold({ agentPresets: { default: 'ptc' } })
  try {
    const { agentPresets, agents, sessionController } = scaffold.ctx
    const sessionId = await seedSession(scaffold, seedLog(false), 'historical-creator', 'cordis')
    const restored = await sessionController.resolveAgent(sessionId)
    if ('error' in restored) throw restored.error
    expect(restored.agent.session.header.agentPreset).toBe('cordis')
    expect(agentPresets.composedPreset(restored.agent.ctx)).toBe('standard')
    expect(agentPresets.remoteLabel(restored.agent)).toEqual({ id: 'standard' })
    const branch = await sessionController.fork({ sessionId })
    expect(agentPresets.composedPreset(agents.get(branch.sessionId)!.ctx)).toBe('standard')
    const reserved = await sessionController.create({
      sessionId: brandString<SessionId>('scheduled-creator'), cwd: scaffold.workspaceCwd, agentPreset: 'cordis',
    })
    expect(reserved.agentPreset).toBe('standard')
    for (const [requested, effective] of [['ptc', 'ptc'], ['minimal', 'minimal'], ['cordis', 'standard']] as const) {
      const reused = await sessionController.create({
        sessionId: reserved.sessionId, cwd: scaffold.workspaceCwd, agentPreset: requested,
      })
      expect(reused).toEqual({ sessionId: reserved.sessionId, agentPreset: effective })
      expect(agentPresets.composedPreset(agents.get(reused.sessionId)!.ctx)).toBe(effective)
    }
    expect((await agentPresets.remoteExportList()).presets.map(row => row.id)).toEqual(['ptc', 'chat'])
    expect(agentPresets.defaultId).toBe('ptc')
  } finally {
    await scaffold.close()
  }
})
