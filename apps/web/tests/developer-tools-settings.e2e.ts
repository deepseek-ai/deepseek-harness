/** The Coding Tools preference and legacy mode are independent. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { connectFreshWorkspace, openSettings, newEnglishPage } from './support.ts'

it('keeps Agent Mode, Chat mode and custom modes available with Coding Tools off and persists Legacy separately', async () => {
  const scaffold = await launchWebScaffold({
    agentPresets: { default: 'standard', definitions: [{ id: 'custom', name: 'Custom mode', plugins: [] }] },
  })
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  const tripwire = watchConsole(page)
  const livePresets = async () => (await scaffold.ctx.sessionController.list({}, new AbortController().signal))
    .items.map(item => item.projections?.values.agentPreset)
  await page.goto(scaffold.authenticatedUrl)
  await openSettings(page, 'en')
  const toggle = page.getByRole('switch', { name: 'Show coding view' })
  expect(await toggle.getAttribute('aria-checked')).toBe('true')
  expect(await readFile(join(scaffold.harnessHome, 'profiles', 'scaffold', 'cordis.patch.yml'), 'utf8')).not.toMatch(/id: ui-settings(?:\r?\n|$)/)
  await toggle.click()
  await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('false')
  expect(await readFile(join(scaffold.harnessHome, 'profiles', 'scaffold', 'cordis.patch.yml'), 'utf8')).toContain('enabled: false')
  await page.reload()
  await openSettings(page, 'en')
  await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('false')

  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  const modes = settings.getByRole('button', { name: 'Session modes', exact: true })
  await modes.click()
  const advanced = settings.getByRole('button', { name: 'Advanced settings', exact: true })
  const panel = page.getByRole('dialog', { name: 'Advanced settings', exact: true })
  const legacy = panel.getByRole('switch', { name: 'Enable legacy mode (formerly Standard mode)', exact: true })
  const visiblePresets = () => settings.locator('[data-agent-preset-id]').evaluateAll(cards => cards.map(card => card.getAttribute('data-agent-preset-id')))
  const current = () => scaffold.ctx.agentPresets.defaultId
  await expect.poll(visiblePresets).toEqual(['ptc', 'chat', 'custom'])
  expect(await panel.count()).toBe(0)
  await advanced.click()
  expect(await legacy.getAttribute('aria-checked')).toBe('false')
  expect(current()).toBe('ptc')
  await legacy.click()
  await expect.poll(visiblePresets).toEqual(['ptc', 'chat', 'standard', 'custom'])
  expect(current()).toBe('ptc')
  await legacy.click()
  await expect.poll(visiblePresets).toEqual(['ptc', 'chat', 'custom'])
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'detached' })
  await settings.getByRole('button', { name: 'Set as new task default: Custom mode', exact: true }).click()
  await expect.poll(current).toBe('custom')
  await advanced.click()
  await legacy.click()
  await expect.poll(visiblePresets).toEqual(['ptc', 'chat', 'standard', 'custom'])
  expect(current()).toBe('custom')
  await advanced.click()
  await settings.getByRole('button', { name: 'Set as new task default: Legacy mode', exact: true }).click()
  await expect.poll(current).toBe('standard')
  await page.reload()
  await openSettings(page, 'en')
  await modes.click()
  await settings.getByRole('button', { name: 'New task default: Legacy mode' }).waitFor()
  await advanced.click()
  expect(await legacy.getAttribute('aria-checked')).toBe('true')
  await legacy.click()
  await expect.poll(visiblePresets).toEqual(['ptc', 'chat', 'custom'])
  await settings.getByRole('button', { name: 'New task default: Agent Mode' }).waitFor()
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'detached' })
  await settings.getByRole('button', { name: 'Close', exact: true }).last().click()
  await connectFreshWorkspace(page, scaffold.workspaceCwd)
  await expect.poll(livePresets).toEqual(['ptc'])
  const menu = page.getByRole('menu')
  for (const enabled of [false, true, false]) {
    await scaffold.ctx.settings.update('ui-settings', { enabled })
    await page.getByRole('button', { name: 'Agent Mode', exact: true }).click()
    await expect.poll(() => menu.getByRole('menuitem').count()).toBe(3)
    for (const name of [/^Agent Mode/, /^Chat mode/, /^Custom mode/]) {
      expect(await menu.getByRole('menuitem', { name }).count()).toBe(1)
    }
    await page.keyboard.press('Escape')
    expect(current()).toBe('ptc')
    await expect.poll(livePresets).toEqual(['ptc'])
  }
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})
