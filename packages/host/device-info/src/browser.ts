/** Browser declarations with explicit UA fallbacks, available without a login or Cordis context. */
import { readBrowserModel, readBrowserUserAgent } from './browser-ua.ts'
import type { BrowserBrand, BrowserDeviceInfo, BrowserFormFactor, BrowserInfoField, DeviceInfoMissingReason } from './types.ts'

interface HighEntropyValues {
  readonly model?: string
  readonly platformVersion?: string
  readonly fullVersionList?: readonly BrowserBrand[]
  readonly formFactors?: readonly string[]
}

interface ClientHints {
  readonly platform: string
  readonly mobile: boolean
  readonly brands: readonly BrowserBrand[]
  getHighEntropyValues?(hints: string[]): Promise<HighEntropyValues>
}

type CollectedBrowserInfo = { -readonly [K in keyof BrowserDeviceInfo]: BrowserDeviceInfo[K] }
type Evidence = NonNullable<BrowserDeviceInfo['evidence'][BrowserInfoField]>
const detailedFields = ['model', 'platformVersion', 'fullVersionList', 'formFactor'] as const
const derivedFields = ['browserName', 'browserVersion', 'osVersion'] as const
const fields: readonly BrowserInfoField[] = ['platform', 'mobile', 'brands', ...detailedFields, ...derivedFields]
const brandNames: readonly (readonly [string, string])[] = [
  ['Microsoft Edge', 'Edge'], ['Opera', 'Opera'], ['Opera GX', 'Opera GX'],
  ['Samsung Internet', 'Samsung Internet'], ['Brave', 'Brave'],
  ['Google Chrome', 'Chrome'], ['HeadlessChrome', 'Chrome'], ['Firefox', 'Firefox'], ['Safari', 'Safari'], ['Chromium', 'Chromium'],
]
const formFactors: Readonly<Record<string, BrowserFormFactor>> = {
  Desktop: 'desktop', Mobile: 'mobile', Tablet: 'tablet', TV: 'tv', XR: 'xr',
  Automotive: 'automotive', Watch: 'watch', EInk: 'eink',
}

function omit(result: CollectedBrowserInfo, names: readonly BrowserInfoField[], reason: DeviceInfoMissingReason): void {
  for (const name of names) result.missing[name] = reason
}

function supply<K extends BrowserInfoField>(result: CollectedBrowserInfo, name: K, value: BrowserDeviceInfo[K], evidence: Evidence): void {
  if (value === undefined) return
  result[name] = value
  result.evidence[name] = evidence
  const { [name]: _resolved, ...missing } = result.missing
  result.missing = missing
}

function selectBrand(result: BrowserDeviceInfo): { name: string; version: string | undefined } | undefined {
  for (const [brand, name] of brandNames) {
    const full = result.fullVersionList?.find(item => item.brand === brand)
    const basic = result.brands?.find(item => item.brand === brand)
    const item = full ?? basic
    if (!item) continue
    const version = full?.version || basic?.version
    return { name, version }
  }
  return undefined
}

function readPlatformVersion(platform: string, version: string): string | undefined {
  if (!/^\d+(?:\.\d+){0,3}$/.test(version)) return undefined
  const parts = version.split('.').map(Number)
  const major = Number(version.split('.')[0])
  if (platform === 'Windows') {
    if (major >= 13) return '11'
    if (major >= 1 && major <= 10) return '10'
    if (major !== 0) return undefined
    const legacy: Readonly<Record<number, string>> = { 1: '7', 2: '8', 3: '8.1' }
    return legacy[Number(version.split('.')[1])]
  }
  if (platform !== 'Android' && platform !== 'macOS' && platform !== 'Chrome OS') return undefined
  if (major === 0) return undefined
  while (parts.length > 1 && parts.at(-1) === 0) parts.pop()
  return parts.join('.')
}

