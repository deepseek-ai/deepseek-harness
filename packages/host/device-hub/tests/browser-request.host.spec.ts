/** Browser description from one HTTP request before a page or Cordis context exists. */
import { describe, expect, it } from 'vitest'
import { BROWSER_DEVICE_HINTS, readBrowserRequestInfo } from '../src/browser-request.ts'

const android = 'Mozilla/5.0 (Linux; Android 10; K) Chrome/145.0.0.0 Mobile Safari/537.36'
const chrome = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/145.0.0.0 Safari/537.36'

describe('browser request information', () => {
  it('reads requested hints from Fetch headers without exposing the request or reduced UA values', () => {
    const hints = new Headers({
      'user-agent': android,
      'sec-ch-ua-platform': '"Android"',
      'sec-ch-ua-mobile': '?1',
      'sec-ch-ua-model': '"Pixel 8"',
      'sec-ch-ua-platform-version': '"15.0.0"',
      'sec-ch-ua-full-version-list': '"Google Chrome";v="145.0.7212.17", "Not/A)Brand";v="99.0.0.0"',
    })
    expect(BROWSER_DEVICE_HINTS.split(', ').every(name => hints.has(name))).toBe(true)
    const result = readBrowserRequestInfo(hints)
    expect(result).toMatchObject({
      source: 'browser', platform: 'Android', mobile: true, model: 'Pixel 8',
      platformVersion: '15.0.0', osVersion: '15',
      browserName: 'Chrome', browserVersion: '145.0.7212.17', formFactor: 'mobile',
      hasBrowserUserAgent: true,
    })
    expect(result).not.toHaveProperty('userAgent')
  })

  it('does not describe placeholders or conflicting UA platform details', () => {
    const result = readBrowserRequestInfo({
      'user-agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/145.0.0.0',
      'sec-ch-ua-platform': '"Windows"',
      'sec-ch-ua-model': '"K"',
      'sec-ch-ua-platform-version': '"0.0.0"',
    })
    expect(result).toMatchObject({ platform: 'Windows', browserName: 'Chrome', browserVersion: '145' })
    expect(result).not.toHaveProperty('model')
    expect(result).not.toHaveProperty('osVersion')
    expect(result).not.toHaveProperty('platformVersion')
  })

  it.each([
    ['Windows', '0.1.0', '7'],
    ['Windows', '0.2.0', '8'],
    ['Windows', '0.3.0', '8.1'],
    ['Windows', '10.0.0', '10'],
    ['Windows', '19.0.0', '11'],
    ['Android', '15.1.0', '15.1'],
    ['macOS', '15.2.0', '15.2'],
    ['Chrome OS', '156.0.1', '156.0.1'],
  ])('maps the %s platform hint %s to OS version %s', (platform, platformVersion, osVersion) => {
    expect(readBrowserRequestInfo({
      'sec-ch-ua-platform': `"${platform}"`,
      'sec-ch-ua-platform-version': `"${platformVersion}"`,
    })).toMatchObject({ platformVersion, osVersion, evidence: { osVersion: 'client-hints' } })
  })

  it.each([
    ['Windows', '12.0.0'],
    ['Android', '0.1.0'],
    ['Android', '1.2.3.4.5'],
    ['Linux', '6.11.0'],
  ])('retains the %s platform hint %s without an OS version', (platform, platformVersion) => {
    const result = readBrowserRequestInfo({
      'sec-ch-ua-platform': `"${platform}"`,
      'sec-ch-ua-platform-version': `"${platformVersion}"`,
    })
    expect(result.platformVersion).toBe(platformVersion)
    expect(result.osVersion).toBeUndefined()
  })

  it('omits an Android locale when no model is advertised', () => {
    const result = readBrowserRequestInfo({
      'user-agent': 'Mozilla/5.0 (Linux; Android 13; en-US) Chrome/145.0.1',
    })
    expect(result).toMatchObject({ platform: 'Android', osVersion: '13' })
    expect(result).not.toHaveProperty('model')
  })

  it('reads the Android model after WebView and locale flags', () => {
    expect(readBrowserRequestInfo({
      'user-agent': 'Mozilla/5.0 (Linux; Android 13; wv; en-US; Pixel 7 Build/ABCD) Chrome/145.0.1',
    })).toMatchObject({ platform: 'Android', model: 'Pixel 7', osVersion: '13' })
  })

  it('uses a Chromium full version for a Chrome UA with an invalid Chrome full version', () => {
    expect(readBrowserRequestInfo({
      'user-agent': chrome,
      'sec-ch-ua': '"Google Chrome";v="145", "Chromium";v="145"',
      'sec-ch-ua-full-version-list': '"Google Chrome";v="unknown", "";v="145", "Firefox";v="", "Chromium";v="145.0.7212.18"',
    })).toMatchObject({ browserName: 'Chrome', browserVersion: '145.0.7212.18' })
  })

  it.each([undefined, 'Chromium/145.0.0.0'])('uses the Chromium brand with User-Agent %s', (userAgent) => {
    expect(readBrowserRequestInfo({
      'user-agent': userAgent,
      'sec-ch-ua': '"Chromium";v="145"',
    })).toMatchObject({ browserName: 'Chromium', browserVersion: '145', evidence: { browserName: 'client-hints' } })
  })

  it('uses the version from User-Agent when the matching brand supplies only its major version', () => {
    expect(readBrowserRequestInfo({
      'user-agent': 'Mozilla/5.0 Firefox/146.0.2',
      'sec-ch-ua': '"Firefox";v="146"',
    })).toMatchObject({ browserName: 'Firefox', browserVersion: '146.0.2', evidence: { browserVersion: 'user-agent' } })
  })

  it.each([
    ['Edg/145.0.0.0', 'Edge', '145'],
    ['Electron/40.0.0', 'Electron', '40.0.0'],
  ])('keeps %s distinct from its Chromium compatibility tokens', (token, browserName, browserVersion) => {
    expect(readBrowserRequestInfo({
      'user-agent': chrome + ' ' + token,
      'sec-ch-ua-full-version-list': '"Chromium";v="145.0.7212.18", "Google Chrome";v="145.0.7212.18"',
    })).toMatchObject({ browserName, browserVersion })
  })

  it.each(['Brave', 'DuckDuckGo'])('recognizes the specific %s brand in a Chrome-compatible request', (browserName) => {
    expect(readBrowserRequestInfo({
      'user-agent': chrome,
      'sec-ch-ua-full-version-list': '"Chromium";v="145.0.7212.18", "' + browserName + '";v="1.2.3.4"',
    })).toMatchObject({ browserName, browserVersion: '1.2.3.4' })
  })

  it('preserves known names without treating Safari build or absent Firefox versions as product versions', () => {
    for (const [ua, browserName] of [['Safari/604.1', 'Safari'], ['Firefox/', 'Firefox']]) {
      const result = readBrowserRequestInfo({ 'user-agent': ua })
      expect(result).toMatchObject({ browserName, hasBrowserUserAgent: true })
      expect(result).not.toHaveProperty('browserVersion')
    }
    const webView = readBrowserRequestInfo({
      'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
    })
    expect(webView).toMatchObject({ platform: 'iOS', formFactor: 'mobile', hasBrowserUserAgent: true })
    expect(webView).not.toHaveProperty('browserName')
    expect(webView).not.toHaveProperty('osVersion')
  })

  it('reports the Chrome OS build separately from product versions', () => {
    const userAgent = 'Mozilla/5.0 (X11; CrOS x86_64 15964.67.0) Chrome/145.0.0.0'
    const result = readBrowserRequestInfo({ 'user-agent': userAgent })
    expect(result).toMatchObject({ platform: 'Chrome OS', osBuild: '15964.67.0', formFactor: 'desktop' })
    expect(result).not.toHaveProperty('osVersion')
    expect(readBrowserRequestInfo({
      'user-agent': userAgent, 'sec-ch-ua-platform': '"Linux"',
    })).not.toHaveProperty('osBuild')
    const withoutBuild = readBrowserRequestInfo({ 'user-agent': 'Mozilla/5.0 (X11; CrOS x86_64)' })
    expect(withoutBuild).toMatchObject({ platform: 'Chrome OS' })
    expect(withoutBuild).not.toHaveProperty('osBuild')
  })

  it('reads dotted macOS versions and omits the frozen compatibility version', () => {
    const read = (version: string) => readBrowserRequestInfo({
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X ' + version + ') Version/17.6 Safari/605.1.15',
    })
    expect(read('14.7')).toMatchObject({ platform: 'macOS', osVersion: '14.7' })
    expect(read('10.15.7')).not.toHaveProperty('osVersion')
  })

  it('reads hints without UA and ignores repeated Node header values', () => {
    expect(readBrowserRequestInfo({
      'user-agent': [chrome, android],
      'sec-ch-ua-platform': '"Android"',
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-model': '"Acme \\"Model\\""',
      'sec-ch-ua-full-version-list': '"Microsoft Edge";v="145.0.1"',
    })).toMatchObject({
      hasBrowserUserAgent: false, platform: 'Android', mobile: false, model: 'Acme "Model"',
      browserName: 'Edge', browserVersion: '145.0.1',
    })
    expect(readBrowserRequestInfo({ 'user-agent': 'test-client' })).toMatchObject({ hasBrowserUserAgent: false, evidence: {} })
    expect(readBrowserRequestInfo({ 'user-agent': 'example Mobile' })).toMatchObject({ formFactor: 'mobile' })
  })
})
