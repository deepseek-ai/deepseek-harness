/** Browser collection belongs to its plugin without owning the browser's native query. */
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import * as deviceInfo from '../src/client/index.ts'

afterEach(() => { vi.unstubAllGlobals() })

it('mounts without a connection and releases a pending browser collection on unload', async () => {
  const native = Promise.withResolvers<{ model: string }>()
  const query = vi.fn(() => native.promise)
  vi.stubGlobal('navigator', { userAgentData: { platform: 'Android', mobile: true, brands: [], getHighEntropyValues: query } })
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  expect('default' in deviceInfo).toBe(false)
  expect(Loader.prototype.unwrapExports(deviceInfo)).toBe(deviceInfo)
  const fiber = ctx.plugin(deviceInfo)
  await fiber
  const collector = ctx.deviceInfo
  expect(query).not.toHaveBeenCalled()
  const rejected = expect(collector.collect(new AbortController().signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(query).toHaveBeenCalledOnce()
  await fiber.dispose()
  await rejected
  expect(ctx.get('deviceInfo')).toBeUndefined()
  await expect(collector.collect(new AbortController().signal)).rejects.toMatchObject({ name: 'AbortError' })
  native.resolve({ model: 'Late browser result' })
  await native.promise
  expect(ctx.get('deviceInfo')).toBeUndefined()
  await ctx.plugin(deviceInfo)
  expect(await ctx.deviceInfo.collect(new AbortController().signal)).toMatchObject({
    source: 'browser', model: 'Late browser result', evidence: { model: 'client-hints' },
  })
})
