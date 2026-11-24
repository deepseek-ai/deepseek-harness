/** Client view of the app and window names that Computer Use inspection calls observed in one Session. */
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'

/**
 * Latest names observed for helper-issued targets. Names are best effort: a
 * title reflects the last inspection that listed the window, and a target no
 * inspection described has no entry.
 */
export interface CuaTargetNames {
  /** Application name by `appHandle`, from `getApp` results. */
  readonly apps: Readonly<Record<string, string>>
  /** Window title by `appHandle`, then `windowId`, from `listWindows` and `getState` results. */
  readonly windows: Readonly<Record<string, Readonly<Record<string, string>>>>
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Names of the applications and windows that Computer Use calls in this Session inspected. */
    cuaTargets: SessionProjectionSummaryExcluded<CuaTargetNames>
  }
}
