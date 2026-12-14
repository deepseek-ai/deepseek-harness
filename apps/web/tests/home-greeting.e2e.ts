/** Keyless real-profile checks for the account greeting on the blank-home headline. */
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AccountView } from '@deepseek-ai/dsh-deepseek-account/types'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode,
  type WebScaffold,
} from './scaffold.ts'
import { ZH_BROWSER_LOCALE } from './support.ts'

const PROFILE_NAME = '小鲸'
const HEADLINE_SLOT = '[data-slot="conversation.hero.headline"]'
/** Where the headline slot forwards the default headline; a greeting replaces it. */
const DEFAULT_HEADLINE_OUTLET = '[data-slot-children="conversation.hero.headline"]'
/** The title group: what the headline slot renders, followed by the preview badge. */
const TITLE_GROUP = `span:has(> ${HEADLINE_SLOT})`
const EXPECTED_DIR = fileURLToPath(new URL('./expected/home-greeting', import.meta.url))

/**
 * Blank homes the expected output records: browser language, Asia/Shanghai wall-clock time, and whether that second
 * greets. Minutes 30 to 32 of a daytime hour pick the three daytime lines in turn.
 */
const HOMES = [
  [ZH_BROWSER_LOCALE, '01:30:01', true],
  [ZH_BROWSER_LOCALE, '08:30:01', true],
  [ZH_BROWSER_LOCALE, '14:30:01', true],
  [ZH_BROWSER_LOCALE, '14:31:01', true],
  [ZH_BROWSER_LOCALE, '14:32:01', true],
  [ZH_BROWSER_LOCALE, '20:30:01', true],
  [ZH_BROWSER_LOCALE, '08:30:05', false],
  ['en-US', '01:30:01', true],
  ['en-US', '14:29:01', true],
  ['en-US', '20:30:01', true],
] as const

describe('account greeting on the blank home of the default web profile', () => {
  let scaffold: WebScaffold
  let browser: Browser

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ firstUse: true })
    const account = scaffold.ctx.deepseekAccount
    const state: AccountView = {
      status: 'credential-stored', attempt: null,
      links: { usageUrl: 'https://platform.deepseek.com/usage', topUpUrl: 'https://platform.deepseek.com/top_up' },
    }
    // Only Platform identity is synthetic; the account provider's RPC and client renderer remain composed.
    vi.spyOn(account, 'getState').mockResolvedValue(state)
    vi.spyOn(account, 'getProfile').mockResolvedValue({
      status: 'ready', value: { id: null, name: PROFILE_NAME, contact: null, avatarUrl: null },
    })
    vi.spyOn(account, 'getBalance').mockResolvedValue({ status: 'ready', value: [], bonusWallets: [] })
    browser = await chromium.launch()
  }, 120_000)

  afterAll(async () => {
    vi.restoreAllMocks()
    try {
      await browser?.close()
    } finally {
      await scaffold?.close()
    }
  })

  it('records the title of each part of the day and daytime line with its preview badge, and the default one in a second that does not greet', async () => {
    const observations: string[] = []
    for (const [locale, localTime, greets] of HOMES) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale, timezoneId: 'Asia/Shanghai' })
      try {
        const tripwire = watchConsole(page)
        // The browser's clock is fixed, so the hour, minute, and second the home appears in are the scenario's.
        const fixedTime = Date.parse(`2026-12-10T${localTime}+08:00`)
        await page.clock.setFixedTime(fixedTime)
        await page.goto(scaffold.authenticatedUrl)
        await page.locator('[data-composer-input]').waitFor()
        await page.locator('[data-signed-out="false"]').getByText(PROFILE_NAME, { exact: true }).waitFor()
        if (greets) await page.locator(HEADLINE_SLOT).locator(DEFAULT_HEADLINE_OUTLET).waitFor({ state: 'detached' })
        observations.push(
          `## ${locale} ${localTime}`,
          await captureStableAria(page, TITLE_GROUP, scaffold.workspaceCwd, { fixedTime }),
        )
        expect(tripwire.pageErrors).toEqual([])
        expect(tripwire.warnings).toEqual([])
      } finally { await page.close() }
    }
    await compareOrRefreshGolden(join(EXPECTED_DIR, 'headline.expected.md'), observations.join('\n\n'), webSnapshotMode())
    await assertFixtureInventory(EXPECTED_DIR, ['headline.expected.md'])
  })
})
