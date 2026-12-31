// Web e2e scenario: the plugin manager page behind the sidebar's Plugins entry over a
// managed scaffold profile: installed bundles, their rows, and bundle enablement. Zero
// model calls: everything is client state, seeded Session state, profile files, and the settings
// document, so there is no fixture and a stray stream would fail loud on the open llm seam.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import type { Browser, Locator, Page } from 'playwright'
import { chromium } from 'playwright'
import { FiberState } from '@deepseek-ai/cordis'
import { readProfileManifest } from '@deepseek-ai/dsh-app-boot'
import { HIDDEN_BUNDLES } from '@deepseek-ai/dsh-official-bundles'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, onTestFinished, vi } from 'vitest'
import { join } from 'node:path'
import {
  SCAFFOLD_DEFAULTS_BUNDLE, assertFixtureInventory, captureStableAria, compareOrRefreshGolden,
  launchWebScaffold, seedSession, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import {
  ZH_BROWSER_LOCALE, connectFreshWorkspaceZh, experimentalBundleDescription, newEnglishPage, openSettings,
  PLUGIN_TOGGLE_SETTLE_MS, saveFailureShot, settleResponsiveLayout,
} from './support.ts'

const cuaSupported = process.platform === 'darwin' || process.platform === 'win32'
const SNAPSHOT_DIR = fileURLToPath(new URL('./expected/plugin-manager', import.meta.url))
const MANAGER_EXPECTED = join(SNAPSHOT_DIR, cuaSupported ? 'manager-with-cua.expected.md' : 'manager.expected.md')
const TERMINAL_EXPECTED = join(SNAPSHOT_DIR, 'terminal.expected.md')
const LIVE_EXPECTED = join(SNAPSHOT_DIR, cuaSupported ? 'live-enabled-with-cua.expected.md' : 'live-enabled.expected.md')
const EXPORTS_EXPECTED = join(SNAPSHOT_DIR, 'exports.expected.md')
const EXPORTS_EN_EXPECTED = join(SNAPSHOT_DIR, 'exports-en.expected.md')
const SOURCE_EXPECTED = join(SNAPSHOT_DIR, 'source-information.expected.md')
const FIXTURE_PLUGINS = fileURLToPath(new URL('./fixtures/plugins', import.meta.url))
const { version: badgeVersion } = JSON.parse(await readFile(
  new URL('../../../packages/experimental/badge-skill-bundle/package.json', import.meta.url), 'utf8',
)) as { version: string }
const MODE = webSnapshotMode()
/** The profile manifest's bundles as the scaffold initializes them. */
const SCAFFOLD_BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', SCAFFOLD_DEFAULTS_BUNDLE]

describe('web e2e: plugin manager', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({
      extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
      profile: { packages: [{ dir: join(FIXTURE_PLUGINS, 'fixture-bundle') }], bundles: ['@fixture/missing-bundle'] },
    })
    browser = await chromium.launch()
    page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  /** Close any open settings dialog, so the sidebar and the main column are clickable. */
  async function closeSettings() {
    if (await page.getByRole('dialog', { name: '设置' }).count() > 0) {
      await page.keyboard.press('Escape')
      await expect.poll(() => page.getByRole('dialog', { name: '设置' }).count(), { timeout: 5_000 }).toBe(0)
    }
  }

  /** Change the UI language through Settings and close the dialog. */
  async function setLanguage(language: 'en' | 'zh'): Promise<void> {
    if (await page.locator('html').getAttribute('lang') === language) return
    const settings = language === 'en' ? '设置' : 'Settings'
    const source = language === 'en' ? '中文' : 'English'
    const target = language === 'en' ? 'English' : '中文'
    if (await page.getByRole('dialog', { name: settings }).count() === 0) {
      await openSettings(page, language === 'en' ? 'zh' : 'en')
    }
    await page.getByRole('dialog', { name: settings }).getByRole('button', { name: source }).click()
    await page.getByRole('menuitem', { name: target }).click()
    const dialog = page.getByRole('dialog', { name: language === 'en' ? 'Settings' : '设置' })
    await dialog.waitFor()
    await page.keyboard.press('Escape')
    await expect.poll(() => dialog.count()).toBe(0)
  }

  /** Select the sidebar's Plugins entry and wait for the management page in the main column. */
  async function openPluginsPanel() {
    await closeSettings()
    await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click()
    const panel = page.locator('[data-plugin-panel]')
    await panel.waitFor({ timeout: 10_000 })
    while (await panel.getByRole('button', { name: /^返回/ }).count() > 0) {
      await panel.getByRole('button', { name: /^返回/ }).first().click()
    }
    await panel.getByRole('heading', { name: '插件', exact: true }).waitFor({ timeout: 10_000 })
    return panel
  }

  /** One file under the harness home, or the empty string while it does not exist. */
  async function homeFile(...segments: string[]): Promise<string> {
    return readFile(join(scaffold.harnessHome, ...segments), 'utf8').catch(() => '')
  }

  it('keeps plugin sidebar insets symmetric with scrolling and filtered content', async () => {
    const probe = await browser.newPage({ viewport: { width: 1440, height: 480 }, locale: ZH_BROWSER_LOCALE })
    try {
      await probe.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await probe.getByRole('button', { name: '插件', exact: true }).click()
      const navigation = probe.getByRole('navigation', { name: '插件导航' })
      const header = probe.locator('[class*="pageBarWorkspace"]')
      await header.waitFor()
      const headerSpacing = await header.evaluate(element => ({
        tabbed: [...element.classList].some(name => name.endsWith('_pageBarWithTabs')),
        inset: Number.parseFloat(getComputedStyle(element).paddingLeft),
        gap: getComputedStyle(element).getPropertyValue('--plugin-header-action-gap').trim(),
      }))
      expect(headerSpacing.inset).toBe(headerSpacing.tabbed ? 20 : 16)
      expect(headerSpacing.gap).toBe('12px')
      const search = navigation.getByRole('searchbox')
      await expect.poll(() => search.isEnabled()).toBe(true)
      await navigation.locator('[class*="entryRow"]').first().waitFor()
      const geometry = async () => navigation.evaluate((element) => {
        const shell = element.parentElement
        const field = element.querySelector('[class*="searchField"]')
        const row = element.querySelector('[class*="entryRow"]')
        const firstGroup = element.querySelector('[data-mine-group]')
        const list = firstGroup?.parentElement
        if (!shell || !field?.parentElement || !row || !firstGroup || !list) throw new Error('Plugin sidebar content is missing')
        const bounds = shell.getBoundingClientRect()
        const end = bounds.right - Number.parseFloat(getComputedStyle(shell).borderRightWidth)
        const fieldBounds = field.getBoundingClientRect()
        const searchHeader = field.parentElement.getBoundingClientRect()
        const rowBounds = row.getBoundingClientRect()
        return {
          searchStart: fieldBounds.left - bounds.left, searchEnd: end - fieldBounds.right,
          searchAbove: fieldBounds.top - searchHeader.top, searchBelow: searchHeader.bottom - fieldBounds.bottom,
          rowStart: rowBounds.left - bounds.left, rowEnd: end - rowBounds.right,
          rowHeight: rowBounds.height,
          listTop: list.getBoundingClientRect().top - fieldBounds.bottom,
          firstGap: firstGroup.getBoundingClientRect().top - fieldBounds.bottom,
          width: fieldBounds.width, scrolls: list.scrollHeight > list.clientHeight,
        }
      })
      const scrolling = await geometry()
      expect(scrolling.scrolls).toBe(true)
      expect(scrolling.rowHeight).toBe(34)
      expect(scrolling.searchAbove).toBe(14)
      expect(scrolling.searchBelow).toBe(14)
      expect(scrolling.listTop).toBe(14)
      expect(scrolling.firstGap).toBe(24)
      expect(scrolling.searchStart).toBeCloseTo(scrolling.searchEnd, 1)
      expect(scrolling.rowStart).toBeCloseTo(scrolling.rowEnd, 1)
      await navigation.hover()
      expect(await geometry()).toEqual(scrolling)
      const searchTop = () => search.evaluate(element => element.getBoundingClientRect().top)
      const dividerVisible = () => navigation.evaluate(element =>
        [...element.children].some(child => getComputedStyle(child, '::after').content !== 'none'))
      const desktopSearchTop = await searchTop()
      expect(await dividerVisible()).toBe(false)
      await probe.mouse.wheel(0, 200)
      const list = navigation.locator('[data-mine-group]').first().locator('..')
      await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeGreaterThan(10)
      await expect.poll(dividerVisible).toBe(true)
      expect((await geometry()).listTop).toBe(14)
      expect(await navigation.evaluate(element => element.scrollTop)).toBe(0)
      expect(await searchTop()).toBeCloseTo(desktopSearchTop, 0)
      await list.evaluate((element) => { element.scrollTop = 0 })
      await expect.poll(dividerVisible).toBe(false)
      await list.evaluate((element) => { element.scrollTop = 100 })
      await expect.poll(dividerVisible).toBe(true)
      await search.fill('fixture')
      await expect.poll(async () => (await geometry()).scrolls).toBe(false)
      await expect.poll(dividerVisible).toBe(false)
      const filtered = await geometry()
      expect(filtered.searchStart).toBeCloseTo(filtered.searchEnd, 1)
      expect(filtered.rowStart).toBeCloseTo(filtered.rowEnd, 1)
      expect(filtered.width).toBe(scrolling.width)
      await search.fill('')
      await expect.poll(async () => (await geometry()).scrolls).toBe(true)
      expect((await geometry()).width).toBe(scrolling.width)
      const searchHeight = await search.evaluate(element => element.parentElement?.getBoundingClientRect().height)
      await probe.setViewportSize({ width: 390, height: 480 })
      await settleResponsiveLayout(probe)
      const body = probe.locator('[data-plugin-body]')
      const mobileSearchTop = await searchTop()
      await expect.poll(dividerVisible).toBe(false)
      await body.evaluate((element) => { element.scrollTop = 160 })
      expect(await body.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
      await expect.poll(dividerVisible).toBe(true)
      expect(Math.abs(await searchTop() - mobileSearchTop)).toBeLessThanOrEqual(1)
      await body.evaluate((element) => { element.scrollTop = 0 })
      await expect.poll(dividerVisible).toBe(false)
      await navigation.locator('button[class*="entry"]').first().click()
      const back = probe.getByRole('button', { name: '返回插件列表', exact: true })
      await back.waitFor()
      expect(await back.evaluate(element => element.getBoundingClientRect().height)).toBe(32)
      expect(searchHeight).toBe(32)
      expect(await back.evaluate(element => getComputedStyle(element.parentElement!).paddingTop)).toBe('8px')
      await back.press('Enter')
      await navigation.waitFor({ state: 'visible' })
    } finally {
      await probe.close()
    }
  })

  it('keeps built-in item hero-to-settings spacing at 32px across layouts', async () => {
    const probe = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: ZH_BROWSER_LOCALE })
    try {
      await probe.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await probe.getByRole('button', { name: '插件', exact: true }).click()
      const records: string[] = []
      for (const width of [1440, 390]) {
        await probe.setViewportSize({ width, height: 900 })
        if (width < 768) {
          await probe.getByRole('button', { name: '返回插件列表', exact: true }).waitFor({ state: 'visible' })
        }
        for (const [id, name] of [['subagent', '子智能体'], ['web-search', '网页搜索与获取'], ['agent-loop', 'Agent 循环'], ['shell', '终端']] as const) {
          const back = probe.getByRole('button', { name: '返回插件列表', exact: true })
          if (await back.isVisible()) await back.click()
          await probe.getByRole('navigation', { name: '插件导航' }).getByRole('button', { name, exact: true }).click()
          const detail = probe.locator(`[data-plugin-item-detail="${id}"]`)
          await detail.locator('[data-flush-start]').waitFor({ state: 'visible' })
          const gap = () => detail.evaluate((element) => {
            const hero = element.querySelector('[class*="hero"]')
            const form = element.querySelector('[data-flush-start]')
            const child = form?.firstElementChild
            const content = child?.tagName === 'P' ? child : child?.firstElementChild ?? child
            if (!hero || !content) throw new Error('Built-in item content is missing')
            return content.getBoundingClientRect().top - hero.getBoundingClientRect().bottom
          })
          await expect.poll(gap).toBeCloseTo(32, 1)
          records.push(`${width}px ${id}: hero to first settings content = ${(await gap()).toFixed(0)}px`)
        }
      }
      await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'builtin-spacing.expected.md'), records.join('\n'), MODE)
    } finally {
      await probe.close()
    }
  })

  it('moves package identity into stacked source information in desktop and compact views', async () => {
    const probe = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: ZH_BROWSER_LOCALE })
    try {
      await probe.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await probe.getByRole('button', { name: '插件', exact: true }).click()
      const panel = probe.locator('[data-plugin-panel]')
      await panel.locator('[data-plugin-package="@fixture/bundle"] button').first().click()
      const detail = panel.locator('[data-plugin-detail="@fixture/bundle"]')
      const source = detail.locator('[data-plugin-source]')
      await source.waitFor({ state: 'visible' })
      expect(await panel.evaluate(element => getComputedStyle(element).getPropertyValue('--plugin-page-content-max').trim())).toBe('960px')
      expect(await source.locator('dt, dd, code').evaluateAll(elements => elements.every(element => getComputedStyle(element).fontSize === '12px'))).toBe(true)
      expect(await detail.locator('[class*="hero"] [data-plugin-name]').count()).toBe(0)
      expect(await source.locator('[data-plugin-name]').textContent()).toBe('@fixture/bundle')
      expect(await detail.locator('[data-plugin-versions]').getByRole('heading').textContent()).toBe('版本信息')
      expect(await detail.locator('[data-package-info] > section').count()).toBe(1)
      expect(await source.locator('dt').allTextContents()).toEqual(['当前版本', '代码来源', '包名'])
      const stacked = async () => source.locator(':scope > div').evaluateAll(fields => fields.length > 0 && fields.every((field) => {
        const label = field.querySelector('dt')?.getBoundingClientRect()
        const value = field.querySelector('dd')?.getBoundingClientRect()
        return label !== undefined && value !== undefined && value.top > label.bottom && value.left === label.left
      }))
      expect(await stacked()).toBe(true)
      await compareOrRefreshGolden(SOURCE_EXPECTED, await captureStableAria(
        probe, '[data-plugin-versions]', scaffold.workspaceCwd, { replacements: [[FIXTURE_PLUGINS, '{{fixtures}}']] },
      ), MODE)
      await probe.setViewportSize({ width: 390, height: 900 })
      await detail.getByRole('tab', { name: '版本信息', exact: true }).click()
      await source.waitFor({ state: 'visible' })
      expect(await stacked()).toBe(true)
      expect(await source.locator('[data-plugin-name]').textContent()).toBe('@fixture/bundle')
      expect(await source.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    } finally {
      await probe.close()
    }
  })

  it('scrolls a long expanded version rail to its final update action and keeps compact information on the page', async () => {
    const root = await mkdtemp(join(tmpdir(), 'plugin-version-scroll-'))
    try {
      const overlay = join(root, 'cordis.patch.yml')
      await writeFile(overlay, `- id: plugin-manager\n  config: ${JSON.stringify({ pnpmCommand: process.execPath, versionListLimit: 40 })}\n`)
      const fixtureDir = join(FIXTURE_PLUGINS, 'fixture-bundle')
      const fixture = JSON.parse(await readFile(join(fixtureDir, 'package.json'), 'utf8')) as { name: string; version: string }
      const versionScaffold = await launchWebScaffold({
        profile: { packages: [{ dir: fixtureDir, enabled: false }] }, extraOverlayPath: overlay,
      })
      try {
        const profile = join(versionScaffold.harnessHome, 'profiles', 'scaffold')
        const manifestPath = join(profile, 'package.json')
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { dependencies: Record<string, string> }
        manifest.dependencies[fixture.name] = fixture.version
        await writeFile(manifestPath, JSON.stringify(manifest))
        await writeFile(join(profile, 'config'), 'console.log("https://registry.npmjs.org/")\n')
        const newer = Array.from({ length: 40 }, (_, index) => `1.${index}.0`)
        await writeFile(join(profile, 'view'), [
          `const name = ${JSON.stringify(fixture.name)};`,
          `const versions = ${JSON.stringify([fixture.version, ...newer])};`,
          'const requested = process.argv[2] ?? name;',
          'console.log(JSON.stringify(requested === name',
          '  ? { versions, time: Object.fromEntries(versions.map(version => [version, "2026-01-01T00:00:00.000Z"])), "dist-tags": { latest: versions.at(-1) } }',
          '  : { name, version: requested.slice(name.length + 1), dsh: { bundle: { patch: [] } } }));',
          '',
        ].join('\n'))
        const context = await browser.newContext({ viewport: { width: 1440, height: 820 }, locale: ZH_BROWSER_LOCALE })
        try {
          const probe = await context.newPage()
          await probe.goto(versionScaffold.authenticatedUrl, { waitUntil: 'load' })
          await probe.getByRole('button', { name: '插件', exact: true }).click()
          const panel = probe.locator('[data-plugin-panel]')
          await panel.locator(`[data-plugin-package="${fixture.name}"]`).getByRole('button').first().click()
          const versions = panel.locator('[data-plugin-versions]')
          const summary = versions.locator('button[aria-expanded]').first()
          await expect.poll(() => summary.count(), { timeout: 30_000 }).toBe(1)
          const detailActions = panel.locator('[data-plugin-detail] [class*="actions"]').first()
          expect(await detailActions.evaluate(element => [...element.querySelectorAll('button')]
            .filter(button => button.className.includes('primary')).map(button => button.textContent))).toEqual(['升级到 1.39.0'])
          expect(await detailActions.getByRole('switch').evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgba(0, 0, 0, 0)')
          await summary.click()
          const rows = versions.locator('[data-plugin-version]')
          await expect.poll(() => rows.count()).toBe(41)
          const rail = panel.locator('[data-plugin-detail] aside')
          const body = panel.locator('[data-plugin-body]')
          expect(await rail.evaluate(element => getComputedStyle(element).overflowY)).toBe('visible')
          await body.evaluate((element) => { element.scrollTop = element.scrollHeight })
          const lastAction = versions.getByRole('button', { name: '升级到 1.0.0', exact: true })
          await expect.poll(() => lastAction.evaluate((element) => {
            const bounds = element.getBoundingClientRect()
            return bounds.top >= 0 && bounds.bottom <= innerHeight
          })).toBe(true)
          await lastAction.focus()
          expect(await lastAction.evaluate(element => document.activeElement === element)).toBe(true)
          await body.evaluate((element) => { element.scrollTop = 0 })
          await summary.click()
          expect(await rows.count()).toBe(0)
          await probe.setViewportSize({ width: 390, height: 820 })
          await panel.getByRole('tab', { name: '版本信息', exact: true }).click()
          await summary.click()
          await expect.poll(() => rows.count()).toBe(41)
          expect(await rail.evaluate(element => getComputedStyle(element).overflowY)).toBe('visible')
          expect(await rail.evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true)
          await body.evaluate((element) => { element.scrollTop = element.scrollHeight })
          await expect.poll(() => lastAction.evaluate((element) => {
            const bounds = element.getBoundingClientRect()
            return bounds.top >= 0 && bounds.bottom <= innerHeight
          })).toBe(true)
          expect(await probe.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
          await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'version-scroll.expected.md'), [
            '# Long version list scrolling', '',
            'The upgrade is the only primary detail action; Enable remains outlined beside it.',
            '1440px: 40 newer versions and the installed version; the rail follows the page to the final update action.',
            'Desktop keyboard focus reaches the final action; collapse removes the expanded rows.',
            '390px: information tab scrolls with the page, with no nested scrollbar or horizontal overflow.',
          ].join('\n'), MODE)
        } finally {
          await context.close()
        }
      } finally {
        await versionScaffold.close()
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('uses 20px version information gaps in desktop and compact views', async () => {
    const root = await mkdtemp(join(tmpdir(), 'plugin-version-spacing-'))
    try {
      const overlay = join(root, 'cordis.patch.yml')
      await writeFile(overlay, `- id: plugin-manager\n  config: ${JSON.stringify({ pnpmCommand: process.execPath })}\n`)
      const fixtureDir = join(FIXTURE_PLUGINS, 'fixture-bundle')
      const fixture = JSON.parse(await readFile(join(fixtureDir, 'package.json'), 'utf8')) as { name: string; version: string }
      const spacingScaffold = await launchWebScaffold({
        profile: { packages: [{ dir: fixtureDir, enabled: false }] }, extraOverlayPath: overlay,
      })
      try {
        const profile = join(spacingScaffold.harnessHome, 'profiles', 'scaffold')
        const manifestPath = join(profile, 'package.json')
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { dependencies: Record<string, string> }
        // The fixture copy stands in for a registry-installed package; the external registry CLI answers locally.
        manifest.dependencies[fixture.name] = fixture.version
        await writeFile(manifestPath, JSON.stringify(manifest))
        await writeFile(join(profile, 'config'), 'console.log("https://registry.npmjs.org/")\n')
        await writeFile(join(profile, 'view'), `console.log(${JSON.stringify(JSON.stringify({
          ...fixture, versions: [fixture.version], 'dist-tags': { latest: fixture.version },
          time: { [fixture.version]: '2026-01-01T00:00:00.000Z' },
        }))})\n`)
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: ZH_BROWSER_LOCALE })
        try {
          const probe = await context.newPage()
          await probe.goto(spacingScaffold.authenticatedUrl, { waitUntil: 'load' })
          await probe.getByRole('button', { name: '插件', exact: true }).click()
          const panel = probe.locator('[data-plugin-panel]')
          await panel.locator(`[data-plugin-package="${fixture.name}"]`).getByRole('button').first().click()
          const total = panel.getByText('共 3 个', { exact: true })
          await total.waitFor()
          expect(await total.evaluate(element => element.textContent)).toBe('共 3 个')
          const versions = panel.locator('[data-plugin-versions]')
          const listedFixture = (await spacingScaffold.ctx.pluginManager.listBundles()).find(pkg => pkg.name === fixture.name)
          expect(listedFixture).toMatchObject({ availability: 'profile', update: 'registry' })
          expect(listedFixture?.error).toBeUndefined()
          const facts: string[] = []
          for (const width of [1440, 390]) {
            await probe.setViewportSize({ width, height: 900 })
            if (width === 390) await panel.getByRole('tab', { name: '版本信息', exact: true }).click()
            await versions.waitFor({ state: 'visible' })
            await versions.getByRole('heading', { name: '版本信息', exact: true }).waitFor()
            const gap = () => versions.evaluate(element => Number.parseFloat(getComputedStyle(element).gap))
            await expect.poll(gap).toBe(20)
            const fieldGaps = await versions.locator('[data-plugin-source] > div').evaluateAll(fields => fields.map((field) => {
              const label = field.querySelector('dt')!.getBoundingClientRect()
              const value = field.querySelector('dd')!.getBoundingClientRect()
              return value.top - label.bottom
            }))
            expect(fieldGaps.every(value => value === 6)).toBe(true)
            if (width === 1440) {
              const spacing = await versions.evaluate((element) => {
                const detail = element.closest('[data-plugin-detail]')!
                const hero = detail.querySelector('[data-has-preview]')!
                const navigation = detail.querySelector('[data-tabs]')!
                const columns = navigation.nextElementSibling!
                return {
                  above: navigation.getBoundingClientRect().top - hero.getBoundingClientRect().bottom,
                  below: columns.getBoundingClientRect().top - navigation.getBoundingClientRect().bottom,
                  gutter: columns.lastElementChild!.getBoundingClientRect().left
                    - columns.firstElementChild!.getBoundingClientRect().right,
                }
              })
              expect(spacing).toEqual({ above: 56, below: 32, gutter: 64 })
            }
            expect(await probe.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false)
            facts.push(`${width}px: Version information gap = ${await gap()}px`)
          }
          await probe.setViewportSize({ width: 1440, height: 900 })
          const autoReviewRow = panel.locator('[data-plugin-package="@deepseek-ai/dsh-experimental-auto-review"]')
          await autoReviewRow.getByRole('button').first().click()
          const singleTab = panel.locator('[data-plugin-detail="@deepseek-ai/dsh-experimental-auto-review"]')
          await singleTab.locator('[data-plugin-preview] img').waitFor({ state: 'visible' })
          await expect.poll(() => singleTab.locator('[data-tabs]').getAttribute('data-tabs')).toBe('visible')
          expect(await singleTab.getByRole('tab').allTextContents()).toEqual(['设置'])
          expect(await singleTab.evaluate((element) => {
            const hero = element.querySelector('[data-has-preview]')!
            const navigation = element.querySelector('[data-tabs]')!
            const columns = navigation.nextElementSibling!
            return {
              above: navigation.getBoundingClientRect().top - hero.getBoundingClientRect().bottom,
              below: columns.getBoundingClientRect().top - navigation.getBoundingClientRect().bottom,
            }
          })).toEqual({ above: 56, below: 32 })
          await compareOrRefreshGolden(
            join(SNAPSHOT_DIR, 'version-source-spacing.expected.md'),
            `# Version information spacing\n\n${facts.join('\n')}`,
            MODE,
          )
        } finally {
          await context.close()
        }
      } finally {
        await spacingScaffold.close()
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('lands on an unselected plugin workspace with themed artwork and opens details on selection', async () => {
    const landingScaffold = await launchWebScaffold({
      extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
    })
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: ZH_BROWSER_LOCALE })
      try {
        const probe = await context.newPage()
        const consoleWatch = watchConsole(probe)
        await probe.goto(landingScaffold.authenticatedUrl, { waitUntil: 'load' })
        await probe.getByRole('button', { name: '插件', exact: true }).click()
        const panel = probe.locator('[data-plugin-panel]')
        const title = panel.getByRole('heading', { name: '管理和配置你的插件', exact: true })
        const artwork = panel.locator('[data-plugin-empty-artwork]')
        const navigation = panel.getByRole('navigation', { name: '插件导航', exact: true })
        await title.waitFor()
        expect(await navigation.locator('[aria-current="page"]').count()).toBe(0)
        expect(await panel.locator('[data-plugin-detail]').count()).toBe(0)
        const dividers = await navigation.evaluate((element) => {
          const shell = element.parentElement!
          const workspace = shell.parentElement!
          const header = workspace.closest('[data-plugin-panel]')!.querySelector('[data-plugin-bar]')!
          return {
            workspaceTop: getComputedStyle(workspace).borderTopWidth,
            horizontal: getComputedStyle(header).borderBottomWidth,
            vertical: getComputedStyle(shell).borderInlineEndWidth,
          }
        })
        expect(dividers.workspaceTop).toBe('0px')
        expect(dividers.horizontal).toBe(dividers.vertical)
        const facts: string[] = []
        for (const [theme, label] of [['light', '浅色'], ['dark', '深色']] as const) {
          await openSettings(probe, 'zh')
          const settings = probe.getByRole('dialog', { name: '设置', exact: true })
          await settings.getByRole('button', { name: '通用设置', exact: true }).click()
          await settings.getByRole('button', { name: label, exact: true }).click()
          await probe.keyboard.press('Escape')
          await settings.waitFor({ state: 'hidden' })
          await probe.getByRole('button', { name: '插件', exact: true }).click()
          await expect.poll(() => artwork.getAttribute('data-color-scheme')).toBe(theme)
          const image = await artwork.evaluate(element => getComputedStyle(element).backgroundImage)
          expect(image).toContain(`plugin-manager-empty-${theme}-`)
          expect(await artwork.getAttribute('aria-hidden')).toBe('true')
          const assetUrl = image.slice(5, -2)
          const asset = await probe.request.get(assetUrl)
          expect(asset.status()).toBe(200)
          expect(await asset.text()).toContain('<svg')
          for (const width of [1280, 768]) {
            await probe.setViewportSize({ width, height: 800 })
            await title.waitFor()
            const geometry = await artwork.evaluate((element) => {
              const empty = element.parentElement!
              const heading = empty.querySelector('h2')!
              const hint = empty.querySelector('p')!
              const content = empty.parentElement!
              const artBounds = element.getBoundingClientRect()
              const titleBounds = heading.getBoundingClientRect()
              const hintBounds = hint.getBoundingClientRect()
              const bounds = empty.getBoundingClientRect()
              const contentBounds = content.getBoundingClientRect()
              const titleStyle = getComputedStyle(heading)
              const hintStyle = getComputedStyle(hint)
              return {
                artwork: [artBounds.width, artBounds.height],
                gaps: [titleBounds.top - artBounds.bottom, hintBounds.top - titleBounds.bottom],
                title: [titleStyle.fontSize, titleStyle.lineHeight, titleStyle.fontWeight],
                hint: [hintStyle.fontSize, hintStyle.lineHeight],
                offsetPercent: ((contentBounds.top + contentBounds.bottom - bounds.top - bounds.bottom) / 2) / contentBounds.height * 100,
                contained: hintBounds.left >= contentBounds.left && hintBounds.right <= contentBounds.right,
                wraps: hintBounds.height > Number.parseFloat(hintStyle.lineHeight),
                overflow: document.documentElement.scrollWidth > window.innerWidth,
              }
            })
            expect(geometry.artwork).toEqual([120, 120])
            expect(geometry.gaps).toEqual([12, 8])
            expect(geometry.title).toEqual(['16px', '24px', '500'])
            expect(geometry.hint).toEqual(['14px', '20px'])
            expect(geometry.offsetPercent).toBeCloseTo(8, 1)
            expect(geometry.contained).toBe(true)
            expect(geometry.overflow).toBe(false)
            facts.push(`${theme} ${width}px: 120px artwork; 12px / 8px gaps; 16px / 14px copy; 8% above center and contained`)
          }
        }
        await probe.setViewportSize({ width: 768, height: 260 })
        expect(await artwork.evaluate((element) => {
          const content = element.parentElement!.parentElement!
          return element.getBoundingClientRect().top - content.getBoundingClientRect().top >= 24
        })).toBe(true)
        const englishContext = await browser.newContext({ viewport: { width: 768, height: 800 }, locale: 'en-US' })
        try {
          const english = await englishContext.newPage()
          await english.goto(landingScaffold.authenticatedUrl, { waitUntil: 'load' })
          await english.getByRole('button', { name: 'Plugins', exact: true }).click()
          const englishTitle = english.getByRole('heading', { name: 'Manage and configure your plugins', exact: true })
          await englishTitle.waitFor()
          const hint = english.getByText('Configure official plugins; install and manage other plugins here.', { exact: true })
          expect(await hint.evaluate((element) => {
            const bounds = element.getBoundingClientRect()
            const content = element.parentElement!.parentElement!.getBoundingClientRect()
            return bounds.left >= content.left && bounds.right <= content.right
          })).toBe(true)
          expect(await english.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false)
        } finally {
          await englishContext.close()
        }
        await compareOrRefreshGolden(
          join(SNAPSHOT_DIR, 'empty-landing.expected.md'),
          `# Plugin workspace landing\n\n管理和配置你的插件\n在这里配置官方插件，安装和管理其他插件\n\n${facts.join('\n')}`,
          MODE,
        )
        await probe.setViewportSize({ width: 767, height: 800 })
        await expect.poll(() => title.isVisible()).toBe(false)
        expect(await navigation.isVisible()).toBe(true)
        await probe.setViewportSize({ width: 390, height: 800 })
        await navigation.getByRole('button', { name: '子智能体', exact: true }).click()
        await panel.locator('[data-plugin-item-detail="subagent"]').waitFor()
        expect(await navigation.isVisible()).toBe(false)
        await panel.getByRole('button', { name: '返回插件列表', exact: true }).click()
        expect(await navigation.isVisible()).toBe(true)
        await probe.setViewportSize({ width: 1280, height: 800 })
        await expect.poll(() => panel.locator('[data-plugin-item-detail="subagent"]').isVisible()).toBe(true)
        expect(await artwork.isVisible()).toBe(false)
        expect(consoleWatch.pageErrors).toEqual([])
      } finally {
        await context.close()
      }
    } finally {
      await landingScaffold.close()
    }
  })

  it('keeps plugin header actions on one line as the available width changes', async () => {
    const facts: string[] = []
    // A dedicated scaffold keeps the measured header deterministic: an install
    // task left by an earlier test swaps the toolbar's add control for the
    // view-installation button, which moves the wrap threshold.
    const headerScaffold = await launchWebScaffold()
    try {
      // Pin the extremes; at intermediate widths, the rendered font and locale
      // determine whether the two intrinsic items fit beside each other. Narrow
      // widths shrink the actions to icons before they wrap; the collapsed-bar case
      // pins those widths.
      const PINNED_PLACEMENT: Record<number, 'beside' | 'below'> = { 1680: 'beside', 1024: 'beside' }
      for (const language of ['en', 'zh'] as const) {
        const context = await browser.newContext({
          viewport: { width: 1680, height: 1000 }, locale: language === 'en' ? 'en-US' : ZH_BROWSER_LOCALE,
          reducedMotion: 'reduce',
        })
        try {
          const probe = await context.newPage()
          const consoleWatch = watchConsole(probe)
          await probe.goto(headerScaffold.authenticatedUrl, { waitUntil: 'load' })
          const title = language === 'en' ? 'Plugins' : '插件'
          await probe.getByRole('button', { name: title, exact: true }).click()
          const panel = probe.locator('[data-plugin-panel]')
          const header = panel.locator('[data-plugin-bar] > header')
          await header.getByRole('heading', { name: title, exact: true }).waitFor()
          await probe.evaluate(() => document.fonts.ready)
          const add = header.getByRole('button', { name: language === 'en' ? 'Add plugin' : '添加插件', exact: true })
          await expect.poll(() => add.isEnabled()).toBe(true)
          await add.focus()
          const measure = () => header.evaluate((element) => {
            const heading = element.firstElementChild!
            const actions = element.querySelector('[data-plugin-toolbar]')!
            const headingRect = heading.querySelector('h1')!.getBoundingClientRect()
            const actionRect = actions.getBoundingClientRect()
            const headerRect = element.getBoundingClientRect()
            const intrinsicHeading = heading.cloneNode(true) as HTMLElement
            intrinsicHeading.querySelectorAll('[data-plugin-header-part]').forEach((part) => {
              part.removeAttribute('data-plugin-header-part')
              part.removeAttribute('style')
            })
            Object.assign(intrinsicHeading.style, {
              display: 'block', position: 'absolute', width: 'max-content', maxWidth: 'none', visibility: 'hidden', pointerEvents: 'none',
            })
            element.append(intrinsicHeading)
            let intrinsicHeadingWidth: number
            try {
              intrinsicHeadingWidth = intrinsicHeading.getBoundingClientRect().width
            } finally {
              intrinsicHeading.remove()
            }
            const headerStyle = getComputedStyle(element)
            const contentWidth = headerRect.width - Number.parseFloat(headerStyle.paddingLeft) - Number.parseFloat(headerStyle.paddingRight)
            const fitsBeside = intrinsicHeadingWidth + actionRect.width + Number.parseFloat(headerStyle.columnGap) <= contentWidth + 1
            const range = document.createRange()
            const buttons = Array.from(actions.querySelectorAll('button'))
            const singleLine = buttons.every((button) => {
              const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT)
              const tops: number[] = []
              while (walker.nextNode()) {
                if (!walker.currentNode.textContent?.trim()) continue
                range.selectNodeContents(walker.currentNode)
                for (const rect of range.getClientRects()) tops.push(rect.top)
              }
              return tops.length === 0 || Math.max(...tops) - Math.min(...tops) < 1
            })
            return {
              singleLine, fitsBeside,
              diagnostic: {
                flexWrap: headerStyle.flexWrap,
                headingMaxWidth: getComputedStyle(heading).maxWidth,
                intrinsicHeadingWidth,
                headingWidth: headingRect.width,
                actionsWidth: actionRect.width,
                contentWidth,
                gap: Number.parseFloat(headerStyle.columnGap),
              },
              placement: actionRect.left >= headingRect.right - 1
                ? 'beside' as const
                : actionRect.top >= headingRect.bottom - 1 ? 'below' as const : 'overlapping' as const,
              contained: actionRect.left >= headerRect.left - 1 && actionRect.right <= headerRect.right + 1,
              focused: buttons.includes(document.activeElement as HTMLButtonElement),
            }
          })
          const validLayout = (layout: Awaited<ReturnType<typeof measure>>) =>
            layout.singleLine && layout.contained && layout.focused
            && layout.placement === (layout.fitsBeside ? 'beside' : 'below')
          for (const width of [1680, 768, 520, 440, 390, 430, 1024]) {
            await probe.setViewportSize({ width, height: 1000 })
            await expect.poll(async () => {
              const layout = await measure()
              return validLayout(layout) ? true : layout
            }, { message: `${language} ${width}px plugin header geometry` }).toBe(true)
            const { placement } = await measure()
            const pinned = PINNED_PLACEMENT[width]
            if (pinned !== undefined) expect(placement).toBe(pinned)
            facts.push(`${language} ${width}px: actions ${pinned === undefined ? 'beside or below (according to intrinsic fit)' : placement} the heading, single-line; contained; focus retained`)
          }
          await probe.setViewportSize({ width: 390, height: 1000 })
          await expect.poll(async () => validLayout(await measure())).toBe(true)
          const menuTrigger = header.getByRole('button', { name: language === 'en' ? 'Choose how to add a plugin' : '选择添加插件方式' })
          await menuTrigger.click()
          await probe.getByRole('menu').waitFor()
          await probe.keyboard.press('Escape')
          await expect.poll(() => probe.getByRole('menu').count()).toBe(0)
          expect(await menuTrigger.evaluate(element => element === document.activeElement)).toBe(true)
          expect(consoleWatch.pageErrors).toEqual([])
        } finally {
          await context.close()
        }
      }
      await compareOrRefreshGolden(
        join(SNAPSHOT_DIR, 'header-responsive.expected.md'),
        `# Plugin header responsive layout\n\n${facts.join('\n')}\n\nA forced no-wrap layout at 240px fails the same measured layout check in both locales; restoring wrap and 390px passes.\nAdd menu dismisses on Escape and returns focus in both locales.`,
        MODE,
      )
    } finally {
      await headerScaffold.close()
    }
  })

  it('uses icon actions before shrinking tabs and wraps only when both still cannot fit', async () => {
    const compactScaffold = await launchWebScaffold({
      profile: { packages: [], bundles: ['@deepseek-ai/dsh-experimental-plugin-market-bundle'] },
    })
    const context = await browser.newContext({ viewport: { width: 1280, height: 480 }, locale: 'en-US', reducedMotion: 'reduce' })
    try {
      const probe = await context.newPage()
      await probe.goto(compactScaffold.authenticatedUrl, { waitUntil: 'load' })
      await probe.getByRole('button', { name: 'Plugins', exact: true }).click()
      const panel = probe.locator('[data-plugin-panel]')
      const bar = panel.locator('[data-plugin-bar]')
      const refresh = bar.getByRole('button', { name: 'Refresh', exact: true })
      const add = bar.getByRole('button', { name: 'Add plugin', exact: true })
      await panel.locator('[data-plugin-package]').first().waitFor()
      await panel.locator('[data-mine-group="experimental"] button[aria-expanded]').click()
      await panel.getByRole('button', { name: 'Change requests & worktrees', exact: true }).click()
      const forge = panel.locator('[data-plugin-detail="@deepseek-ai/dsh-experimental-forge-bundle"]')
      await forge.waitFor()
      await forge.locator('[data-plugin-preview] img').waitFor()
      await bar.getByRole('tablist').waitFor()
      await add.focus()
      for (const [width, icons] of [
        [1280, false], [544, true],
        [390, true],
      ] as const) {
        await probe.setViewportSize({ width, height: 480 })
        await expect.poll(() => bar.evaluate((element) => {
          const tablist = element.querySelector('[role="tablist"]')!
          const toolbar = element.querySelector('[data-plugin-toolbar]')!
          const action = toolbar.querySelector('button')!
          const tabRect = tablist.getBoundingClientRect(), actionRect = action.getBoundingClientRect()
          return {
            icons: getComputedStyle(action.lastElementChild!).display === 'none',
            centered: Math.abs(tabRect.top + tabRect.height / 2 - actionRect.top - actionRect.height / 2) < 1,
          }
        }), { message: `workspace toolbar at ${width}px` }).toEqual({ icons, centered: true })
        expect(await add.evaluate(element => element === document.activeElement)).toBe(true)
        // The tabbed bar hides the title visually but keeps the page's heading for assistive technology.
        expect(await bar.getByRole('heading', { name: 'Plugins', level: 1, exact: true }).count()).toBe(1)
      }
      await probe.setViewportSize({ width: 390, height: 480 })
      const pointAt = async (target: Locator): Promise<void> => {
        const bounds = await target.boundingBox()
        if (bounds === null) throw new Error('Header control is not visible')
        await probe.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
      }
      await pointAt(refresh)
      await probe.getByRole('tooltip', { name: 'Refresh', exact: true }).waitFor()
      await pointAt(add)
      await probe.getByRole('tooltip', { name: 'Add plugin', exact: true }).waitFor()
      await bar.getByRole('button', { name: 'Choose how to add a plugin', exact: true }).click()
      await probe.getByRole('menu').waitFor()
      await probe.keyboard.press('Escape')
      await probe.getByRole('menu').waitFor({ state: 'hidden' })
      await add.click()
      await probe.getByRole('dialog').waitFor()
    } finally {
      await context.close()
      await compactScaffold.close()
    }
  })

  it('keeps the plugin page title and actions pinned while the cards scroll', async () => {
    await page.setViewportSize({ width: 1000, height: 480 })
    const panel = await openPluginsPanel()
    const body = panel.locator('[data-plugin-body]')
    try {
      await panel.locator('[data-plugin-package]').first().waitFor()
      const headerTop = () => panel.locator('[data-plugin-bar] > header').evaluate(element => element.getBoundingClientRect().top)
      const bar = panel.locator('[data-plugin-bar]')
      const barHeight = () => bar.evaluate(element => element.getBoundingClientRect().height)
      const resting = await headerTop()
      const restingHeight = await barHeight()
      const refreshButton = bar.getByRole('button', { name: '刷新', exact: true })
      const addButton = bar.getByRole('button', { name: '添加插件', exact: true })
      const restingActions = await Promise.all([refreshButton.boundingBox(), addButton.boundingBox()])
      expect(resting).toBe(await panel.evaluate(element => element.getBoundingClientRect().top))
      const restingBarBottom = await bar.evaluate(element => element.getBoundingClientRect().bottom)
      expect(await body.locator('[data-mine-group]').first().evaluate(element => element.getBoundingClientRect().top))
        .toBeGreaterThanOrEqual(restingBarBottom)
      expect(await body.locator(':scope > :nth-child(2)').evaluate(element => element.getBoundingClientRect().top))
        .toBeCloseTo(restingBarBottom, 1)
      const sidebarList = panel.locator('[data-mine-group]').first().locator('..')
      await sidebarList.evaluate((element) => { element.scrollTop = element.scrollHeight })
      const bottom = await sidebarList.evaluate(element => element.scrollTop)
      expect(bottom).toBeGreaterThan(100)
      expect(await headerTop()).toBe(resting)
      expect(await barHeight()).toBe(restingHeight)
      expect(await Promise.all([refreshButton.boundingBox(), addButton.boundingBox()])).toEqual(restingActions)
      await sidebarList.evaluate((element) => { element.scrollTop = 0 })
      await page.setViewportSize({ width: 1680, height: 480 })
      await expect.poll(() => panel.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        const barBounds = element.querySelector('[data-plugin-bar]')!.getBoundingClientRect()
        const bodyBounds = element.querySelector('[data-plugin-body]')!.getBoundingClientRect()
        return {
          left: Math.round(barBounds.left - bounds.left),
          right: Math.round(bounds.right - barBounds.right),
          gap: Math.round(bodyBounds.top - barBounds.top),
        }
      })).toEqual({ left: 0, right: 0, gap: 0 })
    } finally {
      await body.evaluate((element) => { element.scrollTop = 0 })
      await page.setViewportSize({ width: 1680, height: 1000 })
    }
  })

  it('keeps the default landing stable while the plugin sidebar loads', async () => {
    const facts: string[] = []
    let aria = ''
    for (const width of [1680, 1000]) {
      const context = await browser.newContext({ viewport: { width, height: 1000 }, locale: ZH_BROWSER_LOCALE })
      const release = Promise.withResolvers<undefined>()
      const listBundles = scaffold.ctx.pluginManager.listBundles.bind(scaffold.ctx.pluginManager)
      const reads: ReturnType<typeof listBundles>[] = []
      const spy = vi.spyOn(scaffold.ctx.pluginManager, 'listBundles').mockImplementation((...args) => {
        const read = release.promise.then(() => listBundles(...args))
        reads.push(read)
        return read
      })
      try {
        const probe = await context.newPage()
        const consoleWatch = watchConsole(probe)
        await probe.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
        await probe.waitForSelector('[class*="frame"]', { timeout: 30_000 })
        await probe.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click()
        await expect.poll(() => spy.mock.calls.length, { timeout: 10_000 }).toBeGreaterThan(0)
        const panel = probe.locator('[data-plugin-panel]')
        const navigation = panel.getByRole('navigation', { name: '插件导航', exact: true })
        const skeleton = navigation.getByRole('status', { name: '正在读取插件…', exact: true })
        await skeleton.waitFor()
        await probe.evaluate(() => document.fonts.ready)
        expect(await panel.locator('[data-plugin-loading]').count()).toBe(0)
        const artwork = panel.locator('[data-plugin-empty-artwork]')
        const welcome = panel.getByRole('heading', { name: '管理和配置你的插件', exact: true })
        const hint = panel.getByText('在这里配置官方插件，安装和管理其他插件', { exact: true })
        await artwork.waitFor({ state: 'visible' })
        expect(await welcome.isVisible()).toBe(true)
        expect(await hint.isVisible()).toBe(true)
        const welcomeNode = await welcome.elementHandle()
        const artworkNode = await artwork.elementHandle()
        if (welcomeNode === null || artworkNode === null) throw new Error('Default plugin landing is missing')
        expect(await panel.getAttribute('aria-busy')).toBe('true')
        const actions = panel.locator('[data-plugin-bar] > header > div:last-child button')
        expect(await actions.count()).toBe(3)
        for (const action of await actions.all()) expect(await action.isDisabled()).toBe(true)
        const loadingAria = await captureStableAria(probe, '[data-plugin-panel]', scaffold.workspaceCwd)
        if (aria === '') aria = loadingAria
        else expect(loadingAria).toBe(aria)

        const measureLanding = () => panel.evaluate((element) => {
          const rect = (node: Element | null | undefined) => {
            if (node === null || node === undefined) throw new Error('Missing plugin landing layout element')
            const { x, y, width, height } = node.getBoundingClientRect()
            return { x, y, width, height }
          }
          const artwork = element.querySelector('[data-plugin-empty-artwork]')
          const empty = artwork?.parentElement
          return {
            pageHeader: rect(element.querySelector('[data-plugin-bar] > header')),
            welcome: rect(empty),
            artwork: rect(artwork),
            title: rect(empty?.querySelector('h2')),
            hint: rect(empty?.querySelector('p')),
          }
        })
        const loading = await measureLanding()
        expect([loading.artwork.width, loading.artwork.height]).toEqual([120, 120])
        const motion = await skeleton.evaluate(element => element.getAnimations({ subtree: true }).map(animation => ({
          duration: animation.effect?.getTiming().duration,
          opacityOnly: animation.effect instanceof KeyframeEffect
            && animation.effect.getKeyframes().every(frame => frame.opacity !== undefined && frame.transform === undefined),
        })))
        expect(motion.length).toBeGreaterThan(0)
        expect(motion.every(animation => animation.duration === 2000 && animation.opacityOnly)).toBe(true)
        await probe.emulateMedia({ reducedMotion: 'reduce' })
        await expect.poll(() => skeleton.evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0)
        await probe.emulateMedia({ reducedMotion: 'no-preference', colorScheme: null })

        release.resolve(undefined)
        await skeleton.waitFor({ state: 'detached' })
        expect(await panel.getAttribute('aria-busy')).toBe('false')
        for (const action of await actions.all()) expect(await action.isDisabled()).toBe(false)
        const basic = panel.locator('[data-mine-group="builtin"]')
        await basic.locator('[data-plugin-item]').first().waitFor()
        expect(await panel.locator('[data-plugin-detail], [data-plugin-item-detail], [data-plugin-loading]').count()).toBe(0)
        expect(await navigation.locator('[aria-current="page"]').count()).toBe(0)
        expect(await welcome.isVisible()).toBe(true)
        expect(await artwork.isVisible()).toBe(true)
        expect(await hint.isVisible()).toBe(true)
        expect(await welcome.evaluate((element, original) => element === original, welcomeNode)).toBe(true)
        expect(await artwork.evaluate((element, original) => element === original, artworkNode)).toBe(true)
        const loaded = await measureLanding()
        expect(await basic.locator('[data-plugin-item]').count()).toBe(cuaSupported ? 5 : 4)
        const compare = (name: string, a: typeof loading.pageHeader, b: typeof loaded.pageHeader, axes: readonly (keyof typeof a)[] = ['x', 'y', 'width', 'height']) => {
          for (const axis of axes) {
            expect(Math.abs(a[axis] - b[axis]), `${width}px ${name}.${axis}: loading=${a[axis]}, loaded=${b[axis]}`).toBeLessThanOrEqual(0.5)
          }
        }
        compare('pageHeader', loading.pageHeader, loaded.pageHeader)
        compare('welcome', loading.welcome, loaded.welcome)
        compare('artwork', loading.artwork, loaded.artwork)
        compare('title', loading.title, loaded.title)
        compare('hint', loading.hint, loaded.hint)
        await welcomeNode.dispose()
        await artworkNode.dispose()
        facts.push(`${width}px: page header and welcome artwork, title, and hint retain their bounds within 0.5px and DOM identity`)
        expect(consoleWatch.pageErrors).toEqual([])
      } finally {
        release.resolve(undefined)
        spy.mockRestore()
        try {
          await context.close()
        } finally {
          await Promise.allSettled(reads)
        }
      }
    }
    await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'loading.expected.md'), [
      aria, '', ...facts,
      'Loading: header actions disabled; sidebar skeleton announces loading; the default welcome is visible without a detail skeleton',
      'Loaded: sidebar skeleton removed; header actions enabled; no automatic selection; the same welcome remains',
      'Motion: sidebar opacity-only pulses, 2000ms; reduced motion stops sidebar pulses',
    ].join('\n'), MODE)
  })

  it('keeps an incomplete inventory below the sidebar groups and reports failed retries by toast', async () => {
    const probe = await browser.newPage({ viewport: { width: 1280, height: 860 }, locale: ZH_BROWSER_LOCALE })
    const spy = vi.spyOn(scaffold.ctx.pluginManager, 'listBundles').mockRejectedValue(new Error('Inventory unavailable'))
    try {
      await probe.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await probe.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click()
      const panel = probe.locator('[data-plugin-panel]')
      const list = panel.locator('[data-plugin-scroll-list]')
      const error = list.getByRole('alert')
      await error.waitFor()
      expect(await error.textContent()).toBe('未能加载全部插件')
      expect(await list.evaluate(element => element.lastElementChild?.contains(element.querySelector('[role="alert"]')))).toBe(true)
      const retry = list.getByRole('button', { name: '重试', exact: true })
      await retry.scrollIntoViewIfNeeded()
      const notice = list.locator(':scope > :last-child')
      expect(await notice.locator('svg').count()).toBe(0)
      expect(await error.evaluate(element => getComputedStyle(element).fontSize)).toBe('12px')
      expect(await error.evaluate(element => element.clientHeight <= parseFloat(getComputedStyle(element).lineHeight))).toBe(true)
      const width = await retry.evaluate(button => button.getBoundingClientRect().width)
      const release = Promise.withResolvers<undefined>()
      spy.mockImplementationOnce(async () => {
        await release.promise
        throw new Error('Inventory still unavailable')
      })
      try {
        await retry.click()
        await retry.locator('[data-state="ongoing"]').waitFor()
        expect(await retry.isDisabled()).toBe(true)
        expect(await retry.evaluate(button => button.getBoundingClientRect().width)).toBe(width)
      } finally {
        release.resolve(undefined)
      }
      const toast = probe.locator('body > [role="alert"]').getByText('刷新失败，请重试', { exact: true })
      await toast.waitFor()
      await error.waitFor()
      expect(await retry.isEnabled()).toBe(true)
      expect(await toast.count()).toBe(1)
      expect(await panel.getByText('刷新失败，请重试', { exact: true }).count()).toBe(0)
      await probe.setViewportSize({ width: 390, height: 844 })
      const drawer = probe.locator('[data-sidebar-drawer]')
      await drawer.waitFor()
      if (await drawer.getAttribute('data-sidebar-collapsed') === null) await probe.keyboard.press('Escape')
      await expect.poll(() => drawer.getAttribute('data-sidebar-collapsed')).not.toBeNull()
      await retry.click({ trial: true })
      expect(await list.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
      await toast.waitFor({ state: 'hidden' })
      spy.mockRestore()
      await retry.click()
      await list.getByRole('button', { name: '@fixture/bundle', exact: true }).waitFor()
      await error.waitFor({ state: 'detached' })
      expect(await toast.count()).toBe(0)
    } finally {
      spy.mockRestore()
      await probe.close()
    }
  })

  it('delays refresh hints and keeps cards through manual refresh, failure, and retry', async () => {
    const context = await browser.newContext({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    const listBundles = scaffold.ctx.pluginManager.listBundles.bind(scaffold.ctx.pluginManager)
    const reads: ReturnType<typeof listBundles>[] = []
    try {
      const probe = await context.newPage()
      const consoleWatch = watchConsole(probe)
      onTestFailed(() => saveFailureShot(probe, 'web-e2e-plugin-manager-refresh'))
      await probe.clock.install()
      await probe.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await probe.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click()
      const panel = probe.locator('[data-plugin-panel]')
      const refresh = panel.getByRole('button', { name: '刷新', exact: true })
      const add = panel.getByRole('button', { name: '添加插件', exact: true })
      await panel.getByRole('button', { name: '@fixture/bundle', exact: true }).waitFor()
      await expect.poll(() => refresh.isEnabled()).toBe(true)
      await probe.evaluate(() => document.fonts.ready)
      const cards = panel.locator('[data-plugin-package], [data-plugin-item]')
      const cardText = await cards.allTextContents()
      expect(cardText.length).toBeGreaterThan(0)
      const tooltip = probe.getByRole('tooltip').filter({ hasText: '刷新' })
      const trace: string[] = []
      const recordRefresh = async (phase: string) => {
        trace.push(phase, await refresh.ariaSnapshot(), JSON.stringify({
          busy: await panel.getAttribute('aria-busy'),
          spinners: await refresh.locator('[data-state="ongoing"]').count(),
          cardsKept: await cards.count() === cardText.length,
          skeletons: await panel.locator('[data-plugin-loading]').count(),
          alerts: await panel.getByRole('alert').allTextContents(),
          retry: await panel.getByRole('button', { name: '重试', exact: true }).count(),
          toasts: await probe.locator('body > [role="alert"]').allTextContents(),
        }))
      }
      const bounds = await refresh.boundingBox()
      if (bounds === null) throw new Error('Refresh button has no visible bounds')
      await probe.clock.pauseAt(await probe.evaluate(() => Date.now() + 1000))
      try {
        await probe.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
        await probe.clock.runFor(499)
        expect(await tooltip.count()).toBe(0)
        trace.push(`Hover at 499ms: ${await tooltip.count()} tooltips`)
        await probe.clock.runFor(1)
        await tooltip.waitFor()
        trace.push('Hover at 500ms:', await tooltip.ariaSnapshot())
        await probe.mouse.move(0, 999)
        await tooltip.waitFor({ state: 'detached' })

        await add.focus()
        await probe.keyboard.press('Shift+Tab')
        expect(await refresh.evaluate(element => element === document.activeElement)).toBe(true)
        await probe.clock.runFor(499)
        expect(await tooltip.count()).toBe(0)
        trace.push(`Focus at 499ms: ${await tooltip.count()} tooltips`)
        await probe.clock.runFor(1)
        await tooltip.waitFor()
        trace.push('Focus at 500ms:', await tooltip.ariaSnapshot())
        await probe.keyboard.press('Tab')
        await tooltip.waitFor({ state: 'detached' })
      } finally {
        await probe.clock.resume()
      }

      await probe.clock.pauseAt(await probe.evaluate(() => Date.now() + 1000))
      const spy = vi.spyOn(scaffold.ctx.pluginManager, 'listBundles')
      try {
        {
          // One failure round exercises the full path: kept cards and spinner while pending,
          // then the failure toast with no inline error over the stale cards. Success and retry
          // outcomes are the store's deterministic concern, covered by manager-store.client.spec.ts.
          const outcome = 'failure' as const
          const release = Promise.withResolvers<undefined>()
          const called = spy.mock.calls.length
          spy.mockImplementationOnce(() => {
            const read = release.promise.then(() => { throw new Error('Fixture plugin refresh failed') })
            reads.push(read)
            return read
          })
          try {
            await refresh.click()
            await expect.poll(() => spy.mock.calls.length).toBeGreaterThan(called)
            expect(await refresh.isDisabled()).toBe(true)
            expect(await refresh.getAttribute('aria-busy')).toBe('true')
            expect(await panel.getAttribute('aria-busy')).toBe('true')
            const spinner = refresh.locator('[data-state="ongoing"]')
            await spinner.waitFor()
            expect(await spinner.evaluate(element => element.getAnimations({ subtree: true }).length)).toBeGreaterThan(0)
            expect(await cards.allTextContents()).toEqual(cardText)
            expect(await panel.locator('[data-plugin-loading]').count()).toBe(0)
            expect(await tooltip.count()).toBe(0)
            expect(await panel.getByRole('alert').count()).toBe(0)
            expect(await probe.locator('body > [role="alert"]').count()).toBe(0)
            await recordRefresh(`${outcome}: pending`)

            release.resolve(undefined)
            await probe.clock.runFor(400)
            await expect.poll(() => refresh.isEnabled()).toBe(true)
            expect(await refresh.getAttribute('aria-busy')).toBe('false')
            expect(await panel.getAttribute('aria-busy')).toBe('false')
            expect(await spinner.count()).toBe(0)
            expect(await cards.allTextContents()).toEqual(cardText)
            expect(await panel.locator('[data-plugin-loading]').count()).toBe(0)
            expect(await panel.getByRole('alert').count()).toBe(0)
            expect(await panel.getByRole('button', { name: '重试', exact: true }).count()).toBe(0)
            const toasts = probe.locator('body > [role="alert"]')
            await expect.poll(() => toasts.allTextContents()).toEqual(['刷新失败，请重试'])
            await recordRefresh(`${outcome}: settled`)
          } finally {
            release.resolve(undefined)
          }
        }
      } finally {
        spy.mockRestore()
        await probe.clock.resume()
      }
      await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'refresh.expected.md'), trace.join('\n'), MODE)
      expect(consoleWatch.pageErrors).toEqual([])
      expect(consoleWatch.warnings).toEqual([])
    } finally {
      try {
        await context.close()
      } finally {
        await Promise.allSettled(reads)
      }
    }
  })

  it('keeps touch actions direct before keyboard focus and mouse hover', async () => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 }, locale: ZH_BROWSER_LOCALE,
    })
    try {
      const probe = await context.newPage()
      const input = await context.newCDPSession(probe)
      // Native touch input preserves desktop hover capability for mixed-input devices.
      const tap = async (target: Locator): Promise<void> => {
        await target.scrollIntoViewIfNeeded()
        // Wait in Node time so stability polling works even while probe.clock is paused.
        let previous: string | undefined
        await expect.poll(async () => {
          const box = await target.boundingBox()
          const current = box === null ? undefined : `${box.x},${box.y},${box.width},${box.height}`
          const settled = current !== undefined && current === previous
          previous = current
          return settled
        }).toBe(true)
        const bounds = await target.boundingBox()
        if (bounds === null) throw new Error('Touch target is not visible')
        await input.send('Input.dispatchTouchEvent', {
          type: 'touchStart', touchPoints: [{ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }],
        })
        await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      }
      const consoleWatch = watchConsole(probe)
      onTestFailed(() => saveFailureShot(probe, 'web-e2e-touch-tooltips'))
      await probe.clock.install()
      await probe.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await probe.getByRole('button', { name: '插件', exact: true }).click()
      const panel = probe.locator('[data-plugin-panel]')
      const refresh = panel.getByRole('button', { name: '刷新', exact: true })
      await expect.poll(() => refresh.isEnabled()).toBe(true)
      await probe.setViewportSize({ width: 390, height: 844 })
      await probe.evaluate(() => document.fonts.ready)
      const calls = vi.spyOn(scaffold.ctx.pluginManager, 'listBundles')
      try {
        await tap(refresh)
        await expect.poll(() => calls.mock.calls.length).toBe(1)
        await expect.poll(() => refresh.isEnabled()).toBe(true)
      } finally {
        calls.mockRestore()
      }
      await probe.clock.pauseAt(await probe.evaluate(() => Date.now() + 1000))
      await probe.clock.runFor(500)
      expect(await probe.getByRole('tooltip').count()).toBe(0)
      const facts = ['Touch refresh: one refresh request; no tooltip']

      await probe.keyboard.press('Tab')
      await refresh.focus()
      await probe.clock.runFor(500)
      await probe.getByRole('tooltip').filter({ hasText: '刷新' }).waitFor()
      facts.push('Keyboard focus after touch: refresh tooltip visible')
      await probe.keyboard.press('Tab')
      expect(await probe.evaluate(() => matchMedia('(any-hover: hover)').matches)).toBe(true)
      await refresh.hover()
      await probe.clock.runFor(500)
      await probe.getByRole('tooltip').filter({ hasText: '刷新' }).waitFor()
      facts.push('Mouse hover after touch: refresh tooltip visible')
      await probe.mouse.move(0, 843)
      // Tab moved focus to the icon-only Add plugin button, whose focus tooltip stays; the hovered ones leave.
      expect(await probe.getByRole('tooltip').filter({ hasText: '刷新' }).count()).toBe(0)
      await input.detach()
      await probe.clock.resume()
      await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'touch-tooltips.expected.md'),
        ['# Touch tooltips', '', ...facts].join('\n'), MODE)
      expect(consoleWatch.pageErrors).toEqual([])
    } finally {
      await context.close()
    }
  })

  it('starts with an unavailable selected bundle and lets the user clear its error', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-manager-missing-bundle'))
    const panel = await openPluginsPanel()
    await panel.getByRole('button', { name: '@fixture/missing-bundle', exact: true }).click()
    const toggle = panel.locator('[data-plugin-detail="@fixture/missing-bundle"]').getByRole('switch', { name: '启用 @fixture/missing-bundle', exact: true })
    expect(await toggle.getAttribute('aria-checked')).toBe('true')
    expect(await toggle.isDisabled()).toBe(false)
    const notice = panel.locator('[data-package-error="operation-error"]')
    await notice.getByText('无法读取或解析此插件', { exact: true }).waitFor({ timeout: 10_000 })
    expect(await notice.locator('details').getAttribute('open')).toBeNull()
    expect(await notice.getByText(/cannot resolve profile bundle/).isVisible()).toBe(false)
    expect((await scaffold.ctx.pluginManager.listBundles()).find(row => row.name === '@fixture/missing-bundle'))
      .toMatchObject({ enabled: true, installed: false, removable: true, error: { code: 'operation-error' }, rows: [] })
    await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'missing-bundle.expected.md'),
      await captureStableAria(page, '[data-plugin-detail]', scaffold.workspaceCwd, {
        replacements: [[JSON.stringify(join(scaffold.harnessHome, 'profiles', 'scaffold')).slice(1, -1), '{{home}}/profiles/scaffold']],
      }), MODE)
    const disclosure = notice.locator('summary')
    await disclosure.focus()
    await page.keyboard.press('Enter')
    await expect.poll(() => notice.locator('details').getAttribute('open')).toBe('')
    await notice.getByText(/cannot resolve profile bundle/).waitFor()
    await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'missing-bundle-expanded.expected.md'),
      await captureStableAria(page, '[data-plugin-detail]', scaffold.workspaceCwd, {
        replacements: [[JSON.stringify(join(scaffold.harnessHome, 'profiles', 'scaffold')).slice(1, -1), '{{home}}/profiles/scaffold']],
      }), MODE)
    const viewport = page.viewportSize()
    const sidebarCollapsed = await page.locator('[data-sidebar-collapsed]').count() > 0
    try {
      for (const [scheme, width] of [['light', 1680], ['dark', 1680], ['dark', 390], ['light', 390]] as const) {
        await page.emulateMedia({ colorScheme: scheme })
        await page.setViewportSize({ width, height: 850 })
        if (width === 390) {
          const drawer = page.locator('[data-sidebar-drawer]')
          await drawer.waitFor()
          if (await drawer.getAttribute('data-sidebar-collapsed') === null) await page.keyboard.press('Escape')
          await expect.poll(() => drawer.getAttribute('data-sidebar-collapsed')).not.toBeNull()
          await expect.poll(() => drawer.evaluate(element => element.getAnimations({ subtree: true })
            .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
            .every(animation => animation.playState !== 'running'))).toBe(true)
        }
        await expect.poll(() => notice.isVisible()).toBe(true)
        const geometry = await notice.evaluate((element) => {
          const bounds = element.getBoundingClientRect()
          const details = element.querySelector('details') as HTMLDetailsElement
          return { left: bounds.left, right: bounds.right, viewport: innerWidth,
            width: details.clientWidth, scrollWidth: details.scrollWidth }
        })
        expect(geometry.left).toBeGreaterThanOrEqual(0)
        expect(geometry.right).toBeLessThanOrEqual(geometry.viewport)
        expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width)
        if (MODE === 'refresh') await page.screenshot({ path: fileURLToPath(new URL(
          `../../../.artifacts/plugin-error-${scheme}-${width}.png`, import.meta.url,
        )) })
      }
    } finally {
      await page.emulateMedia({ colorScheme: null })
      if (viewport !== null) await page.setViewportSize(viewport)
      await expect.poll(async () => await page.locator('[data-sidebar-collapsed]').count() > 0).toBe(sidebarCollapsed)
    }
    await disclosure.focus()
    await page.keyboard.press('Space')
    await expect.poll(() => notice.locator('details').getAttribute('open')).toBeNull()
    expect(await notice.getByText(/cannot resolve profile bundle/).isVisible()).toBe(false)
    await toggle.click()
    await expect.poll(async () => (JSON.parse(await homeFile('profiles', 'scaffold', 'package.json')) as {
      dsh: { profile: { bundles: string[] } }
    }).dsh.profile.bundles, { timeout: 10_000 }).toEqual(SCAFFOLD_BUNDLES)
    await expect.poll(() => panel.getByText(/cannot resolve profile bundle/).count(), { timeout: 10_000 }).toBe(0)
    expect((await scaffold.ctx.pluginManager.listBundles()).some(row => row.name === '@fixture/missing-bundle')).toBe(false)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('lists installed bundles as navigation without quick switches', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-manager-list'))
    const panel = await openPluginsPanel()

    await panel.getByRole('button', { name: '@fixture/bundle', exact: true }).waitFor({ timeout: 20_000 })
    const card = panel.locator('[data-plugin-package="@fixture/bundle"]')
    expect(await card.getByRole('switch').count()).toBe(0)
    const open = card.getByRole('button', { name: '@fixture/bundle', exact: true })
    await open.hover()
    const hoverRadius = await open.evaluate(element => getComputedStyle(element).borderRadius)
    await open.focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Shift+Tab')
    expect(await open.evaluate(element => element.matches(':focus-visible'))).toBe(true)
    const focusRing = await open.evaluate((element) => {
      const style = getComputedStyle(element)
      return {
        radius: style.borderRadius,
        outlineStyle: style.outlineStyle,
        outlineWidth: Number.parseFloat(style.outlineWidth),
      }
    })
    expect(focusRing.radius).toBe(hoverRadius)
    expect(focusRing.outlineStyle).toBe('solid')
    expect(focusRing.outlineWidth).toBeGreaterThan(0)
    expect(await panel.locator('[data-mine-group="builtin"] [data-plugin-item="ui-cua"]').count())
      .toBe(cuaSupported ? 1 : 0)
    // Profile bundles stay in Installed; configuration pages and offered bundles have their own groups.
    expect(await panel.locator('[data-mine-group="installed"] [data-plugin-package]').count()).toBe(2)
    expect(await panel.locator('[data-mine-group="builtin"] [data-plugin-item]').count()).toBe(cuaSupported ? 5 : 4)
    expect(await panel.locator('[data-plugin-package="@deepseek-ai/dsh-experimental-inspector"]').count()).toBe(0)
    expect(await panel.locator('[data-plugin-package="@deepseek-ai/dsh-experimental-voice-input-bundle"]').getByRole('switch').count()).toBe(0)
    expect(await panel.locator('[data-plugin-package="@deepseek-ai/dsh-experimental-plugin-market-bundle"]').getByRole('switch').count()).toBe(0)
    expect(await panel.getByRole('switch', { name: '启用 开发者工具', exact: true }).count()).toBe(0)
    expect(await panel.getByText(/Cordis|Chrome DevTools/).count()).toBe(0)
    const experimental = panel.locator('[data-mine-group="experimental"]')
    expect(await experimental.locator('[data-plugin-package="@deepseek-ai/dsh-experimental-liveshare"]').count()).toBe(0)
    const expand = experimental.locator('button[aria-expanded]')
    await expand.click()
    await panel.getByRole('button', { name: '开发者工具', exact: true }).click()
    await panel.getByText(experimentalBundleDescription('inspector-profile', 'zh'), { exact: true }).waitFor()
    const bundles = await scaffold.ctx.pluginManager.listBundles()
    expect(bundles.some(bundle => bundle.name === '@deepseek-ai/dsh-experimental-terminal-bundle')).toBe(true)
    expect(await experimental.locator('[data-plugin-package="@deepseek-ai/dsh-experimental-terminal-bundle"]').getByRole('switch').count()).toBe(0)
    await compareOrRefreshGolden(TERMINAL_EXPECTED, await captureStableAria(
      page, '[data-mine-group="experimental"] [data-plugin-package="@deepseek-ai/dsh-experimental-terminal-bundle"]', scaffold.workspaceCwd,
    ), MODE)
    // Web omits Desktop Office preview even when its Host ships the bundle, and omits LiveShare until its rows run.
    expect(await panel.locator('[data-plugin-package="@deepseek-ai/dsh-office-frame-forwarding-bundle"]').count()).toBe(0)
    expect(await experimental.locator('[data-plugin-package="@deepseek-ai/dsh-experimental-liveshare"]').count()).toBe(0)
    expect(await experimental.locator('[data-plugin-package]').count())
      .toBe(bundles.filter(bundle => !HIDDEN_BUNDLES.has(bundle.name)
        && bundle.name !== '@deepseek-ai/dsh-experimental-liveshare' && bundle.name !== '@deepseek-ai/dsh-office-frame-forwarding-bundle'
        && bundle.official && (bundle.listedByDefault !== false || bundle.enabled || bundle.installed)).length)
    expect(bundles.find(bundle => bundle.name === '@deepseek-ai/dsh-cua-bundle'))
      .toBeUndefined()
    expect(await experimental.locator('[data-plugin-item="ui-cua"]').count()).toBe(0)
    const search = '@deepseek-ai/dsh-experimental-session-search'
    expect(bundles.find(bundle => bundle.name === search))
      .toMatchObject({ enabled: false, optional: true, availability: 'installation' })
    const rows = await experimental.locator('[data-plugin-package]').all()
    expect(await Promise.all(rows.map(async row => [
      await row.getAttribute('data-plugin-package'),
      await row.getAttribute('data-enabled'),
    ]))).toEqual([
      ['@deepseek-ai/dsh-experimental-voice-input-bundle', 'false'],
      ['@deepseek-ai/dsh-read-aloud-bundle', 'false'],
      ['@deepseek-ai/dsh-experimental-plugin-market-bundle', 'false'],
      ['@deepseek-ai/dsh-experimental-auto-review', 'false'],
      ['@deepseek-ai/dsh-experimental-forge-bundle', 'false'],
      ['@deepseek-ai/dsh-client-ui-connectors', 'false'],
      ['@deepseek-ai/dsh-experimental-inspector-profile', 'false'],
      ['@deepseek-ai/dsh-timeline', 'false'],
      ['@deepseek-ai/dsh-experimental-terminal-bundle', 'false'],
      ['@deepseek-ai/dsh-experimental-cot-translation-bundle', 'false'],
      [search, 'false'],
      ['@deepseek-ai/dsh-experimental-session-titles-bundle', 'false'],
      ['@deepseek-ai/dsh-experimental-badge-skill-bundle', 'false'],
      ['@deepseek-ai/dsh-session-auto-resume', 'false'],
      ['@deepseek-ai/dsh-subagent-codex', 'false'],
      ['@deepseek-ai/dsh-subagent-claude-code', 'false'],
    ])
    expect(await panel.locator('[data-mine-group="installed"] [data-plugin-package]').count()).toBe(2)
    await expand.click()
    // A bundle that is off still shows the rows its patch declares, without switches.
    await panel.getByRole('button', { name: '@fixture/bundle', exact: true }).click()
    await panel.locator('[data-plugin-row]', { hasText: 'fixture-row' }).waitFor({ timeout: 10_000 })
    expect(await panel.getByRole('switch', { name: '启用组件 @fixture/bundle' }).count()).toBe(0)
    await panel.getByRole('button', { name: '更多', exact: true }).waitFor({ timeout: 5_000 })
    const more = panel.getByRole('button', { name: '更多', exact: true })
    await more.click()
    const uninstall = page.getByRole('menuitem', { name: '卸载', exact: true })
    await uninstall.waitFor()
    expect(await more.getAttribute('aria-expanded')).toBe('true')
    await page.keyboard.press('Escape')
    await expect.poll(() => more.getAttribute('aria-expanded')).toBe('false')
    await more.click()
    await uninstall.waitFor()
    if (MODE === 'refresh') await page.screenshot({ path: fileURLToPath(new URL('../../../.artifacts/plugin-more-uninstall.png', import.meta.url)) })
    await uninstall.click()
    const confirm = page.getByRole('dialog', { name: '卸载「@fixture/bundle」？', exact: true })
    await confirm.waitFor()
    await confirm.getByRole('button', { name: '取消', exact: true }).click()
    await confirm.waitFor({ state: 'hidden' })
    expect(await panel.locator('[data-plugin-package="@fixture/bundle"]').count()).toBe(1)

    await panel.getByRole('button', { name: '子智能体', exact: true }).click()
    await expect.poll(() => panel.getByRole('button', { name: '更多', exact: true }).count(), { timeout: 5_000 }).toBe(0)
    await panel.getByRole('button', { name: '@fixture/bundle', exact: true }).click()

    const snapshot = await captureStableAria(
      page, '[data-plugin-panel]', scaffold.workspaceCwd, { replacements: [[FIXTURE_PLUGINS, '{{fixtures}}']] },
    )
    await compareOrRefreshGolden(MANAGER_EXPECTED, snapshot, MODE)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('keeps More and its uninstall menu usable in dark and narrow detail views', async () => {
    const viewport = page.viewportSize()
    const sidebarCollapsed = await page.locator('[data-sidebar-collapsed]').count() > 0
    const theme = async (label: '浅色' | '深色') => {
      await openSettings(page, 'zh')
      const settings = page.getByRole('dialog', { name: '设置', exact: true })
      await settings.getByRole('button', { name: '通用设置', exact: true }).click()
      await settings.getByRole('button', { name: label, exact: true }).click()
      await closeSettings()
    }
    onTestFinished(async () => {
      if (viewport !== null) await page.setViewportSize(viewport)
      await settleResponsiveLayout(page)
      expect(await page.locator('[data-sidebar-collapsed]').count() > 0).toBe(sidebarCollapsed)
      await theme('浅色')
    })
    await theme('深色')
    const panel = await openPluginsPanel()
    await panel.getByRole('button', { name: '@fixture/bundle', exact: true }).click()
    for (const width of [1680, 390]) {
      await page.setViewportSize({ width, height: 850 })
      if (width === 390) {
        const drawer = page.locator('[data-sidebar-drawer]')
        await drawer.waitFor()
        if (await drawer.getAttribute('data-sidebar-collapsed') === null) await page.keyboard.press('Escape')
        await expect.poll(() => drawer.getAttribute('data-sidebar-collapsed')).not.toBeNull()
        await expect.poll(() => drawer.evaluate(element => element.getAnimations({ subtree: true })
          .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
          .every(animation => animation.playState !== 'running'))).toBe(true)
      }
      const more = panel.getByRole('button', { name: '更多', exact: true })
      await more.click()
      const menu = page.getByRole('menu')
      await menu.waitFor()
      const trigger = await more.boundingBox()
      const bounds = await menu.boundingBox()
      expect((trigger?.x ?? -1) >= 0 && (trigger?.x ?? 0) + (trigger?.width ?? 0) <= width).toBe(true)
      expect(bounds?.y).toBeGreaterThanOrEqual((trigger?.y ?? 0) + (trigger?.height ?? 0) - 1)
      expect(bounds).not.toBeNull()
      expect((bounds?.x ?? -1) >= 0 && (bounds?.x ?? 0) + (bounds?.width ?? 0) <= width).toBe(true)
      expect(await menu.getByRole('menuitem', { name: '卸载', exact: true }).count()).toBe(1)
      if (MODE === 'refresh') await page.screenshot({ path: fileURLToPath(new URL(`../../../.artifacts/plugin-more-dark-${width}.png`, import.meta.url)) })
      await panel.getByRole('heading', { level: 1, name: '插件', exact: true }).click()
      await menu.waitFor({ state: 'detached' })
      expect(await more.getAttribute('aria-expanded')).toBe('false')
    }
  })

  it('authenticates Timeline edits and withdraws the channel when the plugin unloads', async () => {
    const timeline = await launchWebScaffold({
      profile: { packages: [], bundles: ['@deepseek-ai/dsh-timeline'] },
    })
    try {
      const request = (method: string, payload: object | string): RequestInit => ({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId: 'timeline-test', method, payload }),
      })
      const anonymous = await fetch(new URL('/timeline/edit', timeline.baseUrl), request('edit', {}))
      expect(anonymous.status).toBe(401)
      expect(anonymous.headers.get('cache-control')).toBe('no-store')
      const locale = await timeline.hostFetch('/timeline/locale', request('locale', 'en'))
      expect(locale.status).toBe(200)
      expect(await locale.json()).toMatchObject({ result: { ok: true, value: null } })
      const edit = () => timeline.hostFetch('/timeline/edit', request('edit', {}))
      const response = await edit()
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({
        type: 'server-response',
        rpcId: 'timeline-test',
        result: { ok: false, error: { code: 'timeline/request-failed' } },
      })
      const sessionId = await seedSession(timeline, await readFile(
        new URL('../../../snapshots/session/timeline-plan/session.v4.jsonl', import.meta.url), 'utf8',
      ), 'timeline-edit-target')
      const content = await readFile(
        new URL('../../../packages/experimental/timeline/tests/checkpoint.timeline.json', import.meta.url), 'utf8',
      )
      const imported = await timeline.hostFetch('/timeline/edit', request('edit', {
        action: 'import', sessionId, id: 'import-via-web', content,
      }))
      expect(imported.status).toBe(200)
      expect(await imported.json()).toMatchObject({
        result: { ok: true, value: { action: 'import', reused: false, notified: false } },
      })
      const fiber = [...timeline.ctx.loader.entries()]
        .find(entry => entry.options.id === 'timeline-experimental')?.fiber
      expect(fiber?.state).toBe(FiberState.ACTIVE)
      await fiber?.dispose()
      const unavailable = await edit()
      // The Web Host's fallback rejects POST when no route owns the path.
      expect(unavailable.status).toBe(405)
    } finally {
      await timeline.close()
    }
  })

  it('shows the automatic Timeline sidebar setting and saves an opt-out', async () => {
    const timeline = await launchWebScaffold({
      profile: { packages: [], bundles: ['@deepseek-ai/dsh-timeline'] },
    })
    try {
      const probe = await newEnglishPage(browser)
      try {
        await probe.goto(timeline.authenticatedUrl)
        await probe.getByRole('button', { name: 'Plugins', exact: true }).click()
        const panel = probe.locator('[data-plugin-panel]')
        await panel.locator('[data-mine-group="experimental"] button[aria-expanded]').click()
        await panel.getByRole('button', { name: 'Timeline', exact: true }).click()
        const tracking = panel.getByRole('region', { name: 'Task tracking' })
        const toggle = tracking.getByRole('switch', { name: 'Auto-open sidebar' })
        const config = () => timeline.ctx.settings.describe().find(row => row.ns === 'timeline-experimental')?.value
        await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('true')
        await toggle.click()
        await panel.getByRole('button', { name: 'Save changes', exact: true }).click()
        await expect.poll(config).toMatchObject({ autoOpenSidebar: false })
        await panel.getByText('Saved', { exact: true }).waitFor()
        expect(await toggle.getAttribute('aria-checked')).toBe('false')
        await probe.getByRole('button', { name: 'Collapse sidebar', exact: true }).click()
        await probe.setViewportSize({ width: 520, height: 850 })
        expect(await tracking.evaluate(section => section.scrollWidth <= section.clientWidth)).toBe(true)
        await toggle.click({ trial: true })
        const snapshot = await captureStableAria(probe, '.timeline-settings [aria-label="Task tracking"]', timeline.workspaceCwd)
        await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'timeline-tracking.expected.md'), snapshot, MODE)
      } finally {
        await probe.close()
      }
    } finally {
      await timeline.close()
    }
  })

  it('opens the saved Timeline tree after forking a cold session from its sidebar row', async () => {
    const fixture = await readFile(
      new URL('../../../snapshots/session/timeline-plan/session.v4.jsonl', import.meta.url),
      'utf8',
    )
    const timeline = await launchWebScaffold({
      profile: { packages: [], bundles: ['@deepseek-ai/dsh-timeline'] },
    })
    try {
      const source = await seedSession(timeline, fixture, 'timeline-fork-source')
      const forkPage = await newEnglishPage(browser)
      try {
        await forkPage.goto(timeline.authenticatedUrl)
        const row = forkPage.locator(`[data-row-key="session:${source}"]`)
        const workspace = forkPage.getByRole('treeitem').first()
        await workspace.waitFor()
        if (await workspace.getAttribute('aria-expanded') === 'false') await workspace.click()
        await row.hover()
        await row.locator('button[aria-label^="Session actions for "]').click()
        await forkPage.getByRole('menuitem', { name: 'Fork session', exact: true }).click()
        await expect.poll(() => timeline.ctx.agents.list().some(agent => agent.session.header.isSeeded)).toBe(true)
        const fork = timeline.ctx.agents.list().find(agent => agent.session.header.isSeeded)
        if (fork === undefined) throw new Error('No fork was created')
        expect(timeline.ctx.agents.get(source)).toBeUndefined()
        await forkPage.locator(`[data-row-key="session:${fork.session.id}"]`).click()
        const dock = forkPage.locator('.timeline-dock')
        await dock.getByText('Release review', { exact: true }).waitFor()
        expect(await dock.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50')
        await dock.getByRole('button', { name: 'Open task tree' }).click()
        const tree = forkPage.getByRole('tabpanel', { name: 'Task Tree' })
        await tree.getByRole('button', { name: /Verify examples/ }).waitFor()
        await tree.getByRole('button', { name: /Confirm release approval/ }).waitFor()
      } finally {
        await forkPage.close()
      }
    } finally {
      await timeline.close()
    }
  })

  it('switches Session search on and off from Experimental without installing a package', async () => {
    const search = await launchWebScaffold({ profile: { packages: [] } })
    onTestFinished(() => search.close())
    const probe = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    onTestFinished(() => probe.close())
    onTestFailed(() => saveFailureShot(probe, 'web-e2e-plugin-manager-session-search'))
    const consoleWatch = watchConsole(probe)
    const profileDir = join(search.harnessHome, 'profiles', 'scaffold')
    const before = readProfileManifest('dsh', profileDir).dependencies
    const name = '@deepseek-ai/dsh-experimental-session-search'
    const running = () => [...search.ctx.loader.entries()].some(entry =>
      entry.options.id === 'optional-tool-session-query' && entry.fiber?.isReady)
    await probe.goto(search.authenticatedUrl)
    await probe.getByRole('button', { name: '插件', exact: true }).click()
    const panel = probe.locator('[data-plugin-panel]')
    const group = panel.locator('[data-mine-group="experimental"]')
    await group.getByRole('button', { name: /^展开其余 \d+ 项$/ }).click()
    const card = group.locator(`[data-plugin-package="${name}"]`)
    await card.getByRole('button', { name: '会话搜索', exact: true }).click()
    const toggle = panel.getByRole('switch', { name: '启用 会话搜索', exact: true })
    expect(await toggle.getAttribute('aria-checked')).toBe('false')
    expect(running()).toBe(false)
    await toggle.click()
    await expect.poll(running, { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe(true)
    await expect.poll(() => toggle.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('true')
    expect(readProfileManifest('dsh', profileDir).dependencies).toEqual(before)
    await toggle.click()
    await expect.poll(running, { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe(false)
    await expect.poll(() => card.getAttribute('data-enabled'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('false')
    expect(consoleWatch.pageErrors).toEqual([])
  })

  it('enables a default-hidden shipped bundle by name without adding a profile dependency', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-manager-bundled-enable'))
    const profileDir = join(scaffold.harnessHome, 'profiles', 'scaffold')
    const before = readProfileManifest('dsh', profileDir).dependencies
    const name = '@deepseek-ai/dsh-experimental-liveshare'
    const panel = await openPluginsPanel()
    expect(await panel.locator(`[data-plugin-package="${name}"]`).count()).toBe(0)
    await panel.getByRole('button', { name: '添加插件', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '添加插件', exact: true })
    await dialog.getByRole('textbox', { name: '包名或地址', exact: true }).fill(name)
    await dialog.getByRole('button', { name: '安装', exact: true }).click()
    const ready = page.getByRole('dialog', { name: '插件已随 DSH 提供', exact: true })
    await ready.waitFor()
    expect((await scaffold.ctx.pluginManager.listBundles()).find(bundle => bundle.name === name)?.enabled).toBe(false)
    expect(await ready.getByText('无需下载，启用即可使用', { exact: true }).count()).toBe(1)
    await ready.getByRole('button', { name: '立即启用', exact: true }).click()
    const card = panel.locator(`[data-plugin-package="${name}"]`)
    await card.waitFor()
    expect((await scaffold.ctx.pluginManager.listBundles()).find(bundle => bundle.name === name)?.enabled).toBe(true)
    expect(readProfileManifest('dsh', profileDir).dependencies).toEqual(before)
    await card.getByRole('button').first().click()
    await panel.locator(`[data-plugin-detail="${name}"]`).getByRole('switch', { name: '启用 LiveShare 会话分享', exact: true }).click()
    await card.waitFor({ state: 'hidden' })
    expect((await scaffold.ctx.pluginManager.listBundles()).find(bundle => bundle.name === name)?.enabled).toBe(false)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('lists no row for the Execution Host bundle, disabled or enabled', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-manager-exec-host-hidden'))
    const name = '@deepseek-ai/dsh-client-ui-exec-host'
    const enabled = async (): Promise<boolean | undefined> =>
      (await scaffold.ctx.pluginManager.listBundles()).find(bundle => bundle.name === name)?.enabled
    expect(await enabled()).toBe(false)
    let panel = await openPluginsPanel()
    await panel.locator('[data-mine-group="experimental"] [data-plugin-package]').first().waitFor()
    expect(await panel.locator(`[data-plugin-package="${name}"]`).count()).toBe(0)
    expect(await panel.getByText('主机', { exact: true }).count()).toBe(0)
    try {
      // A deployment enables it in its configuration; the Plugins list still shows no row for it.
      await scaffold.ctx.pluginManager.setBundleEnabled(name, true)
      expect(await enabled()).toBe(true)
      // The bundle's own row loads: its store directory resolves in this Harness home.
      await expect.poll(() => scaffold.ctx.get('execHostOption') !== undefined, { timeout: 15_000 }).toBe(true)
      panel = await openPluginsPanel()
      const experimental = panel.locator('[data-mine-group="experimental"]')
      await experimental.locator('[data-plugin-package]').first().waitFor()
      expect(await panel.locator(`[data-plugin-package="${name}"]`).count()).toBe(0)
      const expand = experimental.locator('button[aria-expanded]')
      if (await expand.getAttribute('aria-expanded') === 'false') await expand.click()
      expect(await panel.locator(`[data-plugin-package="${name}"]`).count()).toBe(0)
      if (await expand.getAttribute('aria-expanded') === 'true') await expand.click()
    } finally {
      await scaffold.ctx.pluginManager.setBundleEnabled(name, false)
    }
    expect(await enabled()).toBe(false)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('offers Enable now after installing disabled Codex and Claude Code catalog entries', async () => {
    const names = ['@deepseek-ai/dsh-subagent-codex', '@deepseek-ai/dsh-subagent-claude-code']
    const originalBundles = scaffold.ctx.pluginManager.listBundles.bind(scaffold.ctx.pluginManager)
    const bundlesSpy = vi.spyOn(scaffold.ctx.pluginManager, 'listBundles').mockImplementation(async () =>
      (await originalBundles()).map((bundle): typeof bundle => {
        if (!names.includes(bundle.name)) return bundle
        const missing: typeof bundle = {
          ...bundle, enabled: false, installed: false, availability: 'missing',
          installTarget: { spec: `${bundle.name}@1.0.0`, version: '1.0.0' },
        }
        delete missing.version
        return missing
      }))
    const installSpy = vi.spyOn(scaffold.ctx.pluginManager, 'installBundle').mockImplementation(async spec => ({
      changed: true, application: 'applied', stage: 'install', target: spec,
      bundle: spec.slice(0, spec.lastIndexOf('@')), version: '1.0.0', enabled: false,
    }))
    const enableSpy = vi.spyOn(scaffold.ctx.pluginManager, 'setBundleEnabled').mockImplementation(async (name, enabled) => ({
      changed: true, application: 'applied', stage: 'enable', target: name, enabled,
    }))
    onTestFinished(() => {
      bundlesSpy.mockRestore()
      installSpy.mockRestore()
      enableSpy.mockRestore()
    })
    const probe = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: ZH_BROWSER_LOCALE })
    try {
      const consoleWatch = watchConsole(probe)
      const manifest = await homeFile('profiles', 'scaffold', 'package.json')
      await probe.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await probe.getByRole('button', { name: '插件', exact: true }).click()
      const panel = probe.locator('[data-plugin-panel]')
      const group = panel.locator('[data-mine-group="experimental"]')
      const expand = group.locator('button[aria-expanded]')
      await expand.waitFor()
      if (await expand.getAttribute('aria-expanded') === 'false') await expand.click()
      const trace = ['Controlled Host catalog/install/enable responses; no package process or profile mutation.']
      for (const name of names) {
        installSpy.mockClear()
        enableSpy.mockClear()
        const row = group.locator(`[data-plugin-package="${name}"]`)
        const entry = row.getByRole('button').first()
        await entry.click()
        const title = await entry.getAttribute('aria-label')
        const facts = panel.locator('[data-plugin-source]')
        expect(await facts.getByText('当前 DSH 对应来源', { exact: true }).count()).toBe(0)
        expect(await facts.getByText('当前 DSH 对应版本', { exact: true }).count()).toBe(0)
        trace.push('Catalog metadata: DSH target source and version omitted', await facts.ariaSnapshot())
        await panel.getByRole('button', { name: `安装 ${title}`, exact: true }).click()
        const dialog = probe.getByRole('dialog', { name: '已安装', exact: true })
        await dialog.waitFor({ timeout: 10_000 })
        expect(installSpy).toHaveBeenCalledTimes(1)
        expect(installSpy.mock.calls[0]?.[0]).toBe(`${name}@1.0.0`)
        expect(installSpy.mock.calls[0]?.[1]).toMatchObject({ enabled: false })
        expect(enableSpy).not.toHaveBeenCalled()
        const enable = dialog.getByRole('button', { name: '立即启用', exact: true })
        await expect.poll(() => enable.isEnabled()).toBe(true)
        trace.push(name, await dialog.ariaSnapshot(), 'Before click: enable requests = 0')
        await enable.click()
        await expect.poll(() => enableSpy.mock.calls.length).toBe(1)
        expect(enableSpy).toHaveBeenCalledWith(name, true)
        await dialog.waitFor({ state: 'hidden' })
        trace.push('After click: enable request = selected package, true; dialog closed')
      }
      expect(await homeFile('profiles', 'scaffold', 'package.json')).toBe(manifest)
      expect(consoleWatch.pageErrors).toEqual([])
      await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'catalog-enable-now.expected.md'), trace.join('\n'), MODE)
    } finally {
      await probe.close()
    }
  }, 60_000)

  it('prefers manifest icons for packages and reads exported icons for subpath plugins', async () => {
    const panel = await openPluginsPanel()
    onTestFinished(closeSettings)
    const fixtureIcon = `data:image/svg+xml;base64,${(await readFile(join(FIXTURE_PLUGINS, 'fixture-bundle/icon.svg'))).toString('base64')}`
    const fallbackIcon = `data:image/svg+xml;base64,${(await readFile(join(FIXTURE_PLUGINS, 'fixture-bundle/fallback-icon.svg'))).toString('base64')}`
    const voiceIcon = `data:image/svg+xml;base64,${(await readFile(fileURLToPath(new URL('../../../packages/experimental/voice-input-bundle/icon.svg', import.meta.url)))).toString('base64')}`
    const images: string[] = []
    const checkImage = async (selector: string, source: string, label: string) => {
      const image = panel.locator(`${selector} img`).first()
      await image.waitFor()
      expect(await image.getAttribute('src')).toBe(source)
      await image.evaluate(async (node: HTMLImageElement) => { await node.decode() })
      const size = await image.evaluate((node: HTMLImageElement) => ({
        width: node.width, height: node.height, naturalWidth: node.naturalWidth,
      }))
      expect(size.naturalWidth).toBeGreaterThan(0)
      images.push(`${label}: image, ${size.width}×${size.height}, decoded`)
    }
    await checkImage('[data-plugin-package="@fixture/bundle"]', fixtureIcon, 'Third-party bundle card')
    const team = panel.locator('[data-plugin-package="@deepseek-ai/dsh-experimental-voice-input-bundle"]')
    expect(await team.getByRole('switch').count()).toBe(0)
    await checkImage('[data-plugin-package="@deepseek-ai/dsh-experimental-voice-input-bundle"]', voiceIcon, 'Disabled Voice Input card')
    try {
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme })
        expect(await team.locator('img').evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(36)
        expect(await team.locator('img').evaluate(node => getComputedStyle(node.parentElement!).opacity)).toBe('0.65')
        if (MODE === 'refresh') {
          const path = fileURLToPath(new URL(`../../../.artifacts/plugin-icons-${process.pid}-${colorScheme}.png`, import.meta.url))
          await page.screenshot({ path })
          console.log(`Plugin icon screenshot: ${path}`)
        }
      }
    } finally {
      await page.emulateMedia({ colorScheme: null })
    }
    await panel.getByRole('button', { name: '语音输入', exact: true }).click()
    await checkImage('[data-plugin-detail]', voiceIcon, 'Voice Input detail')
    await panel.getByRole('button', { name: '@fixture/bundle', exact: true }).click()
    await checkImage('[data-plugin-detail]', fixtureIcon, 'Third-party bundle detail')
    await checkImage('[data-plugin-row="fixture-search"]', fallbackIcon, 'Independent search row')
    expect(await panel.locator('[data-plugin-row="fixture-review"] img').count()).toBe(0)
    expect(await panel.locator('[data-plugin-row="fixture-review"] svg').count()).toBeGreaterThan(0)
    images.push('Independent review row: generic artwork')
    await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'icons.expected.md'), images.join('\n'), MODE)
    expect(tripwire.pageErrors).toEqual([])
  })

  it('shows a bundle detail document image before activation and leaves other plugin details unchanged', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-manager-preview'))
    const panel = await openPluginsPanel()
    const expand = panel.locator('[data-mine-group="experimental"] button[aria-expanded]')
    await expand.click()
    await panel.getByRole('button', { name: 'DSH 徽章技能', exact: true }).click()
    const detail = panel.locator('[data-plugin-detail]')
    const preview = detail.locator('[data-plugin-preview]').getByRole('img', { name: 'DSH 徽章技能功能预览', exact: true })
    await preview.waitFor()
    await preview.evaluate(async (image: HTMLImageElement) => { await image.decode() })
    expect(await preview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(640)
    expect(await detail.getByRole('switch').getAttribute('aria-checked')).toBe('false')
    const fits = await preview.evaluate((image: HTMLImageElement) => {
      const bounds = image.getBoundingClientRect()
      const parent = image.parentElement!.getBoundingClientRect()
      return bounds.width > 0 && bounds.height > 0 && bounds.left >= parent.left && bounds.right <= parent.right + 1
    })
    expect(fits).toBe(true)
    await preview.click()
    expect(await page.getByRole('dialog').count()).toBe(0)
    await detail.getByText(`v${badgeVersion}`, { exact: true }).waitFor()
    await detail.getByText(badgeVersion, { exact: true }).waitFor()
    await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'preview.expected.md'),
      await captureStableAria(page, '[data-plugin-detail]', scaffold.workspaceCwd, {
        replacements: [[badgeVersion, '{{version}}']],
      }), MODE)
    const chineseSource = await preview.getAttribute('src')
    try {
      await setLanguage('en')
      const englishPreview = detail.locator('[data-plugin-preview]')
        .getByRole('img', { name: 'DSH badge skill feature preview', exact: true })
      await englishPreview.waitFor()
      await englishPreview.evaluate(async (image: HTMLImageElement) => { await image.decode() })
      expect(await englishPreview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(640)
      expect(await englishPreview.getAttribute('src')).not.toBe(chineseSource)
    } finally {
      await setLanguage('zh')
    }
    expect(await preview.getAttribute('src')).toBe(chineseSource)
    await expand.click()
    await panel.getByRole('button', { name: '@fixture/bundle', exact: true }).click()
    await panel.locator('[data-plugin-detail="@fixture/bundle"]').getByRole('tab', { name: '概述', exact: true }).click()
    // A bundle without meta.detail still shows its README; this one has no images.
    await panel.locator('[data-detail-document] h1').waitFor()
    expect(await panel.getByRole('img').count()).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
  })

  it('introduces code review and worktrees with localized artwork before activation', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-forge-preview'))
    const panel = await openPluginsPanel()
    await panel.getByRole('button', { name: '变更请求与工作树', exact: true }).click()
    const detail = panel.locator('[data-plugin-detail]')
    expect(await detail.getByRole('switch').getAttribute('aria-checked')).toBe('false')
    const sources: (string | null)[] = []
    let english = false
    try {
      for (const [language, alt] of [
        ['zh', '会话关联 GitHub PR，跟踪检查、评审与代码差异，并用工作树隔离任务改动'],
        ['en', 'A conversation linked to a GitHub pull request, with checks, reviews, code diffs, and an isolated worktree'],
      ] as const) {
        if (language === 'en') {
          await setLanguage(language)
          english = true
        }
        const preview = detail.locator('[data-plugin-preview]')
        const image = preview.getByRole('img', { name: alt, exact: true })
        await image.waitFor()
        await image.evaluate(async (node: HTMLImageElement) => { await node.decode() })
        expect(await image.evaluate((node: HTMLImageElement) => [node.naturalWidth, node.naturalHeight])).toEqual([640, 360])
        sources.push(await image.getAttribute('src'))
        for (const width of [1680, 390]) {
          await page.setViewportSize({ width, height: 1000 })
          expect(await image.evaluate((node: HTMLImageElement) => {
            const bounds = node.getBoundingClientRect()
            return bounds.width > 0 && bounds.left >= 0 && bounds.right <= window.innerWidth
              && window.document.documentElement.scrollWidth <= window.innerWidth
          })).toBe(true)
        }
        await page.setViewportSize({ width: 1680, height: 1000 })
      }
      expect(sources[0]).not.toBe(sources[1])
    } finally {
      await page.setViewportSize({ width: 1680, height: 1000 })
      if (english) await setLanguage('zh')
    }
    await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'forge-preview.expected.md'),
      await captureStableAria(page, '[data-plugin-detail]', scaffold.workspaceCwd, {
        replacements: [[badgeVersion, '{{version}}']],
      }), MODE)
    expect(tripwire.pageErrors).toEqual([])
  })

  it('localizes independent exports and falls back per field without activating the plugins', async () => {
    onTestFinished(closeSettings)
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-manager-exports'))
    const panel = await openPluginsPanel()
    await panel.getByRole('button', { name: '@fixture/bundle', exact: true }).click()
    const detail = panel.locator('[data-plugin-detail="@fixture/bundle"]')
    const search = panel.locator('[data-plugin-row]', { hasText: '@fixture/bundle/search' })
    const review = panel.locator('[data-plugin-row]', { hasText: '@fixture/bundle/review' })
    await search.getByText('文件搜索', { exact: true }).waitFor()
    await review.getByText('代码审查', { exact: true }).waitFor()
    expect(await search.getByText('搜索工作区中的文件。', { exact: true }).count()).toBe(1)
    expect(await review.getByText('审查工作区中的改动。', { exact: true }).count()).toBe(1)
    await panel.getByText('Registry description for the fixture bundle.', { exact: true }).first().waitFor()
    await detail.getByRole('tab', { name: '概述', exact: true }).click()
    // The README detail document loads asynchronously after the description.
    const readmeHeading = panel.locator('[data-detail-document]').getByRole('heading', { name: 'Fixture bundle', exact: true })
    await readmeHeading.waitFor()
    expect([...scaffold.ctx.loader.entries()].some(entry => entry.options.name.startsWith('@fixture/bundle'))).toBe(false)
    await detail.getByRole('tab', { name: '设置', exact: true }).click()
    await compareOrRefreshGolden(EXPORTS_EXPECTED, await captureStableAria(page, '[data-plugin-detail="@fixture/bundle"]', scaffold.workspaceCwd, {
      replacements: [[FIXTURE_PLUGINS, '{{fixtures}}']],
    }), MODE)
    try {
      await setLanguage('en')
      await search.getByText('File Search', { exact: true }).waitFor()
      expect(await review.getByText('@fixture/bundle/review', { exact: true }).count()).toBeGreaterThan(0)
      expect(await search.getByText('Search package introduction.', { exact: true }).count()).toBe(0)
      expect(await review.getByText('审查工作区中的改动。', { exact: true }).count()).toBe(0)
      await detail.getByRole('tab', { name: 'Overview', exact: true }).click()
      await readmeHeading.waitFor()
      await detail.getByRole('tab', { name: 'Settings', exact: true }).click()
      await compareOrRefreshGolden(EXPORTS_EN_EXPECTED, await captureStableAria(page, '[data-plugin-detail="@fixture/bundle"]', scaffold.workspaceCwd, {
        replacements: [[FIXTURE_PLUGINS, '{{fixtures}}']],
      }), MODE)
      expect(await panel.locator('[data-plugin-name]').textContent()).toBe('@fixture/bundle')
    } finally {
      await setLanguage('zh')
    }
    expect(tripwire.pageErrors).toEqual([])
  })

  it('updates built-in names and descriptions when the UI language changes', async () => {
    onTestFinished(closeSettings)
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-manager-locale'))
    const panel = await openPluginsPanel()
    await panel.getByRole('button', { name: '语音输入', exact: true }).click()
    const detail = panel.locator('[data-plugin-detail="@deepseek-ai/dsh-experimental-voice-input-bundle"]')
    const packageName = panel.locator('[data-plugin-name]')
    expect(await packageName.textContent()).toBe('@deepseek-ai/dsh-experimental-voice-input-bundle')
    expect(await panel.getByText('登录 DeepSeek 账号或配置 API Key 后使用云端识别转写录音，也可以下载本地 SenseVoice 模型。').count()).toBe(1)
    try {
      await setLanguage('en')
      await panel.getByRole('heading', { name: 'Voice input', exact: true }).waitFor()
      expect(await packageName.textContent()).toBe('@deepseek-ai/dsh-experimental-voice-input-bundle')
      expect(await panel.getByText('Dictate with DeepSeek cloud recognition through a DeepSeek account or API key, or download the local SenseVoice model').count()).toBe(1)
      await panel.getByRole('button', { name: 'Voice input', exact: true }).waitFor()
      expect(await detail.getByRole('switch', { name: 'Enable Voice input', exact: true }).count()).toBe(1)
      // Schedule ships in the delivered composition, so no bundle card carries it in either language.
      expect(await panel.getByRole('button', { name: 'Automation tasks', exact: true }).count()).toBe(0)
      // The official configuration pages follow the language too, from their own dictionary.
      for (const title of ['Shell', 'Agent loop', 'Subagent', 'Web search and fetch']) {
        await panel.getByRole('button', { name: title, exact: true }).waitFor()
      }
    } finally {
      await setLanguage('zh')
    }
    await panel.getByRole('button', { name: '语音输入', exact: true }).waitFor()
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('provides Team mode per Session without an experimental plugin switch', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-manager-team'))
    onTestFinished(closeSettings)
    const panel = await openPluginsPanel()
    expect(await panel.getByRole('switch', { name: '启用 智能体团队', exact: true }).count()).toBe(0)
    expect(await panel.locator('[data-plugin-package="@deepseek-ai/dsh-experimental-agent-team-profile"]').count()).toBe(0)
    expect([...scaffold.ctx.loader.entries()].filter(entry =>
      ['agent-team', 'tool-agent-team', 'ui-agent-team'].includes(entry.options.id)
        && entry.fiber?.state === FiberState.ACTIVE)).toHaveLength(3)
    const teamPage = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    const teamTripwire = watchConsole(teamPage)
    try {
      await teamPage.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await connectFreshWorkspaceZh(teamPage, scaffold.workspaceCwd)
      await teamPage.getByRole('button', { name: /^选择模型/u }).click()
      await teamPage.getByRole('menuitem', { name: '智能体团队协作 关闭', exact: true }).click()
      const mode = teamPage.getByRole('switch', { name: '开启智能体团队协作', exact: true })
      await mode.waitFor()
      expect(await mode.getAttribute('aria-checked')).toBe('false')
      await mode.click()
      await expect.poll(() => mode.getAttribute('aria-checked')).toBe('true')
      expect(teamTripwire.pageErrors).toEqual([])
      expect(teamTripwire.warnings).toEqual([])
    } finally {
      await teamPage.close()
    }
  }, 60_000)

  it('mounts the delivered Automation tasks rows without a bundle switch', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-manager-schedule'))
    const panel = await openPluginsPanel()
    const scheduleRows = () => [...scaffold.ctx.loader.entries()]
      .filter(entry => ['schedule', 'ui-schedule'].includes(entry.options.id))
    // The delivered Web composition ships both rows enabled, so no bundle card
    // offers a switch for them.
    expect(scheduleRows()).toHaveLength(2)
    expect(scheduleRows().every(entry => entry.fiber?.state === FiberState.ACTIVE)).toBe(true)
    expect(await panel.getByRole('button', { name: '自动化任务', exact: true }).count()).toBe(0)
    expect(await panel.getByRole('switch', { name: '启用 自动化任务', exact: true }).count()).toBe(0)
    await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '自动化任务', exact: true }).waitFor()
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('keeps IME confirmation Enter in install fields and submits only a plain Enter', async () => {
    const context = await browser.newContext({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    const manager = scaffold.ctx.pluginManager
    const manifest = await homeFile('profiles', 'scaffold', 'package.json')
    const registrySpy = vi.spyOn(manager, 'registries').mockResolvedValue({
      registry: null, fallbackRegistries: [], resolved: 'https://registry.npmjs.org/',
    })
    const inspectSpy = vi.spyOn(manager, 'inspect').mockImplementation(async (spec, options) => ({
      status: 'accepted', kind: 'registry', name: spec, version: '1.0.0', bundle: true, registry: options?.registry ?? null,
    }))
    const installSpy = vi.spyOn(manager, 'installBundle').mockImplementation(async spec => ({
      changed: false, application: 'failed', stage: 'install', target: spec,
      error: { code: 'operation-error', diagnostic: 'IME fixture: no package was installed' },
    }))
    try {
      const probe = await context.newPage()
      const consoleWatch = watchConsole(probe)
      onTestFailed(() => saveFailureShot(probe, 'web-e2e-plugin-manager-ime-enter'))
      await probe.clock.install()
      await probe.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await probe.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click()
      const panel = probe.locator('[data-plugin-panel]')
      await panel.getByRole('button', { name: '@fixture/bundle', exact: true }).waitFor({ timeout: 20_000 })
      const trace: string[] = ['Synthetic browser KeyboardEvents, not an OS input-method test.']
      for (const target of ['package', 'custom registry'] as const) {
        inspectSpy.mockClear()
        installSpy.mockClear()
        await panel.getByRole('button', { name: '添加插件', exact: true }).click()
        const dialog = probe.getByRole('dialog', { name: '添加插件', exact: true })
        await dialog.waitFor({ timeout: 10_000 })
        const spec = target === 'package' ? 'ime-confirm-package' : 'ime-confirm-registry'
        const specField = dialog.getByRole('textbox', { name: '包名或地址', exact: true })
        await specField.fill(spec)
        let field = specField
        const customRegistry = 'https://registry.example.test/'
        if (target === 'custom registry') {
          const registryToggle = dialog.getByRole('button', { name: /^安装源/ })
          await registryToggle.click()
          const registry = probe.locator('[data-install-registry]')
          await registry.waitFor()
          for (const width of [390, 800, 1680]) {
            await probe.setViewportSize({ width, height: 1000 })
            await probe.clock.runFor(300)
            await expect.poll(async () => {
              const rect = await registry.boundingBox()
              const anchor = await registryToggle.boundingBox()
              return rect !== null && anchor !== null
                && rect.x >= 11 && rect.x + rect.width <= width - 11
                && rect.y >= 11 && rect.y + rect.height <= 989
                && Math.abs(rect.x - Math.max(12, Math.min(anchor.x + anchor.width - rect.width, width - rect.width - 12))) <= 1
            }).toBe(true)
          }
          const offered = registry.getByRole('radio', { name: 'npm 官方源 registry.npmjs.org', exact: true })
          const custom = registry.getByRole('radio', { name: '自定义地址', exact: true })
          field = registry.getByRole('textbox', { name: '自定义地址', exact: true })
          expect(await offered.isChecked()).toBe(true)
          expect(await custom.isChecked()).toBe(false)
          await offered.focus()
          await probe.keyboard.press('Tab')
          expect(await field.evaluate(element => element === document.activeElement)).toBe(true)
          expect(await offered.isChecked()).toBe(true)
          expect(await custom.isChecked()).toBe(false)
          await probe.keyboard.press('Shift+Tab')
          expect(await offered.evaluate(element => element === document.activeElement)).toBe(true)
          await probe.keyboard.press('Shift+Tab')
          await registry.waitFor({ state: 'detached' })
          expect(await registryToggle.evaluate(element => element === document.activeElement)).toBe(true)
          await probe.keyboard.press('Enter')
          await custom.focus()
          await probe.keyboard.press('Space')
          expect(await custom.isChecked()).toBe(true)
          expect(await offered.isChecked()).toBe(false)
          expect(await field.evaluate(element => element === document.activeElement)).toBe(true)
          await field.fill(customRegistry)
          await probe.keyboard.press('Shift+Tab')
          expect(await custom.evaluate(element => element === document.activeElement)).toBe(true)
          await probe.keyboard.press('Tab')
          expect(await field.evaluate(element => element === document.activeElement)).toBe(true)
          await probe.keyboard.press('Tab')
          await registry.waitFor({ state: 'detached' })
          expect(await registryToggle.evaluate(element => element === document.activeElement)).toBe(true)
          await probe.keyboard.press('Enter')
          await custom.focus()
          await probe.keyboard.press('Tab')
          expect(await field.evaluate(element => element === document.activeElement)).toBe(true)
          expect(await custom.isChecked()).toBe(true)
        }
        const value = target === 'package' ? spec : customRegistry
        const assertUnsubmitted = async (label: string) => {
          expect(await field.inputValue()).toBe(value)
          expect(await field.isEditable()).toBe(true)
          expect(await dialog.getByRole('button', { name: '安装', exact: true }).isEnabled()).toBe(true)
          expect(inspectSpy).not.toHaveBeenCalled()
          expect(installSpy).not.toHaveBeenCalled()
          trace.push(`${target} / ${label}: inspect=0, install=0; editable; value retained`, await field.ariaSnapshot())
        }
        await probe.clock.pauseAt(await probe.evaluate(() => Date.now() + 1000))
        try {
          for (const event of [
            { label: 'isComposing=true', isComposing: true, keyCode: 13 },
            { label: 'Safari isComposing=false, keyCode=229', isComposing: false, keyCode: 229 },
          ]) {
            await field.dispatchEvent('keydown', {
              key: 'Enter', code: 'Enter', bubbles: true, cancelable: true,
              isComposing: event.isComposing, keyCode: event.keyCode,
            })
            await assertUnsubmitted(event.label)
          }
          const unmarkedEnter = { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, isComposing: false, keyCode: 13 }
          await field.dispatchEvent('compositionstart')
          await field.dispatchEvent('keydown', unmarkedEnter)
          await assertUnsubmitted('compositionstart + unmarked Enter')
          await field.dispatchEvent('compositionend')
          await field.dispatchEvent('keydown', unmarkedEnter)
          await assertUnsubmitted('compositionend + immediate unmarked Enter')
          await probe.clock.runFor(9)
          await field.dispatchEvent('keydown', unmarkedEnter)
          await assertUnsubmitted('compositionend + 9ms unmarked Enter')
          await probe.clock.runFor(2)
        } finally {
          await probe.clock.resume()
        }
        await field.press('Enter')
        await expect.poll(() => inspectSpy.mock.calls.length, { timeout: 10_000 }).toBe(1)
        await expect.poll(() => installSpy.mock.calls.length, { timeout: 10_000 }).toBe(1)
        expect(inspectSpy.mock.calls[0]?.[0]).toBe(spec)
        expect(installSpy.mock.calls[0]?.[0]).toBe(spec)
        expect(installSpy.mock.calls[0]?.[1]).toMatchObject({ enabled: false, registry: target === 'package' ? null : customRegistry })
        const failed = probe.getByRole('dialog', { name: '插件安装失败', exact: true })
        await failed.waitFor({ timeout: 10_000 })
        trace.push(`${target} / plain Enter: inspect=1, install=1`, await failed.ariaSnapshot())
        await failed.getByRole('button', { name: '关闭', exact: true }).click()
        await failed.waitFor({ state: 'hidden', timeout: 10_000 })
      }
      expect(await homeFile('profiles', 'scaffold', 'package.json')).toBe(manifest)
      expect(consoleWatch.pageErrors).toEqual([])
      trace.push('Profile manifest unchanged; controlled Host result performed no package installation.')
      await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'ime-enter.expected.md'), trace.join('\n'), MODE)
    } finally {
      try { await context.close() }
      finally {
        registrySpy.mockRestore()
        inspectSpy.mockRestore()
        installSpy.mockRestore()
      }
    }
  }, 60_000)

  it('checks a spec before installing it and words what the check refused', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-manager-install'))
    const panel = await openPluginsPanel()
    await panel.getByRole('button', { name: '添加插件', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '添加插件' })
    await dialog.waitFor({ timeout: 10_000 })
    const field = dialog.getByRole('textbox', { name: '包名或地址' })
    expect(await page.getByRole('menu').count()).toBe(0)
    await expect.poll(() => field.evaluate(element => document.activeElement === element)).toBe(true)
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    await panel.getByRole('button', { name: '选择添加插件方式', exact: true }).click()
    const menu = page.getByRole('menu')
    await menu.getByRole('menuitem', { name: /^安装第三方插件/ }).click()
    await menu.waitFor({ state: 'hidden' })
    await dialog.waitFor({ state: 'visible' })
    await expect.poll(() => field.evaluate(element => document.activeElement === element)).toBe(true)
    const install = dialog.getByRole('button', { name: '安装', exact: true })
    expect(await install.isDisabled()).toBe(true)
    expect(await dialog.getByRole('note').textContent()).toContain('请确认插件来源可信')
    expect(await dialog.getByRole('note').textContent()).toContain('按需安装的官方插件会在版本与 DSH 不同时提供“更新”')
    expect(await dialog.getByRole('note').textContent()).toContain('其他插件请先卸载再安装新版')
    await dialog.getByRole('button', { name: '插件安装引导和示例' }).click()
    // The guide carries the package-name example only; the former template strings keep their replacement reminder.
    await expect.poll(() => dialog.getByRole('listitem').count()).toBe(1)
    await dialog.getByRole('button', { name: '填入示例 dsh-plugin-whale-pet' }).click()
    expect(await field.inputValue()).toBe('dsh-plugin-whale-pet')
    expect(await dialog.getByRole('status').count()).toBe(0)
    for (const [example, hint] of [
      ['https://github.com/author/dsh-plugin', '请替换为实际的 Git 仓库地址'],
      ['/Users/name/my-plugin', '请替换为本机插件目录的实际路径'],
    ] as const) {
      await field.fill(example)
      expect(await dialog.getByRole('status').textContent()).toBe(hint)
    }
    await field.fill('/actual/plugin-directory')
    expect(await dialog.getByRole('status').count()).toBe(0)
    await dialog.getByRole('button', { name: '收起引导' }).click()
    expect(await dialog.getByRole('note').textContent()).toContain('请确认插件来源可信')
    // A name the list already shows is refused without asking the Host.
    await field.fill('@fixture/bundle')
    await install.click()
    await dialog.getByRole('alert').waitFor({ timeout: 5_000 })
    expect(await dialog.getByRole('alert').textContent()).toBe('该插件已安装。如需升级，请卸载后重新安装')
    // A path the Host cannot read as a package is refused with its reason, and the spec stays editable.
    await field.fill(join(scaffold.harnessHome, 'no-such-plugin'))
    await install.click()
    await expect.poll(() => dialog.getByRole('alert').textContent(), { timeout: 10_000 }).toBe('该路径不存在或不是有效的插件包')
    expect(await field.isDisabled()).toBe(false)
    // A name the registry would refuse never reaches it.
    await field.fill('Not A Package')
    await install.click()
    await expect.poll(() => dialog.getByRole('alert').textContent(), { timeout: 10_000 }).toContain('无法识别这个包名或地址')
    await dialog.getByRole('button', { name: '关闭' }).click()
    await expect.poll(() => page.getByRole('dialog', { name: '添加插件' }).count(), { timeout: 5_000 }).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('enables a bundle into the profile manifest, mounts its rows live, and switches one of them', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-manager-enable'))
    const panel = await openPluginsPanel()
    await panel.getByRole('button', { name: '@fixture/bundle', exact: true }).click()
    const detail = panel.locator('[data-plugin-detail="@fixture/bundle"]')
    const toggle = detail.getByRole('switch', { name: '启用 @fixture/bundle' })
    await toggle.waitFor({ timeout: 20_000 })
    const mounted = () => [...scaffold.ctx.loader.entries()].find(entry => entry.options.id === 'fixture-row')
    expect(mounted()?.fiber?.state).toBeUndefined()

    await toggle.click()

    const bundles = async () => (JSON.parse(await homeFile('profiles', 'scaffold', 'package.json')) as {
      dsh: { profile: { bundles: string[] } }
    }).dsh.profile.bundles
    await expect.poll(bundles, { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toEqual([...SCAFFOLD_BUNDLES, '@fixture/bundle'])
    // A live profile: the row mounts once the whole tree recomposed, the switch is on, and nothing waits for a restart.
    await expect.poll(() => mounted()?.fiber?.state, { timeout: 20_000 }).toBe(2)
    await expect.poll(() => toggle.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('true')
    await expect.poll(() => toggle.isEnabled(), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe(true)
    expect(await panel.getByText(/下次启动生效/).count()).toBe(0)
    const snapshot = await captureStableAria(
      page, '[data-plugin-panel]', scaffold.workspaceCwd, { replacements: [[FIXTURE_PLUGINS, '{{fixtures}}']] },
    )
    await compareOrRefreshGolden(LIVE_EXPECTED, snapshot, MODE)
    // The pack's settings tab lists its rows as the Host runs them, each with a switch that writes the profile patch.
    const rowSwitch = detail.getByRole('switch', { name: '启用组件 @fixture/bundle' })
    await rowSwitch.waitFor({ timeout: 10_000 })
    expect(await rowSwitch.getAttribute('aria-checked')).toBe('true')
    await rowSwitch.click()
    await expect.poll(async () => (await homeFile('profiles', 'scaffold', 'cordis.patch.yml')).includes('fixture-row'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe(true)
    await expect.poll(() => rowSwitch.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('false')
    // A disabled entry keeps its disposed fiber; only an active one counts as mounted.
    await expect.poll(() => mounted()?.fiber?.state, { timeout: 20_000 }).not.toBe(2)
    await rowSwitch.click()
    await expect.poll(() => mounted()?.fiber?.state, { timeout: 20_000 }).toBe(2)

    await toggle.click()
    await expect.poll(() => mounted()?.fiber?.state, { timeout: 20_000 }).not.toBe(2)
    await expect.poll(() => toggle.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('false')
    expect(tripwire.pageErrors).toEqual([])
  }, 90_000)

  it('reveals LiveShare only while its plugin rows run, and hides it again when they stop', async () => {
    // A dedicated scaffold keeps this profile patch away from the shared fixture profile above.
    const visibilityScaffold = await launchWebScaffold({ profile: { packages: [] } })
    const context = await browser.newContext({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    try {
      const probe = await context.newPage()
      onTestFailed(() => saveFailureShot(probe, 'web-e2e-plugin-manager-liveshare-visibility'))
      const consoleWatch = watchConsole(probe)
      await probe.goto(visibilityScaffold.authenticatedUrl, { waitUntil: 'load' })
      await probe.getByRole('button', { name: '插件', exact: true }).click()
      const panel = probe.locator('[data-plugin-panel]')
      await panel.getByRole('heading', { name: '插件', exact: true }).waitFor({ timeout: 20_000 })
      const liveShare = '@deepseek-ai/dsh-experimental-liveshare'
      const card = panel.locator(`[data-plugin-package="${liveShare}"]`)
      // The profile is a managed one (the plugin manager lists its bundles) whose base bundle keeps HMR
      // on, so writing the patch file recomposes the running loader; each step first waits for that
      // recomposition and then re-reads the Host bundle list through the page's own Refresh.
      const patchFile = join(visibilityScaffold.harnessHome, 'profiles', 'scaffold', 'cordis.patch.yml')
      const shareHostRow = (): boolean => [...visibilityScaffold.ctx.loader.entries()]
        .some(entry => entry.options.id === 'liveshare-share-host')
      const refresh = panel.getByRole('button', { name: '刷新', exact: true })
      const expand = panel.locator('[data-mine-group="experimental"] button[aria-expanded]')

      // Default install: the package ships, but no row it declares runs, so neither collapsed nor expanded lists offer it.
      await expect.poll(() => card.count(), {
        timeout: 20_000, message: 'the default profile lists a LiveShare card before its rows run',
      }).toBe(0)
      await expand.click()
      await expect.poll(() => card.count(), {
        timeout: 20_000, message: 'the expanded list offers a LiveShare card before its rows run',
      }).toBe(0)
      await expand.click()

      // Enabling through cordis.patch.yml runs one of the bundle's declared rows while the profile still
      // selects no such bundle: the card joins the experimental list.
      await writeFile(patchFile, [
        '- insert:',
        '    - id: liveshare-share-host',
        "      name: '@deepseek-ai/dsh-experimental-liveshare'",
        '',
      ].join('\n'))
      await expect.poll(shareHostRow, {
        timeout: 30_000, message: 'the profile patch did not compose the LiveShare share-host row',
      }).toBe(true)
      await refresh.click()
      await expect.poll(() => card.count(), {
        timeout: 30_000, message: 'the patch-enabled bundle did not join the experimental list',
      }).toBe(1)

      // Removing the row stops it: the card leaves both lists again.
      await writeFile(patchFile, '[]\n')
      await expect.poll(shareHostRow, {
        timeout: 30_000, message: 'the profile patch did not remove the LiveShare share-host row',
      }).toBe(false)
      await refresh.click()
      await expect.poll(() => card.count(), {
        timeout: 30_000, message: 'the card stayed listed after its rows stopped',
      }).toBe(0)
      await expand.click()
      await expect.poll(() => card.count(), {
        timeout: 20_000, message: 'the expanded list kept the card after its rows stopped',
      }).toBe(0)
      expect(consoleWatch.pageErrors).toEqual([])
    } finally {
      await context.close()
      await visibilityScaffold.close()
    }
  }, 120_000)

  it('filters sidebar navigation by name or package name and navigates compact mobile detail with back bar', async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: ZH_BROWSER_LOCALE })
    try {
      const probe = await context.newPage()
      const consoleWatch = watchConsole(probe)
      onTestFailed(() => saveFailureShot(probe, 'web-e2e-plugin-manager-workspace'))
      await probe.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await probe.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click()
      const panel = probe.locator('[data-plugin-panel]')
      const search = panel.getByRole('searchbox', { name: '搜索插件名称', exact: true })
      await search.waitFor({ timeout: 20_000 })

      // Searching auto-expands collapsed experimental entries and matches by packageName as well as title.
      await search.fill('terminal-bundle')
      const terminalRow = panel.locator('[data-plugin-package="@deepseek-ai/dsh-experimental-terminal-bundle"]')
      await terminalRow.waitFor()
      expect(await panel.locator('[data-plugin-package="@fixture/bundle"]').count()).toBe(0)

      await search.press('Escape')
      expect(await search.inputValue()).toBe('')
      expect(await panel.locator('[data-plugin-package="@fixture/bundle"]').count()).toBe(1)
      expect(await terminalRow.count()).toBe(0)

      // Below 768px compact layouts switch from full-screen list to a detail pane with a back bar.
      await probe.setViewportSize({ width: 390, height: 844 })
      const nav = panel.getByRole('navigation', { name: '插件导航', exact: true })
      await expect.poll(() => nav.isVisible()).toBe(true)
      await panel.getByRole('button', { name: '@fixture/bundle', exact: true }).click()
      const detail = panel.locator('[data-plugin-detail="@fixture/bundle"]')
      await detail.waitFor()
      expect(await nav.isVisible()).toBe(false)
      const back = panel.getByRole('button', { name: '返回插件列表', exact: true })
      await back.waitFor()
      await back.click()
      await expect.poll(() => nav.isVisible()).toBe(true)
      expect(consoleWatch.pageErrors).toEqual([])
    } finally {
      await context.close()
    }
  }, 60_000)

  it('remembers My Plugins navigation position across Session switches and stays on an upgraded plugin', async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 640 }, locale: ZH_BROWSER_LOCALE })
    let upgradedVersion = '1.0.0'
    let removingMidUpdate = false
    const originalBundles = scaffold.ctx.pluginManager.listBundles.bind(scaffold.ctx.pluginManager)
    const bundlesSpy = vi.spyOn(scaffold.ctx.pluginManager, 'listBundles').mockImplementation(async () => {
      const list = await originalBundles()
      if (removingMidUpdate) return list.filter(bundle => bundle.name !== '@fixture/bundle')
      return list.map(bundle => bundle.name === '@fixture/bundle'
        ? { ...bundle, version: upgradedVersion, update: 'registry' as const }
        : bundle)
    })
    const versionsSpy = vi.spyOn(scaffold.ctx.pluginManager, 'listVersions').mockImplementation(async (name) => {
      if (name !== '@fixture/bundle') return { status: 'listed', installed: '1.0.0', registry: null, versions: [], omitted: 0, attempts: [] }
      return {
        status: 'listed',
        installed: upgradedVersion,
        registry: null,
        versions: upgradedVersion === '2.0.0' ? [] : [{ version: '2.0.0', tags: ['latest'], prerelease: false, bundle: true }],
        omitted: 0,
        attempts: [],
      }
    })
    const updateSpy = vi.spyOn(scaffold.ctx.pluginManager, 'updateBundle').mockImplementation(async (name, to) => {
      removingMidUpdate = true
      scaffold.ctx.emit('plugin-manager/changed', { reason: 'remove' })
      await new Promise<void>((resolve) => { setTimeout(resolve, 150) })
      removingMidUpdate = false
      upgradedVersion = to
      return { from: '1.0.0', to, step: 'install', result: { changed: true, stage: 'install', target: name, application: 'applied', bundle: name, version: to } }
    })
    onTestFinished(() => {
      bundlesSpy.mockRestore()
      versionsSpy.mockRestore()
      updateSpy.mockRestore()
    })
    try {
      const probe = await context.newPage()
      const consoleWatch = watchConsole(probe)
      await probe.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await probe.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click()
      const panel = probe.locator('[data-plugin-panel]')
      const experimental = panel.locator('[data-mine-group="experimental"]')
      const expand = experimental.locator('button[aria-expanded]')
      await expand.waitFor({ timeout: 10_000 })
      if (await expand.getAttribute('aria-expanded') === 'false') await expand.click()
      await panel.getByRole('button', { name: '@fixture/bundle', exact: true }).click()
      const detail = panel.locator('[data-plugin-detail="@fixture/bundle"]')
      await detail.waitFor({ timeout: 10_000 })
      const nav = panel.getByRole('navigation', { name: '插件导航', exact: true })
      const scrollList = nav.locator('[data-mine-group]').first().locator('..')
      const targetScroll = await scrollList.evaluate((element) => {
        element.scrollTop = Math.min(180, Math.max(0, element.scrollHeight - element.clientHeight))
        element.dispatchEvent(new Event('scroll'))
        return element.scrollTop
      })

      // Drag the sidebar resize handle within [228px, 320px] and confirm width persists across Session switches.
      const handle = panel.getByRole('separator', { name: '调整插件侧边栏宽度', exact: true })
      const shell = nav.locator('..')
      const initialWidth = Math.round((await shell.boundingBox())!.width)
      expect(initialWidth).toBe(228)
      const handleBox = (await handle.boundingBox())!
      await probe.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + 40)
      await probe.mouse.down()
      await probe.mouse.move(handleBox.x + handleBox.width / 2 + 160, handleBox.y + 40)
      await probe.mouse.up()
      await expect.poll(async () => Math.round((await shell.boundingBox())!.width)).toBe(320)
      const wideBox = (await handle.boundingBox())!
      await probe.mouse.move(wideBox.x + wideBox.width / 2, wideBox.y + 40)
      await probe.mouse.down()
      await probe.mouse.move(wideBox.x + wideBox.width / 2 - 40, wideBox.y + 40)
      await probe.mouse.up()
      await expect.poll(async () => Math.round((await shell.boundingBox())!.width)).toBe(280)

      // Switch to a Session and back to Plugins: selection, expanded group, sidebar scroll, and width are preserved.
      await probe.getByRole('button', { name: '新建会话', exact: true }).last().click()
      await expect.poll(() => panel.count()).toBe(0)
      await probe.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click()
      await detail.waitFor({ timeout: 10_000 })
      expect(await experimental.locator('button[aria-expanded]').getAttribute('aria-expanded')).toBe('true')
      await expect.poll(async () => Math.round((await shell.boundingBox())!.width)).toBe(280)
      if (targetScroll > 0) {
        await expect.poll(() => scrollList.evaluate(element => element.scrollTop)).toBe(targetScroll)
      }

      // Upgrade @fixture/bundle while a mid-update removal event arrives: detail stays on @fixture/bundle at 2.0.0.
      const upgradeButton = detail.getByRole('button', { name: '升级到 2.0.0', exact: true })
      await upgradeButton.waitFor({ timeout: 10_000 })
      await upgradeButton.click()
      const dialog = probe.getByRole('dialog')
      await dialog.getByRole('button', { name: '更新', exact: true }).click()
      await dialog.getByRole('button', { name: '完成', exact: true }).waitFor({ timeout: 10_000 })
      await dialog.getByRole('button', { name: '完成', exact: true }).click()
      await expect.poll(() => detail.isVisible()).toBe(true)
      await expect.poll(() => detail.getByText('v2.0.0', { exact: true }).count()).toBe(1)
      expect(consoleWatch.pageErrors).toEqual([])
    } finally {
      await context.close()
    }
  }, 60_000)

  it.skipIf(MODE === 'record')('keeps the fixture inventory closed', async () => {
    expect(tripwire.warnings).toEqual([])
    await assertFixtureInventory(SNAPSHOT_DIR, [
      'manager.expected.md', 'manager-with-cua.expected.md', 'terminal.expected.md', 'live-enabled.expected.md', 'live-enabled-with-cua.expected.md',
      'missing-bundle.expected.md', 'missing-bundle-expanded.expected.md', 'exports.expected.md', 'exports-en.expected.md', 'icons.expected.md', 'loading.expected.md', 'refresh.expected.md',
      'ime-enter.expected.md', 'header-responsive.expected.md', 'preview.expected.md',
      'touch-tooltips.expected.md', 'forge-preview.expected.md', 'timeline-tracking.expected.md', 'empty-landing.expected.md',
      'version-source-spacing.expected.md', 'version-scroll.expected.md', 'source-information.expected.md', 'builtin-spacing.expected.md', 'catalog-enable-now.expected.md',
    ])
  })
})


