/** Reports the current browser's display details for one authenticated presence stream. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-device-info/client'
import type { BrowserDeviceInfo } from '@deepseek-ai/dsh-client-ui-device-info/types'
import type { BrowserDetailsReport } from '../types.ts'

function displayDetails(info: BrowserDeviceInfo): BrowserDetailsReport | undefined {
  const { platform, browserName, browserVersion, model, osVersion, formFactor, evidence } = info
  if (!platform && !browserName) return undefined
  const desktopModeIPad = platform === 'iOS' && formFactor === 'tablet'
    && evidence.platform === 'browser-feature' && evidence.formFactor === 'browser-feature'
  const details: BrowserDetailsReport = {
    ...(platform ? { platform } : {}),
    ...(platform && osVersion ? { platformVersion: osVersion } : {}),
    ...(platform && model ? { model } : {}),
    ...(desktopModeIPad ? { desktopModeIPad: true } : {}),
  }
  if (!browserName) return details
  return { ...details, browser: { name: browserName, ...(browserVersion ? { version: browserVersion } : {}) } }
}

async function report(ctx: Context, signal: AbortSignal): Promise<void> {
  try {
    const details = displayDetails(ctx.deviceInfo.getClientInfo())
    if (details === undefined) return
    const result = await ctx.remote.deviceHub.reportBrowserDetails(details, signal)
    if (!result.ok) throw result.error
  } catch (error) {
    if (!signal.aborted) ctx.logger.warn('Browser device details could not be reported', error)
  }
}

/**
 * Try one report once both reporting access and the collector are available.
 * @param ctx - Client scope with the Device Hub remote and its access service.
 * @param signal - lifetime of the open presence stream.
 * @returns disposer that cancels and drains any report.
 */
export function followBrowserDetails(ctx: Context, signal: AbortSignal): () => Promise<void> {
  let attempt: Promise<void> | undefined
  const withdraw = ctx.remoteAccess.whenAccess('deviceHub/reportBrowserDetails', () => {
    const collector = ctx.inject(['deviceInfo'], (scope) => {
      if (attempt !== undefined || signal.aborted) return
      scope.effect(() => {
        const lifetime = new AbortController()
        const task = report(scope, AbortSignal.any([signal, lifetime.signal]))
        attempt = task
        return async () => {
          lifetime.abort()
          await task
        }
      }, 'device-hub: browser detail report')
    })
    return () => { void collector.dispose() }
  })
  return async () => {
    withdraw()
    await attempt
  }
}
