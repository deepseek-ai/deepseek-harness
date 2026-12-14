/** Page-reported device details and their precedence in the directory. */
import { readBrowserModel } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'
import type { BrowserDetailsReport, DeviceBrowserInfo, DeviceIdentity } from './types.ts'

const text = z.string().max(128).trim().regex(/^[^\p{Cc}\p{Cf}]+$/u)
const version = z.string().max(32).regex(/^\d+(?:\.\d+)*$/u)
const schema = z.strictObject({
  platform: z.string().max(128).regex(/^[^\p{Cc}\p{Cf}]+$/u).regex(/\S/u).optional(),
  platformVersion: version.optional(),
  model: text.optional(),
  browser: z.strictObject({ name: text, version: version.optional() }).optional(),
  desktopModeIPad: z.literal(true).optional(),
})
const browserNames = new Map([['Edge', 'Microsoft Edge'], ['Samsung Internet', 'Samsung Internet for Android']])

/**
 * Compare platform names with the compact lowercase spelling used in browser logins.
 * @param left - one observed platform name.
 * @param right - the other observed platform name.
 * @returns whether both names identify the same platform, or both are absent.
 */
export function sameBrowserPlatform(left: string | undefined, right: string | undefined): boolean {
  return left?.toLowerCase().replaceAll(' ', '') === right?.toLowerCase().replaceAll(' ', '')
}

/**
 * Normalize a browser name for display regardless of how it was collected.
 * @param name - browser name returned by a User-Agent or Client Hints reader.
 * @returns the device directory's name for the browser.
 */
export function directoryBrowserName(name: string): string {
  return browserNames.get(name) ?? name
}

/**
 * Validate and snapshot the display fields of a browser report.
 * @param input - decoded request fields from the browser page.
 * @returns bounded display details, or undefined if invalid.
 */
export function readBrowserDetailsReport(input: BrowserDetailsReport): BrowserDetailsReport | undefined {
  const result = schema.safeParse(input)
  if (!result.success) return
  const { platform, platformVersion, model, browser, desktopModeIPad } = result.data
  if (desktopModeIPad && !sameBrowserPlatform(platform, 'iOS')) return
  if (platform === undefined && (model !== undefined || platformVersion !== undefined)) return
  const disclosedModel = readBrowserModel(model)
  const details: BrowserDetailsReport = {
    ...(platform === undefined ? {} : { platform }),
    ...(platformVersion === undefined ? {} : { platformVersion }),
    ...(disclosedModel === undefined ? {} : { model: disclosedModel }),
    ...(desktopModeIPad === undefined ? {} : { desktopModeIPad }),
  }
  if (browser === undefined) return details
  const name = directoryBrowserName(browser.name)
  return { ...details, browser: { name, ...(browser.version === undefined ? {} : { version: browser.version }) } }
}

function preferredBrowser(primary: DeviceBrowserInfo | undefined, fallback: DeviceBrowserInfo | undefined): DeviceBrowserInfo | undefined {
  if (primary === undefined) return fallback
  if (primary.name === fallback?.name) {
    const version = primary.version
    if (version === undefined || fallback.version?.startsWith(`${version}.`)) return fallback
  }
  return primary
}

/**
 * Keep earlier page details when a later report omits them.
 * @param current - the most recent page report.
 * @param earlier - display details already observed for this login or retained row.
 * @returns the combined report, with platform-specific fields kept together.
 */
export function mergeBrowserDetails(current: BrowserDetailsReport, earlier: BrowserDetailsReport | undefined): BrowserDetailsReport {
  if (earlier === undefined) return current
  const platform = current.platform ?? earlier.platform
  const samePlatform = sameBrowserPlatform(platform, earlier.platform)
  const model = current.model ?? (samePlatform ? earlier.model : undefined)
  const platformVersion = current.platformVersion ?? (samePlatform ? earlier.platformVersion : undefined)
  const browser = preferredBrowser(current.browser, earlier.browser)
  const desktopModeIPad = current.desktopModeIPad ?? (samePlatform ? earlier.desktopModeIPad : undefined)
  return {
    ...(platform === undefined ? {} : { platform }),
    ...(model === undefined ? {} : { model }),
    ...(platformVersion === undefined ? {} : { platformVersion }),
    ...(browser === undefined ? {} : { browser }),
    ...(desktopModeIPad === undefined ? {} : { desktopModeIPad }),
  }
}

/**
 * Add page details to the provider's description without changing its stored login facts.
 * @param identity - the directory's description before applying this page report.
 * @param details - validated fields belonging to a browser login on this row.
 * @returns a description for directory readers.
 */
export function withBrowserDetails(identity: DeviceIdentity, details: BrowserDetailsReport): DeviceIdentity {
  const { id, kind, secure, platform: reportedPlatform } = identity
  const browserKind = kind === 'browser' || kind === 'unknown' || kind === 'phone'
  const platform = details.platform ?? reportedPlatform
  const matchesLogin = sameBrowserPlatform(platform, reportedPlatform)
  const model = (matchesLogin ? identity.model : undefined) ?? details.model
  const platformVersion = (matchesLogin ? identity.platformVersion : undefined) ?? details.platformVersion
  const browser = preferredBrowser(identity.browser, details.browser)
  return {
    id, kind: details.desktopModeIPad && browserKind ? 'phone' : kind, secure,
    ...(platform === undefined ? {} : { platform }),
    ...(platformVersion === undefined ? {} : { platformVersion }),
    ...(model === undefined ? {} : { model }),
    ...(browser === undefined ? {} : { browser }),
  }
}
