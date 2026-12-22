/** Workspace paths inside the application installation directory, which an application update replaces as a whole. */

import { posix, win32 } from 'node:path'

/**
 * Reject a configured installation directory that a path comparison would resolve against cwd or the current drive.
 * @param directory - Configured installation directory.
 * @param platform - Host platform.
 * @throws when the directory is not fully qualified on that platform.
 */
export function validateInstallationDirectory(directory: string, platform: NodeJS.Platform = process.platform): void {
  const paths = platform === 'win32' ? win32 : posix
  const root = paths.parse(directory).root
  if (!paths.isAbsolute(directory) || (platform === 'win32' && (root === '\\' || root === '/'))) {
    throw /* plain-error: invalid deployment configuration at plugin load. */ new Error(
      `Installation directory must be fully qualified: '${directory}'`,
    )
  }
}

/**
 * Check whether a requested Workspace path names the installation directory or a location below it. The comparison
 * follows the Host platform's path rules and reads no file: Windows ignores letter case, a sibling whose name starts
 * with the directory's name is outside, and filesystem links are not resolved.
 * @param path - Fully qualified requested Workspace path.
 * @param installationDirectory - Fully qualified installation directory.
 * @param platform - Host platform.
 * @returns Whether the path is the installation directory or below it.
 */
export function insideInstallationDirectory(
  path: string,
  installationDirectory: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const paths = platform === 'win32' ? win32 : posix
  const relative = paths.relative(installationDirectory, path)
  return relative !== '..' && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative)
}
