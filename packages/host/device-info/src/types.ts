/** Source-specific device descriptions collected in the caller's execution environment. */

/** A source could not supply a field; command output and raw errors are not exposed. */
export type DeviceInfoMissingReason = 'unsupported' | 'unavailable' | 'permission-denied' | 'invalid-value' | 'query-failed' | 'timeout' | 'output-limit'

/** Explicit bounds for each fixed operating-system query. */
export interface SystemCollectOptions {
  /** Maximum execution time of each query in milliseconds. */
  readonly timeoutMillis: number
  /** Maximum bytes captured from a metadata file or either command output stream. */
  readonly maxOutputBytes: number
  /** Cancellation rejects collection after started queries close their resources. */
  readonly signal: AbortSignal
}

/** Optional fields read from the local operating system. */
export type SystemInfoField = 'kernelRelease' | 'osVersion' | 'osBuild' | 'architecture'
  | 'manufacturer' | 'model' | 'modelName' | 'cpuModel' | 'logicalCpuCount' | 'physicalCpuCount' | 'totalMemoryBytes'

/** Information about the machine running the collector, never a remote client's machine. */
export interface SystemDeviceInfo {
  readonly source: 'system'
  /** Operating-system family: macos, windows, or another Node platform name. */
  readonly platform: string
  /** Operating-system kernel release; distinct from the product version. */
  readonly kernelRelease?: string
  /** Version of the operating-system product or distribution, when the system supplies one. */
  readonly osVersion?: string
  /** Operating-system product build. */
  readonly osBuild?: string
  /** Native system architecture, independent of application emulation. */
  readonly architecture?: string
  /** Architecture of the running application binary. */
  readonly processArchitecture: string
  /** Manufacturer reported for the local computer. */
  readonly manufacturer?: string
  /** Product model identifier or name reported by the local system. */
  readonly model?: string
  /** Friendly product name when the operating system supplies one separately from the model. */
  readonly modelName?: string
  /** First logical processor's model, not the computer's product model. */
  readonly cpuModel?: string
  /** System-reported logical processor count. */
  readonly logicalCpuCount?: number
  /** Total physical cores across processor sockets. */
  readonly physicalCpuCount?: number
  /** Total physical memory in bytes. */
  readonly totalMemoryBytes?: number
  /** Reasons for fields the source could not supply. */
  readonly missing: Partial<Record<SystemInfoField, DeviceInfoMissingReason>>
}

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

/** The source discriminates local system results from browser results. */
export type CollectedDeviceInfo = SystemDeviceInfo | BrowserDeviceInfo

/** On-demand collection in the current execution environment, without storage or transmission. */
export interface DeviceInfoCollector {
  /**
   * Collect a fresh description from the current browser or local operating system.
   * @param signal - cancellation of this collection, combined with the plugin lifetime.
   * @returns available information and fixed reasons for unavailable fields.
   * @throws when cancelled; source-specific failures otherwise omit dependent fields.
   */
  collect(signal: AbortSignal): Promise<CollectedDeviceInfo>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Local collection capability; the result identifies the reporting environment. */
    deviceInfo: DeviceInfoCollector
  }
}
