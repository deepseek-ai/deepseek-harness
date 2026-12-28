/** Offline replay: the same Loader patch core; it reads no file and loads no plugin. */
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import { applyEntryPatches as applyPatches, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'

/** A value the recipe does not publish; `expression` marks a value that holds a `!!js` expression. */
export interface AssemblyOpaque { readonly $opaque: 'expression' | 'value' }

/** A patch list under a logical label, never a machine path. */
export interface AssemblyLayer<Patches> { readonly label: string; readonly patches: Patches }

/** Identity of the Loader patch rules: the Include package and a digest of its patch and journal sources. */
export interface AssemblyLoader { readonly package: string; readonly version: string; readonly fingerprint: string }

/** A bundle with its patch files in `dsh.bundle.patch` order. */
export interface AssemblyBundle<Layer> { readonly name: string; readonly layers: readonly Layer[] }

/** A profile: its ordered bundle list and its own layers applied after every bundle. */
export interface AssemblyProfile<Layer> extends AssemblyBundle<Layer> { readonly bundles: readonly string[] }

/** Profiles, bundles and selectable optional bundles read for one Loader rule set. */
export interface AssemblyDefinitions<Layer> {
  readonly loader: AssemblyLoader
  readonly profiles: readonly AssemblyProfile<Layer>[]
  readonly bundles: readonly AssemblyBundle<Layer>[]
  readonly optional: readonly string[]
}

/** Plain definitions from the caller, such as shipped templates and the optional bundle list. */
export type AssemblyInput = AssemblyDefinitions<AssemblyLayer<unknown>>

/** Publishable assembly data of one checkout. */
export type AssemblyRecipe = AssemblyDefinitions<AssemblyLayer<readonly PatchOptions[]>>

/** The selected optional bundles follow the profile's bundles in selection order; overrides are applied last. */
export interface AssemblySelection {
  readonly profile: string
  readonly optional?: readonly string[]
  readonly overrides?: readonly AssemblyLayer<unknown>[]
}

/** A Loader row with enclosing groups, effective status and the writers of its retained fields. */
export interface AssemblyRow {
  readonly id: string | undefined
  readonly name: string | AssemblyOpaque
  readonly groups: readonly string[]
  readonly status: 'enabled' | 'disabled' | 'unknown'
  readonly insertedBy?: string
  readonly fields: Readonly<Record<string, string>>
  readonly opaque: readonly string[]
}

/** A composed profile: bundles and layers in application order, rows and warnings. */
export interface AssemblyResult {
  readonly bundles: readonly string[]
  readonly layers: readonly string[]
  readonly rows: readonly AssemblyRow[]
  readonly warnings: readonly { readonly layer: string; readonly message: string }[]
  readonly notReplayed: typeof NOT_REPLAYED
}

/** Launch inputs a replay does not model; a result holds only the layers it lists. */
export const NOT_REPLAYED = ['the Harness home patch and any patch file not passed as an override',
  'patches derived from the launch environment', 'bundle platform and compatibility checks, and row admission'] as const

type PatchIndex = ReturnType<typeof applyPatches>['index']
type ReplaySelection = Omit<AssemblySelection, 'overrides'> & { readonly overrides?: readonly AssemblyLayer<readonly PatchOptions[]>[] }

function invalidSelection(message: string): never {
  // Replay is shared with the offline browser and accepts only selections supported by this recipe and Loader.
  throw /* plain-error: The profile, bundle or Loader is outside the recipe's supported range. */ new RangeError(message)
}

/**
 * Replay the selected layers using the Loader core bundled with the reader.
 * @param recipe - the analyzed checkout's structural configuration recipe.
 * @param reader - the actual Loader core identity of the reader, supplied with its build.
 * @param selection - profile, bundle selection order, and structural override layers.
 * @returns rows in Loader order with each source layer and any patch warnings.
 */
export function replayRecipe(recipe: AssemblyRecipe, reader: AssemblyLoader, selection: ReplaySelection): AssemblyResult {
  if (recipe.loader.fingerprint !== reader.fingerprint) {
    invalidSelection(`api-map assembly: the recipe uses Loader rules ${recipe.loader.package}@${recipe.loader.version} `
      + `(${recipe.loader.fingerprint}); this replay supports only ${reader.package}@${reader.version} (${reader.fingerprint})`)
  }
  const profile = recipe.profiles.find(item => item.name === selection.profile)
  if (profile === undefined) invalidSelection(`api-map assembly: the recipe has no profile ${selection.profile}`)
  const bundles = [...profile.bundles]
  for (const name of selection.optional ?? []) {
    if (!recipe.optional.includes(name)) invalidSelection(`api-map assembly: ${name} is not a selectable optional bundle`)
    if (!bundles.includes(name)) bundles.push(name)
  }
  const layers = [...bundles.flatMap((name) => {
    const bundle = recipe.bundles.find(item => item.name === name)
    if (bundle === undefined) invalidSelection(`api-map assembly: the recipe has no bundle ${name}`)
    return bundle.layers
  }), ...profile.layers, ...(selection.overrides ?? [])]
  const flat = layers.flatMap(item => item.patches)
  const compose = (count: number, messages: string[]): ReturnType<typeof applyPatches> => {
    const warn = (format: string, ...args: unknown[]): void => void messages.push(format.replace(/%C/g, () => JSON.stringify(args.shift())))
    return applyPatches([], structuredClone(flat.slice(0, count)), warn)
  }
  const messages: string[] = []
  const { data, index } = compose(flat.length, messages)
  // A prefix of the patch list warns exactly as the whole list does up to that point.
  const warnings: { layer: string; message: string }[] = []
  let end = 0
  for (const item of messages.length === 0 ? [] : layers) {
    end += item.patches.length
    const prefix: string[] = []
    compose(end, prefix)
    for (const message of prefix.slice(warnings.length)) warnings.push({ layer: item.label, message })
  }
  const labels = layers.flatMap(item => item.patches.map(() => item.label))
  return { bundles, layers: layers.map(item => item.label), rows: rowsOf(data, index, labels), warnings, notReplayed: NOT_REPLAYED }
}

function isOpaque(value: unknown): boolean {
  return typeof value === 'object' && value !== null && '$opaque' in value
}

function statusOf(disabled: unknown, inherited: AssemblyRow['status']): AssemblyRow['status'] {
  if (inherited === 'disabled' || disabled === true) return 'disabled'
  return inherited === 'unknown' || isOpaque(disabled) ? 'unknown' : 'enabled'
}

function rowsOf(data: readonly EntryOptions[], index: PatchIndex, labels: readonly string[]): AssemblyRow[] {
  const source = (owner: ReturnType<PatchIndex['key']>): string => owner.type === 'file' ? 'root' : labels[owner.index] ?? 'root'
  const rows: AssemblyRow[] = []
  const visit = (list: readonly EntryOptions[], groups: readonly string[], inherited: AssemblyRow['status']): void => {
    for (const row of list) {
      const id = typeof row.id === 'string' ? row.id : undefined
      const status = statusOf(row.disabled, inherited)
      const fields = Object.entries(row).filter(([key]) => key !== 'id' && key !== 'name')
      rows.push({ id, name: row.name, groups, status, ...id === undefined ? {} : { insertedBy: source(index.entry(id)) },
        fields: id === undefined ? {} : Object.fromEntries(fields.map(([key]) => [key, source(index.key(id, key))])),
        opaque: fields.filter(([, value]) => isOpaque(value)).map(([key]) => key) })
      if (row.group && Array.isArray(row.config)) visit(row.config, id === undefined ? groups : [...groups, id], status)
    }
  }
  visit(data, [], 'enabled')
  return rows
}
