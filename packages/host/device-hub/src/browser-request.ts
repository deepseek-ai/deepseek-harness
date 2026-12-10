/** Device descriptions derived from User-Agent and Client Hint request headers. */
import { readBrowserModel, readBrowserUserAgent } from '@deepseek-ai/dsh-util-values'

type UserAgentInfo = ReturnType<typeof readBrowserUserAgent>

interface BrowserBrand {
  readonly brand: string
  readonly version: string
}

interface RequestDescription extends Omit<UserAgentInfo, 'osBuild'> {
  readonly mobile?: boolean
  readonly brands?: readonly BrowserBrand[]
  readonly platformVersion?: string
  readonly fullVersionList?: readonly BrowserBrand[]
}

type RequestField = keyof RequestDescription
type RequestEvidence = 'client-hints' | 'user-agent'

interface BrowserRequestInfo extends RequestDescription {
  readonly source: 'browser'
  readonly evidence: Partial<Record<RequestField, RequestEvidence>>
  readonly missing: Partial<Record<RequestField, 'unavailable'>>
  readonly hasBrowserUserAgent: boolean
  readonly osBuild?: string
}

type RequestWithEvidence = Omit<BrowserRequestInfo, 'hasBrowserUserAgent' | 'osBuild'>
type ParsedBrowserRequest = { -readonly [K in keyof RequestWithEvidence]: RequestWithEvidence[K] }

const requestFields: readonly RequestField[] = [
  'platform', 'browserName', 'browserVersion', 'osVersion', 'formFactor', 'model', 'mobile', 'brands', 'platformVersion', 'fullVersionList',
]
const brandNames: readonly (readonly [string, string])[] = [
  ['Microsoft Edge', 'Edge'], ['Opera', 'Opera'], ['Opera GX', 'Opera GX'],
  ['Samsung Internet', 'Samsung Internet'], ['DuckDuckGo', 'DuckDuckGo'], ['Brave', 'Brave'],
  ['Google Chrome', 'Chrome'], ['HeadlessChrome', 'Chrome'], ['Firefox', 'Firefox'], ['Safari', 'Safari'], ['Chromium', 'Chromium'],
]
const platforms = new Set(['Windows', 'iOS', 'Android', 'Chrome OS', 'macOS', 'Linux'])
const numericVersion = /^\d+(?:\.\d+)*$/u
/** High-entropy Client Hints accepted by browser-request collection. */
export const BROWSER_DEVICE_HINTS = 'Sec-CH-UA-Model, Sec-CH-UA-Platform-Version, Sec-CH-UA-Full-Version-List'

/** Fetch or Node-style headers carrying one browser request. */
export type BrowserRequestHeaders = Headers | Readonly<Record<string, string | readonly string[] | undefined>>

function supply<K extends RequestField>(
  result: ParsedBrowserRequest, name: K, value: RequestWithEvidence[K], evidence: RequestEvidence,
): void {
  if (value === undefined) return
  result[name] = value
  result.evidence[name] = evidence
  const { [name]: _resolved, ...missing } = result.missing
  result.missing = missing
}

