/**
 * Copy the agent preset declarations of the Web bundle into the SDK preset bundle.
 *
 * A bundle lists patch files inside its own package, so the `sdk-preset` profile cannot name the files of
 * `dsh-web-app`. That bundle owns the declarations. This generator omits Web picker restrictions and writes each
 * preset to `packages/bundle/sdk-preset/presets/`. It lists the copies, in the Web order, after the SDK preset
 * bundle's own patch, in both `dsh.bundle.patch` and the published `files`. `--check` reports a stale copy, a leftover
 * file, or a stale list instead of writing.
 *
 * @module scripts/gen-sdk-preset-patches
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stringifyEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import { loadCordisYaml, presetDefinitions } from './cordis-yaml.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SOURCE = 'packages/bundle/web-app'
const TARGET = 'packages/bundle/sdk-preset'
/** The SDK preset bundle's own patch, which precedes the copied declarations. */
const OWN_PATCH = './cordis.patch.yml'
/** Package-relative directory that holds the declarations in both bundles. */
const PRESETS = './presets/'

/** The part of a bundle manifest this generator reads and writes. */
interface BundleManifest {
  files?: string[]
  dsh?: { bundle?: { patch?: string | string[] } }
}

/** The files and the patch list the SDK preset bundle must hold. */
export interface SdkPresetPatches {
  /** Copy contents by package-relative path, in the Web bundle's application order. */
  readonly files: ReadonlyMap<string, string>
  /** The `dsh.bundle.patch` list of the SDK preset bundle. */
  readonly patch: readonly string[]
  /** The published `presets/` entries of the SDK preset bundle's `files`, in the same order. */
  readonly published: readonly string[]
}

function readManifest(root: string, packageDir: string): BundleManifest {
  // The manifests are this repository's own tracked package.json files.
  return JSON.parse(readFileSync(join(root, packageDir, 'package.json'), 'utf8')) as BundleManifest
}

/**
 * List the preset declaration files a bundle manifest applies.
 * @param manifest - the bundle's package manifest.
 * @returns package-relative paths under `./presets/`, in application order.
 */
export function presetPatchFiles(manifest: BundleManifest): string[] {
  const patch = manifest.dsh?.bundle?.patch
  const files = typeof patch === 'string' ? [patch] : patch ?? []
  return files.filter(file => file.startsWith(PRESETS))
}

/**
 * Render the copy of one declaration file.
 * @param file - package-relative path of the declaration, such as `./presets/standard.patch.yml`.
 * @param source - contents of the Web bundle's file.
 * @returns the SDK declaration without the Web picker's availability rules, prefixed with the source path.
 */
export function renderCopy(file: string, source: string): string {
  const patches = loadCordisYaml(source)
  for (const config of presetDefinitions(patches)) {
    if ('availability' in config) delete config.availability
  }
  const yaml = stringifyEntryYaml(patches, { lineWidth: -1 })
  return `# Generated from ${SOURCE}/${file.slice(2)} by \`pnpm run gen-sdk-preset-patches\`; edit that file.\n${yaml}`
}

/**
 * Compute what the SDK preset bundle must hold for the Web bundle's current declarations.
 * @param root - repository root.
 * @returns the copies and the patch list.
 * @throws {Error} when the Web bundle lists no preset declaration.
 */
export function expectedSdkPresetPatches(root: string = ROOT): SdkPresetPatches {
  const listed = presetPatchFiles(readManifest(root, SOURCE))
  if (listed.length === 0) throw new Error(`gen-sdk-preset-patches: ${SOURCE}/package.json lists no file under ${PRESETS}`)
  const files = new Map(listed.map(file => [file, renderCopy(file, readFileSync(join(root, SOURCE, file), 'utf8'))]))
  return { files, patch: [OWN_PATCH, ...listed], published: listed.map(file => file.slice(2)) }
}

/**
 * Replace the `presets/` entries of a manifest's `files`, keeping every other entry in place.
 * @param files - the manifest's current `files`.
 * @param published - the `presets/` entries to publish.
 * @returns the list with the new entries where the first old one stood, or after the bundle's own patch.
 */
export function publishedFiles(files: readonly string[], published: readonly string[]): string[] {
  const isPreset = (file: string): boolean => file.startsWith(PRESETS.slice(2))
  const kept = files.filter(file => !isPreset(file))
  const first = files.findIndex(isPreset)
  // No entry before the first preset entry is a preset entry, so its index also counts the kept ones before it.
  const at = first === -1 ? kept.indexOf(OWN_PATCH.slice(2)) + 1 : first
  return [...kept.slice(0, at), ...published, ...kept.slice(at)]
}

/**
 * Compare the SDK preset bundle with what it must hold.
 * @param expected - the copies and the patch list.
 * @param root - repository root.
 * @returns one line per difference; empty when the bundle is current.
 */
export function sdkPresetPatchDrift(expected: SdkPresetPatches, root: string = ROOT): string[] {
  const drift: string[] = []
  for (const [file, content] of expected.files) {
    const path = join(root, TARGET, file)
    if (!existsSync(path)) drift.push(`${TARGET}/${file.slice(2)} is missing`)
    else if (readFileSync(path, 'utf8') !== content) drift.push(`${TARGET}/${file.slice(2)} differs from its source`)
  }
  const directory = join(root, TARGET, PRESETS)
  for (const name of existsSync(directory) ? readdirSync(directory).sort() : []) {
    if (!expected.files.has(`${PRESETS}${name}`)) drift.push(`${TARGET}/presets/${name} has no source`)
  }
  const manifest = readManifest(root, TARGET)
  if (JSON.stringify(manifest.dsh?.bundle?.patch) !== JSON.stringify(expected.patch)) drift.push(`${TARGET}/package.json lists a stale dsh.bundle.patch`)
  const files = manifest.files ?? []
  if (JSON.stringify(files) !== JSON.stringify(publishedFiles(files, expected.published))) drift.push(`${TARGET}/package.json publishes stale presets files`)
  return drift
}

/**
 * Write the copies, remove files without a source, and set the patch list.
 * @param expected - the copies and the patch list.
 * @param root - repository root.
 */
export function writeSdkPresetPatches(expected: SdkPresetPatches, root: string = ROOT): void {
  const directory = join(root, TARGET, PRESETS)
  mkdirSync(directory, { recursive: true })
  for (const name of readdirSync(directory)) {
    if (!expected.files.has(`${PRESETS}${name}`)) rmSync(join(directory, name))
  }
  for (const [file, content] of expected.files) writeFileSync(join(root, TARGET, file), content)
  const path = join(root, TARGET, 'package.json')
  // Parsed and re-rendered whole, so the manifest keeps its key order.
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as BundleManifest & Record<string, unknown>
  manifest.dsh = { ...manifest.dsh, bundle: { ...manifest.dsh?.bundle, patch: [...expected.patch] } }
  manifest.files = publishedFiles(manifest.files ?? [], expected.published)
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`)
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  const expected = expectedSdkPresetPatches()
  const drift = sdkPresetPatchDrift(expected)
  if (drift.length === 0) {
    console.log('gen-sdk-preset-patches: the SDK preset bundle matches the Web preset declarations.')
  } else if (process.argv.includes('--check')) {
    for (const line of drift) console.error(`gen-sdk-preset-patches: ${line}`)
    console.error('gen-sdk-preset-patches: run `pnpm run gen-sdk-preset-patches`.')
    process.exitCode = 1
  } else {
    writeSdkPresetPatches(expected)
    console.log(`gen-sdk-preset-patches: wrote ${expected.files.size} declarations to ${TARGET}/presets.`)
  }
}
