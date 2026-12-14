import type { DesktopAutoUpdateTarget } from '@deepseek-ai/dsh-desktop-publisher/desktop-auto-update-environment.mjs'

/** Targets supported by the local packaging pipeline. */
export type DesktopBuildTarget = DesktopAutoUpdateTarget | 'linux-x64'

/** Mutable target directories plus shared download and package caches. */
export interface DesktopTargetBuildPaths {
  readonly root: string
  readonly artifacts: string
  readonly unsignedArtifacts: string
  readonly unnotarizedArtifacts: string
  readonly runtime: string
  readonly packageSet: string
  readonly dsh: string
  readonly dshPnpm: string
  readonly electron: string
  readonly packedDsh: string
  readonly packedVendor: string
  readonly packedLandlock: string
  readonly downloads: string
  readonly pnpmStore: string
}

/**
 * Resolve the fixed build target selected by a packaging environment.
 * @param env - Packaging environment.
 * @param hostPlatform - Build-host platform used when no target override exists.
 * @param hostArch - Build-host architecture used when no target override exists.
 * @returns Supported Desktop target name.
 */
export function resolveDesktopBuildTarget(
  env?: NodeJS.ProcessEnv,
  hostPlatform?: NodeJS.Platform,
  hostArch?: string,
): DesktopBuildTarget

/**
 * Return the mutable preparation and artifact directories owned by one release target.
 * @param target - Supported Desktop target name.
 * @param environment - Packaging environment with an optional absolute cache directory.
 * @returns Target paths plus shared download and package caches.
 */
export function desktopTargetBuildPaths(target: DesktopBuildTarget, environment?: NodeJS.ProcessEnv): DesktopTargetBuildPaths

/**
 * Return the platform and architecture of the payload one release target prepares.
 * Windows is prepared as x64 only, so this differs from the build host on an arm64 Windows machine.
 * @param target - Supported Desktop target name.
 * @returns Platform and architecture of the prepared payload.
 */
export function desktopTargetPlatform<T extends DesktopBuildTarget>(target: T): {
  readonly platform: T extends 'linux-x64' ? 'linux' : T extends 'win-x64' ? 'win32' : 'darwin'
  readonly arch: T extends 'mac-arm64' ? 'arm64' : 'x64'
}

/**
 * Locate Electron in the extracted target distribution.
 * @param directory Extracted Electron directory.
 * @param platform Target operating system.
 * @returns Electron executable path.
 */
export function preparedElectronExecutable(directory: string, platform: 'darwin' | 'linux' | 'win32'): string

/**
 * Locate the executable and resources installed by electron-builder's directory target.
 * @param artifacts Target artifact output directory.
 * @param target Desktop build target.
 * @returns Paths used to smoke the assembled application.
 */
export function unpackedDesktopPaths(artifacts: string, target: DesktopBuildTarget): { executable: string, resources: string }

/**
 * Resolve the paths owned by the target selected in a packaging environment.
 * @param env - Packaging environment.
 * @param hostPlatform - Build-host platform used when no target override exists.
 * @param hostArch - Build-host architecture used when no target override exists.
 * @returns Selected target paths.
 */
export function resolveDesktopTargetBuildPaths(
  env?: NodeJS.ProcessEnv,
  hostPlatform?: NodeJS.Platform,
  hostArch?: string,
): DesktopTargetBuildPaths

/**
 * Resolve the primary-runtime directory an unpackaged development launch uses.
 * @param env - Packaging environment.
 * @param hostPlatform - Build-host platform used when no target override exists.
 * @param hostArch - Build-host architecture used when no target override exists.
 * @returns Primary-runtime directory prepared for the selected target.
 */
export function developmentRuntimeDirectory(
  env?: NodeJS.ProcessEnv,
  hostPlatform?: NodeJS.Platform,
  hostArch?: string,
): string

/**
 * Select the output directory and filename suffix for one packaging mode.
 * @param paths Target artifact directories.
 * @param mode Validated packaging mode.
 * @returns Matching artifact destination and filename marker.
 */
export function desktopArtifactOutput(
  paths: Pick<DesktopTargetBuildPaths, 'artifacts' | 'unsignedArtifacts' | 'unnotarizedArtifacts'>,
  mode: { unsigned: boolean, skipNotarization: boolean },
): { directory: string, suffix: string }