function selectBrand(
  result: RequestDescription, identifiedName?: string,
): { name: string; version: string; fullVersion: string | undefined } | undefined {
  for (const [brand, name] of brandNames) {
    if (identifiedName !== undefined && name !== identifiedName) continue
    const full = result.fullVersionList?.find(item => item.brand === brand)
    const basic = result.brands?.find(item => item.brand === brand)
    const item = full ?? basic
    if (!item) continue
    return { name, version: item.version, fullVersion: full?.version }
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

function completePlatformInfo(result: ParsedBrowserRequest, ua: UserAgentInfo): void {
  if (result.platform === undefined) supply(result, 'platform', ua.platform, 'user-agent')
  const matchingPlatform = result.platform === ua.platform
  if (result.model === undefined && matchingPlatform) supply(result, 'model', ua.model, 'user-agent')
  if (result.mobile === true) supply(result, 'formFactor', 'mobile', 'client-hints')
  else if (matchingPlatform || ua.platform === undefined) supply(result, 'formFactor', ua.formFactor, 'user-agent')
  if (result.platformVersion && result.evidence.platform === 'client-hints' && result.platform) {
    supply(result, 'osVersion', readPlatformVersion(result.platform, result.platformVersion), 'client-hints')
  }
  if (result.osVersion === undefined && matchingPlatform) supply(result, 'osVersion', ua.osVersion, 'user-agent')
}

function completeBrowserProduct(result: ParsedBrowserRequest, ua: UserAgentInfo, brand: ReturnType<typeof selectBrand>): void {
  if (brand && (brand.name !== 'Chromium' || ua.browserName === undefined || ua.browserName === 'Chromium')) {
    supply(result, 'browserName', brand.name, 'client-hints')
    supply(result, 'browserVersion', brand.version, 'client-hints')
    if (brand.name === ua.browserName && ua.browserVersion && brand.version === ua.browserVersion.split('.')[0] && ua.browserVersion.includes('.')) {
      supply(result, 'browserVersion', ua.browserVersion, 'user-agent')
    }
  } else {
    supply(result, 'browserName', ua.browserName, 'user-agent')
    supply(result, 'browserVersion', ua.browserVersion, 'user-agent')
  }
}

function requestHeader(headers: BrowserRequestHeaders, name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name)?.trim()
  const value = headers[name]
  if (typeof value === 'string') return value.trim()
}

function quotedHint(headers: BrowserRequestHeaders, name: string): string | undefined {
  const quoted = requestHeader(headers, name)?.match(/^"((?:[^"\\]|\\["\\])*)"$/u)?.[1]
  return quoted?.replace(/\\(["\\])/gu, '$1').trim() || undefined
}

function requestBrands(headers: BrowserRequestHeaders, name: string): BrowserBrand[] | undefined {
  const value = requestHeader(headers, name)
  if (value === undefined) return undefined
  const brands: BrowserBrand[] = []
  for (const [, brand, version] of value.matchAll(/(?:^|,)\s*"((?:[^"\\]|\\["\\])*)"\s*;\s*v="([^"\\]*)"(?=\s*(?:,|$))/gu)) {
    if (!brand || !version || !numericVersion.test(version)) continue
    brands.push({ brand: brand.replace(/\\(["\\])/gu, '$1'), version })
  }
  return brands
}

/**
 * Read a browser description from User-Agent and Client Hint request headers without querying the browser.
 * @param headers - Fetch Headers or Node-style lowercase headers; repeated values in arrays are ignored.
 * @returns available descriptions and their evidence; neither the raw User-Agent nor credentials are returned.
 */
export function readBrowserRequestInfo(headers: BrowserRequestHeaders): BrowserRequestInfo {
  const result: ParsedBrowserRequest = { source: 'browser', missing: {}, evidence: {} }
  for (const field of requestFields) result.missing[field] = 'unavailable'
  const userAgent = requestHeader(headers, 'user-agent') ?? ''
  const ua = { ...readBrowserUserAgent(userAgent) }
  // An iOS WebView request without a browser marker may carry a compatibility OS version.
  if (ua.platform === 'iOS' && ua.browserName === undefined) delete ua.osVersion
  const platform = quotedHint(headers, 'sec-ch-ua-platform')
  if (platform && platforms.has(platform)) supply(result, 'platform', platform, 'client-hints')
  const mobile = requestHeader(headers, 'sec-ch-ua-mobile')
  if (mobile === '?0' || mobile === '?1') supply(result, 'mobile', mobile === '?1', 'client-hints')
  supply(result, 'model', readBrowserModel(quotedHint(headers, 'sec-ch-ua-model')), 'client-hints')
  const platformVersion = quotedHint(headers, 'sec-ch-ua-platform-version')
  if (platformVersion && numericVersion.test(platformVersion) && !/^0(?:\.0)*$/u.test(platformVersion)) {
    supply(result, 'platformVersion', platformVersion, 'client-hints')
  }
  supply(result, 'brands', requestBrands(headers, 'sec-ch-ua'), 'client-hints')
  supply(result, 'fullVersionList', requestBrands(headers, 'sec-ch-ua-full-version-list'), 'client-hints')
  completePlatformInfo(result, ua)
  if (result.formFactor === undefined && !result.platform && /\bMobile\b/iu.test(userAgent)) {
    supply(result, 'formFactor', 'mobile', 'user-agent')
  }
  const chromiumCompatible = ua.browserName === 'Chrome' || ua.browserName === 'Chromium'
  const specificBrowser = chromiumCompatible ? undefined : ua.browserName
  const brand = selectBrand(result, specificBrowser)
  completeBrowserProduct(result, ua, brand)
  const needsChromeVersion = brand?.name === 'Chromium' || (brand?.name === 'Chrome' && brand.fullVersion === undefined)
  if (ua.browserName === 'Chrome' && needsChromeVersion) {
    const fullVersion = result.fullVersionList?.find(item => item.brand === 'Chromium')?.version
    supply(result, 'browserVersion', fullVersion, 'client-hints')
  }
  const requestInfo = { ...result, hasBrowserUserAgent: ua.browserName !== undefined || /\bMozilla\//iu.test(userAgent) }
  if (ua.osBuild !== undefined && result.platform === ua.platform) return { ...requestInfo, osBuild: ua.osBuild }
  return requestInfo
}
