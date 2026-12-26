/** Client-safe Computer Use permission observations, saved application decisions, and live Session applications. */
import type { CuaApplicationGrant } from './application-types.ts'
export type { CuaApplicationGrant, CuaApplicationId } from './application-types.ts'

/** Live activity state of an application a Session operated on through Computer Use. */
export type CuaSessionAppStatus = 'running' | 'done' | 'inactive'

/** One application a live Session operated on through Computer Use, as its Session panel row shows it. */
export interface CuaSessionApp {
  readonly appId: CuaApplicationGrant['id']
  /** Application label from the authorization that admitted the operation. */
  readonly appName: string
  /** Unix epoch milliseconds of the latest qualifying Computer Use operation (window operation or `launchApp`). */
  readonly lastUsedAt: number
  /**
   * Activity state of the application: `running` while an active handle exists and an operating Session whose handle
   * has not closed operated it within the last 60 seconds and is currently running; `done` while an active handle
   * exists otherwise; `inactive` once no active handle remains.
   */
  readonly status: CuaSessionAppStatus
}

/** macOS privileges used by the native provider. */
export type CuaSystemPermission = 'accessibility' | 'screenRecording'
/** Observed macOS process; the helper and its parent may differ from the TCC owner. */
export interface CuaPermissionProcess {
  pid: number
  path?: string | undefined
  name?: string | undefined
}
/** Native access observations tagged with the provider's CUA platform; distinct from Node process.platform values. */
export type CuaSystemPermissionState = {
  platform: 'darwin'
  accessibility: boolean
  screenRecording: boolean
  helper: CuaPermissionProcess
  parent: CuaPermissionProcess
  /** Application macOS reports as responsible for the helper, captured at startup; absent when it cannot be identified. */
  launchApplication?: { name: string; path: string; icon?: string | undefined } | undefined
} | {
  platform: 'windows'
  sessionLocked: boolean | null
  captureAvailable: boolean
  elevated: boolean
  helper: Omit<CuaPermissionProcess, 'pid'>
}
/** Saved grants and denied applications, independent of native permission checks and icons. */
export interface CuaApplicationState {
  allowedApps: readonly CuaApplicationGrant[]
  /** Persistent denials and revoked-session refusals, excluding saved grants. */
  blockedApps: readonly CuaApplicationGrant[]
  persistentAvailable: boolean
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** No shared PTC runtime is mounted for this profile. */
    'cua/ptc-runtime-unavailable': {}
    /** The mounted shared PTC runtime does not retain state and cannot enable persistence dynamically. */
    'cua/ptc-persistence-unsupported': {}
  }
}
