/** Built permission UI talks to the real provider; the isolated helper substitutes only macOS privilege observations. */
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { chromium, type Browser } from 'playwright'
import { expect, it, onTestFailed, onTestFinished, vi } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, webSnapshotMode, watchConsole, type WebScaffold } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, PLUGIN_TOGGLE_SETTLE_MS, saveFailureShot } from './support.ts'
import { installNativeFixture, startFixtureHost } from '../../../packages/experimental/cua-macos/tests/native-fixture.ts'

const bundle = fileURLToPath(new URL('../../../packages/experimental/cua-bundle', import.meta.url))
const expected = fileURLToPath(new URL('./expected/cua-permissions/missing.expected.md', import.meta.url))

// System-permission onboarding belongs to the macOS-only bundle; rendering and policy units remain portable.
it.skipIf(process.platform !== 'darwin')('keeps system requests pending until fresh observation and persists application revocation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-cua-permissions-web-'))
  const resources: { scaffold?: WebScaffold; browser?: Browser; closeFixture?: () => Promise<void> } = {}
  onTestFinished(async () => {
    try { await resources.browser?.close() } finally {
      try { await resources.scaffold?.close() } finally {
        try { await resources.closeFixture?.() } finally { await rm(root, { recursive: true, force: true }) }
      }
    }
  })
  const helper = await installNativeFixture(root)
  resources.closeFixture = await startFixtureHost(helper)
  const state = join(root, 'permissions.json'), audit = join(root, 'helper-events.jsonl')
  const launchApplication = { name: 'DSH Computer Use.app', path: '/Applications/DSH Computer Use.app',
    icon: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC' }
  await writeFile(state, JSON.stringify({ platform: 'darwin' as const, accessibility: false, screenRecording: false, launchApplication }))
  await writeFile(join(root, 'observe-helper'), '')
  const fixturePatch = join(root, 'native-fixture.yml')
  // Keep the external helper override above bundle order changes when CUA is re-enabled.
  await writeFile(fixturePatch, JSON.stringify([{ id: 'cua-macos', config: { helperPath: helper } }]))
  const scaffold = await launchWebScaffold({
    profile: { packages: [{ dir: bundle, enabled: true }] },
    extraOverlayPath: fixturePatch,
  })
  resources.scaffold = scaffold
  expect((await scaffold.ctx.pluginManager.listBundles()).find(bundle => bundle.name === '@deepseek-ai/dsh-cua-bundle'))
    .toMatchObject({ availability: 'installation', enabled: true, installed: true })
  const browser = await chromium.launch()
  resources.browser = browser
  const page = await newEnglishPage(browser), tripwire = watchConsole(page)
  onTestFailed(() => saveFailureShot(page, 'web-e2e-cua-permissions'))
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspace(page, scaffold.workspaceCwd)
  const agent = scaffold.ctx.agents.list()[0]!
  await scaffold.ctx.agentPresets.select(agent, 'ptc')
  scaffold.ctx.approval.setPolicy(agent, 'never')
  const requestApp = (callId: string) => scaffold.ctx.tools.execute({ agent, signal: new AbortController().signal,
    calls: [{ type: 'tool-call', id: brandString<ToolCallId>(callId), name: 'run_code',
      arguments: JSON.stringify({ code: 'await tools.cua({ method: "getApp", params: { selector: "Fixture" } })',
        description: 'Request application access' }) }] })
  // Application consent remains independent of the session's tool-approval policy.
  let grant = requestApp('cua-app-approval-deny-once')
  const approval = page.locator('[data-approval-key]')
  await Promise.race([approval.waitFor(), grant.then((result) => {
    throw new Error(`Application selection completed before consent: ${JSON.stringify(result)}`)
  })])
  expect(await approval.getByText('Fixture', { exact: true }).count()).toBe(1)
  expect(await approval.getByRole('textbox').count()).toBe(0)
  expect(await approval.locator('[data-approval-scroll]').evaluate(element => getComputedStyle(element).textAlign)).toBe('left')
  const rememberCheckbox = approval.getByRole('checkbox', { name: 'Remember my choice for this app', exact: true })
  const rejectButton = approval.getByRole('button', { name: 'Reject', exact: true })
  const allowButton = approval.getByRole('button', { name: 'Allow', exact: true })
  expect(await rememberCheckbox.isChecked()).toBe(false)
  expect(await allowButton.evaluate(button => getComputedStyle(button.parentElement!).flexWrap)).toBe('wrap')
  const [rememberBox, rejectBox, allowBox] = await Promise.all([
    rememberCheckbox.boundingBox(), rejectButton.boundingBox(), allowButton.boundingBox(),
  ])
  expect(rememberBox!.x + rememberBox!.width).toBeLessThan(rejectBox!.x)
  expect(rejectBox!.x + rejectBox!.width).toBeLessThan(allowBox!.x)
  await expect.poll(() => approval.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1)
  expect(await approval.getByText('/Applications/Fixture.app', { exact: true }).count()).toBe(0)
  await compareOrRefreshGolden(fileURLToPath(new URL('./expected/cua-permissions/application-approval.expected.md', import.meta.url)),
    await captureStableAria(page, '[data-approval-key]', scaffold.workspaceCwd), webSnapshotMode())
  const risks = approval.getByRole('button', { name: 'Risks', exact: true })
  const warning = page.getByRole('dialog', { name: 'Computer use risks' })
  await risks.hover()
  await warning.waitFor()
  expect(await warning.evaluate(element => element === document.activeElement)).toBe(false)
  await warning.hover()
  expect(await warning.count()).toBe(1)
  await approval.locator('p').hover()
  await warning.waitFor({ state: 'hidden' })
  await risks.hover()
  await warning.waitFor()
  await approval.getByRole('button', { name: 'Reject', exact: true }).focus()
  await warning.waitFor({ state: 'hidden' })
  await approval.locator('p').hover()
  await risks.hover()
  await warning.waitFor()
  await page.keyboard.press('ControlOrMeta+Slash')
  const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts', exact: true })
  await shortcuts.waitFor()
  await warning.waitFor({ state: 'hidden' })
  expect(await shortcuts.evaluate(element => element.contains(document.activeElement))).toBe(true)
  await page.keyboard.press('Escape')
  await shortcuts.waitFor({ state: 'hidden' })
  expect(await approval.count()).toBe(1)
  await approval.locator('p').hover()
  for (const selectText of [false, true]) {
    await risks.hover()
    await warning.waitFor()
    const paragraph = warning.locator('p').first()
    if (selectText) {
      await paragraph.dblclick({ position: { x: 8, y: 10 } })
      expect(await page.evaluate(() => window.getSelection()?.toString().trim().length ?? 0)).toBeGreaterThan(0)
    } else {
      await paragraph.click()
    }
    expect(await warning.evaluate(element => element === document.activeElement)).toBe(true)
    await approval.locator('p').hover()
    await warning.waitFor({ state: 'hidden' })
  }
  await page.keyboard.press('Tab')
  await risks.focus()
  await warning.waitFor()
  expect(await risks.evaluate(element => element === document.activeElement)).toBe(true)
  await compareOrRefreshGolden(fileURLToPath(new URL('./expected/cua-permissions/application-risks.expected.md', import.meta.url)),
    await captureStableAria(page, '[role="dialog"]', scaffold.workspaceCwd), webSnapshotMode())
  await page.keyboard.press('Escape')
  await warning.waitFor({ state: 'hidden' })
  expect(await approval.count()).toBe(1)
  for (const { width, height } of [{ width: 1000, height: 800 }, { width: 390, height: 800 }, { width: 390, height: 480 }]) {
    await page.setViewportSize({ width, height })
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await expect.poll(() => page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))).toBe(colorScheme === 'dark')
      await risks.dispatchEvent('pointerdown', { pointerType: 'touch' })
      await risks.click()
      await warning.waitFor()
      await expect.poll(async () => warning.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        return bounds.left >= 12 && bounds.top >= 12 && bounds.right <= innerWidth - 12 && bounds.bottom <= innerHeight - 12
      })).toBe(true)
      expect(await warning.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
      expect(await approval.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
      if (webSnapshotMode() === 'refresh') {
        const directory = fileURLToPath(new URL('../../../.artifacts', import.meta.url))
        await mkdir(directory, { recursive: true })
        await page.screenshot({ path: join(directory, `cua-popover-${width}-${height}-${colorScheme}.png`), animations: 'disabled' })
      }
      await page.mouse.click(4, height / 2)
      await warning.waitFor({ state: 'hidden' })
    }
  }
  await page.emulateMedia({ colorScheme: null })
  await page.setViewportSize({ width: 1680, height: 1000 })
  // Denying without checking "Remember my choice for this app" denies once only; the next request prompts again.
  await rejectButton.click()
  expect((await grant).results).toMatchObject([{ result: { isError: true } }])
  await approval.waitFor({ state: 'hidden' })
  expect((await scaffold.ctx.cuaAccess.applications()).blockedApps).toEqual([])
  // Checking "Remember my choice for this app" and rejecting adds the app to the deny list and denies future requests automatically.
  grant = requestApp('cua-app-approval-always-deny')
  await approval.waitFor()
  await rememberCheckbox.click()
  expect(await rememberCheckbox.isChecked()).toBe(true)
  await rejectButton.click()
  expect((await grant).results).toMatchObject([{ result: { isError: true } }])
  await approval.waitFor({ state: 'hidden' })
  const deniedApps = (await scaffold.ctx.cuaAccess.applications()).blockedApps
  expect(deniedApps).toHaveLength(1)
  expect((await requestApp('cua-app-approval-auto-denied')).results).toMatchObject([{ result: { isError: true } }])
  expect(await approval.count()).toBe(0)
  await scaffold.ctx.cuaAccess.retryApproval(deniedApps[0]!.id)
  expect((await scaffold.ctx.cuaAccess.applications()).blockedApps).toEqual([])
  // Checking "Remember my choice for this app" and allowing adds the app to the allow list.
  grant = requestApp('cua-app-approval-always-allow')
  await approval.waitFor()
  expect(await rememberCheckbox.isChecked()).toBe(false)
  await rememberCheckbox.click()
  await allowButton.click()
  expect((await grant).results).toMatchObject([{ result: { isError: false } }])
  await approval.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Plugins', exact: true }).click()
  const card = page.locator('[data-plugin-package="@deepseek-ai/dsh-cua-bundle"]')
  expect(await card.getByRole('button', { name: /Accessibility permission|Screen Recording permission/ }).count()).toBe(0)
  await page.setViewportSize({ width: 1680, height: 600 })
  const plugins = page.locator('[data-plugin-panel]')
  const openDetails = page.getByRole('button', { name: 'View Computer use', exact: true })
  await openDetails.scrollIntoViewIfNeeded()
  expect(await plugins.locator('[data-plugin-body]').evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  await openDetails.click()
  const panel = page.locator('[data-cua-settings]')
  const accessibility = panel.getByRole('group', { name: 'Accessibility', exact: true })
  await accessibility.getByRole('button', { name: 'Request permission', exact: true }).waitFor()
  expect(await panel.getByRole('region', { name: 'System permissions', exact: true }).getByRole('group').count()).toBe(2)
  expect(await panel.getByRole('region', { name: 'Saved application permissions', exact: true }).count()).toBe(1)
  await expect.poll(() => panel.locator('li img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1)
  expect(await panel.getByText('/fixture/app', { exact: true }).count()).toBe(0)
  expect(await accessibility.getByText('DSH Computer Use.app', { exact: true }).count()).toBe(1)
  expect(await accessibility.textContent()).toContain('Allow')
  expect(await accessibility.textContent()).toContain('to read interface content, click, and type.')
  expect(await panel.getByRole('group', { name: 'Screen Recording', exact: true }).getByText('DSH Computer Use.app', { exact: true }).count()).toBe(1)
  await expect.poll(() => accessibility.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1)
  await expect.poll(() => panel.getAttribute('aria-busy')).toBe('false')
  await compareOrRefreshGolden(expected, await captureStableAria(page, '[data-cua-settings]', scaffold.workspaceCwd), webSnapshotMode())
  const systemInput = panel.getByRole('switch', { name: 'Allow requests to use the system mouse and keyboard', exact: true })
  for (const allowed of [true, false]) {
    await systemInput.click()
    await expect.poll(() => systemInput.getAttribute('aria-checked')).toBe(String(allowed))
    expect(scaffold.ctx.cuaAccess.systemInputConfiguration()).toEqual({ blocked: !allowed, writable: true })
    await expect.poll(() => panel.getAttribute('aria-busy')).toBe('false')
    expect(await accessibility.getByRole('button', { name: 'Request permission', exact: true }).count()).toBe(1)
    expect(await panel.getByRole('button', { name: 'Retry', exact: true }).count()).toBe(0)
  }
  // The bundle loads Application cast and Computer use animations by default; their rows decide whether the page offers those preferences.
  const preferences = panel.getByRole('region', { name: 'Preferences', exact: true })
  const previewSwitch = preferences.getByRole('switch', { name: 'Show live previews', exact: true })
  const animationsSwitch = preferences.getByRole('switch', { name: 'Show operation animations', exact: true })
  expect(scaffold.ctx.cuaAccess.previewAvailable()).toBe(true)
  expect(scaffold.ctx.cuaAccess.animationsAvailable()).toBe(true)
  expect(await previewSwitch.getAttribute('aria-checked')).toBe('true')
  expect(await animationsSwitch.getAttribute('aria-checked')).toBe('true')
  for (const visible of [false, true]) {
    await previewSwitch.click()
    await expect.poll(() => previewSwitch.getAttribute('aria-checked')).toBe(String(visible))
    await expect.poll(() => scaffold.ctx.get('cuaPreviewPreference')?.blocked.get()).toBe(!visible)
    expect(scaffold.ctx.cuaAccess.systemInputConfiguration()).toEqual({ blocked: true, writable: true })
  }
  for (const visible of [false, true]) {
    await animationsSwitch.click()
    await expect.poll(() => animationsSwitch.getAttribute('aria-checked')).toBe(String(visible))
    await expect.poll(() => scaffold.ctx.get('cuaAnimationPreference')?.blocked.get()).toBe(!visible)
    expect(scaffold.ctx.cuaAccess.systemInputConfiguration()).toEqual({ blocked: true, writable: true })
  }
  const castRow = plugins.getByRole('switch', { name: 'Enable component Application cast', exact: true })
  expect(await castRow.getAttribute('aria-checked')).toBe('true')
  await castRow.click()
  await expect.poll(() => castRow.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('false')
  await expect.poll(() => previewSwitch.count(), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe(0)
  expect(scaffold.ctx.cuaAccess.previewAvailable()).toBe(false)
  await castRow.click()
  await expect.poll(() => castRow.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('true')
  await previewSwitch.waitFor()
  await expect.poll(() => panel.getAttribute('aria-busy'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('false')
  const animationsRow = plugins.getByRole('switch', { name: 'Enable component Computer use animations', exact: true })
  expect(await animationsRow.getAttribute('aria-checked')).toBe('true')
  await animationsRow.click()
  await expect.poll(() => animationsRow.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('false')
  await expect.poll(() => animationsSwitch.count(), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe(0)
  expect(scaffold.ctx.cuaAccess.animationsAvailable()).toBe(false)
  await animationsRow.click()
  await expect.poll(() => animationsRow.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('true')
  await animationsSwitch.waitFor()
  await expect.poll(() => panel.getAttribute('aria-busy'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('false')
  try {
    for (const width of [1680, 390]) {
      await page.setViewportSize({ width, height: 1000 })
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme })
        await expect.poll(() => page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))).toBe(colorScheme === 'dark')
        const measure = () => panel.evaluate(element => ({
          clientWidth: element.clientWidth, scrollWidth: element.scrollWidth,
          overflowing: [...element.querySelectorAll('*')].filter(child =>
            child.getBoundingClientRect().right > element.getBoundingClientRect().right + 1,
          ).map(child => ({ tag: child.tagName, className: child.className, text: child.textContent?.slice(0, 80) })),
        }))
        await expect.poll(async () => {
          const layout = await measure()
          return layout.scrollWidth <= layout.clientWidth ? true : { width, colorScheme, ...layout }
        }).toBe(true)
        if (webSnapshotMode() === 'refresh') {
          const directory = fileURLToPath(new URL('../../../.artifacts', import.meta.url))
          await mkdir(directory, { recursive: true })
          const path = join(directory, `cua-permission-design-${process.pid}-${width}-${colorScheme}.png`)
          await panel.screenshot({ path, animations: 'disabled' })
          console.log(`CUA permission design: ${path}`)
        }
      }
    }
  } finally {
    await page.emulateMedia({ colorScheme: null })
    await page.setViewportSize({ width: 1680, height: 1000 })
  }
  await accessibility.getByRole('button', { name: 'Request permission', exact: true }).click()
  await expect.poll(() => panel.getAttribute('aria-busy')).toBe('false')
  expect(await accessibility.getByRole('button', { name: 'Request permission', exact: true }).count()).toBe(1)
  await writeFile(state, JSON.stringify({ platform: 'darwin' as const, accessibility: true, screenRecording: false, launchApplication }))
  // Returning from System Settings refreshes the page's native permission observation.
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
  await accessibility.getByText('Allowed', { exact: true }).waitFor()
  const screen = panel.getByRole('group', { name: 'Screen Recording', exact: true })
  expect(await accessibility.getByRole('button').count()).toBe(1)
  await accessibility.getByRole('button', { name: 'Allowed', exact: true }).click()
  expect(await screen.getByRole('button').count()).toBe(1)
  await expect.poll(() => panel.getAttribute('aria-busy')).toBe('false')
  await panel.getByRole('button', { name: 'Ask again', exact: true }).click()
  await panel.getByRole('heading', { name: 'Always allow', exact: true }).waitFor({ state: 'hidden' })
  await panel.getByText('Fixture', { exact: true }).waitFor({ state: 'hidden' })
  expect(await panel.getByText('No saved application permissions.', { exact: true }).count()).toBe(1)
  const saved = await readFile(join(scaffold.harnessHome, 'profiles/scaffold/cordis.patch.yml'), 'utf8')
  expect(saved).not.toContain('allowedApps:')
  const files = await readdir(join(scaffold.workspaceCwd, '.dsh-storages'))
  expect(files.some(file => file.startsWith('cua_permissions_') && file.endsWith('.json'))).toBe(true)
  expect((await scaffold.ctx.cuaAccess.applications()).allowedApps).toEqual([])
  // Clicking "Ask again" on Always allow does not interrupt the running session that already has access.
  expect((await requestApp('cua-app-after-ask-again-same-session')).results).toMatchObject([{ result: { isError: false } }])
  const events = (await readFile(audit, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { event: string; method: string; params: object })
    .filter(record => record.event === 'call').map(({ method, params }) => ({ method, params }))
  expect(events).toContainEqual({ method: 'requestPermission', params: { permission: 'accessibility',
    instruction: 'Drag {application} to the list in System Settings to allow Accessibility',
    backLabel: 'Back', finderLabel: 'Show in Finder',
    unavailableMessage: 'Application unavailable. Enable Computer Use again and retry.',
    settingsMessage: 'Open System Settings > Privacy & Security > Accessibility manually.', pollIntervalMs: 1000 } })
  expect(events.filter(event => event.method === 'openPermissionSettings')).toEqual([
    { method: 'openPermissionSettings', params: { permission: 'accessibility',
      settingsMessage: 'Open System Settings > Privacy & Security > Accessibility manually.' } },
  ])
  expect(events.every(event => ['permissionStatus', 'requestPermission', 'openPermissionSettings', 'applicationIcons', 'getApp'].includes(event.method))).toBe(true)
  const preview = plugins.locator('[data-detail-document] img')
  await preview.waitFor()
  await preview.evaluate(async (image: HTMLImageElement) => { await image.decode() })
  const trace = await page.evaluateHandle(() => {
    const errors: string[] = []
    const stable = [...document.querySelectorAll('[data-cua-settings] [role="alert"]')].map(node => node.textContent?.trim())
    const layouts: { height: number; sections: number[]; groups: number[] }[] = []
    const documents: number[] = []
    let frame = 0
    const measure = () => {
      const documentHeight = document.querySelector('[data-plugin-detail] [data-detail-document]')?.getBoundingClientRect().height ?? 0
      if (documents.at(-1) !== documentHeight) documents.push(documentHeight)
      const settings = document.querySelector('[data-cua-settings]')
      if (settings) {
        const height = settings.getBoundingClientRect().height
        if (layouts.at(-1)?.height !== height) layouts.push({ height,
          sections: [...settings.querySelectorAll('section')].map(node => node.getBoundingClientRect().height),
          groups: [...settings.querySelectorAll('[role="group"]')].map(node => node.getBoundingClientRect().height),
        })
      }
      frame = requestAnimationFrame(measure)
    }
    measure()
    const observer = new MutationObserver(() => {
      for (const node of document.querySelectorAll('[data-cua-settings] [role="alert"]')) {
        const text = node.textContent?.trim()
        if (text && !stable.includes(text) && errors.at(-1) !== text) errors.push(text)
      }
    })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    return { errors, layouts, documents, stop: () => { observer.disconnect(); cancelAnimationFrame(frame) } }
  })
  try {
    const toggle = page.locator('[data-plugin-panel]').getByRole('switch', { name: 'Enable Computer use', exact: true })
    for (const width of [1680, 390]) {
      await page.setViewportSize({ width, height: 1000 })
      if (width === 390) await page.locator('[data-sidebar-collapsed]').waitFor({ state: 'attached' })
      await page.locator('[data-animating]').waitFor({ state: 'hidden' })
      await trace.evaluate((value) => { value.layouts.length = 0; value.documents.length = 0 })
      for (let cycle = 0; cycle < 3; cycle++) {
        await toggle.click()
        await expect.poll(async () => (await scaffold.ctx.pluginManager.listBundles())
          .find(bundle => bundle.name === '@deepseek-ai/dsh-cua-bundle'))
          .toMatchObject({ enabled: false, installed: true })
        await expect.poll(() => toggle.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('false')
        await expect.poll(() => toggle.isEnabled(), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe(true)
        await toggle.click()
        const setup = page.getByRole('dialog', { name: 'Set up computer use before use', exact: true })
        await setup.getByRole('button', { name: 'Later', exact: true }).click()
        await expect.poll(() => toggle.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('true')
        await expect.poll(() => panel.getAttribute('aria-busy'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('false')
        expect(await trace.evaluate(value => value.errors)).toEqual([])
      }
      const layouts = await trace.evaluate(value => value.layouts)
      expect(layouts.length).toBeGreaterThan(0)
      const documentHeights = await trace.evaluate(value => value.documents)
      expect(documentHeights.length).toBeGreaterThan(0)
      expect(Math.max(...documentHeights) - Math.min(...documentHeights)).toBeLessThanOrEqual(1)
      const heights = layouts.map(layout => layout.height)
      expect(Math.max(...heights) - Math.min(...heights), JSON.stringify(layouts)).toBeLessThanOrEqual(1)
    }
  } finally {
    await trace.evaluate((value) => { value.stop() })
    await trace.dispose()
  }
  await writeFile(state, JSON.stringify({ platform: 'darwin', accessibility: 'unavailable', screenRecording: false }))
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
  const diagnostic = panel.getByRole('alert')
  await diagnostic.waitFor()
  const diagnosticText = await diagnostic.innerText()
  const height = await panel.evaluate(element => element.getBoundingClientRect().height)
  const rowToggle = plugins.getByRole('switch', { name: 'Enable component macOS computer use provider', exact: true })
  const release = Promise.withResolvers<undefined>()
  const changeRow = scaffold.ctx.pluginManager.setPluginEnabled.bind(scaffold.ctx.pluginManager)
  let changing: ReturnType<typeof changeRow> | undefined
  const hold = vi.spyOn(scaffold.ctx.pluginManager, 'setPluginEnabled').mockImplementationOnce((entryId, enabled) => {
    changing = release.promise.then(() => changeRow(entryId, enabled))
    return changing
  })
  try {
    await rowToggle.click()
    await expect.poll(() => hold.mock.calls.length, { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe(1)
    await expect.poll(() => panel.getAttribute('aria-busy')).toBe('true')
    expect(await diagnostic.innerText()).toBe(diagnosticText)
    expect(await diagnostic.getByRole('button', { name: 'Retry', exact: true }).isEnabled()).toBe(false)
    expect(await panel.evaluate(element => element.getBoundingClientRect().height)).toBe(height)
  } finally {
    release.resolve(undefined)
    hold.mockRestore()
    await changing
  }
  await expect.poll(() => rowToggle.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('false')
  await expect.poll(() => rowToggle.isEnabled(), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe(true)
  await writeFile(state, JSON.stringify({ platform: 'darwin', accessibility: false, screenRecording: false, launchApplication }))
  await rowToggle.click()
  await expect.poll(() => rowToggle.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('true')
  await expect.poll(() => panel.getAttribute('aria-busy'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('false')
  await diagnostic.waitFor({ state: 'hidden' })
  expect(tripwire.pageErrors).toEqual([])
})

it.skipIf(process.platform !== 'darwin' && process.platform !== 'win32')('shows guidance without manual helper build instructions when the helper is missing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-cua-missing-helper-'))
  const resources: { scaffold?: WebScaffold; browser?: Browser } = {}
  onTestFinished(async () => {
    try { await resources.browser?.close() } finally {
      try { await resources.scaffold?.close() } finally { await rm(root, { recursive: true, force: true }) }
    }
  })
  const patch = join(root, 'missing-helper.yml')
  const row = process.platform === 'win32' ? 'cua-windows' : 'cua-macos'
  await writeFile(patch, JSON.stringify([{ id: row, config: { helperPath: join(root, 'missing.exe') } }]))
  const scaffold = resources.scaffold = await launchWebScaffold({
    profile: { packages: [{ dir: bundle, enabled: true }] }, extraOverlayPath: patch,
  })
  const browser = resources.browser = await chromium.launch()
  const page = await newEnglishPage(browser)
  await page.goto(scaffold.authenticatedUrl)
  await page.getByRole('button', { name: 'Plugins', exact: true }).click()
  await page.getByRole('button', { name: 'View Computer use', exact: true }).click()
  const panel = page.locator('[data-cua-settings]')
  const guidance = panel.locator('[data-cua-guidance]')
  await guidance.getByText('Make sure the app allows automation, and use caution.', { exact: true }).waitFor()
  await guidance.getByText(/We recommend using PTC mode/).waitFor()
  expect(await guidance.textContent()).not.toContain('pnpm run build:native')
  expect(await guidance.textContent()).not.toContain('helperPath')
  const preview = page.locator('[data-detail-document] img')
  await preview.evaluate(async (image) => { await (image as HTMLImageElement).decode() })
  const firstSetting = panel.getByRole('heading', { name: process.platform === 'win32' ? 'Saved application permissions' : 'System permissions', exact: true })
  const previewBox = await preview.boundingBox(), guidanceBox = await guidance.boundingBox(), settingBox = await firstSetting.boundingBox()
  expect(previewBox!.y + previewBox!.height).toBeLessThanOrEqual(guidanceBox!.y)
  expect(guidanceBox!.y + guidanceBox!.height).toBeLessThanOrEqual(settingBox!.y)
  expect(await panel.getByRole('button', { name: 'Request permission', exact: true }).count()).toBe(0)
  expect(await panel.getByRole('group', { name: 'PTC execution mode' }).count()).toBe(0)
  expect(await panel.getByText('Default mode for new sessions', { exact: true }).count()).toBe(0)
})
