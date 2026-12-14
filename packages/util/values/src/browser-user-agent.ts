/** Browser, operating-system and device details read from explicit User-Agent tokens. */

interface BrowserUserAgentInfo {
  readonly platform?: string
  readonly browserName?: string
  readonly browserVersion?: string
  readonly osVersion?: string
  readonly osBuild?: string
  readonly formFactor?: 'desktop' | 'mobile' | 'tablet' | 'tv' | 'xr'
  readonly model?: string
}

type MutableBrowserUserAgentInfo = { -readonly [K in keyof BrowserUserAgentInfo]: BrowserUserAgentInfo[K] }

const browserTokens: readonly (readonly [string, RegExp])[] = [
  ['Edge', /\bEdg(?:e|A|iOS)?\/(\d+(?:\.\d+)*)?/i],
  ['Opera', /\b(?:OPR|OPiOS)\/(\d+(?:\.\d+)*)?/i],
  ['Samsung Internet', /\bSamsungBrowser\/(\d+(?:\.\d+)*)?/i],
  ['Electron', /\bElectron\/(\d+(?:\.\d+)*)?/i],
  ['Firefox', /\b(?:Firefox|FxiOS)\/(\d+(?:\.\d+)*)?/i],
  ['Chromium', /\bChromium\/(\d+(?:\.\d+)*)?/i],
  ['Chrome', /\b(?:Chrome|CriOS|HeadlessChrome)\/(\d+(?:\.\d+)*)?/i],
]

/**
 * Omit generic and reduced-UA model placeholders while preserving disclosed model codes.
 * @param model - a browser-disclosed or UA-extracted model.
 * @returns a nonempty model or undefined when it does not identify a model.
 */
export function readBrowserModel(model: string | undefined): string | undefined {
  const value = model?.trim()
  const generic = /^(?:K|unknown|generic|android|mobile|tablet|phone|iPhone|iPad|iPod|Macintosh|MacIntel|Linux|wv|arm\w*|aarch64|x86\w*)$/i
  if (!value || generic.test(value)) return undefined
  if (/^(?:rv:|Build\/)/i.test(value)) return undefined
  return value
}

/**
 * Read only explicit UA tokens; omitted fields cannot be recovered reliably from this string.
 * @param userAgent - the browser's UA string.
 * @returns browser identity, OS and device categories or model codes when present.
 */
export function readBrowserUserAgent(userAgent: string): BrowserUserAgentInfo {
  const result: MutableBrowserUserAgentInfo = {}
  for (const [name, pattern] of browserTokens) {
    const match = pattern.exec(userAgent)
    if (!match) continue
    result.browserName = name
    if (match[1]) result.browserVersion = match[1].replace(/^(\d+)\.0\.0\.0$/, '$1')
    break
  }
  if (result.browserName === undefined && /\bSafari\//i.test(userAgent)) {
    result.browserName = 'Safari'
    const version = /\bVersion\/(\d+(?:\.\d+)*)/i.exec(userAgent)?.[1]
    if (version) result.browserVersion = version
  }

  if (/\b(?:iPhone|iPad|iPod)\b/i.test(userAgent)) {
    result.platform = 'iOS'
    result.formFactor = /\biPad\b/i.test(userAgent) ? 'tablet' : 'mobile'
    const version = /\b(?:CPU(?: iPhone)? OS|iPhone OS) ([\d_]+)/i.exec(userAgent)?.[1]?.replaceAll('_', '.')
    const safariVersion = /\bVersion\/(\d+)/.exec(userAgent)?.[1]
    if (version && !(Number(safariVersion) >= 26 && Number(version.split('.')[0]) <= 18)) result.osVersion = version
  } else if (/\bAndroid\b/i.test(userAgent)) {
    result.platform = 'Android'
    const modelTokens = /\bAndroid(?:\s+[\d.]+)?;([^)]*)/i.exec(userAgent)?.[1]
      ?.split(';').map(token => token.replace(/\s+Build\/.*$/i, '').trim())
    const deviceModel = modelTokens?.find(token =>
      !/^(?:U|[a-z]{2}(?:[-_][a-z]{2})?)$/i.test(token) && readBrowserModel(token) !== undefined,
    )
    if (deviceModel !== undefined) result.model = deviceModel
    const version = /\bAndroid\s+([\d.]+)/i.exec(userAgent)?.[1]
    if (version && !(version === '10' && modelTokens?.includes('K'))) result.osVersion = version
    if (/\bMobile\b/i.test(userAgent)) result.formFactor = 'mobile'
    else if (/\bTablet\b/i.test(userAgent)) result.formFactor = 'tablet'
  } else if (/\bWindows (?:NT|Phone|CE)\b/i.test(userAgent)) {
    result.platform = 'Windows'
    result.formFactor = 'desktop'
    const versions: Readonly<Record<string, string>> = { '6.1': '7', '6.2': '8', '6.3': '8.1' }
    const version = /\bWindows NT ([\d.]+)/i.exec(userAgent)?.[1]
    const osVersion = version && versions[version]
    if (osVersion) result.osVersion = osVersion
  } else if (/\bCrOS\b/i.test(userAgent)) {
    result.platform = 'Chrome OS'
    result.formFactor = 'desktop'
    const build = /\bCrOS \S+ (\d+(?:\.\d+)*)/i.exec(userAgent)?.[1]
    if (build) result.osBuild = build
  } else if (/\bMacintosh\b/i.test(userAgent)) {
    result.platform = 'macOS'
    result.formFactor = 'desktop'
    const version = /\bMac OS X (\d+(?:[_.]\d+)*)/i.exec(userAgent)?.[1]?.replaceAll('_', '.')
    if (version && version !== '10.15.7') result.osVersion = version
  } else if (/\bLinux\b/i.test(userAgent)) {
    result.platform = 'Linux'
    result.formFactor = 'desktop'
  }

  if (/\b(?:SmartTV|Smart-TV|HbbTV|Android TV)\b/i.test(userAgent)) result.formFactor = 'tv'
  else if (/\b(?:Quest|OculusBrowser)\b/i.test(userAgent)) result.formFactor = 'xr'
  return result
}
