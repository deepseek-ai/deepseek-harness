/** Browser information stays available without a Connection service. */
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import * as deviceInfo from '../src/client/index.ts'

afterEach(() => { vi.unstubAllGlobals() })

it('reads current browser information before login and withdraws the service on unload', async () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/130.0.0.0 Mobile Safari/537.36' })
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  expect('default' in deviceInfo).toBe(false)
  expect(Loader.prototype.unwrapExports(deviceInfo)).toBe(deviceInfo)
  const fiber = ctx.plugin(deviceInfo)
  await fiber

  const description = ctx.deviceInfo.getClientInfo()
  expect(description).toMatchObject({
    source: 'browser', model: 'Pixel 8', platform: 'Android', evidence: { model: 'user-agent' },
  })

  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0' })
  expect(ctx.deviceInfo.getClientInfo()).toMatchObject({ platform: 'Linux', browserName: 'Firefox' })
  expect(description.model).toBe('Pixel 8')
  await fiber.dispose()
  expect(ctx.get('deviceInfo')).toBeUndefined()
})
