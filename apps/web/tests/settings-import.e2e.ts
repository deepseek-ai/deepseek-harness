// Web e2e scenario: a `settings.yaml` left in the harness home by earlier releases is imported into the
// scaffold profile at start, through the shipped entries, and the imported values reach the page.
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import { WELCOME_NOTICE_VERSION, launchWebScaffold, watchConsole } from './scaffold.ts'
import { ZH_BROWSER_LOCALE } from './support.ts'

it('imports settings.yaml into the profile once and applies the imported values', async () => {
  const harnessHome = mkdtempSync(join(tmpdir(), 'dsh-settings-import-'))
  writeFileSync(join(harnessHome, 'settings.yaml'), [
    'ui-theme:', '  fontSize: 16',
    'ui-developer-tools:', '  enabled: false',
    'ui-onboarding:', `  welcomeNoticeVersion: '${WELCOME_NOTICE_VERSION}'`,
    '',
  ].join('\n'))
  const scaffold = await launchWebScaffold({ harnessHome, welcomeNoticePending: true })
  const browser = await chromium.launch()
  try {
    const patchPath = join(harnessHome, 'profiles', 'scaffold', 'cordis.patch.yml')
    type Row = { id?: string; config?: Record<string, unknown> }
    // Each legacy section is written separately, so an earlier value can appear before the import finishes.
    await expect.poll(() => {
      const rows = parseEntryYaml(readFileSync(patchPath, 'utf8')) as Row[]
      const config = (id: string): Record<string, unknown> | undefined => rows.find(row => row.id === id)?.config
      return {
        fontSize: config('ui-theme')?.['fontSize'],
        developerToolsEnabled: config('ui-settings')?.['enabled'],
        welcomeNoticeVersion: config('ui-settings-general')?.['welcomeNoticeVersion'],
      }
    }, { timeout: 10_000 }).toEqual({ fontSize: 16, developerToolsEnabled: false, welcomeNoticeVersion: WELCOME_NOTICE_VERSION })
    expect(existsSync(join(harnessHome, 'settings.yaml'))).toBe(false)
    expect(readFileSync(join(harnessHome, 'settings.yaml.imported'), 'utf8')).toContain('fontSize: 16')

    const page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await expect.poll(() => page.evaluate(() => document.body.style.getPropertyValue('--dsh-content-font-size')), { timeout: 10_000 }).toBe('16px')
    expect(tripwire.pageErrors).toEqual([])
  } finally {
    await browser.close()
    await scaffold.close()
  }
}, 120_000)
