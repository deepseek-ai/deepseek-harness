/** Browser collection combines disclosed hints and explicit UA markers without inventing hardware identities. */
import { afterEach, expect, it, vi } from 'vitest'
import { collectBrowserInfo } from '../src/browser.ts'
import type { BrowserBrand, BrowserDeviceInfo, BrowserInfoField } from '../src/types.ts'

afterEach(() => { vi.unstubAllGlobals() })

const signal = (): AbortSignal => new AbortController().signal
const allFields: readonly BrowserInfoField[] = [
  'platform', 'mobile', 'brands', 'model', 'platformVersion', 'fullVersionList',
  'browserName', 'browserVersion', 'osVersion', 'formFactor',
]
const androidUA = 'Mozilla/5.0 (Linux; Android 14; SM-S928B Build/UP1A) AppleWebKit/537.36 Chrome/130.0.6723.91 Mobile Safari/537.36'
const macUA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15'

interface Details {
  model?: string
  platformVersion?: string
  fullVersionList?: BrowserBrand[]
  formFactors?: string[]
}

function browser(getHighEntropyValues?: (hints: string[]) => Promise<Details>, options: {
  userAgent?: string
  platform?: string
  mobile?: boolean
  brands?: BrowserBrand[]
} = {}) {
  const userAgentData = {
    platform: options.platform ?? 'Android',
    mobile: options.mobile ?? true,
    brands: options.brands ?? [{ brand: 'Not/A)Brand', version: '99' }, { brand: 'Chromium', version: '130' }],
    getHighEntropyValues,
  }
  vi.stubGlobal('navigator', { userAgentData, userAgent: options.userAgent ?? 'Mozilla/5.0 Chrome/130.0.0.0' })
  return userAgentData
}

async function collect(): Promise<BrowserDeviceInfo> {
  const result = await collectBrowserInfo(signal())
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

it('collects Firefox and Linux from UA when Client Hints are unsupported', async () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0' })
  expect(await collect()).toMatchObject({
    source: 'browser', platform: 'Linux', browserName: 'Firefox', browserVersion: '133.0', formFactor: 'desktop',
    evidence: { platform: 'user-agent', browserName: 'user-agent', browserVersion: 'user-agent', formFactor: 'user-agent' },
    missing: { brands: 'unsupported', platformVersion: 'unsupported', fullVersionList: 'unsupported' },
  })
})

it('identifies headless Chrome from its own UA token or explicit Client Hint brand', async () => {
  const userAgent = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 HeadlessChrome/130.0.6723.91 Safari/537.36'
  vi.stubGlobal('navigator', { userAgent })
  expect(await collect()).toMatchObject({ browserName: 'Chrome', browserVersion: '130.0.6723.91', evidence: { browserName: 'user-agent' } })
  browser(undefined, { userAgent: '', brands: [{ brand: 'Chromium', version: '130' }, { brand: 'HeadlessChrome', version: '130' }] })
  expect(await collect()).toMatchObject({ browserName: 'Chrome', browserVersion: '130', evidence: { browserName: 'client-hints' } })
})

it.each([
  ['Version/18.0 Mobile/15E148 Safari/604.1', 'Safari', '18.0'],
  ['FxiOS/133.2 Mobile/15E148 Safari/605.1.15', 'Firefox', '133.2'],
  ['CriOS/130.0.6723.91 Mobile/15E148 Safari/604.1', 'Chrome', '130.0.6723.91'],
  ['CriOS/130.0.6723.91 Mobile/15E148 Safari/604.1 EdgiOS/130.0.2849.68', 'Edge', '130.0.2849.68'],
] as const)('identifies the explicit iPhone browser token in %s', async (tail, name, version) => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 ' + tail })
  const result = await collect()
  expect(result).toMatchObject({ platform: 'iOS', osVersion: '18.0', formFactor: 'mobile', browserName: name, browserVersion: version })
  expect(result.model).toBeUndefined()
})

