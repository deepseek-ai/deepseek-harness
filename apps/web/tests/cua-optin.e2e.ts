/** CUA activation preserves the configured session preset and PTC execution mode. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import { readProfileManifest } from '@deepseek-ai/dsh-app-boot'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-ptc-runtime'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import { expect, it } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { connectFreshWorkspaceZh, ZH_BROWSER_LOCALE } from './support.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { stepToolNames } from '@deepseek-ai/dsh-tool-testkit'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'

/** Tools an Agent's next step can call, directly or from programs. */
async function reachable(scaffold: WebScaffold, agent: Agent): Promise<string[]> {
  const toolStep = ToolStep.capture(scaffold.ctx.tools, agent)
  return stepToolNames(await scaffold.ctx.systemPrompt.assemble({ scope: agent, agent, toolStep }))
}

// This fixture exercises the macOS provider’s permission setup.
it.skipIf(process.platform !== 'darwin').each([
  { selectedDefault: 'ptc', codingTools: false },
  { selectedDefault: undefined, codingTools: true },
  { selectedDefault: 'chat', codingTools: true },
] as const)('preserves Coding Tools=$codingTools and default=$selectedDefault across CUA toggles', async ({ selectedDefault, codingTools }) => {
  const directory = await mkdtemp(join(tmpdir(), 'cua-optin-web-'))
  let ownedScaffold: WebScaffold | undefined
  let browser: Browser | undefined
  try {
    const patch = join(directory, 'native-fixture.yml')
    // Permission inspection fails against this non-helper executable; activation still permits dismissing setup.
    await writeFile(patch, JSON.stringify([{ id: 'cua-macos', config: { helperPath: process.execPath } }]))
    // Explicit runtime configuration overrides survive bundle activation.
    const defaults = join(directory, 'ptc-defaults')
    await mkdir(defaults)
    await writeFile(join(defaults, 'package.json'), JSON.stringify({ name: 'cua-ptc-defaults', version: '1.0.0', dsh: { bundle: { patch: 'cordis.patch.yml' } } }))
    await writeFile(join(defaults, 'cordis.patch.yml'), '- id: ptc-runtime\n  config:\n    timeoutMs: 90000\n')
    const harnessHome = join(directory, 'home')
    const scaffold = ownedScaffold = await launchWebScaffold({
      profile: { packages: [{ dir: defaults, enabled: true }] },
      harnessHome, extraOverlayPath: [
        fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)), patch,
      ] })
    const initialDefault = selectedDefault ?? 'standard'
    if (selectedDefault !== undefined) await scaffold.ctx.settings.update('agent-preset-registry', { selectedDefault })
    await scaffold.ctx.settings.update('ui-settings', { enabled: codingTools })
    const settingsPath = join(harnessHome, 'profiles/scaffold/cordis.patch.yml')
    browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await connectFreshWorkspaceZh(page, scaffold.workspaceCwd)
    if (selectedDefault === 'chat') {
      await expect.poll(() => scaffold.ctx.agentPresets.config.chatEnabled.get()).toBe(true)
    }
    await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click()
    const plugins = page.locator('[data-plugin-panel]')
    const card = plugins.locator('[data-mine-group="builtin"] [data-plugin-item="ui-cua"]')
    await card.waitFor()
    expect(await card.getByRole('switch').count()).toBe(0)
    let toggle = plugins.locator('[data-plugin-item-detail="ui-cua"]').getByRole('switch', { name: '启用自动电脑操作', exact: true })
    const originalAgent = scaffold.ctx.agents.list()[0]!
    const ptcAgent = (await scaffold.ctx.agents.create({
      sessionId: brandString<SessionId>('cua-existing-ptc'),
      setup: async (ctx) => { await scaffold.ctx.agentPresets.mount(ctx, 'ptc') },
    })).agent
    expect((await reachable(scaffold, ptcAgent)).includes('cua')).toBe(false)
    const runtimeFiber = () => [...scaffold.ctx.loader.entries()].find(entry => entry.options.id === 'ptc-runtime')?.fiber
    const originalRuntimeFiber = runtimeFiber()
    expect(originalRuntimeFiber).toBeDefined()
    const originalRuntime = scaffold.ctx.ptcRuntime
    expect(scaffold.ctx.agentPresets.defaultId).toBe(initialDefault)
    expect(originalRuntime.programFormat).toBe('scoped-repl')
    expect(scaffold.ctx.get('computerUse')).toBeUndefined()
    const profileManifest = () => readProfileManifest('scaffold', join(scaffold.harnessHome, 'profiles/scaffold'))
    const initialManifest = profileManifest()
    await card.getByRole('button', { name: '自动电脑操作', exact: true }).click()
    const itemDetail = plugins.locator('[data-plugin-item-detail="ui-cua"]')
    await itemDetail.waitFor()
    const detailToggle = itemDetail.getByRole('switch', { name: '启用自动电脑操作', exact: true })
    expect(await detailToggle.textContent()).toContain('启用插件')
    await card.hover()
    await toggle.click()
    await toggle.and(page.locator('[aria-checked="true"]')).waitFor()
    const setup = page.getByRole('dialog', { name: '配置自动电脑操作', exact: true })
    await setup.waitFor()
    expect(await setup.getByText('“自动电脑操作”已开启，但暂时无法检查系统权限。请前往插件详情页查看详情并重试。', { exact: true }).count()).toBe(1)
    await compareOrRefreshGolden(fileURLToPath(new URL('./expected/cua-permissions/setup.expected.md', import.meta.url)),
      await captureStableAria(page, '[role="dialog"]', scaffold.workspaceCwd), webSnapshotMode())
    expect(await setup.getByRole('group', { name: '新会话默认模式', exact: true }).count()).toBe(0)
    expect(scaffold.ctx.agentPresets.defaultId).toBe(initialDefault)
    expect(profileManifest()).toEqual(initialManifest)
    const hero = itemDetail.locator(':scope > div').first()
    expect(await hero.getByText('实验性', { exact: true }).count()).toBe(0)
    expect(await hero.textContent()).not.toContain('将智能体模式改为可持久化')
    expect(await hero.textContent()).not.toContain('请切换到智能体模式')
    expect(await hero.textContent()).toContain('允许智能体直接操作电脑上的应用程序。')
    expect(await hero.textContent()).not.toContain('helper')
    expect(await hero.textContent()).not.toContain('Swift')
    expect(scaffold.ctx.get('computerUse')).toBeDefined()
    expect(scaffold.ctx.agents.get(originalAgent.id) === originalAgent).toBe(true)
    expect(scaffold.ctx.agents.get(ptcAgent.id) === ptcAgent).toBe(true)
    expect(scaffold.ctx.agentPresets.composedPreset(originalAgent.ctx)).toBe(initialDefault)
    expect((await reachable(scaffold, originalAgent)).includes('cua')).toBe(initialDefault === 'ptc')
    expect((await reachable(scaffold, originalAgent)).includes('cua_run_code')).toBe(initialDefault === 'standard')
    expect((await reachable(scaffold, ptcAgent)).includes('cua_run_code')).toBe(false)
    expect((await reachable(scaffold, ptcAgent)).includes('cua')).toBe(true)
    expect((await scaffold.ctx.systemPrompt.assemble({ scope: ptcAgent })).tools.map(tool => tool.name)).toEqual(['run_code'])
    for (const preset of ['ptc', 'standard', 'ptc', initialDefault]) {
      await scaffold.ctx.agentPresets.select(originalAgent, preset)
      expect((await reachable(scaffold, originalAgent)).includes('cua')).toBe(preset === 'ptc')
      expect((await reachable(scaffold, originalAgent)).includes('cua_run_code')).toBe(preset === 'standard')
    }
    const child = await scaffold.ctx.agents.create({
      sessionId: brandString<SessionId>('cua-child'),
      setup: (ctx) => { scaffold.ctx.agentPresets.composeFrom(ctx, ptcAgent.ctx) },
    })
    expect((await reachable(scaffold, child.agent)).includes('cua')).toBe(true)
    await child.dispose()
    expect(scaffold.ctx.tools.getAll(child.agent).some(tool => tool.name === 'cua')).toBe(false)
    expect(scaffold.ctx.agentPresets.defaultId).toBe(initialDefault)
    expect(runtimeFiber() === originalRuntimeFiber).toBe(true)
    expect(scaffold.ctx.ptcRuntime.programFormat).toBe('scoped-repl')
    expect(scaffold.ctx.ptcRuntime.resolve({ program: '1', bindings: [] }).timeoutMs).toBe(90_000)
    await setup.waitFor()
    expect(await setup.getByText('“自动电脑操作”已开启，但暂时无法检查系统权限。请前往插件详情页查看详情并重试。', { exact: true }).count()).toBe(1)
    await setup.getByRole('button', { name: '稍后', exact: true }).click()
    await setup.waitFor({ state: 'hidden' })
    const saved = await readFile(settingsPath, 'utf8')
    expect(parseEntryYaml(saved)).toContainEqual(expect.objectContaining({ id: 'ui-cua', config: expect.objectContaining({ enabled: true }) as object }))
    expect(scaffold.ctx.settings.describe().find(row => row.ns === 'ui-settings')?.value).toMatchObject({ enabled: codingTools })
    if (selectedDefault === undefined) {
      expect(parseEntryYaml(saved)).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: 'agent-preset-registry' })]))
    } else {
      expect(parseEntryYaml(saved)).toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: 'agent-preset-registry',
          config: { default: 'standard', legacyEnabled: true, selectedDefault, ...selectedDefault === 'chat' ? { chatEnabled: true } : {} },
        }),
      ]))
    }
    const freshDefault = (await scaffold.ctx.agents.create({
      sessionId: brandString<SessionId>('cua-new-default'),
      setup: async (ctx) => { await scaffold.ctx.agentPresets.mount(ctx) },
    })).agent
    expect(scaffold.ctx.agentPresets.composedPreset(freshDefault.ctx)).toBe(initialDefault)
    expect((await reachable(scaffold, freshDefault)).includes('cua')).toBe(initialDefault === 'ptc')
    expect((await reachable(scaffold, freshDefault)).includes('cua_run_code')).toBe(initialDefault === 'standard')
    const fresh = (await scaffold.ctx.agents.create({
      sessionId: brandString<SessionId>('cua-new-ptc'),
      setup: async (ctx) => { await scaffold.ctx.agentPresets.mount(ctx, 'ptc') },
    })).agent
    expect(scaffold.ctx.agentPresets.composedPreset(fresh.ctx)).toBe('ptc')
    expect((await reachable(scaffold, fresh)).includes('cua')).toBe(true)
    const detail = itemDetail.locator('[data-detail-document]')
    const preview = detail.getByRole('img', { name: '允许智能体直接操作电脑上的应用程序。' })
    await preview.waitFor()
    const stage = preview.locator('..')
    const radius = await stage.evaluate(element => (s => s.borderRadius.replace(/\d+(?:\.\d+)?px/g, v => `${Math.round(parseFloat(v) / Number(s.getPropertyValue('--dsw-corner-radius-scale') || 1) * 100) / 100}px`))(getComputedStyle(element)))
    expect(radius).toBe('14px')
    const guidance = plugins.locator('[data-cua-guidance]')
    await guidance.getByText(/请确保目标应用允许自动化操作，并注意操作风险/).waitFor()
    await guidance.getByText(/操作已授权的应用.*建议使用智能体模式.*设置 → 会话模式/).waitFor()
    expect(await guidance.textContent()).not.toContain('helperPath')
    expect(await detail.textContent()).not.toContain('PTC')
    toggle = detailToggle
    expect(await toggle.textContent()).toContain('停用插件')
    const panel = page.locator('[data-cua-settings]')
    await expect.poll(() => panel.getAttribute('aria-busy')).toBe('false')
    for (const title of ['新会话默认模式', 'PTC 执行方式']) {
      expect(await panel.getByText(title, { exact: true }).count()).toBe(0)
    }
    if (!codingTools) {
      for (const width of [1680, 1024, 390]) {
        await page.setViewportSize({ width, height: 1000 })
        const layout = await itemDetail.evaluate((element) => {
          const identity = element.querySelector('[class*="identity"]')!.getBoundingClientRect()
          const image = element.querySelector('[data-plugin-preview]')!.getBoundingClientRect()
          const settings = element.querySelector('[data-cua-settings]')!.getBoundingClientRect()
          return {
            top: image.top - identity.top, horizontal: image.left - identity.right,
            vertical: image.top - identity.bottom, aspect: image.width / image.height,
            below: settings.top - image.bottom, fullWidth: image.width - element.clientWidth,
          }
        })
        expect(layout.aspect).toBeCloseTo(16 / 9, 2)
        expect(layout.below).toBeGreaterThanOrEqual(31)
        if (width === 1680) {
          expect(layout.top).toBeCloseTo(0, 0)
          expect(layout.horizontal).toBeCloseTo(64, 0)
        } else {
          expect(layout.vertical).toBeCloseTo(24, 0)
          expect(layout.fullWidth).toBeCloseTo(0, 0)
        }
        for (const colorScheme of ['light', 'dark'] as const) {
          await page.emulateMedia({ colorScheme })
          await expect.poll(() => page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))).toBe(colorScheme === 'dark')
          await expect.poll(() => panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
          if (webSnapshotMode() === 'refresh') {
            const directory = fileURLToPath(new URL('../../../.playwright-mcp/cua-run-code-ui', import.meta.url))
            await mkdir(directory, { recursive: true })
            await panel.screenshot({ path: join(directory, `details-zh-${width}-${colorScheme}.png`), animations: 'disabled' })
          }
        }
      }
      await page.emulateMedia({ colorScheme: null })
      await page.setViewportSize({ width: 1680, height: 1000 })
    }
    await toggle.click()
    await toggle.and(page.locator('[aria-checked="false"]')).waitFor({ state: 'visible' })
    expect(scaffold.ctx.get('computerUse')).toBeUndefined()
    expect(runtimeFiber() === originalRuntimeFiber).toBe(true)
    expect(scaffold.ctx.agentPresets.defaultId).toBe(initialDefault)
    expect(scaffold.ctx.agents.get(ptcAgent.id) === ptcAgent).toBe(true)
    for (const agent of [originalAgent, freshDefault, ptcAgent, fresh]) {
      expect((await reachable(scaffold, agent)).includes('cua_run_code')).toBe(false)
    }
    for (const agent of [ptcAgent, fresh]) {
      expect((await reachable(scaffold, agent)).includes('cua')).toBe(false)
      expect((await scaffold.ctx.systemPrompt.assemble({ scope: agent })).tools.map(tool => tool.name)).toEqual(['run_code'])
    }
    expect(scaffold.ctx.settings.describe().find(row => row.ns === 'ui-cua')?.value).toMatchObject({ enabled: false })
    await toggle.click()
    await toggle.and(page.locator('[aria-checked="true"]')).waitFor({ state: 'visible' })
    await setup.waitFor()
    expect(await setup.getByText('“自动电脑操作”已开启，但暂时无法检查系统权限。请前往插件详情页查看详情并重试。', { exact: true }).count()).toBe(1)
    expect(scaffold.ctx.agentPresets.defaultId).toBe(initialDefault)
    await setup.getByRole('button', { name: '前往设置', exact: true }).click()
    await setup.waitFor({ state: 'hidden' })
    await page.getByRole('region', { name: '系统权限', exact: true }).getByRole('alert').waitFor()
    expect(await readFile(settingsPath, 'utf8')).toBe(saved)
    expect(scaffold.ctx.settings.describe().find(row => row.ns === 'ui-settings')?.value).toMatchObject({ enabled: codingTools })
    expect(scaffold.ctx.agentPresets.defaultId).toBe(initialDefault)
  } finally {
    try { await browser?.close() } finally {
      try { await ownedScaffold?.close() } finally { await rm(directory, { recursive: true, force: true }) }
    }
  }
})
