/** Keyless real-Plugin-Manager coverage of every repository official feature preview; no screenshots or activation. */
import { globSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { chromium, type Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import { CONNECTOR_BUNDLES, HIDDEN_BUNDLES } from '@deepseek-ai/dsh-official-bundles'
import { readProfileManifest } from '@deepseek-ai/dsh-app-boot'
import { compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode } from './scaffold.ts'
import { openSettings, REPO_ROOT } from './support.ts'

const previewPaths = globSync('packages/*/*/docs/preview.svg', { cwd: REPO_ROOT }).sort()
const packages = previewPaths.map((path) => {
  const dir = dirname(dirname(path))
  const manifest = JSON.parse(readFileSync(join(REPO_ROOT, dir, 'package.json'), 'utf8')) as { name: string }
  return { name: manifest.name, dir, path }
})
const visiblePackages = packages.filter(pkg => !HIDDEN_BUNDLES.has(pkg.name))
const excludedPackages = packages.filter(pkg => HIDDEN_BUNDLES.has(pkg.name))
const expectedPath = fileURLToPath(new URL('./expected/official-previews/inventory.expected.md', import.meta.url))
const labels = {
  en: { plugins: 'Plugins', settings: 'Settings', general: 'General', light: 'Light', dark: 'Dark' },
  zh: { plugins: '插件', settings: '设置', general: '通用设置', light: '浅色', dark: '深色' },
} as const

/** Select the product theme through Settings rather than mutating CSS or settings storage. */
async function selectTheme(page: Page, locale: 'en' | 'zh', theme: 'light' | 'dark'): Promise<void> {
  const copy = labels[locale]
  await openSettings(page, locale)
  const settings = page.getByRole('dialog', { name: copy.settings, exact: true })
  await settings.getByRole('button', { name: copy.general, exact: true }).click()
  await settings.getByRole('button', { name: copy[theme], exact: true }).click()
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })
  await expect.poll(() => page.locator('html').getAttribute('data-ds-theme-source')).toBe(theme)
  await page.getByRole('button', { name: copy.plugins, exact: true }).click()
  await page.locator('[data-plugin-panel]').waitFor()
}

/** Measure decoded pixels and actual image/frame geometry without producing an image file. */
async function previewFacts(page: Page, name: string) {
  const detail = page.locator(`[data-plugin-detail="${name}"]`)
  const image = detail.locator('[data-plugin-preview] img')
  await image.waitFor({ state: 'visible' })
  await expect.poll(() => image.evaluate(element =>
    element instanceof HTMLImageElement && element.complete && element.naturalWidth > 0,
  )).toBe(true)
  return image.evaluate((element) => {
    if (!(element instanceof HTMLImageElement)) throw new Error('Preview is not an image')
    const frame = element.parentElement
    if (frame === null) throw new Error('Preview has no frame')
    const panel = frame.closest('[data-plugin-panel]')
    if (!(panel instanceof HTMLElement)) throw new Error('Preview is outside Plugin Manager')
    const frameStyle = getComputedStyle(frame)
    const bounds = frame.getBoundingClientRect()
    const imageBounds = element.getBoundingClientRect()
    const horizontalBorder = Number.parseFloat(frameStyle.borderLeftWidth) + Number.parseFloat(frameStyle.borderRightWidth)
    const verticalBorder = Number.parseFloat(frameStyle.borderTopWidth) + Number.parseFloat(frameStyle.borderBottomWidth)
    const contentWidth = bounds.width - horizontalBorder
    const contentHeight = bounds.height - verticalBorder
    const scale = Math.min(imageBounds.width / element.naturalWidth, imageBounds.height / element.naturalHeight)
    const canvas = document.createElement('canvas')
    canvas.width = element.naturalWidth
    canvas.height = element.naturalHeight
    const context = canvas.getContext('2d')
    if (context === null) throw new Error('Canvas pixel sampling is unavailable')
    context.drawImage(element, 0, 0)
    return {
      natural: [element.naturalWidth, element.naturalHeight],
      sourceFile: new URL(element.currentSrc).searchParams.get('path'),
      aspectRatio: frameStyle.aspectRatio,
      frameRatio: bounds.width / bounds.height,
      objectFit: getComputedStyle(element).objectFit,
      widthGap: Math.abs(contentWidth - imageBounds.width),
      heightGap: Math.abs(contentHeight - imageBounds.height),
      containWidthGap: imageBounds.width - element.naturalWidth * scale,
      containHeightGap: imageBounds.height - element.naturalHeight * scale,
      // The 16:9 border box loses unequal proportional space to its borders; allow only that gap and subpixel rounding.
      containWidthBudget: Math.max(0, verticalBorder * 16 / 9 - horizontalBorder) + 0.1,
      containHeightBudget: Math.max(0, horizontalBorder * 9 / 16 - verticalBorder) + 0.1,
      alpha: [context.getImageData(320, 1, 1, 1).data[3], context.getImageData(320, 358, 1, 1).data[3]],
      contained: bounds.left >= 0 && bounds.right <= window.innerWidth,
      documentOverflow: document.documentElement.scrollWidth > window.innerWidth,
      panelOverflow: panel.scrollWidth > panel.clientWidth,
    }
  })
}