function completeBrowserInfo(result: CollectedBrowserInfo, environment: Navigator | undefined): BrowserDeviceInfo {
  const ua = readBrowserUserAgent(environment?.userAgent ?? '')
  const ipad = environment?.platform === 'MacIntel' && environment.maxTouchPoints > 1 && ua.platform === 'macOS'
    && 'standalone' in environment && typeof environment.standalone === 'boolean'
  if (result.platform === undefined) {
    if (ipad) supply(result, 'platform', 'iOS', 'browser-feature')
    else supply(result, 'platform', ua.platform, 'user-agent')
  }
  const matchingPlatform = result.platform === ua.platform
  if (result.model === undefined && matchingPlatform) supply(result, 'model', ua.model, 'user-agent')
  if (result.formFactor === undefined) {
    if (result.mobile === true) supply(result, 'formFactor', 'mobile', 'client-hints')
    else if (ipad && result.platform === 'iOS') supply(result, 'formFactor', 'tablet', 'browser-feature')
    else if (matchingPlatform || ua.platform === undefined) supply(result, 'formFactor', ua.formFactor, 'user-agent')
  }
  if (result.platformVersion && result.evidence.platform === 'client-hints' && result.platform) {
    supply(result, 'osVersion', readPlatformVersion(result.platform, result.platformVersion), 'client-hints')
  }
  if (result.osVersion === undefined && matchingPlatform && !ipad) supply(result, 'osVersion', ua.osVersion, 'user-agent')
  if (result.osVersion === undefined && result.missing.platformVersion) result.missing.osVersion = result.missing.platformVersion

  const brand = selectBrand(result)
  if (brand && (brand.name !== 'Chromium' || ua.browserName === undefined || ua.browserName === 'Chromium')) {
    supply(result, 'browserName', brand.name, 'client-hints')
    if (brand.version) supply(result, 'browserVersion', brand.version, 'client-hints')
    if (brand.name === ua.browserName && ua.browserVersion && (!brand.version || (brand.version === ua.browserVersion.split('.')[0] && ua.browserVersion.includes('.')))) {
      supply(result, 'browserVersion', ua.browserVersion, 'user-agent')
    }
  } else {
    supply(result, 'browserName', ua.browserName, 'user-agent')
    supply(result, 'browserVersion', ua.browserVersion, 'user-agent')
  }
  return result
}

/**
 * Collect disclosed Client Hints and supplement missing details with explicit UA tokens and iPad detection.
 * @param signal - cancellation; an outstanding browser query cannot be stopped, but its result is discarded.
 * @returns available fields with their evidence and fixed reasons for unavailable fields; model codes are not product names.
 * @throws the signal reason when cancelled, without waiting for the browser's non-cancellable query.
 */
export async function collectBrowserInfo(signal: AbortSignal): Promise<BrowserDeviceInfo> {
  signal.throwIfAborted()
  const result: CollectedBrowserInfo = { source: 'browser', missing: {}, evidence: {} }
  omit(result, fields, 'unsupported')
  const environment: (Navigator & { readonly userAgentData?: ClientHints }) | undefined = typeof navigator === 'undefined' ? undefined : navigator
  if (environment) omit(result, derivedFields, 'unavailable')
  const hints = environment?.userAgentData
  if (hints === undefined) return completeBrowserInfo(result, environment)
  if (hints.platform) supply(result, 'platform', hints.platform, 'client-hints')
  else result.missing.platform = 'unavailable'
  supply(result, 'mobile', hints.mobile, 'client-hints')
  supply(result, 'brands', hints.brands.map(({ brand, version }) => ({ brand, version })), 'client-hints')
  if (hints.getHighEntropyValues === undefined) return completeBrowserInfo(result, environment)
  const cancellation = Promise.withResolvers<never>()
  const abort = (): void => { cancellation.reject(signal.reason) }
  signal.addEventListener('abort', abort, { once: true })
  let details: HighEntropyValues
  try {
    details = await Promise.race([hints.getHighEntropyValues(['model', 'platformVersion', 'fullVersionList', 'formFactors']), cancellation.promise])
  } catch (error) {
    signal.throwIfAborted()
    let reason: DeviceInfoMissingReason = 'query-failed'
    if (error instanceof DOMException && error.name === 'NotAllowedError') reason = 'permission-denied'
    omit(result, detailedFields, reason)
    return completeBrowserInfo(result, environment)
  } finally {
    signal.removeEventListener('abort', abort)
  }
  signal.throwIfAborted()
  omit(result, detailedFields, 'unavailable')
  supply(result, 'model', readBrowserModel(details.model), 'client-hints')
  if (details.platformVersion) supply(result, 'platformVersion', details.platformVersion, 'client-hints')
  if (details.fullVersionList !== undefined) {
    supply(result, 'fullVersionList', details.fullVersionList.map(({ brand, version }) => ({ brand, version })), 'client-hints')
  }
  const factors = [...new Set(details.formFactors?.filter(value => Object.hasOwn(formFactors, value)))]
  const specificFactors = factors.filter(value => value !== 'Mobile' && value !== 'Desktop')
  const specific = specificFactors[0]
  const broad = factors[0]
  if (specificFactors.length === 1 && specific) supply(result, 'formFactor', formFactors[specific], 'client-hints')
  else if (specificFactors.length === 0 && factors.length === 1 && broad) supply(result, 'formFactor', formFactors[broad], 'client-hints')
  return completeBrowserInfo(result, environment)
}
