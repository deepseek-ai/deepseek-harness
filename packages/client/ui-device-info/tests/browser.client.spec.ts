/** Browser information from User-Agent tokens and the iPad browser features. */
import { afterEach, expect, it, vi } from 'vitest'
import { getClientInfo } from '../src/browser.ts'
import type { BrowserDeviceInfo, BrowserInfoField } from '../src/types.ts'

afterEach(() => { vi.unstubAllGlobals() })

const allFields: readonly BrowserInfoField[] = [
  'platform', 'browserName', 'browserVersion', 'osVersion', 'formFactor', 'model',
]
const androidUA = 'Mozilla/5.0 (Linux; Android 14; SM-S928B Build/UP1A) AppleWebKit/537.36 Chrome/130.0.6723.91 Mobile Safari/537.36'
const macUA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15'

function describeClient(): BrowserDeviceInfo {
  const result = getClientInfo()
  for (const field of allFields) {
    if (result[field] === undefined) {
      expect(result.evidence[field], field).toBeUndefined()
      expect(result.missing[field], field).toBeDefined()
    } else {
      expect(result.evidence[field], field).toBeDefined()
      expect(result.missing[field], field).toBeUndefined()
    }
  }
  return result
}

it('identifies Firefox and Linux from the User-Agent', () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0' })
  expect(describeClient()).toMatchObject({
    source: 'browser', platform: 'Linux', browserName: 'Firefox', browserVersion: '133.0', formFactor: 'desktop',
    evidence: { platform: 'user-agent', browserName: 'user-agent', browserVersion: 'user-agent', formFactor: 'user-agent' },
    missing: { model: 'unavailable', osVersion: 'unavailable' },
  })
})

it('identifies headless Chrome from its own User-Agent token', () => {
  const userAgent = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 HeadlessChrome/130.0.6723.91 Safari/537.36'
  vi.stubGlobal('navigator', { userAgent })
  expect(describeClient()).toMatchObject({ browserName: 'Chrome', browserVersion: '130.0.6723.91', evidence: { browserName: 'user-agent' } })
})

it.each([
  ['Version/18.0 Mobile/15E148 Safari/604.1', 'Safari', '18.0'],
  ['FxiOS/133.2 Mobile/15E148 Safari/605.1.15', 'Firefox', '133.2'],
  ['CriOS/130.0.6723.91 Mobile/15E148 Safari/604.1', 'Chrome', '130.0.6723.91'],
  ['CriOS/130.0.6723.91 Mobile/15E148 Safari/604.1 EdgiOS/130.0.2849.68', 'Edge', '130.0.2849.68'],
] as const)('identifies the explicit iPhone browser token in %s', (tail, name, version) => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 ' + tail })
  const result = describeClient()
  expect(result).toMatchObject({ platform: 'iOS', osVersion: '18.0', formFactor: 'mobile', browserName: name, browserVersion: version })
  expect(result.model).toBeUndefined()
})

it('reads Android model codes and selects Samsung Internet before Chrome', () => {
  vi.stubGlobal('navigator', { userAgent: androidUA + ' SamsungBrowser/27.0' })
  expect(describeClient()).toMatchObject({
    platform: 'Android', model: 'SM-S928B', osVersion: '14', browserName: 'Samsung Internet', browserVersion: '27.0',
    evidence: { model: 'user-agent', osVersion: 'user-agent' },
  })
})

it.each(['K', 'K Build/ABC', 'wv', 'rv:133.0', 'Build/ABC', 'Tablet', 'unknown', 'armv8l'])('does not treat Android %s as a model', (token) => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 10; ' + token + ') Chrome/130.0.0.0 Mobile Safari/537.36' })
  const result = describeClient()
  expect(result.model).toBeUndefined()
  if (token.startsWith('K')) expect(result.osVersion).toBeUndefined()
})

it('retains an actual model after optional Android locale and build tokens', () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 8.1; U; en-US; Pixel 2 Build/OPM1; wv) Version/4.0 Chrome/70.0.1.2 Mobile Safari/537.36' })
  expect(describeClient()).toMatchObject({ model: 'Pixel 2', osVersion: '8.1' })
})

