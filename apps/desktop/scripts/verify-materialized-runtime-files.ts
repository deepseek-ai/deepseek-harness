/** Check required package files in the copied Desktop runtime before it is sealed. */
import { existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { DESKTOP_HOST_PACKAGE, DESKTOP_HOST_RUNTIME_FILES } from '../src/core-package-set.ts'
import type { desktopTargetPlatform } from './desktop-build-paths.mjs'

/**
 * @param root - Materialized dsh runtime containing node_modules.
 * @param target - Installer platform and architecture, independent of the build host.
 * @param officeEngine - Engine selected from the installed LibreOffice kit manifest.
 * @throws If a required Host or Office file is missing, or the Windows target lacks a regular CUA helper executable.
 */
export function verifyMaterializedRuntimeFiles(root: string, target: ReturnType<typeof desktopTargetPlatform>, officeEngine: string): void {
  const modules = join(root, 'node_modules')
  for (const file of DESKTOP_HOST_RUNTIME_FILES) {
    if (!existsSync(join(modules, DESKTOP_HOST_PACKAGE, file))) {
      throw new Error(`desktop runtime: missing private Host file ${file}`)
    }
  }
  if (!existsSync(join(modules, '@deepseek-ai', `libreoffice-kit-${officeEngine}`, 'prebuilds.json'))) {
    throw new Error(`desktop runtime: missing required LibreOffice engine ${officeEngine}`)
  }
  if (target.platform === 'win32') {
    const helper = join(modules, '@deepseek-ai/dsh-cua-windows', 'native/bin', `win-${target.arch}`, 'dsh-cua-windows.exe')
    if (!lstatSync(helper, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`desktop runtime: expected a regular file at ${helper}; check the Windows CUA provider tarball in the package set`)
    }
  }
}
