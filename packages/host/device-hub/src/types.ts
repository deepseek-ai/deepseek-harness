/** Device identity and status shared by Host providers and directory consumers. */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { PeerId, PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

export type * from './login-types.ts'

/** Public directory UUID for a Host, provider-registered device, login or browser profile. */
export type DeviceId = Branded<'device-id'>

/**
 * Verify evidence reported by a client before grouping its login with a device.
 * @param peer - authenticated Peer that submitted the evidence.
 * @param evidence - untrusted JSON supplied by the client.
 * @param signal - cancelled when the report, binding or recognition policy ends.
 * @returns a stable key within this source, or undefined when the evidence does not identify a device.
 */
export type DeviceRecognitionVerifier = (
  peer: PeerScope, evidence: JsonValue, signal: AbortSignal,
) => string | undefined | Promise<string | undefined>

/** The active recognition plugin can associate provisional logins with a device it recognizes. */
export interface DeviceRecognitionRegistration {
  /**
   * Confirm which device owns a bound login using evidence verified by this plugin.
   * @param peer - authenticated Peer carrying the evidence.
   * @param key - stable identifier private to this recognition source.
   */
  identify(peer: PeerScope, key: string): void
  /** Release this source's registration. Existing device identities remain valid. */
  dispose(): void
}

/** The Host and the source requesting client evidence for this presence stream. */
export interface DevicePresence {
  readonly hostId: DeviceId
  /** Null when this Peer needs no client evidence. */
  readonly recognition: string | null
}

/** Device kinds the browser authentication provider can infer from a User-Agent. */
export type BrowserDeviceKind = 'phone' | 'desktop' | 'browser' | 'unknown'

/** Host plugins declare additional device kinds here by mapping each kind name to `true`. */
export interface DeviceKindMap extends Record<BrowserDeviceKind, true> {}

/** Device kinds declared by the providers in the current TypeScript program. */
export type DeviceKind = Extract<keyof DeviceKindMap, string>

/** Host plugins declare their directory attribute names and JSON value types here. */
export interface DeviceAttributeMap {}

/** Attribute names declared by plugins in the current TypeScript program. */
export type DeviceAttributeKey = Extract<keyof DeviceAttributeMap, string>

/** A registered field's policy when a provisional browser login joins an existing profile. */
export interface DeviceAttributeOptions<Value extends JsonValue> {
  /**
   * Resolve a conflict synchronously from detached values. Keep the function free of side effects.
   * Without a rule, or if it throws or returns a value the directory cannot transmit, the profile keeps its value.
   * @param profileValue - value already stored on the recognized profile.
   * @param loginValue - value from the retiring login.
   * @returns the field value to keep on the profile.
   */
  merge?(this: void, profileValue: Value, loginValue: Value): Value
}

/** One plugin's registration for a directory attribute across devices. */
export interface DeviceAttributeRegistration<K extends DeviceAttributeKey> {
  /**
   * Set or replace this attribute on an existing device.
   * @param id - directory device ID.
   * @param value - JSON value declared for this attribute.
   */
  set(id: DeviceId, value: Extract<DeviceAttributeMap[K], JsonValue>): void
  /**
   * Remove this attribute from one device.
   * @param id - directory device ID.
   * @returns whether the device had a value for this attribute.
   */
  delete(id: DeviceId): boolean
  /** Withdraw this registration and its values from all devices. */
  dispose(): void
}

/** Host-issued identifier for one plugin presence stream over its registration lifetime. */
export type DevicePresenceId = Branded<'device-presence-id'>

/** A directory observation. Each plugin stream retains its source, latest status and identity. */
export type DevicePresenceState =
  | { readonly source: 'dsh/admission'; readonly status: 'pending' | 'preparing' | 'unknown' }
  | { readonly source: 'dsh/gateway'; readonly status: 'live' | 'disconnected' }
  | { readonly source: string; readonly status: string; readonly streamId: DevicePresenceId }

/** Browser name and version used in the device directory. */
export interface DeviceBrowserInfo {
  /** Browser name, such as Chrome, Firefox, Opera or Safari. */
  readonly name: string
  /** Browser version, when known. */
  readonly version?: string
}

/** Display details collected from the current page of an authenticated browser. */
export interface BrowserDetailsReport {
  /** Operating-system name as reported by the page, such as Chrome OS. */
  readonly platform?: string
  /** Version of the reported platform, when the page can determine it. */
  readonly platformVersion?: string
  /** Device model reported for the same platform. */
  readonly model?: string
  /** Browser in which the page is running. */
  readonly browser?: DeviceBrowserInfo
  /** The collector identified an iPad from page features while its User-Agent appeared as macOS. */
  readonly desktopModeIPad?: true
}

/** Public facts attached by the Host to the authenticated credential or pairing request. */
export interface DeviceIdentity {
  readonly id: DeviceId
  readonly kind: DeviceKind
  /** Device model, such as iPhone 17 Pro. Omitted when unavailable. */
  readonly model?: string
  /** Operating-system name for display. Omitted when unavailable. */
  readonly platform?: string
  /** Version of the reported platform, when known. */
  readonly platformVersion?: string
  /** Provider-reported browser and version, when known. */
  readonly browser?: DeviceBrowserInfo
  /** Whether the Host observed TLS on this connection. */
  readonly secure: boolean
}

/** Device identity supplied by the provider of an authenticated login. */
export interface DeviceLoginIdentity extends DeviceIdentity {
  /** Original login time in Unix milliseconds. Supply the same value when registering this login again. */
  readonly loginAt?: number
}

/** Browser login admitted by an authentication provider. */
export interface DeviceLogin extends DeviceLoginIdentity {
  /** Last device recorded for this verified login. The current Peer must still identify its device. */
  readonly lastKnownDeviceId?: DeviceId
}

/** One row in the Host's device directory, including available page-reported display fields. */
export interface DeviceInfo extends Omit<DeviceIdentity, 'kind'> {
  /** Display category, including categories supplied by plugins compiled separately from the directory reader. */
  readonly kind: string
  /** Latest known login time in Unix milliseconds. Omitted when no login time has been reported. */
  readonly lastLoginAt?: number
  readonly states: readonly DevicePresenceState[]
  /** Provider attributes keyed by their registered names. Omitted when the device has none. */
  readonly attributes?: Record<string, JsonValue>
}

interface DevicePeerBinding {
  readonly deviceId: DeviceId
  readonly peerId: PeerId
}

/** Initial directory and subsequent committed changes to device rows and authenticated Peer bindings. */
export type DeviceLifecycleEvent =
  | { readonly type: 'snapshot'; readonly devices: readonly DeviceInfo[]; readonly bindings: readonly DevicePeerBinding[] }
  | { readonly type: 'added'; readonly device: DeviceInfo }
  | ({ readonly type: 'bound' } & DevicePeerBinding)
  | ({ readonly type: 'unbound' } & DevicePeerBinding)
  | ({ readonly type: 'identified'; readonly previousId: DeviceId } & DevicePeerBinding)
  | { readonly type: 'removed'; readonly deviceId: DeviceId }

type DeviceContentChange =
  | { readonly type: 'updated'; readonly device: DeviceInfo }
  | { readonly type: 'removed'; readonly deviceId: DeviceId }

/** Initial state and subsequent content changes for one subscribed device ID. */
export type DeviceObservation =
  | { readonly type: 'snapshot'; readonly device: DeviceInfo | null }
  | DeviceContentChange

/** All current device rows followed by additions, content updates and removals across the directory. */
export type DeviceDirectoryObservation =
  | { readonly type: 'snapshot'; readonly devices: readonly DeviceInfo[] }
  | DeviceContentChange

/** Owner-visible directory snapshot and the interval for its next refresh. */
export interface DeviceList {
  readonly hostId: DeviceId
  /** Verified device of the calling Peer, or null while it has no identified binding. */
  readonly currentDeviceId: DeviceId | null
  /** Includes disconnected devices until logout is confirmed and their last login binding ends. */
  readonly devices: readonly DeviceInfo[]
  readonly pollIntervalMs: number
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The authenticated Peer has not established a directory device identity. */
    'device-hub/device-required': Record<string, never>
    /** A device cannot request its own logout. */
    'device-hub/current-device': Record<string, never>
    /** This Peer cannot inspect the device directory. */
    'device-hub/owner-required': Record<string, never>
    /** No admitting provider registered a device for this Peer. */
    'device-hub/unbound': Record<string, never>
    /** The Peer has no open presence stream for an interactive browser login. */
    'device-hub/browser-report-unavailable': Record<string, never>
    /** The submitted display fields do not meet the browser report requirements. */
    'device-hub/invalid-browser-report': Record<string, never>
    /** The browser profile recognizer received a malformed profile key. */
    'device-hub/invalid-profile': Record<string, never>
    /** The login already has a different verified device identity. */
    'device-hub/recognition-conflict': Record<string, never>
    /** The requested source is unavailable for reports from this connection. */
    'device-hub/recognition-unavailable': Record<string, never>
    /** The Hub serving this call was unloaded. Presence can reopen after the indicated delay. */
    'device-hub/disposed': { readonly retryAfterMs: number }
  }
}
