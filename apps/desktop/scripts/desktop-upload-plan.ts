/** Validate packaged Desktop update artifacts before any network upload begins. */

import type { DesktopPackageTargetName } from './package-target.ts'
import type { DesktopUploadArtifact, DesktopUploadPlan } from '@deepseek-ai/dsh-desktop-publisher/desktop-upload-types.ts'
import { desktopUpdatePayloadFilename } from '@deepseek-ai/dsh-desktop-publisher/desktop-publish-targets.ts'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { dump, load } from 'js-yaml'
import {
  desktopBuildRecordFilename,
  desktopLatestInstallerFilename,
  desktopUpdateMetadataFilename,
  resolveDesktopAutoUpdateConfig,
  resolveDesktopUploadConfig,
} from '@deepseek-ai/dsh-desktop-publisher/desktop-auto-update-environment.mjs'
import { desktopTargetBuildPaths } from './desktop-build-paths.mjs'
import { validateDesktopBuildVersion } from './desktop-build-version.mjs'

export type { DesktopUploadArtifact, DesktopUploadPlan } from '@deepseek-ai/dsh-desktop-publisher/desktop-upload-types.ts'

const APP_ROOT = resolve(import.meta.dirname, '..')
const REPOSITORY_ROOT = resolve(APP_ROOT, '..', '..')
const TARGETS = {
  'mac-arm64': { platform: 'darwin', arch: 'arm64' },
  'mac-x64': { platform: 'darwin', arch: 'x64' },
  'linux-x64': { platform: 'linux', arch: 'x64' },
  'win-x64': { platform: 'win32', arch: 'x64' },
} as const satisfies Record<DesktopPackageTargetName, {
  readonly platform: NodeJS.Platform
  readonly arch: string
}>

/** Filesystem and environment inputs used to validate one upload. */
export interface DesktopUploadPlanOptions {
  /** Publish only the installer at its fixed download URL, replacing the previous object. */
  readonly latest?: boolean
  /** Percentage of installations eligible for this publication; absent preserves packaged metadata. */
  readonly stagingPercentage?: number | undefined
  readonly environment?: NodeJS.ProcessEnv
  readonly repositoryRoot?: string
  readonly appRoot?: string
  readonly artifactsRoot?: string
  /** Original product version from a verified retained build; absent reads the checkout manifests. */
  readonly packagedProductVersion?: string
  /** Channel marker embedded during packaging when target publication channels are selected independently. */
  readonly packagedChannel?: 'nightly' | 'stable' | 'develop'
}

interface UpdateFileInfo {
  readonly filename: string
  readonly size: number
  readonly sha512: string
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`desktop upload: ${label} must be an object`)
  }
  return value as Record<string, unknown>
}

function stringField(value: unknown, label: string): string {
  if (typeof value !== 'string' || value === '') {
    throw new Error(`desktop upload: ${label} must be a non-empty string`)
  }
  return value
}

function numberField(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`desktop upload: ${label} must be a positive integer`)
  }
  return value
}

async function jsonFile(path: string, label: string): Promise<Record<string, unknown>> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(path, 'utf8'))
  }
  catch (error) {
    throw new Error(`desktop upload: cannot read ${label} at ${path}: ${error instanceof Error ? error.message : String(error)}`)
  }
  return object(parsed, label)
}

async function manifestVersion(path: string, label: string): Promise<string> {
  return stringField((await jsonFile(path, label)).version, `${label}.version`)
}

function updateFileInfo(value: unknown, label: string, expectedFilename: string): UpdateFileInfo {
  const info = object(value, label)
  const filename = stringField(info.url ?? info.path, `${label}.url`)
  if (filename !== basename(filename) || filename !== expectedFilename) {
    throw new Error(`desktop upload: ${label} must reference ${expectedFilename}, received ${filename}`)
  }
  return {
    filename,
    size: numberField(info.size, `${label}.size`),
    sha512: stringField(info.sha512, `${label}.sha512`),
  }
}

async function sha512(path: string): Promise<string> {
  const hash = createHash('sha512')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('base64')
}

async function verifyChecksummedArtifact(
  artifactsRoot: string,
  info: UpdateFileInfo,
): Promise<string> {
  const path = join(artifactsRoot, info.filename)
  const details = await stat(path).catch(() => undefined)
  if (details === undefined || !details.isFile()) {
    throw new Error(`desktop upload: missing artifact ${path}`)
  }
  if (details.size !== info.size) {
    throw new Error(`desktop upload: ${info.filename} size ${details.size} does not match update metadata ${info.size}`)
  }
  const actual = await sha512(path)
  if (actual !== info.sha512) {
    throw new Error(`desktop upload: ${info.filename} SHA-512 does not match update metadata`)
  }
  return path
}

