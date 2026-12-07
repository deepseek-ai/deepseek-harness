/** Host facts the DeepSeek request's `environment` block reports. */
import { collectEnvironment, type EnvironmentAttributes } from '@deepseek-ai/dsh-host-environment'
import { APP_IDENTITY } from '@deepseek-ai/dsh-llm'
import type { DeepSeekSessionLogWireEnvironment } from './types.ts'

/** Per-command bounds and the lifetime that owns in-flight host queries. */
export interface HostFactsOptions {
  /** Longest any single platform query may run, in milliseconds. */
  readonly timeoutMillis: number
  /** Largest stdout any single platform query may produce, in bytes. */
  readonly maxOutputBytes: number
  /** Aborting settles pending queries and releases their children. */
  readonly signal: AbortSignal
}

/**
 * Project one host snapshot onto the wire block.
 * @param attributes - one collected host snapshot.
 * @returns the environment block; a host fact without a value is omitted.
 */
export function wireEnvironment(attributes: EnvironmentAttributes): DeepSeekSessionLogWireEnvironment {
  return {
    appVersion: APP_IDENTITY.version,
    osName: attributes.os_name,
    ...attributes.os_version === undefined ? {} : { osVersion: attributes.os_version },
    ...attributes.os_version_full === undefined ? {} : { osVersionFull: attributes.os_version_full },
    ...attributes.os_build === undefined ? {} : { osBuild: attributes.os_build },
    ...attributes.os_arch === undefined ? {} : { osArch: attributes.os_arch },
    appArch: attributes.app_arch,
  }
}

/**
 * Read the sending installation's host facts once.
 * @param options - per-query bounds and the owning lifetime signal.
 * @returns the environment block every later request reuses.
 */
export async function environmentOf(options: HostFactsOptions): Promise<DeepSeekSessionLogWireEnvironment> {
  return wireEnvironment(await collectEnvironment(options))
}
