/** Device-wide logout requests and the credential issuers that execute them. */
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { DeviceId } from './types.ts'

/** Whether this issuer supports revoking a device’s credentials regardless of connection state. */
export type LogoutMode = 'none' | 'revoke'

/** Safe diagnostics sent to the issuer whose device operation failed. */
export interface LogoutFailure {
  readonly deviceId: DeviceId
  readonly issuer: string
  readonly code: 'DEVICE_HUB_OWNERSHIP_FAILED' | 'DEVICE_HUB_REVOKE_FAILED'
}

type MaybePromise<T> = T | Promise<T>

/** The issuer's outcome after attempting to revoke the device's credentials and close their connections. */
export interface DeviceRevokeResult {
  /** Use revoked for complete revocation, partial for confirmed progress, or failed when no progress can be confirmed. */
  readonly state: 'revoked' | 'partial' | 'failed'
  /** Optional public JSON defined by this issuer and visible to the requesting plugin. */
  readonly details?: JsonValue
}

/** An issuer retains all private credential identifiers and closes its own connections. */
export interface DeviceLogoutProvider {
  readonly mode: LogoutMode
  /**
   * Check whether this issuer has credentials or live transports for the device, including offline credentials.
   * @param deviceId - directory identity of the selected device.
   * @returns whether this issuer recognizes the device.
   */
  ownsDevice(deviceId: DeviceId): MaybePromise<boolean>
  /**
   * Revoke all credentials this issuer associates with the device and close their live transports.
   * @param deviceId - directory identity of the selected device.
   * @returns the confirmed outcome and any details the issuer makes public.
   */
  revokeDevice(deviceId: DeviceId): MaybePromise<DeviceRevokeResult>
  /**
   * Handle an exception during ownership lookup, revocation or preparation of the public result.
   * @param failure - selected device, issuer and diagnostic code.
   * @param cause - private error for this registration, when available.
   * @returns once the issuer has accepted the failure report.
   */
  onLogoutFailed(failure: LogoutFailure, cause?: unknown): MaybePromise<void>
}

/** What one issuer could confirm during this logout request. */
export interface DeviceLogoutIssuer {
  readonly issuer: string
  /** A failed state leaves full revocation unconfirmed. Some credentials may already have been revoked. */
  readonly state: DeviceRevokeResult['state'] | 'unsupported'
  /** Public details from this issuer's attempt. Callers may ignore unfamiliar formats. */
  readonly details?: JsonValue
}

/** A request completes when every participating issuer confirms revocation. */
export type DeviceLogoutResult = {
  readonly status: 'completed' | 'failed'
  readonly deviceId: DeviceId
  readonly issuers: readonly DeviceLogoutIssuer[]
} | {
  readonly status: 'rejected'
  readonly reason: 'not-found' | 'in-progress' | 'no-known-issuer' | 'unsupported'
}
