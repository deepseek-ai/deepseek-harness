/** Agent Mode offers DSH development without a dedicated Creator persona. */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { fixtureUserPrompts, launchWebScaffold } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage } from './support.ts'

const FIXTURE = fileURLToPath(new URL('../../../snapshots/web/creator-persona/session.v4.jsonl', import.meta.url))
const CUSTOMIZATION_INTENT = 'You help the user customize DeepSeek Harness itself.'

it('offers plugin development in Agent Mode without the Creator instruction', async () => {
  const scaffold = await launchWebScaffold({
    replayFixture: FIXTURE, compareReplaySession: true, paceMs: 10,
    actionCards: true, agentPresets: { default: 'ptc' },
  })
  try {
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
      await connectFreshWorkspace(page, scaffold.workspaceCwd)
      const prompts = fixtureUserPrompts(await readFile(FIXTURE, 'utf8'))
      expect(prompts).toHaveLength(1)
      const settled = scaffold.whenTurnSettled()
      const composer = page.locator('[data-composer-input][contenteditable="true"]').last()
      await composer.fill(prompts[0]!)
      await composer.press('Enter')
      const sessionId = await settled
      const agent = scaffold.ctx.agents.get(sessionId)
      if (agent === undefined) throw new Error('Agent Mode session is missing')
      expect(agent.session.header.agentPreset).toBe('ptc')
      const system = agent.session.deriveMessages().find(message => message.role === 'system')
      if (system === undefined) throw new Error('Agent Mode request has no system prompt')
      // Each section is its own text block; adapters join them with blank lines.
      const prompt = system.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n\n')
      expect(prompt).not.toContain(CUSTOMIZATION_INTENT)
      expect(prompt).toContain('tools.cordis_inspect:')
      expect(prompt).toContain('tools.plugin_manager:')
      const catalog = agent.session.snapshotEvents().flatMap(event =>
        event.type === 'user/message' && event.data.source.kind === 'skill-catalog'
          ? event.data.source.entries.map(entry => entry.name) : [])
      expect(catalog).toContain('dsh-doc')
      expect(catalog).toContain('official-plugins')
      expect(catalog).toContain('personalized-pages')
      expect(agent.session.snapshotEvents().filter(event => event.type === 'tool/call')).toEqual([])
      await page.getByText('READY', { exact: true }).waitFor()
    } finally {
      await browser.close()
    }
  } finally {
    await scaffold.close()
  }
})
