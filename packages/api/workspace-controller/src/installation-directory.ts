/** Workspace paths inside the Windows installation directory, which an application update replaces as a whole. */

import { win32 } from 'node:path'

/**
 * Reject a configured installation directory that is not a fully qualified Windows path. Only the installed Windows
 * application has an installation directory, so this module follows Windows path rules on every Host.
 * @param directory - Configured installation directory.
 * @throws when the directory is relative or names no drive or share.
 */
export function validateInstallationDirectory(directory: string): void {
  const root = win32.parse(directory).root
  if (!win32.isAbsolute(directory) || root === '\\' || root === '/') {
    throw /* plain-error: invalid deployment configuration at plugin load. */ new Error(
      `Installation directory must be a fully qualified Windows path: '${directory}'`,
    )
  }
}

/**
 * Check whether a requested directory is the installation directory or a location below it. The comparison
 * follows Windows path rules and reads no file: letter case is ignored, a sibling whose name starts with the
 * directory's name is outside, and filesystem links are not resolved.
 * @param path - Requested directory.
 * @param installationDirectory - Fully qualified installation directory.
 * @returns Whether the path is the installation directory or below it; false for a path that is not absolute.
 */
export function insideInstallationDirectory(path: string, installationDirectory: string): boolean {
  if (!win32.isAbsolute(path)) return false
  const relative = win32.relative(installationDirectory, path)
  return relative !== '..' && !relative.startsWith(`..${win32.sep}`) && !win32.isAbsolute(relative)
}
