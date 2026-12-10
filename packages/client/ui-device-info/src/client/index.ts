/** On-demand browser information, independent of connection and authentication services. */
import type { Context } from '@deepseek-ai/cordis'
import { getClientInfo } from '../browser.ts'
import type { DeviceInfoService } from '../types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Browser information for the current page. */
    deviceInfo: DeviceInfoService
  }
}

/**
 * Expose synchronous device information for the lifetime of this plugin.
 * @param ctx - browser context receiving the information service.
 */
export function apply(ctx: Context): void {
  ctx.provide('deviceInfo', { getClientInfo } satisfies DeviceInfoService)
}
