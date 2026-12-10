/** Browser device descriptions and the Client Cordis service interface. */

/** A browser or request source could not supply a field. */
export type DeviceInfoMissingReason = 'unsupported' | 'unavailable'

/** One browser-reported brand; lists can contain deliberately fictitious brands. */
export interface BrowserBrand {
  readonly brand: string
  readonly version: string
}

/** Device classes identifiable from browser-provided signals. */
export type BrowserFormFactor = 'desktop' | 'mobile' | 'tablet' | 'tv' | 'xr' | 'automotive' | 'watch' | 'eink'

/** Optional descriptions that the Client can read synchronously. */
export type BrowserInfoField = 'platform' | 'browserName' | 'browserVersion' | 'osVersion' | 'formFactor' | 'model'

/** Optional descriptions extracted from the browser's HTTP request headers. */
export type BrowserRequestInfoField = BrowserInfoField | 'mobile' | 'brands' | 'platformVersion' | 'fullVersionList'

interface BrowserDescription {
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
}

/** Device and software descriptions read synchronously from the current Web document. */
export interface BrowserDeviceInfo extends BrowserDescription {
  /** Source of each available field. Browser features can refine a User-Agent result. */
  readonly evidence: Partial<Record<BrowserInfoField, 'user-agent' | 'browser-feature'>>
  /** Reasons for descriptions unavailable from the current browser. */
  readonly missing: Partial<Record<BrowserInfoField, DeviceInfoMissingReason>>
}

/** Browser descriptions inferred from one HTTP request. */
export interface BrowserRequestInfo extends BrowserDescription {
  /** Browser's mobile flag; it does not identify a specific physical form factor. */
  readonly mobile?: boolean
  /** Unfiltered low-entropy brand list, including any GREASE entries. */
  readonly brands?: readonly BrowserBrand[]
  /** Raw platform-version hint; on Windows this is an API contract version, not an OS release. */
  readonly platformVersion?: string
  /** Unfiltered full-version brand list, including any GREASE entries. */
  readonly fullVersionList?: readonly BrowserBrand[]
  /** Source of each available field. Client Hints take priority over User-Agent fallbacks. */
  readonly evidence: Partial<Record<BrowserRequestInfoField, 'client-hints' | 'user-agent'>>
  /** Reasons for fields unavailable from this request. */
  readonly missing: Partial<Record<BrowserRequestInfoField, DeviceInfoMissingReason>>
  /** Whether the User-Agent carries a recognized browser token or a Mozilla compatibility token. */
  readonly hasBrowserUserAgent: boolean
  /** Chrome OS build advertised in the User-Agent when its platform agrees with the selected platform. */
  readonly osBuild?: string
}

/** On-demand browser information in the current page, without storage or transmission. */
export interface DeviceInfoService {
  /**
   * Read the information available in the current browser synchronously.
   * @returns available descriptions and reasons for missing fields.
   */
  getClientInfo(): BrowserDeviceInfo
}
