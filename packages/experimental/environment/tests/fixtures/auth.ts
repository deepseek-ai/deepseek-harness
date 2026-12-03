/** The `auth` request and reply a spec sends or answers, whose facts a spec either pins or overrides. */

import {
  ENVIRONMENT_CAPABILITIES, ENVIRONMENT_PROTOCOL_VERSION, ENVIRONMENT_REQUIRED_CAPABILITIES,
  type EnvironmentDaemonIdentity, type EnvironmentProtocolVersion,
} from '../../src/protocol.ts'
import type { EnvironmentCapabilities, EnvironmentSandboxCapability } from '../../src/types.ts'

/**
 * Identity a daemon reports unless a spec names another. The version and path are pinned so replies compare exactly; the
 * process facts are this process's, as an in-process daemon would report them.
 */
export const testIdentity: EnvironmentDaemonIdentity = {
  version: '1.0.0-test', node: process.versions.node, platform: process.platform, path: '/test/daemon.js',
}

/** Facts of the `auth` request a spec can override. */
export interface AuthRequestOverrides {
  readonly protocol?: EnvironmentProtocolVersion
  readonly requires?: readonly string[]
  readonly host?: { readonly version: string }
  readonly mechanisms?: readonly string[]
}

/**
 * Build the handshake request a host sends.
 * @param limits - the limits this host negotiates for the connection.
 * @param overrides - the protocol, capability lists, host identity or mechanisms a spec pins.
 * @returns the `auth` request body.
 */
export function authRequest(limits: Record<string, unknown>, overrides: AuthRequestOverrides = {}): Record<string, unknown> {
  return {
    protocol: overrides.protocol ?? ENVIRONMENT_PROTOCOL_VERSION,
    requires: overrides.requires ?? ENVIRONMENT_REQUIRED_CAPABILITIES,
    host: overrides.host ?? { version: '2.0.0-test' },
    mechanisms: overrides.mechanisms ?? ['transport'],
    limits,
  }
}

/** Facts of the `auth` reply a spec can override. */
export interface AuthReplyOverrides {
  readonly protocol?: EnvironmentProtocolVersion
  readonly capabilities?: readonly string[]
  readonly daemon?: EnvironmentDaemonIdentity
}

/**
 * Build the handshake reply of a daemon that confines nothing by default.
 * @param capabilities - the platform, working directory and sandbox capability this daemon reports.
 * @param overrides - the protocol, capability list or identity a spec pins.
 * @returns the reply fields a spec answers `auth` with.
 */
export function authReply(capabilities: Partial<EnvironmentCapabilities> = {}, overrides: AuthReplyOverrides = {}): {
  readonly mechanism: 'transport'
  readonly protocol: EnvironmentProtocolVersion
  readonly capabilities: readonly string[]
  readonly platform: string
  readonly cwd: string
  readonly sandbox: EnvironmentSandboxCapability
  readonly daemon: EnvironmentDaemonIdentity
} {
  return {
    mechanism: 'transport',
    protocol: overrides.protocol ?? ENVIRONMENT_PROTOCOL_VERSION,
    capabilities: overrides.capabilities ?? ENVIRONMENT_CAPABILITIES,
    platform: capabilities.platform ?? process.platform,
    cwd: capabilities.cwd ?? '/',
    sandbox: capabilities.sandbox ?? { runners: [], enforcement: 'none' },
    daemon: overrides.daemon ?? testIdentity,
  }
}
