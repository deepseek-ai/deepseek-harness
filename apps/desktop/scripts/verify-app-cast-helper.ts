/** Verify the Windows application capture helper in the copied Desktop runtime. */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { matchingArchitecture } from './native-package-builds.mjs'

/**
 * @param root - Materialized Desktop runtime containing node_modules.
 * @param arch - Installer target architecture.
 * @param kitVersion - Version of the LibreOffice Kit package in the runtime.
 * @throws If the helper is missing, differs from its build record, targets another CPU, or links another LibreOffice Kit SDK.
 */
export function verifyAppCastHelper(root: string, arch: 'arm64' | 'x64', kitVersion: string): void {
  const platform = `win32-${arch}`
  const directory = join(root, 'node_modules/@deepseek-ai/dsh-cua-windows/native/bin', `win-${arch}`)
  const helper = join(directory, 'dsh-app-cast-helper.exe')
  if (!existsSync(helper)) throw new Error(`desktop runtime: ${helper} is missing; Desktop packaging builds it before packing @deepseek-ai/dsh-cua-windows`)
  const bytes = readFileSync(helper)
  const recordPath = join(directory, 'dsh-app-cast-helper.json')
  const record = existsSync(recordPath)
    ? JSON.parse(readFileSync(recordPath, 'utf8')) as { platform?: unknown; sha256?: unknown; sdk?: unknown }
    : undefined
  if (record?.platform !== platform || record.sha256 !== createHash('sha256').update(bytes).digest('hex')) {
    throw new Error(`desktop runtime: ${helper} differs from its build record`)
  }
  if (!matchingArchitecture(bytes, { platform: 'win32', arch })) throw new Error(`desktop runtime: ${helper} is not ${platform}`)
  // The build links the SDK of the source tree's LibreOffice Kit, which can differ from the version the runtime installs.
  if (record.sdk !== kitVersion) {
    throw new Error(`desktop runtime: ${helper} links LibreOffice Kit SDK ${String(record.sdk)}, but the runtime installs ${kitVersion}`)
  }
}