async function requireArtifact(artifactsRoot: string, filename: string): Promise<string> {
  const path = join(artifactsRoot, filename)
  const details = await stat(path).catch(() => undefined)
  if (details === undefined || !details.isFile() || details.size === 0) {
    throw new Error(`desktop upload: missing or empty artifact ${path}`)
  }
  return path
}

function uploadArtifact(
  path: string,
  keyPrefix: string,
  contentType: string,
  channelMetadata = false,
): DesktopUploadArtifact {
  const filename = basename(path)
  return {
    path,
    filename,
    key: `${keyPrefix}/${filename}`,
    contentType,
    channelMetadata,
  }
}

/**
 * Validate the completed package record, dsh version, update metadata, hashes, and target files.
 * @param targetName - Fixed platform and architecture selected by the upload command.
 * @param options - Optional filesystem roots and environment for tests or release automation.
 * @returns A fixed installer upload or an update plan with channel metadata ordered last.
 */
export async function createDesktopUploadPlan(
  targetName: DesktopPackageTargetName,
  options: DesktopUploadPlanOptions = {},
): Promise<DesktopUploadPlan> {
  const target = TARGETS[targetName]
  if (target === undefined) {
    throw new Error(`desktop upload: unsupported target ${String(targetName)}`)
  }
  const update = resolveDesktopUploadConfig(options.environment ?? process.env, target.platform, target.arch)
  const release = await validateDesktopUploadFiles(targetName, options)
  return { ...release, bucket: update.bucket, secretIdEnvName: update.secretIdEnvName, secretKeyEnvName: update.secretKeyEnvName }
}

/**
 * Validate the local release inventory using only public packaging settings.
 * @param targetName Packaged platform and architecture.
 * @param options Artifact directory and original release settings.
 * @returns Verified artifacts and build identity.
 */