it.each([
  [macUA, 'macOS'],
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36', 'Windows'],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) Version/26.0 Mobile/15E148 Safari/604.1', 'iOS'],
] as const)('omits an OS version from frozen or ambiguous UA %s', (userAgent, platform) => {
  vi.stubGlobal('navigator', { userAgent })
  const result = describeClient()
  expect(result.platform).toBe(platform)
  expect(result.osVersion).toBeUndefined()
})

it('uses the iOS standalone feature with touch and desktop UA to classify iPad', () => {
  vi.stubGlobal('navigator', {
    userAgent: macUA.replace('10_15_7', '14_7'), platform: 'MacIntel', maxTouchPoints: 5, standalone: false,
  })
  const result = describeClient()
  expect(result).toMatchObject({ platform: 'iOS', formFactor: 'tablet', evidence: { platform: 'browser-feature', formFactor: 'browser-feature' } })
  expect(result.model).toBeUndefined()
  expect(result.osVersion).toBeUndefined()
  vi.stubGlobal('navigator', { userAgent: macUA, platform: 'MacIntel', maxTouchPoints: 5 })
  expect(describeClient()).toMatchObject({ platform: 'macOS', formFactor: 'desktop' })
})

it.each([
  ['Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) Version/17.5 Safari/604.1', 'iOS', 'tablet', '17.5'],
  ['Mozilla/5.0 (Linux; Android 14; Tablet) Chrome/130.0.0.0 Safari/537.36', 'Android', 'tablet', '14'],
  ['Mozilla/5.0 (Linux; Android 14; Pixel C) Chrome/130.0.0.0 Safari/537.36', 'Android', undefined, '14'],
  ['Mozilla/5.0 (Windows NT 6.3) Firefox/130.0', 'Windows', 'desktop', '8.1'],
  ['Mozilla/5.0 (X11; CrOS x86_64 16033.0.0) Chrome/130.0.0.0', 'Chrome OS', 'desktop', undefined],
  ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_14_6) Version/13.1 Safari/605.1.15', 'macOS', 'desktop', '10.14.6'],
  ['Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0) SamsungBrowser/4.0', 'Linux', 'tv', undefined],
  ['Mozilla/5.0 (Linux; Android 12; Quest 3) OculusBrowser/30.0 Chrome/130.0.0.0', 'Android', 'xr', '12'],
] as const)('extracts only categories and OS versions present in %s', (userAgent, platform, formFactor, osVersion) => {
  vi.stubGlobal('navigator', { userAgent })
  const result = describeClient()
  expect(result.platform).toBe(platform)
  expect(result.formFactor).toBe(formFactor)
  expect(result.osVersion).toBe(osVersion)
})

it('can be imported and called without a browser or authenticated context', () => {
  vi.stubGlobal('navigator', undefined)
  const result = describeClient()
  expect(result.source).toBe('browser')
  expect(result.evidence).toEqual({})
  expect(result.missing).toEqual(Object.fromEntries(allFields.map(name => [name, 'unsupported'])))
})

it('returns synchronously without reading Client Hints', () => {
  const readUserAgentData = vi.fn(() => ({
    platform: 'Android',
    getHighEntropyValues: async () => ({ model: 'Pixel 8', platformVersion: '15.0.0' }),
  }))
  const navigator = { userAgent: 'Mozilla/5.0 (Linux; Android 10; K) Chrome/130.0.0.0 Mobile Safari/537.36' }
  Object.defineProperty(navigator, 'userAgentData', { get: readUserAgentData })
  vi.stubGlobal('navigator', navigator)
  const result = describeClient()
  expect(result).toMatchObject({
    platform: 'Android', browserName: 'Chrome', browserVersion: '130', formFactor: 'mobile',
    missing: { model: 'unavailable', osVersion: 'unavailable' },
  })
  expect(result).not.toHaveProperty('then')
  expect(result).not.toHaveProperty('model')
  expect(result).not.toHaveProperty('osVersion')
  expect(readUserAgentData).not.toHaveBeenCalled()
})