it('reads Android model codes and selects Samsung Internet before Chrome', async () => {
  vi.stubGlobal('navigator', { userAgent: androidUA + ' SamsungBrowser/27.0' })
  expect(await collect()).toMatchObject({
    platform: 'Android', model: 'SM-S928B', osVersion: '14', browserName: 'Samsung Internet', browserVersion: '27.0',
    evidence: { model: 'user-agent', osVersion: 'user-agent' },
  })
})

it.each(['K', 'K Build/ABC', 'wv', 'rv:133.0', 'Build/ABC', 'Tablet', 'unknown', 'armv8l'])('does not treat Android %s as a model', async (token) => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 10; ' + token + ') Chrome/130.0.0.0 Mobile Safari/537.36' })
  const result = await collect()
  expect(result.model).toBeUndefined()
  if (token.startsWith('K')) expect(result.osVersion).toBeUndefined()
})

it('retains an actual model after optional Android locale and build tokens', async () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 8.1; U; en-US; Pixel 2 Build/OPM1; wv) Version/4.0 Chrome/70.0.1.2 Mobile Safari/537.36' })
  expect(await collect()).toMatchObject({ model: 'Pixel 2', osVersion: '8.1' })
})

it.each([
  [macUA, 'macOS'],
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36', 'Windows'],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) Version/26.0 Mobile/15E148 Safari/604.1', 'iOS'],
] as const)('omits an OS version from frozen or ambiguous UA %s', async (userAgent, platform) => {
  vi.stubGlobal('navigator', { userAgent })
  const result = await collect()
  expect(result.platform).toBe(platform)
  expect(result.osVersion).toBeUndefined()
})

it('uses the iOS standalone feature with touch and desktop UA to classify iPad', async () => {
  vi.stubGlobal('navigator', { userAgent: macUA, platform: 'MacIntel', maxTouchPoints: 5, standalone: false })
  const result = await collect()
  expect(result).toMatchObject({ platform: 'iOS', formFactor: 'tablet', evidence: { platform: 'browser-feature', formFactor: 'browser-feature' } })
  expect(result.model).toBeUndefined()
  expect(result.osVersion).toBeUndefined()
  vi.stubGlobal('navigator', { userAgent: macUA, platform: 'MacIntel', maxTouchPoints: 5 })
  expect(await collect()).toMatchObject({ platform: 'macOS', formFactor: 'desktop' })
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
] as const)('extracts only categories and OS versions present in %s', async (userAgent, platform, formFactor, osVersion) => {
  vi.stubGlobal('navigator', { userAgent })
  const result = await collect()
  expect(result.platform).toBe(platform)
  expect(result.formFactor).toBe(formFactor)
  expect(result.osVersion).toBe(osVersion)
})

it('can be imported and called without a browser or authenticated context', async () => {
  vi.stubGlobal('navigator', undefined)
  const result = await collect()
  expect(result.source).toBe('browser')
  expect(result.evidence).toEqual({})
  expect(Object.values(result.missing)).toEqual(allFields.map(() => 'unsupported'))
})

it('preserves raw brand lists while selecting the specific browser and its full version', async () => {
  const fullVersionList = [
    { brand: 'Not/A)Brand', version: '99.0.0.0' },
    { brand: 'Chromium', version: '130.0.6723.91' },
    { brand: 'Microsoft Edge', version: '130.0.2849.68' },
  ]
  const read = vi.fn(async () => ({ model: 'Pixel 7', platformVersion: '15.0.0', fullVersionList, formFactors: ['Mobile'] }))
  const chromium = { brand: 'Chromium', version: '130' }
  const brands = [chromium, { brand: 'Microsoft Edge', version: '130' }, { brand: 'Not/A)Brand', version: '99' }]
  browser(read, { brands })
  const result = await collect()
  expect(read).toHaveBeenCalledExactlyOnceWith(['model', 'platformVersion', 'fullVersionList', 'formFactors'])
  expect(result).toMatchObject({
    source: 'browser', platform: 'Android', mobile: true, brands, fullVersionList,
    model: 'Pixel 7', platformVersion: '15.0.0', osVersion: '15', browserName: 'Edge', browserVersion: '130.0.2849.68',
    formFactor: 'mobile', missing: {},
  })
  expect(Object.values(result.evidence).every(value => value === 'client-hints')).toBe(true)
  chromium.brand = 'changed later'
  fullVersionList[0]!.version = 'changed later'
  expect(result.brands?.[0]?.brand).toBe('Chromium')
  expect(result.fullVersionList?.[0]?.version).toBe('99.0.0.0')
})

