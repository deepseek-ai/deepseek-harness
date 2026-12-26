/** Unsupported Host platforms leave the profile and running PTC configuration untouched. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import type {} from '@deepseek-ai/dsh-ptc-runtime'
import { getDshRuntimeVersion } from '@deepseek-ai/dsh-app-boot'
import { expect, it, onTestFinished } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { connectFreshWorkspaceZh, ZH_BROWSER_LOCALE } from './support.ts'

it('disables unsupported bundles, shows the Host restriction, and refuses direct activation without changing PTC', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bundle-platform-web-'))
  const owned: { scaffold?: WebScaffold; browser?: Browser } = {}
  onTestFinished(async () => {
    try { await owned.browser?.close() } finally {
      try { await owned.scaffold?.close() } finally { await rm(root, { recursive: true, force: true }) }
    }
  })
  const name = 'host-platform-only'
  await writeFile(join(root, 'package.json'), JSON.stringify({ name, version: '1.0.0', dsh: { bundle: {
    patch: './cordis.patch.yml', platforms: ['freebsd'],
  } } }))
  await writeFile(join(root, 'cordis.patch.yml'), '- id: ptc-runtime\n  config:\n    timeoutMs: 90000\n')
  const protectedRoot = join(root, 'protected')
  await mkdir(protectedRoot)
  const protectedName = 'protected-manager-fixture'
  await writeFile(join(protectedRoot, 'package.json'), JSON.stringify({ name: protectedName, version: '1.0.0',
    engines: { dsh: '>=999.0.0' }, dsh: { bundle: { patch: './cordis.patch.yml' } },
  }))
  await writeFile(join(protectedRoot, 'cordis.patch.yml'), '- insert:\n    - id: protected-manager-fixture\n      name: "@deepseek-ai/dsh-plugin-manager"\n      disabled: true\n')
  const scaffold = owned.scaffold = await launchWebScaffold({ profile: { packages: [{ dir: root }, { dir: protectedRoot }] } })
  const browser = owned.browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd)
  await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click()
  // No CI runner is FreeBSD, so one golden covers every Host; the id has no localized label and renders verbatim.
  const reason = '此插件不支持当前操作系统，仅支持 freebsd'
  const card = page.locator(`[data-plugin-package="${name}"]`)
  await card.getByRole('button', { name, exact: true }).click()
  const detail = page.locator(`[data-plugin-detail="${name}"]`)
  await detail.locator('p[role="status"]').getByText(reason, { exact: false }).waitFor()
  expect(await detail.locator('details').count()).toBe(0)
  expect(await detail.getByRole('switch').count()).toBe(0)
  const uninstall = detail.getByRole('button', { name: `卸载 ${name}`, exact: true })
  expect(await uninstall.isEnabled()).toBe(true)
  expect(await detail.getByRole('button', { name: '更多', exact: true }).count()).toBe(0)
  await compareOrRefreshGolden(fileURLToPath(new URL('./expected/bundle-platform/error-actions-off.expected.md', import.meta.url)),
    await captureStableAria(page, `[data-plugin-detail="${name}"] [data-has-preview]`, scaffold.workspaceCwd), webSnapshotMode())
  await uninstall.click()
  const confirmation = page.getByRole('dialog', { name: `卸载「${name}」？`, exact: true })
  await confirmation.waitFor()
  await confirmation.getByRole('button', { name: '取消', exact: true }).click()
  await confirmation.waitFor({ state: 'hidden' })
  await card.hover()
  expect(await card.getByRole('switch').count()).toBe(0)
  await compareOrRefreshGolden(fileURLToPath(new URL('./expected/bundle-platform/unsupported-platform.expected.md', import.meta.url)),
    await captureStableAria(page, `[data-plugin-detail="${name}"] p[role="status"]`, scaffold.workspaceCwd), webSnapshotMode())
  const manifest = join(scaffold.harnessHome, 'profiles/scaffold/package.json')
  const before = await readFile(manifest, 'utf8')
  const runtimeId = () => [...scaffold.ctx.loader.entries()].find(entry => entry.options.id === 'ptc-runtime')?.fiber?.uid
  const beforeRuntime = runtimeId()
  expect(beforeRuntime).toBeTypeOf('number')
  expect(scaffold.ctx.ptcRuntime.programFormat).toBe('scoped-repl')
  expect(scaffold.ctx.ptcRuntime.resolve({ program: '1', bindings: [] }).timeoutMs).toBe(120_000)
  const cuaSupported = process.platform === 'darwin' || process.platform === 'win32'
  expect(await page.locator('[data-plugin-item="ui-cua"]').count()).toBe(cuaSupported ? 1 : 0)
  expect(await scaffold.ctx.pluginManager.setBundleEnabled(name, true)).toMatchObject({
    changed: false, application: 'failed', error: { code: 'unsupported-platform', platforms: ['freebsd'] },
  })
  expect(await readFile(manifest, 'utf8')).toBe(before)
  expect(runtimeId()).toBe(beforeRuntime)
  expect(scaffold.ctx.ptcRuntime.programFormat).toBe('scoped-repl')
  expect(scaffold.ctx.ptcRuntime.resolve({ program: '1', bindings: [] }).timeoutMs).toBe(120_000)
  expect(scaffold.ctx.get('computerUse')).toBeUndefined()
  const saved = JSON.parse(before) as { dsh: { profile: { bundles: string[] } } }
  saved.dsh.profile.bundles.push(name)
  await writeFile(manifest, JSON.stringify(saved))
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  const disable = detail.getByRole('switch')
  await expect.poll(() => disable.getAttribute('aria-checked')).toBe('true')
  expect(await disable.isEnabled()).toBe(true)
  expect(await uninstall.isEnabled()).toBe(true)
  await compareOrRefreshGolden(fileURLToPath(new URL('./expected/bundle-platform/error-actions-selected.expected.md', import.meta.url)),
    await captureStableAria(page, `[data-plugin-detail="${name}"] [data-has-preview]`, scaffold.workspaceCwd), webSnapshotMode())
  await uninstall.click()
  await confirmation.waitFor()
  await confirmation.getByRole('button', { name: '取消', exact: true }).click()
  await confirmation.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: protectedName, exact: true }).click()
  const protectedDetail = page.locator(`[data-plugin-detail="${protectedName}"]`)
  const protectedNotice = protectedDetail.locator('[data-package-error="incompatible-version"]')
  await protectedNotice.waitFor()
  expect(await protectedDetail.getByRole('switch').isEnabled()).toBe(false)
  expect(await protectedDetail.getByRole('button', { name: '更多', exact: true }).count()).toBe(0)
  expect(await protectedDetail.getByRole('button', { name: `卸载 ${protectedName}`, exact: true }).count()).toBe(0)
  expect(await protectedDetail.getByText('插件管理所需，不能停用或卸载', { exact: true }).count()).toBe(0)
  await protectedNotice.locator('summary').click()
  const diagnostic = await protectedNotice.locator('p').textContent()
  expect(diagnostic).toContain('engines.dsh >=999.0.0')
  expect(diagnostic).not.toContain('请卸载')
  await compareOrRefreshGolden(fileURLToPath(new URL('./expected/bundle-platform/protected-incompatible.expected.md', import.meta.url)),
    await captureStableAria(page, `[data-plugin-detail="${protectedName}"] [data-has-preview]`, scaffold.workspaceCwd, {
      replacements: [[getDshRuntimeVersion(), '{{runtime-version}}']],
    }), webSnapshotMode())
  if (webSnapshotMode() === 'refresh') await page.screenshot({ path: fileURLToPath(new URL(
    '../../../.artifacts/protected-case9-wide.png', import.meta.url,
  )) })
  await card.getByRole('button', { name, exact: true }).click()
  if (webSnapshotMode() === 'refresh') {
    await page.screenshot({ path: fileURLToPath(new URL('../../../.artifacts/platform-notice-wide.png', import.meta.url)) })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.screenshot({ path: fileURLToPath(new URL('../../../.artifacts/platform-notice-dark.png', import.meta.url)) })
    await page.emulateMedia({ colorScheme: null })
    await page.setViewportSize({ width: 390, height: 850 })
    await page.getByRole('button', { name: '返回插件列表', exact: true }).waitFor()
    const drawer = page.locator('[data-sidebar-drawer]')
    await drawer.waitFor()
    if (await drawer.getAttribute('data-sidebar-collapsed') === null) await page.keyboard.press('Escape')
    await expect.poll(() => drawer.getAttribute('data-sidebar-collapsed')).not.toBeNull()
    await expect.poll(() => drawer.evaluate(element => element.getAnimations({ subtree: true })
      .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
      .every(animation => animation.playState !== 'running'))).toBe(true)
    await expect.poll(() => detail.locator('p[role="status"]').isVisible()).toBe(true)
    await page.screenshot({ path: fileURLToPath(new URL('../../../.artifacts/platform-notice-narrow.png', import.meta.url)) })
  }
})
