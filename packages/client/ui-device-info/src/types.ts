/** Browser device descriptions and the Client Cordis service interface. */

/** The browser could not supply a field. */
export type DeviceInfoMissingReason = 'unsupported' | 'unavailable'

/** Device classes identifiable from browser-provided signals. */
export type BrowserFormFactor = 'desktop' | 'mobile' | 'tablet' | 'tv' | 'xr' | 'automotive' | 'watch' | 'eink'

/** Optional descriptions that the Client can read synchronously. */
export type BrowserInfoField = 'platform' | 'browserName' | 'browserVersion' | 'osVersion' | 'formFactor' | 'model'

/** Device and software descriptions read synchronously from the current Web document. */
export interface BrowserDeviceInfo {
  readonly source: 'browser'
  /** Operating-system family. */
  readonly platform?: string
  /** Browser name when the available signals identify one. */
  readonly browserName?: string
  /** Detected version of the same browser identified by browserName. */
  readonly browserVersion?: string
  /** Interpreted operating-system version, at the precision the source provides. */
  readonly osVersion?: string
  /** Most specific device class supported by the available signals. */
  readonly formFactor?: BrowserFormFactor
  /** Model name or code when the browser supplies one. */
  readonly model?: string
  /** Source of each available field. Browser features can refine a User-Agent result. */
  readonly evidence: Partial<Record<BrowserInfoField, 'user-agent' | 'browser-feature'>>
  /** Reasons for descriptions unavailable from the current browser. */
  readonly missing: Partial<Record<BrowserInfoField, DeviceInfoMissingReason>>
}

/** On-demand browser information in the current page, without storage or transmission. */
export interface DeviceInfoService {
  /**
   * Read the information available in the current browser synchronously.
   * @returns available descriptions and reasons for missing fields.
   */
  getClientInfo(): BrowserDeviceInfo
}
