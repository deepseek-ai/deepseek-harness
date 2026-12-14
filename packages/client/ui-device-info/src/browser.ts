/** Available device information in the current browser document. */
import { readBrowserUserAgent } from '@deepseek-ai/dsh-util-values'
import type { BrowserDeviceInfo, BrowserInfoField } from './types.ts'

const clientFields: readonly BrowserInfoField[] = ['platform', 'browserName', 'browserVersion', 'osVersion', 'formFactor', 'model']

/**
 * Read the current page's User-Agent and browser features synchronously.
 * @returns available descriptions and their evidence, or an unavailable description outside a browser.
 */
export function getClientInfo(): BrowserDeviceInfo {
  const environment = typeof navigator === 'undefined' ? undefined : navigator
  const { osBuild: _osBuild, ...description } = readBrowserUserAgent(environment?.userAgent ?? '')
  const ipad = environment?.platform === 'MacIntel' && environment.maxTouchPoints > 1 && description.platform === 'macOS'
    && 'standalone' in environment && typeof environment.standalone === 'boolean'
  if (ipad) {
    description.platform = 'iOS'
    description.formFactor = 'tablet'
    delete description.osVersion
  }

  const result: BrowserDeviceInfo = { source: 'browser', ...description, missing: {}, evidence: {} }
  const missingReason = environment === undefined ? 'unsupported' : 'unavailable'
  for (const field of clientFields) {
    if (description[field] === undefined) result.missing[field] = missingReason
    else result.evidence[field] = ipad && (field === 'platform' || field === 'formFactor') ? 'browser-feature' : 'user-agent'
  }
  return result
}