describe('web e2e: official feature previews', () => {
  it('checks every bilingual asset and explicitly separates bundles with no Plugin Manager page', async () => {
    expect(packages.length).toBeGreaterThan(0)
    expect(new Set(packages.map(pkg => pkg.name)).size).toBe(packages.length)
    expect(excludedPackages.map(pkg => pkg.name)).toEqual(['@deepseek-ai/dsh-experimental-tool-worktree'])
    const xml = new JSDOM('')
    try {
      const parser = new xml.window.DOMParser()
      for (const pkg of packages) {
        for (const suffix of ['', '.zh']) {
          const path = `${pkg.path.slice(0, -4)}${suffix}.svg`
          const document = parser.parseFromString(readFileSync(join(REPO_ROOT, path), 'utf8'), 'image/svg+xml')
          expect(document.querySelector('parsererror'), path).toBeNull()
          const root = document.documentElement
          expect([root.getAttribute('width'), root.getAttribute('height'), root.getAttribute('viewBox')], path)
            .toEqual(['640', '360', '0 0 640 360'])
          const background = root.querySelector('rect[width="640"][height="360"][fill]')
          if (background === null) throw new Error(`${path}: no full-canvas background rectangle`)
          expect([background.getAttribute('x') ?? '0', background.getAttribute('y') ?? '0'], path).toEqual(['0', '0'])
          expect(background.getAttribute('fill'), path).toMatch(/^#[\da-f]{6}$/iu)
        }
      }
    } finally {
      xml.window.close()
    }
    await compareOrRefreshGolden(expectedPath, [
      '# Official feature preview coverage',
      '',
      'UI: English and Chinese; light and dark; 1280px and 390px. All 22 visible packages, including the 7 separately installed connectors, decode previews at 640×360 inside a 16:9 hero frame with only border-derived contain gaps, opaque top/bottom canvas samples, and no horizontal overflow. Bundles remain disabled; connectors retain their Host classification.',
      '',
      ...visiblePackages.map(pkg => `- Hero frame: ${pkg.name} (${pkg.path})`),
      ...excludedPackages.map(pkg => `- Static asset only: ${pkg.name} (${pkg.path}); HIDDEN_BUNDLES has no Plugin Manager page. Both language assets are checked; page rendering is outside this scope.`),
    ].join('\n'), webSnapshotMode())
  })

  it('keeps hero content usable during a cold preview request and preserves the loaded stage when reopening zoom', async () => {
    const name = '@deepseek-ai/dsh-read-aloud-bundle'
    const pkg = packages.find(candidate => candidate.name === name)
    if (pkg === undefined) throw new Error('Read-aloud preview is missing from the repository corpus')
    const scaffold = await launchWebScaffold({
      extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
      profile: { packages: [{ dir: join(REPO_ROOT, pkg.dir), enabled: false }] },
    })
    try {
      const browser = await chromium.launch()
      try {
        const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-US', reducedMotion: 'reduce' })
        const release = Promise.withResolvers<undefined>()
        try {
          const page = await context.newPage()
          const consoleWatch = watchConsole(page)
          const matchesPreview = (url: URL): boolean => url.origin === new URL(scaffold.baseUrl).origin
            && url.pathname === '/api/plugin-manager/detail-file'
            && url.searchParams.get('bundle') === name
            && url.searchParams.get('document') === 'docs/DETAIL.md'
            && url.searchParams.get('path') === 'preview.svg'
          let requests = 0
          page.on('request', (request) => { if (matchesPreview(new URL(request.url()))) requests++ })
          const fetched = Promise.withResolvers<{ status: number; contentType: string | undefined }>()
          await context.route(matchesPreview, async (route) => {
            try {
              const response = await route.fetch()
              fetched.resolve({ status: response.status(), contentType: response.headers()['content-type'] })
              await release.promise
              await route.fulfill({ response })
            } catch (error) {
              fetched.reject(error)
              throw error
            }
          }, { times: 1 })
          await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
          const plugins = page.getByRole('button', { name: 'Plugins', exact: true })
          await plugins.click()
          const panel = page.locator('[data-plugin-panel]')
          await panel.getByRole('searchbox').fill(name)
          await panel.locator(`[data-plugin-package="${name}"]`).getByRole('button').first().click()
          const response = await fetched.promise
          expect(response.status).toBe(200)
          expect(response.contentType).toContain('image/svg+xml')
          const detail = panel.locator(`[data-plugin-detail="${name}"]`)
          const stage = detail.locator('[data-plugin-preview] > div')
          const skeleton = stage.locator('[data-plugin-preview-skeleton]')
          await skeleton.waitFor({ state: 'visible' })
          expect(await skeleton.getAttribute('aria-hidden')).toBe('true')
          expect(await stage.getAttribute('aria-busy')).toBe('true')
          expect(await detail.getByRole('heading', { level: 3 }).isVisible()).toBe(true)
          const hero = detail.locator('[data-has-preview="true"]')
          expect(await hero.locator('p').last().isVisible()).toBe(true)
          expect(await hero.getByRole('switch').isVisible()).toBe(true)
          expect(await hero.getByRole('switch').getAttribute('aria-checked')).toBe('false')
          expect(await stage.evaluate(element => getComputedStyle(element).aspectRatio)).toBe('16 / 9')
          expect(await stage.evaluate((element) => {
            const bounds = element.getBoundingClientRect()
            return bounds.width / bounds.height
          })).toBeCloseTo(16 / 9, 2)
          expect(await stage.locator('img').evaluate((image: HTMLImageElement) => ({ complete: image.complete, width: image.naturalWidth })))
            .toEqual({ complete: false, width: 0 })
          release.resolve(undefined)
          await skeleton.waitFor({ state: 'detached' })
          expect(await stage.getAttribute('aria-busy')).toBe('false')
          await expect.poll(() => stage.locator('img').evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth === 640)).toBe(true)
          await context.unrouteAll({ behavior: 'wait' })
          expect(requests).toBe(1)
          expect(await skeleton.count()).toBe(0)
          expect(consoleWatch.warnings).toEqual([])
          expect(consoleWatch.pageErrors).toEqual([])
        } finally {
          release.resolve(undefined)
          try { await context.unrouteAll({ behavior: 'wait' }) } finally { await context.close() }
        }
      } finally { await browser.close() }
    } finally { await scaffold.close() }
  })

  for (const locale of ['en', 'zh'] as const) {
    it(`loads all visible official previews in ${locale}, both themes and narrow viewports, before activation`, async () => {
      // Each locale owns a fresh home: theme settings are persisted by the Host, while language starts from the browser locale.
      const scaffold = await launchWebScaffold({
        extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
        profile: { packages: packages.map(pkg => ({ dir: join(REPO_ROOT, pkg.dir), enabled: false })) },
      })
      try {
        const inventory = await scaffold.ctx.pluginManager.listBundles()
        for (const pkg of visiblePackages) {
          expect(inventory.find(bundle => bundle.name === pkg.name), pkg.name)
            .toMatchObject({ official: !CONNECTOR_BUNDLES.some(bundle => bundle === pkg.name), enabled: false, installed: true })
        }
        const browser = await chromium.launch()
        try {
          const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: locale === 'en' ? 'en-US' : 'zh-CN' })
          try {
            const page = await context.newPage()
            const consoleWatch = watchConsole(page)
            await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
            await page.getByRole('button', { name: labels[locale].plugins, exact: true }).click()
            const panel = page.locator('[data-plugin-panel]')
            await panel.waitFor()
            await expect.poll(async () => (await page.locator('html').getAttribute('lang'))?.split('-')[0]).toBe(locale)
            for (const theme of ['light', 'dark'] as const) {
              await page.setViewportSize({ width: 1280, height: 900 })
              await selectTheme(page, locale, theme)
              for (const pkg of visiblePackages) {
                await page.setViewportSize({ width: 1280, height: 900 })
                await panel.getByRole('searchbox').fill(pkg.name)
                const row = panel.locator(`[data-plugin-package="${pkg.name}"]`)
                await row.getByRole('button').first().click()
                const detail = panel.locator(`[data-plugin-detail="${pkg.name}"]`)
                await detail.waitFor()
                for (const width of [1280, 390]) {
                  await page.setViewportSize({ width, height: 900 })
                  const facts = await previewFacts(page, pkg.name)
                  const scope = `${pkg.name} ${locale} ${theme} ${width}px`
                  expect(facts.natural, scope).toEqual([640, 360])
                  expect(facts.sourceFile, scope).toBe(locale === 'zh' ? 'preview.zh.svg' : 'preview.svg')
                  expect(facts.objectFit, scope).toBe('contain')
                  expect(facts.aspectRatio, scope).toBe('16 / 9')
                  expect(facts.frameRatio, scope).toBeCloseTo(16 / 9, 2)
                  expect(facts.widthGap, scope).toBeLessThanOrEqual(1)
                  expect(facts.heightGap, scope).toBeLessThanOrEqual(1)
                  expect(facts.containWidthGap, scope).toBeLessThanOrEqual(facts.containWidthBudget)
                  expect(facts.containHeightGap, scope).toBeLessThanOrEqual(facts.containHeightBudget)
                  expect(facts.alpha, scope).toEqual([255, 255])
                  expect(facts.contained, scope).toBe(true)
                  expect(facts.documentOverflow, scope).toBe(false)
                  expect(facts.panelOverflow, scope).toBe(false)
                }
              }
            }
            await page.setViewportSize({ width: 1280, height: 900 })
            for (const pkg of excludedPackages) {
              await panel.getByRole('searchbox').fill(pkg.name)
              expect(await panel.locator(`[data-plugin-package="${pkg.name}"]`).count(), pkg.name).toBe(0)
            }
            expect(consoleWatch.warnings).toEqual([])
            expect(consoleWatch.pageErrors).toEqual([])
            const manifest = readProfileManifest('dsh', join(scaffold.harnessHome, 'profiles', 'scaffold'))
            expect(manifest.dsh?.profile?.bundles).toEqual(expect.any(Array))
            for (const pkg of packages) expect(manifest.dsh?.profile?.bundles, pkg.name).not.toContain(pkg.name)
          } finally {
            await context.close()
          }
        } finally {
          await browser.close()
        }
      } finally {
        await scaffold.close()
      }
    })
  }
})