describe('web e2e: startup-applied plugin management', () => {
  it('saves a bundle selection that waits for the next start and keeps its rows read-only', async () => {
    const scaffold = await launchWebScaffold({
      extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
      profile: { hmr: false, packages: [{ dir: join(FIXTURE_PLUGINS, 'fixture-bundle') }] },
    })
    let browser: Browser | undefined
    try {
      browser = await chromium.launch()
      const page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
      const tripwire = watchConsole(page)
      onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-manager-live'))
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click()
      const panel = page.locator('[data-plugin-panel]')
      await panel.getByRole('button', { name: '@fixture/bundle', exact: true }).click()
      const toggle = panel.locator('[data-plugin-detail="@fixture/bundle"]').getByRole('switch', { name: '启用 @fixture/bundle' })
      await toggle.waitFor({ timeout: 20_000 })
      const mounted = () => [...scaffold.ctx.loader.entries()].find(entry => entry.options.id === 'fixture-row')
      const bundles = async () => {
        const text = await readFile(join(scaffold.harnessHome, 'profiles', 'scaffold', 'package.json'), 'utf8')
        return (JSON.parse(text) as { dsh: { profile: { bundles: string[] } } }).dsh.profile.bundles
      }
      expect(mounted()?.fiber?.state).toBeUndefined()
      await toggle.click()
      // The selection is saved and the switch turns on, but nothing mounts before the next start; a toast says so.
      await expect.poll(bundles, { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toEqual([...SCAFFOLD_BUNDLES, '@fixture/bundle'])
      await expect.poll(() => toggle.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('true')
      await page.getByText('请重启 DSH 使更改生效。这个 profile 只在启动时应用更改。', { exact: true }).waitFor({ timeout: 10_000 })
      expect(mounted()?.fiber?.state).toBeUndefined()
      // The pack's settings tab lists its rows from their declarations, with no live entry to switch.
      await panel.locator('[data-plugin-row]', { hasText: 'fixture-row' }).waitFor({ timeout: 10_000 })
      expect(await panel.locator('[data-plugin-detail="@fixture/bundle"]').getByRole('switch', { name: '启用组件 @fixture/bundle' }).isDisabled()).toBe(true)

      await toggle.click()
      await expect.poll(bundles, { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toEqual(SCAFFOLD_BUNDLES)
      await expect.poll(() => toggle.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('false')
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await browser?.close()
      await scaffold.close()
    }
  }, 60_000)
})
