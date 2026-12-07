/** Browser device descriptions and the Client Cordis collection service interface. */

/** A browser source could not supply a field; raw User-Agent strings and errors are not exposed. */
export type DeviceInfoMissingReason = 'unsupported' | 'unavailable' | 'permission-denied' | 'query-failed'

/** One browser-reported brand; lists can contain deliberately fictitious brands. */
export interface BrowserBrand {
  readonly brand: string
  readonly version: string
}

/** Device classes identifiable from browser-provided hints or known user-agent markers. */
export type BrowserFormFactor = 'desktop' | 'mobile' | 'tablet' | 'tv' | 'xr' | 'automotive' | 'watch' | 'eink'

/** Optional fields obtained by collecting and interpreting browser signals. */
export type BrowserInfoField = 'platform' | 'mobile' | 'brands' | 'model' | 'platformVersion' | 'fullVersionList'
  | 'browserName' | 'browserVersion' | 'osVersion' | 'formFactor'

/** Device and software descriptions derived from signals available to the current Web document. */
export interface BrowserDeviceInfo {
  readonly source: 'browser'
  /** Operating-system family. Client Hints keep their platform spelling. */
  readonly platform?: string
  /** Browser name when the available signals identify one. */
  readonly browserName?: string
  /** Detected version of the same browser identified by browserName. */
  readonly browserVersion?: string
  /** Interpreted operating-system version, at the precision the source provides. */
  readonly osVersion?: string
  /** Most specific device class supported by the available signals. */
  readonly formFactor?: BrowserFormFactor
  /** Browser's mobile flag; it does not identify a specific physical form factor. */
  readonly mobile?: boolean
  /** Unfiltered low-entropy brand list, including any GREASE entries. */
  readonly brands?: readonly BrowserBrand[]
  /** Model name or code supplied by Client Hints or identified in the User-Agent. */
  readonly model?: string
  /** Raw platform-version hint; on Windows this is an API contract version, not an OS release. */
  readonly platformVersion?: string
  /** Unfiltered full-version brand list, including any GREASE entries. */
  readonly fullVersionList?: readonly BrowserBrand[]
  /** Source of each available field. Browser features can refine a User-Agent result. */
  readonly evidence: Partial<Record<BrowserInfoField, 'client-hints' | 'user-agent' | 'browser-feature'>>
  /** Reasons for fields the browser could not supply. */
  readonly missing: Partial<Record<BrowserInfoField, DeviceInfoMissingReason>>
}

/** Browser descriptions inferred from one HTTP request. */
export interface BrowserRequestInfo extends BrowserDeviceInfo {
  /** Whether the User-Agent carries a recognized browser token or a Mozilla compatibility token. */
  readonly hasBrowserUserAgent: boolean
  /** Chrome OS build advertised in the User-Agent when its platform agrees with the selected platform. */
  readonly osBuild?: string
}

/** On-demand browser collection in the current page, without storage or transmission. */
export interface DeviceInfoCollector {
  /**
   * Collect a fresh description from the current browser.
   * @param signal - cancellation of this collection, combined with the plugin lifetime.
   * @returns available browser information and fixed reasons for unavailable fields.
   * @throws when cancelled; source-specific failures otherwise omit dependent fields.
   */
  collect(signal: AbortSignal): Promise<BrowserDeviceInfo>
}