export async function validateDesktopUploadFiles(targetName: DesktopPackageTargetName, options: DesktopUploadPlanOptions) {
  const target = TARGETS[targetName]
  const environment = options.environment ?? process.env
  const repositoryRoot = options.repositoryRoot ?? REPOSITORY_ROOT
  const appRoot = options.appRoot ?? APP_ROOT
  const artifactsRoot = options.artifactsRoot ?? desktopTargetBuildPaths(targetName).artifacts
  const dshVersion = options.packagedProductVersion ?? await manifestVersion(join(repositoryRoot, 'package.json'), 'dsh package')
  const desktopVersion = options.packagedProductVersion ?? await manifestVersion(join(appRoot, 'package.json'), 'desktop package')
  if (dshVersion !== desktopVersion) {
    throw new Error(`desktop upload: desktop version ${desktopVersion} does not match current dsh version ${dshVersion}`)
  }

  const update = resolveDesktopAutoUpdateConfig(environment, target.platform, target.arch)
  if (target.platform === 'linux' && (update.environment !== 'test' || update.channel !== 'nightly' || options.latest || (options.packagedChannel ?? 'nightly') !== 'nightly')) {
    throw new Error('desktop upload: Linux supports only the test nightly feed')
  }
  const buildRecord = await jsonFile(
    join(artifactsRoot, desktopBuildRecordFilename(targetName)),
    `${targetName} package completion record`,
  )
  // Packaging wrote the version it published; reading it back keeps release settings out of shell variables.
  const recordedVersion = stringField(buildRecord.version, `${targetName} package completion record.version`)
  let buildVersion: string
  try {
    buildVersion = validateDesktopBuildVersion(recordedVersion, dshVersion)
  }
  catch (error) {
    throw new Error(`desktop upload: ${targetName} package completion record holds ${recordedVersion}, which is not a build of dsh ${dshVersion}: ${
      error instanceof Error ? error.message : String(error)}`)
  }
  const expectedPackagedChannel = options.packagedChannel ?? update.channel
  if (target.platform === 'linux' && (buildRecord.channel !== 'nightly' || buildRecord.dirty !== false
    || typeof buildRecord.commit !== 'string' || !/^[a-f0-9]{40}$/u.test(buildRecord.commit))) {
    throw new Error('desktop upload: Linux completion record must identify a clean nightly build commit')
  }
  if (buildRecord.schemaVersion !== 1
    || buildRecord.target !== targetName
    || (buildRecord.channel ?? 'nightly') !== expectedPackagedChannel
    || buildRecord.environment !== update.environment
    || buildRecord.publicUrl !== update.publicUrl) {
    throw new Error(`desktop upload: ${targetName} package completion record for ${buildVersion} does not match the ${update.environment} update destination`)
  }

  if (options.latest && expectedPackagedChannel !== 'stable') {
    throw new Error('desktop upload: fixed installer must be built for stable')
  }

  const metadataFilename = desktopUpdateMetadataFilename(buildVersion, target.platform, expectedPackagedChannel)
  const targetMetadataFilename = desktopUpdateMetadataFilename(buildVersion, target.platform, update.channel)
  const metadataPath = join(artifactsRoot, metadataFilename)
  let metadataValue: unknown
  try {
    metadataValue = load(await readFile(metadataPath, 'utf8'))
  }
  catch (error) {
    throw new Error(`desktop upload: cannot read update metadata at ${metadataPath}: ${error instanceof Error ? error.message : String(error)}`)
  }
  const metadata = object(metadataValue, metadataFilename)
  const metadataVersion = stringField(metadata.version, `${metadataFilename}.version`)
  if (metadataVersion !== buildVersion) {
    throw new Error(`desktop upload: ${metadataFilename} version ${metadataVersion} does not match published version ${buildVersion}`)
  }
  if (!Array.isArray(metadata.files) || metadata.files.length !== 1) {
    throw new Error(`desktop upload: ${metadataFilename}.files must contain exactly one target update file`)
  }

  const base = `deepseek-harness-${buildVersion}-${targetName}`
  const updaterInfo = updateFileInfo(metadata.files[0], `${metadataFilename}.files[0]`, desktopUpdatePayloadFilename(buildVersion, targetName))
  if (target.platform === 'linux' && (object(metadata.files[0], 'files[0]').url !== updaterInfo.filename
    || (metadata.path !== undefined && metadata.path !== updaterInfo.filename)
    || (metadata.sha512 !== undefined && metadata.sha512 !== updaterInfo.sha512))) {
    throw new Error('desktop upload: Linux metadata does not identify the AppImage')
  }
  const updaterPath = await verifyChecksummedArtifact(artifactsRoot, updaterInfo)
  const artifacts: DesktopUploadArtifact[] = []
  const binaryPrefix = update.binaryKeyPrefix
  let installerArtifact: DesktopUploadArtifact

  if (target.platform === 'darwin') {
    const dmgPath = await requireArtifact(artifactsRoot, `${base}.dmg`)
    const blockmapPath = await requireArtifact(artifactsRoot, `${base}.zip.blockmap`)
    installerArtifact = uploadArtifact(dmgPath, binaryPrefix, 'application/x-apple-diskimage')
    artifacts.push(
      installerArtifact,
      uploadArtifact(updaterPath, binaryPrefix, 'application/zip'),
      uploadArtifact(blockmapPath, binaryPrefix, 'application/octet-stream'),
    )
  }
  else if (target.platform === 'linux') {
    installerArtifact = uploadArtifact(updaterPath, binaryPrefix, 'application/octet-stream')
    artifacts.push(installerArtifact)
  }
  else {
    const blockmapPath = await requireArtifact(artifactsRoot, `${base}.exe.blockmap`)
    installerArtifact = uploadArtifact(
      updaterPath,
      binaryPrefix,
      'application/vnd.microsoft.portable-executable',
    )
    artifacts.push(installerArtifact)
    artifacts.push(uploadArtifact(blockmapPath, binaryPrefix, 'application/octet-stream'))
  }

  const payloadUrl = `${update.origin}/${binaryPrefix}/${updaterInfo.filename}`
  if (target.platform === 'linux') delete metadata.packages
  const published = {
    ...metadata,
    ...(options.stagingPercentage === undefined ? {} : { stagingPercentage: options.stagingPercentage }),
    files: [{ ...object(metadata.files[0], `${metadataFilename}.files[0]`), url: payloadUrl }],
    ...(metadata.path === undefined ? {} : { path: payloadUrl }),
  }
  const channelArtifact: DesktopUploadArtifact = {
    path: metadataPath,
    filename: targetMetadataFilename,
    key: `${update.keyPrefix}/${targetMetadataFilename}`,
    contentType: 'application/yaml',
    channelMetadata: true,
    contents: dump(published),
  }
  artifacts.push(channelArtifact)
  const latestFilename = options.latest ? desktopLatestInstallerFilename(targetName) : ''
  const latestKey = `desktop/${latestFilename}`
  return {
    environment: update.environment,
    target: targetName,
    version: buildVersion,
    publicUrl: options.latest ? `${update.origin}/${latestKey}` : update.publicUrl,
    artifacts: options.latest ? [{ ...installerArtifact, filename: latestFilename, key: latestKey,
      contentDisposition: `attachment; filename="${installerArtifact.filename}"` }] : artifacts,
    ...typeof buildRecord.commit === 'string' ? { commit: buildRecord.commit } : {},
    ...typeof buildRecord.dirty === 'boolean' ? { dirty: buildRecord.dirty } : {},
  }
}
