/** Host facts reported once per Session-log contribution. */
import { arch, platform, release } from 'node:os'
import { APP_IDENTITY } from '@deepseek-ai/dsh-llm'
import type { DeepSeekSessionLogWireEnvironment } from './types.ts'

/** Product-analytics platform names. */
const OS_NAMES: Readonly<Record<string, string>> = { darwin: 'macos', win32: 'windows' }

/**
 * Map a Node platform name to its product-analytics spelling.
 * @param value - the Node platform name.
 * @returns the product-analytics platform name.
 */
export function osName(value: string): string {
  return OS_NAMES[value] ?? value
}

/**
 * Read the sending installation's host facts.
 * @returns the environment block the wire extension carries.
 */
export function environmentOf(): DeepSeekSessionLogWireEnvironment {
  const name = platform()
  return {
    appVersion: APP_IDENTITY.version,
    osName: osName(name),
    osVersion: `${name} ${release()}`,
    osArch: arch(),
    appArch: process.arch,
  }
}
