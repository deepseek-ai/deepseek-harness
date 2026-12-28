/** The Windows installation directory, which every application update replaces as a whole. */

import { win32 } from 'node:path'

/** Environment variable that names the installation directory to the Desktop Host. */
export const INSTALLATION_DIRECTORY_ENV = 'DSH_DESKTOP_INSTALLATION_DIRECTORY'

/**
 * Name the installation directory to the Host, which asks before a Workspace is created inside it. Only the
 * installed Windows application has one: its installer replaces the executable's directory on every update.
 * @param platform - Operating system running the application.
 * @param packaged - Whether Electron runs an installed application rather than a development checkout.
 * @param executable - Absolute path of the application executable.
 * @returns Host environment entries; empty on other platforms and in development runs.
 */
export function installationDirectoryEnvironment(platform: NodeJS.Platform, packaged: boolean, executable: string): NodeJS.ProcessEnv {
  return platform === 'win32' && packaged ? { [INSTALLATION_DIRECTORY_ENV]: win32.dirname(executable) } : {}
}
