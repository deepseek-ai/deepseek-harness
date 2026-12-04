/** The published browser entry runs before authentication without Node or Cordis. */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import type { BrowserDeviceInfo } from '../src/types.ts'

const browserEntry = new URL('../lib/types/browser.js', import.meta.url)

it.skipIf(!existsSync(browserEntry)).each([true, false])('collects from a published browser entry with Client Hints enabled: %s', async (clientHints) => {
  const source = await readFile(browserEntry, 'utf8')
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  if (!clientHints) {
    await page.addInitScript(() => { Object.defineProperty(navigator, 'userAgentData', { value: undefined }) })
  }
  await page.route('https://device-info.test/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname === '/collector.js') {
      await route.fulfill({ contentType: 'text/javascript', body: source })
    } else if (pathname === '/browser-ua.js') {
      await route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL('browser-ua.js', browserEntry), 'utf8') })
    } else {
      await route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Device collection</title>' })
    }
  })
  await page.goto('https://device-info.test/')
  // A browser script string keeps its native import outside Vite's server transform.
  const observation = await page.evaluate<Pick<BrowserDeviceInfo, 'source' | 'platform' | 'browserName' | 'evidence'> & { processType: string }>(`(async () => {
    const collector = await import('/collector.js')
    const result = await collector.collectBrowserInfo(new AbortController().signal)
    return { source: result.source, platform: result.platform, browserName: result.browserName, evidence: result.evidence, processType: typeof process }
  })()`)
  expect(observation).toMatchObject({ source: 'browser', processType: 'undefined' })
  expect(observation.platform).toBeTruthy()
  expect(observation.browserName).toBeTruthy()
  expect(observation.evidence.platform).toBe(clientHints ? 'client-hints' : 'user-agent')
})
