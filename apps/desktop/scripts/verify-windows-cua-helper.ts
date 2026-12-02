/** Verify the Windows CUA executable in the copied Desktop runtime. */
import { lstatSync } from 'node:fs'
import { join } from 'node:path'

/**
 * @param root - Materialized Desktop runtime containing node_modules.
 * @param arch - Installer target architecture.
 * @throws If the provider is missing its regular helper executable.
 */
export function verifyWindowsCuaHelper(root: string, arch: 'arm64' | 'x64'): void {
  const helper = join(root, 'node_modules/@deepseek-ai/dsh-cua-windows/native/bin', `win-${arch}`, 'dsh-cua-windows.exe')
  if (!lstatSync(helper, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`desktop runtime: expected a regular file at ${helper}; check the Windows CUA provider tarball in the package set`)
  }
}
