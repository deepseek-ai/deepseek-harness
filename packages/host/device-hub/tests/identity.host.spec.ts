import { expect, it } from 'vitest'
import { readBrowserDeviceDetails } from '../src/identity.ts'

const androidHeaders = {
  'user-agent': 'Mozilla/5.0 (Linux; Android 10; K) Chrome/145.0.0.0 Mobile Safari/537.36',
  'sec-ch-ua-platform': '"Android"',
  'sec-ch-ua-model': '"Pixel 8"',
  'sec-ch-ua-platform-version': '"15.0.0"',
  'sec-ch-ua-full-version-list': '"Google Chrome";v="145.0.7212.17"',
}

it('keeps the reported model and version precision for an Android phone', () => {
  expect(readBrowserDeviceDetails(new Headers(androidHeaders))).toEqual({
    kind: 'phone',
    platform: 'android',
    model: 'Pixel 8',
    platformVersion: '15.0.0',
    browser: { name: 'Chrome', version: '145.0.7212.17' },
  })
})

it('omits a model and platform version that disagree with the signed platform', () => {
  expect(readBrowserDeviceDetails(androidHeaders, 'ios')).toEqual({
    kind: 'phone',
    platform: 'ios',
    browser: { name: 'Chrome', version: '145.0.7212.17' },
  })
})

it('omits the Windows API contract version and uses the directory browser name', () => {
  expect(readBrowserDeviceDetails({
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/145.0.0.0 Edg/145.0.1',
    'sec-ch-ua-platform': '"Windows"',
    'sec-ch-ua-platform-version': '"15.0.0"',
  })).toEqual({
    kind: 'browser', platform: 'windows', browser: { name: 'Microsoft Edge', version: '145.0.1' },
  })
})

it('uses the operating system version reported by an iPhone browser', () => {
  expect(readBrowserDeviceDetails({
    'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4_1 like Mac OS X) Safari/604.1',
  })).toEqual({
    kind: 'phone', platform: 'ios', platformVersion: '17.4.1', browser: { name: 'Safari' },
  })
})

it('uses the browser-reported build for Chrome OS', () => {
  expect(readBrowserDeviceDetails({
    'user-agent': 'Mozilla/5.0 (X11; CrOS x86_64 15964.67.0) Chrome/145.0.0.0',
  })).toEqual({
    kind: 'browser', platform: 'chromeos', platformVersion: '15964.67.0',
    browser: { name: 'Chrome', version: '145' },
  })
})

it('classifies Electron as desktop without inventing an operating system version', () => {
  expect(readBrowserDeviceDetails({
    'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/145.0.0.0 Electron/40.0.0',
  })).toEqual({
    kind: 'desktop', platform: 'linux', browser: { name: 'Electron', version: '40.0.0' },
  })
})

it('classifies requests with only a mobile hint or no device information', () => {
  expect(readBrowserDeviceDetails({ 'sec-ch-ua-mobile': '?1' })).toEqual({ kind: 'phone' })
  expect(readBrowserDeviceDetails({})).toEqual({ kind: 'unknown' })
})
