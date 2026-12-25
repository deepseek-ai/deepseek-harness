/**
 * Static configuration assembly for the API map. A recipe keeps the structure of patch layers (ids, names, groups,
 * inserted rows, entry lists, literal `disabled`) and marks every other value, `!!js` included, {@link AssemblyOpaque}.
 * A replay composes a profile, ordered optional bundles, and overrides in one `applyEntryPatches` call; it reads no
 * home or environment and imports no plugin.
 * @module @deepseek-ai/dsh-typert-api-extractor/assembly
 */

import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { parseEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { bundlePatchFiles } from '@deepseek-ai/dsh-app-boot'
import { TypertAnalysisError } from '@deepseek-ai/dsh-typert-generator'
import { replayRecipe } from './replay.ts'
import type { AssemblyBundle, AssemblyInput, AssemblyLayer, AssemblyLoader, AssemblyOpaque, AssemblyRecipe, AssemblyResult, AssemblySelection } from './replay.ts'

export { NOT_REPLAYED } from './replay.ts'
export type * from './replay.ts'

const MACHINE_PATH = /^(?:[\\/]|[A-Za-z]:[\\/]|file:)/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function opaque(value: unknown): AssemblyOpaque {
  const expression = (item: unknown): boolean => Array.isArray(item)
    ? item.some(expression) : isRecord(item) && (typeof item.__jsExpr === 'string' || Object.values(item).some(expression))
  return { $opaque: expression(value) ? 'expression' : 'value' }
}

/** Only explicit groups own entry lists. A patch cannot infer its target's group status before selection. */
function structure(record: Record<string, unknown>, where: string, patch = false): Record<string, unknown> {
  const kept: Record<string, unknown> = {}
  const inserting = patch && 'insert' in record
  if (patch && !inserting && Array.isArray(record.config) && typeof record.group !== 'boolean' && record.group !== null) {
    throw new TypertAnalysisError(`${where} requires an explicit group flag for array overrides`)
  }
  for (const [key, value] of Object.entries(record)) {
    if (key === 'id' && typeof value === 'string') kept.id = value
    else if (key === 'name' && typeof value === 'string') {
      if (MACHINE_PATH.test(value) || /^\.\.?[\\/]/.test(value)) throw new TypertAnalysisError(`${where} does not support file-based plugins`)
      kept.name = value
    } else if ((key === 'group' || key === 'disabled') && (typeof value === 'boolean' || value === null)) kept[key] = value
    else if ((inserting && key === 'insert') || (!inserting && key === 'config' && record.group === true && Array.isArray(value))) {
      if (!Array.isArray(value) || !value.every(isRecord)) throw new TypertAnalysisError(`${where} ${key} must be a list of mappings`)
      kept[key] = value.map(item => structure(item, where))
    } else kept[key] = opaque(value)
  }
  return kept
}

function layer(input: AssemblyLayer<unknown>): AssemblyLayer<readonly PatchOptions[]> {
  if (MACHINE_PATH.test(input.label)) throw new TypertAnalysisError('api-map assembly: layer label must be logical')
  if (!Array.isArray(input.patches)) throw new TypertAnalysisError(`${input.label}: a patch file must hold a list of patches`)
  return { label: input.label, patches: input.patches.map((patch: unknown, index) => {
    if (!isRecord(patch)) throw new TypertAnalysisError(`${input.label}: patch ${index + 1} must be a mapping`)
    return structure(patch, `${input.label}: patch ${index + 1}`, true)
  }) }
}

/**
 * Read the Loader rule identity of an Include package directory, such as `<checkout>/vendor/include`.
 * @param includeDir - the package directory holding `package.json`, `src/patch.ts`, and `src/journal.ts`.
 * @returns the package name, version, and source digest.
 */
export function readAssemblyLoader(includeDir: string): AssemblyLoader {
  const manifest = JSON.parse(readFileSync(join(includeDir, 'package.json'), 'utf8')) as { name?: unknown; version?: unknown }
  const hash = createHash('sha256')
  hash.update(readFileSync(join(includeDir, 'src/patch.ts'))).update('\0').update(readFileSync(join(includeDir, 'src/journal.ts')))
  return { package: String(manifest.name), version: String(manifest.version), fingerprint: `sha256:${hash.digest('hex')}` }
}

/**
 * Read a bundle package's patch files, labelled by package name and package-relative path.
 * @param packageDir - the bundle package directory.
 * @returns the bundle definition with parsed patch lists.
 * @throws when the manifest names no package or declares no `dsh.bundle`, or a patch file does not parse.
 */
export function readBundleDefinition(packageDir: string): AssemblyBundle<AssemblyLayer<unknown>> {
  type Manifest = { name?: unknown; dsh?: { bundle?: Parameters<typeof bundlePatchFiles>[0] } }
  const { name, dsh } = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as Manifest
  const bundle = dsh?.bundle
  if (typeof name !== 'string' || bundle === undefined) throw new TypertAnalysisError(`${packageDir}: package.json declares no named dsh.bundle`)
  const root = realpathSync(packageDir)
  return { name, layers: bundlePatchFiles(bundle).map((file) => {
    const path = realpathSync(resolve(root, file))
    const label = relative(root, path).replaceAll('\\', '/')
    if (isAbsolute(label) || label === '..' || label.startsWith('../')) throw new TypertAnalysisError(`${name}: bundle patch is outside its package`)
    return { label: `${name}/${label}`, patches: parseEntryYaml(readFileSync(path, 'utf8')) }
  }) }
}

/**
 * Build the publishable recipe from plain definitions.
 * @param input - Loader identity, profiles, bundles, and the selectable optional bundles.
 * @returns the recipe with every unpublished value replaced by a marker.
 * @throws for duplicate or missing bundles, malformed layers, local file plugins or ambiguous array overrides.
 */
export function buildAssemblyRecipe(input: AssemblyInput): AssemblyRecipe {
  const defined = new Set(input.bundles.map(bundle => bundle.name))
  if (defined.size !== input.bundles.length) throw new TypertAnalysisError('api-map assembly: a bundle is defined twice')
  for (const name of [...input.profiles.flatMap(profile => profile.bundles), ...input.optional]) {
    if (!defined.has(name)) throw new TypertAnalysisError(`api-map assembly: bundle ${name} has no definition`)
  }
  return {
    loader: input.loader,
    profiles: input.profiles.map(profile => ({ name: profile.name, bundles: [...profile.bundles], layers: profile.layers.map(layer) })),
    bundles: input.bundles.map(bundle => ({ name: bundle.name, layers: bundle.layers.map(layer) })),
    optional: [...input.optional],
  }
}

/**
 * Compose a profile: its bundles, the selected optional bundles, its own layers, then the overrides, in one Loader call.
 * @param recipe - the recipe of one checkout.
 * @param reader - Loader rule identity of the Include package whose `applyEntryPatches` this process runs, from {@link readAssemblyLoader}.
 * @param selection - the profile, optional bundles in selection order, and override layers.
 * @returns rows in Loader order with their status and layer sources, and warnings by layer.
 * @throws for other Loader rules than this replay applies, an absent profile or bundle, a non-optional selection, or a bad override.
 */
export function replayAssembly(recipe: AssemblyRecipe, reader: AssemblyLoader, selection: AssemblySelection): AssemblyResult {
  return replayRecipe(recipe, reader, { ...selection, overrides: (selection.overrides ?? []).map(layer) })
}
