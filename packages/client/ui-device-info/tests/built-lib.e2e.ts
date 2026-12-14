/** The published Client plugin reads browser information before authentication. */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import type { BrowserDeviceInfo, DeviceInfoService } from '../src/types.ts'

const clientEntry = new URL('../lib/client.js', import.meta.url)

it.skipIf(!existsSync(clientEntry))('reads through the published Client plugin before authentication', async () => {
  const { resolve } = createRequire(import.meta.url)
  const source = await readFile(resolve('@deepseek-ai/dsh-client-ui-device-info/client'), 'utf8')
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgentData', {
      get() { throw new Error('getClientInfo must not read Client Hints') },
    })
    let service: DeviceInfoService | undefined
    Object.defineProperty(window, '__ModuleLoader__', {
      value: {
        load({ factory }: {
          factory: (require: (specifier: string) => never) => {
            apply(ctx: { provide(key: string, value: DeviceInfoService): void }): void
          }
        }) {
          const plugin = factory((specifier) => {
            throw new Error(`Unexpected Client plugin dependency: ${specifier}`)
          })
          plugin.apply({
            provide(key, value) {
              if (key === 'deviceInfo') service = value
            },
          })
        },
      },
    })
    Object.defineProperty(window, 'readDeviceInfo', { value: () => service?.getClientInfo() })
  })
  await page.route('https://device-info.test/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname === '/client.js') {
      await route.fulfill({ contentType: 'text/javascript', body: source })
    } else {
      await route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>Device collection</title><script src="/client.js"></script>',
      })
    }
  })
  await page.goto('https://device-info.test/')
  const observation = await page.evaluate<Pick<BrowserDeviceInfo, 'source' | 'platform' | 'browserName' | 'evidence'> & { processType: string }>(`(() => {
    const result = window.readDeviceInfo()
    return { source: result.source, platform: result.platform, browserName: result.browserName, evidence: result.evidence, processType: typeof process }
  })()`)
  expect(observation).toMatchObject({ source: 'browser', processType: 'undefined' })
  expect(observation.platform).toBeTruthy()
  expect(observation.browserName).toBeTruthy()
  expect(observation.evidence.platform).toBe('user-agent')
})
