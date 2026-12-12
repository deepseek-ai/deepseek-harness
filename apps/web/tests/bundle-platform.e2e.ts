/** Unsupported Host platforms leave the profile and running PTC configuration untouched. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import type {} from '@deepseek-ai/dsh-ptc-runtime'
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
  await writeFile(join(root, 'cordis.patch.yml'), '- id: ptc-runtime\n  config:\n    executionMode: persistent-in-memory\n    replScoped: false\n')
  const scaffold = owned.scaffold = await launchWebScaffold({ profile: { packages: [{ dir: root }] } })
  const browser = owned.browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd)
  await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click()
  // No CI runner is FreeBSD, so one golden covers every Host; the id has no localized label and renders verbatim.
  const reason = '此插件仅支持 freebsd'
  const card = page.locator(`[data-plugin-package="${name}"]`)
  await card.getByText(reason, { exact: true }).waitFor()
  expect(await card.getByRole('switch').isEnabled()).toBe(false)
  expect(await card.getByRole('switch').getAttribute('aria-checked')).toBe('false')
  await compareOrRefreshGolden(fileURLToPath(new URL('./expected/bundle-platform/unsupported-platform.expected.md', import.meta.url)),
    await captureStableAria(page, `[data-plugin-package="${name}"] p[role="status"]`, scaffold.workspaceCwd), webSnapshotMode())
  const manifest = join(scaffold.harnessHome, 'profiles/scaffold/package.json')
  const before = await readFile(manifest, 'utf8')
  const runtimeId = () => [...scaffold.ctx.loader.entries()].find(entry => entry.options.id === 'ptc-runtime')?.fiber?.uid
  const beforeRuntime = runtimeId()
  expect(beforeRuntime).toBeTypeOf('number')
  expect(scaffold.ctx.ptcRuntime.programFormat).toBe('scoped-repl')
  const refusals: [string, string[]][] = [[name, ['freebsd']]]
  const cuaSupported = process.platform === 'darwin' || process.platform === 'win32'
  const cua = page.locator('[data-plugin-package="@deepseek-ai/dsh-cua-bundle"]')
  expect(await page.locator('[data-plugin-group="extensions"] [data-plugin-package="@deepseek-ai/dsh-cua-bundle"]').count())
    .toBe(cuaSupported ? 1 : 0)
  await page.locator('[data-plugin-panel]').getByRole('button', { name: '更多', exact: true }).click()
  expect(await cua.count()).toBe(cuaSupported ? 1 : 0)
  if (!cuaSupported) {
    expect((await scaffold.ctx.pluginManager.listBundles()).find(bundle => bundle.name === '@deepseek-ai/dsh-cua-bundle'))
      .toMatchObject({ listedByDefault: false, enabled: false, error: { code: 'unsupported-platform', platforms: ['darwin', 'win32'] } })
    refusals.push(['@deepseek-ai/dsh-cua-bundle', ['darwin', 'win32']])
  }
  for (const [bundle, platforms] of refusals) {
    expect(await scaffold.ctx.pluginManager.setBundleEnabled(bundle, true)).toMatchObject({
      changed: false, application: 'failed', error: { code: 'unsupported-platform', platforms },
    })
  }
  expect(await readFile(manifest, 'utf8')).toBe(before)
  expect(runtimeId()).toBe(beforeRuntime)
  expect(scaffold.ctx.ptcRuntime.programFormat).toBe('scoped-repl')
  expect(scaffold.ctx.get('computerUse')).toBeUndefined()
})
