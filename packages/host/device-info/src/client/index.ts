/** On-demand browser collection, independent of connection and authentication services. */
import type { Context } from '@deepseek-ai/cordis'
import { collectBrowserInfo } from '../browser.ts'
import type { BrowserDeviceInfo, DeviceInfoCollector } from '../types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Browser-side collection capability for the current page. */
    deviceInfo: DeviceInfoCollector
  }
}

/**
 * Expose local browser collection for this plugin's lifetime.
 * @param ctx - browser context receiving the collection capability.
 */
export function apply(ctx: Context): void {
  const lifetime = new AbortController()
  const pending = new Set<Promise<BrowserDeviceInfo>>()
  ctx.effect(() => async () => {
    lifetime.abort()
    await Promise.allSettled(pending)
  }, 'device-info: browser collection')
  ctx.provide('deviceInfo', {
    async collect(signal) {
      const collecting = AbortSignal.any([signal, lifetime.signal])
      collecting.throwIfAborted()
      const result = collectBrowserInfo(collecting)
      pending.add(result)
      try { return await result } finally { pending.delete(result) }
    },
  } satisfies DeviceInfoCollector)
}
