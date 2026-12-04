/** Public Device Info results and the Cordis collection service. */
import type { CollectedDeviceInfo } from './result-types.ts'

export type * from './result-types.ts'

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
