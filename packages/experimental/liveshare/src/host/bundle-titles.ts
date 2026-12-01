/**
 * User-facing bundle titles for the packages that register Remote methods.
 *
 * A shipped optional feature is a bundle package whose patch rows mount one or more component
 * packages. The experimental-plugin page names the bundle; a Remote method names its component
 * package. Preferring the containing bundle's localized title keeps the share dialog and the plugin
 * page in agreement. A component no bundle mounts falls back to its own package title.
 * @module @deepseek-ai/dsh-experimental-liveshare/src/host/bundle-titles
 */

import { PROFILE_TEMPLATES } from '@deepseek-ai/dsh-official-bundles'

/** Localized titles keyed by lowercase language id. */
export type BundleTitles = Readonly<Record<string, string>>

/** One bundle that introduces component packages. */
export interface BundleTitleEntry {
  readonly name: string
  /** Localized title; absent on a core bundle that ships no display metadata. */
  readonly titles?: BundleTitles
  /** Whether this is a profile/core bundle rather than an installable feature. */
  readonly core: boolean
}

/**
 * Bundles whose rows are application plumbing, never separately installable features.
 *
 * A shipped profile template names the composition roots it selects, so the package that owns the
 * templates also owns this set; listing the names here would let a template change go unnoticed.
 */
const CORE_BUNDLES: ReadonlySet<string> = new Set(
  Object.values(PROFILE_TEMPLATES).flatMap(template => template.bundles),
)

/** One localized title source the share host reads from the plugin manager. */
export interface BundleTitleMeta {
  readonly title?: unknown
}

/** One bundle row that mounts a component package. */
export interface BundleTitleRow {
  readonly moduleName?: string
  /** The Loader entry carrying this row; present only while the bundle contributes the row to this composition. */
  readonly entryId?: string
}

/** The subset of a plugin-manager bundle this module reads. */
export interface BundleTitleBundle {
  readonly name?: string
  readonly meta?: BundleTitleMeta
  /** Whether the profile selects this bundle; the plugin manager also lists bundles it does not select. */
  readonly enabled?: boolean
  readonly rows?: readonly BundleTitleRow[]
}

/** The subset of the plugin manager service this module reads. */
export interface BundleTitleSource {
  listBundles(): Promise<readonly BundleTitleBundle[]>
}

/**
 * Normalize one bundle title, which may be a literal string or a language map.
 * @param title - Bundle metadata title.
 * @returns Titles keyed by language, or undefined when absent.
 */
function normalizeTitle(title: unknown): BundleTitles | undefined {
  if (typeof title === 'string') return title === '' ? undefined : { en: title }
  if (typeof title !== 'object' || title === null) return undefined
  const record: Record<string, string> = {}
  for (const [language, value] of Object.entries(title)) {
    if (typeof value === 'string' && value !== '') record[language.toLowerCase()] = value
  }
  return Object.keys(record).length === 0 ? undefined : record
}

/**
 * Index every bundle's row module names to the bundle that introduces them in this composition.
 *
 * The plugin manager lists every bundle it can read, selected or not, and one component can appear in several.
 * The bundle whose row is live in this composition is preferred, then a bundle the profile selects, then any
 * other; between bundles of one rank a core bundle is preferred, so a component of the core composition is never
 * attributed to a feature bundle, and otherwise the first listed bundle keeps the component.
 * @param bundles - Bundle catalog reported by the plugin manager.
 * @returns Component package name to the bundle that introduces it.
 */
export function bundleTitleMap(bundles: readonly BundleTitleBundle[]): ReadonlyMap<string, BundleTitleEntry> {
  const mapped = new Map<string, { readonly entry: BundleTitleEntry; readonly rank: number }>()
  for (const bundle of bundles) {
    const name = bundle.name
    if (name === undefined || name === '') continue
    const core = CORE_BUNDLES.has(name)
    const titles = normalizeTitle(bundle.meta?.title)
    if (titles === undefined && !core) continue
    const entry: BundleTitleEntry = {
      name,
      core,
      ...(titles === undefined ? {} : { titles }),
    }
    for (const row of bundle.rows ?? []) {
      if (row.moduleName === undefined || row.moduleName === '') continue
      const rank = (row.entryId === undefined ? 0 : 4) + (bundle.enabled === true ? 2 : 0) + (core ? 1 : 0)
      const held = mapped.get(row.moduleName)
      if (held === undefined || rank > held.rank) mapped.set(row.moduleName, { entry, rank })
    }
  }
  return new Map([...mapped].map(([moduleName, held]) => [moduleName, held.entry]))
}

/**
 * Read the bundle titles of the current profile.
 * @param manager - The plugin manager mounted by this Host.
 * @returns Component package name to bundle entry map.
 * @throws whatever the plugin manager throws when it cannot list its bundles; the caller decides what an
 *   unknown bundle catalog offers.
 */
export async function bundleTitlesOf(manager: BundleTitleSource): Promise<ReadonlyMap<string, BundleTitleEntry>> {
  return bundleTitleMap(await manager.listBundles())
}