it.each([
  ['0.1.0', '7'], ['0.2.0', '8'], ['0.3.0', '8.1'], ['1.0.0', '10'], ['10.0.0', '10'],
  ['13.0.0', '11'], ['19.0.0', '11'], ['11.0.0', undefined], ['12.0.0', undefined], ['0.0.0', undefined], ['', undefined],
] as const)('interprets Windows hint %s without changing the raw value', async (platformVersion, version) => {
  browser(async () => ({ platformVersion }), { platform: 'Windows', mobile: false, userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0.0.0' })
  const result = await collect()
  expect(result.osVersion).toBe(version)
  if (platformVersion) expect(result.platformVersion).toBe(platformVersion)
  else expect(result.platformVersion).toBeUndefined()
})

it.each([
  ['macOS', '15.2.0', '15.2'], ['Chrome OS', '156.0.1', '156.0.1'],
  ['Android', '0.0.0', undefined], ['Android', 'not-a-version', undefined], ['Linux', '6.11.0', undefined],
] as const)('interprets the platform-specific hint %s %s without conflating Linux kernel versions', async (platform, platformVersion, osVersion) => {
  browser(async () => ({ platformVersion }), { platform, mobile: false, userAgent: '' })
  const result = await collect()
  expect(result.platformVersion).toBe(platformVersion)
  expect(result.osVersion).toBe(osVersion)
})

it('keeps low-entropy data and uses UA when the detailed API or platform value is absent', async () => {
  const hints = browser(undefined, { platform: '', mobile: false, userAgent: androidUA })
  const result = await collect()
  expect(result).toMatchObject({
    platform: 'Android', mobile: false, brands: hints.brands, model: 'SM-S928B', osVersion: '14',
    missing: { platformVersion: 'unsupported', fullVersionList: 'unsupported' },
    evidence: { platform: 'user-agent', model: 'user-agent' },
  })
})

it('fills an empty disclosed model from UA and retains an empty disclosed full-version list', async () => {
  browser(async () => ({ model: '', platformVersion: '', fullVersionList: [] }), { userAgent: androidUA })
  expect(await collect()).toMatchObject({
    model: 'SM-S928B', fullVersionList: [], evidence: { model: 'user-agent', fullVersionList: 'client-hints' },
    missing: { platformVersion: 'unavailable' },
  })
})

it('uses a more precise UA browser version only for the same identified browser', async () => {
  browser(undefined, { userAgent: androidUA, brands: [{ brand: 'Google Chrome', version: '130' }] })
  expect(await collect()).toMatchObject({ browserName: 'Chrome', browserVersion: '130.0.6723.91', evidence: { browserName: 'client-hints', browserVersion: 'user-agent' } })
  browser(undefined, { userAgent: androidUA, brands: [{ brand: 'Brave', version: '' }, { brand: 'Chromium', version: '130' }] })
  const result = await collect()
  expect(result.browserName).toBe('Brave')
  expect(result.browserVersion).toBeUndefined()
  browser(undefined, { brands: [{ brand: 'Google Chrome', version: '130' }] })
  expect(await collect()).toMatchObject({ browserVersion: '130', evidence: { browserVersion: 'client-hints' } })
})

it('uses the explicit UA browser when CH only identifies Chromium or an unrecognized brand', async () => {
  browser(undefined, { userAgent: androidUA + ' EdgA/130.0.2849.68' })
  expect(await collect()).toMatchObject({ browserName: 'Edge', browserVersion: '130.0.2849.68', evidence: { browserName: 'user-agent' } })
  browser(undefined, { brands: [{ brand: 'Not/A)Brand', version: '99' }, { brand: 'Example Browser', version: '1' }], userAgent: '' })
  const result = await collect()
  expect(result.browserName).toBeUndefined()
  expect(result.browserVersion).toBeUndefined()
})

it('does not combine Android UA details with a conflicting CH platform', async () => {
  browser(async () => ({}), { platform: 'Windows', mobile: false, userAgent: androidUA })
  const result = await collect()
  expect(result.platform).toBe('Windows')
  expect(result.model).toBeUndefined()
  expect(result.osVersion).toBeUndefined()
  expect(result.formFactor).toBeUndefined()
})

it.each([
  ['Desktop', 'desktop'], ['Mobile', 'mobile'], ['Tablet', 'tablet'], ['TV', 'tv'],
  ['XR', 'xr'], ['Automotive', 'automotive'], ['Watch', 'watch'], ['EInk', 'eink'],
] as const)('reads disclosed form factor %s', async (factor, expected) => {
  browser(async () => ({ formFactors: [factor] }), { mobile: false, userAgent: '' })
  expect(await collect()).toMatchObject({ formFactor: expected, evidence: { formFactor: 'client-hints' } })
})

it('ignores unknown form factors and prefers a unique specific category over broad categories', async () => {
  browser(async () => ({ formFactors: ['toString', 'Future', 'Mobile', 'Tablet'] }), { mobile: false, userAgent: '' })
  expect((await collect()).formFactor).toBe('tablet')
  browser(async () => ({ formFactors: ['toString', 'constructor'] }), { mobile: false, userAgent: '' })
  expect((await collect()).formFactor).toBeUndefined()
  browser(async () => ({ formFactors: ['Tablet', 'XR'] }), { mobile: false, userAgent: '' })
  expect((await collect()).formFactor).toBeUndefined()
  browser(async () => ({ formFactors: ['Future'] }), { mobile: false, userAgent: androidUA })
  expect(await collect()).toMatchObject({ formFactor: 'mobile', evidence: { formFactor: 'user-agent' } })
})

it.each([
  [new DOMException('denied by browser', 'NotAllowedError'), 'permission-denied'],
  [new Error('unavailable browser source'), 'query-failed'],
] as const)('fills UA details while preserving missing CH reasons after %s', async (error, reason) => {
  browser(() => Promise.reject(error), { userAgent: androidUA })
  expect(await collect()).toMatchObject({
    source: 'browser', platform: 'Android', model: 'SM-S928B', osVersion: '14',
    evidence: { model: 'user-agent', osVersion: 'user-agent' },
    missing: { platformVersion: reason, fullVersionList: reason },
  })
})

it('reports a synchronous browser refusal as a failed query', async () => {
  browser(() => { throw new Error('query refused') })
  expect((await collect()).missing.model).toBe('query-failed')
})

it('does not start collection after cancellation', async () => {
  const read = vi.fn(async () => ({}))
  browser(read)
  const controller = new AbortController()
  const reason = new Error('caller ended')
  controller.abort(reason)
  await expect(collectBrowserInfo(controller.signal)).rejects.toBe(reason)
  expect(read).not.toHaveBeenCalled()
})

it('cancels a pending browser query and observes its later rejection', async () => {
  const query = Promise.withResolvers<{ model: string }>()
  browser(() => query.promise)
  const controller = new AbortController()
  const result = collectBrowserInfo(controller.signal)
  const reason = new Error('caller ended')
  const rejected = expect(result).rejects.toBe(reason)
  controller.abort(reason)
  await rejected
  query.reject(new Error('late browser failure'))
  await Promise.resolve()
})

it('rejects cancellation even when browser completion has already queued a result', async () => {
  const query = Promise.withResolvers<{ model: string }>()
  browser(() => query.promise)
  const controller = new AbortController()
  const result = collectBrowserInfo(controller.signal)
  const reason = new Error('caller ended')
  const rejected = expect(result).rejects.toBe(reason)
  query.resolve({ model: 'disclosed too late' })
  controller.abort(reason)
  await rejected
})
