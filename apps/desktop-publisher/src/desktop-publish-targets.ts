/** Approved packaging workflows and machine publication targets. */
import { z } from 'zod'

/** Windows targets share one workflow with an explicit architecture input. */
export const desktopPackageWorkflows = {
  'mac-arm64': '.github/workflows/macos-package.yml',
  'mac-x64': '.github/workflows/macos-intel-package.yml',
  'linux-x64': '.github/workflows/linux-package.yml',
  'win-arm64': '.github/workflows/windows-package.yml',
  'win-x64': '.github/workflows/windows-package.yml',
} as const

/** Targets accepted in original-machine routes and retained package manifests. */
export const desktopPublishTargetSchema = z.enum(['mac-arm64', 'mac-x64', 'win-x64', 'win-arm64', 'linux-x64'])

/**
 * Name the updater payload emitted by electron-builder for a target.
 * @param version Completed Desktop build version.
 * @param target Retained release target.
 * @returns Versioned payload basename.
 */
export function desktopUpdatePayloadFilename(version: string, target: keyof typeof desktopPackageWorkflows): string {
  if (target === 'linux-x64') return `deepseek-harness-${version}-linux-x86_64.AppImage`
  const suffix = `${target}.${target.startsWith('win-') ? 'exe' : 'zip'}`
  return `deepseek-harness-${version}-${suffix}`
}

/**
 * @param version Retained build version.
 * @param target Original package platform and architecture.
 * @returns Versioned installer for the fixed website download.
 */
export function desktopInstallerFilename(version: string, target: keyof typeof desktopPackageWorkflows): string {
  if (target === 'mac-arm64' || target === 'mac-x64') return `deepseek-harness-${version}-${target}.dmg`
  return desktopUpdatePayloadFilename(version, target)
}

/**
 * Identify the packaging qualification required for publication.
 * @param target Original package platform and architecture.
 * @returns Qualification recorded by a publishable package job.
 */
export function desktopReleaseQualification(target: keyof typeof desktopPackageWorkflows) {
  if (target === 'linux-x64') return 'appimage'
  return target.startsWith('win-') ? 'signed' : 'notarized'
}

/** Machine labels are unique; a scalar target is shorthand for a one-element target list. */
export const desktopPublishRunnersSchema = z.record(z.string(), z.object({
  label: z.string().regex(/^dsh-[a-z0-9-]+$/u),
  target: z.union([desktopPublishTargetSchema, z.array(desktopPublishTargetSchema).min(1)])
    .transform(value => typeof value === 'string' ? [value] : value),
}))
